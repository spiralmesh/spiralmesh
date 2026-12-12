import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { canonical } from './canon.js';

const exec = promisify(execFile);
export const MANIFEST = 'spiralmesh-project.json';
export const IMAGE = 'sha256:9b0d2dd3a55e1d10c1b17f0d1e8835b04965c7251ad65de0df67252d4a6f0159';
const profile = 'project-command.v1';
const hash = value => createHash('sha256').update(value).digest('hex');
const implementation = hash(readFileSync(new URL(import.meta.url)));
const plain = x => x && Object.getPrototypeOf(x) === Object.prototype;
const fields = (o, names) => plain(o) && Object.keys(o).sort().join('|') === names.toSorted().join('|');
const fail = message => { throw Error('Unsupported project command: ' + message); };
const label = (s, max) => typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= max && !/[\u0000-\u001f\u007f-\u009f]/u.test(s);
const filename = s => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(s) && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s);
const hashFiles = files => Object.fromEntries(Object.entries(files).map(([name, text]) => [name, hash(text)]));
const dockerHost = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const safeClientEnv = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TMP', 'TEMP'].filter(k => process.env[k]).map(k => [k, process.env[k]]));

function parsePolicy(files) {
  let policy;
  try { policy = JSON.parse(files[MANIFEST]); } catch { fail('supply a valid UTF-8 ' + MANIFEST); }
  if (!fields(policy, ['format','editableFile','command','changes']) || policy.format !== 'spiralmesh.project-check.v1') fail('use the supported v1 project manifest.');
  const edit = policy.editableFile;
  if (typeof edit !== 'string' || edit === MANIFEST || !filename(edit) || !edit.endsWith('.json') || !Object.hasOwn(files, edit)) fail('choose one included JSON data file to change.');
  if (!Array.isArray(policy.command) || policy.command.length !== 2 || policy.command[0] !== 'node' ||
      typeof policy.command[1] !== 'string' || !filename(policy.command[1]) || !policy.command[1].endsWith('.mjs') || !Object.hasOwn(files, policy.command[1])) {
    fail('use node followed by an included .mjs verification script. Shell commands and installation steps are unsupported.');
  }
  if (!Array.isArray(policy.changes) || policy.changes.length < 1 || policy.changes.length > 8) fail('declare one to eight changes with examples.');
  const seen = new Set();
  for (const change of policy.changes) {
    if (!fields(change, ['request','examples','args']) || !label(change.request, 800) || seen.has(change.request)) fail('supply a unique, plain-language goal for each change.');
    seen.add(change.request);
    if (!Array.isArray(change.examples) || change.examples.length < 1 || change.examples.length > 8 || !change.examples.every(x => label(x, 200))) fail('each change needs bounded acceptance examples.');
    if (!Array.isArray(change.args) || change.args.length > 6 || !change.args.every(x => label(x, 100))) fail('supply at most six literal project-check arguments.');
  }
  return policy;
}

export function admit(p) {
  if (!fields(p, ['files','request']) || !plain(p.files)) fail('supply one plain-text project folder and a selected request.');
  const names = Object.keys(p.files).sort();
  if (names.length < 3 || names.length > 20 || !names.includes(MANIFEST)) fail('include a project manifest, project data, and check command (3–20 flat files).');
  let size = 0;
  for (const name of names) {
    const s = p.files[name];
    if (!filename(name) || !/\.(?:mjs|json|txt|md)$/i.test(name) || name === 'package.json' || name === 'package-lock.json' ||
        typeof s !== 'string' || !s.isWellFormed() || s.startsWith('\uFEFF') || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s) || Buffer.byteLength(s) > 32768) {
      fail('use simple, lowercase flat filenames, UTF-8 text, and at most 32 KiB per file. Supported types are .json, .mjs, .txt, and .md.');
    }
    size += Buffer.byteLength(s);
  }
  if (size > 65536) fail('the project must fit in 64 KiB.');
  const files = Object.fromEntries(names.map(n => [n, p.files[n]]));
  const policy = parsePolicy(files);
  if (!policy.changes.some(c => c.request === p.request)) fail('select an exact request from the project manifest.');
  try { JSON.parse(files[policy.editableFile]); } catch { fail('the original editable file must contain valid JSON.'); }
  return {files, request:p.request};
}

