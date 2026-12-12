// Apply only the reviewed paths in a single-user local project. Every existing
// target is first moved into a transaction journal, then checked again there.
// An exclusive hard-link install refuses a filename claimed by another writer.
import * as fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonical } from './canon.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const has = (v,k) => Object.hasOwn(v,k);
function forceWrite(target, bytes) {
  const fd = fs.openSync(target,'wx',0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function checkedDir(dir) {
  const s = fs.lstatSync(dir);
  const real = fs.realpathSync.native(dir);
  const expected = path.resolve(dir);
  if (!s.isDirectory() || s.isSymbolicLink() ||
      (process.platform === 'win32' ? expected.toLowerCase() !== real.toLowerCase() : expected !== real)) throw Error('UNSAFE_DIRECTORY');
}
function inspect(target) {
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2*1024*1024) return 'unsafe';
    return sha(fs.readFileSync(target));
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function parent(owner, name, create=false) {
  let dir = owner;
  for (const part of name.split('/').slice(0,-1)) {
    dir = path.join(dir,part);
    if (create) { try { fs.mkdirSync(dir,{mode:0o700}); } catch(e) { if (e.code !== 'EEXIST') throw e; } }
    try { checkedDir(dir); } catch(e) { if (e.code !== 'ENOENT') throw e; return false; }
  }
  return true;
}
function restoreLink(src,dest) {
  fs.linkSync(src,dest);
  fs.unlinkSync(src);
}
function clearJournal(dir, planned) {
  for (const name of planned) fs.rmSync(path.join(dir,name),{force:true});
  fs.rmdirSync(dir);
}

// validateScope is the same strict relative-path/schema check as attempt capture.
export function applyReviewedFiles({ownerDir, baselineFiles, finalFiles, writablePaths, reviewedTreeDigest}, validateScope) {
  validateScope(baselineFiles,writablePaths);
  validateScope(finalFiles,writablePaths);
  if (sha(canonical(finalFiles)) !== reviewedTreeDigest) throw Error('STALE_REVIEW');
  const owner = path.resolve(ownerDir);
  checkedDir(owner);
  const names = [...new Set([...Object.keys(baselineFiles),...Object.keys(finalFiles)])].sort();
  validateScope({...baselineFiles,...finalFiles},writablePaths);
  if (names.some(n=>n.split('/')[0].toLowerCase() === '.spiralmesh-apply')) throw Error('INVALID_PATH');
  const changes = names.filter(name=>baselineFiles[name] !== finalFiles[name]);
  if (changes.some(name=>!writablePaths.includes(name))) throw Error('PROTECTED_PATH_CHANGED');
  const journal = path.join(owner,'.spiralmesh-apply');
  if (fs.existsSync(journal)) return {status:'reconciliation_required', journal};
  const conflicts = [];
  for (const name of names) {
    try {
      const actual = parent(owner,name) ? inspect(path.join(owner,name)) : null;
      const expected = has(baselineFiles,name) ? sha(baselineFiles[name]) : null;
      if (actual !== expected) conflicts.push(name);
    } catch { conflicts.push(name); }
  }
  if (conflicts.length) return {status:'conflict',conflicts};
  if (!changes.length) return {status:'applied',changed:[]};
  try { fs.mkdirSync(journal,{mode:0o700}); }
  catch(e) { if(e.code === 'EEXIST') return {status:'reconciliation_required',journal}; throw e; }
  const items = changes.map((name,i)=>({name, target:path.join(owner,name), new:path.join(journal,'new-'+i),
    old:path.join(journal,'old-'+i), withdrawn:path.join(journal,'withdrawn-'+i), moved:false, installed:false}));
  const planned = ['plan.json', ...items.flatMap((_,i)=>['new-'+i,'old-'+i,'withdrawn-'+i])];
  let active;
  try {
    forceWrite(path.join(journal,'plan.json'),JSON.stringify({reviewedTreeDigest, changes:items.map(({name})=>({name,
      before:has(baselineFiles,name) ? sha(baselineFiles[name]) : null,after:has(finalFiles,name) ? sha(finalFiles[name]) : null}))}));
    for (const item of items) if (has(finalFiles,item.name)) forceWrite(item.new,finalFiles[item.name]);
    for (const item of items) {
      active = item;
      parent(owner,item.name,true);
      if (has(baselineFiles,item.name)) {
        fs.renameSync(item.target,item.old);
        item.moved = true;
        if (inspect(item.old) !== sha(baselineFiles[item.name])) throw Error('OWNER_CONFLICT');
        if (has(finalFiles,item.name)) fs.chmodSync(item.new,fs.statSync(item.old).mode & 0o777);
      }
      if (has(finalFiles,item.name)) {
        fs.linkSync(item.new,item.target);
        item.installed = true;
        fs.unlinkSync(item.new);
      }
    }
    for (const item of items) {
      active = item;
      if ((item.moved && inspect(item.old) !== sha(baselineFiles[item.name])) ||
          inspect(item.target) !== (has(finalFiles,item.name) ? sha(finalFiles[item.name]) : null)) throw Error('OWNER_CONFLICT');
    }
    for (const name of names) {
      if (!changes.includes(name)) {
        active = {name};
        if (!parent(owner,name) || inspect(path.join(owner,name)) !== sha(finalFiles[name])) throw Error('OWNER_CONFLICT');
      }
    }
  } catch {
    let needsHelp = false;
    for (const item of [...items].reverse()) {
      try {
        if (item.installed) {
          fs.renameSync(item.target,item.withdrawn);
          if (inspect(item.withdrawn) !== sha(finalFiles[item.name])) {
            restoreLink(item.withdrawn,item.target);
            needsHelp = true;
            continue;
          }
        }
        if (item.moved) restoreLink(item.old,item.target);
      } catch { needsHelp = true; }
    }
    if (needsHelp) return {status:'reconciliation_required',journal,conflicts:active ? [active.name] : []};
    clearJournal(journal,planned);
    return {status:'conflict',conflicts:active ? [active.name] : []};
  }
  clearJournal(journal,planned);
  return {status:'applied',changed:changes};
}
