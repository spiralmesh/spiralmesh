import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMAGE } from './project-command.js';

const exec = promisify(execFile);
const hash = b=>createHash('sha256').update(b).digest('hex');
export const runnerIdentity = hash(readFileSync(new URL(import.meta.url)));
const localHost = process.platform==='win32'?'npipe:////./pipe/docker_engine':'unix:///var/run/docker.sock';
const env=Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const scratch='rw,noexec,nosuid,nodev,size=16m,mode=1777';
const clean = value=>String(value??'').replaceAll(/\x1b\[[0-9;]*[A-Za-z]/g,'').replaceAll(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').slice(0,16384);

// Each approved command gets a fresh scratch filesystem. Package resolution starts at
// the protected script, while cwd/HOME/TMPDIR point at the container's writable /tmp.
async function execute(docker,work,command) {
  const name='spiralmesh-js-check-'+randomUUID();
  try {
    const args=['create','--pull=never','--name',name,'--network=none','--ipc=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--user=65534:65534','--pids-limit=32','--memory=192m','--memory-swap=192m',
      '--cpus=1','--workdir=/tmp','--env','HOME=/tmp','--env','TMPDIR=/tmp','--no-healthcheck','--log-driver=none',
      '--mount','type=bind,src='+work+',dst=/project,readonly','--tmpfs','/tmp:'+scratch,
      '--entrypoint=/usr/local/bin/node',IMAGE,'--permission','--allow-fs-read=/project','--allow-fs-read=/tmp',
      '--allow-fs-write=/tmp','--no-addons','--max-old-space-size=64','/project/'+command[1]];
    const id=(await docker(args)).stdout.trim();
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error('Missing protected runner identity.');
    const record=JSON.parse((await docker(['inspect','--format','{{json .}}',id])).stdout);
    const h=record.HostConfig, mounts=record.Mounts.filter(m=>m.Type!=='tmpfs');
    if (record.Image!==IMAGE || h.NetworkMode!=='none' || !h.ReadonlyRootfs || h.Privileged || h.CapAdd?.length ||
        !h.CapDrop?.includes('ALL') || !h.SecurityOpt?.includes('no-new-privileges') || record.Config.User!=='65534:65534' ||
        mounts.length!==1 || mounts[0].Destination!=='/project' || mounts[0].Type!=='bind' || mounts[0].RW ||
        Object.keys(h.Tmpfs??{}).join()!=='/tmp' || h.Tmpfs['/tmp']!==scratch) throw Error('Unverified project isolation.');
    let streams;
    try { streams=await docker(['start','--attach',id],15000); }
    catch(err) {
      if (!Number.isInteger(err.code) || err.killed || err.signal || err.code<=0) throw Error('The check timed out or produced too much output.');
      streams=err;
    }
    const state=JSON.parse((await docker(['inspect','--format','{{json .State}}',id])).stdout);
    if (state.Status!=='exited' || state.OOMKilled || !Number.isInteger(state.ExitCode) || state.ExitCode<0 || state.ExitCode>=125) throw Error('Check did not exit normally.');
    return {command,cwd:'/tmp',shell:false,image:record.Image,exitCode:state.ExitCode,stdout:clean(streams.stdout),stderr:clean(streams.stderr),
      isolation:{network:h.NetworkMode,rootReadOnly:h.ReadonlyRootfs,projectReadOnly:!mounts[0].RW,privileged:h.Privileged,
        user:record.Config.User,capDrop:h.CapDrop,noNewPrivileges:true,scratch:'/tmp',mountCount:mounts.length}};
  } finally {
    try {await docker(['rm','--force',name]);} catch(error) {
      if (!/no such container/i.test(String(error.stderr))) throw Error('Could not confirm disposal of the project checker.');
    }
  }
}
export async function executeChecks(files,spec,results) {
  const stage=await mkdtemp(path.join(tmpdir(),'spiralmesh-js-check-'));
  try {
    if (/[,"\r\n]/.test(stage)) throw Error('Unsafe staging path.');
    const work=path.join(stage,'project'), config=path.join(stage,'config');
    await mkdir(work,{mode:0o755});
    await mkdir(config,{mode:0o700});
    for (const [name,content] of Object.entries(files)) {
      const dest=path.join(work,...name.split('/'));
      if (!dest.startsWith(work+path.sep)) throw Error('Invalid staged path.');
      await mkdir(path.dirname(dest),{recursive:true,mode:0o755});
      await writeFile(dest,content,{flag:'wx',mode:0o644});
      if (hash(await readFile(dest))!==hash(content)) throw Error('Staged project bytes differ.');
    }
    const docker=(args,timeout=10000)=>exec('docker',['--config',config,'--host',localHost,...args],{env,shell:false,windowsHide:true,timeout,maxBuffer:128*1024});
    let runtime;
    try {runtime=JSON.parse((await docker(['image','inspect','--format','{{json .}}',IMAGE])).stdout);}
    catch {throw Error('Local Docker Engine and its cached pinned Node 25.2.1 Linux image are required.');}
    if (runtime.Id!==IMAGE || runtime.Architecture!=='amd64' || runtime.Os!=='linux') throw Error('Local Node image identity differs.');
    for (const command of spec.command) results.push(await execute(docker,work,command));
  } finally { await rm(stage,{recursive:true,force:true}); }
}

