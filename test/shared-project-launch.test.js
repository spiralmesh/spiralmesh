import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {openSharedProject} from '../src/shared-project.js';

const sha=text=>createHash('sha256').update(text).digest('hex');

async function fixture(t,prepare) {
  const dir=mkdtempSync(path.join(os.tmpdir(),'shared-brain-start-'));
  const config={taskId:'T-1234abcd',viewAs:'codex',tokens:{codex:'test',claude:'test'}};
  const files=[{id:'a',path:'todo.md',sha256:sha('baseline')}];
  const workspace='example-workspace', bindings={project:1};
  const root=path.join(dir,'projects',config.taskId);
  const settings=path.join(dir,'shared-project.json');
  const writeSettings=()=>writeFileSync(settings,JSON.stringify(config));
  const state={revision:sha('revision 1'),writer:'seat-claude',stop:false};
  const binding=()=>sha(JSON.stringify([workspace,config.taskId,state.revision,bindings,files]));
  const context=async (_,client)=>({ok:true,source:{workspace,seat:'seat-'+client,bindings},limits:{stop:state.stop?'stopped':'unverified'},
    project:{task_id:config.taskId,revision:state.revision,status:'active'},
    packet_sha256:sha(state.revision+client),work:{writer:state.writer,artifacts:files}});
  mkdirSync(root,{recursive:true});writeFileSync(path.join(root,'todo.md'),'baseline');writeSettings();
  let app;
  const reopen=(options)=>{app?.close();app=openSharedProject(dir,context,prepare);app.start('http://127.0.0.1:11235',options);};
  const auth=(client)=>({authorization:'Bearer '+JSON.parse(readFileSync(path.join(dir,'shared-project',client+'.json'))).token,
    'x-spiralmesh-project-session':(client==='claude'?'a':'b').repeat(32)});
  const inspections=[];
  reopen();t.after(()=>{app.close();for (const db of inspections) db.close();rmSync(dir,{recursive:true,force:true});});
  const source='a useful unfinished file';
  await app.handle('open',auth('claude'),{});
  await app.handle('propose',auth('claude'),{path:'todo.md',text:source});
  state.writer='seat-codex';
  config.continuation={from:'claude',to:'codex',toSeat:state.writer,revision:state.revision,binding:binding(),path:'todo.md',
    sourceSha256:sha(source),assignment:'Finish the file using the current decision.',checks:[{id:'done',kind:'contains',arg:'complete'}]};
  writeSettings();
  const {launch}=await app.ownerView();
  const {assignmentId,revision,sourceSha256}=launch;
  return {get app(){return app;},state,config,root,dir,inspections,auth,reopen,writeSettings,
    body:{assignmentId,revision,path:'todo.md',sourceSha256,payer:'chatgpt-plan'}};
}

test('Start claims once, limits successor writes, and preserves the receipt across restart',async t=>{
  let preflights=0,starts=0,cap;
  const f=await fixture(t,async ()=>{preflights++;return {start(options){starts++;cap=options;return {};}};});
  const owner=()=>f.app.ownerView();
  assert.equal((await owner()).launch.state,'ready');assert.equal(preflights,0);
  for (const bad of [{payer:'api-key'},{assignmentId:sha('other')},{sourceSha256:sha('other')},{path:'other.md'},
      {revision:sha('other')},{command:'external program'}]) {
    await assert.rejects(f.app.startHandoff({...f.body,...bad}));
  }
  assert.equal(preflights,0);
  const results=await Promise.all(Array.from({length:8},()=>f.app.startHandoff(f.body)));
  assert.ok(results.every(r=>!r.available));assert.equal(preflights,1);assert.equal(starts,1);
  assert.equal((await owner()).launch.state,'dispatched');
  const codex=f.auth('codex');
  const tagged={...codex,'x-spiralmesh-handoff-assignment':f.body.assignmentId,'x-spiralmesh-handoff-token':cap.sessionToken};
  await f.app.handle('open',tagged,{});
  const submit=(headers,text)=>f.app.handle('propose',headers,{path:f.body.path,text});
  await assert.rejects(submit(codex,'complete'),{code:'PROJECT_HANDOFF_TOKEN_REQUIRED'});
  await assert.rejects(submit({...tagged,'x-spiralmesh-handoff-token':'a'.repeat(64)},'complete'),
    {code:'PROJECT_HANDOFF_TOKEN_INVALID'});
  await assert.rejects(f.app.handle('handoff',tagged,{path:f.body.path,sha256:f.body.sourceSha256}),{code:'PROJECT_HANDOFF_TOKEN_INVALID'});
  const {sha256}=await submit(tagged,'complete');
  assert.equal((await submit(tagged,'complete')).sha256,sha256);
  await assert.rejects(submit(tagged,'complete again'),{code:'PROJECT_HANDOFF_ALREADY_SUBMITTED'});
  assert.equal((await f.app.startHandoff(f.body)).state,'submitted');
  const approved=await f.app.acceptChecked({path:f.body.path,assignmentId:f.body.assignmentId,revision:f.body.revision,sha256});
  f.reopen();
  assert.deepEqual((await owner()).accepted,approved);
  assert.equal((await f.app.startHandoff(f.body)).state,'accepted');
  assert.equal(starts,1);assert.equal(preflights,1);
});

