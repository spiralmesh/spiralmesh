import { randomUUID } from 'node:crypto';
import { readFileSync, openSync, closeSync, fsyncSync, writeFileSync, renameSync, unlinkSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { safeProjectPath } from './javascript-project.js';

// The one way a native client's save reaches a private working copy: a complete UTF-8 file, only at a path the job allows,
// written to a temporary file, synced and renamed over the existing file while the attempt still holds its authority. The
// Claude Code supervisor (src/native-claude.js) saves through it. It moved here unchanged from src/native-codex.js when
// SPIRALMESH stopped starting Codex.
const samePath=(a,b)=>typeof a==='string' && typeof b==='string' && path.isAbsolute(a) && path.isAbsolute(b) &&
  (process.platform==='win32' ? path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase() : path.resolve(a)===path.resolve(b));

export function atomicNativeSave(dir,allowed,args,assertAuthority) {
  if (!args || !safeProjectPath(args.path) || !allowed.includes(args.path) || typeof args.content!=='string' || !args.content.isWellFormed() ||
      Object.keys(args).length!==2 || args.content.includes('\0') || Buffer.byteLength(args.content)>256*1024) throw Error('SAVE_REFUSED');
  const destination=path.join(dir,...args.path.split('/'));
  assertAuthority();
  const guard=()=>{
    const stat=lstatSync(destination);
    if(!samePath(realpathSync.native(destination),destination) || !stat.isFile() || stat.nlink!==1 || stat.size>256*1024) throw Error('SAVE_REFUSED');
  };
  guard();
  if (readFileSync(destination,'utf8')===args.content) return false;
  const temporary=path.join(path.dirname(destination),'.spiralmesh-save-'+randomUUID());
  const fd=openSync(temporary,'wx',0o600);
  try {
    try { writeFileSync(fd,args.content,'utf8');fsyncSync(fd); } finally {closeSync(fd);}
    assertAuthority();
    guard();
    renameSync(temporary,destination);
    return true;
  } finally {try {unlinkSync(temporary);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
