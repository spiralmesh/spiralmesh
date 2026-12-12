import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { offerProjectHandoff, handedArtifactFor, inspectProjectHandoffs } from '../src/project-handoff.js';
import { openSharedProject } from '../src/shared-project.js';

const taskId = 'T-1234abcd', binding = 'b'.repeat(64), artifactSha256 = 'a'.repeat(64);
const sourceSeat='ps_'+'c'.repeat(32), toSeat='ps_'+'d'.repeat(32);
const fromAgent='CODEX_ACTIVE', toAgent='S18_TALLY_ACTIVE', file='folder/checklist.md';
const input={client:'codex', taskId, binding, sourceSeat, artifactSha256, path:file};
const target={client:'claude', taskId, binding, sourceSeat:toSeat};
const readerPath='D:/spiralmesh-demo/project1/native-demo/Read Shared Brain.cmd';
const granted={taskId, binding, sourceSeat, toSeat, fromAgent, toAgent, path:file, readerPath};
const realCli = process.env.SPIRALMESH_TEST_RELAY_CLI;
const pythonExe = process.env.SPIRALMESH_TEST_PYTHON;
const requiresRelay = !realCli || !pythonExe ? 'Supply installed Relay and Python for this optional adapter test.' : false;

function setup(t) {
  // Only this disposable home is used. The user's real Relay database, queues and wake tasks
  // are never opened by these tests, including when the actual Relay CLI is under test.
  const dir=mkdtempSync(path.join(os.tmpdir(),'sm-handoff-'));
  const relayHome=path.join(dir,'relay'), stateDir=path.join(dir,'project');
  mkdirSync(relayHome); mkdirSync(stateDir);
  writeFileSync(path.join(relayHome,'coord0240_policy.json'), JSON.stringify({
    schema:'article11.coord0240.runtime-policy.v1', unsigned_write_policy:'ACCEPT_LABEL_UNPROVEN',
    provenance_is_authority:false, key_generation_authorized:false}));
  writeFileSync(path.join(relayHome,'seat_key_registry.json'), JSON.stringify({
    schema:'article11.relay-seat-key-registry.v1', keys:[], revocations:[], status:'NO_OPERATIONAL_KEY'}));
  const receipts=path.join(dir,'adapter.jsonl');
  execFileSync(pythonExe,['-I','-B',realCli,'--home',relayHome,'init'],{windowsHide:true,stdio:'pipe'});
  const config={taskId, handoffs:{codex:{...granted}}, handoffAdapter:{pythonExe, relayCli:realCli, relayHome,stateDir, receipts}};
  const db=new DatabaseSync(path.join(relayHome,'relay.db'));
  t.after(()=>{db.close(); rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  return {config, db, receipts, dir};
}

test('cannot wake by claiming another seat, binding, job, file, recipient or fictional grant', async () => {
  const config={taskId,handoffs:{codex:{...granted}}};
  for (const attempt of [{...input,sourceSeat:toSeat},{...input,client:'claude'},{...input,binding:'f'.repeat(64)},
    {...input,taskId:'T-00000000'},{...input,path:'private.md'},{...input,artifactSha256:'not-a-digest'}]) {
    await assert.rejects(offerProjectHandoff(config,attempt), {code:'PROJECT_WAKE_NOT_GRANTED'});
  }
  for (const unauthorized of [{toAgent:'S2_CASE_ACTIVE'},{fromAgent:'S2_CASE_ACTIVE'},{toSeat:sourceSeat},
    {readerPath:'https://example.com/anything'},{readerPath:'C:/Users/example/native-demo/Read Shared Brain.cmd'},
    {readerPath:readerPath+' --other-text'}]) {
    await assert.rejects(offerProjectHandoff({...config,handoffs:{codex:{...granted,...unauthorized}}},input),
      {code:'PROJECT_WAKE_NOT_GRANTED'});
  }
  assert.deepEqual(handedArtifactFor(config,target),[]);
});

test('real Relay sends once, reconciles after restart, distinguishes notification from independent pickup',
  {skip:requiresRelay}, async t => {
  const {config,db,receipts}=setup(t);
  const report=()=>inspectProjectHandoffs(config,{binding,taskId});
  assert.deepEqual(await report(),[]);
  const ledgerFile=path.join(config.handoffAdapter.stateDir,'handoffs.sqlite');
  assert.equal(existsSync(ledgerFile),false);
  const [one]=await Promise.all([offerProjectHandoff(config,input),offerProjectHandoff(config,input)]);
  assert.equal(one.state,'relay_emitted');
  assert.equal((await report())[0].state,'relay_emitted');
  assert.deepEqual(await inspectProjectHandoffs(config,{taskId,binding:'e'.repeat(64)}),[]);
  const message=db.prepare('SELECT * FROM messages').get();
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
  assert.equal(count(),1);
  assert.match(message.body,/continue_this_project/);
  assert.ok(message.body.includes(readerPath));
  assert.ok(message.body.includes(artifactSha256));
  assert.ok(!message.body.includes(file));
  assert.ok(!message.body.includes(sourceSeat));
  assert.ok(!message.body.includes(toSeat));
  assert.equal(message.authority,'discussion');
  assert.deepEqual(handedArtifactFor(config,target),[{path:file,sha256:artifactSha256}]);
  for (const wrong of [{...target,sourceSeat:'ps_'+'e'.repeat(32)},{...target,client:'codex'},
    {...target,binding:'f'.repeat(64)},{...target,taskId:'T-00000000'}]) {
    assert.deepEqual(handedArtifactFor(config,wrong),[]);
  }
  assert.deepEqual(handedArtifactFor({...config,handoffs:{}},target),[]);
  assert.equal((await offerProjectHandoff(structuredClone(config),input)).messageId, one.messageId);
  assert.equal(count(),1);
  const otherReader={...config,handoffs:{codex:{...granted,readerPath:readerPath.replace('project1','project2')}}};
  await assert.rejects(offerProjectHandoff(otherReader,input),{code:'PROJECT_WAKE_GRANT_USED'});
  assert.deepEqual(handedArtifactFor(otherReader,target),[]);
  await assert.rejects(offerProjectHandoff(config,{...input,artifactSha256:'f'.repeat(64)}),{code:'PROJECT_WAKE_GRANT_USED'});
  // Simulate the sender dying between Relay commit and local receipt. The exact row is enough for an early recipient.
  const local=new DatabaseSync(path.join(config.handoffAdapter.stateDir,'handoffs.sqlite'));
  local.prepare("UPDATE offers SET state='intent', messageId=NULL,deliveryId=NULL").run(); local.close();
  assert.deepEqual(handedArtifactFor(config,target),[{path:file,sha256:artifactSha256}]);
  writeFileSync(receipts,JSON.stringify({event:'rang', at:new Date().toISOString(), keys:['relay:'+one.deliveryId]}));
  assert.equal((await report())[0].state,'adapter_received');
  // The read can corroborate an intent after a crash without updating even the local receipt.
  const audit=new DatabaseSync(ledgerFile,{readOnly:true});
  try { assert.equal(audit.prepare('SELECT state FROM offers').get().state,'intent'); }
  finally { audit.close(); }
  assert.equal((await offerProjectHandoff(config,input)).state,'adapter_received');
  db.prepare("UPDATE deliveries SET acknowledged_at=? WHERE delivery_id=?").run(new Date().toISOString(),one.deliveryId);
  assert.equal((await report())[0].state,'recipient_acknowledged');
  assert.equal((await offerProjectHandoff(config,input)).state,'recipient_acknowledged');
  const reply=JSON.parse(execFileSync(pythonExe,['-I','-B',realCli,'--home',config.handoffAdapter.relayHome,
    'send','--from-agent',toAgent,'--to',fromAgent,'--thread-id',message.thread_id,'--subject','Check result',
    '--body','This is a temporary adapter fixture.','--type','answer','--correlation-id',message.message_id],
    {encoding:'utf8',windowsHide:true}));
  const observed=await offerProjectHandoff(config,input);
  assert.equal(observed.state,'partner_replied'); assert.equal(observed.reply.messageId,reply.message_id);
  const [linked] = await report();
  assert.equal(linked.state,'partner_replied'); assert.equal(linked.reply.messageId,reply.message_id);
  assert.equal(linked.sha256, artifactSha256); assert.equal(linked.path,file);
  assert.equal(count(),2);
});

test('ambiguous child failures reserve the slot before trying, do not resend or disclose the file',
  {skip:requiresRelay}, async t => {
  const {config,db,dir}=setup(t);
  const script=path.join(dir,'relay.py'), marker=path.join(dir,'launches');
  writeFileSync(script, "from pathlib import Path\np=Path(__file__).with_name('launches')\nwith p.open('a') as f: f.write('x')\nraise SystemExit(2)");
  const bad={...config,handoffAdapter:{...config.handoffAdapter,relayCli:script}};
  assert.equal((await offerProjectHandoff(bad,input)).state,'outcome_unknown');
  assert.equal((await offerProjectHandoff(structuredClone(bad),input)).state,'outcome_unknown');
  assert.equal((await inspectProjectHandoffs(bad,{taskId,binding}))[0].state,'outcome_unknown');
  assert.ok(existsSync(marker)); assert.equal(readFileSync(marker,'utf8'),'x');
  assert.deepEqual(handedArtifactFor(bad,target),[]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,0);
});

test('the owner can inspect an earlier handoff receipt only in its original workspace and seat',
  {skip:requiresRelay}, async t => {
  const {config,db,dir}=setup(t);
  const old={workspace:'1'.repeat(32),revision:'2'.repeat(64),bindings:{project:1},artifacts:[]};
  const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const original=hash([old.workspace,taskId,old.revision,old.bindings,old.artifacts]);
  Object.assign(config,{viewAs:'codex',tokens:{claude:'unused',codex:'unused'}});
  Object.assign(config.handoffs.codex,{binding:original,history:structuredClone(old)});
  const emitted=await offerProjectHandoff(config,{...input,binding:original});
  assert.equal(emitted.state,'relay_emitted');
  let workspace=old.workspace, revision='3'.repeat(64), currentSeat=sourceSeat;
  const context=async (_config,client)=>({ok:true,source:{workspace,bindings:old.bindings,seat:client==='codex'?currentSeat:toSeat},
    project:{revision,status:'active',task_id:taskId},work:{artifacts:[]},packet_sha256:hash([workspace,revision])});
  writeFileSync(path.join(dir,'shared-project.json'),JSON.stringify(config));
  const app=openSharedProject(dir,context);
  try {
    const owner=await app.ownerView();
    assert.deepEqual(owner.drafts,[]);
    assert.equal(owner.handoffs.length,1);
    assert.equal(owner.handoffs[0].revisionScope,'earlier');
    assert.equal(owner.handoffs[0].messageId,emitted.messageId);
    assert.equal(owner.handoffs[0].sha256,artifactSha256);
    assert.equal(Object.hasOwn(owner.handoffs[0],'text'),false);
    app.start('http://127.0.0.1:12345');
    const peer=JSON.parse(readFileSync(path.join(dir,'shared-project','claude.json')));
    const peerView=await app.handle('open',{authorization:'Bearer '+peer.token,
      'x-spiralmesh-project-session':'f'.repeat(32)},{});
    assert.equal(Object.hasOwn(peerView,'handoffs'),false);
    assert.deepEqual(peerView.drafts,[]);
    workspace='4'.repeat(32); assert.deepEqual((await app.ownerView()).handoffs,[]); workspace=old.workspace;
    currentSeat=toSeat; assert.deepEqual((await app.ownerView()).handoffs,[]);
    currentSeat=undefined; assert.deepEqual((await app.ownerView()).handoffs,[]); currentSeat=sourceSeat;
    const now={taskId,binding:hash([workspace,taskId,revision,old.bindings,[]]),workspace,revision,sourceSeat};
    for (const history of [undefined, {...old,revision:'5'.repeat(64)}, {...old,workspace:'4'.repeat(32)}]) {
      const changed=structuredClone(config); changed.handoffs.codex.history=history;
      assert.deepEqual(await inspectProjectHandoffs(changed,now),[]);
    }
    for (const changed of [{...now,taskId:'T-00000000'},{...now,revision:undefined},
      {...now,workspace:undefined},{...now,revision:old.revision}]) {
      assert.deepEqual(await inspectProjectHandoffs(config,changed),[]);
    }
    assert.deepEqual(await inspectProjectHandoffs({...config,viewAs:'claude'},now),[]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,1);
  } finally { app.close(); }
});
