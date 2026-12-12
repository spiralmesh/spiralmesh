// The controller owns records beside (never inside) each worker's writable tree.
// No provider credentials, prompts or subprocess handles enter these records.
import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonical } from './canon.js';
import { privateDirectory } from './terminal-bridge.js';
import { applyReviewedFiles } from './apply-reviewed.js';

const limits = {entries: 2048, file: 2 * 1024 * 1024, total: 8 * 1024 * 1024};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const treeDigest = files => sha(canonical(files));
const reason = code => Object.assign(new Error(code), {code});
const missing = e => e.code === 'ENOENT';

function portable(name) {
  if (typeof name !== 'string' || !name || name.length > 240) throw reason('INVALID_PATH');
  const parts = name.split('/');
  if (parts.length > 24 || parts.some(p => !/^[A-Za-z0-9_.@+ -]+$/.test(p) ||
    /[. ]$/.test(p) || /^ /.test(p) || ['..','.','__proto__','constructor','prototype'].includes(p) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p))) throw reason('INVALID_PATH');
}

function validateScope(files, writablePaths) {
  if (!files || ![Object.prototype,null].includes(Object.getPrototypeOf(files)) ||
      !Array.isArray(writablePaths) || !writablePaths.length || writablePaths.length > limits.entries ||
      new Set(writablePaths).size !== writablePaths.length) throw reason('INVALID_SCOPE');
  const names = new Set([...Object.keys(files), ...writablePaths]);
  if (!names.size || names.size > limits.entries) throw reason('INVALID_SCOPE');
  const casing = new Map(), directories = new Set();
  let total = 0;
  for (const name of names) {
    portable(name);
    const parts = name.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const part = parts.slice(0, i).join('/');
      const prior = casing.get(part.toLowerCase());
      if (prior && prior !== part) throw reason('AMBIGUOUS_PATH');
      casing.set(part.toLowerCase(),part);
      if (i < parts.length) directories.add(part);
    }
    if (Object.hasOwn(files,name)) {
      const v = files[name];
      if (typeof v !== 'string' || !v.isWellFormed()) throw reason('INVALID_TEXT');
      const size = Buffer.byteLength(v);
      total += size;
      if (size > limits.file || total > limits.total) throw reason('SIZE_LIMIT');
    }
  }
  if ([...names].some(name => directories.has(name))) throw reason('AMBIGUOUS_PATH');
  return {names, directories};
}

function plainDir(dir) {
  const stat = fs.lstatSync(dir);
  const actual = path.normalize(fs.realpathSync.native(dir));
  const expected = path.resolve(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      (process.platform === 'win32' ? actual.toLowerCase() !== expected.toLowerCase() : actual !== expected)) {
    throw reason('UNSAFE_DIRECTORY');
  }
}

function syncDir(dir) {
  if (process.platform === 'win32') return; // Node does not expose FlushFileBuffers for a Windows directory.
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeExclusive(target, bytes) {
  const fd = fs.openSync(target, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function publish(dir, name, record) {
  const temp = path.join(dir, '.pending-' + randomUUID());
  try {
    writeExclusive(temp, JSON.stringify(record));
    fs.renameSync(temp, path.join(dir, name));
    syncDir(dir);
  } finally { fs.rmSync(temp, {force:true}); }
}

function readText(file) {
  const before = fs.lstatSync(file, {bigint:true});
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limits.file)) throw reason('UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const info = fs.fstatSync(fd, {bigint:true});
    if (info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size) throw reason('UNSTABLE_FILE');
    const bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) throw reason('UNSTABLE_FILE');
      offset += n;
    }
    const after = fs.fstatSync(fd,{bigint:true});
    if (after.size !== info.size || after.mtimeNs !== info.mtimeNs || after.ctimeNs !== info.ctimeNs ||
        after.nlink !== 1n) throw reason('UNSTABLE_FILE');
    const content = bytes.toString('utf8');
    if (!Buffer.from(content).equals(bytes)) throw reason('INVALID_TEXT');
    return content;
  } finally { fs.closeSync(fd); }
}

function capture(dir, baseline, writablePaths) {
  const {names, directories} = validateScope(baseline,writablePaths);
  const result = Object.create(null);
  let bytes = 0;
  function walk(relative) {
    const parent = path.join(dir, relative);
    plainDir(parent);
    for (const entry of fs.readdirSync(parent, {withFileTypes:true})) {
      const key = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory() && directories.has(key)) walk(key);
      else if (entry.isFile() && names.has(key)) {
        const text = readText(path.join(dir,key));
        bytes += Buffer.byteLength(text);
        if (bytes > limits.total) throw reason('SIZE_LIMIT');
        result[key] = text;
      }
      else throw reason('OUT_OF_SCOPE_PATH');
    }
  }
  walk('');
  validateScope(result, writablePaths);
  for (const name of Object.keys(baseline)) {
    if (!writablePaths.includes(name) && result[name] !== baseline[name]) throw reason('PROTECTED_PATH_CHANGED');
  }
  return result;
}

