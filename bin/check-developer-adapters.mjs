// Offline witness. Both HTTP endpoints listen on this computer. Never loads stored credentials.
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { JobEngine,verifyReceipt } from '../src/jobs.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS } from '../src/developer-project.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { anthropic,openaiCompat } from '../src/adapters/models.js';
import { siteZip } from '../src/site-zip.js';
import { sha256Hex } from '../src/canon.js';
import { fixturePrice } from '../test/job_helpers.js';
import { startFakeServer } from '../test/fake_servers.js';

const out=process.argv[2] ? path.resolve(process.argv[2]) : await mkdtemp(path.join(os.tmpdir(),'spiralmesh-adapter-witness-'));
await mkdir(out,{recursive:true});
const writeJson=(dir,name,data)=>writeFile(path.join(dir,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const indexes=[];
for(const variant of ['seed','tool']){
  const variantDir=path.join(out,variant);
  await mkdir(variantDir); // refuse to overwrite a prior verified record
  const projectFiles=Object.fromEntries(await Promise.all(DEVELOPER_FILES.map(async f=>[f,await readFile(new URL('../examples/developer-'+variant+'-library/'+f,import.meta.url),'utf8')])));
  const request=DEVELOPER_REQUESTS[variant==='seed'?0:1];
  const sonnet='claude-sonnet-5-5', gpt='gpt-5.4-mini-2026-03-17', backup='claude-haiku-5-5';
  const as=await startFakeServer('anthropic',{persona:sonnet,mode:variant==='tool'?'rate_limit':undefined});
  const osrv=await startFakeServer('openai',{persona:gpt});
  const hs=await startFakeServer('anthropic',{persona:backup});
  try {
    const sid='controlled-witness-session';
    const store=new MemoryStore();
    const vault=new MemoryVault();
    const prices={...fixturePrice('anthropic',sonnet,as.origin,2,10),
      ...fixturePrice('openai_compat',gpt,osrv.origin+'/v1',0.75,4.5),
      ...fixturePrice('anthropic',backup,hs.origin,0.5,2.5)};
    prices['anthropic:'+backup].shortPrompt={maxInputTokens:100000,inputPerMTok:0.10,outputPerMTok:0.5};
    const workers={anthropic,openai_compat:openaiCompat};
    const options={personVerifier: async token=>({ok:token===sid,personId:'controlled-fixture-owner'}),workers,store,vault,prices,syntheticTransport:true};
    const engine=new JobEngine(options);
    const connect=(kind,model,baseUrl)=>engine.addConnection(sid,{kind,model,baseUrl,label:'Controlled '+model,key:'synthetic-witness-only',maxOutputTokens:1024,timeoutMs:10000});
    const b=await connect('anthropic',sonnet,as.origin),c=await connect('openai_compat',gpt,osrv.origin+'/v1'),x=await connect('anthropic',backup,hs.origin);
    const {job,card}=await engine.createJob(sid,{projectId:'static-project-repair',project:{files:projectFiles,request},builder:b.id,checker:c.id,
      backups:[x.id],autoContinue:true,caps:{maxCostUsd:0.20,maxMinutes:5,maxCalls:4,maxRepairRounds:2}});
    const calls=()=>as.requests.length+osrv.requests.length+hs.requests.length;
    assert.equal(calls(),0);
    await engine.consent(sid,job.id,{expectedRevision:job.revision,cardDigest:card.digest});await engine.idle();
    const finished=engine.view(job.id);
    assert.equal(finished.status,'complete',JSON.stringify(finished.blocked??finished.decisions));
    assert.equal(finished.baselineRun.status,'failed');assert.equal(finished.checkRuns.at(-1).status,'passed');
    const checkpoint=engine.checkpoint(job.id),r=await engine.receipt(job.id);
    const before=calls();const reopened=new JobEngine(options);await reopened.init();
    const after=await reopened.receipt(job.id);
    assert.deepEqual(r,after);assert.equal(before,calls());assert.equal(r.trust.simulated,true);
    const verification=await verifyReceipt(after,checkpoint);assert.equal(verification.ok,true);
    const last=after.candidates.at(-1),lastRun=after.checkRuns.at(-1),files=reopened.state.jobs[job.id].artifactSnapshots[last.version];
    for(const [f,code] of Object.entries(files)) assert.equal(await sha256Hex(code),lastRun.execution.fileHashes[f]);
    assert.deepEqual(projectFiles,r.job.projectFiles);
    const control=variant==='tool'?'Messages builder rate-limited; already-approved Messages backup repairs the different scoped source and Completions checks its bytes.':'Messages builder repairs the source and Completions checks the resulting bytes.';
    await writeJson(variantDir,'receipt.json',after);await writeJson(variantDir,'checkpoint.json',checkpoint);await writeJson(variantDir,'original-failing-checks.json',r.baselineRun);await writeJson(variantDir,'current-checks.json',lastRun.execution);
    await writeJson(variantDir,'source-patch.json',last.patch);
    for(const [n,bytes] of Object.entries({'original-app.js':projectFiles['app.js'],'changed-app.js':last.content,'finished-project.zip':siteZip(files)})) await writeFile(path.join(variantDir,n),bytes,{flag:'wx'});
    const budget=r.attempts.map(a=>({attempt:a.id,model:a.modelIdentity,role:a.role,priorAttempt:a.packet.continuation?.priorAttemptId??null,
      contextUse:a.contextUse??null,outcome:a.state,inputUpperBoundTokens:a.promptBytes,maxOutputTokens:a.maxOutputTokens,
      reservedUsd:(a.reservedMicros/1e6).toFixed(6),syntheticUsage:a.usage,estimatedUsd:a.actualMicros===null?null:(a.actualMicros/1e6).toFixed(6)}));
    const details={status:'PASS',executionMode:'Local loopback fake provider transport through the production adapters; no model inference or provider charges.',
      build:version,os:process.platform,arch:process.arch,node:process.version,variant,request,control,definitionDigest:r.job.checksDigest,
      jobId:job.id,cardDigest:card.digest,version:last.version,candidateHash:last.hash,baselineDigest:r.job.project.baselineDigest,
      independentReviewScope:r.acceptance.reviewScope,chain:verification,reopenReceiptDigest:after.payloadDigest,reopenedAdditionalCalls:calls()-before,
      rootGrants:r.grants.length,verifiedFiles:lastRun.execution.fileHashes,attempts:budget,reportedSyntheticCost:r.billing,totalPaidToProvidersUsd:0};
    await writeJson(variantDir,'observations.json',details);indexes.push({variant,control,receipt:variant+'/receipt.json',checkpoint:variant+'/checkpoint.json',details:variant+'/observations.json',finished:variant+'/finished-project.zip'});
  } finally {await as.close();await osrv.close();await hs.close();}
}
await writeJson(out,'index.json',{build:version,generatedAt:new Date().toISOString(),status:'PASS',execution:'Controlled loopback protocol transport',variants:indexes});
console.log('PASS – two imported projects, two provider protocols, one bounded failover and exact reopened receipts. '+out);

