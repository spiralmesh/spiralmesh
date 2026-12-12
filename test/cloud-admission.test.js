// Model admission before any output is used (Codex's preflight). On the generic API
// path the first reply of a different model was admitted and became version 1 (cloud-admission-check.mjs, captured in
// cloud-admission-898f7a1.json). These tests replay that fixture as product tests: the existing OpenAI and Anthropic
// adapters, the ordinary job engine and an in-memory transport in place of the network. The stand-in worker writes the
// replies and the test chooses the model the provider reports. No key, account or provider is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { REPORTED_MODEL_IDS, canonicalModel, modelAdmission } from '../src/prices.js';
import { verifyReceipt } from '../src/jobs.js';
import { digest } from '../src/canon.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { setup, fakes, quiet, rev, fixturePrice, PERSON, FAKE_KEY } from './job_helpers.js';

const OPENAI = 'https://api.openai.com/v1';
const MINI = 'gpt-5.4-mini-2026-03-17';
const ANTHROPIC = 'https://api.anthropic.com';
const SONNET = 'claude-sonnet-5-5';

// The in-memory transport: every request is captured, the stand-in writes the content, `reported` picks the model id
// the "provider" returns for the n-th request (undefined leaves the field out).
function transport(t, reported) {
  const simulator = createFakeWorker();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    const payload = JSON.parse(opts.body);
    requests.push({ url: String(url), payload });
    const model = typeof reported === 'function' ? reported(requests.length) : reported;
    const named = model === undefined ? {} : { model };
    if (String(url) === ANTHROPIC + '/v1/messages') {
      assert.equal(opts.headers['x-api-key'], FAKE_KEY);
      const simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model },
        system: payload.system, user: payload.messages[0].content });
      return Response.json({ ...named, content: [{ type: 'text', text: simulated.text }], stop_reason: 'end_turn',
        usage: { input_tokens: simulated.usage.inputTokens, output_tokens: simulated.usage.outputTokens, service_tier: 'standard' } });
    }
    assert.equal(String(url), OPENAI + '/chat/completions');
    assert.equal(opts.headers.authorization, 'Bearer ' + FAKE_KEY);
    assert.equal(payload.service_tier, 'default');
    assert.ok(Number.isInteger(payload.max_completion_tokens));
    const simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model },
      system: payload.messages[0].content, user: payload.messages[1].content });
    return Response.json({ ...named, service_tier: 'default', choices: [{ message: { content: simulated.text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: simulated.usage.inputTokens, completion_tokens: simulated.usage.outputTokens } });
  });
  return requests;
}

// Codex's builder control: the priced OpenAI route builds, a stand-in checks, three calls, $0.10, five minutes.
async function builderJob(t, reported, { kind = 'openai_compat', ...options } = {}) {
  const requests = transport(t, reported);
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic }, ...options });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, kind === 'anthropic'
    ? { kind, model: SONNET, baseUrl: ANTHROPIC, key: FAKE_KEY, maxOutputTokens: 1024 }
    : { kind, model: MINI, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 1024 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  return { ...w, id: job.id, b, requests };
}

// A tampered receipt with its event chain, anchor and payload digest recomputed, so only the rule under test can refuse it.
async function resealed(receipt, change) {
  const altered = structuredClone(receipt);
  change(altered);
  let prev = '0'.repeat(64);
  for (const e of altered.events) {
    e.prev = prev;
    const { hash, ...body } = e;
    e.hash = await digest(body);
    prev = e.hash;
  }
  altered.anchor = { count: altered.events.length, head: prev };
  delete altered.payloadDigest;
  altered.payloadDigest = await digest(altered);
  return altered;
}

test('the matching control: a first reply that names the approved model is admitted and the job completes', async t => {
  const w = await builderJob(t, MINI);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.equal(w.requests.length, 1);
  assert.deepEqual(v.attempts[0].modelAdmission, { approved: MINI, reported: MINI, basis: 'exact' });
  const receipt = await w.engine.receipt(w.id);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  const forged = await resealed(receipt, r => { r.attempts[0].modelAdmission.reported = 'different-model-fixture'; });
  assert.equal((await verifyReceipt(forged)).reason, 'MODEL_ADMISSION');
  // The admission record must name the model the attempt itself records.
  const renamed = await resealed(receipt, r => { r.attempts[0].model = 'different-model-fixture'; });
  assert.equal((await verifyReceipt(renamed)).reason, 'MODEL_ADMISSION');
});