async function automaticFixture(t,prepare) {
  const f=await fixture(t,prepare);
  const task={previousAssignmentId:f.body.assignmentId,revision:f.body.revision,path:f.body.path,
    sourceSha256:f.body.sourceSha256,to:'codex',payer:'chatgpt-plan',
    assignment:'Finish the saved file.',checks:[{id:'done',kind:'contains',arg:'finished now'}]};
  const first='complete first review';
  await f.app.handle('open',f.auth('codex'),{});
  await f.app.handle('propose',f.auth('codex'),{path:task.path,text:first});
  const original=await f.app.acceptChecked({assignmentId:f.body.assignmentId,path:task.path,revision:task.revision,sha256:sha(first)});
  const inspect=new DatabaseSync(path.join(f.dir,'shared-project','drafts.sqlite'));
  f.inspections.push(inspect);
  return {f,task,original,inspect};
}

async function until(condition) {
  for (let step=0;step<160;step++) {if (condition()) return;await wait(25);}
  assert.fail('Timed out waiting for local dispatcher');
}

test('one approval runs without Start or polling, and one native submission makes a checked receipt that survives restart',async t=>{
  let preflight=0,starts=0,cap;
  const {f,task,original,inspect}=await automaticFixture(t,async()=>{preflight++;return {async start(o){await o.beforeSpawn();cap=o;starts++;}};});
  await assert.rejects(f.app.approveAutomatic({...task,payer:'api-key'}));
  const results=await Promise.all([f.app.approveAutomatic(task),f.app.approveAutomatic(task)]);
  assert.deepEqual(results[0],results[1]);
  const {assignmentId,approvalId}=results[0];
  const manual={...f.body,assignmentId};
  assert.equal(starts,0);
  await assert.rejects(f.app.startHandoff(manual),{code:'PROJECT_AUTOMATIC_ALREADY_APPROVED'});
  await f.app.handle('open',f.auth('codex'),{});
  const propose=(headers,text)=>f.app.handle('propose',headers,{path:task.path,text});
  await assert.rejects(propose(f.auth('codex'),'finished now'),{code:'PROJECT_HANDOFF_TOKEN_REQUIRED'});
  assert.equal(inspect.prepare('SELECT COUNT(*) n FROM shared_results WHERE assignment=?').get(assignmentId).n,0);
  await until(()=>starts===1);
  assert.equal(preflight,1);
  const native={...f.auth('codex'),'x-spiralmesh-handoff-assignment':assignmentId,'x-spiralmesh-handoff-token':cap.sessionToken};
  const view=await f.app.handle('open',native,{});
  assert.ok(view.drafts.some(d=>d.text==='a useful unfinished file' && d.sha256===task.sourceSha256));
  assert.equal(view.continuation.assignment,task.assignment);
  await assert.rejects(propose({...native,'x-spiralmesh-handoff-token':'0'.repeat(64)},'finished now'),{code:'PROJECT_HANDOFF_TOKEN_INVALID'});
  await propose(native,'finished now');await propose(native,'finished now');
  const result=(await f.app.ownerView()).accepted;
  assert.equal(result.receipt.decision,'checks_passed');assert.equal(result.receipt.decisionSource,'automatic-checks');
  assert.equal(result.receipt.acceptedAt,undefined);
  assert.equal(result.receipt.automaticHandoff.approvalId,approvalId);
  assert.equal(result.receipt.automaticHandoff.maxLaunches,1);
  assert.equal(result.receipt.automaticHandoff.payer,'chatgpt-plan');
  assert.equal(result.receipt.automaticHandoff.assignmentId,assignmentId);
  assert.equal(result.receipt.sourceSha256,task.sourceSha256);
  f.reopen();
  assert.deepEqual(await f.app.resultByReceipt(result.receipt.receiptId),result);
  assert.deepEqual(await f.app.resultByReceipt(original.receipt.receiptId),original);
  assert.equal((await f.app.ownerView()).automatic.state,'completed');
  assert.deepEqual(await f.app.approveAutomatic(task),results[0]);
  await wait(50);
  for (const table of ['shared_auto_approvals','shared_launches','shared_submissions','shared_results'])
    assert.equal(inspect.prepare('SELECT count(*) n FROM '+table+' WHERE assignment=?').get(assignmentId).n,1);
  assert.equal(starts,1);assert.equal(preflight,1);
});

