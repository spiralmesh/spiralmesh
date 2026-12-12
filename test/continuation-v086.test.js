import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {digest,sha256Hex} from '../src/canon.js';
import {IMAGE} from '../src/project-command.js';
import {LOCAL_MODEL_DIGEST} from '../src/adapters/local-project.js';
import {readFile,readdir} from 'node:fs/promises';
import {verifyReceipt} from '../src/jobs.js';
import {projectContextValid} from '../src/developer-job.js';
import {developerSource} from '../src/project-router-v2.js';
import {fakes,PERSON,quiet,refusedWith,rev,setup,start} from './job_helpers.js';

const fixture = new URL('../examples/workshop-recovery/',import.meta.url);
const files = Object.fromEntries(await Promise.all((await readdir(fixture)).map(async name=>[name,await readFile(new URL(name,fixture),'utf8')])));
const request = JSON.parse(files['spiralmesh-project.json']).changes[0].request;
const project = {files,request};
const source = developerSource(project);
const approvedCheck = {request,command:source.acceptance.command,filesDigest:source.baselineDigest};
const spec = {projectId:'static-project-repair',project,approvedCheck,autoContinue:true};
const ticket = ()=>{};
const localDocker=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
const available=spawnSync('docker',['--host',localDocker,'image','inspect',IMAGE],{stdio:'ignore',timeout:8000,windowsHide:true}).status===0;
const needsImage={skip:available ? false : 'Requires the pinned local Docker image for real project checks.'};

async function connections(w) {
  const primary = await w.engine.addConnection(PERSON,{kind:'manual',label:'Codex terminal (MCP)'});
  return {primary,...await fakes(w.engine)};
}

test('changed command, project bytes, native billing and fake-secret input cannot pass the preflight',async()=>{
  const w=setup();
  const {primary,c}=await connections(w);
  const base={...spec,builder:primary.id,checker:c.id};
  await refusedWith(w.engine.createJob(PERSON,{...base,approvedCheck:{...approvedCheck,command:['node','other.mjs']}}),'BAD_JOB');
  await refusedWith(w.engine.createJob(PERSON,{...base,approvedCheck:{...approvedCheck,filesDigest:'0'.repeat(64)}}),'BAD_JOB');
  await refusedWith(w.engine.createJob(PERSON,{...base,strictTotalSpend:true}),'ROUTE_NOT_BOUNDED');
  const fakeKey='sk-proj-'+'A'.repeat(29);
  await refusedWith(w.engine.createJob(PERSON,{...base,project:{...project,files:{...files,'note.txt':fakeKey}}}),'BAD_JOB');
  assert.equal(Object.keys(w.engine.state.jobs).length,0);
  assert.ok(!JSON.stringify(w.engine.state).includes(fakeKey));
});

test('a terminal can checkpoint during work; recovery uses that exact edit, fences the old writer and preserves executed evidence across restart',needsImage,async()=>{
  const w=setup();
  const {primary,c,x}=await connections(w);
  const originalCall=w.fake.call;
  w.fake.call=async args=>{
    if(args.connection.id!==x.id) return originalCall(args);
    const packet=JSON.parse(args.user.slice(args.user.indexOf('{')));
    const partial=packet.continuation.unfinishedDraft;
    assert.equal(JSON.parse(partial.content).timeout,110);
    const ack=args.system.match(/must be exactly: ([0-9a-f]{16})/)[1];
    const candidate=partial.content.replace('"timeout": 110','"timeout": 90');
    return {text:JSON.stringify({ack,candidate,notes:'Controlled continuation from the saved edit.',
      contextUse:{priorAttemptId:partial.attemptId,baselineDigest:packet.continuation.baselineDigest,requirementRevision:packet.requirementRevision}})};
  };
  const job=await start(w.engine,primary,c,{...spec,backups:[x.id]});
  const id=job.id, attempt=job.attempts[0].id;
  const update=text=>w.engine.terminalCheckpoint(id,attempt,text,ticket,'codex');
  await refusedWith(update(files[source.editableFile]),'NOT_WAITING');
  await w.engine.readTerminalTask(id,attempt,'codex',ticket);
  const original=files[source.editableFile];
  await update(original);
  const partial=original.replace('"timeout": 180','"timeout": 110');
  const receipt=await update(partial);
  assert.deepEqual(await update(partial),receipt);
  await refusedWith(update(original),'STALE_RESULT');
  assert.equal(w.engine.state.jobs[id].events.filter(e=>e.type==='terminal.checkpoint').length,2);
  await w.engine.reportInterruption(PERSON,id,{attemptId:attempt,kind:'quota_exhausted',...rev(w.engine,id)});
  await refusedWith(update(partial),'NOT_WAITING');
  await quiet(w.engine);
  const done=await w.engine.receipt(id);
  const recovery=done.attempts.find(a=>a.packet.continuation);
  assert.equal(recovery.packet.continuation.unfinishedDraft.hash,receipt.digest);
  assert.equal(recovery.packet.continuation.previousOutcome,'quota_exhausted');
  assert.equal(done.attempts[0].signalSource,'terminal_owner_report');
  assert.equal(done.billing.terminalModelCalls,null);
  assert.equal(done.billing.terminalProviderCostUsd,null);
  assert.equal(done.checkRuns.at(-1).status,'passed');
  assert.equal(done.reviews.some(r=>r.countsAsIndependent),false);
  assert.equal(done.job.status,'needs_decision');
  assert.equal((await verifyReceipt(done)).ok,true);
  const second=setup({store:w.store});
  await second.engine.init();
  assert.deepEqual(await second.engine.receipt(id),done);
  assert.equal(second.fake.calls.length,0);
});

