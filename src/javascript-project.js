import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonical } from './canon.js';
import { MANIFEST, IMAGE } from './project-command.js';
import { executeChecks, runnerIdentity } from './javascript-runner.js';

export const PROFILE = 'javascript-project.v1';
export const FORMAT = 'spiralmesh.javascript-project.v1';
export const EDIT_SET = '@editable-files';
export const sha = s => createHash('sha256').update(s).digest('hex');
const implementation = sha(readFileSync(new URL(import.meta.url)));
const plain = v => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const equalKeys = (v, names) => plain(v) && canonical(Object.keys(v).sort()) === canonical([...names].sort());
const fail = msg => { throw Error('JavaScript project: ' + msg); };
const label = (x,n) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= n && !/[\x00-\x1f\x7f]/.test(x);
const hashes = files => Object.fromEntries(Object.entries(files).map(([name,content]) => [name,sha(content)]));

export function safeProjectPath(name) {
  if (typeof name !== 'string' || name.length > 220) return false;
  const segments = name.split('/');
  return segments.length <= 12 && segments.every(s => /^[a-z0-9_@.-]{1,96}$/i.test(s) &&
    !s.endsWith('.') && !['.', '..', '__proto__', 'prototype', 'constructor','.git'].includes(s.toLowerCase()) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s));
}

export function isJavaScriptProject(p) {
  try { return JSON.parse(p.files[MANIFEST]).format === FORMAT; } catch { return false; }
}
function policy(files) {
  const m = JSON.parse(files[MANIFEST]);
  if (!equalKeys(m, ['format','editableFiles','commands','changes']) || m.format !== FORMAT) fail('Invalid manifest.');
  if (!Array.isArray(m.editableFiles) || !m.editableFiles.length || m.editableFiles.length > 8 ||
      new Set(m.editableFiles).size !== m.editableFiles.length ||
      m.editableFiles.some(n => !safeProjectPath(n) || !/\.(?:[cm]?js)$/.test(n) ||
        /(?:^|\/)(?:node_modules|tests?|\.git)(?:\/|$)/i.test(n) || !Object.hasOwn(files,n))) fail('Choose one to eight included source files.');
  if (!Array.isArray(m.commands) || !m.commands.length || m.commands.length > 8 ||
      new Set(m.commands.map(canonical)).size !== m.commands.length || m.commands.some(argv => !Array.isArray(argv) ||
        argv.length !== 2 || argv[0] !== 'node' || !safeProjectPath(argv[1]) || !/\.[cm]?js$/.test(argv[1]) ||
        !Object.hasOwn(files,argv[1]) || m.editableFiles.includes(argv[1]))) fail('Commands must name included, protected Node test files.');
  if (!Array.isArray(m.changes) || !m.changes.length || m.changes.length > 8 ||
      m.changes.some(c => !equalKeys(c,['request','examples']) || !label(c.request,1500) || !Array.isArray(c.examples) ||
        !c.examples.length || c.examples.length > 12 || c.examples.some(x => !label(x,500))) ||
      new Set(m.changes.map(c => c.request)).size !== m.changes.length) fail('Supply each request and its acceptance examples.');
  return m;
}
export function admit(p) {
  if (!equalKeys(p,['files','request']) || !plain(p.files)) fail('Supply the project files and the requested change.');
  const names = Object.keys(p.files).sort();
  if (names.length > 512 || !names.includes(MANIFEST)) fail('Supply a manifest and up to 512 files.');
  const nodes = new Map();
  let total = 0;
  for (const name of names) {
    const value = p.files[name];
    if (!safeProjectPath(name) || typeof value !== 'string' || !value.isWellFormed() || value.includes('\0') ||
        Buffer.byteLength(value) > 256*1024) fail('Use bounded UTF-8 regular files at safe relative paths.');
    const parts = name.split('/');
    for (let i=1; i<=parts.length; i++) {
      const prefix = parts.slice(0,i).join('/');
      const node = prefix + (i<parts.length ? '/' : '');
      const key = prefix.toLowerCase();
      if (nodes.has(key) && nodes.get(key) !== node) fail('Duplicate or conflicting file path.');
      nodes.set(key,node);
    }
    total += Buffer.byteLength(value);
  }
  if (total > 2*1024*1024) fail('Project exceeds 2 MiB.');
  const m = policy(p.files);
  if (!m.changes.some(c => c.request === p.request)) fail('Select an exact manifest request.');
  if (Buffer.byteLength(candidate(p)) > 90000) fail('Editable file set exceeds the bounded candidate size.');
  return { files:Object.fromEntries(names.map(n => [n,p.files[n]])), request:p.request };
}
export function candidate(p, files=p.files) {
  const names = policy(p.files).editableFiles;
  const selected = Object.fromEntries(names.map(n => [n,files[n]]));
  if (Object.values(selected).some(v => typeof v !== 'string' || !v.isWellFormed() || v.includes('\0'))) fail('Missing or invalid editable text.');
  return canonical(selected);
}
export function artifact(content,p) {
  if (typeof content !== 'string' || Buffer.byteLength(content)>100000) fail('Invalid editable file set.');
  const edited = JSON.parse(content);
  if (!equalKeys(edited,policy(p.files).editableFiles) || Object.values(edited).some(v => typeof v !== 'string' || !v.isWellFormed() || v.includes('\0'))) fail('Candidate paths or text exceed scope.');
  // Require a unique representation so identical bytes have one candidate hash.
  if (canonical(edited) !== content) fail('Use the canonical editable file map.');
  return {...p.files,...edited};
}
export const requests = p => policy(p.files).changes.map(c => c.request);
export function acceptance(p) {
  const m=policy(p.files);
  const c=m.changes.find(c => c.request===p.request);
  return {format:'spiralmesh.javascript-acceptance.v1',request:p.request,examples:c.examples,allowedChanges:m.editableFiles,
    command:m.commands,cwd:'/tmp',runtime:'Node 25.2.1 in a pinned Linux container',imageId:IMAGE,
    protectedFiles:hashes(Object.fromEntries(Object.entries(p.files).filter(([n])=>!m.editableFiles.includes(n))))};
}
export function source(p) {
  const spec = acceptance(p), files=hashes(p.files);
  return {profile:PROFILE,files,baselineDigest:sha(canonical(files)),editableFile:EDIT_SET,editableFiles:spec.allowedChanges,acceptance:spec};
}
export const definition = p => sha(canonical({source:source(p),implementation,runnerIdentity}));
export function requirements(p) {
  const spec=acceptance(p);
  return {goal:p.request,criteria:spec.examples,checks:spec.command.map((argv,i)=>({id:'node-test-'+(i+1),label:argv.join(' ')}))};
}
export async function run(content,p,capture,context={}) {
  const spec=acceptance(p), checks=requirements(p).checks;
  const evidence={status:'blocked',candidateHash:typeof content==='string'?sha(content):null,definitionDigest:definition(p),
    acceptance:spec,requirementRevision:context.requirementRevision??1,fileHashes:{},executions:[],
    results:checks.map(c=>({...c,status:'blocked',expected:0,actual:null})),exitCode:null};
  try {
    const files=artifact(content,p);
    evidence.fileHashes=hashes(files);
    await executeChecks(files,spec,evidence.executions);
    evidence.results=evidence.executions.map((e,i)=>({...checks[i],expected:0,actual:e.exitCode,
      status:e.exitCode===0?'passed':'failed',detail:e.exitCode===0 ? e.stdout || 'Process exited 0.' : (e.stderr || e.stdout || 'Process exited '+e.exitCode)}));
    evidence.exitCode=evidence.executions.find(e=>e.exitCode!==0)?.exitCode??0;
    evidence.status=evidence.exitCode===0?'passed':'failed';
    if (capture) capture(files);
  } catch(error) { evidence.reason=String(error.message).slice(0,500); }
  return evidence;
}
export function preview(files) {
  const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>Checked JavaScript sources</title>'+
    policy(files).editableFiles.map(n=>'<h2>'+escape(n)+'</h2><pre>'+escape(files[n])+'</pre>').join('')+'</html>';
}

