import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {atomicNativeSave} from '../src/native-save.js';
import {recoveryService,rcExample} from '../src/source-recovery-service.js';

test('native saver refuses linked files before consulting their contents',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sm-native-link-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'a.js'), alias=path.join(dir,'b.js');
  fs.writeFileSync(file,'owner');
  fs.linkSync(file,alias);
  assert.throws(()=>atomicNativeSave(dir,['b.js'],{path:'b.js',content:'change'},()=>{}),/SAVE_REFUSED/);
  assert.equal(fs.readFileSync(file,'utf8'),'owner');
  assert.deepEqual(fs.readdirSync(dir),['a.js','b.js']);
});

async function sourceEngine() {
  const example=rcExample();
  const project={...example,request:JSON.parse(example.files['spiralmesh-project.json']).changes[0].request};
  const engine={state:{jobs:{j:{project,revision:1,inflight:'a',autoContinue:true,allowedConnections:['l']}},connections:{
    l:{kind:'ollama',capabilities:['build'],baseUrl:'http://127.0.0.1:11434',model:'article11:3.0'}}},
    terminalTask(){return {deadline:Date.now()+10000};},clock:Date.now};
  // The pinned qualification is checked before preflight. Use the exact trusted fixture identity.
  const {LOCAL_MODEL_DIGEST}=await import('../src/adapters/local-project.js');
  const local=engine.state.connections.l;
  local.costBound='qualified_local';local.pin={digest:LOCAL_MODEL_DIGEST};
  local.localQualification={format:'spiralmesh.local-ollama.v1',model:local.model,digest:LOCAL_MODEL_DIGEST,transport:'docker-network-none',runtimeId:'a'.repeat(64),tools:true};
  return engine;
}

test('closing the service during preflight prevents a subsequent start',async()=>{
  const engine=await sourceEngine();
  let settle,preparing=false,launched=false;
  const service=recoveryService({engine,connectors:{leaseHeld:()=>false},attemptFiles:{prepare(){launched=true;}},
    readiness:()=>{preparing=true;return new Promise(r=>settle=r);},supervise(){launched=true;}});
  const pending=service.start('owner','j',{controlledInterruption:true,expectedRevision:1,attemptId:'a'});
  assert.equal(preparing,true);
  await service.close();settle({codex:{},docker:{},local:{}});
  await assert.rejects(pending,/SERVICE_CLOSED/);
  assert.equal(launched,false);
});

test('bounded trial checks the reviewer afresh before claiming the only native launch',async()=>{
  for(const review of [undefined,{}, {available:false}]) {
    const engine=await sourceEngine();
    engine.state.jobs.j.recoveryTrial={policy:'rc-native-local-v1'};
    let probes=0;
    engine.claimNativeTrialStart=()=>assert.fail('Native allowance claimed with unavailable reviewer');
    const service=recoveryService({engine,connectors:{leaseHeld:()=>false},
      attemptFiles:{prepare(){assert.fail('Input stage prepared despite failed preflight');}},
      readiness:async force=>{
        assert.equal(force,true);probes++;
        return {codex:{available:true,signedIn:true},docker:{available:true},local:{available:true},review};
      },supervise(){assert.fail('Native process launched despite failed preflight');}});
    const result=await service.start('owner','j',{controlledInterruption:true,expectedRevision:1,attemptId:'a'});
    assert.equal(result.payload.error,'PREREQUISITE_MISSING');assert.match(result.payload.detail,/reviewer/);assert.equal(probes,1);
    await service.close();
  }
});

test('the native read scope contains only source inputs, and recovery captures the separate private writer',async t=>{
  const engine=await sourceEngine(), project=engine.state.jobs.j.project;
  const {AttemptFiles}=await import('../src/attempt-files.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sm-scoped-source-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const manager=new AttemptFiles(root);
  const id={jobId:'j',attemptId:'a'};
  let captured;
  const service=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},
    readiness:async()=>({codex:{available:true,signedIn:true},docker:{available:true},local:{available:true}}),
    supervise(options){
      const {directory,saveDirectory,editableFiles}=options;
      assert.equal(path.dirname(directory),path.dirname(saveDirectory));
      assert.notEqual(directory,saveDirectory);
      const entries=fs.readdirSync(directory,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
        .map(e=>path.relative(directory,path.join(e.parentPath,e.name)).split(path.sep).join('/')).sort();
      assert.deepEqual(entries,[...editableFiles].sort());
      for(const name of Object.keys(project.files))assert.equal(fs.readFileSync(path.join(saveDirectory,name),'utf8'),project.files[name]);
      const target=editableFiles[0], content=project.files[target]+'\n// deterministic save control\n';
      assert.equal(atomicNativeSave(saveDirectory,editableFiles,{path:target,content},options.assertAuthority),true);
      options.onSaved();
      assert.equal(fs.readFileSync(path.join(directory,target),'utf8'),project.files[target]);
      captured=manager.fenceAndCapture({...id,reconcile:async()=>({writerStopped:true,commandsSettled:true,writesSettled:true})})
        .then(record=>{assert.equal(record.status,'captured');assert.deepEqual({...record.files},{...project.files,[target]:content});});
      return {stop:async()=>{}};
    }});
  await service.start('owner','j',{controlledInterruption:true,expectedRevision:1,attemptId:'a'});
  await captured;await service.close();
});

