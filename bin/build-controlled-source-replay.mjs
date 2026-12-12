import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setup,PERSON,quiet} from '../test/job_helpers.js';
import {AttemptFiles} from '../src/attempt-files.js';
import {atomicNativeSave} from '../src/native-save.js';
import {canonical} from '../src/canon.js';
import {developerSource,projectCandidate} from '../src/project-router-v2.js';
import {siteZip} from '../src/site-zip.js';
import {verifyReceipt} from '../src/jobs.js';
const output=path.resolve(process.argv[2]);
await fs.mkdir(output,{recursive:true});
const digest=x=>createHash('sha256').update(x).digest('hex');
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sm-controlled-source-'));
const request='Expose both requested feature flags through the public module.';
const profile={format:'spiralmesh.javascript-project.v1',editableFiles:['index.js','lib/flags.js'],commands:[['node','test/flags.js']],
  changes:[{request,examples:['The public module exports both feature flags as true.']}]};
const original={'index.js':"module.exports = {};\n",'lib/flags.js':"module.exports = { second: false };\n",
  'test/flags.js':"require('node:assert/strict').deepEqual(require('../index.js'), {first:true,second:true}); console.log('both flags verified');\n",
  'README.md':'Offline demonstration project. Owner text stays unchanged.\n','spiralmesh-project.json':JSON.stringify(profile,null,2)+'\n'};
const partial={...original,'index.js':"module.exports = { first: true, ...require('./lib/flags.js') };\n"};
const final={...partial,'lib/flags.js':"module.exports = { second: true };\n"}; const project={files:original,request};
const source=developerSource(project);
let simulatedDispatches=0;let received=false;
const fake={async call({user,system}){
  simulatedDispatches++;
  const data=JSON.parse(user.slice(user.indexOf('{'))); // Existing adapter passes its structured packet as JSON.
  const carry=data.continuation?.unfinishedDraft;
  assert.equal(carry?.content,projectCandidate(project,partial),'backup must receive the saved bytes');
  assert.equal(data.goal,request);received=true;
  const ack=/field must be exactly: ([a-f0-9]+)/.exec(system)[1];
  const {priorAttemptId,baselineDigest}=data.continuation;
  return {model:'simulated-backup',text:JSON.stringify({ack,candidate:projectCandidate(project,final),contextUse:{priorAttemptId,baselineDigest}}),usage:{inputTokens:0,outputTokens:0}};
}};
const {engine,store}=setup({workers:{fake}});const disk=new AttemptFiles(dir);engine.attemptFiles=disk;
const add=(kind,label,persona)=>engine.addConnection(PERSON,{kind,label,...(kind==='fake'?{persona,prices:{inputPerMTok:0,outputPerMTok:0}}:{})});
try{
  await engine.init();
  const primary=await add('manual','Codex terminal (MCP)'), checker=await add('fake','Simulated reviewer','sim-checker'),backup=await add('fake','Simulated backup','sim-builder');
  const approvedCheck={request,command:source.acceptance.command,filesDigest:source.baselineDigest};
  const drafted=await engine.createJob(PERSON,{projectId:'static-project-repair',project,approvedCheck,builder:primary.id,checker:checker.id,
    backups:[backup.id],autoContinue:true,caps:{maxCostUsd:0,maxCalls:4,maxRepairRounds:1,maxMinutes:15}});
  const id=drafted.job.id;await engine.consent(PERSON,id,{cardDigest:drafted.card.digest,expectedRevision:drafted.job.revision});await quiet(engine);
  const job=engine.state.jobs[id],attemptId=job.inflight;
  const {directory}=disk.prepare({jobId:id,attemptId,files:original,writablePaths:profile.editableFiles});
  atomicNativeSave(directory,profile.editableFiles,{path:'index.js',content:partial['index.js']},()=>engine.terminalTask(id,attemptId,'codex'));
  await engine.receiveFilesystemInterruption(PERSON,id,{attemptId,expectedRevision:job.revision,kind:'worker_lost',source:'controlled_worker_interruption',
    reconcileAndCapture:()=>disk.fenceAndCapture({jobId:id,attemptId,reconcile:async()=>({writerStopped:true,commandsSettled:true,writesSettled:true})})});
  await quiet(engine);
  assert.ok(received,JSON.stringify({failed:job.failedApproaches,status:job.status,blocked:job.blocked}));assert.equal(simulatedDispatches,1);
  assert.equal(job.checkRuns.at(-1)?.status,'passed',JSON.stringify({failed:job.failedApproaches,blocked:job.blocked}));
  assert.equal(job.blocked.reason,'no_independent_reviewer');assert.equal(job.acceptance,null);
  const receipt=await engine.receipt(id),checkpoint=engine.checkpoint(id);
  assert((await verifyReceipt(receipt,checkpoint)).ok);
  const state=await store.load(),originalStateHash=digest(canonical(state));
  for(const j of Object.values(state.jobs))for(const at of j.attempts)delete at.callbackToken;
  const checkedFiles=job.artifactSnapshots[job.candidates.at(-1).version];
  assert.equal(canonical(checkedFiles),canonical(final));
  const archive=siteZip(checkedFiles);
  const write=(name,value)=>fs.writeFile(path.join(output,name),typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');
  await Promise.all([write('state.json',state),write('receipt.json',receipt),write('checkpoint.json',checkpoint),write('checked-output.zip',archive),
    write('original.json',original),write('partial.json',partial),write('final.json',final),write('trusted-test-output.json',job.checkRuns.at(-1).execution)]);
  await write('identity.json',{format:'spiralmesh.offline-source-replay.v1',case:'Controlled generic feature-flag fixture. All worker actions scripted. Not the rc live trial.',
    jobId:id,request,status:job.status,independentVerdict:null,simulatedDispatches,liveProviderCalls:0,anchor:receipt.anchor,
    dispatchCounters:job.counters,receiptDigest:receipt.payloadDigest,archiveSha256:digest(archive),originalStateCanonicalSha256:originalStateHash,
    portableStateCanonicalSha256:digest(canonical(state)),sanitization:'Removed all settled callback bearer fields before distribution. Portable state is a distinct representation.'});
  console.log(JSON.stringify({jobId:id,events:receipt.anchor.count,simulatedDispatches,liveProviderCalls:0,protectedResult:'passed',independentReview:'held'}));
}finally{await fs.rm(dir,{recursive:true,force:true});}