// Used for both the live gate and offline receipt verification.
export function matchesExecution(e, src, candidate, revision) {
  if (e.requirementRevision!==revision || canonical(e.acceptance)!==canonical(src.acceptance) || !candidate.content) return false;
  let edits;
  try { edits=JSON.parse(candidate.content); } catch {return false;}
  if (canonical(edits)!==candidate.content || sha(candidate.content)!==candidate.hash || !equalKeys(edits,src.editableFiles) ||
      Object.values(edits).some(value=>typeof value!=='string')) return false;
  const expected={...src.files,...hashes(edits)};
  if (canonical(e.fileHashes)!==canonical(expected) || e.executions?.length!==src.acceptance.command.length) return false;
  for (const [i,x] of e.executions.entries()) {
    if (canonical(x.command)!==canonical(src.acceptance.command[i]) || x.shell!==false || x.cwd!==src.acceptance.cwd ||
        x.image!==src.acceptance.imageId || !validIsolation(x.isolation) || !Number.isInteger(x.exitCode) || x.exitCode<0 ||
        e.results[i].id!=='node-test-'+(i+1) || e.results[i].actual!==x.exitCode || e.results[i].status!==(x.exitCode===0?'passed':'failed')) return false;
  }
  const code=e.executions.find(x=>x.exitCode!==0)?.exitCode??0;
  return e.exitCode===code && e.status===(code===0?'passed':'failed');
}
export function validIsolation(i) {
  return i?.network==='none' && i.rootReadOnly===true && i.projectReadOnly===true && i.privileged===false &&
    i.user==='65534:65534' && i.noNewPrivileges===true && i.capDrop?.includes('ALL') && i.scratch==='/tmp' && i.mountCount===1;
}