test('an owner-reported native safety refusal is never recovered through an alternate account',needsImage,async()=>{
  const w=setup();
  const {primary,c,x}=await connections(w);
  const j=await start(w.engine,primary,c,{...spec,backups:[x.id]});
  const attempted=j.attempts[0].id;
  await w.engine.reportInterruption(PERSON,j.id,{attemptId:attempted,kind:'safety_refusal',...rev(w.engine,j.id)});
  const held=w.engine.view(j.id);
  assert.equal(held.status,'paused');
  assert.equal(held.attempts.length,1);
  assert.equal(held.attempts[0].error.kind,'safety_refusal');
  assert.equal(w.fake.calls.length,0);
  await refusedWith(w.engine.continueWith(PERSON,j.id,{role:'builder',connectionId:x.id,...rev(w.engine,j.id)}),'CONNECTION_NOT_ALLOWED');
});


test('a revised recovery keeps the same interrupted job and private draft; controlled local calls use up the original allowance',needsImage,async()=>{
  const identity={model:'article11:3.0',digest:LOCAL_MODEL_DIGEST};
  let observed;
  const worker={
    listModels:async()=>({models:[{id:identity.model,digest:identity.digest}]}),
    qualify:async()=>({...identity,format:'spiralmesh.local-ollama.v1',transport:'docker-network-none',runtimeId:'c'.repeat(64),tools:true}),
    async call({projectTurn}) {
      const {packet,ack}=projectTurn;
      observed=packet;
      const steps=[];
      async function record(step) { await projectTurn.recordStep(step); steps.push(step); }
      const path=packet.source.editableFile, prior=packet.continuation.unfinishedDraft;
      await record({tool:'read_file',path:'spiralmesh-project.json',sha256:packet.source.files['spiralmesh-project.json']});
      await projectTurn.beforeNext();
      await record({tool:'read_file',path,sha256:prior.hash});
      await projectTurn.beforeNext();
      let candidate=prior.content.replace('"timeout": 110','"timeout": 60');
      assert.equal((await projectTurn.checkCandidate(candidate)).status,'failed');
      await record({tool:'check_edit',path,sha256:await sha256Hex(candidate),status:'failed'});
      await projectTurn.beforeNext();
      candidate=candidate.replace('"max_rounds": 4','"max_rounds": 3');
      assert.equal((await projectTurn.checkCandidate(candidate)).status,'passed');
      await record({tool:'check_edit',path,sha256:await sha256Hex(candidate),status:'passed'});
      return {model:identity.model,text:JSON.stringify({ack,candidate,contextUse:{
        priorAttemptId:prior.attemptId,baselineDigest:packet.continuation.baselineDigest,requirementRevision:packet.requirementRevision}}),
        localTrace:{format:'spiralmesh.local-steps.v1',transport:'docker-network-none',calls:4,steps}};
    }
  };
  const w=setup({workers:{ollama:worker},syntheticTransport:true});
  const {primary,c}=await connections(w);
  const backup=await w.engine.addConnection(PERSON,{kind:'ollama',label:'Controlled local binding',baseUrl:'http://127.0.0.1:11434',model:identity.model,capabilities:['build']});
  assert.equal((await w.engine.testConnection(PERSON,backup.id)).qualifiedLocal,true);
  const j=await start(w.engine,primary,c,{...spec,autoContinue:false,backups:[backup.id],caps:{maxCalls:7,maxCostUsd:0.05,maxRepairRounds:1,maxMinutes:30}});
  const id=j.id,attemptId=j.attempts[0].id,changed=JSON.parse(files['spiralmesh-project.json']).changes[1].request;
  await w.engine.readTerminalTask(id,attemptId,'codex',ticket);
  await w.engine.terminalCheckpoint(id,attemptId,files[source.editableFile].replace('"timeout": 180','"timeout": 110'),ticket,'codex');
  await w.engine.reportInterruption(PERSON,id,{attemptId,kind:'overloaded',...rev(w.engine,id)});
  assert.deepEqual(w.engine.view(id).recoveryRequests,[changed]);
  const revised=developerSource({files,request:changed});
  const approval={request:changed,command:revised.acceptance.command,filesDigest:revised.baselineDigest};
  await refusedWith(w.engine.previewRequirement(PERSON,id,{request:changed,approvedCheck,...rev(w.engine,id)}),'BAD_JOB');
  const proposed=await w.engine.previewRequirement(PERSON,id,{request:changed,approvedCheck:approval,...rev(w.engine,id)});
  const decision=proposed.decisions.find(d=>d.kind==='recovery_requirement');
  await w.engine.decide(PERSON,id,{decisionId:decision.id,choice:'change_requirement',cardDigest:decision.requirementCard.digest,...rev(w.engine,id)});
  await w.engine.continueWith(PERSON,id,{role:'builder',connectionId:backup.id,...rev(w.engine,id)});
  await refusedWith(w.engine.terminalReply(id,attemptId,'{}',ticket,'codex'),'NOT_WAITING');
  await quiet(w.engine);
  const r=await w.engine.receipt(id);
  assert.equal(observed.goal,changed);
  assert.equal(observed.requirementRevision,2);
  assert.equal(observed.continuation.unfinishedDraft.requirementRevision,1);
  assert.equal(r.job.requirementRevision,2);
  assert.equal(r.job.status,'needs_decision');
  assert.equal(r.grants[0].expiresAt,r.grants[1].expiresAt);
  const local=r.attempts.find(a=>a.connectionId===backup.id);
  assert.deepEqual(local.localChecks.map(x=>[x.status,x.requirementRevision]),[['failed',2],['passed',2]]);
  assert.equal(local.localCallCount,4);
  assert.equal(r.costs.calls,6);
  assert.equal(r.costs.repairRounds,1);
  assert.equal(r.checkRuns.at(-1).status,'passed');
  assert.equal(r.reviews.some(review=>review.countsAsIndependent),false);
  assert.equal((await verifyReceipt(r)).ok,true);
  for (const tamper of [
    copy=>{copy.attempts.find(a=>a.connectionId===backup.id).localChecks[0].status='passed';},
    copy=>{copy.checkRuns.at(-1).execution.requirementRevision=1;},
    copy=>{copy.reviews.at(-1).countsAsIndependent=true;},
    copy=>{copy.attempts.find(a=>a.connectionId===backup.id).localSteps[0].path='foreign.txt';},
  ]) {
    const altered=structuredClone(r);
    tamper(altered); delete altered.payloadDigest; altered.payloadDigest=await digest(altered);
    assert.equal((await verifyReceipt(altered)).ok,false);
  }
});


