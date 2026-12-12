import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AttemptFiles} from '../src/attempt-files.js';
import {spawnSync} from 'node:child_process';
import {IMAGE} from '../src/project-command.js';
import {CLEAN_MODEL,CLEAN_MANIFEST,cleanProfile,cleanProfileDigest,gptossReviewer} from '../src/worker-profile.js';
import {runLocalProjectTurn} from '../src/adapters/local-project.js';
import {createLocalGuard} from '../src/local-guard.js';
import {BUILD_WEIGHT,REVIEW_MODEL,REVIEW_WEIGHT,REVIEW_MANIFEST} from '../src/adapters/local-review.js';
import {developerSource,projectCandidate} from '../src/project-router-v2.js';
import {independentSourceReviewer,nativeRepairContext,nativeRepairPolicy,trialDispatchHold,verifyReceipt} from '../src/jobs.js';
import {projectContextValid} from '../src/developer-job.js';
import {digest,sha256Hex} from '../src/canon.js';
import {PERSON,setup,quiet,rev} from './job_helpers.js';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {superviseClaude} from '../src/native-claude.js';
import {recoveryService} from '../src/source-recovery-service.js';
import {claudeChoiceCard,claudeModel} from '../src/native-claude-contract.js';
import {toolKey} from '../src/claude-native-event.js';
import {nativeExchange} from '../src/claude-attempt-channel.js';
import {createContext,runInContext,runInNewContext} from 'node:vm';

const manifest = {format:'spiralmesh.javascript-project.v1',editableFiles:['index.js'],commands:[['node','test/index.js']],
  changes:[{request:'Export the sum of two inputs.',examples:['Adding two and three returns five.']}]};
const files = {'spiralmesh-project.json':JSON.stringify(manifest),'index.js':'module.exports=(a,b)=>a-b;\n',
  'test/index.js':"require('node:assert/strict').equal(require('../index')(2,3),5);"};
const project = {files,request:manifest.changes[0].request};
const source = developerSource(project);
const baseCaps = {maxCalls:7,maxRepairRounds:1,maxMinutes:30,maxCostUsd:0};
const q = {format:'spiralmesh.local-review.v1',model:REVIEW_MODEL,digest:REVIEW_MANIFEST,weightDigest:REVIEW_WEIGHT,
  architecture:'gpt-oss',contextLength:131072,templateSource:'harmony',templateDigest:gptossReviewer.templateDigest,
  runtimeId:'7'.repeat(64),transport:'installed-ollama'};
const b = {...q,format:'spiralmesh.local-ollama.v1',model:CLEAN_MODEL,digest:CLEAN_MANIFEST,weightDigest:BUILD_WEIGHT,profileId:cleanProfile.id,profileDigest:cleanProfileDigest,
  architecture:'gemma4',contextLength:32768,tools:true};
const host=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
const hasImage=spawnSync('docker',['--host',host,'image','inspect',IMAGE],{stdio:'ignore',windowsHide:true,timeout:5000}).status===0;
// The Claude plan sign-in the stand-in readiness reports (src/native-claude-contract.js claudeSignIn), and the launch claim
// a Start makes on a card made with the sign-in choice: that sign-in beside the acknowledged choice (beta.9). claimFor gives
// it on such a card and nothing on any other card, as the Start service does.
const planSignIn={kind:'plan',via:'claude_login',provider:'firstParty',billing:'plan',biller:'anthropic',plan:'max'};
const planClaim={signIn:planSignIn,billingAcknowledged:'plan'};
const claimFor=(engine,jobId)=>claudeChoiceCard(engine.state.jobs[jobId]?.recoveryTrial)?planClaim:{};
// A stand-in readiness reads Claude Code's sign-in through the Start's payer binding, as the product's check does
// (src/native-claude-setup.js inspectClaude), so the binding holds that sign-in; a launch claim through a binding that
// no reading bound takes none.
const bindPayer=(payer,signIn)=>payer.admit({signIn,env:{},helpers:{},identity:payer.identify({})});

async function configured(request,{syntheticTransport=true,guard=null}={}) {
  const qualify=async({connection})=>connection.model===REVIEW_MODEL?q:b;
  const workers={ollama:{qualify,listModels:async()=>({models:[q,b].map(v=>({id:v.model,digest:v.digest}))}),
    ...(guard?{localGuard:guard}:{}),call:args=>runLocalProjectTurn(args,{qualify,request,guard})}};
  const w=setup({workers,syntheticTransport});
  const add=async(id,role)=>{
    const c=await w.engine.addConnection(PERSON,{kind:'ollama',model:id,baseUrl:'http://127.0.0.1:11434',capabilities:[role]});
    assert.equal((await w.engine.testConnection(PERSON,c.id)).qualifiedLocal,true);
    return c.id;
  };
  const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Codex terminal (MCP)'});
  const spec={builder:primary.id,checker:await add(q.model,'review'),backups:[await add(b.model,'build')],autoContinue:true,
    projectId:'static-project-repair',project,approvedCheck:{request:project.request,command:source.acceptance.command,
      filesDigest:source.baselineDigest},caps:baseCaps,recoveryTrial:'rc-native-local-v1',controlledInterruption:true};
  return {...w,spec,workers};
}

test('Run on this PC uses ordinary consent and counts a failed local generation across reopen',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    let sends=0;
    const w=await configured((endpoint,body)=>{
      assert.equal(endpoint,'/api/chat');
      assert.equal(body.model,CLEAN_MODEL);
      assert.equal(JSON.parse(body.messages[1].content).context.feedback[0].protectedTestSource,files['test/index.js']);
      sends++;
      throw Object.assign(Error('Synthetic local dispatch failure'),{kind:'local_runtime'});
    });
    const {recoveryTrial,controlledInterruption,...rest}=w.spec;
    const local={...rest,builder:rest.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
      localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}};
    await assert.rejects(w.engine.createJob(PERSON,{...local,builder:w.spec.builder}),{code:'ROUTE_NOT_BOUNDED'});
    for(const changes of [{caps:baseCaps},{backups:rest.backups},{strictTotalSpend:false}])
      await assert.rejects(w.engine.createJob(PERSON,{...local,...changes}),{code:'BAD_JOB'});
    const {job,card}=await w.engine.createJob(PERSON,local);
    assert.match(card.lines.join(' '),/Run on this PC/);
    assert.equal(sends,0);
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    await quiet(w.engine);
    const r=await w.engine.receipt(job.id);
    assert.equal(sends,1);
    assert.deepEqual(r.localUsage,{localGenerationIntents:1,builderGenerationIntents:1,reviewerGenerationIntents:0,
      observedLocalResponses:0,remainingLocalGenerations:5});
    assert.equal((await verifyReceipt(r,w.engine.checkpoint(job.id))).ok,true);
    const fresh=setup({store:w.store,workers:w.workers,syntheticTransport:true});
    await fresh.engine.init();
    assert.deepEqual((await fresh.engine.receipt(job.id)).localUsage,r.localUsage);
    assert.equal(sends,1);
    const altered=structuredClone(r);
    altered.localUsage.localGenerationIntents=0;
    delete altered.payloadDigest;altered.payloadDigest=await digest(altered);
    assert.equal((await verifyReceipt(altered)).reason,'LOCAL_RUN_USAGE');
  });

test('one shared allowance always leaves room for review before and after a repair',()=>{
  const policy={primary:'codex',backup:'local',reviewer:'reviewer'};
  function withHistory(total,round) {
    return {recoveryTrial:policy,attempts:[{connectionId:'codex',action:'build',id:'p'},{connectionId:'local',action:'build',id:'b'}],
      counters:{repairRounds:round},events:Array.from({length:total},()=>({type:'local.generation_intent',data:{attemptId:'b'}}))};
  }
  assert.equal(trialDispatchHold(withHistory(0,0),'codex','build'),'native_attempt_limit');
  assert.equal(trialDispatchHold(withHistory(2,0),'local','build'),null);
  assert.equal(trialDispatchHold(withHistory(3,0),'local','build'),'trial_local_allowance');
  assert.equal(trialDispatchHold(withHistory(3,0),'reviewer','review'),null);
  assert.equal(trialDispatchHold(withHistory(4,0),'reviewer','review'),'trial_local_allowance');
  assert.equal(trialDispatchHold(withHistory(4,1),'local','fix'),null);
  assert.equal(trialDispatchHold(withHistory(5,1),'local','fix'),'trial_local_allowance');
  assert.equal(trialDispatchHold(withHistory(5,1),'reviewer','review'),null);
  assert.equal(trialDispatchHold(withHistory(6,1),'reviewer','review'),'trial_local_allowance');
  assert.equal(trialDispatchHold(withHistory(0,1),'extra','review'),'trial_route_closed');
});

test('source trial rejects changed budgets and workers before Start',async()=>{
  const {engine,spec}=await configured(()=>assert.fail('Unexpected generation before Start'));
  for (const caps of [{...baseCaps,maxMinutes:31},{...baseCaps,maxCostUsd:.01},{...baseCaps,maxCalls:8},{...baseCaps,maxRepairRounds:2}]) {
    await assert.rejects(engine.createJob(PERSON,{...spec,caps}),{code:'BAD_JOB'});
  }
  await assert.rejects(engine.createJob(PERSON,{...spec,backups:[]}),{code:'BAD_JOB'});
  assert.deepEqual(Object.keys(engine.state.jobs),[]);
});

test('a fenced green native tree goes straight to a separate review with zero builder generations',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let reviews=0;
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/chat') {assert.equal(body.model,REVIEW_MODEL);reviews++;}
      return passingReview(ep,body);
    },{syntheticTransport:false});
    const fixed={...files,'index.js':'module.exports=(a,b)=>a+b;\n'};
    const replay=w.result('worker_lost',fixed);
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,replay);
    await quiet(w.engine);
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,replay);
    const r=await w.engine.receipt(w.id), [candidate]=r.candidates;
    assert.equal(r.job.status,'complete',JSON.stringify(r.job.blocked));
    assert.equal(r.attempts[0].state,'failed');
    assert.equal(r.attempts[0].nativeInterruption.kind,'worker_lost');
    assert.equal(r.events.filter(e=>e.type==='terminal.completed').length,0);
    assert.equal(r.trialUsage.builderGenerationIntents,0);
    assert.equal(r.trialUsage.reviewerGenerationIntents,1);
    assert.equal(reviews,1);
    assert.equal(r.candidates.length,1);
    assert.equal(candidate.attemptId,w.attemptId);
    assert.equal(candidate.provenance.originalHash,candidate.hash);
    assert.equal(candidate.provenance.modifierAttemptId,null);
    assert.equal(candidate.provenance.originalTreeDigest,await digest(fixed));
    assert.equal(candidate.derivedFrom,null);
    assert.equal(r.acceptance.identity.authorAttemptId,w.attemptId);
    assert.equal(r.acceptance.reviewScope.binding,r.reviews[0].scope.binding);
    const verified=await verifyReceipt(r,w.engine.checkpoint(w.id));
    assert.ok(verified.ok,JSON.stringify(verified));
    const altered=structuredClone(r);
    altered.candidates[0].provenance.originalWriterAttemptId=altered.reviews[0].attemptId;
    delete altered.payloadDigest;altered.payloadDigest=await digest(altered);
    assert.equal((await verifyReceipt(altered)).reason,'CANDIDATE_ORIGIN');
  });

test('a fenced red native tree retains the original writer and links the local modification',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let builds=0;
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
      assert.equal(body.model,CLEAN_MODEL);builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',
        edits:[{path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
    },{syntheticTransport:false});
    const partial={...files,'index.js':'// saved by the native worker\n'+files['index.js']};
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('worker_lost',partial));
    await quiet(w.engine);
    const r=await w.engine.receipt(w.id);
    assert.equal(r.job.status,'complete',JSON.stringify(r.job.blocked));
    assert.equal(builds,1);
    assert.deepEqual(r.checkRuns.map(run=>run.status),['failed','passed']);
    const [origin,edit]=r.candidates;
    assert.equal(origin.attemptId,w.attemptId);
    assert.equal(edit.derivedFrom,origin.version);
    assert.equal(edit.provenance.originalWriterAttemptId,w.attemptId);
    assert.equal(edit.provenance.originalHash,origin.hash);
    assert.equal(edit.provenance.modifierAttemptId,edit.attemptId);
    assert.equal(edit.connectionId,w.spec.backups[0]);
    assert.equal(r.acceptance.identity.authorAttemptId,edit.attemptId);
    const verified=await verifyReceipt(r,w.engine.checkpoint(w.id));
    assert.ok(verified.ok,JSON.stringify(verified));
  });

test('an unchanged repair of a captured native version keeps its author, closes the repair round and disqualifies the continuator from review',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    // Codex's code review: this unchanged red repair used to continue into another fix, five attempts
    // on one repair round. A completed fix that returns the same failing bytes now closes its round.
    let generations=0;
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
      assert.equal(body.model,CLEAN_MODEL);
      generations++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:'{"tool":"check_edit","edits":[]}'},
        prompt_eval_count:8,eval_count:8};
    },{syntheticTransport:false});
    const partial={...files,'index.js':'// retained native work\n'+files['index.js']};
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('worker_lost',partial));
    await quiet(w.engine);
    const r=await w.engine.receipt(w.id),[candidate]=r.candidates;
    assert.equal(r.candidates.length,1);
    assert.equal(candidate.attemptId,w.attemptId);
    assert.equal(candidate.provenance.modifierAttemptId,null);
    assert.equal(r.acceptance,null);
    assert.equal(r.events.some(e=>e.type==='candidate.continued_unchanged'),false);
    const event=r.events.find(e=>e.type==='candidate.identical_red');
    assert.equal(event?.data.hash,candidate.hash);
    assert.equal(generations,1,'one repair generation, never a loop of fixes');
    assert.equal(r.costs.repairRounds,1);
    assert.equal(r.reviews.length,0);
    assert.equal(w.engine.state.jobs[w.id].decisions.at(-1).kind,'disagreement');
    assert.equal(w.engine.view(w.id).status,'needs_decision');
    const continuator=r.attempts.find(at=>at.id===event.data.attemptId);
    assert.equal(continuator.connectionId,w.spec.backups[0]);
    const verified=await verifyReceipt(r,w.engine.checkpoint(w.id));
    assert.ok(verified.ok,JSON.stringify(verified));
    const lookup=id=>r.connections.find(c=>c.id===id);
    const checker=lookup(w.spec.checker);
    assert.ok(independentSourceReviewer(r,candidate,checker,lookup,checker.model));
    continuator.modelWeightDigest=REVIEW_WEIGHT;
    assert.equal(independentSourceReviewer(r,candidate,checker,lookup,checker.model),false);
  });

test('source trial durably accounts for a failed request, holds a restarted native launch and recorded deadline',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let posts=0;
    const w=await configured((endpoint)=>{
      assert.equal(endpoint,'/api/chat');posts++;
      throw Object.assign(Error('Synthetic transport closed at dispatch'),{kind:'local_runtime'});
    });
    const {job,card}=await w.engine.createJob(PERSON,w.spec);
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});await quiet(w.engine);
    const id=job.id;
    const primary=w.engine.view(id).attempts[0].id;
    await w.engine.claimNativeTrialStart(id,primary,claimFor(w.engine,id));
    await assert.rejects(w.engine.continueWith(PERSON,id,{role:'builder',connectionId:w.spec.backups[0],expectedRevision:w.engine.view(id).revision}),{code:'NOT_WAITING'});
    assert.equal(posts,0);
    const fresh=setup({store:w.store,workers:w.workers,syntheticTransport:true});
    await fresh.engine.init();
    await assert.rejects(fresh.engine.claimNativeTrialStart(id,primary,claimFor(fresh.engine,id)),{code:'NOT_WAITING'});
    await assert.rejects(w.engine.readTerminalTask(id,primary,'codex',()=>{}),{code:'CONNECTION_NOT_ALLOWED'});
    fresh.advance(30*60_000);
    await assert.rejects(fresh.engine.claimNativeTrialStart(id,primary,claimFor(fresh.engine,id)),{code:'NOT_WAITING'});
    const work=await mkdtemp(path.join(tmpdir(),'sm-trial-count-'));
    t.after(()=>rm(work,{recursive:true,force:true}));
    w.engine.attemptFiles=new AttemptFiles(work);
    const partial={...files,'index.js':files['index.js']+'// simulated partial save\n'};
    const v=w.engine.view(id);
    await w.engine.receiveFilesystemInterruption(PERSON,id,{attemptId:primary,kind:'worker_lost',source:'controlled_worker_interruption',nativeEvidence,
      expectedRevision:v.revision,reconcileAndCapture:async()=>({status:'captured',jobId:id,attemptId:primary,files:partial,digest:await digest(partial)})});
    await quiet(w.engine);
    const receipt=await w.engine.receipt(id);
    assert.equal(posts,1,JSON.stringify(receipt.job.blocked));
    assert.deepEqual(receipt.trialUsage,{nativeAttempts:1,nativeLaunchIntents:1,localGenerationIntents:1,
      builderGenerationIntents:1,reviewerGenerationIntents:0,observedLocalResponses:0,remainingLocalGenerations:5});
    const verified=await verifyReceipt(receipt,await w.engine.checkpoint(id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    const changed=structuredClone(receipt);
    changed.trialUsage.localGenerationIntents=0;
    delete changed.payloadDigest;changed.payloadDigest=await digest(changed);
    assert.equal((await verifyReceipt(changed)).reason,'RECOVERY_TRIAL_USAGE');
  });

const nativeEvidence={transport:'app-server-stdio',model:'gpt-5.6-sol',modelProvider:'openai_chatgpt_plan',savedPaths:['index.js'],
  providerRetries:0,explicitCheckpoints:0,explicitFinals:0,turnUsage:null,providerCharges:'unobserved'};

async function nativeJob(t,request,options) {
  const w=await configured(request,options);
  delete w.spec.controlledInterruption;
  const {job,card}=await w.engine.createJob(PERSON,w.spec);
  assert.equal(job.recoveryTrial.controlledInterruption,false);
  assert.equal(job.roles.builder.label,'Codex on a ChatGPT plan, which SPIRALMESH no longer starts · gpt-5.6-sol');
  assert.equal(job.roles.builder.model,job.recoveryTrial.primaryModel);
  assert.equal(job.roles.builder.managedProvider,job.recoveryTrial.primaryProvider);
  assert.ok(card.lines.some(line=>line.includes(job.roles.builder.label)));
  assert.doesNotMatch(card.lines.join(' '),/MCP|pasted repl/i);
  const work=await mkdtemp(path.join(tmpdir(),'sm-native-job-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  w.engine.attemptFiles=new AttemptFiles(work);
  await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
  await quiet(w.engine);
  const id=job.id, attemptId=w.engine.view(id).attempts[0].id;
  await w.engine.claimNativeTrialStart(id,attemptId,claimFor(w.engine,id));
  const before=w.engine.view(id);
  const result=(kind,fileSet,status='captured')=>({attemptId,kind,source:'codex_app_server',nativeEvidence,
    expectedRevision:before.revision,reconcileAndCapture:async()=>({status,jobId:id,attemptId,files:fileSet,digest:await digest(fileSet)})});
  return {...w,id,attemptId,result};
}

// The supervisor names the path that decided the attempt (src/native-claude.js finish); here, the Stop answer.
const claudeEvidence={format:'spiralmesh.native-claude.v1',transport:'interactive-mcp-hooks',
  model:'claude-sonnet-5-5', modelProvider:'anthropic_subscription',sessionId:'2bdebc29-99aa-47ff-9b2c-94667ab65be7',
  turnId:null,savedPaths:['index.js'],explicitCheckpoints:0,explicitFinals:0,providerRetries:null,turnUsage:null,providerCharges:'unobserved',
  decidedBy:'stop',...planClaim};

test('interactive Claude consent binds its own labels, observed session, and independent final review',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let reviews=0;
    const w=await configured((ep,body)=>{if(ep==='/api/chat')reviews++;return passingReview(ep,body);},{syntheticTransport:false});
    const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
    // A new Claude Code card with normal completion carries one build and one repair: eight dispatches, not seven.
    await assert.rejects(w.engine.createJob(PERSON,{...w.spec,builder:primary.id,controlledInterruption:false}),{code:'BAD_JOB'});
    const {job,card}=await w.engine.createJob(PERSON,{...w.spec,builder:primary.id,controlledInterruption:false,caps:{...baseCaps,maxCalls:8}});
    assert.equal(job.recoveryTrial.primaryProvider,'anthropic_subscription');
    assert.equal(job.recoveryTrial.maxNativeAttempts,2);
    // beta.9: the sign-in is chosen at each Start and billed to that sign-in; the $0 names only the calls SPIRALMESH sends.
    assert.equal(job.recoveryTrial.primarySignIn,'chosen_at_each_start');
    assert.match(card.lines.join(' '),/At each Start you choose how Claude Code signs in, with your Claude plan or another sign-in set up in Claude Code, and confirm how its use is billed\./);
    assert.match(card.lines.join(' '),/The limit is 30 minutes and \$0 for the API calls SPIRALMESH sends\./);
    assert.doesNotMatch(card.lines.join(' '),/subscription|usage credits are off|Anthropic meters|app-metered|interactive Claude Code/);
    // The consent copy comes from the same policy as the dispatch gate (Codex's review).
    assert.match(card.lines.join(' '),/one Claude Code repair that you start/);
    assert.match(card.lines.join(' '),/Continue with another AI/);
    assert.doesNotMatch(card.lines.join(' '),/Codex|ChatGPT|OpenAI/);
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    await quiet(w.engine);
    const attempt=w.engine.view(job.id).attempts[0];
    assert.equal(attempt.model,null);
    await w.engine.claimNativeTrialStart(job.id,attempt.id,claimFor(w.engine,job.id));
    await assert.rejects(w.engine.claimNativeTrialStart(job.id,attempt.id,claimFor(w.engine,job.id)),{code:'NOT_WAITING'});
    const output={...files,'index.js':'module.exports=(a,b)=>a+b;\n'};
    const signal={attemptId:attempt.id, expectedRevision:w.engine.view(job.id).revision,kind:'completed',
      source:'claude_code_interactive',nativeEvidence:claudeEvidence,
      reconcileAndCapture:async()=>({status:'captured',jobId:job.id,attemptId:attempt.id,files:output,digest:await digest(output)})};
    await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,job.id,{...signal,source:'codex_app_server'}),{code:'NOT_WAITING'});
    await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,job.id,{...signal,nativeEvidence}),{code:'BAD_CONTENT'});
    await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,job.id,{...signal,nativeEvidence:{...claudeEvidence,sessionId:'unbound'}}),{code:'BAD_CONTENT'});
    await w.engine.receiveFilesystemInterruption(PERSON,job.id,signal);
    await quiet(w.engine);
    const receipt=await w.engine.receipt(job.id);
    assert.equal(reviews,1);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.equal(receipt.attempts[0].signalSource,'claude_code_interactive');
    assert.equal(receipt.attempts[0].nativeEvidence.providerRetries,null);
    assert.deepEqual(await verifyReceipt(receipt,w.engine.checkpoint(job.id)),await verifyReceipt(structuredClone(receipt),w.engine.checkpoint(job.id)));
    assert.equal((await verifyReceipt(receipt,w.engine.checkpoint(job.id))).ok,true);
  });

test('only a Claude Code card with normal completion opens one native repair after its completed build',()=>{
  const policy={primary:'claude',backup:'local',reviewer:'reviewer',maxNativeAttempts:2,primaryProvider:'anthropic_subscription',controlledInterruption:false};
  const built={connectionId:'claude',action:'build',id:'p',state:'executed',nativeInterruption:{complete:true,kind:'completed'}};
  const job=(p,attempts)=>({recoveryTrial:p,attempts,counters:{repairRounds:1},events:[]});
  assert.equal(nativeRepairPolicy(policy),true);
  assert.equal(trialDispatchHold(job(policy,[built]),'claude','fix'),null);
  assert.equal(trialDispatchHold(job(policy,[built]),'claude','build'),'native_attempt_limit');
  assert.equal(trialDispatchHold(job(policy,[built,{...built,id:'r',action:'fix',state:'sent'}]),'claude','fix'),'native_attempt_limit');
  for (const p of [{...policy,maxNativeAttempts:1},{...policy,controlledInterruption:true},{...policy,controlledInterruption:undefined},
      {...policy,primaryProvider:'openai_chatgpt_plan'}]) {
    assert.equal(nativeRepairPolicy(p),false);
    assert.equal(trialDispatchHold(job(p,[built]),'claude','fix'),'native_attempt_limit');
  }
  for (const first of [{...built,state:'failed',nativeInterruption:{complete:true,kind:'worker_lost'}},
      {...built,nativeInterruption:{complete:false,kind:'completed'}},{...built,state:'uncertain'}])
    assert.equal(trialDispatchHold(job(policy,[first]),'claude','fix'),'native_attempt_limit');
});

