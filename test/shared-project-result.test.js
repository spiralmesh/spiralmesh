import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {openSharedProject} from '../src/shared-project.js';
import {canonical} from '../src/canon.js';

const sha=value=>createHash('sha256').update(value).digest('hex');

test('authoritative transfer, checks and owner acceptance survive restart with identical result bytes',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'sb2-accepted-'));
  const taskId='T-1234abcd', filename='checklist.md';
  const root=path.join(dir,'projects',taskId),settings=path.join(dir,'shared-project.json');
  const old='- [ ] Old decision\n', draft='- [ ] Current machine\n', result='- [x] Current machine\n';
  const files=[{id:'a',path:filename,sha256:sha(old)}], workspace='a'.repeat(32);
  const seats={claude:'seat-claude',codex:'seat-codex'};
  const config={taskId,viewAs:'codex',tokens:seats};
  const bindings={project:1},prior=sha('earlier goal'),revision=sha('current goal');
  let goal=prior,writer=seats.claude;
  const binding=rev=>sha(JSON.stringify([workspace,taskId,rev,bindings,files]));
  mkdirSync(root,{recursive:true});writeFileSync(path.join(root,filename),old);
  const putConfig=()=>writeFileSync(settings,JSON.stringify(config));
  putConfig();
  const context=async (_,client)=>({ok:true,source:{workspace,seat:seats[client],bindings},
    project:{task_id:taskId,status:'active',revision:goal},packet_sha256:sha(goal+client),
    limits:{stop:'unverified'},work:{writer,artifacts:files}});
  let app,headers;
  const start=()=>{
    app=openSharedProject(dir,context);
    app.start('http://127.0.0.1:11235');
    headers={};
    for(const [client,seed] of [['claude','a'],['codex','b']]) {
      const ticket=JSON.parse(readFileSync(path.join(dir,'shared-project',client+'.json'),'utf8'));
      headers[client]={authorization:'Bearer '+ticket.token,'x-spiralmesh-project-session':seed.repeat(32)};
    }
  };
  const open=client=>app.handle('open',headers[client],{});
  const propose=(client,text)=>app.handle('propose',headers[client],{path:filename,text});
  start();t.after(()=>{app.close();rmSync(dir,{force:true,recursive:true});});
  await open('claude');
  await propose('claude',draft);
  goal=revision;writer=seats.codex;
  config.continuation={from:'claude',to:'codex',toSeat:writer,revision,binding:binding(revision),
    path:filename,sourceSha256:sha(draft),sourceBinding:binding(prior),
    sourceHistory:{workspace,revision:prior,bindings,artifacts:files},assignment:'Use the current decision.',
    checks:[{id:'done',kind:'contains',arg:'[x] Current machine'}]};
  putConfig();
  const observed=await open('codex');
  assert.equal(observed.drafts.length,1);
  assert.equal(observed.drafts[0].text,draft);
  const {assignmentId}=observed.continuation;
  await assert.rejects(propose('claude','late prior writer'),{code:'PROJECT_CHANGED_REOPEN'});
  assert.deepEqual((await open('claude')).drafts,[]);
  await assert.rejects(propose('claude','reopened prior writer'),{code:'PROJECT_WRITER_CHANGED'});
  const accept=sha256=>app.acceptChecked({path:filename,sha256,assignmentId,revision});
  await assert.rejects(accept(sha(draft)),{code:'PROJECT_SUCCESSOR_SUBMISSION_REQUIRED'});
  await propose('codex',draft);
  await assert.rejects(accept(sha(draft)),{code:'PROJECT_CHECKS_NOT_PASSED'});
  assert.equal((await app.ownerView()).submissions[0].checks.status,'failed');
  await propose('codex',result);
  const checked=(await app.ownerView()).submissions.find(s=>s.sha256===sha(result));
  assert.equal(checked.client,'codex');assert.equal(checked.checks.status,'passed');
  goal=sha('another correction');
  await assert.rejects(accept(sha(result)),{code:'PROJECT_CHANGED_REOPEN'});goal=revision;
  const ownerChoice=await accept(sha(result));
  assert.equal(ownerChoice.text,result); assert.equal(ownerChoice.receipt.sha256,sha(result));
  assert.equal(ownerChoice.receipt.sourceSha256,sha(draft));
  assert.equal(ownerChoice.receipt.successorSession,'b'.repeat(32));
  assert.equal(ownerChoice.receipt.writerSeat,writer);
  assert.equal(readFileSync(path.join(root,filename),'utf8'),old);
  const {receiptId,...contents}=ownerChoice.receipt;
  assert.equal(receiptId,sha(canonical(contents)));
  assert.deepEqual(await accept(sha(result)),ownerChoice);
  await assert.rejects(accept(sha(draft)),{code:'PROJECT_RESULT_ALREADY_ACCEPTED'});
  app.close();start();
  assert.deepEqual((await app.ownerView()).accepted,ownerChoice);
  assert.deepEqual(await accept(sha(result)),ownerChoice);
  await open('codex');
  await assert.rejects(propose('codex','replace finished file'),{code:'PROJECT_RESULT_ALREADY_ACCEPTED'});
  config.continuation.sourceHistory.workspace='f'.repeat(32);putConfig();
  await assert.rejects(open('codex'),{code:'PROJECT_SOURCE_HISTORY_INVALID'});
  config.continuation.sourceHistory.workspace=workspace;
  config.continuation.assignment='a different assignment';putConfig();
  await assert.rejects(accept(sha(result)),{code:'PROJECT_CHANGED_REOPEN'});
  const newId=(await open('codex')).continuation.assignmentId;
  await propose('codex',result);
  app.stop();
  await assert.rejects(app.acceptChecked({path:filename,sha256:sha(result),revision,assignmentId:newId}),{code:'PROJECT_STOPPED'});
});
