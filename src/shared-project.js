import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { privateDirectory } from './terminal-bridge.js';
import { handedArtifactFor, inspectProjectHandoffs, offerProjectHandoff } from './project-handoff.js';
import { acceptSubmission, checkedSubmissions, continuedAssignment, prepareResultStore, previousResultSummaries, readAccepted, readResultById, recordSubmission, verifiedDraft } from './shared-project-result.js';
import { assignmentInput, currentOwnerAssignment, prepareOwnerAssignments, previousFailedAssignments, saveOwnerAssignment } from './shared-project-assign.js';
import { projectLauncher } from './shared-project-launch.js';
import { automaticHandoffs } from './shared-project-automatic.js';
import { prepareCodexHandoff } from './shared-project-codex.js';

const hex = /^[a-f0-9]{64}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maxFile = 32 * 1024;
const maxBody = 256 * 1024;
const fail = (code, status = 409) => Object.assign(new Error(code), {code, status});
const bindingError = () => fail('PROJECT_CONNECTION_UNAVAILABLE', 503);
const clients = new Set(['claude','codex']);

async function responseText(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBody) throw bindingError();
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// This slice connects to a private Connector instance on this PC. The token belongs to that
// Connector seat. Nothing here looks up or forwards a native model client's sign-in.
export async function readConnectorContext(config, client) {
  const url = new URL(config.connectorUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== '/mcp' || url.search || url.hash || url.username || url.password) throw bindingError();
  const tokenFile = config.tokens[client];
  if (!path.isAbsolute(tokenFile)) throw bindingError();
  const token = readFileSync(tokenFile,'utf8').trim();
  if (!token || /\s/.test(token)) throw bindingError();
  const version = '2026-07-28';
  const method = 'tools/call';
  const response = await fetch(url, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(6500),
    headers:{'content-type':'application/json',accept:'application/json, text/event-stream',
      authorization:'Bearer ' + token,'mcp-protocol-version':version,'mcp-method':method,'mcp-name':'project_open_context'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{name:'project_open_context',
      arguments:{task_id:config.taskId},_meta:{'io.modelcontextprotocol/protocolVersion':version,
        'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'spiralmesh-workspace',version:'1.0'}}}}),
  });
  if (!response.ok) { await response.body?.cancel(); throw bindingError(); }
  const result = await responseText(response);
  const messages = response.headers.get('content-type')?.includes('text/event-stream')
    ? result.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5)).join('\n')).filter(Boolean)
    : [result];
  const match = messages.map(message=>JSON.parse(message)).filter(message=>message.id===1);
  if (match.length!==1 || !match[0].result || match[0].result.isError) throw bindingError();
  const tool = match[0].result;
  return tool.structuredContent ?? JSON.parse(tool.content.find(c=>c.type==='text').text);
}

function boundedFile(root, artifact) {
  if (!hex.test(artifact.sha256) || typeof artifact.path !== 'string') throw fail('PROJECT_FILE_UNVERIFIED');
  const parts = artifact.path.split('/');
  if (parts.some(p=>!p || p==='.' || p==='..' || /[\\:\x00-\x1f]/.test(p))) throw fail('PROJECT_FILE_UNVERIFIED');
  const filename = path.join(root, ...parts);
  // Local redirects, links and a modified file must never turn an approved reference into another file.
  if (path.relative(root, filename).startsWith('..') || path.relative(realpathSync.native(filename),filename) !== '') throw fail('PROJECT_FILE_UNVERIFIED');
  const stat = lstatSync(filename);
  if (!stat.isFile() || stat.nlink!==1 || stat.size > maxFile) throw fail('PROJECT_FILE_UNVERIFIED');
  const bytes = readFileSync(filename);
  if (bytes.length>maxFile || hash(bytes)!==artifact.sha256) throw fail('PROJECT_FILE_UNVERIFIED');
  return {...artifact,text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};
}

