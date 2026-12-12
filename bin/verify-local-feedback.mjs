// Controlled local qualification. The second target comes from a protected fixture's
// measured count, which the project check reports only after the timeout is correct.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {openLocal} from './controlled-service.mjs';

const [flag,outputDir]=process.argv.slice(2);
if (flag!=='--repair-feedback' || !outputDir || !/^[a-f0-9]{64}$/.test(process.env.SPIRALMESH_OFFLINE_OLLAMA ?? '')) {
  throw Error('Use --repair-feedback NEW_OUTPUT_DIRECTORY with the existing network-none Ollama container selected.');
}
const out=path.resolve(outputDir);
await mkdir(out,{recursive:false});
const store=await mkdtemp(path.join(tmpdir(),'spiralmesh-feedback-witness-'));
const json=(x)=>JSON.stringify(x,null,2)+'\n';
const hash=(x)=>createHash('sha256').update(x).digest('hex');
const save=(name,body)=>writeFile(path.join(out,name),json(body),{flag:'wx'});
const request='Set timeout to 60 first. Run the project check to measure the required workshop round count. Apply that reported max_rounds and keep all other fields.';
const rounds=['welcome','inventory','design','build','check','teach','reflect'];
const fixtureCheck=`import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const policy=JSON.parse(readFileSync('spiralmesh-project.json','utf8'));
const {timeout,max_rounds,...rest}=JSON.parse(readFileSync(policy.editableFile,'utf8'));
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,sort(value[k])]));
  return value;
}
const hash=createHash('sha256').update(JSON.stringify(sort(rest))).digest('hex');
if (hash!=='87f80764786a88a5a08f3fc8b8afb4f1f666d7891e88ab05b65b145999d15591') {
  console.log('FAIL: restore the protected workshop fields.'); process.exitCode=1;
} else if (timeout!==60) {
  console.log('FAIL first check: set timeout to 60. Preserve max_rounds until the measurement runs.'); process.exitCode=1;
} else {
  const n=JSON.parse(readFileSync('workshop-rounds.json','utf8')).length;
  console.log('MEASURED required max_rounds = '+n+'; current max_rounds = '+max_rounds+'. Keep timeout = 60.');
  if (max_rounds!==n) process.exitCode=1;
}
`;
const start=performance.now();
let service,route;
try {
  service=await openLocal(store,undefined,['--workspace'],true);
  const {files}=await service.json('/api/project-examples/workshop-recovery');
  const policy=JSON.parse(files['spiralmesh-project.json']);
  policy.changes=[{request,examples:['The first edit sets timeout to 60 with the original round count.',
    'The checker then reports the required count from the workshop schedule. Use the measured value on the repair.',
    'Only timeout and max_rounds may change.'],args:[]}];
  files['spiralmesh-project.json']=json(policy);
  files['workshop-rounds.json']=json(rounds);
  files['check-project.mjs']=fixtureCheck;
  const project={files,request};
  const approvedCheck=await service.json('/api/project-check-preview',project);
  const add=await service.json('/api/connections',{kind:'ollama',label:'Offline installed Ollama builder',
    model:'article11:3.0',baseUrl:'http://127.0.0.1:11434',capabilities:['build'],maxOutputTokens:1536,timeoutMs:240000});
  const pin=await service.json('/api/connections/'+add.id+'/test',{});
  const state=await service.json('/api/state');
  assert.ok(pin.qualifiedLocal && state.connections.find(c=>c.id===add.id)?.qualifiedProjectBuilder);
  const checker=state.connections.find(c=>c.label==='Stand-in checker');
  const initial=await service.json('/api/jobs',{projectId:'static-project-repair',project,approvedCheck,builder:add.id,
    checker:checker.id,backups:[],autoContinue:false,strictTotalSpend:true,caps:{maxMinutes:15,maxCostUsd:0,maxCalls:5,maxRepairRounds:1}});
  route='/api/jobs/'+initial.job.id;
  await save('approved-project.json',project);
  await save('approved-check.json',approvedCheck);
  await save('baseline.json',initial.job.baselineRun);
  assert.equal(initial.job.baselineRun.status,'failed');
  assert.ok(!initial.job.baselineRun.stdout.includes('MEASURED required'));
  await service.json(route+'/consent',{cardDigest:initial.card.digest,expectedRevision:initial.job.revision});
  const until=Date.now()+360_000;
  let view;
  do {
    view=await service.json(route);
    if (['paused','needs_decision','complete','stopped','unresolved'].includes(view.status)) break;
    await wait(300);
  } while (Date.now()<until);
  const receipt=await service.json(route+'/receipt');
  const checkpoint=await service.json(route+'/checkpoint');
  await save('receipt.json',receipt);
  await save('checkpoint.json',checkpoint);
  const verified=await service.json('/api/verify',{receipt,checkpoint});
  await save('verification.json',verified);
  assert.ok(verified.ok && verified.anchored);
  const builder=receipt.attempts.find(a=>a.connectionId===add.id);
  assert.ok(builder && !builder.simulated);
  assert.equal(builder.localTrace?.transport,'docker-network-none');
  assert.equal(builder.localTrace?.calls,4);
  assert.deepEqual(builder.localChecks.map(x=>x.status),['failed','passed']);
  const [failed,passed]=builder.localChecks;
  assert.equal(failed.exitCode,1);assert.equal(passed.exitCode,0);
  assert.ok(failed.stdout.includes('MEASURED required max_rounds = '+rounds.length+'; current max_rounds = 4'));
  assert.ok(passed.stdout.includes('current max_rounds = '+rounds.length));
  assert.notEqual(failed.candidateHash,passed.candidateHash);
  const candidate=receipt.candidates.at(-1);
  assert.equal(hash(candidate.content),passed.candidateHash);
  assert.equal(receipt.checkRuns.at(-1).status,'passed');
  assert.equal(JSON.parse(candidate.content).max_rounds,rounds.length);
  assert.equal(receipt.costs.repairRounds,1);
  assert.equal(receipt.costs.calls,5);
  assert.equal(receipt.job.status,'needs_decision');
  assert.ok(!receipt.reviews.some(r=>r.countsAsIndependent));
  const firstCandidate=files[policy.editableFile].replace('"timeout": 180','"timeout": 60');
  assert.equal(hash(firstCandidate),failed.candidateHash);
  await writeFile(path.join(out,'first-checked-draft.json'),firstCandidate,{flag:'wx'});
  await writeFile(path.join(out,'final-checked-draft.json'),candidate.content,{flag:'wx'});
  await save('draft-provenance.json',{first:'Reconstructed from original project bytes with timeout set to 60. Compared byte digest to the first measured check.',final:'Saved candidate from the job receipt.',firstSha256:failed.candidateHash,finalSha256:passed.candidateHash});
  const summary={status:'passed',kind:'controlled sequential project-check fixture',realModel:pin.pinned,calls:4,
    checker:'stand-in reviewer',independentReview:'pending',inputCheck:initial.job.baselineRun.status,
    ownFailedCheck:failed.stdout,successfulRepairCheck:passed.stdout,firstDraftSha256:failed.candidateHash,
    checkedDraftSha256:passed.candidateHash,rootCeiling:{slots:5,repairRounds:1,apiUsd:0},elapsedSeconds:Math.round((performance.now()-start)/1000)};
  await save('result.json',summary);console.log(json(summary));
} catch(error) {
  try { if(service && route) await save('incomplete-receipt.json',await service.json(route+'/receipt')); } catch {}
  await save('incomplete.json',{result:'incomplete',error:error.message});throw error;
} finally {if(service) await service.close();}
