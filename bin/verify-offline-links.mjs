import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openLocal } from './controlled-service.mjs';
import { siteZip } from '../src/site-zip.js';
const [folder,outArg]=process.argv.slice(2);
if(!folder) throw Error('Usage: node bin/verify-offline-links.mjs INPUT_HTML_FOLDER [NEW_RESULTS_FOLDER]');
const files=Object.fromEntries(await Promise.all((await readdir(folder)).sort().map(async name=>[name,await readFile(path.join(folder,name),'utf8')])));
const out=outArg?path.resolve(outArg):await mkdtemp(path.join(tmpdir(),'spiralmesh-link-evidence-'));await mkdir(out,{recursive:true});assert.deepEqual(await readdir(out),[]);
const temp=await realpath(tmpdir()), dataDir=await mkdtemp(path.join(temp,'spiralmesh-fork-proof-'));
const sha=s=>createHash('sha256').update(s).digest('hex');
const write=(file,bytes)=>writeFile(path.join(out,file),bytes,{flag:'wx'});
const json=v=>JSON.stringify(v,null,2)+'\n';
let app;
try {
  app=await openLocal(dataDir,undefined,['--workspace','--demo']);
  const state=await app.json('/api/state'), options=await app.json('/api/project-options');
  assert.ok(state.offlineOnly);
  function worker(label) {const c=state.connections.find(c=>c.label===label);assert.ok(c.simulated);return c.id;}
  const spec={projectId:'static-project-repair',project:{files,request:options.offlineLinkRequest},
    builder:worker('Stand-in builder'),checker:worker('Stand-in checker that goes offline'),backups:[worker('Stand-in backup')],
    autoContinue:true,caps:{maxCostUsd:0,maxCalls:4,maxRepairRounds:2,maxMinutes:3}};
  const {job,card}=await app.json('/api/jobs',spec), route='/api/jobs/'+job.id;
  assert.equal(job.status,'draft');assert.equal(job.baselineRun.status,'failed');
  await write('consent-card.json',json(card));
  await app.json(route+'/consent',{cardDigest:card.digest,expectedRevision:job.revision});
  let current;
  const limit=Date.now()+45000;
  do {current=await app.json(route);if(current.status!=='running') break;await sleep(50);} while(Date.now()<limit);
  assert.equal(current.status,'complete',JSON.stringify(current.blocked));
  async function outcome(){
    const receipt=Buffer.from(await (await app.request(route+'/receipt')).arrayBuffer()), parsed=JSON.parse(receipt);
    const checkpoint=await app.json(route+'/checkpoint');
    const verification=await app.json('/api/verify',{receipt:parsed,checkpoint});
    assert.ok(verification.ok && verification.anchored,JSON.stringify(verification));
    const zip=Buffer.from(await (await app.request(route+'/artifacts/'+parsed.acceptance.version+'/download')).arrayBuffer());
    return {receipt,parsed,zip,checkpoint,verification};
  }
  const original=await outcome();
  const firstPid=app.pid;
  await app.close();app=null;app=await openLocal(dataDir,undefined,['--workspace','--demo']);
  assert.notEqual(app.pid,firstPid);
  const next=await outcome(), extra=(await app.json('/api/state')).standInCallsThisProcess;
  assert.deepEqual(next.receipt,original.receipt);assert.deepEqual(next.zip,original.zip);
  assert.deepEqual(next.checkpoint,original.checkpoint);assert.equal(extra,0);
  const r=next.parsed;
  assert.equal(r.acceptance.exception,false);assert.equal(r.handoffs.length,1);
  const final=r.checkRuns.find(v=>v.id===r.acceptance.checkRunId);
  assert.equal(final.status,'passed');assert.equal(final.execution.exitCode,0);
  const patch=r.candidates.find(v=>v.hash===r.acceptance.candidateHash);
  const result={...files,'index.html':patch.content};
  assert.deepEqual(siteZip(result),next.zip);
  assert.equal(r.billing.usageEstimateUsd,'0.000000');assert.ok(r.attempts.every(a=>a.simulated));
  assert.equal(r.job.id,r.job.rootId);
  for(const [sub,contents] of Object.entries({original:files,finished:result})){
    await mkdir(path.join(out,sub));
    for(const [name,body] of Object.entries(contents)) await write(sub+'/'+name,body);
  }
  await write('receipt.json',next.receipt);await write('checkpoint.json',json(next.checkpoint));
  await write('finished-project.zip',next.zip);await write('baseline-checks.json',json(r.baselineRun));await write('final-checks.json',json(final));
  await write('source.patch.json',json(patch.patch));
  const summary={status:'PASS',version:state.product.version,profile:r.job.project.profile,originalFiles:r.job.project.files,
    finalFiles:final.execution.fileHashes,changedFiles:Object.keys(files).filter(n=>files[n]!==result[n]),selectedChange:r.job.goal,
    jobId:job.id,sameRootId:r.job.rootId,attempts:r.attempts.map(a=>({label:a.connectionLabel,role:a.role,state:a.state,simulated:a.simulated})),
    standInCalls:r.costs.calls,providerCalls:0,handoffs:r.handoffs.length,newCallsAfterRestart:extra,modelCostUsd:'0.00',
    receiptSha256:sha(next.receipt),projectZipSha256:sha(next.zip),checkpoint:next.checkpoint,localVerification:next.verification,
    checkProcess:'Trusted parse5 document parse and file-URL resolution. Imported project scripts did not run.',node:process.version,platform:process.platform};
  await write('summary.json',json(summary));
  console.log('PASS: one offline link job, one checker handoff, original/final checks, unchanged companions, identical checked ZIP and receipt after a separate-process restart.');
} finally {
  if(app)await app.close();
  const target=await realpath(dataDir);assert.equal(path.dirname(target),temp);assert.match(path.basename(target),/^spiralmesh-fork-proof-/);
  await rm(target,{recursive:true});
}

