import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {AttemptFiles,treeDigest} from '../src/attempt-files.js';

const baseline = {'src/start.js':'original\n','owner.txt':'local dirty line\r\n','test.js':'protected\n'};
const scope = ['src/start.js','src/renamed.js','lib/new.js'];
const identity = {jobId:'job-1',attemptId:'attempt-old'};
const settled = () => ({writerStopped:true,commandsSettled:true,writesSettled:true});
test('an unused preparation is reusable only for immutable exact baseline and zero launch fences',async t=>{
  const root=fs.mkdtempSync(path.join(tmpdir(),'spiralmesh-unlaunched-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const mgr=new AttemptFiles(root);
  for(const issue of ['extra work file','changed edit','prior observation','wrong scope','wrong baseline','capture','unknown sidecar','live ticket','seal','pristine']){
    const ids={jobId:'original',attemptId:issue.replaceAll(' ','-')};
    const original={...ids,files:baseline,writablePaths:scope};
    const first=mgr.prepare(original,()=>{}),dir=path.dirname(first.directory);
    const retry={...original};
    if(issue==='extra work file')fs.writeFileSync(path.join(first.directory,'extra.txt'),'extra');
    if(issue==='changed edit' || issue==='prior observation')fs.writeFileSync(path.join(first.directory,'src/start.js'),'changed');
    if(issue==='prior observation'){
      mgr.observeSaved({...ids,writesSettled:true,commandsSettled:true});
      fs.writeFileSync(path.join(first.directory,'src/start.js'),baseline['src/start.js']);
    }
    if(issue==='wrong scope')retry.writablePaths=['src/start.js'];
    if(issue==='wrong baseline')retry.files={...baseline,'owner.txt':'changed'};
    if(issue==='capture')await mgr.fenceAndCapture({...ids,reconcile:async()=>settled()});
    if(issue==='unknown sidecar')fs.writeFileSync(path.join(dir,'unknown'),'data');
    if(issue==='live ticket')fs.writeFileSync(path.join(fs.mkdtempSync(path.join(dir,'claude-control-')),'mcp-binding.json'),'active');
    if(issue==='seal')first.sealLaunch();
    if(issue==='pristine'){
      assert.throws(()=>mgr.prepare(retry,()=>{throw Error('CLAIMED');}),/CLAIMED/);
      const fresh=mgr.prepare(retry,()=>{});
      assert.equal(fresh.digest,first.digest);
      assert.throws(first.sealLaunch,/PREPARATION_REPLACED/);
      fresh.sealLaunch();
      assert.throws(fresh.sealLaunch,{code:'EEXIST'});
    }else assert.throws(()=>mgr.prepare(retry,()=>{}));
  }
});
function fixture(t) {
  const base = fs.mkdtempSync(path.join(tmpdir(),'spiralmesh-files-'));
  const manager = new AttemptFiles(base);
  const {directory} = manager.prepare({...identity,files:baseline,writablePaths:scope});
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  return {manager,directory,base};
}

test('fenced snapshot persists the actual UTF-8 bytes, allowed rename/addition and unrelated dirty owner file',async t=>{
  const {manager,directory,base} = fixture(t);
  fs.renameSync(path.join(directory,'src/start.js'),path.join(directory,'src/renamed.js'));
  fs.mkdirSync(path.join(directory,'lib'));
  fs.writeFileSync(path.join(directory,'lib/new.js'),Buffer.from('const label = "Δ";\r\n'));
  let reconciled = 0;
  const reconcile = () => { reconciled++; return settled(); };
  const [capture,duplicate] = await Promise.all([1,2].map(()=>manager.fenceAndCapture({...identity,reconcile})));
  assert.equal(reconciled,1);
  assert.deepEqual(capture,duplicate);
  assert.equal(capture.status,'captured');
  assert.deepEqual({...capture.files},{'lib/new.js':'const label = "Δ";\r\n','src/renamed.js':'original\n','owner.txt':baseline['owner.txt'],'test.js':baseline['test.js']});
  const fresh = new AttemptFiles(base);
  const readback = await fresh.fenceAndCapture({...identity,reconcile});
  assert.equal(reconciled,1);
  assert.equal(readback.digest,capture.digest);
  const second = {...identity,attemptId:'attempt-new'};
  const {directory:replacement} = fresh.prepare({...second,files:readback.files,writablePaths:scope});
  fs.writeFileSync(path.join(directory,'lib/new.js'),'late writer\n');
  assert.equal(fs.readFileSync(path.join(replacement,'lib/new.js'),'utf8'),capture.files['lib/new.js']);
  const edited = {...capture.files,'src/renamed.js':'completed\n'};
  assert.equal(fresh.saveCandidate({...second,files:edited}).digest,treeDigest(edited));
  assert.equal(fs.readFileSync(path.join(replacement,'src/renamed.js'),'utf8'),edited['src/renamed.js']);
  assert.throws(()=>fresh.saveCandidate({...identity,files:edited}),/ATTEMPT_FENCED/);
});

for(const mode of ['interrupted write','uncertain command','unexpected file','protected edit','unsettled writer']) {
  test('preserves last trusted complete tree on '+mode,async t=>{
    const {manager,directory} = fixture(t);
    const file = path.join(directory,'src/start.js');
    fs.writeFileSync(file,'saved edit\n');
    const prior = manager.observeSaved({...identity,writesSettled:true,commandsSettled:true});
    assert.equal(prior.status,'observed');
    fs.writeFileSync(file,'incomplete');
    if(mode==='unexpected file') fs.writeFileSync(path.join(directory,'outside-scope.js'),'ignored');
    if(mode==='protected edit') fs.writeFileSync(path.join(directory,'test.js'),'changed');
    const capture = await manager.fenceAndCapture({...identity,reconcile:()=>({
      writerStopped:mode!=='unsettled writer',writesSettled:mode!=='interrupted write',commandsSettled:mode!=='uncertain command'})});
    assert.equal(capture.status,'ambiguous');
    assert.equal(capture.writerStopped===true,mode!=='unsettled writer','a confirmed stop is reported apart from the unsettled work');
    assert.equal(capture.digest,prior.digest);
    assert.equal(capture.files['src/start.js'],'saved edit\n');
    assert.equal(capture.files['test.js'],baseline['test.js']);
  });
}

test('reviewed apply checks all approved baseline bytes first and does not overwrite owner conflicts',t=>{
  const {manager,directory} = fixture(t);
  const finalFiles = {...baseline,'lib/new.js':'added\n','src/renamed.js':baseline['src/start.js']};
  delete finalFiles['src/start.js'];
  fs.writeFileSync(path.join(directory,'src/start.js'),'later owner edit\n');
  const args = {ownerDir:directory,baselineFiles:baseline,finalFiles,writablePaths:scope,reviewedTreeDigest:treeDigest(finalFiles)};
  assert.deepEqual(manager.applyReviewed(args),{status:'conflict',conflicts:['src/start.js']});
  assert.equal(fs.readFileSync(path.join(directory,'src/start.js'),'utf8'),'later owner edit\n');
  assert.ok(!fs.existsSync(path.join(directory,'lib/new.js')));
  fs.writeFileSync(path.join(directory,'src/start.js'),baseline['src/start.js']);
  assert.throws(()=>manager.applyReviewed({...args,reviewedTreeDigest:'bad'}),/STALE_REVIEW/);
  assert.equal(manager.applyReviewed(args).status,'applied');
  assert.equal(fs.readFileSync(path.join(directory,'src/renamed.js'),'utf8'),'original\n');
  assert.equal(fs.readFileSync(path.join(directory,'owner.txt'),'utf8'),baseline['owner.txt']);
  assert.ok(!fs.existsSync(path.join(directory,'src/start.js')));
  assert.ok(!fs.existsSync(path.join(directory,'.spiralmesh-apply')));
});

test('pending owner apply journal is held for reconciliation on retry',t=>{
  const {manager,directory} = fixture(t);
  const finalFiles = {...baseline,'src/start.js':'reviewed\n'};
  fs.mkdirSync(path.join(directory,'.spiralmesh-apply'));
  const out=manager.applyReviewed({ownerDir:directory,baselineFiles:baseline,finalFiles,writablePaths:scope,reviewedTreeDigest:treeDigest(finalFiles)});
  assert.equal(out.status,'reconciliation_required');
  assert.equal(fs.readFileSync(path.join(directory,'src/start.js'),'utf8'),baseline['src/start.js']);
});