export function requests(p) { return parsePolicy(p.files).changes.map(c => c.request); }

export function acceptance(p) {
  const {files, request} = admit(p);
  const policy = parsePolicy(files);
  const change = policy.changes.find(c => c.request === request);
  return {format:'spiralmesh.acceptance.v1', request, examples:change.examples,
    allowedChanges:[policy.editableFile], command:[...policy.command, ...change.args], cwd:'/project',
    runtime:'Node 25.2.1, linux/amd64, local Docker Engine with pinned image cached; no package installs',
    imageId:IMAGE, protectedFiles:hashFiles(Object.fromEntries(Object.entries(files).filter(([name]) => name !== policy.editableFile)))};
}
export function requirements(p) {
  const spec = acceptance(p);
  return {goal:spec.request, criteria:spec.examples, checks:[{id:'project-command', label:'Project check exits with status 0: ' + spec.command.join(' ')}]};
}
export function source(p) {
  const {files} = admit(p);
  const hashes = hashFiles(files);
  const spec = acceptance(p);
  return {profile, files:hashes, baselineDigest:hash(canonical(hashes)), editableFile:spec.allowedChanges[0], acceptance:spec};
}
export const definition = p => hash(canonical({source:source(p), implementation}));

// The verifier and its arguments are selected from the originally approved manifest. The worker
// can replace JSON data only. The host computes hashes and reads the container's exit status.
const commandLabel = 'Local Docker Engine; isolated non-root Linux container';
const cleanupError = 'Could not confirm disposal of the project checker container; inspect local Docker before retrying.';
function retainedOutput(raw) {
  return String(raw ?? '').replaceAll(/\u001b\[[0-9;]*[a-zA-Z]/g, '').replaceAll(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '').slice(0, 4096);
}
export async function run(candidate, p, capture, context = {}) {
  const {files} = admit(p);
  const spec = acceptance(p);
  const [editable] = spec.allowedChanges;
  const started = Date.now();
  const policyChecks = requirements(p).checks;
  const result = {
    status:'blocked', candidateHash:typeof candidate === 'string' ? hash(candidate) : null, definitionDigest:definition(p),
    acceptance:spec, requirementRevision:context.requirementRevision ?? 1, fileHashes:{},
    results:policyChecks.map(c => ({...c,status:'blocked',expected:0,actual:null})),
    invocation:{executable:'node',arguments:spec.command.slice(1),cwd:'/project',shell:false},
    environment:{node:'25.2.1',image:IMAGE,execution:commandLabel,cpuLimit:1,memoryMiB:192,timeoutMs:15000},
    permissions:{read:'disposable input copy, read-only',write:'none under /project',network:'none',runAs:'65534:65534',capabilities:[],noNewPrivileges:true},
    exitCode:null,signal:null,stdout:'',stderr:''
  };
  let stage;
  let id;
  let docker;
  let containerMayExist = false;
  const name = 'spiralmesh-check-' + randomUUID();
  try {
    if (typeof candidate !== 'string' || !candidate.isWellFormed() || Buffer.byteLength(candidate) > 32768) throw Error('Candidate is missing or too large.');
    const artifact = {...files,[editable]:candidate};
    result.fileHashes = hashFiles(artifact);
    try { JSON.parse(candidate); } catch {
      result.reason = 'Editable content must be JSON data. The proposed bytes did not pass admission.';
      return result;
    }
    stage = await mkdtemp(path.join(tmpdir(), 'spiralmesh-sealed-check-'));
    if (/[,"\n\r]/u.test(stage)) throw Error('Temporary directory cannot be mounted safely.');
    const work = path.join(stage,'files');
    const config = path.join(stage,'docker-config');
    await mkdir(work,{mode:0o755});
    await mkdir(config,{mode:0o700});
    for (const [file, content] of Object.entries(artifact)) {
      const dest = path.join(work,file);
      await writeFile(dest,content,{flag:'wx',mode:0o644});
      if (hash(await readFile(dest)) !== result.fileHashes[file]) throw Error('A staged input differs from its source.');
    }
    docker = (args,timeout = 10000) => exec('docker',['--config',config,'--host',dockerHost,...args],{windowsHide:true,timeout,maxBuffer:32768,env:safeClientEnv,shell:false});
    let image;
    try { image = JSON.parse((await docker(['image','inspect','--format','{{json .}}',IMAGE])).stdout); }
    catch { throw Error('A local Docker Engine and cached node:25.2.1-bookworm-slim linux/amd64 image are required. No image was downloaded.'); }
    if (image.Id !== IMAGE || image.Os !== 'linux' || image.Architecture !== 'amd64') throw Error('The local runtime image does not match the approved identity.');
    // All input is staged from sealed in-memory UTF-8. No workspace, provider settings, Docker
    // socket, host credentials, or production files enter the mount.
    result.invocation.runtimeFlags = ['--permission','--allow-fs-read=/project', '--no-addons','--disable-proto=throw',
      '--disallow-code-generation-from-strings','--max-old-space-size=64'];
    const nodeArgs = [...result.invocation.runtimeFlags, ...result.invocation.arguments];
    const args = ['create','--pull=never','--name',name,'--network=none','--ipc=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--user=65534:65534','--pids-limit=32','--memory=192m','--memory-swap=192m',
      '--cpus=1','--workdir=/project','--no-healthcheck','--log-driver=none','--mount','type=bind,src='+work+',dst=/project,readonly',
      '--entrypoint=/usr/local/bin/node',IMAGE,...nodeArgs];
    containerMayExist = true;
    const created = await docker(args);
    id = created.stdout.trim();
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error('No valid ID from the isolated runner.');
    const record = JSON.parse((await docker(['inspect','--format','{{json .}}',id])).stdout);
    const host = record.HostConfig;
    const mounts = record.Mounts;
    if (record.Image !== IMAGE || host.NetworkMode !== 'none' || !host.ReadonlyRootfs || host.Privileged ||
        !host.CapDrop?.includes('ALL') || !host.SecurityOpt?.some(s => s.startsWith('no-new-privileges')) ||
        record.Config.User !== '65534:65534' || mounts.length !== 1 || mounts[0].Destination !== '/project' || mounts[0].RW) {
      throw Error('The observed container boundary differs from the approved project runner.');
    }
    result.permissions.measured = {networkMode:host.NetworkMode,readOnlyRoot:host.ReadonlyRootfs,
      privileged:host.Privileged,capDrop:host.CapDrop,user:record.Config.User,projectMountWritable:mounts[0].RW,
      mountCount:mounts.length,noNewPrivileges:true};
    let streams;
    try { streams = await docker(['start','--attach',id],15000); } catch (e) {
      if (!(e.code === 1 && !e.signal && !e.killed)) throw Error('Project checker timed out, overflowed its output, or could not start.');
      streams = e;
    }
    const state = JSON.parse((await docker(['inspect','--format','{{json .State}}',id])).stdout);
    if (state.Status !== 'exited' || state.OOMKilled || ![0,1].includes(state.ExitCode)) throw Error('The project checker did not complete normally.');
    result.exitCode = state.ExitCode;
    result.stdout = retainedOutput(streams.stdout);
    result.stderr = retainedOutput(streams.stderr);
    result.status = state.ExitCode === 0 ? 'passed' : 'failed';
    result.results = policyChecks.map(c => ({...c,status:result.status,expected:0,actual:result.exitCode,detail:result.stdout || 'Process exited with status '+result.exitCode}));
    if (typeof capture === 'function') capture(artifact);
  } catch (e) {
    result.status = 'blocked';
    result.reason = e?.cmd || e?.syscall ? 'The local container runtime could not run the approved check.' : String(e?.message ?? 'Project check blocked.');
  } finally {
    if (containerMayExist) {
      try { await docker(['rm','--force',id || name]); }
      catch (e) {
        if (!/no such container/i.test(String(e.stderr))) {
          result.status='blocked'; result.reason=cleanupError;
          result.results=policyChecks.map(c => ({...c,status:'blocked',expected:0,actual:null}));
        }
      }
    }
    if (stage) await rm(stage,{recursive:true,force:true});
    result.elapsedMs=Date.now()-started;
  }
  return result;
}

export function preview(files) {
  const manifest = parsePolicy(files);
  const {files:checked} = admit({files,request:manifest.changes[0].request});
  const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>Checked project</title><h1>'+escape(manifest.editableFile)+'</h1><pre>'+escape(checked[manifest.editableFile])+'</pre></html>';
}
