import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {consentAndStart,createApp} from '../src/server.js';
import * as route from '../src/customer-native-route.js';

// SPIRALMESH no longer starts Codex or uses a ChatGPT sign-in (plan 2, Phase 1). A job card an earlier release made for
// Codex on a ChatGPT plan may still sit in a saved store: it can never start, and it is refused before anything is
// checked, prepared, consented or launched.
const codexRemoved='SPIRALMESH no longer starts Codex. This job\'s card names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.';
const codexCard=()=>({policy:'rc-native-local-v1',controlledInterruption:false,primaryModel:'gpt-5.6-sol',primaryProvider:'openai_chatgpt_plan',
  primary:'c1',backup:'c2',reviewer:'c3',maxNativeAttempts:1,maxLocalGenerations:6,maxRepairRounds:1,maxMinutes:30,maxApiUsd:0});
// A draft from the earliest releases, before a card named its first AI's provider and model: Codex was the only first AI then
// (beta.10 phase 1 review).
const earliestCard=()=>({policy:'rc-native-local-v1',primary:'c1',backup:'c2',reviewer:'c3'});

async function open(t) {
  const dataDir=await mkdtemp(path.join(tmpdir(),'spiralmesh-release-check-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const app=await createApp({projectWorkspace:true,dataDir,log:()=>{}});
  t.after(()=>app.close());
  const info=await app.listen(0);
  const origin='http://127.0.0.1:'+info.port;
  const cookie=(await fetch(info.launchUrl,{redirect:'manual'})).headers.get('set-cookie').split(';')[0];
  const post=async(url,body)=>{
    const res=await fetch(origin+url,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie,
      'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  return {app,post};
}

test('only the two names that identify the removed route on earlier cards and receipts remain',()=>{
  assert.deepEqual(Object.keys(route).sort(),['nativePlanModel','nativePlanProvider']);
  assert.deepEqual([route.nativePlanModel,route.nativePlanProvider],['gpt-5.6-sol','openai_chatgpt_plan']);
});

test('a saved card that names Codex cannot start: Agree and start and Start are refused with CODEX_ROUTE_REMOVED and change nothing',async t=>{
  const {app,post}=await open(t);
  for(const [id,card] of [['codex',codexCard()],['earliest',earliestCard()]]){
    app.engine.state.jobs[id]={id,status:'draft',revision:2,attempts:[],events:[],recoveryTrial:card};
    const before=JSON.stringify(app.engine.state.jobs[id]);
    for(const [url,body] of [
      ['/api/jobs/'+id+'/consent',{startNative:true,cardDigest:'card',expectedRevision:2}],
      ['/api/jobs/'+id+'/consent',{cardDigest:'card',expectedRevision:2}],
      ['/api/jobs/'+id+'/native-recovery',{controlledInterruption:false,expectedRevision:2,attemptId:'attempt'}],
    ]) assert.deepEqual(await post(url,body),{status:409,body:{error:'CODEX_ROUTE_REMOVED',detail:codexRemoved}},url+' '+JSON.stringify(body));
    assert.equal(JSON.stringify(app.engine.state.jobs[id]),before);
  }
});

test('Agree and start refuses such a card whoever calls it, before it records any consent or asks for a Start',async()=>{
  for(const card of [codexCard(),earliestCard()]){
    const job={id:'rc',status:'draft',revision:1,attempts:[],recoveryTrial:card};
    const calls=[];
    const engine={state:{jobs:{rc:job}},consent:async()=>{calls.push('consent');job.status='running';return job;},view:()=>job};
    const service={start:async()=>{calls.push('start');return {started:true};}};
    for(const body of [{startNative:true},{}])
      assert.deepEqual(await consentAndStart(engine,service,'person','rc',body),{__status:409,payload:{error:'CODEX_ROUTE_REMOVED',detail:codexRemoved}},JSON.stringify(card));
    assert.deepEqual(calls,[],JSON.stringify(card));
    assert.equal(job.status,'draft');
  }
});

test('the Codex sign-in and Codex install setup actions have no route, so a request for either starts nothing',async t=>{
  const {app,post}=await open(t);
  for(const action of ['signin','client'])
    assert.deepEqual(await post('/api/source-recovery/setup/'+action,{confirmed:true}),{status:404,body:{error:'NOT_FOUND'}},action);
  assert.equal(Object.keys(app.engine.state.jobs).length,0);
});
