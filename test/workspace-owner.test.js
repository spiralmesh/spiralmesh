import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openLocal} from '../bin/controlled-service.mjs';

test('one workspace serves from one process and can reopen after its owner exits',async()=>{
  const parent=await realpath(tmpdir());
  const dir=await mkdtemp(path.join(parent,'sm-workspace-owner-'));
  let first, next;
  try {
    first=await openLocal(dir,undefined,['--workspace','--demo']);
    await assert.rejects(openLocal(dir,undefined,['--workspace','--demo']),/writer lock|already open/);
    assert.equal((await first.json('/api/state')).standInCallsThisProcess,0);
    await first.close();first=null;
    next=await openLocal(dir,undefined,['--workspace','--demo']);
    assert.equal((await next.json('/api/state')).standInCallsThisProcess,0);
  } finally {
    if(first) await first.close();
    if(next) await next.close();
    assert.equal(path.dirname(await realpath(dir)),parent);
    await rm(dir,{recursive:true});
  }
});
