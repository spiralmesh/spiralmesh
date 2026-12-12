import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { anthropic } from '../src/adapters/models.js';
import { providerFailure } from '../src/provider-diagnostic.js';
import { DEVELOPER_FILES, DEVELOPER_REQUESTS } from '../src/developer-project.js';
import { verifyReceipt } from '../src/jobs.js';
import { setup, fakes, start, PERSON } from './job_helpers.js';

test('provider diagnostics use local categories and retain only numeric metering', () => {
  assert.deepEqual(providerFailure({kind:'unrecognized',message:'private upstream detail',status:'bad',usage:{bad:'ignored'}}),
    {kind:'uncertain',status:null,message:'The outcome of the request is unknown.',usage:null});
  assert.deepEqual(providerFailure({kind:'provider_error',status:503,usage:{inputTokens:10,outputTokens:5,cachedInputTokens:2,other:'ignored'}}).usage,
    {inputTokens:10,outputTokens:5,cachedInputTokens:2});
});

test('error bodies are discarded before reading; a replacement completes and its receipt survives Forget and restart', async t => {
  let intercepted = 0, discarded = 0;
  t.mock.method(globalThis,'fetch',async () => {
    intercepted++;
    return {status:503,body:{async cancel(){discarded++;},
      getReader(){throw Error('Failure body must stay unread');}}};
  });
  const files = Object.fromEntries(await Promise.all(DEVELOPER_FILES.map(async n => [n,
    await readFile(new URL('../examples/developer-seed-library/'+n,import.meta.url),'utf8')])));
  const {engine,store,vault} = setup({workers:{anthropic},syntheticTransport:true});
  const {c,x} = await fakes(engine);
  const syntheticKey = 'OFFLINE-TEST-CREDENTIAL-'.repeat(20);
  const b = await engine.addConnection(PERSON,{kind:'anthropic',model:'claude-sonnet-5-5',
    baseUrl:'https://api.anthropic.com',key:syntheticKey,maxOutputTokens:1024});
  const j = await start(engine,b,c,{projectId:'static-project-repair',project:{files,request:DEVELOPER_REQUESTS[0]},
    autoContinue:true,backups:[x.id],caps:{maxCostUsd:.1,maxCalls:4}});
  assert.equal(intercepted,1);
  assert.equal(discarded,1);
  assert.equal(j.status,'complete');
  const cp = engine.checkpoint(j.id), receipt = await engine.receipt(j.id);
  assert.deepEqual(receipt.attempts[0].error,{kind:'provider_error',status:503,message:'The provider could not complete the request.'});
  assert.equal(receipt.handoffs.length,1);
  assert.ok(Number(receipt.billing.unknownLiabilityUsd)>0);
  assert.equal(receipt.attempts[0].costState,'unknown');
  assert.ok(!JSON.stringify(await store.load()).includes(syntheticKey.slice(0,40)));
  assert.ok(!JSON.stringify(receipt).includes(syntheticKey.slice(0,40)));
  await engine.forgetKey(PERSON,b.id);
  assert.equal(vault.list().length,0);
  const restarted = setup({store}).engine;
  await restarted.init();
  assert.deepEqual(await restarted.receipt(j.id),receipt);
  assert.deepEqual(restarted.checkpoint(j.id),cp);
  assert.ok((await verifyReceipt(receipt,cp)).anchored);

  // Simulate an older saved diagnostic with ordinary upstream prose. No key is needed to migrate it.
  const legacy = store.data.jobs[j.id];
  legacy.attempts[0].error.message = 'retired provider diagnostic';
  legacy.frozenReceipt.attempts[0].error.message = 'retired provider diagnostic';
  const migrated = setup({store}).engine;
  await migrated.init();
  const cleaned = await migrated.receipt(j.id);
  assert.ok(!JSON.stringify(await store.load()).includes('retired provider diagnostic'));
  assert.deepEqual(cleaned.billing,receipt.billing);
  assert.equal(cleaned.attempts.length,receipt.attempts.length);
  assert.ok(cleaned.events.some(e=>e.type==='diagnostics.minimized'));
  assert.ok((await verifyReceipt(cleaned,migrated.checkpoint(j.id))).anchored);
  const again = setup({store}).engine;
  await again.init();
  assert.deepEqual(await again.receipt(j.id),cleaned);
});
