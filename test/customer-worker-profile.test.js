import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buildSpec,reviewSpec,installedManifest,cleanProfile,cleanProfileDigest} from '../src/worker-profile.js';
import {isPinnedLocalOllama} from '../src/adapters/local-project.js';
import {prepareCustomerModels} from '../src/setup-worker-models.js';
import {createRecoverySetupActions} from '../src/recovery-setup-actions.js';
import {setup,PERSON,CRITERIA,CHECKS,fakes} from './job_helpers.js';

const sha=b=>createHash('sha256').update(b).digest('hex');
test('customer profile binds local runtime, public manifest, raw builder weights and released instructions',()=>{
  const q={format:'spiralmesh.local-ollama.v1',model:buildSpec.model,digest:buildSpec.digest,weightDigest:buildSpec.weight,
    runtimeId:'a'.repeat(64),transport:'installed-ollama',tools:true,profileId:cleanProfile.id,profileDigest:cleanProfileDigest};
  const c={kind:'ollama',baseUrl:'http://127.0.0.1:11434',model:q.model,pin:{digest:q.digest},localQualification:q};
  assert.ok(isPinnedLocalOllama(c));
  for(const forged of [{weightDigest:'b'.repeat(64)},{transport:'docker-network-none'},{profileDigest:'c'.repeat(64)},{profileId:'other'}])
    assert.equal(isPinnedLocalOllama({...c,localQualification:{...q,...forged}}),false);
  assert.equal(isPinnedLocalOllama({...c,baseUrl:'https://example.org'}),false);
});

test('customer setup pulls only missing pinned models; an occupied or changed tag stops setup',async()=>{
  const calls=[];
  const deps={attestLocal:async()=>{},graniteBlob:async()=>true,tags:async()=>[{name:reviewSpec.model,digest:reviewSpec.digest}],
    checkRegistry:async s=>calls.push(['check',s.model]),pull:async s=>calls.push(['pull',s.model]),
    qualify:async({connection:c})=>{calls.push(['verify',c.model]);return{digest:c.pin.digest,weightDigest:(c.model===buildSpec.model?buildSpec:reviewSpec).weight,transport:'installed-ollama'};}};
  await prepareCustomerModels(deps);
  assert.deepEqual(calls,[['check',buildSpec.model],['pull',buildSpec.model],['verify',buildSpec.model],['verify',reviewSpec.model]]);
  calls.length=0;
  await assert.rejects(prepareCustomerModels({...deps,tags:async()=>[{name:buildSpec.model,digest:'different'}]}),/preserved/);
  assert.deepEqual(calls,[]);
  await assert.rejects(prepareCustomerModels({...deps,checkRegistry:async()=>{throw new Error('digest mismatch');}}));
  assert.deepEqual(calls,[]);
});

test('customer setup rejects caller models, executable URLs and missing consent',async()=>{
  let ran=false;const setup=createRecoverySetupActions({models:async()=>{ran=true;},client:async()=>{ran=true;}});
  for(const action of ['models','client']){
    for(const body of [{confirmed:false},{confirmed:true,url:'https://example.org'},{confirmed:true,model:'unverified'}])
      assert.equal((await setup(action,body)).__status,400);
  }
  assert.equal(ran,false);
});

test('failed builder verification blocks readiness and supplies a repair for the existing pinned tag',async()=>{
  for(const failure of [async()=>{throw Error('raw weight mismatch');},async()=>({digest:buildSpec.digest,weightDigest:'bad',transport:'installed-ollama'})]){
    const {deps,events,installed}=setupFixture();
    const attempt=prepareCustomerModels({...deps,qualify:failure});
    await assert.rejects(attempt,/ollama pull gemma4:26b-a4b-it-q4_K_M/);
    assert.equal(installed.get(buildSpec.model),buildSpec.digest);
    assert.deepEqual(events,[]);
  }
});