async function claudeRepairJob(review) {
  let reviews=0,localBuilds=0;
  const w=await configured((ep,body)=>{
    if(ep==='/api/chat' && body.model===CLEAN_MODEL){localBuilds++;throw Object.assign(Error('The local backup must not repair here'),{kind:'local_runtime'});}
    if(ep==='/api/chat'){reviews++;return review(ep,body,reviews);}
    return passingReview(ep,body);
  },{syntheticTransport:false});
  const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
  const {job,card}=await w.engine.createJob(PERSON,{...w.spec,builder:primary.id,controlledInterruption:false,caps:{...baseCaps,maxCalls:8}});
  await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
  await quiet(w.engine);
  const complete=async(attemptId,content)=>{
    const output={...files,'index.js':content};
    await w.engine.receiveFilesystemInterruption(PERSON,job.id,{attemptId,expectedRevision:w.engine.view(job.id).revision,kind:'completed',
      source:'claude_code_interactive',nativeEvidence:claudeEvidence,
      reconcileAndCapture:async()=>({status:'captured',jobId:job.id,attemptId,files:output,digest:await digest(output)})});
    await quiet(w.engine);
  };
  const first=w.engine.view(job.id).attempts[0];
  await w.engine.claimNativeTrialStart(job.id,first.id,claimFor(w.engine,job.id));
  return {...w,id:job.id,primary,first,complete,reviews:()=>reviews,localBuilds:()=>localBuilds};
}

test('a failing Claude Code result goes back to Claude Code for one owner-started repair, then checks and review',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,'module.exports=(a,b)=>a*b;\n');
    const waiting=w.engine.view(w.id);
    const repair=waiting.attempts.at(-1);
    assert.deepEqual([repair.action,repair.connectionId,repair.state,waiting.attempts.length],['fix',w.primary.id,'sent',2],JSON.stringify(waiting.blocked));
    assert.equal(w.reviews(),0,'a failing version is never reviewed');
    const job=w.engine.state.jobs[w.id];
    assert.equal(nativeRepairContext(job,w.first.id),null);
    const context=nativeRepairContext(job,repair.id);
    assert.equal(context.files['index.js'],'module.exports=(a,b)=>a*b;\n');
    assert.equal(context.files['test/index.js'],files['test/index.js']);
    assert.equal(context.repair.version,1);
    assert.equal(context.repair.failingChecks.length,1);
    assert.equal(typeof context.repair.failingChecks[0].output,'string');
    // A failing protected check is also recorded as an automatic finding; the repair sees it with the actual output.
    assert.deepEqual(context.repair.findings.map(f=>f.criterion),['node test/index.js']);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await assert.rejects(w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id)),{code:'NOT_WAITING'});
    await w.complete(repair.id,'module.exports=(a,b)=>a+b;\n');
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.equal(w.reviews(),1);
    assert.equal(w.localBuilds(),0);
    assert.deepEqual([receipt.trialUsage.nativeAttempts,receipt.trialUsage.nativeLaunchIntents,receipt.trialUsage.builderGenerationIntents],[2,2,0]);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    // A receipt that turns the repair into a second build, drops the card's repair allowance, or launches the repair
    // before the build completed (Codex's review) does not verify.
    // The reorder is re-chained (sequence, links, hashes, anchor) so only the launch-order rule can refuse it.
    const rechain=async r=>{
      let prev='0'.repeat(64);
      for (const [i,e] of r.events.entries()) {e.seq=i+1;e.prev=prev;delete e.hash;e.hash=await digest(e);prev=e.hash;}
      r.anchor={...r.anchor,count:r.events.length,head:prev};
    };
    for (const change of [r=>{r.attempts.find(a=>a.id===repair.id).action='build';},r=>{r.recoveryTrial.maxNativeAttempts=1;},
        async r=>{const [intent]=r.events.splice(r.events.findIndex(e=>e.type==='trial.native_launch_intent' && e.data.attemptId===repair.id),1);
          r.events.splice(r.events.findIndex(e=>e.type==='terminal.completed' && e.data.attemptId===w.first.id),0,intent);await rechain(r);}]) {
      const altered=structuredClone(receipt);await change(altered);
      delete altered.payloadDigest;altered.payloadDigest=await digest(altered);
      const result=await verifyReceipt(altered);
      assert.equal(result.ok,false);
      assert.equal(result.reason,'RECOVERY_TRIAL_USAGE',JSON.stringify(result));
    }
  });

test('a grounded review finding on a passing Claude Code result goes back to Claude Code, then checks and review again',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob((ep,body,n)=>{
      if(n>1)return passingReview(ep,body);
      const p=JSON.parse(body.messages[1].content);
      return {model:REVIEW_MODEL,done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify({reviewBinding:p.reviewBinding,decision:'fail',
        findings:[{criterion:p.request,a_entry:{file:'index.js',line:1},b_divergence:{file:'index.js',line:1,end_line:1},c_destination:{file:'index.js',line:1,place:'at'},
          witness:'additional counterexample',observed:'Calling the function with numeric strings joins them.',required_change:'Convert both inputs to numbers before adding.'}]})},
        prompt_eval_count:8,eval_count:8};
    });
    await w.complete(w.first.id,'module.exports=(a,b)=>a+b;\n');
    const repair=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([repair.action,repair.connectionId,repair.state],['fix',w.primary.id,'sent'],JSON.stringify(w.engine.view(w.id).blocked));
    assert.equal(w.reviews(),1);
    const context=nativeRepairContext(w.engine.state.jobs[w.id],repair.id);
    assert.deepEqual(context.repair.failingChecks,[]);
    assert.equal(context.repair.findings.length,1);
    assert.match(context.repair.findings[0].requiredChange,/Convert both inputs to numbers/);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await w.complete(repair.id,'module.exports=(a,b)=>Number(a)+Number(b);\n');
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.equal(w.reviews(),2);
    assert.equal(w.localBuilds(),0);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

for (const restart of [false,true]) test('Stop before the owner starts a Claude Code repair keeps the repair slot'+(restart?' across a restart':''),
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,'module.exports=(a,b)=>a*b;\n');
    const pending=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([pending.action,pending.state],['fix','sent']);
    await w.engine.stop(PERSON,w.id);
    let engine=w.engine;
    if (restart) {
      const fresh=setup({store:w.store,workers:w.workers,syntheticTransport:false});
      await fresh.engine.init();
      engine=fresh.engine;
    }
    await engine.resume(PERSON,w.id,{expectedRevision:engine.view(w.id).revision});
    await quiet(engine);
    const v=engine.view(w.id);
    const repair=v.attempts.at(-1);
    assert.notEqual(repair.id,pending.id);
    assert.deepEqual([repair.action,repair.connectionId,repair.state,v.status],['fix',w.primary.id,'sent','running'],JSON.stringify(v.blocked));
    await assert.rejects(engine.claimNativeTrialStart(w.id,pending.id,claimFor(engine,w.id)),{code:'NOT_WAITING'});
    await engine.claimNativeTrialStart(w.id,repair.id,claimFor(engine,w.id));
    await assert.rejects(engine.claimNativeTrialStart(w.id,repair.id,claimFor(engine,w.id)),{code:'NOT_WAITING'});
    const output={...files,'index.js':'module.exports=(a,b)=>a+b;\n'};
    await engine.receiveFilesystemInterruption(PERSON,w.id,{attemptId:repair.id,expectedRevision:engine.view(w.id).revision,kind:'completed',
      source:'claude_code_interactive',nativeEvidence:claudeEvidence,
      reconcileAndCapture:async()=>({status:'captured',jobId:w.id,attemptId:repair.id,files:output,digest:await digest(output)})});
    await quiet(engine);
    const receipt=await engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.deepEqual([receipt.trialUsage.nativeAttempts,receipt.trialUsage.nativeLaunchIntents,w.localBuilds()],[3,2,0]);
    const verified=await verifyReceipt(receipt,engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    // A repair attempt fenced before its launch can never carry a native result.
    const forged=structuredClone(receipt);
    Object.assign(forged.attempts.find(a=>a.id===pending.id),{state:'executed',nativeInterruption:{kind:'completed',complete:true,status:'captured'}});
    delete forged.payloadDigest;forged.payloadDigest=await digest(forged);
    assert.equal((await verifyReceipt(forged)).reason,'RECOVERY_TRIAL_USAGE');
  });

// Drive one Claude Code repair through the real launch service and the real interactive supervisor; only the client
// process is a stand-in that speaks through the supervisor's own hook and tool channels.
async function superviseRepair(w,attemptId,saves,{ending='completed'}={}) {
  const work=await mkdtemp(path.join(tmpdir(),'sm-repair-path-'));
  let hookFile,toolFile,sessionId;
  const service=recoveryService({engine:w.engine,attemptFiles:new AttemptFiles(work),connectors:{leaseHeld:()=>false},
    readiness:async(bounded,options)=>{bindPayer(options.payer,planSignIn);
      return {claude:{available:true,signedIn:true,signIn:planSignIn},local:{available:true},docker:{available:true},review:{available:true}};},
    interactiveClaude:options=>superviseClaude({...options,verify:async()=>({result:{available:true,signedIn:true,signIn:planSignIn},env:{},helpers:{}}),
      executable:async()=>'mock.exe',
      launch(o){
        const value=key=>o.args[o.args.indexOf(key)+1];
        sessionId=value('--session-id');
        hookFile=JSON.parse(readFileSync(value('--settings'),'utf8')).hooks.Stop[0].hooks[0].args[1];
        toolFile=JSON.parse(readFileSync(value('--mcp-config'),'utf8')).mcpServers.spiralmesh.args.at(-1);
        return {stop:async()=>({writerStopped:true,writesSettled:true,commandsSettled:true})};
      }})});
  try {
    const started=await service.start(PERSON,w.id,{attemptId,expectedRevision:w.engine.view(w.id).revision,controlledInterruption:false,claudeSignIn:'plan',claudeBilling:'plan'});
    assert.equal(started.started,true,JSON.stringify(started));
    const hook=e=>nativeExchange(hookFile,'hook',{sessionId,...e});
    // A transcript audit as the hook reports it in Claude Code 2.1.332: PreToolUse sees the rows of earlier
    // calls only, and Stop sees every call followed by the final answer.
    const calls=[];
    const audit=(final,listed=calls)=>({complete:true,rows:listed.length+(final?1:0),unapproved:0,
      last:final?'end_turn':listed.length?'tool_use':null,calls:[...listed]});
    const use=async(name,args={})=>{
      const toolId='toolu_'+randomUUID(),key=toolKey(name,args);
      await hook({event:'PreToolUse',toolId,name,key,transcript:audit(false)});
      calls.push([toolId,key]);
      // Claude Code 2.1.332 sends the call's tool_use id as _meta claudecode/toolUseId; the adapter forwards it.
      return nativeExchange(toolFile,'tool',{name,args,toolUseId:toolId});
    };
    // The supervisor holds SessionStart until the MCP adapter has listed its tools.
    const sessionOpen=hook({event:'SessionStart',startup:true,selectedModel:claudeModel});
    await nativeExchange(toolFile,'tool',{inventory:'tools/list'});
    await sessionOpen;
    await hook({event:'UserPromptSubmit',approvedPrompt:true});
    const task=await use('spiralmesh_read_task');
    for (const content of saves) await use('spiralmesh_save_file',{path:'index.js',content});
    // How the turn ends, as the hooks report it. Unless it completes, the last save's response row never reaches an
    // audit that binds it: another model served it (an unapproved row), it was discarded, or a rate-limit failure cut
    // the turn. The hook that decides the attempt receives the supervisor's answer.
    const read=calls.slice(0,1);
    if (ending==='completed') assert.deepEqual(await hook({event:'Stop',stopReason:'end_turn',transcript:audit(true)}),{});
    else if (ending==='rate_limited') assert.deepEqual(await hook({event:'StopFailure',error:'rate_limit',transcript:{...audit(false,read),last:'api_error'}}),{});
    // A provider refusal as Claude Code 2.1.332 reports it: the refused reply's row, its own API error row for that refusal
    // after it, and StopFailure with error invalid_request (Codex's beta.7 recheck, ProviderRefusal).
    else if (ending==='wrapped_refusal') assert.deepEqual(await hook({event:'StopFailure',error:'invalid_request',transcript:{...audit(true),last:'api_error',wrappedStop:'refusal'}}),{});
    // A model switch ends the attempt at its hook; a final reply that never reaches the transcript ends it after Stop.
    else if (ending==='model_switch') await assert.rejects(hook({event:'PostModelSwitch'}));
    else if (ending==='unreplied') assert.deepEqual(await hook({event:'Stop',stopReason:'end_turn',transcript:audit(false)}),{});
    else assert.deepEqual(await hook({event:'Stop',stopReason:'end_turn',transcript:{...audit(true,read),unapproved:ending==='other_model'?1:0}}),{});
    for (let i=0;i<400 && w.engine.view(w.id).attempts.find(a=>a.id===attemptId)?.state==='sent';i++) await new Promise(r=>setTimeout(r,25));
    await quiet(w.engine);
    return task;
  } finally {
    await service.close();
    await rm(work,{recursive:true,force:true});
  }
}

// A repair that saves nothing is a verified no-change once its repair is used: the owner decides on the version it was
// given, and nothing more is launched (Codex's acceptance points). On a4f8782 it was recorded uncertain.
for (const [label,saves] of [['saves nothing: the verified no-change goes to the owner decision',[]],
    ['edits, then restores the original bytes: the unchanged version goes to the decision',['module.exports=(a,b)=>a-b;\n','module.exports=(a,b)=>a*b;\n']]])
  test('a Claude Code repair through the real supervisor that '+label,{skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,'module.exports=(a,b)=>a*b;\n');
    const repair=w.engine.view(w.id).attempts.at(-1);
    const task=await superviseRepair(w,repair.id,saves);
    assert.equal(task.source['index.js'],'module.exports=(a,b)=>a*b;\n');
    assert.equal(task.repair.failingChecks.length,1);
    assert.match(task.instruction,/repairs the version in source/);
    const v=w.engine.view(w.id);
    assert.equal(v.status,'needs_decision',JSON.stringify(v.blocked));
    const decision=w.engine.state.jobs[w.id].decisions.at(-1);
    // The same decision as after an unchanged repair: on a trial only the owner's close remains, with the failing checks.
    assert.deepEqual([decision.kind,decision.options,decision.positions[0].stance],['disagreement',['keep_unresolved'],'Version 1: checks failed']);
    assert.equal(v.attempts.find(a=>a.id===repair.id).nativeInterruption.kind,saves.length?'completed':'no_change');
    assert.deepEqual([w.reviews(),w.localBuilds(),v.candidates.length],[0,0,1]);
    // The live context check agrees with the record: the draft is the newest capture that saved one.
    assert.equal(await projectContextValid(w.engine.state.jobs[w.id]),true);
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.trialUsage.nativeLaunchIntents,2);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

// A save that no transcript audit binds to the approved model never reaches what the engine adopts (identity critique,
// diag-native-1). The build completes and is captured; the native repair then saves bytes whose response row another
// model served, that was discarded, or that a rate-limit failure cut off. The repair ends uncertain, and the job's
// progress and the pinned local backup's starting files after Continue with another AI hold the version under repair.
for (const [label,ending] of [['another model served the saving response','other_model'],['the saving response was discarded','discarded'],
    ['a rate-limit failure follows the save','rate_limited']])
  test('after a completed build, a Claude Code repair save that no audit binds ('+label+') never reaches the job or the local backup',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      const w=await claudeRepairJob(passingReview);
      const underRepair='module.exports=(a,b)=>a*b;\n',unbound='module.exports=(a,b)=>a+b;\n';
      await w.complete(w.first.id,underRepair);
      const repair=w.engine.view(w.id).attempts.at(-1);
      await superviseRepair(w,repair.id,[unbound],{ending});
      const v=w.engine.view(w.id);
      assert.equal(v.status,'paused',JSON.stringify(v.blocked));
      assert.equal(v.blocked.reason,'uncertain');
      const job=w.engine.state.jobs[w.id];
      const at=job.attempts.find(a=>a.id===repair.id);
      assert.deepEqual([at.nativeInterruption.kind,at.nativeInterruption.status,at.nativeEvidence],['uncertain','ambiguous',undefined]);
      assert.equal(job.progress.attemptId,repair.id);
      assert.equal(JSON.parse(job.progress.content)['index.js'],underRepair);
      // Continue with another AI: the pinned local backup starts from the bound bytes only.
      const store=await mkdtemp(path.join(tmpdir(),'sm-backup-start-'));
      t.after(()=>rm(store,{recursive:true,force:true}));
      w.engine.attemptFiles=new AttemptFiles(store);
      await w.engine.continueWith(PERSON,w.id,{role:'builder',connectionId:w.spec.backups[0],expectedRevision:w.engine.view(w.id).revision});
      await quiet(w.engine);
      const backup=w.engine.state.jobs[w.id].attempts.at(-1);
      assert.equal(backup.connectionId,w.spec.backups[0]);
      assert.equal(JSON.parse(backup.packet.continuation.unfinishedDraft.content)['index.js'],underRepair);
      assert.equal(backup.privateBaselineDigest,await digest({...files,'index.js':underRepair}));
      assert.equal(w.localBuilds(),1);
    });

test('a revised recovery card keeps its execution mode, primary and native allowance',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await configured(passingReview,{syntheticTransport:false});
    const claude=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
    const spec={...w.spec,builder:claude.id,controlledInterruption:false,caps:{...baseCaps,maxCalls:8}};
    const {job}=await w.engine.createJob(PERSON,spec);
    for (const change of [{controlledInterruption:true},{controlledInterruption:true,caps:{...baseCaps,maxCalls:7}},{builder:w.spec.builder},
        {builder:w.spec.builder,caps:baseCaps}])
      await assert.rejects(w.engine.reviseDraft(PERSON,job.id,{...spec,...change,...rev(w.engine,job.id)}),{code:'BAD_JOB'});
    await w.engine.reviseDraft(PERSON,job.id,{...spec,...rev(w.engine,job.id)});
    assert.equal(w.engine.state.jobs[job.id].recoveryTrial.maxNativeAttempts,2);
    // A card approved before the native repair change keeps one attempt, seven dispatches and its one-attempt text.
    w.engine.state.jobs[job.id].recoveryTrial.maxNativeAttempts=1;
    await assert.rejects(w.engine.reviseDraft(PERSON,job.id,{...spec,...rev(w.engine,job.id)}),{code:'BAD_JOB'});
    await assert.rejects(w.engine.reviseDraft(PERSON,job.id,{...spec,caps:baseCaps,controlledInterruption:true,...rev(w.engine,job.id)}),{code:'BAD_JOB'});
    const migrated=await w.engine.reviseDraft(PERSON,job.id,{...spec,caps:baseCaps,...rev(w.engine,job.id)});
    assert.equal(w.engine.state.jobs[job.id].recoveryTrial.maxNativeAttempts,1);
    assert.doesNotMatch((migrated.card ?? w.engine.view(job.id).card).lines.join(' '),/Claude Code repair/);
  });

test('an unchanged Claude Code repair spends its round and leaves the decision without a review or local build',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    const failing='module.exports=(a,b)=>a*b;\n';
    await w.complete(w.first.id,failing);
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await w.complete(repair.id,failing);
    const v=w.engine.view(w.id);
    assert.equal(v.status,'needs_decision',JSON.stringify(v.blocked));
    assert.equal(w.engine.state.jobs[w.id].decisions.at(-1).kind,'disagreement');
    assert.deepEqual([w.reviews(),w.localBuilds()],[0,0]);
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.events.filter(e=>e.type==='candidate.identical_native').length,1);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

for (const boundary of ['after_launch','after_fence']) test('crashed interactive writer retains settled snapshot at '+boundary,
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
  const w=await configured(()=>assert.fail('no generation is allowed during restart'));
  const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
  const {job,card}=await w.engine.createJob(PERSON,{...w.spec,builder:primary.id,controlledInterruption:true});
  assert.equal(job.recoveryTrial.maxNativeAttempts,1);
  assert.doesNotMatch(card.lines.join(' '),/Claude Code repair/);
  await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
  await quiet(w.engine);
  const id=job.id,attemptId=w.engine.view(id).attempts[0].id;
  const store=await mkdtemp(path.join(tmpdir(),'sm-claude-crash-'));
  t.after(()=>rm(store,{recursive:true,force:true}));
  const attemptFiles=new AttemptFiles(store);
  const {directory}=attemptFiles.prepare({jobId:id,attemptId,files,writablePaths:['index.js']});
  await w.engine.claimNativeTrialStart(id,attemptId,claimFor(w.engine,id));
  const saved='module.exports=(a,b)=>a+b;\n';
  await writeFile(path.join(directory,'index.js'),saved);
  assert.equal(attemptFiles.observeSaved({jobId:id,attemptId,writesSettled:true,commandsSettled:true}).status,'observed');
  const reopened=setup({workers:w.workers,syntheticTransport:true});
  if (boundary==='after_fence') {
    // Preserve precisely the state that reached storage before filesystem reconciliation.
    await w.engine.receiveFilesystemInterruption(PERSON,id,{attemptId,expectedRevision:w.engine.view(id).revision,
      kind:'uncertain',source:'claude_code_interactive',reconcileAndCapture:async()=>{
        await reopened.store.save(await w.store.load());
        throw Error('Interrupted capture');
      }});
    assert.equal(reopened.store.data.jobs[id].attempts[0].nativeInterruption.complete,false);
  } else await reopened.store.save(await w.store.load());
  reopened.engine.attemptFiles=attemptFiles;
  await reopened.engine.init();
  const v=reopened.engine.view(id);
  assert.equal(v.status,'paused');
  assert.equal(v.blocked.reason,'restart_uncertain');
  assert.equal(v.trialUsage.nativeLaunchIntents,1);
  assert.equal(v.trialUsage.localGenerationIntents,0);
  assert.equal(JSON.parse(reopened.engine.state.jobs[id].progress.content)['index.js'],saved);
  await assert.rejects(reopened.engine.claimNativeTrialStart(id,attemptId,claimFor(reopened.engine,id)),{code:'NOT_WAITING'});
  const verified=await verifyReceipt(await reopened.engine.receipt(id),reopened.engine.checkpoint(id));
  assert.equal(verified.ok,true,JSON.stringify(verified));
});

function passingReview(endpoint,body) {
  if(endpoint==='/api/ps')return {models:[{name:REVIEW_MODEL,digest:q.digest,context_length:131072}]};
  assert.equal(endpoint,'/api/chat');
  assert.equal(body.model,REVIEW_MODEL);
  const {reviewBinding}=JSON.parse(body.messages[1].content);
  return {model:REVIEW_MODEL,done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify({reviewBinding,decision:'pass',findings:[]})},
    prompt_eval_count:12,eval_count:8};
}

