import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdtemp, rmdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMAGE } from './project-command.js';

const exec=promisify(execFile);
export const runnerReference='docker.io/library/node@'+IMAGE;
export const runnerManifest='sha256:eb60401771a66730011abbb5d0f5de192a957f77963fe61b0f1875115125de42';
export const runnerConfig='sha256:56bfd99fb517725afa89dea5037704935a8f5ec4619fe38d1bc1ba514c181842';
export const runnerSocket=process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
// Windows setup reads archives with Windows' own tar (bsdtar) by absolute path, never the first tar on PATH: Git for
// Windows' GNU tar reads a C:\ archive path as a remote host and fails (a release rehearsal, 2026-12-01). A missing
// System32 tar, or a SystemRoot that is absent or not a drive path, fails closed with one fixed detail that names
// both causes. Other platforms keep their PATH lookup.
export const windowsTarDetail='Setup reads verified archives with the tar.exe in the Windows System32 folder and could not find it. Start SPIRALMESH from a normal Windows session, which sets SystemRoot to the Windows folder, or repair Windows if the file is missing. Then choose Recheck setup.';
class WindowsTarMissing extends Error {}
export const isWindowsTarMissing=error=>error instanceof WindowsTarMissing;
const fileExists=file=>{try{return statSync(file).isFile();}catch{return false;}};
export function tarExecutable({platform=process.platform,systemRoot=process.env.SystemRoot,isFile=fileExists}={}){
  if(platform!=='win32')return 'tar';
  const file=typeof systemRoot==='string' && /^[A-Za-z]:\\/.test(systemRoot) ? path.win32.join(systemRoot,'System32','tar.exe') : null;
  if(!file || !isFile(file))throw new WindowsTarMissing(windowsTarDetail);
  return file;
}
let verified;
// run and findTar are test seams; production callers pass neither. Only a passing check stays cached.
export async function verifyInstalledRunner({run=exec,findTar=tarExecutable}={}){
  const docker=async(args)=>run('docker',['--host',runnerSocket,...args],{windowsHide:true,timeout:60000,maxBuffer:32768});
  const index=(await docker(['image','inspect','--format','{{.Id}} {{.Os}}/{{.Architecture}}',IMAGE])).stdout.trim();
  const platform=(await docker(['image','inspect','--platform','linux/amd64','--format','{{.Descriptor.Digest}}',IMAGE])).stdout.trim();
  if(index!==IMAGE+' linux/amd64' || platform!==runnerManifest)throw Error('Local test image has an unexpected platform or manifest.');
  // The containerd-backed engine exposes the index/manifest as its image ID. Verify the
  // separate config object from the local content store once per process as well.
  if(!verified)verified=(async()=>{
    const tar=findTar();
    const scratch=await mkdtemp(path.join(os.tmpdir(),'spiralmesh-runner-'));
    const archive=path.join(scratch,'image.tar');
    try {
      await docker(['image','save','--platform','linux/amd64','--output',archive,IMAGE]);
      const member=async(digest)=>{
        const {stdout}=await run(tar,['-xOf',archive,'blobs/sha256/'+digest.substring(7)],{windowsHide:true,timeout:30000,encoding:'buffer',maxBuffer:65536});
        if('sha256:'+createHash('sha256').update(stdout).digest('hex')!==digest)throw Error('Local OCI data failed its checksum.');
        return JSON.parse(stdout.toString('utf8'));
      };
      const manifest=await member(runnerManifest);
      const config=await member(runnerConfig);
      if(manifest.config?.digest!==runnerConfig || config.os!=='linux' || config.architecture!=='amd64')throw Error('Local test image configuration differs.');
      return {imageId:IMAGE,platformDigest:runnerManifest,configDigest:runnerConfig};
    }finally{await rm(archive,{force:true});await rmdir(scratch);}
  })().catch(error=>{verified=undefined;throw error;});
  return verified;
}
