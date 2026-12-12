import assert from 'node:assert/strict';
import test from 'node:test';
import { recordedReviewerSpec,gemmaReviewer } from '../src/worker-profile.js';
import { CHECKS, CRITERIA, PERSON, fakes, setup } from './job_helpers.js';

for(const model of [recordedReviewerSpec('hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q8_0-GGUF:latest'),gemmaReviewer])
test(model.model+' preserves its earlier attestation on receipt export but cannot start another job',async () => {
  const {engine,store}=setup();
  const {b,c}=await fakes(engine);
  const spec={builder:b.id,checker:c.id,goal:'Return the matching projects',criteria:CRITERIA,checks:CHECKS};
  const {job}=await engine.createJob(PERSON,spec);
  const architecture=model===gemmaReviewer?{architecture:'gemma4',contextLength:262144,renderer:'gemma4-large',parser:'gemma4'}:
    {architecture:'llama',contextLength:131072};
  const priceSource='Locally installed Ollama process and weights verified. This project route uses no model API billing.';
  // Model the stored connection that produced an earlier, still-open job.
  const connection=engine.state.connections[c.id];
  Object.assign(connection,{
    kind:'ollama',simulated:false,baseUrl:'http://127.0.0.1:11434',model:model.model,pin:{digest:model.digest},
    costBound:'qualified_local',priceSource,capabilities:['review'],prices:{inMicrosPerMTok:0,outMicrosPerMTok:0},
    localQualification:{format:'spiralmesh.local-review.v1',model:model.model,digest:model.digest,weightDigest:model.weight,
      ...architecture,transport:'installed-ollama',runtimeId:'1'.repeat(64)}
  });
  await store.save(engine.state);
  let listing='matching';
  const worker={
    listModels:async()=>{
      if(listing==='offline')throw Error('local service unavailable');
      return{models:[{id:model.model,digest:listing==='matching'?model.digest:'c'.repeat(64)}]};
    },
    qualify:async()=>{throw Error('retired model');}
  };
  const fresh=setup({store,workers:{ollama:worker}}).engine;
  await fresh.init();
  const prior=await fresh.receipt(job.id);
  const original=prior.connections.find(row=>row.id===c.id);
  assert.equal(original.qualifiedLocal,true);
  assert.equal(original.qualifiedProjectReviewer,true);
  assert.equal(original.costBound,'qualified_local');
  assert.equal(original.priceSource,priceSource);
  const live=fresh.listConnections().find(row=>row.id===c.id);
  assert.equal(live.qualifiedLocal,false);
  assert.equal(live.qualifiedProjectReviewer,undefined);
  await assert.rejects(fresh.createJob(PERSON,spec),{code:'ROUTE_NOT_BOUNDED'});
  for(listing of ['matching','changed','offline']){
    const check=await fresh.testConnection(PERSON,c.id);
    if(listing==='offline')assert.equal(check.ok,false);
    else{
      assert.equal(check.qualifiedLocal,false);
      assert.equal(check.changed,listing==='changed');
    }
    assert.deepEqual(await fresh.receipt(job.id),prior);
    const reloaded=setup({store}).engine;
    await reloaded.init();
    assert.deepEqual(await reloaded.receipt(job.id),prior);
    await assert.rejects(reloaded.createJob(PERSON,spec),{code:'ROUTE_NOT_BOUNDED'});
  }

  fresh.state.connections[c.id].localQualification.weightDigest='0'.repeat(64);
  await store.save(fresh.state);
  const altered=setup({store}).engine;
  await altered.init();
  const invalid=(await altered.receipt(job.id)).connections.find(row=>row.id===c.id);
  assert.equal(invalid.qualifiedLocal,false);
  assert.equal(invalid.qualifiedProjectReviewer,undefined);
  assert.equal(invalid.costBound,'unknown');
});