test('a queued approval waits for its exact saved bytes, survives offline reopen, and dispatches when they return without any client request',async t=>{
  let starts=0,preflights=0;
  const {f,task,inspect}=await automaticFixture(t,async()=>{preflights++;return {start(){starts++;}};});
  const {assignmentId}=await f.app.approveAutomatic(task);
  f.reopen({automaticEnabled:false});
  await assert.rejects(f.app.approveAutomatic(task),{code:'PROJECT_AUTOMATIC_DISABLED'});
  const row=inspect.prepare('SELECT * FROM drafts WHERE sha256=?').get(task.sourceSha256);
  inspect.prepare('DELETE FROM drafts WHERE sha256=?').run(task.sourceSha256);
  await wait(50);assert.equal(preflights,0);
  f.reopen();
  const state=()=>inspect.prepare('SELECT state,reason FROM shared_auto_approvals WHERE assignment=?').get(assignmentId);
  await until(()=>state().reason==='PROJECT_DRAFT_UNAVAILABLE');
  assert.equal(starts,0);assert.equal(preflights,0);
  inspect.prepare('INSERT INTO drafts(binding,path,sha256,text) VALUES (?,?,?,?)').run(row.binding,row.path,row.sha256,row.text);
  await until(()=>starts===1);
  assert.equal(preflights,1);
});

test('Stop, changed writer and changed source during preflight prevent automatic launch, including after restart',async t=>{
  for (const change of ['stop','writer','source']) {
    let starts=0,mutate;
    const {f,task,inspect}=await automaticFixture(t,async()=>{mutate();return {start(){starts++;}};});
    mutate=()=>{if (change==='stop') f.app.stop();else if (change==='writer') f.state.writer='seat-claude';
      else { f.config.continuation.sourceSha256=sha('different saved bytes');f.writeSettings(); }};
    const {assignmentId}=await f.app.approveAutomatic(task);
    const state=()=>inspect.prepare('SELECT state,reason FROM shared_auto_approvals WHERE assignment=?').get(assignmentId);
    await until(()=>state().state!=='queued');
    assert.equal(state().state,change==='stop'?'stopped':'blocked');
    assert.equal(starts,0);
    f.reopen();await wait(50);assert.equal(starts,0);
  }
});

test('a Connector Stop retires a queued route even while its approved source is missing',async t=>{
  let starts=0;
  const {f,task,inspect}=await automaticFixture(t,async()=>({start(){starts++;}}));
  const {assignmentId}=await f.app.approveAutomatic(task);
  inspect.prepare('DELETE FROM drafts WHERE sha256=?').run(task.sourceSha256);
  f.state.stop=true;
  await until(()=>inspect.prepare('SELECT state FROM shared_auto_approvals WHERE assignment=?').get(assignmentId).state==='stopped');
  assert.equal(starts,0);
});

