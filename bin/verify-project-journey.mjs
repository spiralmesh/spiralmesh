#!/usr/bin/env node
// Offline acceptance witness. Reopens the same on-disk store in a second OS process.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openLocal } from './controlled-service.mjs';
import { siteZip } from '../src/site-zip.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value,null,2)+'\n';
const temp = await realpath(tmpdir());
const {values} = parseArgs({options:{out:{type:'string'}}});
const out = values.out ? path.resolve(values.out) : await mkdtemp(path.join(temp,'spiralmesh-project-evidence-'));
await mkdir(out,{recursive:true});
assert.deepEqual(await readdir(out),[],'Choose an empty evidence folder');
const store = await mkdtemp(path.join(temp,'spiralmesh-acceptance-'));
let app;
async function waitForJob(route) {
  const expiry=Date.now()+30000;
  while (Date.now()<expiry) {
    const job=await app.json(route);
    if(job.status==='complete') return job;
    assert.equal(job.status,'running','Unexpected '+job.status+': '+JSON.stringify(job.blocked));
    await sleep(50);
  }
  throw Error('Timed out waiting for the job');
}
async function capture(route) {
  const receipt=Buffer.from(await (await app.request(route+'/receipt')).arrayBuffer());
  const data=JSON.parse(receipt);
  const checkpoint=await app.json(route+'/checkpoint');
  const verify=await app.json('/api/verify',{receipt:data,checkpoint});
  assert.ok(verify.ok && verify.anchored,JSON.stringify(verify));
  const zip=Buffer.from(await (await app.request(route+'/artifacts/'+data.acceptance.version+'/download')).arrayBuffer());
  return {receipt,data,checkpoint,zip};
}
try {
  app=await openLocal(store,undefined,['--workspace','--demo']);
  const state=await app.json('/api/state');
  assert.ok(state.offlineOnly && state.projectWorkspace);
  const id=label=>{const c=state.connections.find(c=>c.label===label);assert.ok(c?.simulated);return c.id;};
  const options=await app.json('/api/project-options');
  const routes=[];
  for (const [index,fixture] of options.examples.entries()) {
    const {files}=await app.json('/api/project-examples/'+fixture);
    const project={files,request:options.requests[index]};
    const jobSpec={projectId:'static-project-repair',project,builder:id('Stand-in builder'),
      checker:id('Stand-in checker that goes offline'),backups:[id('Stand-in backup')],autoContinue:true,
      caps:{maxCostUsd:0,maxCalls:5,maxRepairRounds:2,maxMinutes:3}};
    const initial=await app.json('/api/jobs',jobSpec);
    const route='/api/jobs/'+initial.job.id;
    assert.equal(initial.job.status,'draft');assert.equal(initial.job.baselineRun.status,'failed');
    await app.json(route+'/consent',{cardDigest:initial.card.digest,expectedRevision:initial.job.revision});
    await waitForJob(route);
    const view=await capture(route);
    const {data}=view, accepted=data.acceptance;
    assert.equal(accepted.exception,false);
    assert.equal(data.handoffs.length,1);
    assert.ok(data.handoffs[0].states.accepted);
    const run=data.checkRuns.find(c=>c.id===accepted.checkRunId);
    assert.equal(run.status,'passed');assert.equal(run.execution.exitCode,0);
    assert.equal(run.execution.definitionDigest,data.job.checksDigest);
    assert.equal(run.results.length,4);assert.ok(run.results.every(r=>r.status==='passed'));
    const patch=data.candidates.find(c=>c.hash===accepted.candidateHash);
    assert.ok(patch);
    const result={...files,'app.js':patch.content};
    assert.notEqual(files['app.js'],result['app.js']);
    for (const name of Object.keys(files)) assert.equal(sha(result[name]),run.execution.fileHashes[name],name);
    assert.deepEqual(siteZip(result),view.zip);
    assert.equal(data.billing.usageEstimateUsd,'0.000000');assert.equal(data.billing.confirmedChargeUsd,null);
    assert.ok(data.attempts.every(a=>a.simulated));
    const folder=path.join(out,fixture);
    for(const [sub,entries] of [['original',files],['finished',result]]) {
      await mkdir(path.join(folder,sub),{recursive:true});
      for(const [name,text] of Object.entries(entries)) await writeFile(path.join(folder,sub,name),text,{flag:'wx'});
    }
    for (const [name,bytes] of Object.entries({'receipt.json':view.receipt,'checkpoint.json':json(view.checkpoint),
        'finished-project.zip':view.zip,'baseline-checks.json':json(data.baselineRun),'final-checks.json':json(run),
        'app.patch.json':json(patch.patch)})) await writeFile(path.join(folder,name),bytes,{flag:'wx'});
    routes.push({route,fixture,view,folder});
  }
  const originalPid=app.pid;
  await app.close();app=null;
  app=await openLocal(store,undefined,['--workspace','--demo']);
  assert.notEqual(app.pid,originalPid);
  for(const {route,fixture,view,folder} of routes) {
    const next=await capture(route);
    assert.deepEqual(next.receipt,view.receipt);assert.deepEqual(next.checkpoint,view.checkpoint);assert.deepEqual(next.zip,view.zip);
    assert.equal((await app.json('/api/state')).standInCallsThisProcess,0);
    const summary={status:'PASS',mode:'offline stand-in workers, real HTTP/controller/process restart and isolated JS checks',
      application:state.product.version,fixture,requestedChange:view.data.job.goal,version:view.data.acceptance.version,
      checksDigest:view.data.job.checksDigest,initialFailures:view.data.baselineRun.results.filter(r=>r.status==='failed').map(r=>r.id),
      finalResults:view.data.checkRuns.at(-1).results.map(({id,status})=>({id,status})),calls:view.data.costs.calls,
      handoffs:view.data.handoffs.length,modelCalls:0,additionalCallsAfterRestart:0,receiptSha256:sha(next.receipt),
      projectZipSha256:sha(next.zip),checkpoint:next.checkpoint,platform:process.platform,architecture:process.arch,node:process.version};
    await writeFile(path.join(folder,'summary.json'),json(summary),{flag:'wx'});
    console.log('PASS '+fixture+': '+summary.initialFailures.length+' original failures, 4 current checks, 1 handoff, identical receipt and ZIP after restart.');
  }
  console.log('Offline project evidence: '+out);
} finally {
  if(app) await app.close();
  const target=await realpath(store);
  assert.equal(path.dirname(target),temp);assert.match(path.basename(target),/^spiralmesh-acceptance-/);
  await rm(target,{recursive:true});
}