test('a mismatched test-mode request cannot change a normal approved job',async()=>{
  const engine=await sourceEngine();
  engine.state.jobs.j.recoveryTrial={policy:'rc-native-local-v1',controlledInterruption:false};
  const service=recoveryService({engine,connectors:{leaseHeld:()=>false},
    readiness:()=>assert.fail('The approved mode is verified before preparation')});
  const r=await service.start('owner','j',{expectedRevision:1,attemptId:'a',controlledInterruption:true});
  assert.equal(r.payload.error,'RECOVERY_SCOPE');
});

// beta.9: the Claude Code sign-in choice belongs to a Claude Code card only; a Codex Start that carries one is refused
// before readiness or any preparation.
test('a Codex Start refuses the Claude Code sign-in choice before anything is checked or prepared',async()=>{
  const engine=await sourceEngine();
  engine.state.jobs.j.recoveryTrial={policy:'rc-native-local-v1',controlledInterruption:false};
  const service=recoveryService({engine,connectors:{leaseHeld:()=>false},
    readiness:()=>assert.fail('The choice is refused before readiness')});
  for (const claudeSignIn of ['plan','api_key','other',null]) {
    const r=await service.start('owner','j',{expectedRevision:1,attemptId:'a',controlledInterruption:false,claudeSignIn});
    assert.deepEqual(r.payload,{error:'RECOVERY_SCOPE',detail:'The Claude Code sign-in choice belongs to a different route.'},String(claudeSignIn));
  }
});

// The Claude plan sign-in the stand-in readiness reports (src/native-claude-contract.js claudeSignIn).
const planSignIn={kind:'plan',via:'claude_login',provider:'firstParty',billing:'plan',biller:'anthropic',plan:'max'};
// The stand-in readiness reads Claude Code's sign-in through the Start's payer binding, as the product's check does
// (src/native-claude-setup.js inspectClaude), so the binding holds that sign-in; a launch claim through a binding that
// no reading bound takes none.
const bindPayer=(payer,signIn)=>payer.admit({signIn,env:{},helpers:{},identity:payer.identify({})});
test('unclaimed Claude setup failure retries once with fresh private inputs and a single durable launch',async t=>{
  const {AttemptFiles}=await import('../src/attempt-files.js');
  const {claudeModel,claudeProvider}=await import('../src/native-claude-contract.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sm-pristine-retry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const engine=await sourceEngine(),job=engine.state.jobs.j;
  job.recoveryTrial={policy:'rc-native-local-v1',primaryProvider:claudeProvider,primaryModel:claudeModel,controlledInterruption:false};
  job.events=[];
  let setups=0,launches=0;
  engine.claimNativeTrialStart=async()=>{assert.equal(job.events.length,0);job.events.push({type:'trial.native_launch_intent'});};
  const manager=new AttemptFiles(root);
  const starts=[];
  const service=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},
    readiness:async(bounded,options)=>{bindPayer(options.payer,planSignIn);
      return {claude:{available:true,signedIn:true,signIn:planSignIn},local:{available:true},docker:{available:true},review:{available:true}};},
    interactiveClaude(options){
      starts.push(options.directory);
      if(++setups===1)return {started:Promise.reject(Error('TRANSIENT_PREFLIGHT')),stop:async()=>{}};
      return {started:options.claimLaunch().then(()=>{launches++;}),stop:async()=>{}};
    }});
  const request={attemptId:'a',expectedRevision:1,controlledInterruption:false,subscriptionOnlyConfirmed:true};
  await assert.rejects(service.start('owner','j',request),/TRANSIENT_PREFLIGHT/);
  assert.equal(job.events.length,0);
  assert.equal((await service.start('owner','j',request)).started,true);
  assert.notEqual(starts[0],starts[1]);
  assert.equal(job.events.length,1);assert.equal(launches,1);
  assert.equal((await service.start('owner','j',request)).payload.error,'ALREADY_RUNNING');
  await service.close();
  const restarted=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},
    readiness:async()=>({claude:{available:true,signedIn:true,signIn:planSignIn},local:{available:true},docker:{available:true},review:{available:true}}),
    interactiveClaude(){assert.fail('A durable native launch cannot be replayed');}});
  await assert.rejects(restarted.start('owner','j',request),/NATIVE_LAUNCH_ALREADY_CLAIMED/);
  await restarted.close();
});