test('a signed-out local preflight can resume its sole approval after plan sign-in without reserving an extra launch',async t=>{
  let signedIn=false,preflights=0,starts=0;
  const {f,task,inspect}=await automaticFixture(t,async()=>{
    preflights++;
    if (!signedIn) throw Object.assign(new Error('Signed-in ChatGPT plan required'),{code:'CODEX_CHATGPT_SIGN_IN_REQUIRED'});
    return {async start({beforeSpawn}){await beforeSpawn();starts++;}};
  });
  const {assignmentId}=await f.app.approveAutomatic(task);
  await until(()=>inspect.prepare('SELECT reason FROM shared_auto_approvals WHERE assignment=?').get(assignmentId).reason==='CODEX_CHATGPT_SIGN_IN_REQUIRED');
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_launches WHERE assignment=?').get(assignmentId).n,0);
  signedIn=true;
  await until(()=>starts===1);assert.equal(preflights,2);
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_auto_approvals WHERE assignment=?').get(assignmentId).n,1);
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_launches WHERE assignment=?').get(assignmentId).n,1);
});

// F-W8: a Codex check that ran out of time twice waits and is tried again, as a missing sign-in does.
test('a local preflight whose Codex check ran out of time twice waits and resumes its sole approval',async t=>{
  let slow=true,preflights=0,starts=0;
  const {f,task,inspect}=await automaticFixture(t,async()=>{
    preflights++;
    if (slow) throw Object.assign(new Error('The Codex check took too long twice'),{code:'CODEX_CHECK_TIMED_OUT'});
    return {async start({beforeSpawn}){await beforeSpawn();starts++;}};
  });
  const {assignmentId}=await f.app.approveAutomatic(task);
  await until(()=>inspect.prepare('SELECT reason FROM shared_auto_approvals WHERE assignment=?').get(assignmentId).reason==='CODEX_CHECK_TIMED_OUT');
  assert.equal(inspect.prepare('SELECT state FROM shared_auto_approvals WHERE assignment=?').get(assignmentId).state,'queued');
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_launches WHERE assignment=?').get(assignmentId).n,0);
  slow=false;
  await until(()=>starts===1);assert.equal(preflights,2);
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_launches WHERE assignment=?').get(assignmentId).n,1);
});

test('uncertain native start cannot repeat, failed native checks produce no passing receipt or manual exception',async t=>{
  for (const mode of ['uncertain','bad-file']) {
    let starts=0,cap;
    const {f,task,inspect}=await automaticFixture(t,async()=>({start(o){starts++;cap=o;if (mode==='uncertain') throw Error('lost process reply');}}));
    const {assignmentId}=await f.app.approveAutomatic(task);
    await until(()=>starts===1);
    if (mode==='bad-file') {
      const native={...f.auth('codex'),'x-spiralmesh-handoff-assignment':assignmentId,'x-spiralmesh-handoff-token':cap.sessionToken};
      await f.app.handle('open',native,{});const failed='missing the required words';
      await f.app.handle('propose',native,{path:task.path,text:failed});
      assert.equal((await f.app.ownerView()).submissions[0].checks.status,'failed');
      await assert.rejects(f.app.acceptChecked({assignmentId,revision:task.revision,path:task.path,sha256:sha(failed)}),
        {code:'PROJECT_AUTOMATIC_RESULT'});
    }
    f.reopen();await f.app.approveAutomatic(task);await wait(50);assert.equal(starts,1);
    assert.equal(inspect.prepare('SELECT count(*) n FROM shared_results WHERE assignment=?').get(assignmentId).n,0);
    assert.equal((await f.app.ownerView()).automatic.state,mode==='bad-file'?'checks_failed':'uncertain');
    if (mode==='bad-file') {
      await assert.rejects(f.app.approveAutomatic({...task,previousAssignmentId:assignmentId}),{code:'PROJECT_REVISED_TASK_REQUIRED'});
      const {payer,...fresh}=task;
      await f.app.assignWork({...fresh,previousAssignmentId:assignmentId,assignment:'Explicitly correct the missing words.'});
      f.reopen();const after=await f.app.ownerView();
      assert.equal(after.automatic,null);
      assert.equal(after.previousFailedAssignments[0].text,'missing the required words');
      assert.equal(after.previousFailedAssignments[0].checks.status,'failed');
      assert.equal(after.previousFailedAssignments[0].assignmentId,assignmentId);
      assert.equal(after.previousFailedAssignments[0].sha256,sha('missing the required words'));
      await wait(50);assert.equal(starts,1);
    }
  }
});