for (const barrier of ['call allowance','Stop','original elapsed deadline']) {
  test('additional local generation respects '+barrier+' after terminal recovery',needsImage,async()=>{
    const id={model:'article11:3.0',digest:LOCAL_MODEL_DIGEST};
    let w,seen=0;
    const worker={
      listModels:async()=>({models:[{id:id.model,digest:id.digest}]}),
      qualify:async()=>({...id,format:'spiralmesh.local-ollama.v1',transport:'docker-network-none',runtimeId:'d'.repeat(64),tools:true}),
      async call({projectTurn}) {
        seen++;
        if (barrier==='Stop') await w.engine.stop(PERSON,projectTurn.packet.job.id);
        if (barrier==='original elapsed deadline') w.advance(31*60000);
        await projectTurn.beforeNext();
        seen++;
        throw Error('Should never begin a second inference.');
      }
    };
    w=setup({workers:{ollama:worker},syntheticTransport:true});
    const {primary,c}=await connections(w);
    const x=await w.engine.addConnection(PERSON,{kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:id.model,capabilities:['build']});
    await w.engine.testConnection(PERSON,x.id);
    const j=await start(w.engine,primary,c,{...spec,backups:[x.id],caps:{maxCalls:barrier==='call allowance'?2:7,maxMinutes:30,maxCostUsd:0.05}});
    await w.engine.reportInterruption(PERSON,j.id,{attemptId:j.attempts[0].id,kind:'quota_exhausted',...rev(w.engine,j.id)});
    await quiet(w.engine);
    const v=w.engine.view(j.id);
    assert.equal(seen,1);
    assert.equal(v.usage.calls,2);
    assert.equal(v.candidates.length,0);
    if(barrier==='Stop') assert.equal(v.status,'stopped');
    else assert.equal(v.blocked.reason,barrier==='call allowance'?'local_limit':'expired_reply');
  });
}