for (const mode of ['local','recovery']) test('bounded '+mode+' disagreement offers only a choice the owner can execute',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const fixes=[];
    const request=(ep,body)=>{
      if (ep==='/api/ps') return passingReview(ep,body);
      assert.equal(ep,'/api/chat');
      if (body.model===CLEAN_MODEL) {
        // A version that already adds is a correction after a review finding: the builder implements it.
        const current=JSON.parse(body.messages[1].content).context.editableSources['index.js'];
        if (current.includes('a+b')) fixes.push(body.messages[1].content);
        const edit=current.includes('a+b')?{path:'index.js',find:'a+b',replace:'b+a'}:{path:'index.js',find:'a-b',replace:'a+b'};
        return {model:CLEAN_MODEL,done:true,done_reason:'stop',
          message:{content:JSON.stringify({tool:'check_edit',edits:[edit]})},prompt_eval_count:8,eval_count:8};
      }
      assert.equal(body.model,REVIEW_MODEL);
      const p=JSON.parse(body.messages[1].content);
      return {model:REVIEW_MODEL,done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify({reviewBinding:p.reviewBinding,decision:'fail',
        findings:[{criterion:p.request,a_entry:{file:'index.js',line:1},b_divergence:{file:'index.js',line:1,end_line:1},c_destination:{file:'index.js',line:1,place:'at'},witness:'additional counterexample',
          observed:'Calling the function without a second input returns NaN.',required_change:'Specify the missing argument case.'}]})},prompt_eval_count:8,eval_count:8};
    };
    let w,id;
    if(mode==='local'){
      w=await configured(request,{syntheticTransport:false});
      const {recoveryTrial,controlledInterruption,...spec}=w.spec;
      const {job,card}=await w.engine.createJob(PERSON,{...spec,builder:spec.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
        localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}});
      id=job.id;
      await w.engine.consent(PERSON,id,{expectedRevision:job.revision,cardDigest:card.digest});
    }else{
      w=await nativeJob(t,request,{syntheticTransport:false});id=w.id;
      await w.engine.receiveFilesystemInterruption(PERSON,id,w.result('completed',{...files,'index.js':'module.exports=(a,b)=>a+b;\n'}));
    }
    await quiet(w.engine);
    const view=w.engine.view(id),d=view.decisions.at(-1);
    assert.equal(d?.kind,'disagreement',JSON.stringify({status:view.status,blocked:view.blocked}));
    // The first grounded finding went to the builder, whose correction was checked and reviewed again; the second
    // finding met the repair limit of this trial.
    const trail=await w.engine.receipt(id);
    assert.equal(fixes.length,1);
    assert.match(fixes[0],/Calling the function without a second input returns NaN/);
    assert.deepEqual(trail.reviews.map(r=>r.verdict),['fail','fail']);
    assert.ok(trail.checkRuns.every(r=>r.status==='passed'));
    assert.equal(trail.costs.repairRounds,1);
    assert.deepEqual(d.options,['keep_unresolved']);
    assert.equal(d.alternateRequests,undefined);
    const receipt=await w.engine.receipt(id);
    assert.deepEqual(receipt.decisions.at(-1).options,d.options);
    for (const choice of ['accept_with_exception','one_more_round','change_requirement'])
      await assert.rejects(w.engine.decide(PERSON,id,{decisionId:d.id,choice,expectedRevision:view.revision}),{code:'BAD_CHOICE'});
    // Restore an older pending card: projecting its current buttons must not mutate its stored receipt.
    const legacyStore=structuredClone(w.store.data);
    const legacy=legacyStore.jobs[id].decisions.at(-1);
    legacy.options=['accept_with_exception','one_more_round','keep_unresolved'];
    legacy.alternateRequests=['Some other goal'];
    const fresh=setup({workers:w.workers}); fresh.store.data=legacyStore; await fresh.engine.init();
    const before=await fresh.engine.receipt(id), projected=fresh.engine.view(id).decisions.at(-1);
    assert.deepEqual(before.decisions.at(-1).options,legacy.options);
    assert.deepEqual(projected.options,['keep_unresolved']);
    assert.equal(projected.alternateRequests,undefined);
    assert.deepEqual(await fresh.engine.receipt(id),before);
    const closed=await w.engine.decide(PERSON,id,{decisionId:d.id,choice:'keep_unresolved',expectedRevision:view.revision});
    assert.equal(closed.status,'unresolved');
    assert.equal((await verifyReceipt(await w.engine.receipt(id),w.engine.checkpoint(id))).ok,true);
  });

test('a local version that still fails its protected checks at the repair limit is never reviewed and becomes the owner decision',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    let reviews=0;
    const builderRequests=[];
    const request=(ep,body)=>{
      if (ep==='/api/ps') return passingReview(ep,body);
      assert.equal(ep,'/api/chat');
      if (body.model===REVIEW_MODEL) { reviews++; return passingReview(ep,body); }
      assert.equal(body.model,CLEAN_MODEL);
      const message=JSON.parse(body.messages[1].content);
      builderRequests.push(message);
      const current=message.context.editableSources['index.js'];
      const edit=current.includes('a*b')?{path:'index.js',find:'a*b',replace:'a/b'}:{path:'index.js',find:'a-b',replace:'a*b'};
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[edit]})},prompt_eval_count:8,eval_count:8};
    };
    const w=await configured(request,{syntheticTransport:false});
    const {recoveryTrial,controlledInterruption,...spec}=w.spec;
    const {job,card}=await w.engine.createJob(PERSON,{...spec,builder:spec.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
      localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}});
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    await quiet(w.engine);
    const r=await w.engine.receipt(job.id);
    // No review is spent on a failing version.
    assert.equal(reviews,0);
    assert.equal(r.reviews.length,0);
    // The builder's own repair, within this trial's one repair round, received the first version's actual result.
    assert.equal(builderRequests.length,2);
    const failed=builderRequests[1].context.feedback.find(f=>f.status==='failed');
    assert.match(failed.detail,/6 !== 5/);
    assert.equal(r.costs.repairRounds,1);
    assert.deepEqual(r.checkRuns.map(c=>c.status),['failed']);
    const stored=w.engine.state.jobs[job.id].decisions.at(-1);
    assert.equal(stored.kind,'disagreement');
    assert.match(stored.question,/requires passing project checks/);
    assert.equal(stored.positions[0].who,'Protected checks');
    assert.match(stored.positions[0].text,/node test.index.js/);
    assert.deepEqual(w.engine.view(job.id).decisions.at(-1).options,['keep_unresolved']);
    assert.equal((await verifyReceipt(r,w.engine.checkpoint(job.id))).ok,true);
  });

test('contract control with injected identities: healthy completion, byte-bound review and zero-call reopen',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let reviews=0;
    const w=await nativeJob(t,(ep,body)=>{if(ep==='/api/chat')reviews++;return passingReview(ep,body);},{syntheticTransport:false});
    const fixed={...files,'index.js':'module.exports=(a,b)=>a+b;\n'};
    const done=w.result('completed',fixed);
    await Promise.all([1,2].map(()=>w.engine.receiveFilesystemInterruption(PERSON,w.id,done)));
    await quiet(w.engine);
    const r=await w.engine.receipt(w.id);
    assert.equal(r.job.status,'complete',JSON.stringify(r.job.blocked));
    assert.equal(r.checkRuns.at(-1).status,'passed');
    assert.equal(r.events.filter(e=>e.type==='terminal.completed').length,1);
    assert.equal(r.trialUsage.builderGenerationIntents,0);
    assert.equal(reviews,1);
    assert.equal(r.acceptance.candidateHash,r.candidates[0].hash);
    assert.equal(JSON.parse(r.candidates[0].content)['index.js'],fixed['index.js']);
    assert.equal(r.acceptance.reviewScope.binding,r.reviews[0].scope.binding);
    const checkpoint=w.engine.checkpoint(w.id);
    assert.equal((await verifyReceipt(r,checkpoint)).ok,true);
    const reopened=setup({store:w.store,workers:w.workers,syntheticTransport:true});
    await reopened.engine.init();await quiet(reopened.engine);
    assert.deepEqual(await reopened.engine.receipt(w.id),r);
    assert.equal(reviews,1);
});

for(const kind of ['quota_exhausted','worker_lost']){
  test('duplicate observed '+kind+' dispatches a single approved local replacement',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      let posts=0;
      const w=await nativeJob(t,(endpoint)=>{if(endpoint==='/api/chat')posts++;throw Object.assign(Error('synthetic local request stopped'),{kind:'local_runtime'});});
      const signal=w.result(kind,files);
      await Promise.all([1,2].map(()=>w.engine.receiveFilesystemInterruption(PERSON,w.id,signal)));
      await quiet(w.engine);
      const r=await w.engine.receipt(w.id);
      assert.equal(r.events.filter(e=>e.type==='handoff.created'&&e.data.to===w.spec.backups[0]).length,1);
      assert.equal(r.attempts.filter(a=>a.connectionId===w.spec.backups[0]).length,1);
      assert.equal(r.attempts[0].error.kind,kind);
      assert.equal(posts,1);
      assert.equal((await verifyReceipt(r,w.engine.checkpoint(w.id))).ok,true);
    });
}
for(const kind of ['rate_limited','auth_failed','safety_refusal','uncertain','worker_lost']){
  test('normal source holds without another worker on '+kind+(kind==='worker_lost'?' with an ambiguous snapshot':''),
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      const w=await nativeJob(t,()=>assert.fail('Unexpected replacement'));
      const status=kind==='worker_lost'?'ambiguous':'captured';
      await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result(kind,files,status));
      await quiet(w.engine);
      const r=await w.engine.receipt(w.id);
      assert.equal(r.attempts.length,1);
      assert.equal(r.job.status,'paused');
      assert.equal(w.engine.view(w.id).blocked.reason,kind==='worker_lost'?'uncertain':kind);
      assert.equal((await verifyReceipt(r,w.engine.checkpoint(w.id))).ok,true);
    });
}

test('a declared stand-in never qualifies a healthy capture as independently reviewed', {skip:!hasImage},async t=>{
  const w=await nativeJob(t,()=>assert.fail('A stand-in cannot be the independent reviewer'));
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',{...files,'index.js':'module.exports=(a,b)=>a+b;\n'}));
  await quiet(w.engine);
  const r=await w.engine.receipt(w.id);
  assert.equal(r.job.status,'paused');
  assert.equal(r.job.blocked.reason,'no_independent_reviewer');
  assert.equal(r.trust.simulated,true);
  assert.equal(r.candidates.length,1);
  assert.equal(r.checkRuns.at(-1).status,'passed');
  assert.equal(r.reviews.length,0);
  assert.equal((await verifyReceipt(r,w.engine.checkpoint(w.id))).ok,true);
});

test('owner Stop during reconciliation wins over replacement, review and later old-writer results',
 {skip:!hasImage},async t=>{
  const w=await nativeJob(t,()=>assert.fail('Stop must prevent new requests'));
  let captured,release;
  const entered=new Promise(resolve=>{captured=resolve;});
  const latch=new Promise(resolve=>{release=resolve;});
  const signal=w.result('worker_lost',files);
  const observe=signal.reconcileAndCapture;
  signal.reconcileAndCapture=async()=>{captured();await latch;return observe();};
  const recording=w.engine.receiveFilesystemInterruption(PERSON,w.id,signal);
  await entered;
  const stop=w.engine.stop(PERSON,w.id);
  await new Promise(r=>setImmediate(r));release();
  await Promise.all([stop,recording]);await quiet(w.engine);
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,signal);
  await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',files)));
  const r=await w.engine.receipt(w.id);
  assert.equal(r.job.status,'stopped');
  assert.equal(r.handoffs.length,0);
  assert.equal(r.attempts.length,1);
  assert.equal(r.trialUsage.localGenerationIntents,0);
});

test('a red native candidate goes straight to the approved backup with the actual check results; only the repair is reviewed',
 {skip:!hasImage},async t=>{
  let repairs=0,repairRequest=null;
  const w=await nativeJob(t,(ep,body)=>{
    if (ep==='/api/chat' && body.model===REVIEW_MODEL) {
      const p=JSON.parse(body.messages[1].content);
      // Product owner decision (2026-12-01): a version whose protected checks fail is never sent for review.
      if (p.execution.status==='failed') assert.fail('a failing version was sent for review');
    }
    if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
    assert.equal(ep,'/api/chat');
    assert.equal(body.model,CLEAN_MODEL);
    repairs++;
    repairRequest=JSON.parse(body.messages[1].content);
    return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
      {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
  },{syntheticTransport:false});
  const partial={...files,'index.js':'// useful native edit\nconsole.log("subtracting the inputs");\n'+files['index.js']};
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',partial));await quiet(w.engine);
  const r=await w.engine.receipt(w.id);
  assert.equal(r.job.status,'complete',JSON.stringify(r.job.blocked));
  assert.equal(repairs,1);
  assert.equal(r.costs.repairRounds,1);
  assert.deepEqual(r.checkRuns.map(c=>c.status),['failed','passed']);
  assert.deepEqual(r.reviews.map(c=>c.verdict),['pass']);
  assert.equal(r.reviews[0].version,2);
  assert.equal(r.acceptance.version,2);
  assert.equal(JSON.parse(r.candidates[1].content)['index.js'],'// useful native edit\nconsole.log("subtracting the inputs");\nmodule.exports=(a,b)=>a+b;\n');
  // The repair request carried the protected command's actual result: its assertion and its output.
  const failed=repairRequest.context.feedback.find(f=>f.status==='failed');
  assert.equal(failed.test,'node test/index.js');
  assert.match(failed.detail,/-1 !== 5/);
  assert.match(failed.output,/subtracting the inputs/);
  assert.equal(failed.protectedTestSource,files['test/index.js']);
  assert.ok(r.events.some(e=>e.type==='repair.round' && e.data.after==='protected_checks_failed' && e.data.version===1));
  assert.equal((await verifyReceipt(r,w.engine.checkpoint(w.id))).ok,true);
});

test('at the repair limit the builder keeps its last checked failing version for the owner decision instead of failing the attempt',
 {skip:!hasImage},async t=>{
  let repairs=0,reviews=0;
  const w=await nativeJob(t,(ep,body)=>{
    if (ep==='/api/ps') return passingReview(ep,body);
    if (body.model===REVIEW_MODEL) { reviews++; return passingReview(ep,body); }
    assert.equal(body.model,CLEAN_MODEL);
    repairs++;
    return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
      {path:'index.js',find:'a-b',replace:'a*b'}]})},prompt_eval_count:8,eval_count:8};
  },{syntheticTransport:false});
  const partial={...files,'index.js':'// native edit\n'+files['index.js']};
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',partial));await quiet(w.engine);
  const r=await w.engine.receipt(w.id);
  // One repair generation (the trial's one repair round); its failing result is kept as version 2, not lost.
  assert.equal(repairs,1);
  assert.equal(reviews,0);
  assert.equal(r.costs.repairRounds,1);
  assert.equal(r.candidates.length,2);
  assert.equal(JSON.parse(r.candidates[1].content)['index.js'],'// native edit\nmodule.exports=(a,b)=>a*b;\n');
  assert.deepEqual(r.checkRuns.map(c=>c.status),['failed','failed']);
  assert.ok(r.attempts.every(a=>a.error?.kind!=='local_limit'),JSON.stringify(r.attempts.map(a=>a.error)));
  const d=w.engine.state.jobs[w.id].decisions.at(-1);
  assert.equal(d.kind,'disagreement');
  assert.equal(d.positions[0].who,'Protected checks');
  assert.match(d.positions[0].text,/node test.index.js/);
  assert.equal((await verifyReceipt(r,w.engine.checkpoint(w.id))).ok,true);
});

test('a blocked protected result is held, never reviewed; the owner Retry re-runs the checks first',
 {skip:!hasImage},async t=>{
  // Codex's code review: a protected command that ends abnormally is recorded as blocked, and such a
  // version used to be sent for review.
  let reviews=0,builds=0;
  const w=await nativeJob(t,(ep,body)=>{
    if (ep==='/api/ps') return passingReview(ep,body);
    if (body.model===REVIEW_MODEL) { reviews++; return passingReview(ep,body); }
    builds++;
    return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:'{"tool":"check_edit","edits":[]}'},prompt_eval_count:8,eval_count:8};
  },{syntheticTransport:false});
  const blocked={...files,'index.js':'process.exit(130);\nmodule.exports=(a,b)=>a+b;\n'};
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',blocked));await quiet(w.engine);
  const r=await w.engine.receipt(w.id);
  assert.deepEqual(r.checkRuns.map(c=>c.status),['blocked']);
  assert.equal(reviews,0,'a blocked result is never reviewed');
  assert.equal(builds,0,'and it is not a failing result to repair');
  const view=w.engine.view(w.id);
  assert.equal(view.status,'paused');
  assert.equal(view.blocked.reason,'protected_checks_unavailable');
  assert.equal(view.blocked.checks,'blocked');
  // Retry re-runs the protected checks of the same version; they are still blocked, so it is held again with nothing sent.
  await w.engine.retry(PERSON,w.id,{expectedRevision:view.revision});await quiet(w.engine);
  const again=await w.engine.receipt(w.id);
  assert.deepEqual(again.checkRuns.map(c=>c.status),['blocked','blocked']);
  assert.ok(again.events.some(e=>e.type==='candidate.rechecked'));
  assert.equal(reviews,0);
  assert.equal(w.engine.view(w.id).blocked.reason,'protected_checks_unavailable');
  assert.equal((await verifyReceipt(again,w.engine.checkpoint(w.id))).ok,true);
});

async function localRedAtLimit(request) {
  const w=await configured(request,{syntheticTransport:false});
  const {recoveryTrial,controlledInterruption,...spec}=w.spec;
  const {job,card}=await w.engine.createJob(PERSON,{...spec,builder:spec.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
    localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}});
  await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
  await quiet(w.engine);
  return {w,id:job.id};
}
function failingBuilder(counts) {
  return (ep,body)=>{
    if (ep==='/api/ps') return passingReview(ep,body);
    if (body.model===REVIEW_MODEL) { counts.reviews++; return passingReview(ep,body); }
    counts.builds++;
    const current=JSON.parse(body.messages[1].content).context.editableSources['index.js'];
    const edit=current.includes('a*b')?{path:'index.js',find:'a*b',replace:'a/b'}:{path:'index.js',find:'a-b',replace:'a*b'};
    return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[edit]})},prompt_eval_count:8,eval_count:8};
  };
}

for (const fresh of [false,true]) test('Stop and Resume at the repair limit restore the decision'+(fresh?' after a fresh start':' in the same process'),
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    // Codex's code review: Resume used to replay the saved build plan and send a third generation.
    const counts={builds:0,reviews:0};
    const {w,id}=await localRedAtLimit(failingBuilder(counts));
    assert.equal(counts.builds,2);
    const before=w.engine.view(id);
    assert.equal(before.status,'needs_decision');
    const first=w.engine.state.jobs[id].decisions.at(-1);
    let engine=w.engine;
    await engine.stop(PERSON,id,'owner stop at the decision');
    assert.equal(engine.state.jobs[id].decisions.find(d=>d.id===first.id).status,'void');
    if (fresh) {
      const reopened=setup({workers:w.workers});
      reopened.store.data=structuredClone(w.store.data);
      await reopened.engine.init();
      engine=reopened.engine;
    }
    const resumed=await engine.resume(PERSON,id,{expectedRevision:engine.view(id).revision});
    await quiet(engine);
    assert.equal(resumed.status,'needs_decision');
    assert.equal(engine.view(id).status,'needs_decision');
    assert.equal(counts.builds,2,'no generation after Resume');
    assert.equal(counts.reviews,0);
    const decisions=engine.state.jobs[id].decisions;
    const restored=decisions.at(-1);
    assert.equal(restored.status,'open');
    assert.equal(restored.kind,'disagreement');
    assert.equal(restored.restoredFrom,first.id);
    assert.equal(decisions.find(d=>d.id===first.id).status,'void','the voided decision stays in the trail');
    assert.deepEqual(engine.view(id).decisions.at(-1).options,['keep_unresolved']);
    const r=await engine.receipt(id);
    assert.equal(r.costs.repairRounds,1);
    assert.equal((await verifyReceipt(r,engine.checkpoint(id))).ok,true);
    const closed=await engine.decide(PERSON,id,{decisionId:restored.id,choice:'keep_unresolved',expectedRevision:engine.view(id).revision});
    assert.equal(closed.status,'unresolved');
  });

test('a saved review plan for a failing version is recomputed at dispatch, within the remaining repair authority',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    // Codex's code review: a store saved by an earlier build held a review plan for a failing version,
    // and Retry sent that failing version to the reviewer.
    const counts={builds:0,reviews:0};
    const {w,id}=await localRedAtLimit(failingBuilder(counts));
    const legacy=structuredClone(w.store.data);
    const saved=legacy.jobs[id];
    for (const d of saved.decisions) if (d.status==='open') { d.status='void'; d.voidReason='earlier build'; }
    saved.status='paused';
    saved.blocked={reason:'not_sent',role:'checker',since:saved.createdAt};
    saved.next={action:'review',role:'checker',version:saved.candidates.at(-1).version};
    const reopened=setup({workers:w.workers});
    reopened.store.data=legacy;
    await reopened.engine.init();
    await reopened.engine.retry(PERSON,id,{expectedRevision:reopened.engine.view(id).revision});
    await quiet(reopened.engine);
    assert.equal(counts.reviews,0,'the failing version is never reviewed');
    assert.equal(counts.builds,2,'no repair authority remains, so no builder call either');
    const view=reopened.engine.view(id);
    assert.equal(view.status,'needs_decision');
    assert.equal(view.decisions.at(-1).kind,'disagreement');
    const r=await reopened.engine.receipt(id);
    assert.ok(r.events.some(e=>e.type==='plan.recomputed' && e.data.from==='review'));
    assert.equal(r.costs.repairRounds,1);
  });

test('an expired native lease can settle once but cannot release a prompt or dispatch another worker',
 {skip:!hasImage},async t=>{
  const w=await nativeJob(t,()=>assert.fail('No authorized time remains'));
  w.advance(30*60_000);
  assert.throws(()=>w.engine.terminalTask(w.id,w.attemptId,'codex'),{code:'NOT_WAITING'});
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('cancelled',files));
  await quiet(w.engine);
  const r=await w.engine.receipt(w.id);
  assert.equal(r.job.blocked.reason,'cancelled');
  assert.equal(r.attempts[0].nativeInterruption.status,'captured');
  assert.equal(r.trialUsage.localGenerationIntents,0);
});

// Product owner decision (2026-12-01): Stop cancels the stopped job's own local request through its signal, and the Stop record
// says so and that new local work waits until the local service confirms the release. A reply that still arrives is
// never applied: no candidate, no review, no further dispatch.
test('Stop during a local generation cancels its request, and a late reply is never applied',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    let entered,release,builderCalls=0;
    const inFlight=new Promise(resolve=>{entered=resolve;});
    const latch=new Promise(resolve=>{release=resolve;});
    let seenSignal=null;
    const w=await configured(async(endpoint,body,ms,id,signal)=>{
      if(endpoint==='/api/chat' && body.model===CLEAN_MODEL){
        builderCalls++;seenSignal=signal;entered();await latch;
        return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
          {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
      }
      return passingReview(endpoint,body);
    });
    const {recoveryTrial,controlledInterruption,...rest}=w.spec;
    const local={...rest,builder:rest.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
      localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}};
    const {job,card}=await w.engine.createJob(PERSON,local);
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    await inFlight;
    const stopped=await w.engine.stop(PERSON,job.id);
    const lines=stopped.brakes.at(-1).lists.failed_or_unobserved;
    const line=lines.find(x=>/SPIRALMESH cancelled this local request and discards any reply; new local work waits until the local model service confirms that it released the request, within that work's own limits$/.test(x));
    assert.ok(line,JSON.stringify(lines));
    assert.equal(seenSignal?.aborted,true,'Stop reached the outbound request');
    release();
    await quiet(w.engine);
    const r=await w.engine.receipt(job.id);
    assert.equal(r.job.status,'stopped');
    assert.equal(r.candidates.length,0,'the late reply is never applied');
    assert.equal(r.reviews.length,0);
    assert.equal(builderCalls,1,'no further dispatch after Stop');
    assert.ok(r.attempts[0].cancelRequestedAt,'the attempt records the cancellation');
    assert.equal((await verifyReceipt(r,w.engine.checkpoint(job.id))).ok,true);
  });

