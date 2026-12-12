// beta.10 connector build (DESIGN-CONNECTOR-001-r2 3.10 and 7.6, builder D): a beta.9 data folder opened by this release.
// test/fixtures/b9-store was made once with the frozen beta.9 source (b461e93; MANIFEST.json says how): one state.json with
// an ordinary job, a cloud card job held after its review failed and a local trial job waiting for its repair's Start, none
// of them closed, so a reopened engine regenerates their receipts through connectionDescription, attemptView, #billing and
// recoveryTrialUsage, which the connector work changes for connector cards only. Each receipt and checkpoint beta.9
// exported is kept byte for byte, serialized as src/server.js serves them. This engine must re-export the same bytes.
// Offline: the reopened engine dispatches nothing; no provider, account, key or client is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JobEngine, verifyReceipt } from '../src/jobs.js';
import { FileStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { connectorDataIn } from '../src/connector-receipts.js';

const fixture = new URL('./fixtures/b9-store/', import.meta.url);
const read = name => readFile(new URL(name, fixture));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(await read('MANIFEST.json'));

async function reopened(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sm-b9-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await copyFile(new URL('state.json', fixture), path.join(dir, 'state.json'));
  // The clock of the beta.9 export: a receipt of a job outside a project names its export time.
  const clock = () => Date.parse(manifest.exportedAt);
  const dispatched = [];
  const refuse = kind => ({ call: async () => { dispatched.push(kind); throw Object.assign(Error('no dispatch in this test'), { kind: 'not_sent' }); } });
  const engine = new JobEngine({ personVerifier: async () => ({ ok: false }), vault: new MemoryVault(), store: new FileStore(dir), clock,
    workers: { fake: createFakeWorker(), openai_compat: refuse('openai_compat'), anthropic: refuse('anthropic'), ollama: refuse('ollama') },
    newId: prefix => prefix + '-reopened' });
  await engine.init();
  return { engine, dir, dispatched };
}

test('the beta.9 store fixture is the one MANIFEST.json describes', async () => {
  assert.equal(manifest.format, 'spiralmesh.b9-store-fixture.v1');
  assert.match(manifest.madeWith, /b461e938c7edd727e36274be13136b8f63c28e29/);
  assert.equal(sha(await read('state.json')), manifest.state.sha256);
  assert.deepEqual(manifest.jobs.map(j => j.kind), ['ordinary job with stand-in workers', 'cloud card job (rc-native-cloud-v1)', 'local trial job (rc-native-local-v1)']);
  for (const job of manifest.jobs) {
    assert.equal(sha(await read(job.receipt)), job.receiptSha256, job.receipt);
    assert.equal(sha(await read(job.checkpoint)), job.checkpointSha256, job.checkpoint);
  }
  // None is closed with a frozen receipt, except the ordinary job, which never freezes one: every receipt is regenerated.
  const state = JSON.parse(await read('state.json'));
  for (const job of manifest.jobs) assert.equal(state.jobs[job.id].frozenReceipt, undefined, job.id);
  assert.deepEqual(manifest.jobs.map(j => [j.status, j.blocked]), [['complete', null], ['paused', 'provider_error'], ['running', null]]);
});

test('a beta.9 data folder opened by this release re-exports every receipt and checkpoint byte for byte', async t => {
  const state = JSON.parse(await read('state.json'));
  const { engine, dispatched } = await reopened(t);
  for (const job of manifest.jobs) {
    const receipt = await engine.receipt(job.id), checkpoint = engine.checkpoint(job.id);
    assert.equal(JSON.stringify(receipt, null, 2), (await read(job.receipt)).toString('utf8'), job.kind + ': the receipt');
    assert.equal(JSON.stringify(checkpoint), (await read(job.checkpoint)).toString('utf8'), job.kind + ': the checkpoint');
    const verdict = await verifyReceipt(receipt, checkpoint);
    assert.deepEqual([verdict.ok, verdict.anchored], [true, true], job.kind + ': ' + JSON.stringify(verdict));
    // Reopening adds nothing to the record and changes no job: no event, no status, no draft.
    const live = engine.state.jobs[job.id];
    assert.equal(live.events.length, state.jobs[job.id].events.length, job.kind + ': events');
    assert.deepEqual([live.status, live.blocked?.reason ?? null], [job.status, job.blocked], job.kind + ': status');
    // An old receipt carries no connector data, so verifyReceipt never takes the connector rules for it.
    assert.equal(connectorDataIn(receipt), false, job.kind);
    for (const a of receipt.attempts) for (const field of ['lane', 'connectorClient', 'connector', 'company']) assert.equal(Object.hasOwn(a, field), false, job.kind + ': ' + field);
    for (const c of receipt.connections) assert.equal(Object.hasOwn(c, 'connector'), false, job.kind + ': a connection');
  }
  assert.deepEqual(dispatched, [], 'nothing was dispatched');
});

test('the re-exports stay byte for byte after a second reopen of the same folder', async t => {
  const first = await reopened(t);
  const again = new JobEngine({ personVerifier: async () => ({ ok: false }), vault: new MemoryVault(), store: new FileStore(first.dir),
    clock: () => Date.parse(manifest.exportedAt), workers: { fake: createFakeWorker() }, newId: prefix => prefix + '-again' });
  await again.init();
  for (const job of manifest.jobs) {
    assert.equal(JSON.stringify(await again.receipt(job.id), null, 2), (await read(job.receipt)).toString('utf8'), job.kind);
    assert.equal(JSON.stringify(again.checkpoint(job.id)), (await read(job.checkpoint)).toString('utf8'), job.kind);
  }
});