// readCompletedWork (Beta 1, src/server.js): given the owner's completedRead permit, the finished work it names, or a
// refusal. The permit itself is checked here against the live project, exactly like continuationRead.
export function openSharedProject(dataDir, readContext = readConnectorContext, prepareHandoff = prepareCodexHandoff,
  readCompletedWork = () => { throw fail('PROJECT_READ_NOT_GRANTED', 403); }, revisionCarried = (taskId, from, to) => from === to) {
  const settingsFile=path.join(dataDir,'shared-project.json');
  if (!existsSync(settingsFile)) return null;
  const config = JSON.parse(readFileSync(settingsFile,'utf8'));
  if (!/^T-[a-f0-9]{8}$/.test(config.taskId) || !config.tokens || !clients.has(config.viewAs) ||
      !config.tokens[config.viewAs] || Object.keys(config.tokens).some(key=>!clients.has(key))) throw bindingError();
  const base = privateDirectory(dataDir,'shared-project');
  const root = path.resolve(realpathSync.native(dataDir),'projects',config.taskId);
  const db = new DatabaseSync(path.join(base,'drafts.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS drafts (binding TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, text TEXT NOT NULL,
    PRIMARY KEY(binding,path,sha256)); CREATE TABLE IF NOT EXISTS control (name TEXT PRIMARY KEY);`);
  prepareResultStore(db);
  prepareOwnerAssignments(db);
  const stopped = () => Boolean(db.prepare("SELECT 1 FROM control WHERE name='stop'").get());
  const tickets = new Map();
  const sessions = new Map();
  let closed=false, databaseClosed=false;

  async function boundContext(client) {
    let context;
    try {context=await readContext(config,client);} catch {throw bindingError();}
    if (closed) throw bindingError();
    if (!context?.ok || context.project?.task_id!==config.taskId || !hex.test(context.project.revision) ||
        !hex.test(context.packet_sha256) || !context.source?.workspace || !Array.isArray(context.work?.artifacts)) throw bindingError();
    const binding=hash(JSON.stringify([context.source.workspace,config.taskId,context.project.revision,context.source.bindings,context.work.artifacts]));
    return {context,binding};
  }

  // Directive 010, part 3 (Codex, RMSG-3243e4bb): a continuation read follows the owner's carry, narrowly. The permit names
  // an earlier revision; the owner carried this project from it to the live one; and the same seat, the same assignment (its
  // grant as made at its own revision) and the same selected input are all still eligible. A change or a revocation of the
  // permit or the grant ends it.
  function carriedContinuation(live, access, context) {
    const spec=live.continuation;
    if (!spec || spec.revision!==access.revision || !hex.test(spec.binding ?? '') ||
        !revisionCarried(context.project.task_id, access.revision, context.project.revision)) return null;
    try {
      return continuedAssignment(spec,{...context,project:{...context.project,revision:spec.revision}},spec.binding,context.work.artifacts);
    } catch {return null;}
  }

  // Does the continuation grant still give the assignment, path and digest a permit names, as the grant was made at its
  // own revision? (The card's listing; readContinuation checks the seat, the writer and the files again at read time.)
  function continuationStillGranted(spec, access, taskId) {
    if (!spec || spec.revision!==access.revision || !hex.test(spec.binding ?? '')) return false;
    try {
      const grant=continuedAssignment(spec,{project:{task_id:taskId,revision:spec.revision},work:{writer:spec.toSeat,artifacts:[{path:spec.path}]},
        source:{workspace:spec.sourceHistory?.workspace}},spec.binding,[{path:spec.path}]);
      return Boolean(grant) && grant.assignmentId===access.assignmentId && grant.path===access.path && grant.sourceSha256===access.sha256;
    } catch {return false;}
  }

  async function readContinuation(client) {
    const {context,binding}=await boundContext(client);
    const {project,source,work}=context;
    if (stopped() || context.limits?.stop==='stopped' || project.status!=='active') throw fail('PROJECT_STOPPED');
    const live=JSON.parse(readFileSync(settingsFile,'utf8'));
    const access=live.continuationRead;
    if (live.taskId!==config.taskId || live.connectorUrl!==config.connectorUrl || live.tokens?.[client]!==config.tokens[client] ||
        !access || access.client!==client || typeof source.seat!=='string' || !source.seat || access.seat!==source.seat ||
        access.taskId!==project.task_id) throw fail('PROJECT_READ_NOT_GRANTED',403);
    const carried=access.revision!==project.revision ? carriedContinuation(live,access,context) : null;
    if (access.revision!==project.revision && !carried) throw fail('PROJECT_READ_NOT_GRANTED',403);
    const grant=carried ?? continuedAssignment(live.continuation,context,binding,work.artifacts);
    if (!grant || access.assignmentId!==grant.assignmentId || access.path!==grant.path || access.sha256!==grant.sourceSha256)
      throw fail('PROJECT_READ_NOT_GRANTED',403);
    const artifact=work.artifacts.find(item=>item.path===grant.path);
    try {boundedFile(root,artifact);} catch {throw fail('PROJECT_FILE_UNVERIFIED');}
    if (!Array.isArray(project.decisions)) throw bindingError();
    const draft=verifiedDraft(db,grant.sourceBinding,grant.path,grant.sourceSha256);
    return {task:{id:project.task_id,title:project.title,goal:project.goal,status:project.status,revision:project.revision},
      decisions:project.decisions.map(({id,text,check,revision})=>({id,text,check,revision})),draft};
  }

  // A finished piece of Beta 1 work, read by the seat the owner named (Codex, Relay RMSG-a49a5545): read-only, no work
  // grant. The permit must name this seat, this project at its current revision, the finished project, its receipt id and
  // the result's SHA-256; anything else is refused before any work is read.
  async function readCompleted(client) {
    const {context}=await boundContext(client);
    const {project,source}=context;
    if (stopped() || context.limits?.stop==='stopped' || project.status!=='active') throw fail('PROJECT_STOPPED');
    const live=JSON.parse(readFileSync(settingsFile,'utf8'));
    const access=live.completedRead;
    if (live.taskId!==config.taskId || live.connectorUrl!==config.connectorUrl || live.tokens?.[client]!==config.tokens[client] ||
        !access || access.client!==client || typeof source.seat!=='string' || !source.seat || access.seat!==source.seat ||
        access.taskId!==project.task_id || !revisionCarried(project.task_id, access.revision, project.revision) ||
        !/^P-[a-f0-9]{8}$/.test(access.project ?? '') ||
        !hex.test(access.receiptId ?? '') || !hex.test(access.resultSha256 ?? '') ||
        Object.keys(access).sort().join(',')!=='client,project,receiptId,resultSha256,revision,seat,taskId')
      throw fail('PROJECT_READ_NOT_GRANTED',403);
    if (!Array.isArray(project.decisions)) throw bindingError();
    let completed;
    try { completed=readCompletedWork(access); } catch { throw fail('PROJECT_READ_NOT_GRANTED',403); }
    return {task:{id:project.task_id,title:project.title,goal:project.goal,status:project.status,revision:project.revision},
      decisions:project.decisions.map(({id,text,check,revision})=>({id,text,check,revision})),completed};
  }

  async function view(client,owner=false,expectedLaunch=null) {
    const {context,binding}=await boundContext(client);
    if (expectedLaunch && (stopped() || context.limits?.stop==='stopped' || context.project.status!=='active'))
      throw fail('PROJECT_STOPPED');
    let files;
    try {files=context.work.artifacts.map(artifact=>boundedFile(root,artifact));} catch {throw fail('PROJECT_FILE_UNVERIFIED');}
    if (files.reduce((n,f)=>n+Buffer.byteLength(f.text),0)>96*1024) throw fail('PROJECT_FILES_TOO_LARGE');
    const allowed=owner ? [] : handedArtifactFor(config,{client,taskId:config.taskId,binding,sourceSeat:context.source.seat});
    const drafts=owner
      ? db.prepare('SELECT path,sha256,text FROM drafts WHERE binding=? ORDER BY rowid').all(binding)
      : allowed.map(item=>db.prepare('SELECT path,sha256,text FROM drafts WHERE binding=? AND path=? AND sha256=?')
        .get(binding,item.path,item.sha256)).filter(Boolean);
    const spec=JSON.parse(readFileSync(settingsFile,'utf8')).continuation;
    const baseGrant=continuedAssignment(spec,context,binding,files);
    const grant=currentOwnerAssignment(db,baseGrant);
    const eligible=Boolean(grant && grant.to===client && grant.toSeat===context.source.seat);
    if (expectedLaunch && (!eligible || expectedLaunch.assignmentId!==grant.assignmentId))
      throw fail('PROJECT_CHANGED_REOPEN');
    if (grant && (owner || eligible)) {
      const input=verifiedDraft(db,grant.sourceBinding,grant.path,grant.sourceSha256);
      if (!drafts.some(d=>d.path===input.path && d.sha256===input.sha256)) drafts.push(input);
    }
    return {binding,baseGrant,grant,eligible,protectedPath:spec?.path,view:{context,files,drafts,
      continuation:owner || eligible ? grant : null,goal_change:'Only the project owner can change the pinned goal.',
      stopped:stopped() || context.limits?.stop==='stopped'}};
  }

  async function successorView(expectedLaunch=null) {
    const current=await view('codex',false,expectedLaunch);
    const live=JSON.parse(readFileSync(settingsFile,'utf8'));
    if (live.taskId!==config.taskId || live.viewAs!==config.viewAs || live.connectorUrl!==config.connectorUrl ||
        live.tokens?.codex!==config.tokens.codex || live.tokens?.[config.viewAs]!==config.tokens[config.viewAs])
      throw fail('PROJECT_CHANGED_REOPEN');
    return current;
  }
  const launcher=projectLauncher(db,{dataDir,prepareHandoff,successorView,
    stopped,hasSuccessor:Boolean(config.tokens.codex),checkMode:(id,mode)=>automatic.checkMode(id,mode)});
  const automatic=automaticHandoffs(db,{successorView,launcher,stopped});
  function beginClose() {
    if (closed) return;
    closed=true;
    automatic.close();
    tickets.clear();
    sessions.clear();
    launcher.abort();
  }
  return {
    async ownerView(){
      const current=await view(config.viewAs,true);
      const {source,project}=current.view.context;
      const handoffs=await inspectProjectHandoffs(config,{taskId:project.task_id,binding:current.binding,
        workspace:source.workspace,sourceSeat:source.seat,revision:project.revision});
      if (closed) throw bindingError();
      const launch=launcher.describe(current);
      const routing=automatic.describe(current.grant,launch);
      const submissions=checkedSubmissions(db,current.grant);
      if (routing?.state==='submitted' && submissions.some(item=>item.checks.status==='failed'))
        routing.state='checks_failed';
      if (routing?.state==='completed') {
        launch.state='completed';
        launch.reason='All approved checks passed. The checked result is saved.';
      }
      return {...current.view,handoffs,submissions,
        accepted:readAccepted(db,current.grant),launch,automatic:routing,
        previousFailedAssignments:previousFailedAssignments(db,current.baseGrant,current.grant),
        previousResults:previousResultSummaries(db,current.view.context,current.grant)};
    },
    // Beta 1 (src/server.js readCurrentProject): the input draft that the host-owned continuation settings select, read
    // even after the project's revision has moved on, for example after the owner corrected a decision. Its exact bytes
    // are verified by SHA-256 in this workspace's own drafts store. It grants no seat anything and starts nothing.
    // Directive 010, part 3: the owner's read permits on this project that a carry from `revision` moves, and those it ends.
    // A permit counts when it names `revision` or an earlier revision the owner carried forward to it (Codex, RMSG-374d9d4a):
    // the same reader stays eligible along the whole chain. A completed-work read follows the carry (readCompleted); a
    // continuation read follows it only while its grant still gives the same assignment, path and digest
    // (readContinuation), and is named as ending otherwise. Each entry carries the permit's nonsecret identity, which
    // the carry's review digest binds. Nothing here grants anything: the reads check every condition again.
    permitsFor(taskId, revision){
      let live;
      try {live=JSON.parse(readFileSync(settingsFile,'utf8'));} catch {return {carried:[],ending:[]};}
      const reaches=access=>Boolean(access && access.taskId===taskId && clients.has(access.client) &&
        (access.revision===revision || revisionCarried(taskId,access.revision,revision)));
      const carried=[];
      const ending=[];
      const completed=live.completedRead;
      if (reaches(completed)) carried.push({kind:'completed-work read',client:completed.client,identity:{seat:completed.seat,
        revision:completed.revision,project:completed.project,receiptId:completed.receiptId,resultSha256:completed.resultSha256}});
      const read=live.continuationRead;
      if (reaches(read)) {
        const entry={kind:'continuation read',client:read.client,identity:{seat:read.seat,revision:read.revision,
          assignmentId:read.assignmentId,path:read.path,sha256:read.sha256}};
        if (continuationStillGranted(live.continuation,read,taskId)) carried.push({...entry,while:'its seat, assignment and selected file stay the same'});
        else ending.push(entry);
      }
      return {carried,ending};
    },
    selectedDraft(){
      if (closed) return null;
      let spec;
      try {spec=JSON.parse(readFileSync(settingsFile,'utf8')).continuation;} catch {return null;}
      if (!spec || !clients.has(spec.from) || typeof spec.path!=='string' || !hex.test(spec.sourceSha256 ?? '') || !hex.test(spec.revision ?? ''))
        return null;
      const sourceBinding=spec.sourceBinding ?? spec.binding;
      if (!hex.test(sourceBinding ?? '')) return null;
      try {
        const row=verifiedDraft(db,sourceBinding,spec.path,spec.sourceSha256);
        return {path:row.path,sha256:row.sha256,text:row.text,from:spec.from,selectedUnder:spec.revision};
      } catch {return null;}
    },
    approveAutomatic:automatic.approve,
    startHandoff:body=>launcher.start(body),
    async resultByReceipt(id) {
      const {context}=await boundContext(config.viewAs);
      return readResultById(db,context,id);
    },
    async assignWork(body) {
      const input=assignmentInput(body);
      const current=await successorView();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (stopped() || current.view.stopped || current.view.context.project.status!=='active') throw fail('PROJECT_STOPPED');
        if (!current.eligible) throw fail('PROJECT_WRITER_CHANGED',403);
        const result=saveOwnerAssignment(db,current.baseGrant,input);
        db.exec('COMMIT');
        return result;
      } catch(error){db.exec('ROLLBACK');throw error;}
    },
    async acceptChecked(body){
      if (!body || Object.keys(body).sort().join(',')!=='assignmentId,path,revision,sha256' ||
          !hex.test(body.sha256) || !hex.test(body.revision) || !hex.test(body.assignmentId))
        throw fail('INVALID_PROJECT_ACCEPTANCE',400);
      const current=await view(config.viewAs,true);
      const grant=current.grant;
      if (!grant || grant.assignmentId!==body.assignmentId || grant.revision!==body.revision || grant.path!==body.path)
        throw fail('PROJECT_CHANGED_REOPEN');
      if (automatic.receipt(grant.assignmentId)) throw fail('PROJECT_AUTOMATIC_RESULT');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (stopped() || current.view.stopped || current.view.context.project.status!=='active') throw fail('PROJECT_STOPPED');
        const result=acceptSubmission(db,grant,current.view.context,body.sha256);
        db.exec('COMMIT');
        return result;
      } catch(error){db.exec('ROLLBACK');throw error;}
    },
    start(origin,{automaticEnabled=true}={}) {
      if (closed) throw bindingError();
      for (const client of Object.keys(config.tokens)) {
        const token=randomBytes(32).toString('hex');
        tickets.set(token,client);
        const target=path.join(base,client+'.json'), tmp=target+'.tmp-'+randomBytes(8).toString('hex');
        writeFileSync(tmp, JSON.stringify({origin,token,handoffAvailable:Boolean(config.handoffAdapter && config.handoffs?.[client])}),{mode:0o600,flag:'wx'}); renameSync(tmp,target);
      }
      automatic.start(automaticEnabled);
    },
    stop(){if (closed) return;db.prepare("INSERT OR IGNORE INTO control VALUES ('stop')").run(); automatic.stop(); sessions.clear(); launcher.abort();},
    beginClose,
    close(){beginClose();if (!databaseClosed) {db.close();databaseClosed=true;}},
    async handle(action, headers, body) {
      const client=tickets.get(/^Bearer ([0-9a-f]{64})$/.exec(headers.authorization)?.[1]);
      const sid=headers['x-spiralmesh-project-session'];
      if (!client || typeof sid!=='string' || !/^[0-9a-f]{32}$/.test(sid)) throw fail('PROJECT_SIGN_IN_REQUIRED',403);
      const session=client+':'+sid;
      if (!body || typeof body!=='object' || Array.isArray(body)) throw fail('INVALID_PROJECT_REQUEST',400);
      if (action==='read-continuation' || action==='read-completed') {
        if (Object.keys(body).length) throw fail('INVALID_PROJECT_REQUEST',400);
        if (headers['x-spiralmesh-handoff-assignment']!==undefined || headers['x-spiralmesh-handoff-token']!==undefined)
          throw fail('PROJECT_READ_NOT_GRANTED',403);
        return action==='read-continuation' ? readContinuation(client) : readCompleted(client);
      }
      if (action==='open' && Object.keys(body).length===0) {
        const current=await view(client);
        if (closed) throw bindingError();
        launcher.checkClient(current,client,action,headers,body);
        if (sessions.size>=64) sessions.delete(sessions.keys().next().value);
        sessions.set(session,{binding:current.binding,packet:current.view.context.packet_sha256,
          assignment:current.grant?.assignmentId,expires:Date.now()+20*60_000});
        return current.view;
      }
      const fields=Object.keys(body).sort().join(',');
      if (action==='propose') {
        if (fields!=='path,text' || typeof body.text!=='string' || !body.text.trim() ||
            !body.text.isWellFormed() || Buffer.byteLength(body.text)>maxFile) throw fail('INVALID_PROJECT_DRAFT',400);
      } else if (action==='handoff') {
        if (fields!=='path,sha256' || typeof body.sha256!=='string' || !hex.test(body.sha256))
          throw fail('INVALID_PROJECT_HANDOFF',400);
      } else throw fail('INVALID_PROJECT_REQUEST',400);
      const prior=sessions.get(session);
      if (!prior || prior.expires<=Date.now() || stopped()) throw fail('PROJECT_OPEN_REQUIRED');
      const current=await view(client);
      if (closed || stopped() || current.view.stopped || current.view.context.project.status!=='active' || prior!==sessions.get(session) ||
          prior.expires<=Date.now() || prior.binding!==current.binding || prior.packet!==current.view.context.packet_sha256)
        throw fail('PROJECT_CHANGED_REOPEN');
      launcher.checkClient(current,client,action,headers,body);
      if (current.grant?.previousAssignmentId && action==='propose' && body.path===current.protectedPath &&
          !headers['x-spiralmesh-handoff-assignment']) throw fail('PROJECT_HANDOFF_TOKEN_REQUIRED',403);
      if (!current.view.files.some(f=>f.path===body.path)) throw fail('PROJECT_FILE_OUT_OF_SCOPE',403);
      const isContinued=body.path===current.protectedPath;
      if (prior.assignment!==current.grant?.assignmentId) throw fail('PROJECT_CHANGED_REOPEN');
      if (isContinued && !current.eligible) throw fail('PROJECT_WRITER_CHANGED',403);
      if (action==='handoff') {
        const row=db.prepare('SELECT text FROM drafts WHERE binding=? AND path=? AND sha256=?').get(current.binding,body.path,body.sha256);
        if (!row || hash(row.text)!==body.sha256) throw fail('PROJECT_DRAFT_UNAVAILABLE');
        return offerProjectHandoff(config,{client,taskId:config.taskId,binding:current.binding,
          sourceSeat:current.view.context.source.seat,path:body.path,artifactSha256:body.sha256});
      }
      // A proposal can never replace project files or declare a task complete. The person can inspect
      // its exact bytes in the workspace. A duplicate submission produces the same local draft.
      const digest=hash(body.text);
      const existing=db.prepare('SELECT 1 FROM drafts WHERE binding=? AND path=? AND sha256=?').get(current.binding,body.path,digest);
      if (!existing && db.prepare('SELECT count(*) AS n FROM drafts WHERE binding=?').get(current.binding).n>=32)
        throw fail('PROJECT_DRAFT_LIMIT');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (stopped()) throw fail('PROJECT_STOPPED');
        const approval=isContinued && automatic.receipt(current.grant.assignmentId);
        const completed=isContinued && readAccepted(db,current.grant);
        if (completed && !(approval && completed.sha256===digest)) throw fail('PROJECT_RESULT_ALREADY_ACCEPTED');
        db.prepare('INSERT OR IGNORE INTO drafts(binding,path,sha256,text) VALUES (?,?,?,?)').run(current.binding,body.path,digest,body.text);
        if (isContinued) {
          recordSubmission(db,current.grant,client,current.view.context.source.seat,sid,prior.packet,digest);
          if (approval) acceptSubmission(db,current.grant,current.view.context,digest,approval);
        }
        db.exec('COMMIT');
      } catch(error){db.exec('ROLLBACK');throw error;}
      return {status:'draft_saved',path:body.path,sha256:digest,accepted:false};
    },
  };
}