function setupFixture() {
  const installed=new Map([[buildSpec.model,buildSpec.digest]]);
  const events=[];
  let cached=false;
  const deps={
    attestLocal:async()=>{},
    tags:async()=>Array.from(installed,([name,digest])=>({name,digest})),
    graniteBlob:async()=>cached,
    checkRegistry:async spec=>events.push(['registry',spec.model,spec.digest]),
    pull:async spec=>{events.push(['pull',spec.model]);installed.set(spec.model,spec.digest);cached=true;},
    createLocal:async body=>{events.push(['create',body]);installed.set(body.model,reviewSpec.digest);return{status:'success'};},
    qualify:async({connection})=>{
      const spec=connection.model===buildSpec.model?buildSpec:reviewSpec;
      assert.equal(installed.get(spec.model),spec.digest);
      events.push(['verify',spec.model]);
      return{digest:spec.digest,weightDigest:spec.weight,transport:'installed-ollama'};
    }
  };
  return{deps,events,installed,setCached:()=>{cached=true;}};
}
test('a builder with a previously verified tag cannot start a new job after its raw weight fails recheck',async()=>{
  let healthy=true;
  const worker={listModels:async()=>({models:[{id:buildSpec.model,digest:buildSpec.digest}]}),
    qualify:async()=>{
      if(!healthy)throw Error('raw weight verification failed');
      return{format:'spiralmesh.local-ollama.v1',model:buildSpec.model,digest:buildSpec.digest,weightDigest:buildSpec.weight,
        runtimeId:'a'.repeat(64),transport:'installed-ollama',tools:true,profileId:cleanProfile.id,profileDigest:cleanProfileDigest};
    }};
  const {engine}=setup({workers:{ollama:worker}}),{c}=await fakes(engine);
  const builder=await engine.addConnection(PERSON,{kind:'ollama',model:buildSpec.model,baseUrl:'http://127.0.0.1:11434',capabilities:['build']});
  assert.equal((await engine.testConnection(PERSON,builder.id)).qualifiedLocal,true);
  healthy=false;
  assert.equal((await engine.testConnection(PERSON,builder.id)).qualifiedLocal,false);
  await assert.rejects(engine.createJob(PERSON,{builder:builder.id,checker:c.id,goal:'Return matching projects',criteria:CRITERIA,checks:CHECKS}),{code:'ROUTE_NOT_BOUNDED'});
});
// The gpt-oss reviewer is a registry model: setup checks its pinned published manifest and pulls it like the
// builder. Nothing is imported or created. (The Granite import tests these replace are kept in the lead root.)
test('empty reviewer cache pulls only the pinned published reviewer manifest; nothing is imported or created',async()=>{
  const {deps,events}=setupFixture();
  await prepareCustomerModels(deps);
  assert.deepEqual(events,[
    ['verify',buildSpec.model],['registry',reviewSpec.model,reviewSpec.digest],['pull',reviewSpec.model],['verify',reviewSpec.model]
  ]);
  events.length=0;
  await prepareCustomerModels(deps);
  assert.deepEqual(events,[['verify',buildSpec.model],['verify',reviewSpec.model]]);
});
test('an occupied or changed reviewer tag is preserved and stops setup before any pull',async()=>{
  const {deps,events,installed}=setupFixture();
  installed.set(reviewSpec.model,'a'.repeat(64));
  await assert.rejects(prepareCustomerModels(deps),/conflict/);
  assert.equal(installed.get(reviewSpec.model),'a'.repeat(64));
  assert.deepEqual(events,[['verify',buildSpec.model]]);
});
test('a failed or changed reviewer download stops setup before verification; a retry completes it',async()=>{
  const {deps,events}=setupFixture();
  await assert.rejects(prepareCustomerModels({...deps,pull:async()=>{throw Error('interrupted');}}));
  assert.equal(events.some(e=>e[0]==='verify' && e[1]===reviewSpec.model),false);
  events.length=0;
  await assert.rejects(prepareCustomerModels({...deps,checkRegistry:async()=>{throw Error('The published model differs from this release.');}}));
  assert.equal(events.some(e=>e[0]==='pull'),false);
  events.length=0;
  await prepareCustomerModels(deps);
  assert.deepEqual(events.map(e=>e[0]),['verify','registry','pull','verify']);
  assert.equal(events.some(e=>e[0]==='create'),false);
});
test('the signed service must report the pinned layer and byte limit for each download',async()=>{
  for(const [digest,bytes,total,expected] of [['sha256:fixture',32,32,true],['sha256:other',32,32,false],['sha256:fixture',33,32,false],['sha256:fixture',32,64,false]]){
    const {deps,events}=setupFixture();
    const simulated={...deps,checkRegistry:async()=>new Map([['sha256:fixture',32]]),pull:async(spec,progress)=>{
      progress({model:spec.model,digest,layerBytes:bytes,layerTotal:total});await deps.pull(spec);
    }};
    if(expected){await prepareCustomerModels(simulated);assert.equal(events.some(e=>e[0]==='pull' && e[1]===reviewSpec.model),true);}
    else{await assert.rejects(prepareCustomerModels(simulated),/outside the pinned/);assert.deepEqual(events,[['verify',buildSpec.model]]);}
  }
});

test('both OCI tag forms verify configuration bytes and preserve layer order',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sm-profile-fixture-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const owner=path.join(root,'manifests','registry'),blobs=path.join(root,'blobs');
  await fs.mkdir(owner,{recursive:true});await fs.mkdir(blobs);
  const cfg=Buffer.from('{"fake":1}'),tpl=Buffer.from('template');
  const desc=(bytes,mediaType)=>({digest:'sha256:'+sha(bytes),size:bytes.length,mediaType});
  const conf=desc(cfg,'config'),template=desc(tpl,'template'),model={digest:'sha256:'+'c'.repeat(64),size:123,mediaType:'model'};
  for(const bytes of [cfg,tpl])await fs.writeFile(path.join(blobs,'sha256-'+sha(bytes)),bytes);
  const manifest={schemaVersion:2,config:conf,layers:[model,template]},raw=Buffer.from(JSON.stringify(manifest)),digest=sha(raw);
  const spec={digest,weight:'c'.repeat(64),segments:['registry','tag']},file=path.join(owner,'tag');
  await fs.writeFile(file,raw);assert.deepEqual(await installedManifest(spec,root),manifest);
  const ref=desc(raw,'application/vnd.docker.distribution.manifest.v2+json');
  await fs.writeFile(path.join(blobs,'sha256-'+digest),raw);
  await fs.writeFile(file,JSON.stringify({...manifest,layers:[model,template,ref]}));assert.deepEqual(await installedManifest(spec,root),manifest);
  await fs.writeFile(file,JSON.stringify({...manifest,layers:[template,model,ref]}));await assert.rejects(installedManifest(spec,root),/configuration/);
  await fs.writeFile(file,raw);await fs.writeFile(path.join(blobs,'sha256-'+sha(tpl)),Buffer.from('TEMPLATE'));
  await assert.rejects(installedManifest(spec,root),/checksum/);
});