test('beginClose suspends an approved preflight before spawn while preserving its pending permission for restart',async t=>{
  let resume,preflights=0,starts=0;
  const {f,task,inspect}=await automaticFixture(t,async()=>{
    preflights++;if (preflights===1) await new Promise(resolve=>{resume=resolve;});
    return {async start({beforeSpawn}){await beforeSpawn();starts++;}};
  });
  const {assignmentId}=await f.app.approveAutomatic(task);
  await until(()=>resume);
  f.app.beginClose();f.app.beginClose();resume();await wait(50);
  assert.equal(starts,0);
  assert.equal(inspect.prepare('SELECT count(*) n FROM shared_launches WHERE assignment=?').get(assignmentId).n,0);
  f.reopen();await until(()=>starts===1);assert.equal(preflights,2);
});

test('the owner assigns fresh work without dispatch, then reopens both accepted versions after restart',async t=>{
  let starts=0,cap;
  const f=await fixture(t,async()=>({start(options){starts++;cap=options;return {};}}));
  const previous=f.body.assignmentId;
  const input={previousAssignmentId:previous,revision:f.body.revision,path:f.body.path,sourceSha256:f.body.sourceSha256,
    to:'codex',assignment:'Replace the private heading with the public heading.',
    checks:[{id:'add',kind:'contains',arg:'Public checklist'},{id:'omit',kind:'not_contains',arg:'private heading'}]};
  const propose=(headers,text)=>f.app.handle('propose',headers,{path:input.path,text});
  const accept=(assignmentId,text)=>f.app.acceptChecked({assignmentId,path:input.path,revision:input.revision,sha256:sha(text)});
  await assert.rejects(f.app.assignWork(input),{code:'PROJECT_PREVIOUS_RESULT_REQUIRED'});
  await f.app.handle('open',f.auth('codex'),{});
  await propose(f.auth('codex'),'complete first review');
  const first=await accept(previous,'complete first review');
  for (const changed of [{sourceSha256:sha('wrong file')},{previousAssignmentId:sha('stale')},{path:'other.md'},
    {to:'claude'},{checks:[]},{checks:[{id:'x',kind:'not_contains',arg:'any'}]},{payer:'plan'}]) {
    await assert.rejects(f.app.assignWork({...input,...changed}));
  }
  const concurrent=await Promise.allSettled([f.app.assignWork(input),f.app.assignWork(input)]);
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);
  const {assignmentId}=concurrent.find(r=>r.status==='fulfilled').value;
  assert.notEqual(assignmentId,previous);assert.equal(starts,0);
  f.reopen();
  const ready=await f.app.ownerView();
  assert.equal(ready.accepted,null);assert.equal(ready.continuation.assignmentId,assignmentId);
  assert.equal(ready.continuation.assignment,input.assignment);
  assert.ok(ready.drafts.some(d=>d.sha256===input.sourceSha256 && sha(d.text)===d.sha256));
  assert.equal(ready.previousResults[0].receiptId,first.receipt.receiptId);
  assert.deepEqual(await f.app.resultByReceipt(first.receipt.receiptId),first);
  await f.app.handle('open',f.auth('codex'),{});
  const final='Public checklist';
  await assert.rejects(propose(f.auth('codex'),final),{code:'PROJECT_HANDOFF_TOKEN_REQUIRED'});
  await f.app.startHandoff({...f.body,assignmentId});
  const native={...f.auth('codex'),'x-spiralmesh-handoff-assignment':assignmentId,'x-spiralmesh-handoff-token':cap.sessionToken};
  await f.app.handle('open',native,{});
  await propose(native,final);
  const second=await accept(assignmentId,final);
  assert.notEqual(second.receipt.receiptId,first.receipt.receiptId);
  assert.equal(second.receipt.assignment,input.assignment);
  assert.deepEqual(second.receipt.criteria.map(c=>c.kind),['contains','not_contains']);
  f.reopen();
  assert.deepEqual(await f.app.resultByReceipt(first.receipt.receiptId),first);
  assert.deepEqual(await f.app.resultByReceipt(second.receipt.receiptId),second);
  assert.deepEqual((await f.app.ownerView()).accepted,second);
  assert.equal(starts,1);
  f.state.stop=true;
  await assert.rejects(f.app.assignWork({...input,previousAssignmentId:assignmentId}),{code:'PROJECT_STOPPED'});
  f.state.stop=false;f.state.writer='other seat';
  await assert.rejects(f.app.assignWork({...input,previousAssignmentId:assignmentId}),{code:'PROJECT_WRITER_CHANGED'});
});

