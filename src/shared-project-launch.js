import {createHash, randomBytes} from 'node:crypto';

const payer = 'chatgpt-plan';
const billing = 'Uses the signed-in Codex account’s ChatGPT plan. Its usage limits apply. SPIRALMESH does not set a dollar cap for this terminal.';
const fail = (code,status=409) => Object.assign(new Error(code),{code,status});
const hex = /^[0-9a-f]{64}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

export function projectLauncher(db, {dataDir, prepareHandoff, successorView, stopped, hasSuccessor, checkMode}) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_launches(
    assignment TEXT PRIMARY KEY, token_hash TEXT NOT NULL, state TEXT NOT NULL)`);
  const active = new Map();
  const preparing = new Map();
  const rowFor = id => db.prepare('SELECT state,token_hash FROM shared_launches WHERE assignment=?').get(id);
  const update = (id,state) => db.prepare('UPDATE shared_launches SET state=? WHERE assignment=?').run(state,id);

  function describe(current) {
    const g = current.grant;
    const details = {client:g?.to ?? null,path:g?.path ?? null,revision:g?.revision ?? null,
      assignmentId:g?.assignmentId ?? null,sourceSha256:g?.sourceSha256 ?? null,billing};
    const status = (state,reason) => ({...details,state,available:state==='ready',reason});
    if (!g || g.from!=='claude' || g.to!=='codex')
      return status('unavailable','The owner must assign Claude’s saved draft to Codex.');
    if (db.prepare('SELECT 1 FROM shared_results WHERE assignment=?').get(g.assignmentId))
      return status('accepted','The owner already accepted this result.');
    if (db.prepare('SELECT 1 FROM shared_submissions WHERE assignment=?').get(g.assignmentId))
      return status('submitted','A result is available for the owner to check.');
    if (!hasSuccessor) return status('unavailable','Connect the Codex seat assigned to this project.');
    if (stopped() || current.view.stopped || current.view.context.project.status!=='active')
      return status('stopped','The project is stopped or inactive.');
    const record = rowFor(g.assignmentId);
    if (!record) return status('ready','Start Codex once for this assignment.');
    if (!active.has(g.assignmentId) || record.state==='uncertain')
      return status('uncertain','A Start was recorded. Check the saved work before taking another action.');
    if (record.state==='starting') return status('starting','Start has been recorded for this assignment.');
    return status('dispatched','Codex has started work on the saved draft.');
  }

  async function resolve(body,automatic) {
    const current = await successorView(body);
    const g = current.grant;
    if (!g || !current.eligible || g.from!=='claude' || g.to!=='codex' ||
        ['assignmentId','revision','path','sourceSha256'].some(key=>g[key]!==body[key]))
      throw fail('PROJECT_CHANGED_REOPEN');
    checkMode?.(g.assignmentId,automatic);
    return current;
  }

  function existing(current) {
    const state=describe(current);
    if (state.state==='stopped') throw fail('PROJECT_STOPPED');
    return state.available ? null : state;
  }

  async function start(body,automatic=false) {
    if (!body || Object.keys(body).sort().join(',')!=='assignmentId,path,payer,revision,sourceSha256' ||
        body.payer!==payer || typeof body.path!=='string' ||
        ![body.assignmentId,body.revision,body.sourceSha256].every(x=>typeof x==='string' && hex.test(x)))
      throw fail('INVALID_PROJECT_START',400);
    const current=await resolve(body,automatic);
    const prior=existing(current);
    if (prior) return prior;
    const pending=preparing.get(body.assignmentId);
    if (pending) return pending;
    const operation=dispatch(body,automatic);
    preparing.set(body.assignmentId,operation);
    try {return await operation;} finally {preparing.delete(body.assignmentId);}
  }

  async function dispatch(body,automatic) {
    // Preflight may take time. It can inspect the local sign-in, but never starts model work.
    const prepared=await prepareHandoff({dataDir});
    const current=await resolve(body,automatic);
    const id=body.assignmentId, sessionToken=randomBytes(32).toString('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      checkMode?.(id,automatic);
      const prior=existing(current);
      if (!prior)
        db.prepare('INSERT INTO shared_launches(assignment,token_hash,state) VALUES(?,?,?)')
          .run(id,digest(sessionToken),'starting');
      db.exec('COMMIT');
      if (prior) return prior;
    } catch(error) {db.exec('ROLLBACK');throw error;}
    const controller=new AbortController();
    active.set(id,controller);
    function ended() {
      if (active.get(id)!==controller) return;
      active.delete(id);
      update(id,'uncertain');
    }
    // The signed native executable and its account may be rechecked after the reservation.
    // Read the owner/Connector state once more at the adapter's actual spawn boundary.
    async function beforeSpawn() {
      const latest=await resolve(body,automatic);
      if (controller.signal.aborted || active.get(id)!==controller || describe(latest).state!=='starting')
        throw fail('PROJECT_START_INTERRUPTED');
    }
    try {
      const child=await prepared.start({assignmentId:id,sessionToken,signal:controller.signal,beforeSpawn});
      if (controller.signal.aborted) throw fail('PROJECT_START_INTERRUPTED');
      update(id,'dispatched');
      if (child?.completion) Promise.resolve(child.completion).then(ended,ended);
    } catch {
      ended();
      throw fail('PROJECT_START_UNCONFIRMED');
    }
    return describe(current);
  }

  function checkClient(current,client,action,headers,body) {
    const assignment=headers['x-spiralmesh-handoff-assignment'];
    const token=headers['x-spiralmesh-handoff-token'];
    const g=current.grant;
    if (assignment===undefined && token===undefined) {
      if (client==='codex' && g && action!=='open' && rowFor(g.assignmentId)) throw fail('PROJECT_HANDOFF_TOKEN_REQUIRED',403);
      return;
    }
    if (typeof token!=='string' || !hex.test(token) || typeof assignment!=='string' || assignment!==g?.assignmentId ||
        client!=='codex' || !current.eligible || stopped() || current.view.stopped ||
        current.view.context.project.status!=='active' || !active.has(assignment) ||
        rowFor(assignment)?.token_hash!==digest(token) ||
        (action!=='open' && (action!=='propose' || body.path!==g.path)))
      throw fail('PROJECT_HANDOFF_TOKEN_INVALID',403);
    if (action==='propose') {
      const saved=db.prepare('SELECT sha256 FROM shared_submissions WHERE assignment=? LIMIT 1').get(assignment);
      if (saved && saved.sha256!==digest(body.text)) throw fail('PROJECT_HANDOFF_ALREADY_SUBMITTED');
    }
  }

  function abort() {
    for (const [id,controller] of active) {
      active.delete(id);
      update(id,'uncertain');
      controller.abort();
    }
  }
  return {describe,start,checkClient,abort};
}