test('Codex fixture: a different model on the first reply makes no version, keeps its reservation as an uncertain charge and names the reason', async t => {
  const w = await builderJob(t, n => n === 1 ? 'different-model-fixture' : MINI);
  let v = w.engine.view(w.id);
  assert.equal(w.requests.length, 1);
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'model_not_admitted');
  assert.deepEqual(v.candidates, []);
  assert.equal(v.attempts.length, 1, 'no review and no other worker ran');
  const [refused] = v.attempts;
  assert.deepEqual([refused.state, refused.error.kind, refused.costState, refused.model, refused.reportedModel],
    ['failed', 'model_not_admitted', 'unknown', null, 'different-model-fixture']);
  assert.equal(refused.modelAdmission, undefined);
  assert.ok(refused.reservedMicros > 0);
  assert.equal(v.usage.unknownUsd, (refused.reservedMicros / 1e6).toFixed(4));
  assert.equal(v.billing.unknownLiabilityUsd, (refused.reservedMicros / 1e6).toFixed(6));
  assert.equal(v.usage.spentUsd, '0.0000');
  const receipt = await w.engine.receipt(w.id);
  const event = receipt.events.find(e => e.type === 'model.not_admitted');
  assert.deepEqual(event.data, { attemptId: refused.id, expected: MINI, reported: 'different-model-fixture', reason: 'mismatch' });
  assert.ok(receipt.events.findIndex(e => e.type === 'model.not_admitted') < receipt.events.findIndex(e => e.type === 'attempt.failed'));
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  for (const change of [
    r => { r.events.find(e => e.type === 'model.not_admitted').data.reported = MINI; },
    r => { delete r.attempts[0].reportedModel; },
    r => { r.attempts[0].state = 'executed'; },
    r => { r.attempts[0].model = 'different-model-fixture'; },
    r => { r.attempts[0].costState = 'measured'; },
    r => { r.attempts[0].modelAdmission = { approved: MINI, reported: 'different-model-fixture', basis: 'mapped' }; },
  ]) {
    const result = await verifyReceipt(await resealed(receipt, change));
    assert.deepEqual([result.ok, result.reason], [false, 'MODEL_ADMISSION']);
  }
  // Nothing is sent again on its own, and the person's Retry sends nothing either: another model's price may exceed the
  // reservation, so the reply holds every further paid call under the grant (Codex's review of 3dc77f8; until 0.8.8-beta.2
  // this Retry sent a second request and the job completed). The open charge stays counted and flagged.
  await quiet(w.engine);
  assert.equal(w.requests.length, 1);
  assert.equal(v.billing.unpricedExposure, true);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  v = w.engine.view(w.id);
  assert.equal(w.requests.length, 1);
  assert.deepEqual([v.status, v.blocked.reason, v.candidates, v.attempts.length], ['paused', 'unpriced_billing_tier', [], 1]);
  assert.equal(v.usage.unknownUsd, (refused.reservedMicros / 1e6).toFixed(4));
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

test('a reply that names no model admits nothing and records the missing id', async t => {
  const w = await builderJob(t, undefined);
  const v = w.engine.view(w.id);
  assert.equal(v.blocked.reason, 'model_not_admitted');
  assert.deepEqual(v.candidates, []);
  assert.equal(v.attempts[0].reportedModel, null);
  const receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.events.find(e => e.type === 'model.not_admitted').data.reason, 'missing');
  assert.equal((await verifyReceipt(receipt)).ok, true);
});

test('admission applies to the Anthropic adapter on the generic path as well', async t => {
  const w = await builderJob(t, 'claude-opus-5-5', { kind: 'anthropic' });
  const v = w.engine.view(w.id);
  assert.equal(w.requests.length, 1);
  assert.equal(v.blocked.reason, 'model_not_admitted');
  assert.deepEqual(v.candidates, []);
  const control = await builderJob(t, SONNET, { kind: 'anthropic' });
  assert.equal(control.engine.view(control.id).status, 'complete');
});

