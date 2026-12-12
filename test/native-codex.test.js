import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {atomicNativeSave} from '../src/native-save.js';

// SPIRALMESH no longer starts Codex (plan 2, Phase 1): the managed Codex launch and the pinned Codex client are out of the
// package, and test/b10-p1-codex-removed.test.js checks that nothing finds or starts Codex. The save function that the
// Claude Code supervisor uses (src/native-save.js) keeps its test here.
test('protected and expired synthetic saves preserve existing bytes',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sm-no-save-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'index.js'),'original');
  assert.throws(()=>atomicNativeSave(dir,['index.js'],{path:'other.js',content:'x'},()=>{}));
  assert.throws(()=>atomicNativeSave(dir,['index.js'],{path:'index.js',content:'x'},()=>{throw Error('expired');}));
  assert.deepEqual(fs.readdirSync(dir),['index.js']);assert.equal(fs.readFileSync(path.join(dir,'index.js'),'utf8'),'original');
});