test('explicit local model decline stays a refusal across retry, alternate route and restart',needsImage,async()=>{
  const pin={model:'article11:3.0',digest:LOCAL_MODEL_DIGEST};
  const worker={
    listModels:async()=>({models:[{id:pin.model,digest:pin.digest}]}),
    qualify:async()=>({...pin,format:'spiralmesh.local-ollama.v1',transport:'docker-network-none',runtimeId:'c'.repeat(64),tools:true}),
    call:async()=>{throw Object.assign(Error('External body intentionally withheld'),{kind:'refused_by_model'});}
  };
  const w=setup({workers:{ollama:worker},syntheticTransport:true});
  const {b,c}=await fakes(w.engine);
  const local=await w.engine.addConnection(PERSON,{kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:pin.model,capabilities:['build']});
  await w.engine.testConnection(PERSON,local.id);
  const j=await start(w.engine,local,c,{...spec,backups:[b.id]});
  assert.equal(j.blocked.reason,'refused_by_model');
  assert.equal(j.attempts.length,1);
  assert.equal(j.attempts[0].error.message,'The model declined the request.');
  const restarted=setup({store:w.store,workers:{ollama:worker},syntheticTransport:true});
  await restarted.engine.init();
  await refusedWith(restarted.engine.retry(PERSON,j.id,rev(restarted.engine,j.id)),'CONNECTION_NOT_ALLOWED');
  await refusedWith(restarted.engine.continueWith(PERSON,j.id,{role:'builder',connectionId:b.id,...rev(restarted.engine,j.id)}),'CONNECTION_NOT_ALLOWED');
  assert.equal(restarted.fake.calls.length,0);
});

