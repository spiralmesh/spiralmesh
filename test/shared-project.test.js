import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSharedProject } from '../src/shared-project.js';

const sha = text=>createHash('sha256').update(text).digest('hex');
test('a bound draft follows the current project across restart, and never changes the source',async t=>{
  const dataDir=mkdtempSync(path.join(os.tmpdir(),'sb1-project-'));
  const taskId='T-11111111', file='qualification.md', original='Old checklist';
  const root=path.join(dataDir,'projects',taskId);
  mkdirSync(root,{recursive:true});
  writeFileSync(path.join(root,file),original);
  writeFileSync(path.join(dataDir,'shared-project.json'),JSON.stringify({taskId,viewAs:'codex',tokens:{codex:'test'}}));
  let reachable=true, workspace='a'.repeat(32), revision=sha('current');
  const context=async()=> {
    if (!reachable) throw Error();
    return {ok:true,source:{workspace,bindings:{project:1}},project:{revision,status:'active',task_id:taskId},
      work:{artifacts:[{id:'f',path:file,sha256:sha(original)}]},packet_sha256:sha(workspace+revision),limits:{stop:'unverified'}};
  };
  let app,auth;
  function start(){
    app=openSharedProject(dataDir,context);app.start('http://127.0.0.1:12345');
    auth={authorization:'Bearer '+JSON.parse(readFileSync(path.join(dataDir,'shared-project','codex.json'))).token,'x-spiralmesh-project-session':'a'.repeat(32)};
  }
  start();t.after(()=>{app?.close();rmSync(dataDir,{force:true,recursive:true});});
  const open=()=>app.handle('open',auth,{});
  const newText='Test on the current PC.', draft={path:file,text:newText};
  const propose=(body=draft)=>app.handle('propose',auth,body);
  await assert.rejects(()=>app.handle('open',{...auth,authorization:'other'},{}),{code:'PROJECT_SIGN_IN_REQUIRED'});
  await assert.rejects(propose(),{code:'PROJECT_OPEN_REQUIRED'});
  assert.equal((await open()).files[0].text,original);
  assert.equal(Object.hasOwn(await open(),'handoffs'),false);
  assert.deepEqual((await app.ownerView()).handoffs,[]);
  await assert.rejects(propose({path:'../other.txt',text:'x'}),{code:'PROJECT_FILE_OUT_OF_SCOPE'});
  reachable=false;
  await assert.rejects(propose(),{code:'PROJECT_CONNECTION_UNAVAILABLE'}); reachable=true;
  revision=sha('corrected');
  await assert.rejects(propose(),{code:'PROJECT_CHANGED_REOPEN'}); await open();
  assert.equal((await propose()).sha256,sha(newText));assert.equal((await propose()).sha256,sha(newText));
  assert.equal((await app.ownerView()).drafts.length,1);assert.deepEqual((await open()).drafts,[]);
  assert.equal(readFileSync(path.join(root,file),'utf8'),original);
  workspace='b'.repeat(32); assert.deepEqual((await app.ownerView()).drafts,[]);
  await assert.rejects(propose(),{code:'PROJECT_CHANGED_REOPEN'});workspace='a'.repeat(32);
  app.close();start(); assert.equal((await app.ownerView()).drafts[0].text,newText); await open();
  app.stop(); await assert.rejects(propose(),{code:'PROJECT_OPEN_REQUIRED'});
  app.close();start(); assert.equal((await open()).stopped,true);await assert.rejects(propose(),{code:'PROJECT_OPEN_REQUIRED'});
  writeFileSync(path.join(root,file),'changed outside the project');
  await assert.rejects(open(),{code:'PROJECT_FILE_UNVERIFIED'});
});