// Product owner report (2026-12-01), the observed failure: Stop two seconds into local work, then at once another local job. That
// job's builder call used to spend its whole 120 s allowance queued after the stopped request. Now Stop cancels the
// request, and the next job waits before dispatch, with no attempt and no counted call, until the local service's own
// report confirms the release, then continues by itself; or, at its own limit, pauses with the specific reason.
async function stopThenNext({release}) {
  let phase='idle',tick=0,builderCalls=0,entered;
  const inFlight=new Promise(resolve=>{entered=resolve;});
  const reply={model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
    {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
  // The service report: not loaded before the first request; a moving expiry while the cancelled request still runs
  // (the first request after a load); a settled expiry once the runtime released it.
  const ps=()=>phase==='idle'?[]:phase==='running'?[{name:CLEAN_MODEL,expires_at:'2026-12-01T05:00:'+String(tick++%60).padStart(2,'0')+'Z'}]
    :[{name:CLEAN_MODEL,expires_at:'2026-12-01T05:15:00Z'}];
  const request=async(endpoint,body,ms,id,signal)=>{
    if(endpoint==='/api/ps') return {models:ps()};
    if(endpoint==='/api/chat' && body.model===CLEAN_MODEL){
      builderCalls++;
      if(builderCalls===1){
        phase='running';entered();
        return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{kind:'uncertain'})),{once:true}));
      }
      return reply;
    }
    return passingReview(endpoint,body);
  };
  // Runner activity: busy until the runtime is released (the acceptance reviewer's case keeps it busy after the expiry settles).
  const guard=createLocalGuard(async()=>(await request('/api/ps')).models,{pauseMs:1,readActivity:async()=>phase==='released'?0:11700});
  const w=await configured(request,{guard});
  const {recoveryTrial,controlledInterruption,...rest}=w.spec;
  const local={...rest,builder:rest.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
    localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}};
  const start=async()=>{
    const {job,card}=await w.engine.createJob(PERSON,local);
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    return job.id;
  };
  const until=async(check,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return true;await new Promise(r=>setTimeout(r,50));}return false;};
  const first=await start();
  await inFlight;
  await w.engine.stop(PERSON,first);
  await quiet(w.engine);
  const second=await start();
  assert.ok(await until(()=>w.engine.view(second).localWait),'the next job shows that it is waiting');
  const waiting=w.engine.view(second);
  assert.equal(waiting.status,'running');
  assert.equal(waiting.localWait.reason,'releasing');
  assert.equal(waiting.attempts.length,0,'no attempt while it waits');
  assert.equal(builderCalls,1,'nothing sent behind the unreleased request');
  return {w,first,second,setPhase:value=>{phase=value;},calls:()=>builderCalls,until};
}

test('after Stop the next local job waits for the local service to confirm the release, then continues by itself',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const {w,first,second,setPhase,calls,until}=await stopThenNext({});
    await new Promise(r=>setTimeout(r,1500));
    assert.equal(calls(),1,'still nothing sent while the release is unconfirmed');
    // The acceptance reviewer: the scheduler reports the request finished (settled new expiry) while the runner still
    // computes. That signal alone admits nothing.
    setPhase('settled-busy');
    await new Promise(r=>setTimeout(r,1500));
    assert.equal(calls(),1,'a settled expiry alone admits nothing while the runner computes');
    assert.equal(w.engine.view(second).localWait?.reason,'releasing');
    setPhase('released');
    assert.ok(await until(()=>calls()===2),'the next job sent its builder request by itself after the release');
    assert.ok(await until(()=>w.engine.view(second).status!=='running' || w.engine.view(second).checkRuns.length>0));
    await w.engine.stop(PERSON,second).catch(()=>{});
    await quiet(w.engine);
    const r=await w.engine.receipt(second);
    const ended=r.events.find(e=>e.type==='local.wait_ended');
    assert.ok(r.events.some(e=>e.type==='local.waiting'));
    assert.ok(ended && ended.data.waitedMs>=0,'the wait is on the record');
    assert.match(ended.data.released[0].evidence,/^model expiry reset after the request ended, and the runtime was idle/);
    assert.equal(ended.data.released[0].reason,'cancelled');
    assert.equal(r.attempts[0].role,'builder');
    assert.ok(Date.parse(r.attempts[0].sentAt)>=Date.parse(r.events.find(e=>e.type==='local.waiting').at),'sent only after waiting');
    assert.equal(r.localUsage.localGenerationIntents>=1,true);
    for(const id of [first,second]) assert.equal((await verifyReceipt(await w.engine.receipt(id),w.engine.checkpoint(id))).ok,true);
  });

test('if the local service never confirms the release, the next job pauses at its own limit with that reason, having sent nothing',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const {w,first,second,calls,until}=await stopThenNext({});
    const root=w.engine.state.jobs[second];
    w.advance(root.caps.maxMinutes*60_000+1000);
    assert.ok(await until(()=>w.engine.view(second).status==='paused'),'paused at the limit');
    const v=w.engine.view(second);
    assert.equal(v.blocked.reason,'local_service_busy');
    assert.match(v.blocked.detail,/had not confirmed that a cancelled SPIRALMESH request was released/);
    assert.equal(v.attempts.length,0);
    assert.equal(calls(),1);
    assert.equal(v.localWait,undefined);
    const r=await w.engine.receipt(second);
    assert.equal(r.localUsage.localGenerationIntents,0,'no allowance used');
    await w.engine.stop(PERSON,second);
    await w.engine.stop(PERSON,first).catch(()=>{});
    for(const id of [first,second]) assert.equal((await verifyReceipt(await w.engine.receipt(id),w.engine.checkpoint(id))).ok,true);
  });

// Codex's verification: two separately consented local jobs (distinct roots) both passed admission
// before either registered its request, and both reached the local service. Admission is now atomic: the check and the
// reservation happen in the same tick, and the reservation lasts until that send ends.
test('two separately consented local jobs never enter the local service together; the second waits and then continues',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    let releaseFirst,dispatches=0;
    const firstLatch=new Promise(resolve=>{releaseFirst=resolve;});
    const guard=createLocalGuard(async()=>[],{pauseMs:1});
    const request=async(endpoint,body)=>{
      if(endpoint!=='/api/chat') return passingReview(endpoint,body);
      assert.equal(body.model,CLEAN_MODEL);
      dispatches++;
      if(dispatches===1) await firstLatch;
      throw Object.assign(Error('Stand-in finished'),{kind:'refused_by_model'});
    };
    const w=await configured(request,{guard});
    const {recoveryTrial,controlledInterruption,...rest}=w.spec;
    const local={...rest,builder:rest.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
      localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}};
    const drafts=await Promise.all([w.engine.createJob(PERSON,local),w.engine.createJob(PERSON,local)]);
    assert.notEqual(drafts[0].job.rootId,drafts[1].job.rootId,'distinct roots');
    await Promise.all(drafts.map(({job,card})=>w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest})));
    const until=async(check,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return true;await new Promise(r=>setTimeout(r,25));}return false;};
    const views=()=>drafts.map(({job})=>w.engine.view(job.id));
    assert.ok(await until(()=>dispatches===1 && views().some(v=>v.localWait)),'one job sends, the other waits visibly');
    await new Promise(r=>setTimeout(r,300));
    assert.equal(dispatches,1,'never two at once');
    const [a,b2]=views();
    const sender=a.attempts.length?a:b2, waiter=sender===a?b2:a;
    assert.equal(sender.attempts[0].state,'sent');
    assert.equal(waiter.attempts.length,0,'the waiting job has no attempt');
    assert.equal(waiter.localWait.reason,'running');
    releaseFirst();
    assert.ok(await until(()=>dispatches===2),'the second job sent by itself after the first finished');
    await quiet(w.engine);
    const r=await w.engine.receipt(waiter.id);
    assert.ok(r.events.some(e=>e.type==='local.waiting') && r.events.some(e=>e.type==='local.wait_ended'));
    for(const {job} of drafts) assert.equal((await verifyReceipt(await w.engine.receipt(job.id),w.engine.checkpoint(job.id))).ok,true);
  });

// Codex's closure note and his successor acceptance test 1: a build that a
// Stop ends before the owner's first native Start used no native slot. Resume prepares the build again on the same job,
// consent and deadline, also after a restart; the stopped attempt stays in the record; a launch claim that won stays
// spent; and the receipt checker binds that history. Both orderings and repeated Stop and Resume run on the Codex card
// (one native attempt) and on the Claude Code card with normal completion (the build and one repair).
test('a build that a Stop withdrew before its launch never holds the build slot, on one-attempt and two-attempt cards',()=>{
  const codex={primary:'p',backup:'local',reviewer:'reviewer'};
  const claude={...codex,maxNativeAttempts:2,primaryProvider:'anthropic_subscription',controlledInterruption:false};
  const job=(policy,attempts,launched=[])=>({recoveryTrial:policy,attempts,counters:{repairRounds:0},
    events:launched.map(attemptId=>({type:'trial.native_launch_intent',data:{attemptId}}))});
  const build=(id,state,extra={})=>({connectionId:'p',action:'build',id,state,...extra});
  const stopped=(id,state,extra={})=>build(id,state,{fenceReason:'job stopped',...extra});
  const completed=build('b','executed',{nativeInterruption:{complete:true,kind:'completed'}});
  for (const policy of [codex,claude]) {
    for (const state of ['fenced','uncertain','late']) {
      assert.equal(trialDispatchHold(job(policy,[stopped('a',state)]),'p','build'),null,state);
      assert.equal(trialDispatchHold(job(policy,[stopped('a','fenced'),stopped('b',state)]),'p','build'),null,state);
    }
    // Kept: a launched build, a build waiting for its Start, a build fenced or ended for another reason, a build with a
    // native record, a stopped repair at the head of the primary attempts, and a live or completed build after a
    // withdrawn one.
    assert.equal(trialDispatchHold(job(policy,[stopped('a','fenced')],['a']),'p','build'),'native_attempt_limit');
    for (const held of [build('a','sent'),build('a','uncertain'),build('a','late'),build('a','fenced',{fenceReason:'native_completion'}),
        stopped('a','executed'),stopped('a','failed'),stopped('a','uncertain',{nativeInterruption:{complete:true,kind:'uncertain'}}),
        stopped('a','fenced',{nativeEvidence:{model:'m'}}),stopped('a','fenced',{action:'fix'})])
      assert.equal(trialDispatchHold(job(policy,[held]),'p','build'),'native_attempt_limit',JSON.stringify(held));
    assert.equal(trialDispatchHold(job(policy,[stopped('a','fenced'),build('b','sent')]),'p','build'),'native_attempt_limit');
    assert.equal(trialDispatchHold(job(policy,[stopped('a','uncertain'),completed],['b']),'p','build'),'native_attempt_limit');
  }
  // On the repair card the one repair follows the completed build that holds the slot, after any withdrawn build; a
  // withdrawn build is never the build a repair follows, and a one-attempt card still has no native repair.
  for (const state of ['fenced','uncertain','late'])
    assert.equal(trialDispatchHold(job(claude,[stopped('a',state),completed],['b']),'p','fix'),null,state);
  assert.equal(trialDispatchHold(job(claude,[stopped('a','fenced'),stopped('b','uncertain')]),'p','fix'),'native_attempt_limit');
  assert.equal(trialDispatchHold(job(claude,[stopped('a','uncertain'),completed,{connectionId:'p',action:'fix',id:'c',state:'sent'}],['b']),'p','fix'),
    'native_attempt_limit');
  assert.equal(trialDispatchHold(job(codex,[stopped('a','fenced'),completed],['b']),'p','fix'),'native_attempt_limit');
});

const passing={...files,'index.js':'module.exports=(a,b)=>a+b;\n'};
const failing={...files,'index.js':'module.exports=(a,b)=>a*b;\n'};
const routeName=route=>route==='claude'?'Claude Code':'Codex';

// A recovery card with its first native build prepared for the owner's Start: the Codex card (one native attempt), or a
// Claude Code card with normal completion (the build and one repair) or with the interruption test (one attempt). By
// default local builds are refused and reviews pass.
async function preparedTrial(t,route,{controlledInterruption=false,request}={}) {
  let reviews=0,localBuilds=0;
  const w=await configured(request ?? ((ep,body)=>{
    if(ep==='/api/chat' && body.model===CLEAN_MODEL){localBuilds++;throw Object.assign(Error('The local backup must not build here'),{kind:'local_runtime'});}
    if(ep==='/api/chat') reviews++;
    return passingReview(ep,body);
  }),{syntheticTransport:false});
  const work=await mkdtemp(path.join(tmpdir(),'sm-first-start-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  w.engine.attemptFiles=new AttemptFiles(work);
  let spec={...w.spec,controlledInterruption};
  if (route==='claude') {
    const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
    spec={...spec,builder:primary.id,caps:{...baseCaps,maxCalls:controlledInterruption?7:8}};
  }
  const {job,card}=await w.engine.createJob(PERSON,spec);
  assert.equal(job.recoveryTrial.maxNativeAttempts,route==='claude' && !controlledInterruption?2:1);
  await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
  await quiet(w.engine);
  const first=w.engine.view(job.id).attempts[0];
  assert.deepEqual([first.action,first.connectionId,first.state],['build',spec.builder,'sent']);
  return Object.assign(w,{id:job.id,spec,first,restarts:0,reviews:()=>reviews,localBuilds:()=>localBuilds});
}

// Reopens the same store in a new engine, as after a restart of the app. A new engine counts its ids from one again, so
// each restart marks the ids it mints.
async function reopen(w) {
  const fresh=setup({store:w.store,workers:w.workers,syntheticTransport:false});
  const mint=fresh.engine.newId,mark='-r'+(++w.restarts);
  fresh.engine.newId=p=>mint(p)+mark;
  fresh.engine.attemptFiles=w.engine.attemptFiles;
  await fresh.engine.init();
  w.engine=fresh.engine;
}

// One Stop before the owner's Start, an optional restart, then Resume. The same job prepares the build again under the
// same consent and deadline, and the stopped attempt stays in the record with no launch. The stopped and the pending
// records both verify.
async function stopBeforeStart(w,restart) {
  const before=w.engine.view(w.id), withdrawn=before.attempts.at(-1);
  assert.deepEqual([withdrawn.action,withdrawn.state],['build','sent']);
  await w.engine.stop(PERSON,w.id);
  await quiet(w.engine);
  if (restart) await reopen(w);
  const stopped=w.engine.view(w.id);
  assert.equal(stopped.attempts.find(a=>a.id===withdrawn.id).state,restart?'uncertain':'fenced');
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id))).ok,true,'the stopped record verifies');
  await w.engine.resume(PERSON,w.id,{expectedRevision:stopped.revision});
  await quiet(w.engine);
  const v=w.engine.view(w.id), build=v.attempts.at(-1);
  assert.notEqual(build.id,withdrawn.id);
  assert.deepEqual([build.action,build.connectionId,build.state,v.status],['build',w.spec.builder,'sent','running'],JSON.stringify(v.blocked));
  assert.deepEqual(v.grants.map(g=>[g.id,g.status]),before.grants.map(g=>[g.id,g.status]));
  assert.equal(build.terminalGrantId,withdrawn.terminalGrantId);
  assert.equal(v.usage.startedAt,before.usage.startedAt);
  assert.deepEqual([v.trialUsage.nativeAttempts,v.trialUsage.nativeLaunchIntents],[before.trialUsage.nativeAttempts+1,before.trialUsage.nativeLaunchIntents]);
  await assert.rejects(w.engine.claimNativeTrialStart(w.id,withdrawn.id,claimFor(w.engine,w.id)),{code:'NOT_WAITING'});
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id))).ok,true,'the pending record verifies');
  return {withdrawn,build};
}

// The managed controller's completion of a launched native attempt, with its captured files.
async function completeNative(w,attemptId,fileSet,route) {
  const claude=route==='claude';
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,{attemptId,kind:'completed',expectedRevision:w.engine.view(w.id).revision,
    source:claude?'claude_code_interactive':'codex_app_server',nativeEvidence:claude?claudeEvidence:nativeEvidence,
    reconcileAndCapture:async()=>({status:'captured',jobId:w.id,attemptId,files:fileSet,digest:await digest(fileSet)})});
  await quiet(w.engine);
}

// A receipt changed and then made internally consistent again (events re-chained, anchor and payload digest
// recomputed), so only the rule under test can refuse it.
async function resealedReceipt(receipt,change) {
  const r=structuredClone(receipt);
  await change(r);
  let prev='0'.repeat(64);
  for (const [i,e] of r.events.entries()) {e.seq=i+1;e.prev=prev;delete e.hash;e.hash=await digest(e);prev=e.hash;}
  r.anchor={...r.anchor,count:r.events.length,head:prev};
  delete r.payloadDigest;r.payloadDigest=await digest(r);
  return r;
}

for (const route of ['codex','claude']) for (const restart of [false,true])
  test('two Stops before the first '+routeName(route)+' Start, then a launched build: the build keeps its slot and the receipt binds the history'+
    (restart?', across restarts':''),{skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    const {withdrawn:first}=await stopBeforeStart(w,restart);
    const {withdrawn:second,build}=await stopBeforeStart(w,restart);
    if (route==='codex') {
      await w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id));
      await assert.rejects(w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id)),{code:'NOT_WAITING'});
      await completeNative(w,build.id,passing,route);
    } else {
      // The re-prepared build runs through the real launch service and supervisor. Its failing result goes back to Claude
      // Code for the card's one repair, not to the local backup.
      const task=await superviseRepair(w,build.id,[failing['index.js']]);
      assert.equal(task.repair,undefined,'a build task carries no repair facts');
      const v=w.engine.view(w.id), repair=v.attempts.at(-1);
      assert.deepEqual([repair.action,repair.connectionId,repair.state],['fix',w.spec.builder,'sent'],JSON.stringify(v.blocked));
      assert.equal(nativeRepairContext(w.engine.state.jobs[w.id],repair.id).repair.version,1);
      await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
      await completeNative(w,repair.id,passing,route);
    }
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.deepEqual([w.reviews(),w.localBuilds()],[1,0]);
    assert.deepEqual([receipt.trialUsage.nativeAttempts,receipt.trialUsage.nativeLaunchIntents,receipt.trialUsage.builderGenerationIntents],
      route==='codex'?[3,1,0]:[4,2,0]);
    assert.deepEqual([first,second].map(a=>receipt.attempts.find(x=>x.id===a.id).state),restart?['uncertain','uncertain']:['fenced','fenced']);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    assert.equal((await verifyReceipt(await resealedReceipt(receipt,()=>{}))).ok,true,'the resealed control verifies');
    const at=(r,id)=>r.attempts.find(a=>a.id===id);
    const stops=r=>r.events.flatMap((e,i)=>e.type==='job.stopped'?[i]:[]);
    for (const [label,change] of [
        ['a native result on the first withdrawn build',r=>{Object.assign(at(r,first.id),{state:'executed',nativeInterruption:{kind:'completed',complete:true,status:'captured'}});}],
        ['a native record on the second withdrawn build, still stopped',r=>{at(r,second.id).nativeEvidence=structuredClone(at(r,build.id).nativeEvidence);}],
        ['a second launched build',r=>{const i=r.events.findIndex(e=>e.type==='attempt.sent' && e.data.attemptId===first.id);
          r.events.splice(i+1,0,{...structuredClone(r.events[i]),type:'trial.native_launch_intent',data:{attemptId:first.id}});r.trialUsage.nativeLaunchIntents++;}],
        ['no Stop between the two withdrawn builds',r=>{r.events.splice(stops(r)[0],1);}],
        ['no Stop between the second withdrawn build and the build',r=>{r.events.splice(stops(r)[1],1);}],
        ['the build without its own launch',r=>{r.events.splice(r.events.findIndex(e=>e.type==='trial.native_launch_intent' && e.data.attemptId===build.id),1);
          r.trialUsage.nativeLaunchIntents--;}],
        ['the build recorded as a repair',r=>{at(r,build.id).action='fix';}],
        ['a stopped repair ahead of the build',r=>{at(r,first.id).action='fix';}]]) {
      const result=await verifyReceipt(await resealedReceipt(receipt,change));
      assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],label+': '+JSON.stringify(result));
    }
  });

for (const route of ['codex','claude']) for (const restart of [false,true])
  test('a '+routeName(route)+' launch claim that won before the Stop stays spent: Resume and Retry hold at the native limit'+(restart?' after a restart':''),
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await w.engine.stop(PERSON,w.id);
    await quiet(w.engine);
    if (restart) await reopen(w);
    for (const action of ['resume','retry']) {
      await w.engine[action](PERSON,w.id,rev(w.engine,w.id));
      await quiet(w.engine);
      const v=w.engine.view(w.id);
      assert.deepEqual([v.status,v.blocked?.reason,v.attempts.length,v.trialUsage.nativeAttempts,v.trialUsage.nativeLaunchIntents],
        ['paused','native_attempt_limit',1,1,1],action);
    }
    await assert.rejects(w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id)),{code:'NOT_WAITING'});
    const verified=await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

for (const route of ['codex','claude'])
  test('a Stop registered before a queued '+routeName(route)+' launch claim wins: the claim records nothing and Resume prepares the build again',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    const save=w.store.save.bind(w.store);
    // Holds the first save whose state satisfies `when`, and with it the root lock of the write that makes it.
    const holdSaves=(when=()=>true)=>{
      let entered,release,holding=false;
      const inside=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});
      w.store.save=async state=>{
        if(holding || !when(state)) return save(state);
        holding=true;entered();await held;return save(state);
      };
      return {inside,release:()=>{w.store.save=save;release();}};
    };
    // The claim queues first, behind the engine's own locked write that prepares a build, held at its save. The Stop
    // request is registered while the claim waits, so the claim sees it. The manual and terminal routes refuse a trial
    // before any lock or write (Codex's integrated review checkpoint), so the managed dispatch is the
    // writer that holds the lock here.
    await w.engine.stop(PERSON,w.id);
    const prepared=w.engine.state.jobs[w.id].attempts.length;
    let gate=holdSaves(state=>state.jobs[w.id].attempts.length>prepared);
    const resumed=w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await gate.inside;
    const queuedBuild=w.engine.state.jobs[w.id].attempts.at(-1);
    assert.deepEqual([queuedBuild.action,queuedBuild.connectionId],['build',w.spec.builder]);
    const claim=w.engine.claimNativeTrialStart(w.id,queuedBuild.id,claimFor(w.engine,w.id));
    const stop=w.engine.stop(PERSON,w.id);
    await new Promise(resolve=>setImmediate(resolve));
    gate.release();
    await resumed;
    await assert.rejects(claim,{code:'NOT_WAITING'});
    await stop;
    assert.equal(w.engine.view(w.id).trialUsage.nativeLaunchIntents,0);
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const second=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([second.action,second.state],['build','sent']);
    // This time the Stop itself holds the root lock while it saves, and the claim queues behind it.
    gate=holdSaves();
    const stopping=w.engine.stop(PERSON,w.id);
    await gate.inside;
    const queued=w.engine.claimNativeTrialStart(w.id,second.id,claimFor(w.engine,w.id));
    gate.release();
    await stopping;
    await assert.rejects(queued,{code:'NOT_WAITING'});
    assert.equal(w.engine.view(w.id).trialUsage.nativeLaunchIntents,0);
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const build=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([build.action,build.state,w.engine.view(w.id).status],['build','sent','running']);
    await w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id));
    const v=w.engine.view(w.id);
    assert.deepEqual([v.trialUsage.nativeAttempts,v.trialUsage.nativeLaunchIntents],[4,1]);
    assert.deepEqual([w.first.id,queuedBuild.id,second.id].map(id=>v.attempts.find(a=>a.id===id).state),['fenced','fenced','fenced']);
    const verified=await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

for (const route of ['codex','claude'])
  test('a job that 6bda0c5 stored at the native limit after a Stop before the first '+routeName(route)+' Start builds again on Retry',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    const {startedAt}=w.engine.view(w.id).usage;
    await w.engine.stop(PERSON,w.id);
    await quiet(w.engine);
    // 6bda0c5's Resume as that release stored it: resumed, then paused at once at native_attempt_limit with no new
    // attempt. Measured against 6bda0c5 itself on both routes: the same stored state apart from the attempt's random
    // callback token.
    const stored=structuredClone(w.store.data), job=stored.jobs[w.id], at=new Date(w.clock()).toISOString();
    const append=async(type,data)=>{
      const body={seq:job.events.length+1,at,type,runId:job.id,data,prev:job.events.at(-1).hash};
      job.events.push({...body,hash:await digest(body)});
    };
    Object.assign(job,{status:'running',blocked:null,revision:job.revision+1,updatedAt:at});
    await append('job.resumed',{by:'owner',note:'same job, same limits; earlier replies stay fenced'});
    Object.assign(job,{status:'paused',blocked:{reason:'native_attempt_limit',role:'builder',since:at},revision:job.revision+1,updatedAt:at});
    await append('job.paused',{reason:'native_attempt_limit'});
    w.store.data=stored;
    await reopen(w);
    let v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason,v.attempts.length],['paused','native_attempt_limit',1]);
    assert.deepEqual([v.attempts[0].id,v.attempts[0].state,v.attempts[0].lateReason],[w.first.id,'uncertain','job stopped']);
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id))).ok,true,'the reopened record verifies');
    await w.engine.retry(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    v=w.engine.view(w.id);
    const build=v.attempts.at(-1);
    assert.deepEqual([build.action,build.state,v.status,v.attempts.length],['build','sent','running',2],JSON.stringify(v.blocked));
    assert.equal(v.usage.startedAt,startedAt);
    await w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id));
    await completeNative(w,build.id,passing,route);
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.deepEqual([receipt.trialUsage.nativeAttempts,receipt.trialUsage.nativeLaunchIntents,w.reviews()],[2,1,1]);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