test('only the exact approved id or an entry of the explicit table is admitted; canonical forms never are', () => {
  assert.ok(Object.isFrozen(REPORTED_MODEL_IDS));
  assert.deepEqual(Object.keys(REPORTED_MODEL_IDS), [], 'no reported alias is documented for an approved route yet');
  assert.deepEqual(modelAdmission(REPORTED_MODEL_IDS, 'openai_compat', MINI, MINI), { admitted: true, basis: 'exact' });
  for (const reported of ['gpt-5.4-mini', 'gpt-5.4-mini-2026-04-01', 'GPT-5.4-MINI-2026-03-17', ' ' + MINI, 'openai/' + MINI]) {
    assert.equal(canonicalModel(reported), canonicalModel(MINI), 'canonicalModel joins ' + reported);
    assert.deepEqual(modelAdmission(REPORTED_MODEL_IDS, 'openai_compat', MINI, reported), { admitted: false, reason: 'mismatch' }, reported);
  }
  for (const reported of [undefined, null, '', 7]) assert.deepEqual(modelAdmission(REPORTED_MODEL_IDS, 'openai_compat', MINI, reported), { admitted: false, reason: 'missing' });
  const table = { ['openai_compat:' + MINI]: ['fixture-snapshot-id'] };
  assert.deepEqual(modelAdmission(table, 'openai_compat', MINI, 'fixture-snapshot-id'), { admitted: true, basis: 'mapped' });
  assert.deepEqual(modelAdmission(table, 'anthropic', MINI, 'fixture-snapshot-id'), { admitted: false, reason: 'mismatch' }, 'an entry belongs to one route');
  assert.deepEqual(modelAdmission({ constructor: ['x'] }, 'openai_compat', 'constructor', 'x').admitted, false);
});

test('an injected table entry is admitted by the engine, and a receipt can claim only the release table', async t => {
  const reportedModels = { ['openai_compat:' + MINI]: ['fixture-snapshot-id'] };
  const w = await builderJob(t, 'fixture-snapshot-id', { reportedModels });
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(v.attempts[0].modelAdmission, { approved: MINI, reported: 'fixture-snapshot-id', basis: 'mapped' });
  assert.equal(v.attempts[0].model, 'fixture-snapshot-id');
  const result = await verifyReceipt(await w.engine.receipt(w.id));
  assert.deepEqual([result.ok, result.reason], [false, 'MODEL_ADMISSION']);
});

// Review A, problem 1: a provider, or anything answering for it, echoes the saved key in a reported field. Nothing
// reported is recorded before that screen: the reply is refused unread, the reported model is kept only as a marker, the
// reservation stays counted as an uncertain charge and the job stops; the key reaches no view, event, state or receipt.
const REDACTED = '[redacted: a saved credential]';
const keyFree = (w, id, key) => {
  for (const [where, text] of [['view', JSON.stringify(w.engine.view(id))], ['state', JSON.stringify(w.engine.state)],
    ['saved state', JSON.stringify(w.store.data)], ['events', JSON.stringify(w.engine.state.jobs[id].events)]])
    assert.equal(text.includes(key), false, 'the key is in the ' + where);
};