function snapshot(files) { return {files, digest:treeDigest(files)}; }
function record(dir, name) { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); }

export class AttemptFiles {
  #pending = new Map();
  constructor(dataDir) {
    fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
    this.root = privateDirectory(dataDir, 'attempt-files');
  }

  applyReviewed(input) {
    return applyReviewedFiles(input,validateScope);
  }

  #paths(jobId, attemptId) {
    if (![jobId,attemptId].every(v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v))) throw reason('INVALID_ID');
    const dir = path.join(this.root, sha(canonical([jobId,attemptId])));
    return {dir, directory:path.join(dir, 'work')};
  }

  // Only the native recovery supervisor can establish that its durable launch
  // intent is still absent. Ordinary callers always receive a new directory.
  prepare({jobId, attemptId, files, writablePaths}, assertUnlaunched) {
    validateScope(files, writablePaths);
    const {dir, directory} = this.#paths(jobId, attemptId);
    try { fs.mkdirSync(dir, {mode:0o700}); }
    catch(error) {
      if(error.code!=='EEXIST' || typeof assertUnlaunched!=='function')throw error;
      assertUnlaunched();
      this.#verifyPristinePreparation(dir,directory,{jobId,attemptId,files,writablePaths});
      assertUnlaunched();
      // Preserve the first preparation as evidence. A retry receives a new tree,
      // fresh input directory, fresh session, and fresh in-memory permissions.
      fs.renameSync(dir,dir+'.unlaunched-'+randomUUID());
      fs.mkdirSync(dir,{mode:0o700});
    }
    fs.mkdirSync(directory, {mode:0o700});
    for (const [name, content] of Object.entries(files)) {
      const dest = path.join(directory, name);
      fs.mkdirSync(path.dirname(dest), {recursive:true, mode:0o700});
      writeExclusive(dest, content);
    }
    const base = snapshot(files);
    publish(dir,'approved.json',{jobId,attemptId,writablePaths,...base});
    publish(dir,'consistent.json',base);
    const result={directory,digest:base.digest};
    if(typeof assertUnlaunched==='function'){
      const created=fs.lstatSync(dir,{bigint:true});
      result.sealLaunch=()=>{
        const current=fs.lstatSync(dir,{bigint:true});
        if(current.dev!==created.dev || current.ino!==created.ino)throw reason('PREPARATION_REPLACED');
        writeExclusive(path.join(dir,'native-launch.json'),JSON.stringify({jobId,attemptId}));
        syncDir(dir);
      };
    }
    return result;
  }

  #verifyPristinePreparation(dir,directory,{jobId,attemptId,files,writablePaths}) {
    plainDir(dir);
    const allowedFiles=new Set(['approved.json','consistent.json']);
    const inputFiles=Object.fromEntries(writablePaths.filter(p=>Object.hasOwn(files,p)).map(p=>[p,files[p]]));
    const fail=()=>{throw reason('PREPARATION_CHANGED');};
    for(const e of fs.readdirSync(dir,{withFileTypes:true})){
      const location=path.join(dir,e.name);
      if(allowedFiles.has(e.name)){
        const stat=fs.lstatSync(location);
        if(!stat.isFile() || stat.nlink!==1 || stat.size>16*1024*1024)fail();
      } else if(e.name==='work' && e.isDirectory()) {
        continue;
      } else if(/^native-input-[a-zA-Z0-9]{6}$/.test(e.name) && e.isDirectory()) {
        if(treeDigest(capture(location,inputFiles,writablePaths))!==treeDigest(inputFiles))fail();
      } else if(/^claude-control-[a-zA-Z0-9]{6}$/.test(e.name) && e.isDirectory()) {
        plainDir(location);
        // A launch specification, stop, pending token file or unrecognized
        // artifact makes this an uncertain preparation. Never adopt it.
        for(const f of fs.readdirSync(location,{withFileTypes:true})){
          const stat=fs.lstatSync(path.join(location,f.name));
          if(!['mcp.json','settings.json'].includes(f.name) || !stat.isFile() || stat.nlink!==1 || stat.size>2*1024*1024)fail();
        }
      } else fail();
    }
    const {approved,prior}=this.#read(dir);
    const digest=treeDigest(files);
    if(approved.jobId!==jobId || approved.attemptId!==attemptId || approved.digest!==digest || prior.digest!==digest ||
        canonical(approved.writablePaths)!==canonical(writablePaths) || treeDigest(capture(directory,files,writablePaths))!==digest)fail();
  }

  #read(dir) {
    plainDir(dir);
    const approved = record(dir,'approved.json');
    validateScope(approved.files, approved.writablePaths);
    if (approved.digest !== treeDigest(approved.files)) throw reason('INVALID_BASELINE');
    const prior = record(dir,'consistent.json');
    if (prior.digest !== treeDigest(prior.files)) throw reason('INVALID_SNAPSHOT');
    return {approved, prior};
  }

  saveCandidate({jobId,attemptId,files}) {
    const {dir,directory} = this.#paths(jobId,attemptId);
    const {approved} = this.#read(dir);
    if (fs.existsSync(path.join(dir,'fenced.json'))) throw reason('ATTEMPT_FENCED');
    const current = capture(directory,approved.files,approved.writablePaths);
    validateScope(files,approved.writablePaths);
    for (const name of new Set([...Object.keys(current), ...Object.keys(files)])) {
      if (current[name] !== files[name] && !approved.writablePaths.includes(name)) throw reason('PROTECTED_PATH_CHANGED');
    }
    for (const name of approved.writablePaths) {
      if (current[name] === files[name]) continue;
      const target = path.join(directory,name);
      if (!Object.hasOwn(files,name)) { fs.unlinkSync(target); continue; }
      fs.mkdirSync(path.dirname(target), {recursive:true,mode:0o700});
      plainDir(path.dirname(target));
      const tmp = path.join(path.dirname(target),'.pending-' + randomUUID());
      try { writeExclusive(tmp, files[name]); fs.renameSync(tmp,target); }
      finally { fs.rmSync(tmp,{force:true}); }
    }
    const next = snapshot(capture(directory,approved.files,approved.writablePaths));
    if (next.digest !== treeDigest(files)) throw reason('UNSTABLE_TREE');
    publish(dir,'consistent.json',next);
    return {digest:next.digest};
  }

  // Call only at a trusted native completed-write boundary. A stable-looking
  // prefix alone cannot establish completion of a write that was interrupted.
  observeSaved({jobId,attemptId,writesSettled,commandsSettled}) {
    const {dir,directory} = this.#paths(jobId,attemptId);
    const {approved,prior} = this.#read(dir);
    if (fs.existsSync(path.join(dir,'fenced.json'))) throw reason('ATTEMPT_FENCED');
    if (writesSettled !== true || commandsSettled !== true) return {...prior,status:'ambiguous'};
    try {
      const next = snapshot(capture(directory,approved.files,approved.writablePaths));
      if (next.digest !== treeDigest(capture(directory,approved.files,approved.writablePaths))) throw reason('UNSTABLE_TREE');
      publish(dir,'consistent.json',next);
      return {...next,status:'observed'};
    } catch { return {...prior,status:'ambiguous'}; }
  }

  fenceAndCapture({jobId,attemptId,reconcile}) {
    const paths = this.#paths(jobId,attemptId);
    if (this.#pending.has(paths.dir)) return this.#pending.get(paths.dir);
    const pending = this.#fenced(paths, reconcile);
    this.#pending.set(paths.dir,pending);
    const clear = () => this.#pending.delete(paths.dir);
    pending.then(clear,clear);
    return pending;
  }

  async #fenced({dir,directory}, reconcile) {
    const {approved,prior} = this.#read(dir);
    const {jobId,attemptId} = approved;
    try {
      writeExclusive(path.join(dir,'fenced.json'), JSON.stringify({jobId,attemptId}));
      syncDir(dir);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const result = record(dir,'capture.json');
        if (result.digest !== treeDigest(result.files)) throw reason('INVALID_SNAPSHOT');
        return result;
      } catch (e) {
        if (!missing(e)) throw e;
        return {jobId,attemptId,...prior,status:'ambiguous',reason:'reconciliation_incomplete'};
      }
    }
    let result, settled = null;
    try {
      settled = await reconcile();
      if (!settled || settled.writerStopped !== true || settled.writesSettled !== true ||
          settled.commandsSettled !== true) throw reason('UNSETTLED_WORK');
      const next = snapshot(capture(directory, approved.files, approved.writablePaths));
      if (next.digest !== treeDigest(capture(directory, approved.files, approved.writablePaths))) throw reason('UNSTABLE_TREE');
      result = {jobId,attemptId,...next,status:'captured'};
    } catch (error) {
      const known = ['UNSETTLED_WORK','PROTECTED_PATH_CHANGED','OUT_OF_SCOPE_PATH','UNSTABLE_FILE',
        'UNSTABLE_TREE','UNSAFE_FILE','UNSAFE_DIRECTORY','INVALID_TEXT','SIZE_LIMIT'];
      // A confirmed stop is kept apart from the unsettled work, so a hold can say which of the two happened.
      result = {jobId,attemptId,...prior,status:'ambiguous',reason:known.includes(error.code) ? error.code : 'reconciliation_failed',
        ...(settled?.writerStopped === true ? {writerStopped:true} : {})};
    }
    publish(dir,'capture.json',result);
    return result;
  }
}