test('on a Claude Code interruption-test card, the build prepared again after a Stop before Start is launched, interrupted, and continued by the backup',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let builds=0,reviews=0;
    const w=await preparedTrial(t,'claude',{controlledInterruption:true,request:(ep,body)=>{
      if(ep==='/api/ps') return passingReview(ep,body);
      if(body.model===REVIEW_MODEL){reviews++;return passingReview(ep,body);}
      assert.equal(body.model,CLEAN_MODEL);builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
        {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
    }});
    const {withdrawn,build}=await stopBeforeStart(w,false);
    await w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id));
    const saved={...files,'index.js':'// saved by Claude Code before the interruption\n'+files['index.js']};
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,{attemptId:build.id,kind:'worker_lost',source:'controlled_worker_interruption',
      nativeEvidence:claudeEvidence,expectedRevision:w.engine.view(w.id).revision,
      reconcileAndCapture:async()=>({status:'captured',jobId:w.id,attemptId:build.id,files:saved,digest:await digest(saved)})});
    await quiet(w.engine);
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.deepEqual([builds,reviews],[1,1]);
    const [origin,repaired]=receipt.candidates;
    assert.equal(origin.attemptId,build.id);
    assert.equal(repaired.provenance.originalWriterAttemptId,build.id);
    assert.equal(repaired.connectionId,w.spec.backups[0]);
    assert.equal(receipt.attempts.find(a=>a.id===withdrawn.id).state,'fenced');
    assert.deepEqual([receipt.trialUsage.nativeAttempts,receipt.trialUsage.nativeLaunchIntents,receipt.trialUsage.builderGenerationIntents],[2,1,1]);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

for (const route of ['codex','claude'])
  test('a manual callback on a '+routeName(route)+' trial build is refused before any write, before and after a Stop, and the build slot stays open',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    // Codex's integrated review checkpoint: only the managed controller settles a trial attempt. The
    // manual prompt hands out no callback capability, and a callback holding the attempt's real token writes nothing:
    // no settlement, no late evidence and no rejection record.
    await assert.rejects(w.engine.manualPrompt(PERSON,w.id,w.first.id),{code:'NOT_WAITING'});
    const at=w.engine.state.jobs[w.id].attempts[0];
    const callback={jobId:w.id,attemptId:at.id,epoch:at.epoch,token:at.callbackToken};
    const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
    await assert.rejects(w.engine.callback({...callback,text:'{"candidate":"a reply before any Start"}'}),{code:'NOT_WAITING'});
    await assert.rejects(w.engine.callback({...callback,epoch:callback.epoch+1,text:'{}'}),{code:'NOT_WAITING'});
    assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'the refused callbacks wrote nothing');
    await w.engine.stop(PERSON,w.id);
    await assert.rejects(w.engine.callback({...callback,text:'{"candidate":"a reply after the Stop"}'}),{code:'NOT_WAITING'});
    let v=w.engine.view(w.id);
    assert.deepEqual([v.attempts[0].state,v.attempts[0].fenceReason,v.status,v.candidates.length],
      ['fenced','job stopped','stopped',0]);
    const stopped=await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(stopped,w.engine.checkpoint(w.id))).ok,true);
    // The last withdrawn build, here the only primary attempt, still needs the recorded Stop after its dispatch.
    assert.equal((await verifyReceipt(await resealedReceipt(stopped,()=>{}))).ok,true,'the resealed control verifies');
    const result=await verifyReceipt(await resealedReceipt(stopped,r=>{r.events.splice(r.events.findIndex(e=>e.type==='job.stopped'),1);}));
    assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(result));
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    v=w.engine.view(w.id);
    const build=v.attempts.at(-1);
    assert.deepEqual([build.action,build.state,v.status,v.attempts.length],['build','sent','running',2],JSON.stringify(v.blocked));
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id))).ok,true);
  });

for (const route of ['codex','claude'])
  test('a '+routeName(route)+' Start that a Stop overtook during its readiness check ends by itself, and Start on the build Resume prepared then launches it',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    const claude=route==='claude';
    const work=await mkdtemp(path.join(tmpdir(),'sm-overtaken-start-'));
    t.after(()=>rm(work,{recursive:true,force:true}));
    let probes=0,ready;
    const firstProbe=new Promise(resolve=>{ready=resolve;});
    const launched=[];
    const service=recoveryService({engine:w.engine,attemptFiles:new AttemptFiles(work),connectors:{leaseHeld:()=>false},
      readiness:async(bounded,options)=>{
        if(++probes===1) await firstProbe;
        if(options?.payer)bindPayer(options.payer,planSignIn);
        return {codex:{available:true,signedIn:true},claude:{available:true,signedIn:true,signIn:planSignIn},local:{available:true},docker:{available:true},review:{available:true}};
      },
      supervise:options=>{launched.push(options.directory);return {stop:async()=>{}};},
      interactiveClaude:options=>({started:options.claimLaunch(options.approvedSignIn).then(()=>{launched.push(options.directory);}),stop:async()=>{}})});
    t.after(()=>service.close());
    const request=attemptId=>({attemptId,expectedRevision:w.engine.view(w.id).revision,controlledInterruption:false,...(claude?{claudeSignIn:'plan',claudeBilling:'plan'}:{})});
    const overtaken=service.start(PERSON,w.id,request(w.first.id));
    assert.equal(probes,1,'the first Start waits for its readiness check');
    await w.engine.stop(PERSON,w.id);
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const build=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([build.action,build.state],['build','sent']);
    assert.notEqual(build.id,w.first.id);
    assert.deepEqual((await service.start(PERSON,w.id,request(build.id))).payload,
      {error:'ALREADY_RUNNING',detail:'An earlier Start for this job has not finished yet. Try again in a moment.'});
    ready();
    await assert.rejects(overtaken,{code:'NOT_WAITING'});
    assert.deepEqual([launched.length,w.engine.view(w.id).trialUsage.nativeLaunchIntents],[0,0]);
    assert.equal((await service.start(PERSON,w.id,request(build.id))).started,true);
    const intents=w.engine.state.jobs[w.id].events.filter(e=>e.type==='trial.native_launch_intent').map(e=>e.data.attemptId);
    assert.deepEqual([launched.length,intents],[1,[build.id]]);
    assert.deepEqual((await service.start(PERSON,w.id,request(build.id))).payload,
      {error:'ALREADY_RUNNING',detail:'A native worker already owns this attempt.'});
  });

// beta.9: a launch claim records the sign-in Claude Code reported only on a Claude Code card and only as a valid record. On
// a card made with the sign-in choice it also records the choice whose billing the person acknowledged, which that sign-in
// fits, and it needs both. A refused claim records nothing, and the Codex card's launch record stays as it was.
for (const route of ['codex','claude'])
  test('the '+routeName(route)+' card\'s launch claim takes a sign-in and an acknowledged choice only on a Claude Code card, and only valid ones',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    const claim=(signIn,billingAcknowledged)=>w.engine.claimNativeTrialStart(w.id,w.first.id,{signIn,billingAcknowledged});
    const keySignIn={...planSignIn,kind:'api_key',via:'spiralmesh_key',billing:'per_use',plan:null};
    for (const [signIn,acknowledged] of route==='codex'?[[planSignIn,undefined],[null,undefined],[undefined,'plan'],[planSignIn,'plan']]:
        [[{...planSignIn,plan:'starter'},'plan'],[{...planSignIn,via:'third_party'},'plan'],[null,'plan'],
          [planSignIn,undefined],[undefined,'plan'],[undefined,undefined],[planSignIn,'api_key'],[planSignIn,'other'],[keySignIn,'plan'],
          [planSignIn,'PLAN'],[planSignIn,null],[planSignIn,true]])
      await assert.rejects(claim(signIn,acknowledged),{code:'BAD_CONTENT'},JSON.stringify([signIn,acknowledged]));
    assert.equal(w.engine.view(w.id).trialUsage.nativeLaunchIntents,0,'nothing was claimed');
    await (route==='codex'?w.engine.claimNativeTrialStart(w.id,w.first.id):claim(planSignIn,'plan'));
    const intents=w.engine.state.jobs[w.id].events.filter(e=>e.type==='trial.native_launch_intent');
    assert.deepEqual(intents.map(e=>e.data),[route==='codex'?{attemptId:w.first.id}:{attemptId:w.first.id,signIn:planSignIn,billingAcknowledged:'plan'}]);
  });

// Codex's closure note, receipt evidence: a primary attempt that shows a native result, the build
// included, was launched once and before its first native event, and an unchanged repair's marker sits right after that
// repair's completion and names the version its dispatched packet carried. Each altered receipt is resealed, so only the
// rule under test can refuse it.
const launchAt=(r,attemptId)=>r.events.findIndex(e=>e.type==='trial.native_launch_intent' && e.data.attemptId===attemptId);
// The attempt's launch record removed, with the usage that counts it.
const withoutLaunch=attemptId=>r=>{r.events.splice(launchAt(r,attemptId),1);r.trialUsage.nativeLaunchIntents--;};
// The attempt stripped of its interruption record, its evidence and its fence. Its capture and later native events stay,
// and its launch moves right after its capture.
const launchAfterCapture=attemptId=>r=>{
  const at=r.attempts.find(a=>a.id===attemptId);
  delete at.nativeInterruption;delete at.nativeEvidence;
  r.events.splice(r.events.findIndex(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===attemptId),1);
  const [launch]=r.events.splice(launchAt(r,attemptId),1);
  r.events.splice(r.events.findIndex(e=>e.type==='terminal.files_captured' && e.data.attemptId===attemptId)+1,0,launch);
};
// An unchanged-repair marker added as the last event of the record.
const strayMarker=data=>r=>{r.events.push({...structuredClone(r.events.at(-1)),type:'candidate.identical_native',data});};
// The event types that count as an attempt's native result, besides its interruption record, evidence and provenance.
const nativeResultEvents=['terminal.writer_fenced','terminal.files_captured','terminal.capture_uncertain','terminal.completed',
  'terminal.no_change','terminal.interrupted','restart.saved_snapshot_held','restart.snapshot_unavailable','candidate.identical_native',
  'candidate.identical_approved'];
// The unlaunched attempt keeps one native record only: an event of the given type (its first event of type `from`,
// retyped when they differ), or, for 'provenance', the version that names it as the original writer. Its launch record,
// interruption record, evidence and every other native record are gone. Each record alone must refuse the receipt.
const onlyNativeRecord=(attemptId,type,from=type)=>r=>{
  withoutLaunch(attemptId)(r);
  const at=r.attempts.find(a=>a.id===attemptId);
  delete at.nativeInterruption;delete at.nativeEvidence;
  const kept=r.events.find(e=>e.type===from && e.data.attemptId===attemptId);
  r.events=r.events.filter(e=>e===kept || !(nativeResultEvents.includes(e.type) && e.data.attemptId===attemptId));
  if (kept) kept.type=type;
  if (type==='provenance') return;
  for (const c of r.candidates) if (c.provenance?.originalWriterAttemptId===attemptId) delete c.provenance;
  for (const e of r.events) if (e.type==='candidate.added' && e.data.provenance?.originalWriterAttemptId===attemptId) delete e.data.provenance;
};

// Codex's synthetic receipts from one-attempt cards, produced by the 4f54824 tests and stored here unchanged with their
// checkpoints: a completed Claude Code build, and a Codex build lost in the controlled interruption test. Each entry
// lists the file's sha256 and the native event types its build records.
const legacyFixtures={
  'legacy-claude-receipt.json':['3d18d5b9cc08e62605c50833f119dbc6c8e392586634b8bbb689bb2c0a298cd6',
    ['terminal.writer_fenced','terminal.files_captured','terminal.completed']],
  'legacy-codex-interrupt-receipt.json':['26b5e66b1eaac0a81565314811a6ef3c0aa6f75d0c3c994af21c3875b094f81e',
    ['terminal.writer_fenced','terminal.files_captured','terminal.interrupted']]};

test('the legacy one-attempt receipts verify with and without their checkpoints, and the launch and marker rules bind them',async()=>{
  for (const [name,[sha256,kinds]] of Object.entries(legacyFixtures)) {
    const bytes=readFileSync(new URL('fixtures/'+name,import.meta.url));
    assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'),sha256,name);
    const {receipt,checkpoint}=JSON.parse(bytes.toString('utf8'));
    for (const kept of [checkpoint,undefined]) {
      const verified=await verifyReceipt(receipt,kept);
      assert.deepEqual([verified.ok,verified.anchored],[true,Boolean(kept)],name+': '+JSON.stringify(verified));
    }
    assert.equal((await verifyReceipt(await resealedReceipt(receipt,()=>{}))).ok,true,name+': the resealed control verifies');
    const [build]=receipt.attempts.filter(a=>a.connectionId===receipt.recoveryTrial.primary), [{version,hash}]=receipt.candidates;
    assert.deepEqual([...new Set(receipt.events.filter(e=>nativeResultEvents.includes(e.type) && e.data.attemptId===build.id).map(e=>e.type))],kinds);
    for (const [label,reason,change] of [
        ['the build without its launch record','RECOVERY_TRIAL_USAGE',withoutLaunch(build.id)],
        ['the build with native events only, launched after its capture','RECOVERY_TRIAL_USAGE',launchAfterCapture(build.id)],
        ...kinds.map(type=>['the unlaunched build with only its '+type,'RECOVERY_TRIAL_USAGE',onlyNativeRecord(build.id,type)]),
        ['the unlaunched build with only an uncertain capture','RECOVERY_TRIAL_USAGE',
          onlyNativeRecord(build.id,'terminal.capture_uncertain','terminal.files_captured')],
        ['the unlaunched build with only the version that names it as the original writer','RECOVERY_TRIAL_USAGE',
          onlyNativeRecord(build.id,'provenance')],
        ['a stray unchanged-repair marker naming the build','NATIVE_CAPTURE',strayMarker({attemptId:build.id,version,hash})],
        // beta.9: a launch record names a sign-in only on a Claude Code card, and the build's evidence (from before that field)
        // names none, so a sign-in added to its launch record alone is refused.
        ['the build\'s launch record naming a sign-in',receipt.recoveryTrial.primaryProvider==='anthropic_subscription'?'NATIVE_CAPTURE':'RECOVERY_TRIAL_USAGE',
          r=>{r.events[launchAt(r,build.id)].data.signIn=planSignIn;}]]) {
      const result=await verifyReceipt(await resealedReceipt(receipt,change));
      assert.deepEqual([result.ok,result.reason],[false,reason],name+', '+label+': '+JSON.stringify(result));
    }
  }
});

// The smallest trial receipt that reaches the marker rule: a Claude Code card with normal completion whose stored card
// names no primary, with no attempt and no candidate.
function cardOnlyReceipt(...events) {
  const recoveryTrial={policy:'rc-native-local-v1',controlledInterruption:false,primaryModel:claudeModel,
    primaryProvider:'anthropic_subscription',builderProfileDigest:cleanProfileDigest,backup:'conn-backup',reviewer:'conn-reviewer',
    maxNativeAttempts:2,maxLocalGenerations:6,maxRepairRounds:1,maxMinutes:30,maxApiUsd:0};
  return resealedReceipt({format:'spiralmesh.receipt.v1',job:{id:'job-001'},recoveryTrial,
    trialUsage:{nativeAttempts:0,nativeLaunchIntents:0,localGenerationIntents:0,builderGenerationIntents:0,
      reviewerGenerationIntents:0,observedLocalResponses:0,remainingLocalGenerations:6},
    attempts:[],candidates:[],reviews:[],costs:{repairRounds:0,limitUsd:'0.0000',spentUsd:'0.0000'},
    events:[{type:'job.created',runId:'job-001',data:{recoveryTrial}},...events]},()=>{});
}

test('an unchanged-repair marker outside a native repair is refused and never thrown on: a non-trial receipt, and a card with no primary',async()=>{
  const stored=name=>JSON.parse(readFileSync(new URL('../evidence/demo/'+name,import.meta.url),'utf8'));
  const receipt=stored('receipt.json');
  assert.equal((await verifyReceipt(receipt,stored('checkpoint.json'))).ok,true);
  const [build]=receipt.attempts, [{version,hash}]=receipt.candidates;
  let result=await verifyReceipt(await resealedReceipt(receipt,strayMarker({attemptId:build.id,version,hash})));
  assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(result));
  assert.equal((await verifyReceipt(await cardOnlyReceipt())).ok,true,'the card alone verifies');
  result=await verifyReceipt(await cardOnlyReceipt({type:'candidate.identical_native',runId:'job-001',
    data:{attemptId:'att-none',version:1,hash:'0'.repeat(64)}}));
  assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(result));
});

for (const route of ['codex','claude'])
  test('a '+routeName(route)+' build result without its own launch record, or launched only after its capture, does not verify'+
    (route==='claude'?', on the card with a native repair':''),{skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,route);
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    if (route==='codex') await completeNative(w,w.first.id,passing,route);
    else {
      await completeNative(w,w.first.id,failing,route);
      const repair=w.engine.view(w.id).attempts.at(-1);
      assert.deepEqual([repair.action,repair.state],['fix','sent'],JSON.stringify(w.engine.view(w.id).blocked));
      await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
      await completeNative(w,repair.id,passing,route);
    }
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.equal(receipt.trialUsage.nativeLaunchIntents,route==='codex'?1:2);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    assert.equal((await verifyReceipt(await resealedReceipt(receipt,()=>{}))).ok,true,'the resealed control verifies');
    for (const [label,change] of [['the build without its launch record',withoutLaunch(w.first.id)],
        ['the build with native events only, launched after its capture',launchAfterCapture(w.first.id)]]) {
      const result=await verifyReceipt(await resealedReceipt(receipt,change));
      assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],label+': '+JSON.stringify(result));
    }
  });

test('an unlaunched Claude Code repair recorded as executed does not verify, even without a native record',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const pending=w.engine.view(w.id).attempts.at(-1);
    await w.engine.stop(PERSON,w.id);
    await quiet(w.engine);
    const receipt=await w.engine.receipt(w.id);
    assert.deepEqual([pending.action,receipt.attempts.find(a=>a.id===pending.id).state],['fix','fenced']);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,'the stopped record verifies: '+JSON.stringify(verified));
    const result=await verifyReceipt(await resealedReceipt(receipt,r=>{r.attempts.find(a=>a.id===pending.id).state='executed';}));
    assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(result));
  });

test('an unchanged Claude Code repair marker sits right after its own completion and names the version its dispatched packet carried',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,failing,'claude');
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'needs_decision',JSON.stringify(receipt.job.blocked));
    const marker=receipt.events.find(e=>e.type==='candidate.identical_native');
    const completed=receipt.events.find(e=>e.type==='terminal.completed' && e.data.attemptId===repair.id);
    const {packet}=receipt.attempts.find(a=>a.id===repair.id);
    assert.equal(marker.seq,completed.seq+1);
    assert.deepEqual([marker.data.attemptId,marker.data.version,marker.data.hash],[repair.id,packet.candidate.version,packet.candidate.hash]);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
    assert.equal((await verifyReceipt(await resealedReceipt(receipt,()=>{}))).ok,true,'the resealed control verifies');
    const fix=r=>r.attempts.find(a=>a.id===repair.id);
    const markerAt=r=>r.events.findIndex(e=>e.type==='candidate.identical_native');
    const move=(r,by)=>{const i=markerAt(r);r.events.splice(i+by,0,...r.events.splice(i,1));};
    // The repair's packet re-stated together with its hash and its dispatch record.
    const restate=async(r,edit)=>{edit(fix(r).packet);fix(r).packetHash=await digest(fix(r).packet);
      r.events.find(e=>e.type==='attempt.sent' && e.data.attemptId===repair.id).data.packetHash=fix(r).packetHash;};
    // Only the marker rule refuses each variant, on the clause its label names, with two exceptions: the copy naming the
    // build breaks the attempt, candidate and position clauses together, and a marker re-stated to bytes the repair did
    // not capture is refused first by the native capture rule above. The last variant is malformed: it is refused, not
    // thrown on.
    for (const [label,change] of [
        ['moved before the completion',r=>move(r,-1)],
        ['moved one event later',r=>move(r,1)],
        ['copied to name the build',r=>{const m=r.events[markerAt(r)];r.events.splice(markerAt(r)+1,0,{...structuredClone(m),data:{...m.data,attemptId:w.first.id}});}],
        ['a packet re-stated, with its hash and dispatch record, to repair other bytes',r=>restate(r,p=>{p.candidate.hash='0'.repeat(64);})],
        ['a packet and marker re-stated to a version this receipt lacks',async r=>{await restate(r,p=>{p.candidate.version=2;});r.events[markerAt(r)].data.version=2;}],
        ['a packet and marker re-stated to bytes the repair did not capture',
          async r=>{await restate(r,p=>{p.candidate.hash='0'.repeat(64);});r.events[markerAt(r)].data.hash='0'.repeat(64);}],
        ['a packet edited after its dispatch',r=>{fix(r).packet.goal+=' (edited)';}],
        ['a packet and its hash rewritten without the dispatch record',async r=>{fix(r).packet.goal+=' (edited)';fix(r).packetHash=await digest(fix(r).packet);}],
        ['a packet re-stated with no version to repair, and a marker without a version',
          async r=>{await restate(r,p=>{p.candidate=null;});delete r.events[markerAt(r)].data.version;}]]) {
      const result=await verifyReceipt(await resealedReceipt(receipt,change));
      assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],label+': '+JSON.stringify(result));
    }
    // The marked repair is a launched one: without its launch record the trial rules refuse the receipt first.
    const unlaunched=await verifyReceipt(await resealedReceipt(receipt,withoutLaunch(repair.id)));
    assert.deepEqual([unlaunched.ok,unlaunched.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(unlaunched));
  });

// Pending and stopped records of a Claude Code repair (Codex's acceptance test 4): the receipt verifies while the repair
// waits for its Start, once it is claimed with no result, and when a restart holds the claimed repair. The restart's
// snapshot event is then the repair's only native record, so without its launch record the receipt does not verify.
for (const saved of [true,false])
  test('a Claude Code repair verifies while it waits for its Start, once claimed, and held at a restart '+
    (saved?'with its saved snapshot':'with no snapshot')+'; without its launch record the held repair does not verify',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const repair=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([repair.action,repair.state],['fix','sent']);
    const verifies=async label=>{
      const receipt=await w.engine.receipt(w.id), verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
      assert.equal(verified.ok,true,label+': '+JSON.stringify(verified));
      return receipt;
    };
    const waiting=await verifies('the repair waits for its Start');
    // A marker naming the repair that waits for its Start is a native result without a launch.
    const [{version,hash}]=waiting.candidates;
    let result=await verifyReceipt(await resealedReceipt(waiting,strayMarker({attemptId:repair.id,version,hash})));
    assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(result));
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await verifies('the repair is claimed and has no result yet');
    if (saved) {
      const {directory}=w.engine.attemptFiles.prepare({jobId:w.id,attemptId:repair.id,files:failing,writablePaths:['index.js']});
      await writeFile(path.join(directory,'index.js'),passing['index.js']);
      assert.equal(w.engine.attemptFiles.observeSaved({jobId:w.id,attemptId:repair.id,writesSettled:true,commandsSettled:true}).status,'observed');
    }
    await reopen(w);
    const v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason,v.blocked?.attemptId],['paused','restart_uncertain',repair.id]);
    const held=await verifies('the restart holds the claimed repair');
    assert.deepEqual(held.events.filter(e=>['restart.saved_snapshot_held','restart.snapshot_unavailable'].includes(e.type)).map(e=>[e.type,e.data.attemptId]),
      [[saved?'restart.saved_snapshot_held':'restart.snapshot_unavailable',repair.id]]);
    const at=held.attempts.find(a=>a.id===repair.id);
    assert.deepEqual([at.state,'nativeInterruption' in at,'nativeEvidence' in at],['uncertain',false,false]);
    result=await verifyReceipt(await resealedReceipt(held,withoutLaunch(repair.id)));
    assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(result));
  });

