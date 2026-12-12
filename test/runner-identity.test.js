import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {mkdir,mkdtemp,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test,{after} from 'node:test';
import {promisify} from 'node:util';
import {IMAGE} from '../src/project-command.js';
import {createRecoverySetupActions} from '../src/recovery-setup-actions.js';
import {isWindowsTarMissing,runnerConfig,runnerManifest,tarExecutable,verifyInstalledRunner,windowsTarDetail} from '../src/runner-identity.js';
import {runnerReadiness} from '../src/source-recovery-setup.js';

// A release rehearsal, 2026-12-01: with Git for Windows' GNU tar first on PATH, tar -xOf read the drive letter of the
// archive path as a remote host and setup reported a false runner failure while docker run worked. No test here needs
// Docker or a network connection. The GNU tar control only lets GNU tar fail to resolve that drive letter as a host
// name, which is the bug it reproduces.
const windows=process.platform==='win32';
const exec=promisify(execFile);
const setEnv=(name,value)=>{if(value===undefined)delete process.env[name];else process.env[name]=value;};
// Sets environment values for one test and restores the earlier values after it.
function useEnv(t,values){
  const saved=Object.fromEntries(Object.keys(values).map(name=>[name,process.env[name]]));
  t.after(()=>{for(const [name,value] of Object.entries(saved))setEnv(name,value);});
  for(const [name,value] of Object.entries(values))setEnv(name,value);
}
// Docker isolation: every Docker call in this file is injected, and PATH is an empty folder for the whole file. A
// default that went back to Docker by name then fails with ENOENT instead of reaching a real engine. The absolute
// System32 tar still runs.
const emptyPath=await realpath(await mkdtemp(path.join(os.tmpdir(),'spiralmesh-empty-path-')));
const inheritedPath=process.env.PATH;
setEnv('PATH',emptyPath);
after(async()=>{setEnv('PATH',inheritedPath);await rm(emptyPath,{recursive:true,force:true});});
// A fresh TEMP for one test, so the test sees every scratch folder the code under test creates.
async function privateTemp(t){
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'spiralmesh-temp-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  useEnv(t,{TEMP:dir,TMP:dir,TMPDIR:dir});
  assert.equal(os.tmpdir(),dir);
  return dir;
}
const gnuTar=windows && process.env.ProgramFiles ? path.win32.join(process.env.ProgramFiles,'Git','usr','bin','tar.exe') : '';
const hasGnuTar=(()=>{try{return gnuTar!=='' && statSync(gnuTar).isFile();}catch{return false;}})();
// Git for Windows' GNU tar first on PATH, as in a Git Bash session. The empty folder after it keeps Docker out of reach.
async function gnuTarFirst(t){
  useEnv(t,{PATH:path.dirname(gnuTar)+path.delimiter+emptyPath});
  const options={windowsHide:true,timeout:10000};
  assert.match((await exec('tar',['--version'],options)).stdout,/^tar \(GNU tar\) /);
  await assert.rejects(exec('docker',['version'],options),{code:'ENOENT'});
}
// GNU tar's refusal when it reads the drive letter of an archive path as a remote host (measured with GNU tar 1.35).
const gnuMisread=/Cannot connect to [A-Za-z]: /;
const missingTar=()=>{
  try{tarExecutable({platform:'win32',systemRoot:'C:\\Windows',isFile:()=>false});}
  catch(error){return error;}
  return assert.fail('A missing Windows tar must throw.');
};
const isMissingTar=error=>isWindowsTarMissing(error) && error.message===windowsTarDetail;
// The two image inspect answers for the pinned image. Any other Docker call fails the test.
const inspected=args=>{
  if(args.includes('{{.Id}} {{.Os}}/{{.Architecture}}'))return {stdout:IMAGE+' linux/amd64\n'};
  if(args.includes('{{.Descriptor.Digest}}'))return {stdout:runnerManifest+'\n'};
  return assert.fail('Unexpected Docker call: '+args.join(' '));
};
// One POSIX ustar member and the two end blocks: the layout of a member in a saved OCI image archive.
function ustar(name,data){
  const header=Buffer.alloc(512);
  header.write(name,0,'utf8');
  for(const [offset,value] of [[100,'0000644\0'],[108,'0000000\0'],[116,'0000000\0'],[124,data.length.toString(8).padStart(11,'0')+'\0'],
    [136,'00000000000\0'],[148,' '.repeat(8)],[156,'0'],[257,'ustar\0'],[263,'00']])header.write(value,offset,'ascii');
  header.write(header.reduce((sum,byte)=>sum+byte,0).toString(8).padStart(6,'0')+'\0 ',148,'ascii');
  return Buffer.concat([header,data,Buffer.alloc((512-data.length%512)%512),Buffer.alloc(1024)]);
}

test('Docker isolation: PATH is an empty folder in this file, so Docker by name cannot start',async()=>{
  assert.equal(process.env.PATH,emptyPath);
  assert.deepEqual(await readdir(emptyPath),[]);
  await assert.rejects(exec('docker',['version'],{windowsHide:true,timeout:10000}),{code:'ENOENT'});
  // What a default that went back to Docker by name now does: it fails at once.
  await assert.rejects(verifyInstalledRunner(),{code:'ENOENT'});
  assert.deepEqual(await runnerReadiness({verify:async()=>assert.fail('No engine, so no verification.')}),
    {available:false,engine:false,detail:'Start a local Docker Desktop Linux engine to run protected tests.'});
});

test('the pinned OCI member digests are unchanged',()=>{
  assert.equal(runnerManifest,'sha256:eb60401771a66730011abbb5d0f5de192a957f77963fe61b0f1875115125de42');
  assert.equal(runnerConfig,'sha256:56bfd99fb517725afa89dea5037704935a8f5ec4619fe38d1bc1ba514c181842');
});

test('Windows setup resolves its own System32 tar by absolute path; other platforms keep tar from PATH',()=>{
  const seen=[];
  const isFile=file=>{seen.push(file);return file==='C:\\Windows\\System32\\tar.exe';};
  assert.equal(tarExecutable({platform:'win32',systemRoot:'C:\\Windows',isFile}),'C:\\Windows\\System32\\tar.exe');
  assert.deepEqual(seen,['C:\\Windows\\System32\\tar.exe']);
  // null, not undefined: undefined selects the real SystemRoot default, tested below.
  for(const systemRoot of [null,'','Windows','C:','C:/Windows','\\Windows','\\\\server\\Windows'])
    assert.throws(()=>tarExecutable({platform:'win32',systemRoot,isFile:()=>true}),isMissingTar);
  const missing=missingTar();
  assert.ok(isWindowsTarMissing(missing));assert.equal(missing.message,windowsTarDetail);
  for(const platform of ['linux','darwin'])
    assert.equal(tarExecutable({platform,systemRoot:'C:\\Windows',isFile:()=>assert.fail('Other platforms keep their PATH lookup.')}),'tar');
  assert.equal(isWindowsTarMissing(Object.assign(Error(windowsTarDetail),{code:'ENOENT'})),false);
});

test('the Windows tar detail covers a missing or wrong SystemRoot and a missing file, with no path or user folder',()=>{
  assert.match(windowsTarDetail,/System32/);
  assert.match(windowsTarDetail,/normal Windows session, which sets SystemRoot/);
  assert.match(windowsTarDetail,/repair Windows if the file is missing/);
  assert.match(windowsTarDetail,/Recheck setup\.$/);
  assert.doesNotMatch(windowsTarDetail,/[A-Za-z]:|\\|%|users|owner/i);
});

test('the real SystemRoot default fails closed when SystemRoot is deleted from this process or is not a drive path',t=>{
  const saved=process.env.SystemRoot;
  t.after(()=>setEnv('SystemRoot',saved));
  delete process.env.SystemRoot;
  assert.equal(process.env.SystemRoot,undefined);
  assert.throws(()=>tarExecutable({platform:'win32'}),isMissingTar);
  for(const value of ['Windows','\\Windows','\\\\server\\Windows']){
    process.env.SystemRoot=value;
    assert.throws(()=>tarExecutable({platform:'win32'}),isMissingTar);
  }
  setEnv('SystemRoot',saved);
  if(windows)assert.equal(tarExecutable(),path.win32.join(saved,'System32','tar.exe'));
});

test('on Windows the real file check needs a System32 tar.exe file under the drive-rooted SystemRoot',{skip:!windows},async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'spiralmesh-root-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  assert.match(root,/^[A-Za-z]:\\/);
  useEnv(t,{SystemRoot:root});
  const tar=path.win32.join(root,'System32','tar.exe');
  assert.throws(()=>tarExecutable(),isMissingTar);
  await mkdir(tar,{recursive:true});
  assert.throws(()=>tarExecutable(),isMissingTar);
  await rm(tar,{recursive:true});
  await writeFile(tar,'');
  assert.equal(tarExecutable(),tar);
});

