import test from 'node:test';
import assert from 'node:assert/strict';
import {consentAndStart} from '../src/server.js';

// The vehicle is a Claude Code card made with the sign-in choice, a card that Agree and start can still start. Until the beta.10
// phase 1 review round it was a card that names no first AI's provider: a Codex card from the earliest releases, which is now
// refused before any consent (the last test).
const claudeCard={policy:'rc-native-local-v1',primary:'claude',controlledInterruption:false,primaryProvider:'anthropic_subscription',
  primaryModel:'claude-sonnet-5-5',primarySignIn:'chosen_at_each_start'};
function fixture(recoveryTrial=structuredClone(claudeCard)) {
  const job={id:'rc',status:'draft',revision:3,attempts:[],recoveryTrial};
  const history=[];
  const engine={state:{jobs:{rc:job}},consent:async()=>{history.push('consent');job.status='running';return job;},view:()=>job};
  const service={start:async(sid,id,scope)=>{history.push({sid,id,...scope});return {started:true};}};
  return {job,history,engine,service};
}

test('the reviewed card starts the selected primary exactly once when it becomes ready',async()=>{
  const {job,history,engine,service}=fixture();
  setTimeout(()=>{job.inflight='selected';job.attempts.push({id:'selected',connectionId:'claude',state:'sent'});job.revision++;},15);
  assert.equal(await consentAndStart(engine,service,'person','rc',{startNative:true}),job);
  assert.deepEqual(history,['consent',{sid:'person',id:'rc',attemptId:'selected',expectedRevision:4,controlledInterruption:false}]);
});
test('ordinary consent keeps its API semantics and does not ask a native client to launch',async()=>{
  const {engine,job,history,service}=fixture();
  assert.equal(await consentAndStart(engine,service,'person','rc',{}),job);
  assert.deepEqual(history,['consent']);
});
test('controlled interruption is bound to the approved job, never selected by launch input',async()=>{
  const {engine,job,history,service}=fixture();
  job.recoveryTrial.controlledInterruption=true;
  job.inflight='selected';
  job.attempts.push({id:'selected',connectionId:'claude',state:'sent'});
  await consentAndStart(engine,service,'person','rc',{startNative:true,controlledInterruption:false});
  assert.equal(history[1].controlledInterruption,true);
});
test('stop while the first attempt is being prepared wins over automatic launch',async()=>{
  const {engine,history,job,service}=fixture();
  setTimeout(()=>{job.status='stopped';},10);
  assert.equal((await consentAndStart(engine,service,'person','rc',{startNative:true})).payload.error,'NATIVE_NOT_STARTED');
  assert.deepEqual(history,['consent']);
});
test('unsupported scope or stale consent cannot launch a client',async()=>{
  const {engine,history,job,service}=fixture();
  engine.consent=async()=>{throw Error('CONSENT_MISMATCH');};
  await assert.rejects(consentAndStart(engine,service,'person','rc',{startNative:true}),/CONSENT_MISMATCH/);
  job.recoveryTrial=null;
  assert.equal((await consentAndStart(engine,service,'person','rc',{startNative:true})).__status,409);
  assert.deepEqual(history,[]);
});
test('a card that names no first AI\'s provider, a Codex card from the earliest releases, is refused before any consent or Start',async()=>{
  const {engine,history,job,service}=fixture({policy:'rc-native-local-v1',primary:'codex',controlledInterruption:false});
  for(const body of [{startNative:true},{}])
    assert.deepEqual(await consentAndStart(engine,service,'person','rc',body),{__status:409,payload:{error:'CODEX_ROUTE_REMOVED',
      detail:'SPIRALMESH no longer starts Codex. This job\'s card names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.'}});
  assert.deepEqual([history,job.status],[[],'draft']);
});