// The manual hand-off (closed finding 5) under the launch rule: Continue with another AI while the native repair waits for
// its Start fences that repair unlaunched, with no native record, and the approved backup repairs.
test('Continue with another AI while a Claude Code repair waits for its Start: the backup repairs, and the record verifies',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let builds=0;
    const w=await preparedTrial(t,'claude',{request:(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL) return passingReview(ep,body);
      assert.equal(body.model,CLEAN_MODEL);builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
        {path:'index.js',find:'a*b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
    }});
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const pending=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([pending.action,pending.state],['fix','sent']);
    await w.engine.continueWith(PERSON,w.id,{role:'builder',connectionId:w.spec.backups[0],...rev(w.engine,w.id)});
    await quiet(w.engine);
    const receipt=await w.engine.receipt(w.id);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    const handedOff=receipt.attempts.find(a=>a.id===pending.id);
    assert.deepEqual([handedOff.state,'nativeInterruption' in handedOff,receipt.trialUsage.nativeLaunchIntents,builds],['fenced',false,1,1]);
    assert.equal(receipt.candidates.at(-1).connectionId,w.spec.backups[0]);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

// Codex's integrated review checkpoint: only the managed controller admits a trial attempt's result.
// The manual prompt, the callback, the paste and the terminal checkpoint and reply routes refuse a recovery trial before
// any write, for a waiting build and for a waiting Claude Code repair. Verifier coverage of a forged unlaunched repair
// stays in 'an unlaunched Claude Code repair recorded as executed does not verify, even without a native record'.
async function refusesManualRoutes(w,attemptId,route) {
  const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
  const at=w.engine.state.jobs[w.id].attempts.find(a=>a.id===attemptId);
  await assert.rejects(w.engine.manualPrompt(PERSON,w.id,attemptId),{code:'NOT_WAITING'});
  for (const epoch of [at.epoch,at.epoch+1])
    await assert.rejects(w.engine.callback({jobId:w.id,attemptId,epoch,token:at.callbackToken,text:'{}'}),{code:'NOT_WAITING'});
  await assert.rejects(w.engine.paste(PERSON,w.id,{attemptId,text:'{}'}),{code:'NOT_WAITING'});
  const ticket=()=>assert.fail('a refused route never reaches its ticket check');
  await assert.rejects(w.engine.terminalCheckpoint(w.id,attemptId,'{}',ticket,route),{code:'CONNECTION_NOT_ALLOWED'});
  await assert.rejects(w.engine.terminalReply(w.id,attemptId,'{}',ticket,route),{code:'CONNECTION_NOT_ALLOWED'});
  assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'the refused routes wrote nothing');
}

test('the manual and terminal routes refuse a Codex trial build before any write, and its receipt verifies',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'codex');
    await refusesManualRoutes(w,w.first.id,'codex');
    // A callback that names another job with this trial's attempt is refused without a rejection record in the trial.
    const other=(await w.engine.createJob(PERSON,w.spec)).job;
    const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
    const at=w.engine.state.jobs[w.id].attempts[0];
    await assert.rejects(w.engine.callback({jobId:other.id,attemptId:at.id,epoch:at.epoch,token:at.callbackToken,text:'{}'}),{code:'STALE_RESULT'});
    assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'no rejection record was written into the trial');
    const v=w.engine.view(w.id);
    assert.deepEqual([v.attempts[0].state,v.trialUsage.nativeLaunchIntents,v.candidates.length],['sent',0,0]);
    const verified=await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

test('the manual and terminal routes refuse a waiting Claude Code repair before any write, and the repair still waits for the owner Start',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const repair=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([repair.action,repair.state],['fix','sent']);
    await refusesManualRoutes(w,repair.id,'claude');
    const v=w.engine.view(w.id);
    assert.deepEqual([v.attempts.at(-1).id,v.attempts.at(-1).state,v.trialUsage.nativeLaunchIntents],[repair.id,'sent',1]);
    const verified=await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

// Codex's successor acceptance test 3 on the engine's own job views: the Recovery usage card
// (ui/developer-ui.js DeveloperUI.limits) counts launches against the card's allowance and shows an attempt prepared and
// waiting for the owner's Start apart from one that ended before a Start. The view's launchedAttemptIds equals the
// engine's launch records and never reaches a receipt.
const developerUI=(()=>{
  const context={document:{getElementById:()=>null},navigator:{platform:'Win32'}};
  runInNewContext(readFileSync(new URL('../ui/developer-ui.js',import.meta.url),'utf8'),context);
  return context.DeveloperUI;
})();
function usageCard(w) {
  const v=w.engine.view(w.id);
  const launches=w.engine.state.jobs[w.id].events.filter(e=>e.type==='trial.native_launch_intent').map(e=>e.data.attemptId);
  assert.deepEqual([v.launchedAttemptIds,v.trialUsage.nativeLaunchIntents],[launches,launches.length]);
  const lines={};
  developerUI.limits({h:(tag,attrs,...children)=>{
    if(attrs?.id) lines[attrs.id]=children.flat(Infinity).filter(c=>c!==null && c!==undefined && c!==false).join('');
    return {tag,attrs,children};
  }},v);
  return lines;
}
const usageLines=(route,launches,allowance,{waiting=0,ended=0,local='0/6 (0 builder, 0 reviewer)'}={})=>({
  'native-launch-usage':routeName(route)+' launches: '+launches+'/'+allowance+'. Local generation attempts: '+local+'.',
  ...(waiting?{'native-waiting':'Prepared and waiting for your Start: '+waiting+'.'}:{}),
  ...(ended?{'native-unstarted':'Prepared and ended before a Start: '+ended+'. Only a recorded Start counts as a launch.'}:{})});
async function cardRecordVerifies(w) {
  const receipt=await w.engine.receipt(w.id);
  assert.equal(JSON.stringify(receipt).includes('launchedAttemptIds'),false,'the view-only list is not in the receipt');
  const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
  assert.equal(verified.ok,true,JSON.stringify(verified));
  return receipt;
}

for (const [label,route,options] of [['the Codex card','codex',{}],['a Claude Code interruption-test card','claude',{controlledInterruption:true}]])
  for (const restart of [false,true])
    test('the usage card on '+label+' shows a Stop before the first Start as no launch, then the build prepared again and waiting for the Start'+
      (restart?', across a restart':''),{skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      const w=await preparedTrial(t,route,options);
      assert.deepEqual(usageCard(w),usageLines(route,0,1,{waiting:1}));
      await w.engine.stop(PERSON,w.id);
      await quiet(w.engine);
      if (restart) await reopen(w);
      assert.equal(w.engine.view(w.id).status,'stopped');
      assert.deepEqual(usageCard(w),usageLines(route,0,1,{ended:1}));
      await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
      await quiet(w.engine);
      const v=w.engine.view(w.id), build=v.attempts.at(-1);
      assert.deepEqual([build.action,build.state,v.status,v.trialUsage.nativeAttempts],['build','sent','running',2],JSON.stringify(v.blocked));
      assert.deepEqual(usageCard(w),usageLines(route,0,1,{waiting:1,ended:1}));
      await w.engine.claimNativeTrialStart(w.id,build.id,claimFor(w.engine,w.id));
      assert.deepEqual(usageCard(w),usageLines(route,1,1,{ended:1}));
      await cardRecordVerifies(w);
      if (route==='codex') {
        await completeNative(w,build.id,passing,route);
        const receipt=await cardRecordVerifies(w);
        assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
        assert.deepEqual(usageCard(w),usageLines(route,1,1,{ended:1,local:'1/6 (0 builder, 1 reviewer)'}));
      }
    });

for (const restart of [false,true])
  test('the usage card through a Stop before the Claude Code repair Start: the 3/2 case reads two launches of two with the stopped repair apart'+
    (restart?', across a restart':''),{skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    assert.deepEqual(usageCard(w),usageLines('claude',0,2,{waiting:1}));
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    assert.deepEqual(usageCard(w),usageLines('claude',1,2));
    await completeNative(w,w.first.id,failing,'claude');
    const pending=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([pending.action,pending.state],['fix','sent']);
    // The repair prepared for the owner's Start.
    assert.deepEqual(usageCard(w),usageLines('claude',1,2,{waiting:1}));
    await w.engine.stop(PERSON,w.id);
    await quiet(w.engine);
    if (restart) await reopen(w);
    assert.deepEqual(usageCard(w),usageLines('claude',1,2,{ended:1}));
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const v=w.engine.view(w.id), repair=v.attempts.at(-1);
    assert.notEqual(repair.id,pending.id);
    assert.deepEqual([repair.action,repair.state,v.trialUsage.nativeAttempts,v.trialUsage.nativeLaunchIntents],['fix','sent',3,1]);
    assert.deepEqual(usageCard(w),usageLines('claude',1,2,{waiting:1,ended:1}));
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    const started=w.engine.view(w.id).trialUsage;
    assert.deepEqual([started.nativeAttempts,started.nativeLaunchIntents],[3,2]);
    assert.deepEqual(usageCard(w),usageLines('claude',2,2,{ended:1}));
    await completeNative(w,repair.id,passing,'claude');
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    assert.deepEqual([w.reviews(),w.localBuilds()],[1,0]);
    assert.deepEqual(usageCard(w),usageLines('claude',2,2,{ended:1,local:'1/6 (0 builder, 1 reviewer)'}));
  });

// Codex's consent reading: the Claude Code card says exactly when each identity check
// happens and that the owner's Start controls each launch; a Codex card carries no such line.
test('a Claude Code card says when the requested and the served model are checked and that unconfirmed saves stay private',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    for (const [route,options] of [['claude',{}],['claude',{controlledInterruption:true}],['codex',{}]]) {
      const w=await preparedTrial(t,route,options);
      const card=w.engine.view(w.id).card.lines.join(' ');
      const claude=route==='claude';
      assert.equal(card.includes('SpiralMesh checks that it started with claude-sonnet-5-5 and with model fallbacks off, and a model switch ends the attempt.'),claude,card);
      assert.equal(card.includes('so SpiralMesh confirms it then, from Claude Code\u2019s own session record. Until every call is confirmed, saved changes stay private: they are not checked, accepted, given to the backup or exported.'),claude,card);
      // beta.9: a new Claude Code card's words; the sign-in is chosen at each Start.
      if (claude) assert.match(card,/One Claude Code attempt that you start/);
    }
  });

// A verified no-change (Codex's acceptance points): a Claude Code turn that read the task and saved no
// change, as in the 2026-12-03 qualification job (on a4f8782). It makes no version, leaves the unchanged files attributed to no one, and
// offers the card's one Claude Code repair for the owner's Start, or holds the job for the owner.

// The managed controller's verified no-change for a launched native attempt, with its captured files.
async function nativeNoChange(w,attemptId,fileSet,evidence={},status='captured') {
  await w.engine.receiveFilesystemInterruption(PERSON,w.id,{attemptId,kind:'no_change',expectedRevision:w.engine.view(w.id).revision,
    source:'claude_code_interactive',nativeEvidence:{...claudeEvidence,savedPaths:[],...evidence},
    reconcileAndCapture:async()=>({status,jobId:w.id,attemptId,files:fileSet,digest:await digest(fileSet)})});
  await quiet(w.engine);
}

// With no Claude Code repair left the job holds for the owner, with that reason, and nothing makes a version: a card
// approved before the repair change (one native attempt) holds at once; on the card with the repair, the repair that also
// saves nothing used the last launch. A trial never starts from files that already pass (createJob refuses them, and the
// receipt rules require a failing baseline), so the case of unchanged files that pass their checks is the no-change of a
// repair of a version that a review sent back.
async function heldTrial(t,oneAttempt) {
  if (!oneAttempt) return preparedTrial(t,'claude');
  let reviews=0,localBuilds=0;
  const w=await configured((ep,body)=>{
    if(ep==='/api/chat' && body.model===CLEAN_MODEL){localBuilds++;throw Object.assign(Error('The local backup must not build here'),{kind:'local_runtime'});}
    if(ep==='/api/chat') reviews++;
    return passingReview(ep,body);
  },{syntheticTransport:false});
  const work=await mkdtemp(path.join(tmpdir(),'sm-one-attempt-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  w.engine.attemptFiles=new AttemptFiles(work);
  const primary=await w.engine.addConnection(PERSON,{kind:'manual',label:'Claude Code terminal (MCP)'});
  const spec={...w.spec,builder:primary.id,controlledInterruption:false,caps:{...baseCaps,maxCalls:8}};
  const {job}=await w.engine.createJob(PERSON,spec);
  // A card approved before the native repair change keeps one attempt and seven dispatches.
  w.engine.state.jobs[job.id].recoveryTrial.maxNativeAttempts=1;
  await w.engine.reviseDraft(PERSON,job.id,{...spec,caps:baseCaps,...rev(w.engine,job.id)});
  const draft=w.engine.view(job.id);
  assert.equal(draft.recoveryTrial.maxNativeAttempts,1);
  await w.engine.consent(PERSON,job.id,{expectedRevision:draft.revision,cardDigest:draft.card.digest});
  await quiet(w.engine);
  const first=w.engine.view(job.id).attempts[0];
  return Object.assign(w,{id:job.id,spec,first,reviews:()=>reviews,localBuilds:()=>localBuilds});
}

for (const oneAttempt of [false,true])
  test('with no Claude Code repair left a verified no-change holds the job for the owner with no version, review or launch'+
    (oneAttempt?', at once on a one-attempt card':', after the repair also saves nothing'),
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await heldTrial(t,oneAttempt);
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files);
    if (!oneAttempt) {
      const repair=w.engine.view(w.id).attempts.at(-1);
      assert.deepEqual([repair.action,repair.state],['fix','sent'],JSON.stringify(w.engine.view(w.id).blocked));
      await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
      await nativeNoChange(w,repair.id,files,{decidedBy:'settle'});
    }
    const v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason],['paused','native_no_change'],JSON.stringify(v.blocked));
    assert.equal(v.summary.happening,'Paused: Claude Code read the task and ended its turn with the files unchanged, so there is no version, and this job has no Claude Code repair left.');
    assert.deepEqual([v.candidates.length,v.acceptance,v.reviews.length,v.checkRuns.length,w.reviews(),w.localBuilds(),v.unfinishedDraft],
      [0,null,0,0,0,0,undefined]);
    assert.equal(v.trialUsage.nativeLaunchIntents,oneAttempt?1:2);
    // Retry never launches Claude Code again: the job holds at the native limit.
    await w.engine.retry(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const again=w.engine.view(w.id);
    assert.deepEqual([again.status,again.blocked?.reason,again.attempts.length,again.trialUsage.nativeLaunchIntents],
      ['paused','native_attempt_limit',oneAttempt?1:2,oneAttempt?1:2],JSON.stringify(again.blocked));
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.acceptance,null);
    if (oneAttempt) {
      // The no-change record is a native result: an unlaunched build that keeps only that record does not verify.
      const unlaunched=await verifyReceipt(await resealedReceipt(receipt,onlyNativeRecord(w.first.id,'terminal.no_change')));
      assert.deepEqual([unlaunched.ok,unlaunched.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(unlaunched));
    }
    assert.deepEqual(receipt.attempts.map(a=>[a.nativeInterruption.kind,a.state,a.nativeEvidence.decidedBy]),
      oneAttempt?[['no_change','executed','stop']]:[['no_change','executed','stop'],['no_change','executed','settle']]);
  });

// The intake admits a no-change only as Claude Code's verified result, and a capture that is not exactly the bytes the
// attempt started from, or not complete, stays uncertain and holds the job with nothing prepared.
test('a no-change is admitted only with the verified primary, no saved path and a decision at Stop, and only on its own unchanged bytes',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
    const signal=extra=>({attemptId:w.first.id,kind:'no_change',expectedRevision:w.engine.view(w.id).revision,source:'claude_code_interactive',
      nativeEvidence:{...claudeEvidence,savedPaths:[]},reconcileAndCapture:()=>assert.fail('A refused signal captures nothing'),...extra});
    const {decidedBy,...unnamed}=claudeEvidence;
    for (const [label,extra] of [['no evidence',{nativeEvidence:undefined}],['a saved path',{nativeEvidence:{...claudeEvidence}}],
        ['a decision at exit',{nativeEvidence:{...claudeEvidence,savedPaths:[],decidedBy:'exit_audit'}}],
        ['a decision outside the fixed set',{nativeEvidence:{...claudeEvidence,savedPaths:[],decidedBy:'other'}}],
        ['no decision source',{nativeEvidence:{...unnamed,savedPaths:[]}}],
        ['a Codex source',{source:'codex_app_server'}],
        ['a completion whose evidence names no decision source',{kind:'completed',nativeEvidence:unnamed}]])
      await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,w.id,signal(extra)),{code:'BAD_CONTENT'},label);
    assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'the refused signals wrote nothing');
    // The capture holds other bytes than the approved files: the outcome is not known, so it is uncertain.
    await nativeNoChange(w,w.first.id,passing);
    const v=w.engine.view(w.id), build=v.attempts.find(a=>a.id===w.first.id);
    assert.deepEqual([v.status,v.blocked?.reason,build.state,build.nativeInterruption.kind,v.attempts.length,v.candidates.length],
      ['paused','uncertain','uncertain','no_change',1,0],JSON.stringify(v.blocked));
    assert.equal(w.engine.state.jobs[w.id].events.some(e=>e.type==='terminal.no_change'),false);
    await cardRecordVerifies(w);
  });

test('a no-change whose capture is not complete is uncertain and prepares nothing',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files,{},'ambiguous');
    const v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason,v.attempts.length,v.attempts[0].state,v.attempts[0].nativeInterruption.status],
      ['paused','uncertain',1,'uncertain','ambiguous'],JSON.stringify(v.blocked));
    await cardRecordVerifies(w);
  });

// Receipts: a verified no-change verifies only as recorded, names its deciding path, and is the author of no version.
// Each altered receipt is resealed, so only the rule under test can refuse it.
test('a verified no-change verifies only as recorded: once, after its capture, on its starting bytes, decided at Stop, authoring nothing',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files);
    const waiting=await cardRecordVerifies(w);
    const build=w.first.id;
    const evidenceOf=(r,id)=>[r.attempts.find(a=>a.id===id).nativeEvidence,r.events.find(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===id).data.nativeEvidence];
    const at=type=>r=>r.events.findIndex(e=>e.type===type && e.data.attemptId===build);
    for (const [label,change] of [
        ['the no-change record removed',r=>{r.events.splice(at('terminal.no_change')(r),1);}],
        ['the no-change record repeated',r=>{const i=at('terminal.no_change')(r);r.events.splice(i+1,0,structuredClone(r.events[i]));}],
        ['the no-change record moved before its capture',r=>{const [e]=r.events.splice(at('terminal.no_change')(r),1);r.events.splice(at('terminal.files_captured')(r),0,e);}],
        ['the no-change record naming other bytes',r=>{r.events[at('terminal.no_change')(r)].data.hash='0'.repeat(64);}],
        ['the capture and the no-change record both naming bytes it did not start from',r=>{
          r.events[at('terminal.no_change')(r)].data.hash='0'.repeat(64);r.events[at('terminal.files_captured')(r)].data.hash='0'.repeat(64);}],
        ['the no-change record naming another model',r=>{r.events[at('terminal.no_change')(r)].data.model='claude-opus-4-8';}],
        ['the attempt naming another model',r=>{r.attempts.find(a=>a.id===build).model='claude-opus-4-8';}],
        ['the capture naming other bytes',r=>{r.events[at('terminal.files_captured')(r)].data.hash='0'.repeat(64);}],
        ['the capture and the attempt both recorded as ambiguous',r=>{r.events[at('terminal.files_captured')(r)].data.status='ambiguous';
          r.attempts.find(a=>a.id===build).nativeInterruption.status='ambiguous';}],
        ['the decision made at exit',r=>{for(const e of evidenceOf(r,build))e.decidedBy='exit_audit';}],
        ['no decision source',r=>{for(const e of evidenceOf(r,build))delete e.decidedBy;}],
        ['a decision source outside the fixed set',r=>{for(const e of evidenceOf(r,build))e.decidedBy='other';}],
        ['a saved path',r=>{for(const e of evidenceOf(r,build))e.savedPaths=['index.js'];}],
        ['a completion with no version',r=>{r.attempts.find(a=>a.id===build).nativeInterruption.kind='completed';
          r.events.find(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===build).data.kind='completed';}]]) {
      const result=await verifyReceipt(await resealedReceipt(waiting,change));
      assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],label+': '+JSON.stringify(result));
    }
    // A saved draft that names the no-change as its writer: the no-change saved nothing, so the record has no draft.
    const capture=waiting.events.find(e=>e.type==='terminal.files_captured' && e.data.attemptId===build);
    const drafted=await verifyReceipt(await resealedReceipt(waiting,r=>{r.unfinishedDraft={attemptId:build,requirementRevision:capture.data.requirementRevision,
      path:source.editableFile,hash:capture.data.hash,content:projectCandidate(project)};}));
    assert.deepEqual([waiting.unfinishedDraft,drafted.ok,drafted.reason],[undefined,false,'DEVELOPER_SCOPE'],JSON.stringify(drafted));
    // The no-change record is a native result: an unlaunched build that keeps only that record does not verify.
    const unlaunched=await verifyReceipt(await resealedReceipt(waiting,onlyNativeRecord(build,'terminal.no_change')));
    assert.deepEqual([unlaunched.ok,unlaunched.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(unlaunched));
    // The repair runs and makes the first version. A receipt that names the no-change as that version's writer, or launches
    // the repair before the no-change, does not verify; one whose completed repair carries no decision source, as every
    // receipt from before the field, still does.
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,passing,'claude');
    const done=await cardRecordVerifies(w);
    assert.equal(done.job.status,'complete',JSON.stringify(done.job.blocked));
    const legacyShaped=await verifyReceipt(await resealedReceipt(done,r=>{for(const e of evidenceOf(r,repair.id))delete e.decidedBy;}));
    assert.equal(legacyShaped.ok,true,JSON.stringify(legacyShaped));
    const rewrite=r=>{for(const p of [r.candidates[0].provenance,r.events.find(e=>e.type==='candidate.added').data.provenance])p.originalWriterAttemptId=build;};
    let result=await verifyReceipt(await resealedReceipt(done,rewrite));
    assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(result));
    result=await verifyReceipt(await resealedReceipt(done,r=>{
      const [launch]=r.events.splice(r.events.findIndex(e=>e.type==='trial.native_launch_intent' && e.data.attemptId===repair.id),1);
      r.events.splice(at('terminal.no_change')(r),0,launch);}));
    assert.deepEqual([result.ok,result.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(result));
    // A no-change record on a native result that is no verified no-change, here the completed repair, does not verify.
    result=await verifyReceipt(await resealedReceipt(done,r=>{r.events.push({...structuredClone(r.events.at(-1)),type:'terminal.no_change',
      data:{attemptId:repair.id,source:'claude_code_interactive',by:'owner',model:claudeModel,hash:r.candidates[0].hash}});}));
    assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(result));
  });

// Continue with another AI stays the owner's manual alternative: while the repair after a no-change waits for its Start,
// and when the job holds after a no-change with no repair left. The backup starts from the unchanged files.
for (const held of [false,true])
  test('Continue with another AI after a verified no-change: the backup builds from the unchanged files '+(held?'once the job holds':'while the repair waits')+', and the record verifies',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      let builds=0;
      const w=await preparedTrial(t,'claude',{request:(ep,body)=>{
        if(ep==='/api/ps' || body.model===REVIEW_MODEL) return passingReview(ep,body);
        assert.equal(body.model,CLEAN_MODEL);builds++;
        return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
          {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
      }});
      await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
      await nativeNoChange(w,w.first.id,files);
      if (held) {
        const repair=w.engine.view(w.id).attempts.at(-1);
        await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
        await nativeNoChange(w,repair.id,files);
        assert.equal(w.engine.view(w.id).blocked?.reason,'native_no_change');
      }
      await w.engine.continueWith(PERSON,w.id,{role:'builder',connectionId:w.spec.backups[0],...rev(w.engine,w.id)});
      await quiet(w.engine);
      const receipt=await cardRecordVerifies(w);
      assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
      const backup=receipt.attempts.find(a=>a.connectionId===w.spec.backups[0] && a.action!=='review');
      assert.deepEqual([builds,receipt.candidates.length,receipt.candidates[0].connectionId,receipt.candidates[0].provenance,
        backup.packet.continuation.unfinishedDraft,backup.privateBaselineDigest,receipt.trialUsage.nativeLaunchIntents],
        [1,1,w.spec.backups[0],undefined,undefined,undefined,held?2:1]);
      assert.equal(backup.packet.noChange.attemptId,held?receipt.attempts[1].id:w.first.id);
    });