test('a saved key echoed as the reported model is never recorded; the reply is refused unread and the job stops', async t => {
  const w = await builderJob(t, FAKE_KEY);
  const v = w.engine.view(w.id);
  assert.equal(w.requests.length, 1);
  assert.equal(w.requests[0].payload.messages.some(m => m.content.includes(FAKE_KEY)), false, 'control: the key travels in the header only');
  assert.equal(v.status, 'stopped');
  assert.deepEqual(v.candidates, []);
  const [refused] = v.attempts;
  assert.deepEqual([refused.state, refused.error.kind, refused.costState, refused.model, refused.reportedModel],
    ['refused_output', 'model_not_admitted', 'unknown', null, REDACTED]);
  assert.equal(v.usage.unknownUsd, (refused.reservedMicros / 1e6).toFixed(4));
  keyFree(w, w.id, FAKE_KEY);
  const receipt = await w.engine.receipt(w.id);
  assert.equal(JSON.stringify(receipt).includes(FAKE_KEY), false);
  assert.deepEqual(receipt.events.find(e => e.type === 'model.not_admitted').data,
    { attemptId: refused.id, expected: MINI, reported: REDACTED, reason: 'credential' });
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  for (const change of [
    r => { r.events.find(e => e.type === 'model.not_admitted').data.reason = 'mismatch'; },
    r => { r.attempts[0].reportedModel = 'different-model-fixture'; r.events.find(e => e.type === 'model.not_admitted').data.reported = 'different-model-fixture'; },
    r => { r.attempts[0].state = 'failed'; },
  ]) {
    const result = await verifyReceipt(await resealed(receipt, change));
    assert.deepEqual([result.ok, result.reason], [false, 'MODEL_ADMISSION']);
  }
  // A reply whose reported model is a saved key names no admitted model either, so it holds every further paid call under
  // the grant (Codex's review of 3dc77f8): resuming the stopped job sends nothing. Until 0.8.8-beta.2 the Resume dispatched again.
  assert.equal(v.billing.unpricedExposure, true);
  await w.engine.resume(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  assert.deepEqual([w.requests.length, w.engine.view(w.id).status, w.engine.view(w.id).blocked?.reason], [1, 'paused', 'unpriced_billing_tier']);
  keyFree(w, w.id, FAKE_KEY);
});

test('a saved key in the reported billing tier is screened the same way before anything is recorded', async t => {
  // A loopback compatible server with a fixture tariff: its tier is not checked by the transport, so the reply reaches
  // the engine with the key in the tier and the approved model named.
  const base = 'http://127.0.0.1:9/v1', model = 'fixture-local-model';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return Response.json({ model, service_tier: 'tier-' + FAKE_KEY, choices: [{ message: { content: '{"ack":"x","candidate":"y"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } });
  });
  const w = setup({ workers: { openai_compat: openaiCompat }, prices: fixturePrice('openai_compat', model, base, 1, 5) });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model, baseUrl: base, key: FAKE_KEY, maxOutputTokens: 256 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const v = w.engine.view(job.id);
  assert.equal(requests.length, 1);
  assert.equal(v.status, 'stopped');
  assert.deepEqual([v.attempts[0].state, v.attempts[0].reportedModel, v.attempts[0].costState], ['refused_output', REDACTED, 'unknown']);
  assert.deepEqual(v.candidates, []);
  keyFree(w, job.id, FAKE_KEY);
  assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true);
});

test('a saved key in the reported tier of an unusable reply is screened the same way', async t => {
  // Codex's billing review of b313812, problem 1: an unusable reply now carries its tier to the engine, which screens it as it
  // screens a usable reply's. The same loopback server answers with no message text; nothing is priced or recorded from it.
  const base = 'http://127.0.0.1:9/v1', model = 'fixture-local-model';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return Response.json({ model, service_tier: 'tier-' + FAKE_KEY, choices: [{ message: { content: null }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } });
  });
  const w = setup({ workers: { openai_compat: openaiCompat }, prices: fixturePrice('openai_compat', model, base, 1, 5) });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model, baseUrl: base, key: FAKE_KEY, maxOutputTokens: 256 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const v = w.engine.view(job.id);
  assert.equal(requests.length, 1);
  assert.deepEqual([v.status, v.attempts[0].state, v.attempts[0].error.kind, v.attempts[0].reportedModel, v.attempts[0].costState, v.attempts[0].usage],
    ['stopped', 'refused_output', 'model_not_admitted', REDACTED, 'unknown', null]);
  keyFree(w, job.id, FAKE_KEY);
  assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true);
});

test('after a restart with an empty key vault the echoed key is not in the saved state or the exported receipt', async t => {
  // An OpenAI service account key shape (a dummy value): the vault held it when the reply arrived, and the saved state
  // must not carry it to a process whose vault no longer knows it.
  const KEY = 'sk-svcacct-' + 'Q'.repeat(24) + 'dummyreviewonly' + 'Z'.repeat(12);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => { requests.push(JSON.parse(opts.body)); return Response.json({ model: KEY, service_tier: 'default',
    choices: [{ message: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }); });
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic } });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model: MINI, baseUrl: OPENAI, key: KEY, maxOutputTokens: 1024 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  assert.equal(requests.length, 1);
  assert.equal(JSON.stringify(w.store.data).includes(KEY), false);
  const store = new MemoryStore();
  store.data = structuredClone(w.store.data);
  const fresh = setup({ store, vault: new MemoryVault(), workers: { openai_compat: openaiCompat, anthropic } });
  await fresh.engine.init();
  const receipt = await fresh.engine.receipt(job.id);
  assert.equal(JSON.stringify(receipt).includes(KEY), false);
  assert.equal(receipt.attempts[0].reportedModel, REDACTED);
  assert.equal((await verifyReceipt(receipt)).ok, true);
});

