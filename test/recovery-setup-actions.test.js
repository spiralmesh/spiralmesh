import assert from 'node:assert/strict';
import test from 'node:test';
import {createRecoverySetupActions,runnerReference} from '../src/recovery-setup-actions.js';
import {IMAGE} from '../src/project-command.js';

test('setup requires explicit agreement to a fixed action and accepts no command, URL or profile input',async()=>{
  let calls=0;
  const setup=createRecoverySetupActions({image:async()=>{calls++;return 'verified';}});
  for(const [action,body] of [['image',{}],['image',{confirmed:false}],['other',{confirmed:true}],['image',{confirmed:true,url:'other'}]]) {
    assert.equal((await setup(action,body)).__status,400);
  }
  assert.equal(calls,0);
  assert.deepEqual(await setup('image',{confirmed:true}),{state:'checked',detail:'verified'});
  assert.equal(calls,1);
  assert.equal(runnerReference,'docker.io/library/node@'+IMAGE);
});

// SPIRALMESH no longer installs Codex or opens a sign-in for it (plan 2, Phase 1): neither is a setup action, even when a
// caller supplies one, and nothing runs.
test('the setup actions are the image, Docker Desktop and the local workers only: a Codex sign-in or install is refused',async()=>{
  let ran=0;
  const setup=createRecoverySetupActions({signin:async()=>{ran++;return 'signed in';},client:async()=>{ran++;return 'installed';},image:async()=>'verified'});
  for(const name of ['signin','client'])
    assert.deepEqual(await setup(name,{confirmed:true}),{__status:400,payload:{error:'SETUP_CONSENT',detail:'Choose the named setup action in the workspace.'}},name);
  assert.equal(ran,0);
  assert.deepEqual(await setup('image',{confirmed:true}),{state:'checked',detail:'verified'});
});

test('a setup action already in progress does not run twice, and runs again once it has ended',async()=>{
  let count=0,release;
  const setup=createRecoverySetupActions({image:()=>{count++;return new Promise(resolve=>{release=resolve;});}});
  const first=setup('image',{confirmed:true});
  assert.deepEqual(await setup('image',{confirmed:true}),{state:'pending',detail:'This setup action is already in progress.'});
  release('verified');
  assert.deepEqual(await first,{state:'checked',detail:'verified'});
  const again=setup('image',{confirmed:true});
  release('verified again');
  assert.deepEqual(await again,{state:'checked',detail:'verified again'});
  assert.equal(count,2);
});

test('failed package setup is retryable and only displays a bounded error message',async()=>{
  let count=0;
  const setup=createRecoverySetupActions({image:async()=>{if(!count++) throw Error('user-specific registry trace');return 'verified';}});
  const result=await setup('image',{confirmed:true});
  assert.equal(result.__status,409);assert.doesNotMatch(result.payload.detail,/trace/);
  assert.equal((await setup('image',{confirmed:true})).state,'checked');
});