// Stop before the owner starts the repair that follows a no-change keeps the repair: Resume prepares it again, still
// naming the no-change and the unchanged files, with no launch spent and no second repair round.
test('Stop before the owner starts the repair after a verified no-change keeps it, and Resume prepares it again from the unchanged files',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files);
    const pending=w.engine.view(w.id).attempts.at(-1);
    await w.engine.stop(PERSON,w.id);
    await quiet(w.engine);
    await w.engine.resume(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    const v=w.engine.view(w.id), repair=v.attempts.at(-1);
    assert.notEqual(repair.id,pending.id);
    assert.deepEqual([repair.action,repair.state,v.status,v.trialUsage.nativeLaunchIntents,v.usage.repairRounds],['fix','sent','running',1,1],
      JSON.stringify(v.blocked));
    const job=w.engine.state.jobs[w.id];
    assert.equal(job.attempts.find(a=>a.id===repair.id).packet.noChange.attemptId,w.first.id);
    assert.deepEqual(nativeRepairContext(job,repair.id).files,files);
    await assert.rejects(w.engine.claimNativeTrialStart(w.id,pending.id,claimFor(w.engine,w.id)),{code:'NOT_WAITING'});
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,passing,'claude');
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
  });

// The repair facts after a no-change list only the checks of the unchanged files that did not pass, each with its own output.
test('the repair context after a verified no-change lists only the checks of the unchanged files that did not pass, with their output',()=>{
  const policy={policy:'rc-native-local-v1',primary:'claude',backup:'local',reviewer:'reviewer',maxNativeAttempts:2,
    primaryProvider:'anthropic_subscription',controlledInterruption:false};
  const job={project,recoveryTrial:policy,events:[{type:'trial.native_launch_intent',data:{attemptId:'build'}}],attempts:[
    {id:'build',connectionId:'claude',action:'build',state:'executed',nativeInterruption:{complete:true,kind:'no_change',status:'captured'}},
    {id:'fix',connectionId:'claude',action:'fix',state:'sent',packet:{candidate:null,noChange:{attemptId:'build',hash:'h',statement:'s'},
      baseline:{results:[{id:'node-test-1',status:'passed',detail:'ok'},{id:'node-test-2',status:'failed',detail:'exit 1'},
        {id:'node-test-3',status:'blocked',detail:'not run'}],
        executions:[{stdout:''},{stdout:'AssertionError: synthetic'},{stdout:'held'}]}}}]};
  // Every check that did not pass is listed, failed or blocked, with its own output (the adversarial review's ME08).
  assert.deepEqual(nativeRepairContext(job,'fix'),{files,repair:{version:null,hash:'h',noChange:'s',
    failingChecks:[{id:'node-test-2',status:'failed',detail:'exit 1',output:'AssertionError: synthetic'},
      {id:'node-test-3',status:'blocked',detail:'not run',output:'held'}],findings:[]}});
  // A fix with no version and no no-change statement has nothing to repair.
  delete job.attempts[1].packet.noChange;
  assert.throws(()=>nativeRepairContext(job,'fix'),/NATIVE_REPAIR_PACKET/);
});

// The consent card says that a verified no-change opens the same one repair; cards without that repair do not.
test('the Claude Code repair card states that a turn that saves no change makes no version and opens the same one repair',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const sentence='If the attempt reads the task and ends with the files unchanged, no version is made, and that one repair is offered from the unchanged files.';
    for (const [route,options,stated] of [['claude',{},true],['claude',{controlledInterruption:true},false],['codex',{},false]]) {
      const w=await preparedTrial(t,route,options);
      assert.equal(w.engine.view(w.id).card.lines.join(' ').includes(sentence),stated,route+' '+JSON.stringify(options));
    }
  });
// The page's native box for a waiting attempt, drawn by the shipped ui/developer-ui.js and ui/app.js with no network.
const pageSources=['../ui/developer-ui.js','../ui/app.js'].map(name=>readFileSync(new URL(name,import.meta.url),'utf8'));
function nativeBox(view,attempt) {
  class Element {
    constructor(tag){this.tag=tag;this.kids=[];this.attrs={};}
    append(...kids){this.kids.push(...kids);}
    replaceChildren(...kids){this.kids=kids;}
    addEventListener(){}
    setAttribute(name,value){this.attrs[name]=value;}
    focus(){}
  }
  const document={addEventListener(){},querySelectorAll:()=>[],querySelector:()=>new Element('div'),
    createElement:tag=>new Element(tag),createTextNode:value=>value};
  const context=createContext({document,Node:Element,crypto:globalThis.crypto,setTimeout(){},clearTimeout(){},
    fetch:async()=>{throw Error('This drawing makes no request.');}});
  for (const source of pageSources) runInContext(source,context);
  Object.assign(context,{view:structuredClone(view),attempt:structuredClone(attempt)});
  const box=runInContext("nativeControls(view,attempt,'claude')",context);
  const text=node=>typeof node==='string'?node:node.kids.map(text).join('');
  const find=(node,match)=>typeof node==='string'?null:match(node)?node:node.kids.map(kid=>find(kid,match)).find(Boolean)??null;
  const inputs=[];
  const walk=node=>{if(typeof node==='string')return;if(node.tag==='input')inputs.push(node);node.kids.forEach(walk);};
  walk(box);
  const ack=inputs.find(n=>n.attrs.type==='checkbox'),ackText=find(box,n=>n.attrs.id==='start-sign-in-ack-text');
  return {title:text(find(box,n=>n.tag==='h3')),button:text(find(box,n=>n.attrs.id==='start-native-recovery')),
    confirmation:text(find(box,n=>n.tag==='label')),checkbox:find(box,n=>n.tag==='input')?.attrs.type,
    noChange:find(box,n=>n.attrs.id==='native-no-change'),text:text(box),
    // beta.9: the sign-in options (value, checked, disabled) and the billing acknowledgment box with its words.
    radios:inputs.filter(n=>n.attrs.type==='radio').map(n=>[n.value,n.checked===true,Object.hasOwn(n.attrs,'disabled')]),
    ack:ack?{type:ack.attrs.type,checked:ack.checked===true,disabled:Object.hasOwn(ack.attrs,'disabled')}:null,
    ackText:ackText?text(ackText):null};
}

// The 2026-12-03 qualification turn at the engine, through the real launch service and the real supervisor: the build reads the task and ends its turn
// with end_turn and no save. On a4f8782 the same turn was recorded uncertain and the job held: "The outcome of the request
// is unknown."
test('qualification-job ordering at the engine: the build reads the task and ends without a save; no version is made and the one Claude Code repair waits for the owner Start',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    // The real launch service and supervisor; the stand-in client reads the task, then ends its turn with end_turn.
    const task=await superviseRepair(w,w.first.id,[]);
    assert.equal(task.repair,undefined);
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id);
    const build=job.attempts.find(a=>a.id===w.first.id), repair=v.attempts.at(-1);
    assert.deepEqual([build.state,build.nativeInterruption.kind,build.nativeInterruption.status,build.error],['executed','no_change','captured',null],
      JSON.stringify(v.blocked));
    assert.deepEqual([build.nativeEvidence.model,build.nativeEvidence.savedPaths,build.nativeEvidence.decidedBy],[claudeModel,[],'stop']);
    // R2 and R3: no version, no acceptance, and no draft that names the builder for the unchanged files.
    assert.deepEqual([v.candidates.length,v.current,v.acceptance,job.progress,v.unfinishedDraft],[0,null,null,undefined,undefined]);
    // R4: the card's one Claude Code repair, prepared as after failing checks, waits for the owner's Start. Nothing launched.
    assert.deepEqual([repair.action,repair.connectionId,repair.state,v.status,v.next],['fix',w.spec.builder,'sent','running',
      {action:'fix',role:'builder',version:null}],JSON.stringify(v.blocked));
    // The no-change's reconciliation hold is cleared once the repair is prepared (the adversarial review's ME06).
    assert.equal(v.blocked,null);
    assert.deepEqual([v.trialUsage.nativeAttempts,v.trialUsage.nativeLaunchIntents,v.launchedAttemptIds,v.usage.repairRounds],[2,1,[w.first.id],1]);
    assert.deepEqual(usageCard(w),usageLines('claude',1,2,{waiting:1}));
    const hash=await sha256Hex(projectCandidate(project));
    const event=job.events.find(e=>e.type==='terminal.no_change');
    assert.deepEqual([event.data.attemptId,event.data.model,event.data.hash],[w.first.id,claudeModel,hash]);
    assert.equal(job.events.find(e=>e.type==='repair.round').data.after,'native_no_change');
    // The repair packet says the previous turn saved no change and carries the protected-check results of those files.
    const {packet}=job.attempts.find(a=>a.id===repair.id);
    assert.deepEqual([packet.candidate,packet.noChange],[null,{attemptId:w.first.id,hash,
      statement:'The previous Claude Code turn read the task and ended without saving a change. No version exists; the files are unchanged.'}]);
    assert.deepEqual(packet.baseline.results.map(r=>[r.id,r.status]),[['node-test-1','failed']]);
    const context=nativeRepairContext(job,repair.id);
    assert.deepEqual(context.files,files);
    assert.deepEqual([context.repair.version,context.repair.hash,context.repair.noChange,context.repair.findings],[null,hash,packet.noChange.statement,[]]);
    assert.deepEqual(context.repair.failingChecks.map(c=>[c.id,c.status,typeof c.output]),[['node-test-1','failed','string']]);
    assert.equal(nativeRepairContext(job,w.first.id),null);
    assert.deepEqual([w.reviews(),w.localBuilds()],[0,0]);
    // R5: the record verifies and names the deciding path.
    const waiting=await cardRecordVerifies(w);
    assert.equal(waiting.attempts.find(a=>a.id===w.first.id).nativeEvidence.decidedBy,'stop');
    // The page shows the existing Claude Code repair box. On a card made with the sign-in choice its Start asks for the
    // choice, none made yet here (first use), and the billing acknowledgment, drawn unticked; a local card cannot take the
    // API key option. The usage-credits box of earlier cards is gone.
    const box=nativeBox(v,repair);
    assert.deepEqual([box.title,box.button],['Repair attempt','Start the repair']);
    assert.deepEqual(box.radios,[['plan',false,false],['api_key',false,true],['other',false,false]]);
    assert.deepEqual(box.ack,{type:'checkbox',checked:false,disabled:true});
    assert.equal(box.ackText,'Choose how Claude Code signs in, then confirm here how its use is billed.');
    assert.doesNotMatch(box.text,/usage credits are off/);
    assert.match(box.text,/Claude Code gets its current version with the failing check output/);
    assert.match(box.text,/ended its previous turn with the files unchanged, so no version exists yet/);
    // Without a choice, or without the acknowledgment of the chosen option, the Start is refused before anything is prepared
    // or launched; so is the API key option on a local card and the usage-credits confirmation of earlier cards.
    const unconfirmed=recoveryService({engine:w.engine,attemptFiles:w.engine.attemptFiles,connectors:{leaseHeld:()=>false},
      readiness:()=>assert.fail('An unconfirmed Start is refused before the readiness check'),
      interactiveClaude:()=>assert.fail('An unconfirmed Start launches nothing')});
    for (const [terms,code] of [[{},'CLAUDE_SIGN_IN_CHOICE'],[{claudeBilling:'plan'},'CLAUDE_SIGN_IN_CHOICE'],[{claudeSignIn:'plan'},'CLAUDE_BILLING_ACK'],
        [{claudeSignIn:'plan',claudeBilling:'other'},'CLAUDE_BILLING_ACK'],[{claudeSignIn:'api_key',claudeBilling:'api_key'},'CLAUDE_SIGN_IN_CHOICE'],
        [{subscriptionOnlyConfirmed:true,claudeSignIn:'plan',claudeBilling:'plan'},'RECOVERY_SCOPE'],[{subscriptionOnlyConfirmed:false},'RECOVERY_SCOPE']]) {
      const refused=await unconfirmed.start(PERSON,w.id,{attemptId:repair.id,expectedRevision:v.revision,controlledInterruption:false,...terms});
      assert.equal(refused.payload.error,code,JSON.stringify(terms));
    }
    await unconfirmed.close();
    assert.deepEqual([w.engine.view(w.id).trialUsage.nativeLaunchIntents,w.engine.view(w.id).attempts.at(-1).state],[1,'sent']);
    // The owner's Start: the repair reads the unchanged files and the statement, and its change goes through the protected
    // checks and the independent review like any version. The first version is the repair's own.
    const repairTask=await superviseRepair(w,repair.id,[passing['index.js']]);
    assert.deepEqual([repairTask.source['index.js'],repairTask.repair.noChange,repairTask.repair.version],[files['index.js'],packet.noChange.statement,null]);
    assert.match(repairTask.instruction,/^The previous Claude Code turn on this job read the task and ended with the files unchanged, as repair\.noChange states/);
    const done=await cardRecordVerifies(w);
    assert.equal(done.job.status,'complete',JSON.stringify(done.job.blocked));
    assert.deepEqual([done.trialUsage.nativeLaunchIntents,w.reviews(),w.localBuilds(),done.candidates.length,done.acceptance.version],[2,1,0,1,1]);
    assert.deepEqual([done.candidates[0].attemptId,done.candidates[0].provenance.originalWriterAttemptId],[repair.id,repair.id]);
  });

// A no-change after the repair was used, on a version that passes its protected checks and that a review sent back: no new
// version, no second review, no acceptance; the owner decides, as after an unchanged repair, and nothing more is launched.
// (The failing-checks case is the real-supervisor test that saves nothing, above.)
test('a Claude Code repair of a version whose checks pass, sent back by its review, that saves nothing goes to the owner decision with no new version, review or launch',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob((ep,body,n)=>{
      if(n>1)return passingReview(ep,body);
      const p=JSON.parse(body.messages[1].content);
      return {model:REVIEW_MODEL,done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify({reviewBinding:p.reviewBinding,decision:'fail',
        findings:[{criterion:p.request,a_entry:{file:'index.js',line:1},b_divergence:{file:'index.js',line:1,end_line:1},c_destination:{file:'index.js',line:1,place:'at'},
          witness:'additional counterexample',observed:'Calling the function with numeric strings joins them.',required_change:'Convert both inputs to numbers before adding.'}]})},
        prompt_eval_count:8,eval_count:8};
    });
    await w.complete(w.first.id,'module.exports=(a,b)=>a+b;\n');
    const repair=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([repair.action,repair.state],['fix','sent'],JSON.stringify(w.engine.view(w.id).blocked));
    // The box for a repair of a version carries no no-change line.
    const box=nativeBox(w.engine.view(w.id),repair);
    assert.deepEqual([box.title,box.button,box.noChange],['Repair attempt','Start the repair',null]);
    const {packet}=w.engine.state.jobs[w.id].attempts.find(a=>a.id===repair.id);
    assert.deepEqual([packet.candidate.version,'noChange' in packet],[1,false]);
    const task=await superviseRepair(w,repair.id,[]);
    assert.match(task.instruction,/repairs the version in source/);
    const v=w.engine.view(w.id), decision=w.engine.state.jobs[w.id].decisions.at(-1);
    assert.equal(v.status,'needs_decision',JSON.stringify(v.blocked));
    assert.deepEqual([decision.kind,decision.options,decision.positions[0].stance],['disagreement',['keep_unresolved'],'Checker of version 1: fail']);
    assert.deepEqual([v.attempts.find(a=>a.id===repair.id).nativeInterruption.kind,v.candidates.length,v.checkRuns.map(r=>r.status),v.acceptance,
      v.trialUsage.nativeLaunchIntents,w.reviews(),w.localBuilds()],['no_change',1,['passed'],null,2,1,0]);
    assert.equal(await projectContextValid(w.engine.state.jobs[w.id]),true);
    await cardRecordVerifies(w);
  });

// Codex's acceptance points R2 and R3 through the completed path (the adversarial review's problem 2, probes E2 and E3): a
// Claude Code turn whose saves leave exactly the approved files, such as an edit saved and then saved back, makes no
// version, no check run, no draft and no authorship of the unchanged files, whatever their checks say. Its marker names
// those bytes right after its completion, and the job continues as after a verified no-change.
const restoredStatement='The previous Claude Code turn read the task and saved the files back to their approved bytes. No version exists; the files are unchanged.';
test('a Claude Code build that saves its edit back to the approved files makes no version, and the one Claude Code repair waits for the owner Start',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    // The real launch service and supervisor; the stand-in client saves a change, then saves the approved bytes back.
    await superviseRepair(w,w.first.id,[passing['index.js'],files['index.js']]);
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id);
    const build=job.attempts.find(a=>a.id===w.first.id), repair=v.attempts.at(-1);
    assert.deepEqual([build.state,build.nativeInterruption.kind,build.nativeInterruption.status,build.nativeEvidence.savedPaths],
      ['executed','completed','captured',['index.js']],JSON.stringify(v.blocked));
    assert.deepEqual([v.candidates.length,v.current,v.acceptance,v.checkRuns.length,job.progress,v.unfinishedDraft],[0,null,null,0,undefined,undefined]);
    const hash=await sha256Hex(projectCandidate(project));
    const completion=job.events.findIndex(e=>e.type==='terminal.completed' && e.data.attemptId===w.first.id);
    assert.deepEqual([job.events[completion+1].type,job.events[completion+1].data],['candidate.identical_approved',{attemptId:w.first.id,hash}]);
    // The card's one Claude Code repair, prepared as after a verified no-change, waits for the owner's Start.
    assert.deepEqual([repair.action,repair.connectionId,repair.state,v.status,v.blocked,v.next],['fix',w.spec.builder,'sent','running',null,
      {action:'fix',role:'builder',version:null}]);
    assert.deepEqual([v.trialUsage.nativeLaunchIntents,v.usage.repairRounds],[1,1]);
    const {packet}=job.attempts.find(a=>a.id===repair.id);
    assert.deepEqual([packet.candidate,packet.noChange],[null,{attemptId:w.first.id,hash,statement:restoredStatement}]);
    const context=nativeRepairContext(job,repair.id);
    assert.deepEqual([context.files,context.repair.version,context.repair.hash,context.repair.noChange],[files,null,hash,restoredStatement]);
    assert.equal(await projectContextValid(job),true);
    assert.match(nativeBox(v,repair).text,/ended its previous turn with the files unchanged, so no version exists yet/);
    await cardRecordVerifies(w);
    // The owner's Start: the repair reads the unchanged files and the statement; its change is the first version.
    const task=await superviseRepair(w,repair.id,[passing['index.js']]);
    assert.deepEqual([task.source['index.js'],task.repair.noChange],[files['index.js'],restoredStatement]);
    assert.match(task.instruction,/^The previous Claude Code turn on this job read the task and ended with the files unchanged, as repair\.noChange states/);
    const done=await cardRecordVerifies(w);
    assert.equal(done.job.status,'complete',JSON.stringify(done.job.blocked));
    assert.deepEqual([done.candidates.length,done.candidates[0].attemptId,done.acceptance.version,w.reviews(),w.localBuilds()],[1,repair.id,1,1,0]);
  });

test('after a verified no-change, a Claude Code repair that saves the approved files back makes no version and holds the job for the owner',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files);
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,files,'claude');
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason,v.candidates.length,v.checkRuns.length,v.acceptance,job.progress,w.reviews(),w.localBuilds()],
      ['paused','native_no_change',0,0,null,undefined,0,0],JSON.stringify(v.blocked));
    assert.equal(v.summary.happening,'Paused: Claude Code read the task and ended its turn with the files unchanged, so there is no version, and this job has no Claude Code repair left.');
    assert.deepEqual(job.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data),[{attemptId:repair.id,hash:await sha256Hex(projectCandidate(project))}]);
    assert.equal(await projectContextValid(job),true);
    const receipt=await cardRecordVerifies(w);
    assert.deepEqual(receipt.attempts.map(a=>[a.action,a.nativeInterruption.kind,a.state]),[['build','no_change','executed'],['fix','completed','executed']]);
  });

test('a Claude Code repair of a version that saves the approved files back makes no version: the owner decides on the version it was given',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,failing['index.js']);
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await w.complete(repair.id,files['index.js']);
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id), decision=job.decisions.at(-1);
    assert.equal(v.status,'needs_decision',JSON.stringify(v.blocked));
    assert.deepEqual([decision.kind,decision.positions.map(p=>p.stance)],['disagreement',['Version 1: checks failed','Author of version 1']]);
    assert.deepEqual([v.candidates.length,v.candidates[0].attemptId,v.checkRuns.length,w.reviews(),w.localBuilds()],[1,w.first.id,1,0,0]);
    assert.deepEqual(job.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data.attemptId),[repair.id]);
    // The draft is still the build's capture of version 1, and the live context check agrees with the record.
    assert.equal(job.progress.attemptId,w.first.id);
    assert.equal(await projectContextValid(job),true);
    await cardRecordVerifies(w);
  });

test('Continue with another AI once the job holds after completions that left the approved files unchanged: the backup builds from them, and the record verifies',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let builds=0;
    const w=await preparedTrial(t,'claude',{request:(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL) return passingReview(ep,body);
      assert.equal(body.model,CLEAN_MODEL);builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',edits:[
        {path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
    }});
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,files,'claude');
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,files,'claude');
    assert.equal(w.engine.view(w.id).blocked?.reason,'native_no_change');
    await w.engine.continueWith(PERSON,w.id,{role:'builder',connectionId:w.spec.backups[0],...rev(w.engine,w.id)});
    await quiet(w.engine);
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.job.status,'complete',JSON.stringify(receipt.job.blocked));
    const backup=receipt.attempts.find(a=>a.connectionId===w.spec.backups[0] && a.action!=='review');
    assert.deepEqual([builds,receipt.candidates.length,receipt.candidates[0].connectionId,receipt.candidates[0].provenance,
      backup.packet.continuation.priorAttemptId,backup.packet.continuation.unfinishedDraft,backup.privateBaselineDigest,backup.packet.noChange.attemptId,
      receipt.trialUsage.nativeLaunchIntents],[1,1,w.spec.backups[0],undefined,repair.id,undefined,undefined,repair.id,2]);
  });

// Receipts: the marker of a completion that left the approved files unchanged is bound like the unchanged repair's.
// Each altered receipt is resealed, so only the rule under test can refuse it.
test('a completion that left the approved files unchanged verifies only with its own marker, right after it, naming those bytes',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,files,'claude');
    const waiting=await cardRecordVerifies(w);
    const build=w.first.id;
    const markerAt=r=>r.events.findIndex(e=>e.type==='candidate.identical_approved');
    const of=(r,type)=>r.events.find(e=>e.type===type && e.data.attemptId===build);
    for (const [label,change] of [
        ['the marker removed',r=>{r.events.splice(markerAt(r),1);}],
        ['the marker repeated',r=>{const i=markerAt(r);r.events.splice(i+1,0,structuredClone(r.events[i]));}],
        ['the marker moved one event later',r=>{const i=markerAt(r);r.events.splice(i+1,0,...r.events.splice(i,1));}],
        ['the marker naming other bytes',r=>{r.events[markerAt(r)].data.hash='0'.repeat(64);}],
        ['the capture, completion and marker naming bytes other than the approved files',r=>{
          for (const e of [of(r,'terminal.files_captured'),of(r,'candidate.identical_approved')]) e.data.hash='0'.repeat(64);
          of(r,'terminal.completed').data.candidateHash='0'.repeat(64);}]]) {
      const result=await verifyReceipt(await resealedReceipt(waiting,change));
      assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],label+': '+JSON.stringify(result));
    }
    // The marker is a native result: an unlaunched build that keeps only its marker does not verify.
    const unlaunched=await verifyReceipt(await resealedReceipt(waiting,onlyNativeRecord(build,'candidate.identical_approved')));
    assert.deepEqual([unlaunched.ok,unlaunched.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(unlaunched));
    // A marker that names a completion which authored a version is refused.
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await completeNative(w,repair.id,passing,'claude');
    const done=await cardRecordVerifies(w);
    assert.equal(done.job.status,'complete',JSON.stringify(done.job.blocked));
    const stray=await verifyReceipt(await resealedReceipt(done,r=>{
      const i=r.events.findIndex(e=>e.type==='terminal.completed' && e.data.attemptId===repair.id);
      r.events.splice(i+1,0,{...structuredClone(r.events[i]),type:'candidate.identical_approved',data:{attemptId:repair.id,hash:r.events[i].data.candidateHash}});}));
    assert.deepEqual([stray.ok,stray.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(stray));
  });