test('an admitted reply whose text carried a saved key is redacted and stops the job; its receipt verifies', async t => {
  // Review A, P5: the existing redaction rule after admission. The admitted model stays on the admission record only.
  const simulator = createFakeWorker();
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const payload = JSON.parse(opts.body);
    const simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model },
      system: payload.messages[0].content, user: payload.messages[1].content });
    return Response.json({ model: MINI, service_tier: 'default', choices: [{ message: { content: simulated.text + ' ' + FAKE_KEY }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } });
  });
  const keyed = setup({ workers: { openai_compat: openaiCompat } });
  const { c } = await fakes(keyed.engine);
  const b = await keyed.engine.addConnection(PERSON, { kind: 'openai_compat', model: MINI, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 1024 });
  const { job, card } = await keyed.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await keyed.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(keyed.engine);
  const v = keyed.engine.view(job.id);
  assert.equal(v.status, 'stopped');
  assert.deepEqual([v.attempts[0].state, v.attempts[0].model, v.attempts[0].modelAdmission, v.attempts[0].hasOutput],
    ['refused_output', null, { approved: MINI, reported: MINI, basis: 'exact' }, true]);
  const receipt = await keyed.engine.receipt(job.id);
  assert.equal(JSON.stringify(receipt).includes(FAKE_KEY), false);
  assert.equal((await verifyReceipt(receipt, keyed.engine.checkpoint(job.id))).ok, true);
  // A used reply must name its model: an executed attempt with the model removed is refused.
  t.mock.restoreAll();
  const used = await builderJob(t, MINI);
  const done = await used.engine.receipt(used.id);
  const result = await verifyReceipt(await resealed(done, r => { r.attempts[0].model = null; }));
  assert.deepEqual([result.ok, result.reason], [false, 'MODEL_ADMISSION']);
});

// Any reply body: body(n) is the n-th JSON response. kind picks the generic OpenAI or Anthropic builder.
async function bodyJob(t, body, { kind = 'openai_compat' } = {}) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => { requests.push(JSON.parse(opts.body)); return Response.json(body(requests.length)); });
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic } });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, kind === 'anthropic'
    ? { kind, model: SONNET, baseUrl: ANTHROPIC, key: FAKE_KEY, maxOutputTokens: 1024 }
    : { kind, model: MINI, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 1024 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  return { ...w, id: job.id, requests, view: () => w.engine.view(job.id) };
}

test('a reply that cannot be used is admitted before its usage is priced: another model keeps the reservation, the approved one is measured', async t => {
  // Review A, P2: a reply with no message text from another model used to be priced from its own usage at the approved
  // model's rate, with no record that its model was refused.
  const noText = model => () => ({ model, service_tier: 'default', choices: [{ message: { content: null }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5 } });
  const other = await bodyJob(t, noText('different-model-fixture'));
  let v = other.view(), [a] = v.attempts;
  assert.deepEqual([v.status, v.blocked.reason, a.error.kind, a.costState, a.reportedModel, a.modelAdmission],
    ['paused', 'model_not_admitted', 'model_not_admitted', 'unknown', 'different-model-fixture', undefined]);
  assert.equal(v.usage.unknownUsd, (a.reservedMicros / 1e6).toFixed(4));
  let receipt = await other.engine.receipt(other.id);
  assert.deepEqual(receipt.events.find(e => e.type === 'model.not_admitted').data,
    { attemptId: a.id, expected: MINI, reported: 'different-model-fixture', reason: 'mismatch' });
  assert.equal((await verifyReceipt(receipt, other.engine.checkpoint(other.id))).ok, true);
  t.mock.restoreAll();
  // The control: the approved model's unusable reply is priced from its usage, and its admission is recorded.
  const same = await bodyJob(t, noText(MINI));
  v = same.view(); [a] = v.attempts;
  assert.deepEqual([a.error.kind, a.costState, a.modelAdmission, a.model], ['provider_error', 'measured', { approved: MINI, reported: MINI, basis: 'exact' }, null]);
  assert.equal((await verifyReceipt(await same.engine.receipt(same.id), same.engine.checkpoint(same.id))).ok, true);
  t.mock.restoreAll();
  // Another model on an unpriced tier (OpenAI) or with an unpriced category (Anthropic): refused for its model, and the
  // unpriced reply still holds every further call under the grant.
  for (const [kind, body] of [
    ['openai_compat', () => ({ model: 'different-model-fixture', service_tier: 'priority', choices: [{ message: { content: 'x' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } })],
    ['anthropic', () => ({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5, service_tier: 'standard', cache_read_input_tokens: 7 } })]]) {
    const held = await bodyJob(t, body, { kind });
    v = held.view(); [a] = v.attempts;
    assert.deepEqual([v.blocked.reason, a.error.kind, a.costState, v.billing.unpricedExposure], ['model_not_admitted', 'model_not_admitted', 'unknown', true], kind);
    receipt = await held.engine.receipt(held.id);
    assert.equal(receipt.events.filter(e => e.type === 'model.not_admitted').length, 1);
    assert.equal((await verifyReceipt(receipt, held.engine.checkpoint(held.id))).ok, true);
    await held.engine.retry(PERSON, held.id, rev(held.engine, held.id));
    await quiet(held.engine);
    assert.deepEqual([held.requests.length, held.view().blocked.reason], [1, 'unpriced_billing_tier'], kind);
    t.mock.restoreAll();
  }
});