test('Start rechecks the Connector writer, correction, actual bytes and Stop after preflight',async t=>{
  let starts=0,preflightChange=()=>{};
  const f=await fixture(t,async ()=>{preflightChange();return {start(){starts++;}};});
  const attempt=()=>f.app.startHandoff(f.body);
  preflightChange=()=>{f.state.writer='seat-claude';};
  await assert.rejects(attempt(),{code:'PROJECT_CHANGED_REOPEN'});f.state.writer='seat-codex';
  preflightChange=()=>{f.config.continuation.assignment='Use the owner’s revised decision.';f.writeSettings();};
  const original=f.config.continuation.assignment;
  await assert.rejects(attempt(),{code:'PROJECT_CHANGED_REOPEN'});f.config.continuation.assignment=original;f.writeSettings();
  preflightChange=()=>{f.config.tokens.codex='new-seat-connection';f.writeSettings();};
  await assert.rejects(attempt(),{code:'PROJECT_CHANGED_REOPEN'});f.config.tokens.codex='test';f.writeSettings();
  preflightChange=()=>{writeFileSync(path.join(f.root,'todo.md'),'changed baseline');};
  await assert.rejects(attempt(),{code:'PROJECT_FILE_UNVERIFIED'});writeFileSync(path.join(f.root,'todo.md'),'baseline');
  preflightChange=()=>{f.state.stop=true;};
  await assert.rejects(attempt(),{code:'PROJECT_STOPPED'});f.state.stop=false;
  preflightChange=()=>{f.app.stop();};
  await assert.rejects(attempt(),{code:'PROJECT_STOPPED'});f.reopen();
  assert.equal((await f.app.ownerView()).launch.state,'stopped');
  await assert.rejects(attempt(),{code:'PROJECT_STOPPED'});assert.equal(starts,0);
});

test('an uncertain dispatch cannot replay on restart and a failed preflight consumes no Start',async t=>{
  let preflights=0,starts=0;
  const f=await fixture(t,async ()=>{
    if (++preflights===1) throw Object.assign(Error('local sign-in needed'),{code:'SIGN_IN_REQUIRED'});
    return {start(){starts++;throw Error('lost child response');}};
  });
  await assert.rejects(f.app.startHandoff(f.body),{code:'SIGN_IN_REQUIRED'});
  assert.equal((await f.app.ownerView()).launch.state,'ready');
  await assert.rejects(f.app.startHandoff(f.body),{code:'PROJECT_START_UNCONFIRMED'});
  assert.equal((await f.app.ownerView()).launch.state,'uncertain');
  f.reopen();
  assert.equal((await f.app.startHandoff(f.body)).state,'uncertain');
  assert.equal(starts,1);assert.equal(preflights,2);
});

test('a local Stop signals an already active client and survives service restart',async t=>{
  let signal;
  const f=await fixture(t,async ()=>({start(options){signal=options.signal;return {};}}));
  await f.app.startHandoff(f.body);
  assert.equal(signal.aborted,false);f.app.stop();assert.equal(signal.aborted,true);
  f.reopen();await assert.rejects(f.app.startHandoff(f.body),{code:'PROJECT_STOPPED'});
});

test('a writer reassignment during the native account check prevents the actual spawn',async t=>{
  let spawns=0;
  const f=await fixture(t,async ()=>({async start({beforeSpawn}){
    f.state.writer='seat-claude';
    await beforeSpawn();
    spawns++;
  }}));
  await assert.rejects(f.app.startHandoff(f.body),{code:'PROJECT_START_UNCONFIRMED'});
  f.state.writer='seat-codex';
  assert.equal((await f.app.startHandoff(f.body)).available,false);
  assert.equal(spawns,0);
});
