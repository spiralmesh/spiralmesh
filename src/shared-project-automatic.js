import {createHash} from 'node:crypto';
import {canonical} from './canon.js';
import {assignmentInput, saveOwnerAssignment} from './shared-project-assign.js';

const fail = (code,status=409) => Object.assign(new Error(code),{code,status});
const payer = 'chatgpt-plan';
const route = 'claude-to-codex';
const queued = "SELECT * FROM shared_auto_approvals WHERE state='queued' ORDER BY rowid LIMIT 1";
// F-W8: a Codex check that ran out of time twice (src/shared-project-codex.js) waits and is tried again later, as a
// sign-in that is missing does; before F-W8 a slow sign-in check read as a missing sign-in here.
const waiting = new Set(['PROJECT_CONNECTION_UNAVAILABLE','PROJECT_DRAFT_UNAVAILABLE','CODEX_CHATGPT_SIGN_IN_REQUIRED','CODEX_CHECK_TIMED_OUT']);

// The client records permission once. Only this workspace-owned runner consumes it.
// A crash before the launch reservation can resume. A reservation survives every
// restart, including a crash between spawning the client and receiving its reply.
export function automaticHandoffs(db,{successorView,launcher,stopped}) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_auto_approvals (
    assignment TEXT PRIMARY KEY, approval_id TEXT NOT NULL UNIQUE, approved_at TEXT NOT NULL,
    payer TEXT NOT NULL, revision TEXT NOT NULL, path TEXT NOT NULL, source_sha256 TEXT NOT NULL,
    state TEXT NOT NULL, reason TEXT NOT NULL)`);
  const get = id => db.prepare('SELECT * FROM shared_auto_approvals WHERE assignment=?').get(id);
  const claimed = id => db.prepare('SELECT 1 FROM shared_launches WHERE assignment=?').get(id);
  const mark = (id,state,reason='') => db.prepare("UPDATE shared_auto_approvals SET state=?,reason=? WHERE assignment=? AND state='queued'")
    .run(state,reason,id);
  function checkMode(id,automatic) {
    const row=get(id);
    if (!automatic && row) throw fail('PROJECT_AUTOMATIC_ALREADY_APPROVED');
    if (automatic && (!enabled || !row || !['queued','used'].includes(row.state)))
      throw fail('PROJECT_AUTOMATIC_DISABLED');
  }
  function receipt(id) {
    const row=get(id);
    if (!row) return null;
    return {approvalId:row.approval_id,assignmentId:row.assignment,approvedAt:row.approved_at,payer:row.payer,route,maxLaunches:1};
  }
  function describe(grant,launch) {
    if (!grant) return null;
    const row=get(grant.assignmentId);
    if (!row) return null;
    let state=row.state;
    if (launch.state==='accepted') state='completed';
    else if (['submitted','stopped','starting','dispatched','uncertain'].includes(launch.state)) state=launch.state;
    return {...receipt(row.assignment),state,reason:row.reason};
  }

  let enabled=false, running=false, timer=null, delay=500;
  function schedule(ms=0) {
    if (enabled && !timer && !running && db.prepare(queued).get()) {
      timer=setTimeout(dispatch,ms);
      timer.unref?.();
    }
  }
  async function dispatch() {
    timer=null;
    if (!enabled) return;
    const row=db.prepare(queued).get();
    if (!row) return;
    running=true;
    let retry=0;
    try {
      if (claimed(row.assignment)) { mark(row.assignment,'used'); return; }
      if (stopped()) { mark(row.assignment,'stopped','PROJECT_STOPPED'); return; }
      const result=await launcher.start({assignmentId:row.assignment,revision:row.revision,path:row.path,
        sourceSha256:row.source_sha256,payer:row.payer},true);
      if (enabled) mark(row.assignment,'used',result.state==='uncertain'?'PROJECT_START_UNCONFIRMED':'');
    } catch (error) {
      if (!enabled) return; // The next workspace owns rows without a launch reservation.
      if (claimed(row.assignment)) mark(row.assignment,'used','PROJECT_START_UNCONFIRMED');
      else if (waiting.has(error.code)) {
        mark(row.assignment,'queued',error.code);
        retry=delay;
        delay=Math.min(delay*2,30_000);
      } else {
        mark(row.assignment,error.code==='PROJECT_STOPPED'?'stopped':'blocked',error.code ?? 'PROJECT_AUTOMATIC_BLOCKED');
      }
    } finally {
      running=false;
      if (!retry) delay=500;
      schedule(retry);
    }
  }

  async function approve(body) {
    if (!enabled) throw fail('PROJECT_AUTOMATIC_DISABLED');
    if (!body || body.payer!==payer) throw fail('INVALID_PROJECT_PAYER',400);
    const {payer:selected,...task}=body;
    const input=assignmentInput(task);
    const current=await successorView();
    if (!enabled) throw fail('PROJECT_AUTOMATIC_DISABLED');
    if (stopped() || current.view.stopped || current.view.context.project.status!=='active') throw fail('PROJECT_STOPPED');
    if (!current.eligible) throw fail('PROJECT_WRITER_CHANGED',403);
    const approvalId=createHash('sha256').update(canonical({route,payer:selected,base:current.baseGrant.assignmentId,input})).digest('hex');
    let assignmentId;
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior=db.prepare('SELECT assignment FROM shared_auto_approvals WHERE approval_id=?').get(approvalId);
      if (prior) assignmentId=prior.assignment;
      else {
        ({assignmentId}=saveOwnerAssignment(db,current.baseGrant,input));
        db.prepare(`INSERT INTO shared_auto_approvals
          (assignment,approval_id,approved_at,payer,revision,path,source_sha256,state,reason)
          VALUES (?,?,?,?,?,?,?,'queued','')`).run(assignmentId,approvalId,new Date().toISOString(),
          selected,input.revision,input.path,input.sourceSha256);
      }
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error;}
    schedule();
    return {assignmentId,approvalId};
  }
  function close() {enabled=false;clearTimeout(timer);timer=null;}
  function stop() {
    db.prepare("UPDATE shared_auto_approvals SET state='stopped',reason='PROJECT_STOPPED' WHERE state='queued'").run();
    close();
  }
  return {approve,receipt,describe,checkMode,stop,close,start(allowed){enabled=allowed;schedule();}};
}
