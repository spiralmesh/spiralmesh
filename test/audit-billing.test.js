import assert from 'node:assert/strict';
import test from 'node:test';
import { anthropic } from '../src/adapters/models.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { PERSON, FAKE_KEY, setup, fakes, fixturePrice, quiet, refusedWith } from './job_helpers.js';

test('generative network routes need an exact server-side tariff, including loopback and provider aliases', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  for (const [kind, baseUrl, model] of [
    ['openai_compat', 'http://127.0.0.1:4000/v1', 'cloud-model'],
    ['ollama', 'http://localhost:11434', 'cloud-model'],
    ['anthropic', 'https://api.anthropic.com/other', 'claude-sonnet-5-5'],
    ['anthropic', 'https://api.anthropic.com', 'claude-sonnet-5-5-20261001'],
  ]) {
    const route = await engine.addConnection(PERSON, { kind, baseUrl, model, key: FAKE_KEY,
      prices: { inputPerMTok: 0, outputPerMTok: 0 } });
    assert.equal(route.costBound, 'unknown');
    for (const spec of [{ builder: route.id, checker: c.id }, { builder: b.id, checker: route.id },
      { builder: b.id, checker: c.id, backups: [route.id] }]) {
      await refusedWith(engine.createJob(PERSON, { goal: 'Proofread a catalog', ...spec }), 'ROUTE_NOT_BOUNDED');
    }
  }
});

test('reload withdraws a legacy free gateway classification before a draft can run', async () => {
  const base = 'http://127.0.0.1:4000/v1';
  const model = 'forwarding-model';
  const one = setup({ prices: fixturePrice('openai_compat', model, base) });
  const network = await one.engine.addConnection(PERSON, { kind: 'openai_compat', baseUrl: base, model });
  const { c } = await fakes(one.engine);
  const { job } = await one.engine.createJob(PERSON, { goal: 'Earlier approved cost', builder: network.id, checker: c.id });
  one.store.data.connections[network.id].costBound = 'none'; // saved by the earlier release
  let calls = 0;
  const two = setup({ store: one.store, workers: { openai_compat: { call() { calls++; } } } });
  await two.engine.init();
  assert.equal(two.engine.listConnections().find(x => x.id === network.id).costBound, 'unknown');
  const draft = two.engine.view(job.id);
  await refusedWith(two.engine.consent(PERSON, job.id, { cardDigest: draft.card.digest, expectedRevision: draft.revision }), 'ROUTE_NOT_BOUNDED');
  await quiet(two.engine);
  assert.equal(calls, 0);
  assert.equal(two.engine.view(job.id).status, 'draft');
});

test('direct-provider catalog witness uses the approved model IDs, bounded requests and no external transport', async t => {
  const builder = 'claude-sonnet-5-5';
  const checker = 'claude-haiku-5-5';
  const endpoint = 'https://api.anthropic.com';
  const simulator = createFakeWorker();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, endpoint + '/v1/messages');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.redirect, 'error');
    const body = JSON.parse(opts.body);
    assert.ok([builder, checker].includes(body.model));
    assert.equal(body.max_tokens, 1024);
    assert.equal(body.inference_geo, 'global');
    assert.equal(body.service_tier, 'standard_only');
    assert.doesNotMatch(opts.body, /private test title 7a91|private description 810a|check-project\.mjs|node\.exe|spiralmesh-catalog-|\/tmp\/|[A-Za-z]:\\\\/i);
    const result = await simulator.call({ connection: { id: body.model, label: body.model, model: body.model },
      system: body.system, user: body.messages[0].content });
    requests.push(body.model);
    return Response.json({ model: body.model, content: [{ type: 'text', text: result.text }], stop_reason: 'end_turn',
      usage: { input_tokens: result.usage.inputTokens, output_tokens: result.usage.outputTokens } });
  });
  const { engine } = setup({ workers: { anthropic } });
  const route = model => engine.addConnection(PERSON, { kind: 'anthropic', baseUrl: endpoint, model, key: FAKE_KEY,
    maxOutputTokens: 1024, timeoutMs: 30_000 });
  const b = await route(builder);
  const c = await route(checker);
  assert.deepEqual(b.prices, { inputPerMTok: 2, outputPerMTok: 10 });
  assert.deepEqual(c.prices, { inputPerMTok: 0.5, outputPerMTok: 2.5 });
  const spec = { projectId: 'club-catalog', catalog: { items: [{ title: 'Private test title 7A91', description: 'Private description 810A' }],
    emptyMessage: 'Nothing here', resetLabel: 'Show the collection' }, builder: b.id, checker: c.id,
    caps: { maxCalls: 4, maxRepairRounds: 1, maxCostUsd: 0.10, maxMinutes: 5 } };
  async function run(spec) {
    const { job, card } = await engine.createJob(PERSON, spec);
    await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(engine);
    return engine.view(job.id);
  }
  const tiny = await run({ ...spec, caps: { ...spec.caps, maxCostUsd: 0.001 } });
  assert.equal(tiny.status, 'needs_decision');
  assert.equal(requests.length, 0);
  const v = await run(spec);
  assert.equal(v.status, 'complete');
  assert.equal(requests.length, v.attempts.length);
  assert.ok(requests.includes(checker) && requests.includes(builder) && requests.length <= 4);
  let committed = 0;
  for (const a of v.attempts) {
    const rate = a.connectionId === b.id ? b.prices : c.prices;
    const reserve = Math.ceil(a.promptBytes * rate.inputPerMTok) + Math.ceil(a.maxOutputTokens * rate.outputPerMTok);
    assert.equal(a.reservedMicros, reserve);
    assert.ok(committed + reserve <= 100_000 && a.actualMicros <= reserve);
    committed += a.actualMicros;
  }
  t.diagnostic(JSON.stringify({ transport: 'in-process stand-in', reservedMicroUsd: v.attempts.map(a => a.reservedMicros),
    simulatedUsageMicroUsd: committed, models: requests, paidCalls: 0 }));
});