test('on Windows the resolved tar is bsdtar and reads a member from an archive at an absolute drive path',{skip:!windows},async t=>{
  const tar=tarExecutable();
  assert.equal(tar,path.win32.join(process.env.SystemRoot,'System32','tar.exe'));
  assert.match(execFileSync(tar,['--version'],{encoding:'utf8',windowsHide:true,timeout:10000}),/^bsdtar /);
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'spiralmesh-tar-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const archive=path.join(dir,'image.tar'),name='blobs/sha256/'+'a'.repeat(64),data=Buffer.from('{"schemaVersion":2}\n');
  assert.match(archive,/^[A-Za-z]:\\/);
  await writeFile(archive,ustar(name,data));
  assert.deepEqual(execFileSync(tar,['-xOf',archive,name],{windowsHide:true,timeout:30000,maxBuffer:65536}),data);
});

test('the runner check resolves tar before it creates a scratch folder or saves the image, then extracts with it',async t=>{
  const temp=await privateTemp(t);
  const calls=[],during=[];
  const run=async(file,args)=>{
    calls.push({file,args});
    if(file!=='docker')return {stdout:Buffer.from('{}')};
    if(args[3]!=='save')return inspected(args);
    during.push(await readdir(temp));
    return {stdout:''};
  };
  await assert.rejects(verifyInstalledRunner({run,findTar:()=>{throw missingTar();}}),isWindowsTarMissing);
  assert.deepEqual(calls.map(c=>c.args[3]),['inspect','inspect']);
  assert.deepEqual(await readdir(temp),[]);
  calls.length=0;
  await assert.rejects(verifyInstalledRunner({run}),{message:'Local OCI data failed its checksum.'});
  const save=calls.find(c=>c.args[3]==='save');
  const archive=save.args[save.args.indexOf('--output')+1];
  // Once tar is found, the scratch folder appears in the same private TEMP, so the empty check above has teeth.
  assert.equal(path.dirname(path.dirname(archive)),temp);
  assert.equal(during.length,1);assert.equal(during[0].length,1);assert.match(during[0][0],/^spiralmesh-runner-/);
  assert.deepEqual(calls.filter(c=>c.file!=='docker').map(c=>[c.file,...c.args]),
    [[tarExecutable(),'-xOf',archive,'blobs/sha256/'+runnerManifest.slice(7)]]);
  if(windows)assert.match(calls.at(-1).file,/\\System32\\tar\.exe$/i);
  assert.deepEqual(await readdir(temp),[]);
});