// R2 in the record: a version that a Claude Code attempt authored never holds the approved files. The build's version is
// re-stated, with its capture, completion and origin, to other bytes; only the approved files' bytes trip this rule.
test('the record refuses a Claude Code version that holds the approved files, and only for those bytes',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,failing,'claude');
    const waiting=await cardRecordVerifies(w);
    assert.equal(waiting.candidates[0].attemptId,w.first.id);
    const restate=content=>async r=>{
      const hash=await sha256Hex(content);
      Object.assign(r.candidates[0],{content,hash});
      r.candidates[0].provenance.originalHash=hash;
      const added=r.events.find(e=>e.type==='candidate.added');
      added.data.hash=hash;added.data.provenance.originalHash=hash;
      r.events.find(e=>e.type==='terminal.files_captured' && e.data.attemptId===w.first.id).data.hash=hash;
      r.events.find(e=>e.type==='terminal.completed' && e.data.attemptId===w.first.id).data.candidateHash=hash;
    };
    const approved=await verifyReceipt(await resealedReceipt(waiting,restate(projectCandidate(project))));
    assert.deepEqual([approved.ok,approved.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(approved));
    // A receipt that names no rule in its job.created record, as from a release before the release lead's decision for every
    // builder, keeps beta.7's rule for Claude Code (the integration review, problem 1).
    const unnamed=await verifyReceipt(await resealedReceipt(waiting,async r=>{
      await restate(projectCandidate(project))(r);delete r.events.find(e=>e.type==='job.created').data.approvedFilesRule;}));
    assert.deepEqual([unnamed.ok,unnamed.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(unnamed));
    // The same re-statement to other bytes passes this rule; a later rule refuses it.
    const other=await verifyReceipt(await resealedReceipt(waiting,restate(projectCandidate(project,passing))));
    assert.equal(other.ok,false);
    assert.notEqual(other.reason,'NATIVE_CAPTURE',JSON.stringify(other));
  });

// The live context check pairs the saved draft with the newest capture that saved one (the adversarial review's problem 4,
// probe E1): after a repair's verified no-change, the draft is still the build's capture of the version under repair.
test('after a completed build, a repair that saves nothing keeps the live context check in agreement with the record',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,failing['index.js']);
    const repair=w.engine.view(w.id).attempts.at(-1);
    await w.engine.claimNativeTrialStart(w.id,repair.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,repair.id,failing);
    const job=w.engine.state.jobs[w.id];
    assert.deepEqual([job.status,job.progress.attemptId,job.events.findLast(e=>e.type==='terminal.files_captured').data.attemptId],
      ['needs_decision',w.first.id,repair.id]);
    assert.equal(await projectContextValid(job),true);
    await cardRecordVerifies(w);
  });


// R1 at the engine and in the record (the adversarial review's problem 5, probe E4): a no-change is never the result of the
// controlled interruption test. The intake refuses it before any write, and a record that carries one does not verify.
test('a no-change signal on the interruption-test card is refused before any write',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude',{controlledInterruption:true});
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
    await assert.rejects(nativeNoChange(w,w.first.id,files),{code:'BAD_CONTENT'});
    assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'the refused signal wrote nothing');
    assert.deepEqual([w.engine.view(w.id).attempts[0].state,w.engine.view(w.id).trialUsage.nativeLaunchIntents],['sent',1]);
  });

test('a verified no-change in a record whose card is the interruption test does not verify',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await heldTrial(t,true);
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files);
    const held=await cardRecordVerifies(w);
    // The card is re-stated, with its creation record, as the interruption test; only the no-change rule refuses it.
    const result=await verifyReceipt(await resealedReceipt(held,r=>{
      for (const card of [r.recoveryTrial,r.events.findLast(e=>['job.created','job.draft_revised'].includes(e.type)).data.recoveryTrial])
        card.controlledInterruption=true;}));
    assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(result));
  });

// R5 when no served model is confirmed (the adversarial review's problem 3, probe E5): the signal itself carries the
// supervisor path that decided the attempt, so the record names it on the attempt's interruption record and its fence
// although no evidence is admitted. Each altered record is resealed, so only the rule under test can refuse it.
for (const [ending,decidedBy] of [['model_switch','model_switch'],['unreplied','settle'],['other_model','stop']])
  test('a Claude Code build that ends with no served model confirmed ('+ending+') names '+decidedBy+' as its deciding path in the record',
    {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
      const w=await preparedTrial(t,'claude');
      await superviseRepair(w,w.first.id,[],{ending});
      const receipt=await cardRecordVerifies(w);
      const build=receipt.attempts.find(a=>a.id===w.first.id);
      const fenceOf=r=>r.events.find(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===w.first.id);
      assert.deepEqual([build.state,build.nativeInterruption.kind,build.nativeInterruption.decidedBy,'nativeEvidence' in build,
        fenceOf(receipt).data.decidedBy,'nativeEvidence' in fenceOf(receipt).data],['uncertain','uncertain',decidedBy,false,decidedBy,false]);
      const attemptOf=r=>r.attempts.find(a=>a.id===w.first.id);
      for (const [label,change] of [
          ['a path outside the fixed set',r=>{attemptOf(r).nativeInterruption.decidedBy='other';fenceOf(r).data.decidedBy='other';}],
          ['the fence naming another path',r=>{fenceOf(r).data.decidedBy='deadline';}],
          ['the fence naming none',r=>{delete fenceOf(r).data.decidedBy;}],
          ['the attempt naming none while its fence names one',r=>{delete attemptOf(r).nativeInterruption.decidedBy;}]]) {
        const result=await verifyReceipt(await resealedReceipt(receipt,change));
        assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],label+': '+JSON.stringify(result));
      }
      // A record from before the field names no path on either and still verifies.
      const legacy=await verifyReceipt(await resealedReceipt(receipt,r=>{delete attemptOf(r).nativeInterruption.decidedBy;delete fenceOf(r).data.decidedBy;}));
      assert.equal(legacy.ok,true,JSON.stringify(legacy));
    });

// A verified attempt records the same path on its evidence, its interruption record and its fence; a Codex record names none.
test('a verified Claude Code attempt names one deciding path on its evidence, interruption record and fence alike',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await nativeNoChange(w,w.first.id,files,{decidedBy:'settle'});
    const receipt=await cardRecordVerifies(w);
    const build=receipt.attempts.find(a=>a.id===w.first.id);
    const fence=receipt.events.find(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===w.first.id);
    assert.deepEqual([build.nativeEvidence.decidedBy,build.nativeInterruption.decidedBy,fence.data.decidedBy,fence.data.nativeEvidence.decidedBy],
      ['settle','settle','settle','settle']);
    const result=await verifyReceipt(await resealedReceipt(receipt,r=>{
      r.attempts.find(a=>a.id===w.first.id).nativeInterruption.decidedBy='stop';
      r.events.find(e=>e.type==='terminal.writer_fenced' && e.data.attemptId===w.first.id).data.decidedBy='stop';}));
    assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],'the evidence and the interruption record disagree: '+JSON.stringify(result));
    const codex=await preparedTrial(t,'codex');
    await codex.engine.claimNativeTrialStart(codex.id,codex.first.id,claimFor(codex.engine,codex.id));
    await completeNative(codex,codex.first.id,passing,'codex');
    const codexReceipt=await cardRecordVerifies(codex);
    assert.equal('decidedBy' in codexReceipt.attempts[0].nativeInterruption,false);
    const named=await verifyReceipt(await resealedReceipt(codexReceipt,r=>{
      r.attempts[0].nativeInterruption.decidedBy='stop';
      r.events.find(e=>e.type==='terminal.writer_fenced').data.decidedBy='stop';}));
    assert.deepEqual([named.ok,named.reason],[false,'NATIVE_CAPTURE'],'a Codex record naming a Claude Code path: '+JSON.stringify(named));
  });

// The intake admits the signal's path only for Claude Code, from the fixed set, and as the evidence names it.
test('the deciding path on a native signal is admitted only for Claude Code, from the fixed set, and as its evidence names it',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    const untouched=JSON.stringify(w.engine.state.jobs[w.id]);
    const signal=extra=>({attemptId:w.first.id,kind:'uncertain',expectedRevision:w.engine.view(w.id).revision,source:'claude_code_interactive',
      reconcileAndCapture:()=>assert.fail('A refused signal captures nothing'),...extra});
    for (const [label,extra] of [['a path outside the fixed set',{decidedBy:'other'}],['a path that is not a string',{decidedBy:7}],
        ['a path other than the one its evidence names',{decidedBy:'settle',nativeEvidence:{...claudeEvidence,savedPaths:[]}}]])
      await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON,w.id,signal(extra)),{code:'BAD_CONTENT'},label);
    assert.equal(JSON.stringify(w.engine.state.jobs[w.id]),untouched,'the refused signals wrote nothing');
    const codex=await preparedTrial(t,'codex');
    await codex.engine.claimNativeTrialStart(codex.id,codex.first.id,claimFor(codex.engine,codex.id));
    const codexUntouched=JSON.stringify(codex.engine.state.jobs[codex.id]);
    await assert.rejects(codex.engine.receiveFilesystemInterruption(PERSON,codex.id,{attemptId:codex.first.id,kind:'uncertain',
      expectedRevision:codex.engine.view(codex.id).revision,source:'codex_app_server',decidedBy:'stop',
      reconcileAndCapture:()=>assert.fail('A refused signal captures nothing')}),{code:'BAD_CONTENT'});
    assert.equal(JSON.stringify(codex.engine.state.jobs[codex.id]),codexUntouched,'the refused Codex signal wrote nothing');
  });

// On a card with one native attempt, a completion that left the approved files unchanged holds the job at once, as a
// verified no-change does. With no later attempt in the record, only the launch rule can refuse an unlaunched build that
// keeps nothing but this marker, so the marker must count as a native result (the fix pass's mutant MR18).
test('on a one-attempt card a completion that left the approved files unchanged holds the job with no version, and its marker needs the launch',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await heldTrial(t,true);
    await w.engine.claimNativeTrialStart(w.id,w.first.id,claimFor(w.engine,w.id));
    await completeNative(w,w.first.id,files,'claude');
    const v=w.engine.view(w.id);
    assert.deepEqual([v.status,v.blocked?.reason,v.candidates.length,v.checkRuns.length,v.attempts.length,v.trialUsage.nativeLaunchIntents,
      w.reviews(),w.localBuilds()],['paused','native_no_change',0,0,1,1,0,0],JSON.stringify(v.blocked));
    const receipt=await cardRecordVerifies(w);
    const unlaunched=await verifyReceipt(await resealedReceipt(receipt,onlyNativeRecord(w.first.id,'candidate.identical_approved')));
    assert.deepEqual([unlaunched.ok,unlaunched.reason],[false,'RECOVERY_TRIAL_USAGE'],JSON.stringify(unlaunched));
  });

// Codex's beta.7 recheck: a provider refusal that Claude Code 2.1.332 wraps in its own error is held as
// a refusal. On 284b62d the record said uncertain and, once reopened, lacked the refusal's restriction on replaying that
// step and on handing it to another AI.
test("a refused Claude Code build that the client wraps in its own error is held as a refusal, with its restriction kept after reopening",
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await preparedTrial(t,'claude');
    await superviseRepair(w,w.first.id,[],{ending:'wrapped_refusal'});
    const check=()=>{
      const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id), build=job.attempts.find(a=>a.id===w.first.id);
      assert.deepEqual([build.state,build.error?.kind,build.nativeInterruption.kind,build.nativeInterruption.decidedBy,build.nativeEvidence?.model],
        ['failed','safety_refusal','safety_refusal','stop_failure',claudeModel]);
      assert.deepEqual([v.status,v.blocked?.reason,job.dispatchRestriction?.kind,v.candidates.length,v.trialUsage.nativeLaunchIntents],
        ['paused','safety_refusal','safety_refusal',0,1],JSON.stringify(v.blocked));
    };
    check();
    await assert.rejects(w.engine.retry(PERSON,w.id,rev(w.engine,w.id)),{code:'CONNECTION_NOT_ALLOWED'});
    await cardRecordVerifies(w);
    await reopen(w);
    check();
    await assert.rejects(w.engine.retry(PERSON,w.id,rev(w.engine,w.id)),{code:'CONNECTION_NOT_ALLOWED'});
    await quiet(w.engine);
    assert.deepEqual([w.reviews(),w.localBuilds(),w.engine.view(w.id).trialUsage.nativeLaunchIntents],[0,0,1]);
    await cardRecordVerifies(w);
  });

test("a Claude Code repair after a saved build, refused inside the client's own error, is held as a refusal: no retry and no other AI for that repair",
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    const w=await claudeRepairJob(passingReview);
    await w.complete(w.first.id,'module.exports=(a,b)=>a*b;\n');
    const repair=w.engine.view(w.id).attempts.at(-1);
    assert.deepEqual([repair.action,repair.state],['fix','sent']);
    await superviseRepair(w,repair.id,[],{ending:'wrapped_refusal'});
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id), at=job.attempts.find(a=>a.id===repair.id);
    assert.deepEqual([at.state,at.nativeInterruption.kind,at.nativeInterruption.decidedBy],['failed','safety_refusal','stop_failure']);
    assert.deepEqual([v.status,v.blocked?.reason,job.dispatchRestriction?.kind,job.dispatchRestriction?.action,job.dispatchRestriction?.version],
      ['paused','safety_refusal','safety_refusal','fix',1],JSON.stringify(v.blocked));
    await assert.rejects(w.engine.retry(PERSON,w.id,rev(w.engine,w.id)),{code:'CONNECTION_NOT_ALLOWED'});
    await assert.rejects(w.engine.continueWith(PERSON,w.id,{role:'builder',connectionId:w.spec.backups[0],...rev(w.engine,w.id)}),
      {code:'CONNECTION_NOT_ALLOWED'});
    await quiet(w.engine);
    assert.deepEqual([w.reviews(),w.localBuilds(),w.engine.view(w.id).candidates.length],[0,0,1]);
    const verified=await verifyReceipt(await w.engine.receipt(w.id),w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

// The release lead's decision for every builder (an attempt that changes nothing never authors an accepted
// version), for the native Codex completion. Saves that leave exactly the approved files make no version, no check run and
// no review: the marker names those bytes right after the completion, the attempt stays executed and the draft from
// before it (none) stays. The Codex card has no native repair, so the job holds with a reason that names no client. On
// the merge before this rule (2316779) the capture became version 1, authored by Codex.
test('a Codex completion that saves the approved files back makes no version, check run or review, and the job holds',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let generations=0;
    const w=await nativeJob(t,(ep,body)=>{if(ep==='/api/chat')generations++;return passingReview(ep,body);},{syntheticTransport:false});
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',files));
    await quiet(w.engine);
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id), at=job.attempts.find(a=>a.id===w.attemptId);
    const hash=await sha256Hex(projectCandidate(project));
    assert.deepEqual([v.status,v.blocked?.reason,v.candidates.length,v.checkRuns.length,v.reviews.length,generations],
      ['paused','approved_files_unchanged',0,0,0,0],JSON.stringify(v.blocked));
    assert.deepEqual([at.state,at.nativeInterruption.kind,at.nativeInterruption.status,job.progress ?? null],['executed','completed','captured',null]);
    const completion=job.events.findIndex(e=>e.type==='terminal.completed' && e.data.attemptId===w.attemptId);
    assert.deepEqual([job.events[completion+1].type,job.events[completion+1].data],['candidate.identical_approved',{attemptId:w.attemptId,hash}]);
    assert.match(v.summary.happening,/the builder returned the approved files unchanged, so no version exists/);
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.unfinishedDraft,undefined);
    // There is no second launch.
    await w.engine.retry(PERSON,w.id,rev(w.engine,w.id));
    await quiet(w.engine);
    assert.deepEqual([w.engine.view(w.id).blocked?.reason,generations],['native_attempt_limit',0]);
    for (const [label,change] of [
        ['the marker removed',r=>{r.events.splice(r.events.findIndex(e=>e.type==='candidate.identical_approved'),1);}],
        ['the marker naming other bytes',r=>{r.events.find(e=>e.type==='candidate.identical_approved').data.hash='0'.repeat(64);}]]) {
      const result=await verifyReceipt(await resealedReceipt(receipt,change));
      assert.deepEqual([result.ok,result.reason],[false,'NATIVE_CAPTURE'],label+': '+JSON.stringify(result));
    }
  });

// The record refuses a version that a Codex completion authored with the approved files' bytes, and only those bytes.
test('the record refuses a Codex version that holds the approved files, and only for those bytes',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/chat' && body.model===CLEAN_MODEL)throw Object.assign(Error('The local backup does not build here'),{kind:'local_runtime'});
      return passingReview(ep,body);
    },{syntheticTransport:false});
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('completed',failing));
    await quiet(w.engine);
    const receipt=await cardRecordVerifies(w);
    assert.equal(receipt.candidates[0].attemptId,w.attemptId);
    const restate=content=>async r=>{
      const hash=await sha256Hex(content);
      Object.assign(r.candidates[0],{content,hash});
      r.candidates[0].provenance.originalHash=hash;
      const added=r.events.find(e=>e.type==='candidate.added');
      added.data.hash=hash;added.data.provenance.originalHash=hash;
      r.events.find(e=>e.type==='terminal.files_captured' && e.data.attemptId===w.attemptId).data.hash=hash;
      r.events.find(e=>e.type==='terminal.completed' && e.data.attemptId===w.attemptId).data.candidateHash=hash;
    };
    const approved=await verifyReceipt(await resealedReceipt(receipt,restate(projectCandidate(project))));
    assert.deepEqual([approved.ok,approved.reason],[false,'NATIVE_CAPTURE'],JSON.stringify(approved));
    const other=await verifyReceipt(await resealedReceipt(receipt,restate(projectCandidate(project,passing))));
    assert.equal(other.ok,false);
    assert.notEqual(other.reason,'NATIVE_CAPTURE',JSON.stringify(other));
  });

// The same decision for the local backup on the Codex card. It continues Codex's saved version, edits it back to the
// approved files and returns them: no new version, no check run of a version and no review. Its own measured checkpoint of
// those files is no draft: the draft it found, Codex's capture, is the job's draft again, and the record shows that draft.
test('a local backup that edits the saved version back to the approved files makes no version and puts back the draft it found',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    let builds=0;
    const comment='// saved by the native worker\n';
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
      builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',
        edits:builds===1?[{path:'index.js',find:comment,replace:''}]:[]})},prompt_eval_count:8,eval_count:8};
    },{syntheticTransport:false});
    const partial={...files,'index.js':comment+files['index.js']};
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('worker_lost',partial));
    await quiet(w.engine);
    const job=w.engine.state.jobs[w.id], v=w.engine.view(w.id);
    const approved=await sha256Hex(projectCandidate(project)), saved=await sha256Hex(projectCandidate(project,partial));
    const local=job.attempts.find(a=>a.connectionId===w.spec.backups[0] && a.action!=='review');
    assert.deepEqual(v.candidates.map(c=>[c.attemptId,c.hash]),[[w.attemptId,saved]],'only the captured version');
    assert.deepEqual([local.state,v.reviews.length,job.events.filter(e=>e.type==='local.checkpoint' && e.data.attemptId===local.id && e.data.hash===approved).length>0],
      ['executed',0,true]);
    assert.deepEqual(job.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data),[{attemptId:local.id,hash:approved}]);
    assert.deepEqual([job.progress.attemptId,job.progress.hash],[w.attemptId,saved],'the draft it found');
    assert.equal(Object.hasOwn(local,'draftBefore'),false);
    assert.equal(await projectContextValid(job),true);
    const receipt=await w.engine.receipt(w.id);
    assert.deepEqual([receipt.unfinishedDraft.attemptId,receipt.unfinishedDraft.hash],[w.attemptId,saved]);
    assert.equal(JSON.stringify(receipt).includes('draftBefore'),false);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(w.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });

// The draft a local turn found is the engine's own copy: it stays out of the job page and the record, also when the turn
// makes a version.
test('the draft a local turn found stays out of the job page and the record',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async t=>{
    const w=await nativeJob(t,(ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',
        edits:[{path:'index.js',find:'a-b',replace:'a+b'}]})},prompt_eval_count:8,eval_count:8};
    },{syntheticTransport:false});
    const partial={...files,'index.js':'// saved by the native worker\n'+files['index.js']};
    await w.engine.receiveFilesystemInterruption(PERSON,w.id,w.result('worker_lost',partial));
    await quiet(w.engine);
    const job=w.engine.state.jobs[w.id], local=job.attempts.find(a=>a.connectionId===w.spec.backups[0] && a.action!=='review');
    assert.equal(job.status,'complete',JSON.stringify(job.blocked));
    assert.equal(local.draftBefore?.attemptId,w.attemptId,'kept while the turn ran');
    for (const record of [w.engine.view(w.id),await w.engine.receipt(w.id)]) assert.equal(JSON.stringify(record).includes('draftBefore'),false);
  });

// Mutation run 1, survivor M20: a turn that measures two drafts keeps the draft it found at its first checkpoint, not its own
// first draft. A Run on this PC builder measures a red edit, then edits back to the approved files and returns them: no
// version, and no draft (there was none before its turn), not the red edit it measured first.
test('a local builder that measures a red edit, then returns the approved files, makes no version and leaves no draft',
  {skip:!hasImage && 'Pinned project-test image unavailable'},async()=>{
    let builds=0;
    const w=await configured((ep,body)=>{
      if(ep==='/api/ps' || body.model===REVIEW_MODEL)return passingReview(ep,body);
      builds++;
      return {model:CLEAN_MODEL,done:true,done_reason:'stop',message:{content:JSON.stringify({tool:'check_edit',
        edits:[builds===1?{path:'index.js',find:'a-b',replace:'a*b'}:{path:'index.js',find:'a*b',replace:'a-b'}]})},prompt_eval_count:8,eval_count:8};
    },{syntheticTransport:false});
    const {recoveryTrial,controlledInterruption,...rest}=w.spec;
    const {job,card}=await w.engine.createJob(PERSON,{...rest,builder:rest.backups[0],backups:[],autoContinue:false,strictTotalSpend:true,
      localRun:'rc-local-v1',caps:{...baseCaps,maxCalls:6}});
    await w.engine.consent(PERSON,job.id,{expectedRevision:job.revision,cardDigest:card.digest});
    await quiet(w.engine);
    const state=w.engine.state.jobs[job.id], v=w.engine.view(job.id), at=state.attempts.find(a=>a.action==='build');
    const approved=await sha256Hex(projectCandidate(project)), red=await sha256Hex(projectCandidate(project,failing));
    assert.deepEqual([v.status,v.blocked?.reason,v.candidates.length,v.checkRuns.length,v.reviews.length,builds],
      ['paused','approved_files_unchanged',0,0,0,2],JSON.stringify(v.blocked));
    assert.deepEqual(state.events.filter(e=>e.type==='local.checkpoint' && e.data.attemptId===at.id).map(e=>e.data.hash),[red,approved]);
    assert.equal(state.progress ?? null,null,'the draft from before the turn: none');
    assert.deepEqual(state.events.filter(e=>e.type==='candidate.identical_approved').map(e=>e.data),[{attemptId:at.id,hash:approved}]);
    const receipt=await w.engine.receipt(job.id);
    assert.equal(receipt.unfinishedDraft,undefined);
    const verified=await verifyReceipt(receipt,w.engine.checkpoint(job.id));
    assert.equal(verified.ok,true,JSON.stringify(verified));
  });