// Loop resistance 3 of 4 (the product owner's order, 2026-12-01): a genuinely improving attempt proceeds; ordinary reads and
// model latency inside the deadline are not recorded as a failure of the repair.
test('an improving local repair with ordinary reads and slow but on-time turns proceeds without a recorded failure',needsImage,async()=>{
  const identity={model:'article11:3.0',digest:LOCAL_MODEL_DIGEST};
  // The product's literal local endpoint; this worker is a stand-in and opens no connection.
  const localUrl='http://127.0.0.1:'+String(11433+1);
  let w;
  const worker={
    listModels:async()=>({models:[{id:identity.model,digest:identity.digest}]}),
    qualify:async()=>({...identity,format:'spiralmesh.local-ollama.v1',transport:'docker-network-none',runtimeId:'e'.repeat(64),tools:true}),
    async call({projectTurn}) {
      const {packet,ack}=projectTurn;
      const steps=[];
      const record=async step=>{await projectTurn.recordStep(step);steps.push(step);};
      const path=packet.source.editableFile, prior=packet.continuation.unfinishedDraft;
      await record({tool:'read_file',path:'spiralmesh-project.json',sha256:packet.source.files['spiralmesh-project.json']});
      w.advance(4*60000); await projectTurn.beforeNext();
      await record({tool:'read_file',path,sha256:prior.hash});
      w.advance(4*60000); await projectTurn.beforeNext();
      assert.equal((await projectTurn.checkCandidate(prior.content)).status,'failed');
      await record({tool:'check_edit',path,sha256:prior.hash,status:'failed'});
      w.advance(4*60000); await projectTurn.beforeNext();
      const candidate=prior.content.replace('"timeout": 110','"timeout": 90');
      assert.equal((await projectTurn.checkCandidate(candidate)).status,'passed');
      await record({tool:'check_edit',path,sha256:await sha256Hex(candidate),status:'passed'});
      return {model:identity.model,text:JSON.stringify({ack,candidate,contextUse:{priorAttemptId:prior.attemptId,
        baselineDigest:packet.continuation.baselineDigest,requirementRevision:packet.requirementRevision}}),
        localTrace:{format:'spiralmesh.local-steps.v1',transport:'docker-network-none',calls:4,steps}};
    }
  };
  w=setup({workers:{ollama:worker},syntheticTransport:true});
  const {primary,c}=await connections(w);
  const local=await w.engine.addConnection(PERSON,{kind:'ollama',label:'Controlled local binding',baseUrl:localUrl,model:identity.model,capabilities:['build']});
  assert.equal((await w.engine.testConnection(PERSON,local.id)).qualifiedLocal,true);
  const j=await start(w.engine,primary,c,{...spec,autoContinue:false,backups:[local.id],caps:{maxCalls:7,maxCostUsd:0.05,maxRepairRounds:1,maxMinutes:30}});
  const id=j.id,attemptId=j.attempts[0].id;
  await w.engine.readTerminalTask(id,attemptId,'codex',ticket);
  await w.engine.terminalCheckpoint(id,attemptId,files[source.editableFile].replace('"timeout": 180','"timeout": 110'),ticket,'codex');
  await w.engine.reportInterruption(PERSON,id,{attemptId,kind:'overloaded',...rev(w.engine,id)});
  await w.engine.continueWith(PERSON,id,{role:'builder',connectionId:local.id,...rev(w.engine,id)});
  await quiet(w.engine);
  const r=await w.engine.receipt(id);
  const turn=r.attempts.find(a=>a.connectionId===local.id);
  assert.equal(turn.state,'executed','the improving attempt was used');
  assert.equal(turn.error ?? null,null);
  assert.deepEqual(turn.localChecks.map(x=>x.status),['failed','passed']);
  assert.equal(r.failedApproaches.filter(f=>f.source.includes(turn.id)).length,0,'reads and slow turns are not failures');
  assert.equal(r.checkRuns.at(-1).status,'passed');
  assert.notEqual(r.job.blocked?.reason,'expired_reply');
  assert.ok(!r.attempts.some(a=>a.state==='uncertain'),'no turn was called uncertain');
  assert.equal((await verifyReceipt(r)).ok,true);
});

// The release lead's decision for every builder, for a terminal writer. It checkpoints a draft, then
// replies with the approved file unchanged: no version, no check run and no review. Its own checkpoint is no draft: the
// draft from before its step (none) is the job's draft again, and the record shows none.
// A step that checkpointed before this release has no kept draft: its own checkpoint stays the draft, and the live check and
// the record still agree.
for (const kept of [true,false])
  test('a terminal reply that returns the approved file makes no version, and its own checkpoint is no draft'+(kept?'':' unless no earlier draft was kept'),needsImage,async()=>{
    const w=setup();
    const {primary,c}=await connections(w);
    const job=await start(w.engine,primary,c,spec);
    const id=job.id,attempt=job.attempts[0].id;
    await w.engine.readTerminalTask(id,attempt,'codex',ticket);
    const original=files[source.editableFile],partial=original.replace('"timeout": 180','"timeout": 110');
    await w.engine.terminalCheckpoint(id,attempt,partial,ticket,'codex');
    if(!kept) delete w.engine.state.jobs[id].attempts[0].draftBefore;
    const ack=w.engine.state.jobs[id].attempts[0].ackToken;
    await w.engine.terminalReply(id,attempt,JSON.stringify({ack,candidate:original,notes:'Kept the approved file.'}),ticket,'codex');
    await quiet(w.engine);
    const state=w.engine.state.jobs[id],v=w.engine.view(id);
    assert.deepEqual([v.status,v.blocked?.reason,v.candidates.length,v.checkRuns.length,v.reviews.length],
      ['paused','approved_files_unchanged',0,0,0],JSON.stringify(v.blocked));
    assert.deepEqual(state.progress ? [state.progress.attemptId,state.progress.hash] : null,kept ? null : [attempt,await sha256Hex(partial)]);
    assert.equal(state.events.filter(e=>e.type==='terminal.checkpoint' && e.data.attemptId===attempt).length,1);
    assert.equal(await projectContextValid(state),true);
    const r=await w.engine.receipt(id);
    assert.deepEqual(r.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data),[{attemptId:attempt,hash:await sha256Hex(original)}]);
    assert.equal(r.unfinishedDraft?.attemptId,kept ? undefined : attempt);
    assert.equal(JSON.stringify(r).includes('draftBefore'),false);
    assert.equal((await verifyReceipt(r,w.engine.checkpoint(id))).ok,true);
  });
