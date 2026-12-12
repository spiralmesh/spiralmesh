import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openSharedProject} from '../src/shared-project.js';

const sha = text => createHash('sha256').update(text).digest('hex');

test('an existing seat reads the permitted predecessor and current decisions without opening a writing session', async t => {
  const parent=realpathSync.native(os.tmpdir()), dir=mkdtempSync(path.join(parent,'shared-seat-read-'));
  const taskId='T-1929abcd',file='kit.md',original='Kits planned.\n',draft='Six kits packed.\n';
  const oldRevision=sha('Thursday'),newRevision=sha('Friday'),workspace='e'.repeat(32);
  const seats={claude:'claude-seat',codex:'codex-seat'};
  const settings={taskId,viewAs:'codex',tokens:seats};
  const configFile=path.join(dir,'shared-project.json'), root=path.join(dir,'projects',taskId);
  const save=()=>writeFileSync(configFile,JSON.stringify(settings));
  const artifacts=[{id:'kit',path:file,sha256:sha(original)}],bindings={project:1};
  const bound=rev=>sha(JSON.stringify([workspace,taskId,rev,bindings,artifacts]));
  const decision={id:1,text:'Deliver on Friday.',check:'Read back the day.',revision:newRevision};
  let revision=oldRevision, writer=seats.claude, stop='unverified',status='active';
  const context=async (_,client)=>({ok:true,source:{workspace,seat:seats[client],bindings},
    project:{task_id:taskId,title:'Reading kits',goal:'Deliver six kits.',revision,status,decisions:[{...decision,privateHint:'fixture'}]},
    packet_sha256:sha(revision+client),work:{writer,artifacts},limits:{stop},memory:{private:'fictional private note'}});
  mkdirSync(root,{recursive:true});writeFileSync(path.join(root,file),original);save();
  const app=openSharedProject(dir,context);
  t.after(()=>{
    app.close();
    const target=realpathSync.native(dir);
    assert.equal(path.dirname(target),parent);assert.ok(path.basename(target).startsWith('shared-seat-read-'));
    rmSync(target,{recursive:true,force:true});
  });
  app.start('http://127.0.0.1:11235');
  function headers(client,session) {
    const ticket=JSON.parse(readFileSync(path.join(dir,'shared-project',client+'.json'),'utf8'));
    return {authorization:'Bearer '+ticket.token,'x-spiralmesh-project-session':session.repeat(32)};
  }
  const earlier= headers('claude','a'), current=headers('claude','b'), successor=headers('codex','c');
  const read=(identity=current,body={})=>app.handle('read-continuation',identity,body);
  const refused={code:'PROJECT_READ_NOT_GRANTED'};
  await app.handle('open',earlier,{});
  await app.handle('propose',earlier,{path:file,text:draft});
  revision=newRevision;writer=seats.codex;
  settings.continuation={from:'claude',to:'codex',toSeat:writer,revision,binding:bound(revision),
    path:file,sourceSha256:sha(draft),sourceBinding:bound(oldRevision),sourceHistory:{workspace,revision:oldRevision,bindings,artifacts},
    assignment:'Update the day.',checks:[{id:'day',kind:'contains',arg:'Friday'}]};
  save();
  const {assignmentId}=(await app.ownerView()).continuation;
  const permit={client:'claude',seat:seats.claude,taskId,revision,assignmentId,path:file,sha256:sha(draft)};
  await assert.rejects(read(),refused);
  settings.continuationRead=permit;save();
  const result=JSON.parse(JSON.stringify(await read()));
  assert.deepEqual(result,{task:{id:taskId,title:'Reading kits',goal:'Deliver six kits.',status,revision},
    decisions:[decision],draft:{path:file,sha256:sha(draft),text:draft}});
  assert.equal(readFileSync(path.join(root,file),'utf8'),original);
  await assert.rejects(app.handle('propose',current,{path:file,text:'Changed.'}),{code:'PROJECT_OPEN_REQUIRED'});
  await assert.rejects(read(successor),refused);
  await assert.rejects(read(current,{path:file}),{code:'INVALID_PROJECT_REQUEST'});
  for (const [field,value] of Object.entries({client:'codex',seat:seats.codex,taskId:'T-22222222',
    revision:oldRevision,assignmentId:sha('another assignment'),path:'another.md',sha256:sha(original)})) {
    settings.continuationRead={...permit,[field]:value};save();
    await assert.rejects(read(),refused,field);
  }
  settings.continuationRead=permit;save();
  revision=sha('next correction');await assert.rejects(read(),refused);revision=newRevision;
  stop='stopped';await assert.rejects(read(),{code:'PROJECT_STOPPED'});stop='unverified';
  status='inactive';await assert.rejects(read(),{code:'PROJECT_STOPPED'});status='active';
  delete settings.continuationRead;save();
  await assert.rejects(read(),refused);
});