test('a Claude Code repair launches once, on the exact current version, with its repair facts',async t=>{
  const {AttemptFiles}=await import('../src/attempt-files.js');
  const {claudeModel,claudeProvider}=await import('../src/native-claude-contract.js');
  const {projectCandidate}=await import('../src/project-router-v2.js');
  const {source}=await import('../src/javascript-project.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sm-native-repair-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const engine=await sourceEngine(),job=engine.state.jobs.j;
  const target=source(job.project).editableFiles[0];
  const current={...job.project.files,[target]:job.project.files[target]+'\n// the version under repair\n'};
  const failing=[{id:'node-test-1',status:'failed',detail:'exit 1',output:'AssertionError: synthetic'}];
  job.recoveryTrial={policy:'rc-native-local-v1',primaryProvider:claudeProvider,primaryModel:claudeModel,controlledInterruption:false,
    maxNativeAttempts:2,primary:'c'};
  job.attempts=[{id:'b',connectionId:'c',action:'build',state:'executed',nativeInterruption:{complete:true,kind:'completed'}},
    {id:'a',connectionId:'c',action:'fix',state:'sent',packet:{candidate:{version:1,hash:'h',content:projectCandidate(job.project,current)},
      checks:{latest:[{id:'node-test-0',status:'passed',detail:'ok'},...failing]},findings:[]}}];
  job.events=[{type:'trial.native_launch_intent',data:{attemptId:'b'}}];
  engine.claimNativeTrialStart=async(id,attemptId)=>{assert.equal(attemptId,'a');job.events.push({type:'trial.native_launch_intent',data:{attemptId}});};
  const ready=async(bounded,options)=>{bindPayer(options.payer,planSignIn);
    return {claude:{available:true,signedIn:true,signIn:planSignIn},local:{available:true},docker:{available:true},review:{available:true}};};
  const manager=new AttemptFiles(root);
  let launches=0,seen;
  const service=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},readiness:ready,
    interactiveClaude(options){
      seen=options;
      assert.equal(fs.readFileSync(path.join(options.directory,...target.split('/')),'utf8'),current[target]);
      return {started:options.claimLaunch().then(()=>{launches++;}),stop:async()=>{}};
    }});
  const request={attemptId:'a',expectedRevision:1,controlledInterruption:false,subscriptionOnlyConfirmed:true};
  assert.equal((await service.start('owner','j',request)).started,true);
  assert.equal(launches,1);
  assert.equal(seen.project.files[target],current[target]);
  assert.deepEqual(seen.repair,{version:1,hash:'h',failingChecks:failing,findings:[]});
  await service.close();
  const again=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},readiness:ready,
    interactiveClaude(){assert.fail('A claimed repair launch cannot be replayed');}});
  await assert.rejects(again.start('owner','j',request),/NATIVE_LAUNCH_ALREADY_CLAIMED/);
  await again.close();
  // A launch already claimed for this repair attempt is never replayed, whatever else the record holds.
  job.events=[{type:'trial.native_launch_intent',data:{attemptId:'a'}}];
  const replay=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},readiness:ready,
    interactiveClaude(){assert.fail('A claimed repair launch cannot be replayed');}});
  await assert.rejects(replay.start('owner','j',request),/NATIVE_LAUNCH_ALREADY_CLAIMED/);
  await replay.close();
  // Without the completed build, the same fix attempt is not a native repair and cannot launch.
  job.attempts[0].nativeInterruption={complete:true,kind:'worker_lost'};
  job.events=[{type:'trial.native_launch_intent',data:{attemptId:'b'}}];
  const closed=recoveryService({engine,attemptFiles:manager,connectors:{leaseHeld:()=>false},readiness:ready,
    interactiveClaude(){assert.fail('Only a native repair may follow a completed build');}});
  await assert.rejects(closed.start('owner','j',request),/NATIVE_LAUNCH_ALREADY_CLAIMED/);
  await closed.close();
});