test('with GNU tar first on PATH the runner check reads the saved archive with Windows tar, and tar by name fails',
  {skip:!hasGnuTar && 'needs Windows with Git for Windows GNU tar'},async t=>{
  await gnuTarFirst(t);
  const temp=await privateTemp(t);
  const member='blobs/sha256/'+runnerManifest.slice(7),data=Buffer.from('{"schemaVersion":2}\n');
  let archive;const controls=[],passed=[],output=[];
  // Only Docker is faked: image save writes the fixture to the --output path. Every tar call reaches the real execFile.
  const run=async(file,args,options)=>{
    if(file==='docker'){
      if(args[3]!=='save')return inspected(args);
      archive=args[args.indexOf('--output')+1];
      await writeFile(archive,ustar(member,data));
      return {stdout:''};
    }
    // Control with the same arguments and options while the archive exists: tar by name is GNU tar on this PATH.
    controls.push(await exec('tar',args,options).then(()=>'GNU tar read the archive.',error=>error));
    const result=await exec(file,args,options);
    passed.push([file,...args]);output.push(result.stdout);
    return result;
  };
  await assert.rejects(verifyInstalledRunner({run}),{message:'Local OCI data failed its checksum.'});
  assert.match(archive,/^[A-Za-z]:\\/);
  assert.equal(path.dirname(path.dirname(archive)),temp);
  assert.deepEqual(passed,[[tarExecutable(),'-xOf',archive,member]]);
  assert.deepEqual(output,[data]);
  assert.equal(controls.length,1);
  assert.ok(controls[0] instanceof Error,controls[0]);
  assert.match(String(controls[0].stderr),gnuMisread);
  assert.deepEqual(await readdir(temp),[]);
});

test('runner readiness shows the fixed Windows tar detail and keeps the generic detail for other failures',async()=>{
  const run=async(file,args)=>({stdout:args.includes('info')?'linux\n':args.includes('inspect')?IMAGE+' linux/amd64\n':'v25.2.1\n'});
  const failed=detail=>({available:false,engine:true,imagePresent:true,detail});
  assert.deepEqual(await runnerReadiness({run,verify:async()=>{throw missingTar();}}),failed(windowsTarDetail));
  assert.deepEqual(await runnerReadiness({run,verify:async()=>{throw Error('Local OCI data failed its checksum.');}}),
    failed('The pinned image exists, but the isolated Node test process did not pass.'));
  const identity={imageId:IMAGE,platformDigest:runnerManifest,configDigest:runnerConfig};
  assert.deepEqual(await runnerReadiness({run,verify:async()=>identity}),
    {available:true,engine:true,imagePresent:true,...identity,detail:'The isolated Node test process ran successfully.'});
});

// SPIRALMESH no longer installs Codex, so the image is the one setup action that extracts an archive with tar.
test('the image setup action shows the fixed Windows tar detail and no other error text',async()=>{
  const setup=createRecoverySetupActions({image:async()=>{throw missingTar();}});
  assert.deepEqual(await setup('image',{confirmed:true}),{__status:409,payload:{error:'SETUP_ACTION_FAILED',detail:windowsTarDetail}});
  const forged=createRecoverySetupActions({image:async()=>{throw Object.assign(Error('user-specific tar trace'),{code:'WINDOWS_TAR_MISSING'});}});
  const result=await forged('image',{confirmed:true});
  assert.equal(result.__status,409);assert.doesNotMatch(result.payload.detail,/trace/);assert.notEqual(result.payload.detail,windowsTarDetail);
});
