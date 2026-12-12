// The price rule for the cloud route's replacement builder: OpenAI gpt-6.2-sol at
// https://api.openai.com/v1, standard tier only, $2 input, $0.10 cached input and $10 output per million tokens, short
// context only. The request names the standard tier and bounds the output; usage is reconciled, reasoning included;
// anything that does not reconcile keeps its reservation and is flagged. An in-memory transport stands in for the
// network: no key, account or provider is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { createFakeWorker } from '../src/adapters/fake.js';
import { DEFAULT_PRICES, SHORT_CONTEXT_TOKENS, trustedPrice } from '../src/prices.js';
import { verifyReceipt } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { setup, fakes, quiet, rev, PERSON, FAKE_KEY } from './job_helpers.js';

const OPENAI = 'https://api.openai.com/v1';
const SOL = 'gpt-6.2-sol';
const RULE = DEFAULT_PRICES['openai_compat:' + SOL];

// reply(n, payload) returns the extra response fields for the n-th request: usage, service_tier, model.
function transport(t, reply) {
  const simulator = createFakeWorker();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(String(url), OPENAI + '/chat/completions');
    const payload = JSON.parse(opts.body);
    requests.push(payload);
    const simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model },
      system: payload.messages[0].content, user: payload.messages[1].content });
    return Response.json({ model: payload.model, service_tier: 'default', choices: [{ message: { content: simulated.text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: simulated.usage.inputTokens, completion_tokens: simulated.usage.outputTokens }, ...reply(requests.length, payload) });
  });
  return requests;
}

async function solJob(t, reply, options = {}) {
  const requests = transport(t, reply);
  const w = setup({ workers: { openai_compat: openaiCompat }, ...options });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 2048 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  return { ...w, id: job.id, b, requests, view: () => w.engine.view(job.id) };
}

test('gpt-6.2-sol is priced at the standard tier on OpenAI\'s own endpoint only, and the route reaches a draft with no request', async t => {
  assert.deepEqual([RULE.inputPerMTok, RULE.cachedInputPerMTok, RULE.outputPerMTok, RULE.serviceTier, RULE.shortContext.maxInputTokens],
    [2, 0.1, 10, 'default', SHORT_CONTEXT_TOKENS]);
  assert.deepEqual(RULE.baseUrls, [OPENAI]);
  assert.equal(trustedPrice(DEFAULT_PRICES, 'openai_compat', SOL, OPENAI), RULE);
  for (const [kind, base] of [['openai_compat', 'https://api.openai.com'], ['openai_compat', 'https://proxy.example/v1'], ['anthropic', OPENAI]])
    assert.equal(trustedPrice(DEFAULT_PRICES, kind, SOL, base), null);
  const requests = transport(t, () => assert.fail('no request before consent'));
  const { engine } = setup({ workers: { openai_compat: openaiCompat } });
  const { c } = await fakes(engine);
  const route = await engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: FAKE_KEY });
  assert.equal(route.costBound, 'trusted');
  assert.deepEqual(route.prices, { inputPerMTok: 2, outputPerMTok: 10 });
  const { job } = await engine.createJob(PERSON, { goal: 'Review this fictional seed catalog', builder: route.id, checker: c.id });
  assert.equal(job.status, 'draft', 'the refusal Codex captured as ROUTE_NOT_BOUNDED is lifted by the rule');
  assert.equal(requests.length, 0);
  assert.deepEqual(engine.trustedPrices().find(p => p.route === 'openai_compat:' + SOL),
    { route: 'openai_compat:' + SOL, inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1, serviceTier: 'default',
      maxInputTokens: SHORT_CONTEXT_TOKENS, source: RULE.source });
});

test('the request names the standard tier and bounds its output; the reservation is the worst case and usage settles with reasoning as output', async t => {
  const usage = { prompt_tokens: 1000, completion_tokens: 300, total_tokens: 1300,
    prompt_tokens_details: { cached_tokens: 400, audio_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 200, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 } };
  const w = await solJob(t, n => n === 1 ? { usage } : {});
  const [request] = w.requests;
  assert.deepEqual([request.model, request.service_tier, request.max_completion_tokens, request.max_tokens, request.stream],
    [SOL, 'default', 2048, undefined, false]);
  const [build] = w.view().attempts;
  assert.equal(build.reservedMicros, build.promptBytes * 2 + 2048 * 10, 'input bound at $2 and the output limit at $10 per million tokens');
  assert.deepEqual(build.usage, { inputTokens: 1000, outputTokens: 300, cachedInputTokens: 400, reasoningTokens: 200 });
  assert.equal(build.actualMicros, Math.ceil(600 * 2 + 400 * 0.1) + 300 * 10);
  assert.equal(build.costState, 'measured');
  assert.equal(build.usageEstimate.cachedTokensApplied, 400);
  assert.equal(w.view().status, 'complete');
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id))).ok, true);
});

// Codex's conflicting usage fixture: reasoning tokens above the completion they are part of (and a total that is not the
// counts added). Until 0.8.8-beta.5 its reservation was kept and flagged but the reply was used and the job completed. Since
// Codex's review of 73e7548, usage that contradicts itself is held as an Anthropic reply's is: nothing from the
// reply is used, its reservation stays counted and every further call is held.
test('usage that does not reconcile keeps its reservation and is held, and nothing from the reply is used (Codex\'s conflicting usage fixture)', async t => {
  const conflicting = { prompt_tokens: 100, completion_tokens: 25, total_tokens: 185, completion_tokens_details: { reasoning_tokens: 60 } };
  const w = await solJob(t, n => n === 1 ? { usage: conflicting } : {});
  const v = w.view();
  const [build] = v.attempts;
  const record = { problem: 'reasoning_exceeds_output', reported: { prompt_tokens: 100, completion_tokens: 25, reasoning_tokens: 60, total_tokens: 185 },
    largest: { prompt_tokens: 100, completion_tokens: 60 }, liabilityMicros: build.reservedMicros };
  assert.deepEqual([build.state, build.costState, build.usage, build.usageProblem, build.usageContradiction], ['failed', 'unknown', null, undefined, record]);
  assert.equal(v.usage.unknownUsd, (build.reservedMicros / 1e6).toFixed(4));
  assert.ok(v.reconciliations.some(r => r.attemptId === build.id && /\(reasoning exceeds output\)/.test(r.next)));
  const receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.data), [{ attemptId: build.id, ...record }]);
  assert.deepEqual([v.status, v.blocked?.reason, v.candidates, v.billing.unpricedExposure, w.requests.length], ['paused', 'usage_contradiction', [], true, 1],
    'the reply was admitted, but its usage contradicts itself, so nothing from it is used');
});

test('the usage decoder names each inconsistency it refuses', async t => {
  const cases = [
    [undefined, 'missing'],
    [{ prompt_tokens: 10, completion_tokens: 5, total_tokens: 16 }, 'total_mismatch'],
    [{ prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 11 } }, 'cached_exceeds_input'],
    [{ prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 6 } }, 'reasoning_exceeds_output'],
    [{ prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { audio_tokens: 3 } }, 'unpriced_category'],
    [{ prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { rejected_prediction_tokens: 2 } }, 'unpriced_category'],
    // Review B, problem 6: a category the decoder does not know is never settled at the plain input or output rate. (A cache
    // write, the first such category, is now held as well: see below.)
    [{ prompt_tokens: 100, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 10, unlisted_tokens: 40 } }, 'unpriced_category'],
    [{ prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { unlisted_tokens: 'many' } }, 'unpriced_category'],
    [{ prompt_tokens: -1, completion_tokens: 5 }, 'malformed'],
  ];
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: SOL, service_tier: 'default',
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], ...(reply === undefined ? {} : { usage: reply }) }));
  const connection = { model: SOL, baseUrl: OPENAI, origin: 'https://api.openai.com' };
  for (const [usage, problem] of cases) {
    reply = usage;
    const r = await openaiCompat.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
    assert.deepEqual([r.usage, r.usageProblem, r.serviceTier], [null, problem, 'default'], JSON.stringify(usage));
  }
  reply = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 5 } };
  const r = await openaiCompat.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  assert.deepEqual([r.usage, r.usageProblem], [{ inputTokens: 10, outputTokens: 5, reasoningTokens: 5 }, undefined]);
  // An unknown category that reports nothing is no charge.
  reply = { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { unlisted_tokens: 0 }, completion_tokens_details: { unlisted_tokens: null } };
  const quiet = await openaiCompat.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  assert.deepEqual([quiet.usage, quiet.usageProblem], [{ inputTokens: 10, outputTokens: 5 }, undefined]);
  // Codex's billing review of b313812, problem 2: a cache write OpenAI reports on its own endpoint has its own tariff, above the
  // input rate the reservation uses, so it is held as an unpriced category before the content is read. The error carries the
  // reply's model, its tier and the decoder's code. A compatible server elsewhere keeps the decoder's flag alone.
  reply = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 900 } };
  await assert.rejects(openaiCompat.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 }),
    e => e.kind === 'unpriced_billing_tier' && e.usage === null && isDeepStrictEqual(e.reply, { model: SOL, serviceTier: 'default', usageProblem: 'unpriced_category',
      usageReport: { problem: null, inputTokens: 1000, outputTokens: 50, reportedInput: 1000, reportedOutput: 50 } }));
  const elsewhere = await openaiCompat.call({ connection: { model: SOL, baseUrl: 'http://127.0.0.1:9/v1', origin: 'http://127.0.0.1:9' },
    secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  assert.deepEqual([elsewhere.usage, elsewhere.usageProblem], [null, 'unpriced_category']);
});

test('an unusable reply naming no tier is held unpriced too, and its usage is never priced; on the standard tier it is measured', async t => {
  // Codex's billing review of b313812, problem 1, on the generic path: a reply with no message text is an error the adapter
  // returns. Its tier is carried with it and the price rule applies before its usage is priced.
  for (const [tier, costState, reason] of [[undefined, 'unknown', 'unpriced_billing_tier'], ['default', 'measured', 'provider_error']]) {
    const w = await solJob(t, n => n === 1 ? { service_tier: tier, choices: [{ message: { content: null }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1200, completion_tokens: 200 } } : {});
    const v = w.view(), [build] = v.attempts;
    assert.deepEqual([v.status, v.blocked.reason, build.costState, build.actualMicros, v.billing.unpricedExposure ?? false, w.requests.length],
      ['paused', reason, costState, costState === 'measured' ? 1200 * 2 + 200 * 10 : null, !tier, 1], String(tier));
    assert.equal(v.usage.unknownUsd, ((costState === 'unknown' ? build.reservedMicros : 0) / 1e6).toFixed(4));
    assert.deepEqual(build.modelAdmission, { approved: SOL, reported: SOL, basis: 'exact' });
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    t.mock.restoreAll();
  }
});

test('a reply on another tier, or naming no tier, is held unpriced with its reservation kept', async t => {
  for (const tier of ['priority', undefined, 'flex']) {
    const w = await solJob(t, () => (tier === undefined ? { service_tier: undefined } : { service_tier: tier }));
    const v = w.view();
    assert.equal(v.status, 'paused', String(tier));
    assert.equal(v.blocked.reason, 'unpriced_billing_tier');
    assert.deepEqual(v.candidates, []);
    assert.equal(v.billing.unpricedExposure, true);
    assert.equal(v.usage.unknownUsd, (v.attempts[0].reservedMicros / 1e6).toFixed(4));
    assert.equal(w.requests.length, 1, 'nothing is sent again');
    // The reply was admitted (its model is the approved one) and only its price is held: the honest receipt verifies.
    assert.deepEqual([v.attempts[0].modelAdmission, v.attempts[0].model, v.attempts[0].state],
      [{ approved: SOL, reported: SOL, basis: 'exact' }, null, 'failed']);
    const result = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
    assert.equal(result.ok, true, String(tier) + ' ' + JSON.stringify(result));
    t.mock.restoreAll();
  }
});

test('a request beyond the short-context bound is refused before it is sent; reported input beyond it stays uncertain and holds', async t => {
  const tight = { ...DEFAULT_PRICES, ['openai_compat:' + SOL]: { ...RULE, shortContext: { maxInputTokens: 1500 } } };
  const refused = await solJob(t, () => assert.fail('nothing may be sent'), { prices: tight });
  const v = refused.view();
  assert.equal(refused.requests.length, 0);
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'input_over_short_context');
  assert.ok(v.blocked.inputBound > 1500);
  assert.equal(v.blocked.maxInputTokens, 1500);
  assert.deepEqual([v.attempts.length, v.usage.calls, v.usage.heldUsd], [0, 0, '0.0000']);
  t.mock.restoreAll();
  const over = await solJob(t, n => n === 1 ? { usage: { prompt_tokens: SHORT_CONTEXT_TOKENS + 1, completion_tokens: 10 } } : {});
  const ov = over.view(), [build] = ov.attempts;
  // Input beyond the bound may be billed above the reservation, so every further call holds. Such input is also past the
  // input bound of its own request (no request beyond the short-context bound is sent), so since Codex's review of 73e7548
  // it is held as usage that contradicts its request: nothing from the reply is used, and its charge stays unknown at the
  // larger of its reservation and its reported usage at the trusted price.
  const liability = Math.max(build.reservedMicros, (SHORT_CONTEXT_TOKENS + 1) * 2 + 10 * 10);
  assert.deepEqual([build.costState, build.usageContradiction], ['unknown', { problem: 'input_exceeds_bound',
    reported: { prompt_tokens: SHORT_CONTEXT_TOKENS + 1, completion_tokens: 10 }, liabilityMicros: liability }]);
  assert.ok(build.promptBytes < SHORT_CONTEXT_TOKENS && liability > build.reservedMicros);
  assert.deepEqual([ov.status, ov.blocked?.reason, ov.billing.unpricedExposure ?? false, ov.candidates, over.requests.length],
    ['paused', 'usage_contradiction', true, [], 1]);
  assert.equal(ov.usage.unknownUsd, (liability / 1e6).toFixed(4));
  await over.engine.retry(PERSON, over.id, rev(over.engine, over.id));
  await quiet(over.engine);
  assert.deepEqual([over.view().blocked?.reason, over.view().billing, over.requests.length], ['unpriced_billing_tier', ov.billing, 1],
    'a Retry sends nothing');
});

test('the reviewer\'s usage is reconciled too: unpriced modes and categories are held, unknown counts are flagged', async t => {
  // Review A, mutants D and E (fast mode and server tools), and review B, problem 6 (other usage counts).
  let usage;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }));
  const connection = { model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', origin: 'https://api.anthropic.com' };
  const call = () => anthropic.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { input_tokens: 10, output_tokens: 5, service_tier: 'standard' };
  for (const extra of [{ speed: 'fast' }, { server_tool_use: { web_search_requests: 1 } }, { cache_read_input_tokens: 3 },
    { cache_creation: { ephemeral_5m_input_tokens: 4 } }, { service_tier: 'priority' }]) {
    usage = { ...base, ...extra };
    await assert.rejects(call(), e => e.kind === 'unpriced_billing_tier' && e.reply.model === 'claude-opus-5-5', JSON.stringify(extra));
  }
  for (const [extra, problem] of [[{ unlisted_tokens: 3 }, 'unpriced_category'], [{ iterations: [{ type: 'message' }, { type: 'fallback_message' }] }, 'unpriced_category'],
    [{ input_tokens: -1 }, 'malformed']]) {
    usage = { ...base, ...extra };
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem], [null, problem], JSON.stringify(extra));
  }
  for (const extra of [{ speed: 'standard' }, { server_tool_use: { web_search_requests: 0 } }, { cache_creation: { ephemeral_5m_input_tokens: 0 } },
    { inference_geo: 'global' }, { iterations: [{ type: 'message', input_tokens: 10, output_tokens: 5 }] }, { unlisted_label: 'text', unlisted_tokens: 0 }]) {
    usage = { ...base, ...extra };
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem, r.serviceTier], [{ inputTokens: 10, outputTokens: 5 }, undefined, 'standard'], JSON.stringify(extra));
  }
});

// A billing-input review of 0.8.8-beta.7: the category blocks of an Anthropic usage block (cache_creation, server_tool_use)
// were checked only for a count above zero, so a block that is no object, or a member that is not a count, beside valid
// input and output counts decoded as plain usage with no report, and the engine could settle the reply. Such a block now
// decodes no usage and its report names usage_unreadable, at the top level and in a usage step, also beside a count no price
// here covers. A count above zero in a block that can be read keeps its unread hold, and explicit zeros decode as before.
test('an Anthropic usage category block that is no object, or holds a member that is not a count, cannot be read; zeros can', async t => {
  let usage;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }));
  const connection = { model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', origin: 'https://api.anthropic.com' };
  const call = () => anthropic.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { input_tokens: 10, output_tokens: 5, service_tier: 'standard' };
  const step = { type: 'message', input_tokens: 10, output_tokens: 5 };
  const unreadable = { problem: 'usage_unreadable', inputTokens: 10, outputTokens: 5, reportedInput: 10, reportedOutput: 5 };
  for (const [extra, problem] of [
    [{ cache_creation: { ephemeral_5m_input_tokens: 0.5 } }, 'malformed'],
    [{ server_tool_use: { web_search_requests: '1' } }, 'malformed'],
    [{ server_tool_use: { web_search_requests: -1 } }, 'malformed'],
    [{ cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: null } }, 'malformed'],
    [{ cache_creation: { ephemeral_5m_input_tokens: [4] } }, 'malformed'],
    [{ server_tool_use: { web_search_requests: 1e20 } }, 'malformed'],
    [{ cache_creation: 'ephemeral 0' }, 'malformed'],
    [{ server_tool_use: 0 }, 'malformed'],
    [{ server_tool_use: null }, 'malformed'],
    [{ cache_creation: [] }, 'malformed'],
    [{ cache_creation: [4] }, 'malformed'],
    [{ iterations: [{ ...step, server_tool_use: { web_search_requests: '1' } }] }, 'malformed'],
    [{ iterations: [{ ...step, cache_creation: null }] }, 'malformed'],
    [{ unlisted_tokens: 3, cache_creation: { ephemeral_5m_input_tokens: 0.5 } }, 'unpriced_category'],
  ]) {
    usage = { ...base, ...extra };
    const r = await call();
    assert.deepEqual([r.text, r.usage, r.usageProblem, r.usageReport], ['ok', null, problem, unreadable], JSON.stringify(extra));
  }
  // A count above zero beside a member that is not a count keeps the unread hold of a category no price here covers; its
  // report, kept with the held charge, names the block unreadable.
  usage = { ...base, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 'x' } };
  await assert.rejects(call(), e => e.kind === 'unpriced_billing_tier' && e.usage === null &&
    isDeepStrictEqual(e.reply, { model: 'claude-opus-5-5', serviceTier: 'standard', usageReport: unreadable }));
  for (const extra of [
    { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
    { cache_creation: {}, server_tool_use: {} },
    { iterations: [{ ...step, cache_creation: { ephemeral_5m_input_tokens: 0 }, server_tool_use: { web_search_requests: 0 } }] }]) {
    usage = { ...base, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...extra };
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem, r.usageReport?.problem ?? null], [{ inputTokens: 10, outputTokens: 5 }, undefined, null], JSON.stringify(extra));
  }
});

// The review of 0.8.8-beta.8, on the Anthropic reader: outside the two category blocks, usage was read only where it was a
// top-level number. A top-level number that was not a count was flagged as a category no price here covers, whose reply the
// engine used; an unlisted block was not read at all; and a member of the output breakdown other than its thinking count, or
// a usage step's cache counts, blocks and lists, were read only where they were numbers. Such usage now reports unreadable
// or self-contradicting, and an unlisted block or list that holds a count is a category no price here covers, as on OpenAI's
// endpoint. The live shapes, labels and explicit zeros read as before.
test('Anthropic usage outside the category blocks that is not a count cannot be read; an unlisted block with a count is unpriced', async t => {
  let usage;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }));
  const connection = { model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', origin: 'https://api.anthropic.com' };
  const call = () => anthropic.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { input_tokens: 10, output_tokens: 5, service_tier: 'standard' };
  const step = { type: 'message', input_tokens: 10, output_tokens: 5 };
  const report = (problem, extra = {}) => ({ problem, inputTokens: 10, outputTokens: 5, reportedInput: 10, reportedOutput: 5, ...extra });
  const plain = [{ inputTokens: 10, outputTokens: 5 }, undefined], unpriced = [null, 'unpriced_category'];
  for (const [extra, decoded, expected] of [
    // A top-level number that is not a count, or an unlisted block holding a member that is not a count.
    [{ unlisted_tokens: 0.5 }, unpriced, report('usage_unreadable')],
    [{ unlisted_tokens: -3 }, unpriced, report('usage_unreadable')],
    [{ unlisted_tokens: 1e20 }, unpriced, report('usage_unreadable')],
    [{ cache_creation_24h: { ephemeral_24h_input_tokens: 0.5 } }, unpriced, report('usage_unreadable')],
    [{ cache_creation_24h: { ephemeral_24h_input_tokens: '512' } }, unpriced, report('usage_unreadable')],
    // An unlisted block or list that holds a count: a category no price here covers, whose report names no problem.
    [{ cache_creation_24h: { ephemeral_24h_input_tokens: 512 } }, unpriced, report(null)],
    [{ unlisted: [25] }, unpriced, report(null)],
    // A member of the output breakdown that is not a count.
    [{ output_tokens_details: { thinking_tokens: 3, unlisted_tokens: '5' } }, plain, report('output_details_malformed', { thinkingTokens: 3 })],
    [{ output_tokens_details: { thinking_tokens: 3, unlisted_tokens: null } }, plain, report('output_details_malformed', { thinkingTokens: 3 })],
    [{ output_tokens_details: { unlisted_tokens: 0.5 } }, plain, report('output_details_malformed')],
    // A usage step's cache count written as text or given as null, and a block, list or usage steps of its own holding a count.
    [{ iterations: [{ ...step, cache_creation_input_tokens: '512' }] }, plain, report('iteration_contradicts_usage')],
    [{ iterations: [{ ...step, cache_read_input_tokens: '512' }] }, plain, report('iteration_contradicts_usage')],
    [{ iterations: [{ ...step, cache_creation_input_tokens: null }] }, plain, report('iteration_contradicts_usage')],
    [{ iterations: [{ ...step, web_fetch_usage: { requests: 3 } }] }, plain, report('iteration_contradicts_usage')],
    [{ iterations: [{ ...step, unlisted: [25] }] }, plain, report('iteration_contradicts_usage')],
    [{ iterations: [{ ...step, iterations: [{ type: 'message', input_tokens: 5000, output_tokens: 9000 }] }] }, plain, report('iteration_contradicts_usage')],
    // The controls: the live output breakdown, labels and zeros outside the category blocks, and a step holding only zeros
    // beside its own output breakdown.
    [{ output_tokens_details: { thinking_tokens: 3 } }, plain, report(null, { thinkingTokens: 3 })],
    [{ cache_creation_24h: { ephemeral_24h_input_tokens: 0 }, unlisted: [0], unlisted_label: 'text', unlisted_tokens: '3', unlisted_note: null }, plain, undefined],
    [{ iterations: [{ ...step, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, web_fetch_usage: { requests: 0 }, unlisted: [0],
      output_tokens_details: { thinking_tokens: 3 } }] }, plain, report(null)],
  ]) {
    usage = { ...base, ...extra };
    const r = await call();
    assert.deepEqual([r.text, r.usage, r.usageProblem, r.usageReport], ['ok', ...decoded, expected], JSON.stringify(extra));
  }
  // A count other than zero in an unlisted number keeps its rule: a category no price here covers, whose report names no
  // problem (test/cloud-adapter.test.js has the output breakdown that is a number).
  usage = { ...base, unlisted_tokens: 3 };
  const r = await call();
  assert.deepEqual([r.usage, r.usageProblem, r.usageReport], [...unpriced, report(null)]);
});

// The adversarial review of fada47e, minor 2: OpenAI's Chat Completions reference (read 2026-12-03) documents text_tokens in
// both detail blocks. It is a breakdown of its side, priced at that side's rate and never another category, so a live reply
// that fills it is measured; a count beyond its side does not reconcile. image_tokens is documented too, but the request
// sends no image, so a count other than zero stays unpriced.
test('the documented text_tokens breakdown is priced at its side\'s rate; a count beyond its side, or an image count, is not', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: SOL, service_tier: 'default',
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: reply }));
  const call = () => openaiCompat.call({ connection: { model: SOL, baseUrl: OPENAI, origin: 'https://api.openai.com' }, secret: FAKE_KEY,
    system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const documented = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400,
    prompt_tokens_details: { cached_tokens: 0, audio_tokens: 0, cache_write_tokens: 0, image_tokens: 0, text_tokens: 1200 },
    completion_tokens_details: { reasoning_tokens: 120, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0, text_tokens: 80 } };
  for (const [usage, decoded] of [
    [documented, { inputTokens: 1200, outputTokens: 200, cachedInputTokens: 0, reasoningTokens: 120 }],
    [{ ...documented, completion_tokens_details: { text_tokens: 200 } }, { inputTokens: 1200, outputTokens: 200, cachedInputTokens: 0 }],
  ]) {
    reply = usage;
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem], [decoded, undefined], JSON.stringify(usage));
  }
  for (const [usage, problem] of [
    [{ ...documented, prompt_tokens_details: { text_tokens: 1201 } }, 'text_exceeds_input'],
    [{ ...documented, completion_tokens_details: { text_tokens: 201 } }, 'text_exceeds_output'],
    [{ ...documented, completion_tokens_details: { text_tokens: 2.5 } }, 'text_exceeds_output'],
    [{ ...documented, prompt_tokens_details: { text_tokens: 1100, image_tokens: 100 } }, 'unpriced_category'],
  ]) {
    reply = usage;
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem], [null, problem], JSON.stringify(usage));
  }
});

// The adversarial review of fada47e, minor 5: on OpenAI's own endpoint a usage member its reference does not document that
// carries a count is a charge no price covers, wherever it sits: a cache write at the top level, input_tokens-style counts
// with their own detail block, any other block. A category no price covers is named before any other problem, so it reaches
// the engine's hold. A compatible server elsewhere is decoded as before, and members that carry no count are left alone.
test('on OpenAI\'s endpoint an undocumented usage count is an unpriced category wherever it sits; elsewhere the decoder is unchanged', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: SOL, service_tier: 'default',
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: reply }));
  const call = origin => openaiCompat.call({ connection: { model: SOL, baseUrl: origin + '/v1', origin }, secret: FAKE_KEY,
    system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 };
  const priced = [{ inputTokens: 1200, outputTokens: 200 }, undefined], unpriced = [null, 'unpriced_category'];
  for (const [usage, direct, elsewhere] of [
    [{ ...base, cache_write_tokens: 1024 }, unpriced, priced],
    [{ input_tokens: 1200, output_tokens: 200, total_tokens: 1400, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 1024 } }, unpriced, priced],
    [{ ...base, other_usage: { units: 3 } }, unpriced, priced],
    [{ ...base, total_tokens: 1500, prompt_tokens_details: { audio_tokens: 64 } }, unpriced, unpriced],
    [{ ...base, cache_write_tokens: 0, other_usage: { units: 0, note: null }, region: 'global' }, priced, priced],
  ]) {
    reply = usage;
    for (const [origin, expected] of [['https://api.openai.com', direct], ['http://127.0.0.1:9', elsewhere]]) {
      const r = await call(origin);
      assert.deepEqual([r.usage, r.usageProblem], expected, origin + ' ' + JSON.stringify(usage));
    }
  }
});

// The same billing-input review, on the OpenAI reader: a member of either breakdown that no check names (image_tokens,
// cache_write_tokens, any other) was read as a category no price here covers when it was not a count, whose reply was then
// used, and as zero when it was null. Its report now names such a member usage_unreadable, so the engine holds the reply as
// usage it cannot read; the reader's own codes are unchanged. Zeros, and a count above zero, report as before.
test('an OpenAI breakdown member that no check names and that is not a count is reported unreadable; zeros report as before', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: SOL, service_tier: 'default',
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: reply }));
  const call = () => openaiCompat.call({ connection: { model: SOL, baseUrl: OPENAI, origin: 'https://api.openai.com' }, secret: FAKE_KEY,
    system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 };
  const report = problem => ({ problem, inputTokens: 1200, outputTokens: 200, reportedInput: 1200, reportedOutput: 200, totalTokens: 1400 });
  const plainUsage = { inputTokens: 1200, outputTokens: 200 }, unpriced = [null, 'unpriced_category'];
  for (const [usage, decoded, problem] of [
    [{ ...base, prompt_tokens_details: { image_tokens: '64' } }, unpriced, 'usage_unreadable'],
    [{ ...base, completion_tokens_details: { unlisted_tokens: 0.5 } }, unpriced, 'usage_unreadable'],
    [{ ...base, prompt_tokens_details: { image_tokens: -1 } }, unpriced, 'usage_unreadable'],
    [{ ...base, prompt_tokens_details: { image_tokens: [64] } }, unpriced, 'usage_unreadable'],
    [{ ...base, completion_tokens_details: { unlisted_tokens: { units: 0 } } }, unpriced, 'usage_unreadable'],
    [{ ...base, completion_tokens_details: { unlisted_tokens: null } }, [plainUsage, undefined], 'usage_unreadable'],
    [{ ...base, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: null } }, [{ ...plainUsage, cachedInputTokens: 0 }, undefined], 'usage_unreadable'],
    [{ ...base, prompt_tokens_details: { image_tokens: 0, cache_write_tokens: 0 }, completion_tokens_details: { unlisted_tokens: 0 } }, [plainUsage, undefined], null],
    [{ ...base, prompt_tokens_details: { image_tokens: 64 } }, unpriced, null],
  ]) {
    reply = usage;
    const r = await call();
    assert.deepEqual([r.usage, r.usageProblem, r.usageReport], [...decoded, report(problem)], JSON.stringify(usage));
  }
});

// The review of 0.8.8-beta.8, on the OpenAI reader one level up: on OpenAI's own endpoint a usage member its reference does
// not document that was a number but not a count (a fraction, a negative number, one past the safe integers) was read as a
// category no price here covers, whose reply was used, and a block holding a member that was not a count was read the same
// way, or as zero where that member was null. Its report now names such usage unreadable, so the engine holds the reply. The
// reader's own codes are unchanged, a count other than zero keeps its rule, labels and zeros report nothing, and a compatible
// server elsewhere, whose undocumented members the reader does not read, reports as before.
test('on OpenAI\'s endpoint an undocumented usage member that is a number but not a count, or a block holding one, is reported unreadable', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: SOL, service_tier: 'default',
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: reply }));
  const call = origin => openaiCompat.call({ connection: { model: SOL, baseUrl: origin + '/v1', origin }, secret: FAKE_KEY,
    system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 };
  const report = problem => ({ problem, inputTokens: 1200, outputTokens: 200, reportedInput: 1200, reportedOutput: 200, totalTokens: 1400 });
  const priced = [{ inputTokens: 1200, outputTokens: 200 }, undefined], unpriced = [null, 'unpriced_category'];
  for (const [extra, decoded, problem] of [
    [{ cache_write_tokens: 0.5 }, unpriced, 'usage_unreadable'],
    [{ cache_write_tokens: -1 }, unpriced, 'usage_unreadable'],
    [{ cache_write_tokens: 1e20 }, unpriced, 'usage_unreadable'],
    [{ cache_write_details: { tokens: 0.5 } }, unpriced, 'usage_unreadable'],
    [{ cache_write_details: { tokens: '1024' } }, unpriced, 'usage_unreadable'],
    [{ cache_write_details: { tokens: null } }, priced, 'usage_unreadable'],
    [{ cache_write_tokens: [0.5] }, unpriced, 'usage_unreadable'],
    [{ cache_write_tokens: 1024 }, unpriced, null],
    [{ cache_write_details: { tokens: 1024 } }, unpriced, null],
    [{ cache_write_tokens: 0, cache_write_note: null, cache_write_label: '1024', other_usage: { units: 0 } }, priced, null],
  ]) {
    reply = { ...base, ...extra };
    const direct = await call('https://api.openai.com');
    assert.deepEqual([direct.usage, direct.usageProblem, direct.usageReport], [...decoded, report(problem)], 'direct ' + JSON.stringify(extra));
    const elsewhere = await call('http://127.0.0.1:9');
    assert.deepEqual([elsewhere.usage, elsewhere.usageProblem, elsewhere.usageReport], [...priced, report(null)], 'elsewhere ' + JSON.stringify(extra));
  }
});

// The adversarial review of fada47e, minor 4: the request names global inference, and usage.inference_geo reports where it
// ran. A reply that reports anywhere else (US-only inference is billed at 1.1 times the standard rate) is held unpriced before
// its content is read, with its model and tier, as an unrequested speed is; global, or no report, is priced as before.
test('an Anthropic reply that reports inference outside the requested global geography is held unpriced before it is read', async t => {
  let usage;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }));
  const connection = { model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', origin: 'https://api.anthropic.com' };
  const call = () => anthropic.call({ connection, secret: FAKE_KEY, system: 's', user: 'u', maxOutputTokens: 16, timeoutMs: 1000 });
  const base = { input_tokens: 10, output_tokens: 5, service_tier: 'standard' };
  for (const geo of ['us', 'eu', 'GLOBAL', null, '']) {
    usage = { ...base, inference_geo: geo };
    await assert.rejects(call(), e => e.kind === 'unpriced_billing_tier' && e.usage === null && isDeepStrictEqual(e.reply, { model: 'claude-opus-5-5',
      serviceTier: 'standard', usageReport: { problem: null, inputTokens: 10, outputTokens: 5, reportedInput: 10, reportedOutput: 5 } }), JSON.stringify(geo));
  }
  for (const extra of [{ inference_geo: 'global' }, {}]) {
    usage = { ...base, ...extra };
    const r = await call();
    assert.deepEqual([r.text, r.usage, r.usageProblem], ['ok', { inputTokens: 10, outputTokens: 5 }, undefined], JSON.stringify(extra));
  }
});

// Restarts a job's engine over a copy of its saved state, with the same keys, then asks for the next attempt.
async function restartAndRetry(w, id, workers) {
  const store = new MemoryStore();
  store.data = structuredClone(w.store.data);
  const fresh = setup({ store, vault: w.vault, workers });
  await fresh.engine.init();
  await quiet(fresh.engine);
  const reopened = fresh.engine.view(id);
  await fresh.engine.retry(PERSON, id, rev(fresh.engine, id));
  await quiet(fresh.engine);
  return { reopened, after: fresh.engine.view(id) };
}

// The adversarial review of fada47e, important: a usage category no price covers may cost more than the reservation, so a
// reply that reports one holds every further call under the grant, as an unpriced tier does, whether or not the reply was
// usable. A usable reply is still used (it was paid for), and its whole reservation stays counted, also after a Retry and
// a restart. On fada47e each of these was used, its reviewer was called and the job completed.
test('a usable Sol reply that reports a usage category no price covers holds every further call; its reservation stays counted', async t => {
  for (const usage of [
    { prompt_tokens: 1200, completion_tokens: 200, prompt_tokens_details: { audio_tokens: 64 } },
    { prompt_tokens: 1200, completion_tokens: 200, prompt_tokens_details: { cache_write_12h_tokens: 1024 } },
    { prompt_tokens: 1200, completion_tokens: 200, cache_write_tokens: 1024 },
    // Subtotals within the count they are part of, and a second name for a count that agrees, keep this rule (the adversarial
    // review of e225994).
    { prompt_tokens: 1200, completion_tokens: 200, completion_tokens_details: { audio_tokens: 200, accepted_prediction_tokens: 200, rejected_prediction_tokens: 200 } },
    { prompt_tokens: 1200, completion_tokens: 200, input_tokens: 1200, output_tokens: 200 },
  ]) {
    const w = await solJob(t, n => n === 1 ? { usage } : {});
    const v = w.view(), [build] = v.attempts;
    assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.actualMicros, build.usageProblem, v.billing.unpricedExposure ?? false, w.requests.length],
      ['paused', 'unpriced_billing_tier', 'unknown', null, 'unpriced_category', true, 1], JSON.stringify(usage));
    assert.deepEqual(v.candidates.map(c => c.attemptId), [build.id], 'the usable reply was used');
    assert.deepEqual([v.usage.unknownUsd, v.usage.spentUsd], [(build.reservedMicros / 1e6).toFixed(4), '0.0000']);
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.deepEqual(receipt.events.filter(e => e.type === 'cost.usage_unreconciled').map(e => e.data), [{ attemptId: build.id, problem: 'unpriced_category' }]);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    assert.deepEqual([w.view().blocked?.reason, w.view().billing, w.requests.length], ['unpriced_billing_tier', v.billing, 1], 'a Retry sends nothing');
    const { reopened, after } = await restartAndRetry(w, w.id, { openai_compat: openaiCompat });
    assert.deepEqual([reopened.billing, after.blocked?.reason, after.billing, w.requests.length], [v.billing, 'unpriced_billing_tier', v.billing, 1],
      'nor after a restart');
    t.mock.restoreAll();
  }
});

// A second billed iteration, a fallback step, is a usage step that is not the reply's own message: since the adversarial
// review of e022e21 (problem 2) it holds the reply unread as usage that contradicts itself, before the rule for a category
// no price here covers would use it. An unlisted count alone still holds every further call and its reply is used.
test('an Anthropic reply whose usage reports an unlisted count or a second billed iteration holds every further call', async t => {
  for (const [extra, contradiction] of [[{ unlisted_tokens: 500 }, null],
    [{ iterations: [{ type: 'message', input_tokens: 10, output_tokens: 5 }, { type: 'fallback_message', input_tokens: 10, output_tokens: 5 }] }, 'iteration_contradicts_usage']]) {
    const simulator = createFakeWorker();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      return Response.json({ model: payload.model, content: [{ type: 'text', text: s.text }], stop_reason: 'end_turn',
        usage: { input_tokens: s.usage.inputTokens, output_tokens: s.usage.outputTokens, service_tier: 'standard', ...extra } });
    });
    const w = setup({ workers: { anthropic } });
    const { c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.usageProblem, build.usageContradiction?.problem, v.billing.unpricedExposure ?? false, requests.length],
      ['paused', contradiction ? 'usage_contradiction' : 'unpriced_billing_tier', 'unknown', contradiction ? undefined : 'unpriced_category', contradiction ?? undefined,
        true, 1], JSON.stringify(extra));
    assert.deepEqual(v.candidates.map(x => x.attemptId), contradiction ? [] : [build.id], contradiction ? 'the contradicting reply was not used' : 'the usable reply was used');
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const { after } = await restartAndRetry(w, job.id, { anthropic });
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, after.blocked?.reason, after.billing, requests.length],
      ['unpriced_billing_tier', 'unpriced_billing_tier', v.billing, 1], JSON.stringify(extra));
    t.mock.restoreAll();
  }
});

// The adversarial review of fada47e, minor 3, and Codex's review of 3dc77f8: a reply from a model the route does not admit is
// refused unread and its reservation stays counted. Another model's price may exceed that reservation whatever tier or usage
// it reports, so every such reply holds new spending: a Retry sends nothing, also after a restart. Until 0.8.8-beta.2 a
// refusal for the model alone (the last sample) left the person's Retry open, and that Retry sent a second request.
test('a reply from another model holds new spending whatever tier or usage it reports; a Retry sends nothing, also after a restart', async t => {
  const other = 'gpt-6.2-sol-2026-11-01';
  for (const extra of [
    { model: other, service_tier: undefined },
    { model: other, usage: { prompt_tokens: 1200, completion_tokens: 200, prompt_tokens_details: { audio_tokens: 64 } } },
    { model: other },
  ]) {
    const w = await solJob(t, () => extra);
    const v = w.view(), [refused] = v.attempts;
    assert.deepEqual([v.status, v.blocked.reason, refused.error.kind, refused.costState, refused.reportedModel, v.billing.unpricedExposure ?? false, w.requests.length],
      ['paused', 'model_not_admitted', 'model_not_admitted', 'unknown', other, true, 1], JSON.stringify(extra));
    assert.deepEqual([v.candidates, v.usage.unknownUsd], [[], (refused.reservedMicros / 1e6).toFixed(4)]);
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    assert.deepEqual([w.view().blocked?.reason, w.requests.length], ['unpriced_billing_tier', 1], JSON.stringify(extra));
    const { after } = await restartAndRetry(w, w.id, { openai_compat: openaiCompat });
    assert.deepEqual([after.blocked?.reason, after.billing, w.requests.length], ['unpriced_billing_tier', v.billing, 1], 'nor after a restart');
    t.mock.restoreAll();
  }
});

// Codex's review of 307d56f ("Ordinary customer jobs"): the reconciliation applies wherever the engine reads an Anthropic
// usage block for a paid attempt, a builder's on the generic path included. A builder reply whose thinking count passes its
// output, or whose output passes the max_tokens it was sent, makes no version, keeps its charge unknown at no less than its
// reservation, and holds every further call, also after a Retry and a restart; the approved stand-in backup is neither
// handed the role nor suggested. A reply whose thinking count is within its output is used and the job completes as before.
test('an Anthropic builder reply whose usage contradicts itself or its request makes no version and holds every further call', async t => {
  for (const [label, extra, problem] of [
    ['thinking above the output', s => ({ output_tokens_details: { thinking_tokens: s.usage.outputTokens + 1 } }), 'thinking_exceeds_output'],
    ['output above max_tokens', () => ({ output_tokens: 1025 }), 'output_exceeds_limit'],
    ['thinking within the output', s => ({ output_tokens_details: { thinking_tokens: s.usage.outputTokens } }), null]]) {
    const simulator = createFakeWorker();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      return Response.json({ model: payload.model, content: [{ type: 'text', text: s.text }], stop_reason: 'end_turn',
        usage: { input_tokens: s.usage.inputTokens, output_tokens: s.usage.outputTokens, service_tier: 'standard', ...extra(s) } });
    });
    const w = setup({ workers: { anthropic } });
    const { b: standIn, c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      backups: [standIn.id], autoContinue: true, caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    if (!problem) {
      assert.deepEqual([v.status, build.costState, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId), requests.length],
        ['complete', 'measured', null, [build.id], 1], label);
      t.mock.restoreAll();
      continue;
    }
    assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usageContradiction.problem, v.candidates,
      v.billing.unpricedExposure, v.attempts.length, requests.length], ['paused', 'usage_contradiction', null, 'failed', 'unknown', problem, [], true, 1, 1], label);
    assert.equal(build.usageContradiction.liabilityMicros, build.reservedMicros, 'the reported usage prices below the reservation');
    assert.equal(v.usage.unknownUsd, (build.reservedMicros / 1e6).toFixed(4));
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const { after } = await restartAndRetry(w, job.id, { anthropic });
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, after.blocked?.reason, after.billing, requests.length],
      ['unpriced_billing_tier', 'unpriced_billing_tier', v.billing, 1], label);
    t.mock.restoreAll();
  }
});

// The liability of a held reply is the usage it reported at the trusted tariff of its route, a short-prompt rate included:
// on claude-haiku-5-5 an input of 1,000 tokens and 1,000,000 thinking tokens within 300 output tokens count $0.500100 at
// the short-prompt rates ($0.10 and $0.50 per million tokens), not $2.500500 at the upper-tier rates the reservation uses.
test('a held Anthropic reply is counted at the trusted tariff of its route, its short-prompt rate included', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const payload = JSON.parse(opts.body);
    requests.push(payload);
    return Response.json({ model: payload.model, content: [{ type: 'text', text: 'never used' }], stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 300, service_tier: 'standard', output_tokens_details: { thinking_tokens: 1_000_000 } } });
  });
  const w = setup({ workers: { anthropic } });
  const { c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const v = w.engine.view(job.id), [build] = v.attempts;
  assert.ok(build.reservedMicros < 500_100);
  assert.deepEqual([v.blocked?.reason, build.usageContradiction, v.billing.unknownLiabilityUsd, requests.length], ['usage_contradiction',
    { problem: 'thinking_exceeds_output', reported: { input_tokens: 1000, output_tokens: 300, thinking_tokens: 1_000_000 },
      largest: { input_tokens: 1000, output_tokens: 1_000_000 }, liabilityMicros: 500_100 }, '0.500100', 1]);
});

// The adversarial review of e022e21, problems 1 and 2, on the generic Anthropic builder: a reply whose usage the adapter
// could not decode (an output count that is a fraction above max_tokens, no output count beside a thinking subtotal, an
// output count written as text, no usage block), or whose usage it flagged for a category no price here covers beside a
// contradiction (an output breakdown that is a number, or output above max_tokens beside an unlisted count), made a version
// that the checker accepted. Each now makes no version and holds every further call, also after a Retry and a restart, with
// its charge unknown at no less than its reservation or its largest reported usage at the trusted price ($2 input and $10
// output per million tokens for claude-sonnet-5-5).
test('an Anthropic builder reply whose usage cannot be read, or contradicts itself or its request beside an unpriced category, makes no version', async t => {
  for (const [label, usageOf, problem, priced] of [
    ['an output count that is a fraction above max_tokens', s => ({ input_tokens: s.usage.inputTokens, output_tokens: 1024.5 }), 'usage_unreadable',
      s => s.usage.inputTokens * 2 + Math.ceil(1024.5 * 10)],
    ['no output count beside 50,000 thinking tokens', s => ({ input_tokens: s.usage.inputTokens, output_tokens_details: { thinking_tokens: 50000 } }), 'usage_unreadable',
      s => s.usage.inputTokens * 2 + 50000 * 10],
    ['an output count written as text', s => ({ input_tokens: s.usage.inputTokens, output_tokens: '2000' }), 'usage_unreadable', s => s.usage.inputTokens * 2],
    ['no usage block', () => undefined, 'usage_unreadable', () => 0],
    ['an output breakdown that is a number', s => ({ input_tokens: s.usage.inputTokens, output_tokens: s.usage.outputTokens, output_tokens_details: 7 }),
      'output_details_malformed', s => s.usage.inputTokens * 2 + s.usage.outputTokens * 10],
    ['an unlisted count beside output above max_tokens', s => ({ input_tokens: s.usage.inputTokens, output_tokens: 1025, unlisted_tokens: 3 }),
      'output_exceeds_limit', s => s.usage.inputTokens * 2 + 1025 * 10]]) {
    const simulator = createFakeWorker();
    const requests = [];
    let simulated = null;
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      const usage = usageOf(simulated);
      return Response.json({ model: payload.model, content: [{ type: 'text', text: simulated.text }], stop_reason: 'end_turn',
        ...(usage ? { usage: { service_tier: 'standard', ...usage } } : {}) });
    });
    const w = setup({ workers: { anthropic } });
    const { b: standIn, c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      backups: [standIn.id], autoContinue: true, caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    const liability = Math.max(build.reservedMicros, priced(simulated));
    assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usageProblem, build.usageContradiction?.problem,
      build.usageContradiction?.liabilityMicros, v.candidates, v.billing.unpricedExposure, v.attempts.length, requests.length],
      ['paused', 'usage_contradiction', null, 'failed', 'unknown', undefined, problem, liability, [], true, 1, 1], label);
    assert.equal(v.billing.unknownLiabilityUsd, (liability / 1e6).toFixed(6), label);
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true, label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const { after } = await restartAndRetry(w, job.id, { anthropic });
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, after.blocked?.reason, after.billing, requests.length],
      ['unpriced_billing_tier', 'unpriced_billing_tier', v.billing, 1], label);
    t.mock.restoreAll();
  }
});

// The billing-input review of 0.8.8-beta.7, on the generic Anthropic builder: a reply whose usage names a category block that
// cannot be read, beside valid input and output counts, decoded as plain usage and could settle. Each such reply now holds as
// usage that cannot be read: it makes no version, the checker and the approved stand-in backup are never called, its charge
// stays unknown at no less than its reservation, and every further call is held, after a Retry and after a restart and a
// Retry. Explicit zeros in both blocks are measured and the job completes as before. [label, the usage it adds, held]
test('an Anthropic builder reply whose usage category block cannot be read makes no version and holds every further call; zeros settle', async t => {
  for (const [label, extraOf, held] of [
    ['a cache write count that is a fraction', () => ({ cache_creation: { ephemeral_5m_input_tokens: 0.5 } }), true],
    ['a server tool count written as text', () => ({ server_tool_use: { web_search_requests: '1' } }), true],
    ['a negative server tool count', () => ({ server_tool_use: { web_search_requests: -1 } }), true],
    ['a cache write block that is text', () => ({ cache_creation: 'ephemeral 0' }), true],
    ['a server tool count written as text in its usage step', s => ({ iterations: [{ type: 'message', input_tokens: s.usage.inputTokens,
      output_tokens: s.usage.outputTokens, server_tool_use: { web_search_requests: '1' } }] }), true],
    ['zero counts in both blocks', () => ({ cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } }), false]]) {
    const simulator = createFakeWorker();
    const requests = [];
    let simulated = null;
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      return Response.json({ model: payload.model, content: [{ type: 'text', text: simulated.text }], stop_reason: 'end_turn',
        usage: { input_tokens: simulated.usage.inputTokens, output_tokens: simulated.usage.outputTokens, service_tier: 'standard', ...extraOf(simulated) } });
    });
    const w = setup({ workers: { anthropic } });
    const { b: standIn, c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      backups: [standIn.id], autoContinue: true, caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    const counts = { input_tokens: simulated.usage.inputTokens, output_tokens: simulated.usage.outputTokens };
    if (!held) {
      assert.deepEqual([v.status, build.costState, build.actualMicros, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId),
        v.billing.unpricedExposure ?? false, requests.length], ['complete', 'measured', counts.input_tokens * 2 + counts.output_tokens * 10, null, [build.id], false, 1], label);
      assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true, label);
      t.mock.restoreAll();
      continue;
    }
    const liability = Math.max(build.reservedMicros, counts.input_tokens * 2 + counts.output_tokens * 10);
    assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usage, build.usageProblem, build.usageContradiction,
      v.candidates, v.billing.unpricedExposure, v.attempts.map(a => a.id), requests.length],
      ['paused', 'usage_contradiction', null, 'failed', 'unknown', null, undefined, { problem: 'usage_unreadable', reported: counts, liabilityMicros: liability },
        [], true, [build.id], 1], label);
    assert.equal(v.billing.unknownLiabilityUsd, (liability / 1e6).toFixed(6), label);
    const receipt = await w.engine.receipt(job.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(job.id))).ok, true, label);
    assert.deepEqual(receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.data), [{ attemptId: build.id, ...build.usageContradiction }], label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const retried = w.engine.view(job.id);
    assert.deepEqual([retried.blocked?.reason, retried.candidates, retried.attempts.length, requests.length], ['unpriced_billing_tier', [], 1, 1], label + ', after a Retry');
    const { reopened, after } = await restartAndRetry(w, job.id, { anthropic });
    assert.deepEqual([reopened.billing, reopened.candidates, after.blocked?.reason, after.billing, after.candidates, after.attempts.length, requests.length],
      [v.billing, [], 'unpriced_billing_tier', v.billing, [], 1, 1], label + ', after a restart and a Retry');
    t.mock.restoreAll();
  }
});

// The review of 0.8.8-beta.8, on the generic Anthropic builder: a reply whose usage holds a member outside the category
// blocks that is not a count, or a usage step with a cache count written as text or given as null, or with a block, list or
// usage steps of its own that hold a count, was measured and used, or used beside the hold of a category no price here
// covers. Each now makes no version, the checker and the approved stand-in backup are never called, its charge stays
// unknown at no less than its reservation, and every further call is held, after a Retry and after a restart and a Retry.
// An unlisted block holding a count is a category no price here covers: its reply is used (it was paid for) and every
// further call is held the same way. [label, the usage it adds, the problem its record names, or null for that category]
test('an Anthropic builder reply whose usage outside the category blocks is not a count makes no version; an unlisted block with a count holds every further call', async t => {
  const step = s => ({ type: 'message', input_tokens: s.usage.inputTokens, output_tokens: s.usage.outputTokens });
  for (const [label, extraOf, problem] of [
    ['an unlisted count that is a fraction', () => ({ unlisted_tokens: 0.5 }), 'usage_unreadable'],
    ['an unlisted block holding a fraction', () => ({ cache_creation_24h: { ephemeral_24h_input_tokens: 0.5 } }), 'usage_unreadable'],
    ['an output breakdown member written as text', () => ({ output_tokens_details: { unlisted_tokens: '5' } }), 'output_details_malformed'],
    ['an output breakdown member given as null', () => ({ output_tokens_details: { unlisted_tokens: null } }), 'output_details_malformed'],
    ['a usage step with a cache read written as text', s => ({ iterations: [{ ...step(s), cache_read_input_tokens: '512' }] }), 'iteration_contradicts_usage'],
    ['a usage step with a cache write count given as null', s => ({ iterations: [{ ...step(s), cache_creation_input_tokens: null }] }), 'iteration_contradicts_usage'],
    ['a usage step with an unlisted block holding a count', s => ({ iterations: [{ ...step(s), web_fetch_usage: { requests: 3 } }] }), 'iteration_contradicts_usage'],
    ['a usage step with usage steps of its own', s => ({ iterations: [{ ...step(s), iterations: [{ type: 'message', input_tokens: 5000, output_tokens: 9000 }] }] }),
      'iteration_contradicts_usage'],
    ['an unlisted block holding a count', () => ({ cache_creation_24h: { ephemeral_24h_input_tokens: 512 } }), null]]) {
    const simulator = createFakeWorker();
    const requests = [];
    let simulated = null;
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      simulated = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      return Response.json({ model: payload.model, content: [{ type: 'text', text: simulated.text }], stop_reason: 'end_turn',
        usage: { input_tokens: simulated.usage.inputTokens, output_tokens: simulated.usage.outputTokens, service_tier: 'standard', ...extraOf(simulated) } });
    });
    const w = setup({ workers: { anthropic } });
    const { b: standIn, c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      backups: [standIn.id], autoContinue: true, caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    const counts = { input_tokens: simulated.usage.inputTokens, output_tokens: simulated.usage.outputTokens };
    const used = problem === null ? [build.id] : [];
    if (problem === null) {
      assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.usageProblem, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId),
        v.billing.unpricedExposure, v.attempts.map(a => a.id), requests.length],
        ['paused', 'unpriced_billing_tier', 'unknown', 'unpriced_category', null, used, true, [build.id], 1], label);
    } else {
      const liability = Math.max(build.reservedMicros, counts.input_tokens * 2 + counts.output_tokens * 10);
      assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usage, build.usageProblem, build.usageContradiction,
        v.candidates, v.billing.unpricedExposure, v.attempts.map(a => a.id), requests.length],
        ['paused', 'usage_contradiction', null, 'failed', 'unknown', null, undefined, { problem, reported: counts, liabilityMicros: liability },
          [], true, [build.id], 1], label);
      assert.equal(v.billing.unknownLiabilityUsd, (liability / 1e6).toFixed(6), label);
    }
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true, label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const retried = w.engine.view(job.id);
    assert.deepEqual([retried.blocked?.reason, retried.candidates.map(x => x.attemptId), retried.attempts.length, requests.length],
      ['unpriced_billing_tier', used, 1, 1], label + ', after a Retry');
    const { reopened, after } = await restartAndRetry(w, job.id, { anthropic });
    assert.deepEqual([reopened.billing, after.blocked?.reason, after.billing, after.candidates.map(x => x.attemptId), after.attempts.length, requests.length],
      [v.billing, 'unpriced_billing_tier', v.billing, used, 1, 1], label + ', after a restart and a Retry');
    t.mock.restoreAll();
  }
});

// The same review, on the Sol builder at OpenAI's own endpoint: a reply whose usage holds an undocumented member that is a
// number but not a count, or an undocumented block holding a member that is not a count, was used beside the hold of a
// category no price here covers, or measured and used where that member was null. Each now makes no version, its charge
// stays unknown at no less than its reservation, and every further call is held, also after a Retry and a restart.
test('a Sol reply whose undocumented usage member is a number but not a count, or a block holding one, makes no version and holds every further call', async t => {
  for (const extra of [{ cache_write_tokens: 0.5 }, { cache_write_tokens: 1e20 }, { cache_write_details: { tokens: '1024' } }, { cache_write_details: { tokens: null } }]) {
    const usage = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400, ...extra };
    const w = await solJob(t, n => n === 1 ? { usage } : {});
    const v = w.view(), [build] = v.attempts;
    const liability = Math.max(build.reservedMicros, 1200 * 2 + 200 * 10);
    assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.usage, build.usageProblem, build.usageContradiction, v.candidates, v.billing.unpricedExposure,
      v.attempts.map(a => a.id), w.requests.length],
      ['paused', 'usage_contradiction', 'unknown', null, undefined, { problem: 'usage_unreadable', reported: { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 },
        liabilityMicros: liability }, [], true, [build.id], 1], JSON.stringify(extra));
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    assert.deepEqual([w.view().blocked?.reason, w.view().candidates, w.requests.length], ['unpriced_billing_tier', [], 1], 'a Retry sends nothing');
    const { reopened, after } = await restartAndRetry(w, w.id, { openai_compat: openaiCompat });
    assert.deepEqual([reopened.billing, after.blocked?.reason, after.billing, after.candidates, w.requests.length], [v.billing, 'unpriced_billing_tier', v.billing, [], 1],
      'nor after a restart');
    t.mock.restoreAll();
  }
});

// The adversarial review of e022e21, minor 3: a saved key in a reply's text stops the job tree whatever its usage reports,
// as on 307d56f. A builder reply that carries the saved key and reports thinking above its output is refused unread, its
// output is redacted and the job stops; its charge is still recorded as the contradiction's, unknown at no less than its
// reservation, and the key is stored nowhere. The control reports thinking within its output and stops the same way.
test('a saved key in an Anthropic reply stops the job even when its usage contradicts itself, and its charge is still recorded', async t => {
  for (const above of [1, 0]) {
    const simulator = createFakeWorker();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.system, user: payload.messages[0].content });
      return Response.json({ model: payload.model, content: [{ type: 'text', text: s.text + '\n' + FAKE_KEY }], stop_reason: 'end_turn',
        usage: { input_tokens: s.usage.inputTokens, output_tokens: s.usage.outputTokens, service_tier: 'standard',
          output_tokens_details: { thinking_tokens: s.usage.outputTokens + above } } });
    });
    const w = setup({ workers: { anthropic } });
    const { c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    const receipt = await w.engine.receipt(job.id);
    const events = receipt.events.map(e => e.type).filter(type => type.startsWith('cost.') || type.startsWith('job.stopped') || type.startsWith('job.paused'));
    assert.deepEqual([v.status, build.state, build.outputRedacted, build.model, build.costState, build.usageContradiction?.problem ?? null, v.candidates,
      requests.length], ['stopped', 'refused_output', true, null, above ? 'unknown' : 'measured', above ? 'thinking_exceeds_output' : null, [], 1],
      'thinking above the output by ' + above);
    assert.deepEqual(events, above ? ['cost.usage_contradiction', 'job.stopped'] : ['job.stopped']);
    if (above) assert.deepEqual([v.billing.unknownLiabilityUsd, v.billing.unpricedExposure], [(build.usageContradiction.liabilityMicros / 1e6).toFixed(6), true]);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(job.id))).ok, true);
    assert.equal(JSON.stringify(w.store.data).includes(FAKE_KEY), false, 'the key is stored nowhere');
    t.mock.restoreAll();
  }
});

// The engine's own rule holds where no report of the usage block reaches it (a worker other than this adapter, or a report
// that did not cross the boundary): a read Anthropic reply that names no usage, or whose usage is flagged missing or
// malformed, holds as usage_unreadable, as the runner holds any usage it cannot read. Its record names no counts, and its
// reservation stays counted.
test('an Anthropic reply with no usage, or usage flagged missing or malformed, holds even when no report of it reaches the engine', async t => {
  for (const [label, read] of [['no usage and no code', {}], ['usage flagged missing', { usageProblem: 'missing' }], ['usage flagged malformed', { usageProblem: 'malformed' }]]) {
    const simulator = createFakeWorker();
    let calls = 0;
    const worker = { call: async args => {
      calls++;
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: args.connection.model }, system: args.system, user: args.user });
      return { text: s.text, usage: null, model: args.connection.model, stopReason: 'end_turn', serviceTier: 'standard', ...read };
    } };
    const w = setup({ workers: { anthropic: worker } });
    const { c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    assert.deepEqual([v.status, v.blocked?.reason, build.state, build.costState, build.usageContradiction, v.candidates, calls],
      ['paused', 'usage_contradiction', 'failed', 'unknown', { problem: 'usage_unreadable', reported: {}, liabilityMicros: build.reservedMicros }, [], 1], label);
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true, label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, calls], ['unpriced_billing_tier', 1], label);
  }
});

// Codex's review of 73e7548, on the generic gpt-6.2-sol builder (max_completion_tokens 2048): a reply that
// reported 2,049 completion tokens was measured within its reservation and made a version that the checker accepted, and so
// did a reply whose usage contradicted itself or could not be read. Every paid OpenAI reply is now reconciled as an Anthropic
// reply is: each of these makes no version, neither hands the role to the approved stand-in backup nor suggests it, and holds
// every further call, also after a Retry and a restart, with its charge unknown at no less than its reservation or its
// largest reported usage at the trusted price ($2 input and $10 output per million tokens). [the reply's usage (a function of
// the simulated reply's counts and the input bound of its request), the code, that price]
const plain = s => ({ prompt_tokens: s.inputTokens, completion_tokens: s.outputTokens });
const SOL_BUILDER_HOLDS = {
  '2,049 completion tokens against 2,048': [s => ({ ...plain(s), completion_tokens: 2049 }), 'output_exceeds_limit', s => s.inputTokens * 2 + 2049 * 10],
  'input above the input bound of its request': [(s, bound) => ({ ...plain(s), prompt_tokens: bound + 1 }), 'input_exceeds_bound', (s, bound) => (bound + 1) * 2 + s.outputTokens * 10],
  'reasoning above the completion': [s => ({ ...plain(s), completion_tokens_details: { reasoning_tokens: s.outputTokens + 1 } }), 'reasoning_exceeds_output',
    s => s.inputTokens * 2 + (s.outputTokens + 1) * 10],
  '60,000 reasoning tokens, priced past the reservation': [s => ({ ...plain(s), completion_tokens_details: { reasoning_tokens: 60000 } }), 'reasoning_exceeds_output',
    s => s.inputTokens * 2 + 60000 * 10],
  'a reasoning count given as null': [s => ({ ...plain(s), completion_tokens_details: { reasoning_tokens: null } }), 'reasoning_exceeds_output',
    s => s.inputTokens * 2 + s.outputTokens * 10],
  'a total that is not its counts added': [s => ({ ...plain(s), total_tokens: s.inputTokens + s.outputTokens + 1 }), 'total_mismatch', s => s.inputTokens * 2 + s.outputTokens * 10],
  'a completion breakdown that is text': [s => ({ ...plain(s), completion_tokens_details: 'reasoning 0' }), 'output_details_malformed', s => s.inputTokens * 2 + s.outputTokens * 10],
  'a cached count above the prompt': [s => ({ ...plain(s), prompt_tokens_details: { cached_tokens: s.inputTokens + 1 } }), 'cached_exceeds_input',
    s => (s.inputTokens + 1) * 2 + s.outputTokens * 10],
  'a text count above the completion': [s => ({ ...plain(s), completion_tokens_details: { text_tokens: s.outputTokens + 1 } }), 'text_exceeds_output',
    s => s.inputTokens * 2 + (s.outputTokens + 1) * 10],
  'no completion count': [s => ({ prompt_tokens: s.inputTokens }), 'usage_unreadable', s => s.inputTokens * 2],
  'a prompt count written as text': [s => ({ ...plain(s), prompt_tokens: String(s.inputTokens) }), 'usage_unreadable', s => s.outputTokens * 10],
  'a negative completion count': [s => ({ ...plain(s), completion_tokens: -1 }), 'usage_unreadable', s => s.inputTokens * 2],
  'a prompt breakdown that is a number': [s => ({ ...plain(s), prompt_tokens_details: 3 }), 'usage_unreadable', s => s.inputTokens * 2 + s.outputTokens * 10],
  'no usage block': [() => undefined, 'usage_unreadable', () => 0],
  '2,049 completion tokens beside an audio count': [s => ({ ...plain(s), completion_tokens: 2049, prompt_tokens_details: { audio_tokens: 8 } }), 'output_exceeds_limit',
    s => s.inputTokens * 2 + 2049 * 10],
  // The adversarial review of e225994: an audio subtotal of either side or a prediction subtotal of the completion that is not
  // a count or passes the count it is part of, or a second name for a count that names another value, holds too. A second
  // name's count is priced; an audio or prediction count is not (no price here covers it).
  'a prompt audio count above the prompt': [s => ({ ...plain(s), prompt_tokens_details: { audio_tokens: s.inputTokens + 1 } }), 'audio_exceeds_input',
    s => s.inputTokens * 2 + s.outputTokens * 10],
  'a completion audio count above the completion': [s => ({ ...plain(s), completion_tokens_details: { audio_tokens: s.outputTokens + 1 } }), 'audio_exceeds_output',
    s => s.inputTokens * 2 + s.outputTokens * 10],
  'an accepted prediction count above the completion': [s => ({ ...plain(s), completion_tokens_details: { accepted_prediction_tokens: s.outputTokens + 1 } }),
    'accepted_prediction_exceeds_output', s => s.inputTokens * 2 + s.outputTokens * 10],
  'a rejected prediction count given as text': [s => ({ ...plain(s), completion_tokens_details: { rejected_prediction_tokens: 'none' } }),
    'rejected_prediction_exceeds_output', s => s.inputTokens * 2 + s.outputTokens * 10],
  'an input_tokens count beside a different prompt count': [s => ({ ...plain(s), input_tokens: s.inputTokens + 1 }), 'input_count_mismatch',
    s => (s.inputTokens + 1) * 2 + s.outputTokens * 10],
  '60,000 output_tokens beside the completion count, priced past the reservation': [s => ({ ...plain(s), output_tokens: 60000 }), 'output_count_mismatch',
    s => s.inputTokens * 2 + 60000 * 10],
};
// The same builder, reporting usage that agrees with itself and its request, is measured and the job completes as before:
// [the reply's usage, its charge at the trusted price, the cached input priced at $0.10 per million tokens included].
const SOL_BUILDER_MEASURED = {
  '2,048 completion tokens of 2,048': [s => ({ ...plain(s), completion_tokens: 2048 }), s => s.inputTokens * 2 + 2048 * 10],
  'input at the input bound of its request and the whole completion limit': [(s, bound) => ({ prompt_tokens: bound, completion_tokens: 2048 }), (s, bound) => bound * 2 + 2048 * 10],
  'reasoning equal to the completion, a total and the documented breakdowns': [s => ({ ...plain(s), total_tokens: s.inputTokens + s.outputTokens,
    prompt_tokens_details: { cached_tokens: 10, audio_tokens: 0, text_tokens: s.inputTokens },
    completion_tokens_details: { reasoning_tokens: s.outputTokens, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0, text_tokens: s.outputTokens } }),
    s => Math.ceil((s.inputTokens - 10) * 2 + 10 * 0.1) + s.outputTokens * 10],
  'breakdowns given as null': [s => ({ ...plain(s), prompt_tokens_details: null, completion_tokens_details: null }), s => s.inputTokens * 2 + s.outputTokens * 10],
};
// A generic gpt-6.2-sol builder whose first reply reports usageOf(counts, bound); later replies report the simulated counts.
async function solBuilder(t, usageOf, { text = s => s.text } = {}) {
  const simulator = createFakeWorker();
  const requests = [];
  const first = {};
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const payload = JSON.parse(opts.body);
    requests.push(payload);
    const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: payload.messages[0].content, user: payload.messages[1].content });
    const bound = Buffer.byteLength(payload.messages[0].content) + Buffer.byteLength(payload.messages[1].content) + 1024;
    if (requests.length === 1) Object.assign(first, { counts: s.usage, bound });
    return Response.json({ model: payload.model, service_tier: 'default', choices: [{ message: { content: text(s) }, finish_reason: 'stop' }],
      usage: requests.length === 1 ? usageOf(s.usage, bound) : plain(s.usage) });
  });
  const w = setup({ workers: { openai_compat: openaiCompat } });
  const { b: standIn, c } = await fakes(w.engine);
  const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 2048 });
  const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
    backups: [standIn.id], autoContinue: true, caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  return { ...w, id: job.id, requests, first };
}

test('a gpt-6.2-sol builder reply whose usage contradicts itself or its request, or cannot be read, makes no version and holds every further call', async t => {
  for (const [label, [usageOf, problem, priced]] of Object.entries(SOL_BUILDER_HOLDS)) {
    const w = await solBuilder(t, usageOf);
    const v = w.engine.view(w.id), [build] = v.attempts, { counts, bound } = w.first;
    const liability = Math.max(build.reservedMicros, priced(counts, bound));
    assert.deepEqual([build.promptBytes, build.maxOutputTokens, w.requests[0].max_completion_tokens], [bound, 2048, 2048], label);
    assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usage, build.usageProblem,
      build.usageContradiction?.problem, build.usageContradiction?.liabilityMicros, v.candidates, v.billing.unpricedExposure, v.attempts.length, w.requests.length],
      ['paused', 'usage_contradiction', null, 'failed', 'unknown', null, undefined, problem, liability, [], true, 1, 1], label);
    assert.equal(v.billing.unknownLiabilityUsd, (liability / 1e6).toFixed(6), label);
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true, label);
    assert.deepEqual(receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.data), [{ attemptId: build.id, ...build.usageContradiction }], label);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    const { after } = await restartAndRetry(w, w.id, { openai_compat: openaiCompat });
    assert.deepEqual([w.engine.view(w.id).blocked?.reason, after.blocked?.reason, after.billing, w.requests.length],
      ['unpriced_billing_tier', 'unpriced_billing_tier', v.billing, 1], label);
    t.mock.restoreAll();
  }
  // The record of the 60,000 reasoning tokens names every count reported and the largest completion its liability is priced
  // from, which passes the reservation.
  const w = await solBuilder(t, SOL_BUILDER_HOLDS['60,000 reasoning tokens, priced past the reservation'][0]);
  const [build] = w.engine.view(w.id).attempts, { counts } = w.first;
  assert.ok(counts.inputTokens * 2 + 60000 * 10 > build.reservedMicros);
  assert.deepEqual(build.usageContradiction, { problem: 'reasoning_exceeds_output',
    reported: { prompt_tokens: counts.inputTokens, completion_tokens: counts.outputTokens, reasoning_tokens: 60000 },
    largest: { prompt_tokens: counts.inputTokens, completion_tokens: 60000 }, liabilityMicros: counts.inputTokens * 2 + 60000 * 10 });
});

test('a gpt-6.2-sol builder reply whose usage agrees with itself and its request is measured and the job completes as before', async t => {
  for (const [label, [usageOf, priced]] of Object.entries(SOL_BUILDER_MEASURED)) {
    const w = await solBuilder(t, usageOf);
    const v = w.engine.view(w.id), [build] = v.attempts, { counts, bound } = w.first;
    assert.deepEqual([v.status, build.state, build.costState, build.actualMicros, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId),
      v.billing.unpricedExposure ?? false, w.requests.length], ['complete', 'executed', 'measured', priced(counts, bound), null, [build.id], false, 1], label);
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true, label);
    assert.equal(receipt.events.some(e => e.type.startsWith('cost.usage')), false, label);
    t.mock.restoreAll();
  }
});

// The billing-input review of 0.8.8-beta.7, on the generic gpt-6.2-sol builder: a breakdown member that no check names and
// that is not a count (an image count written as text, an unlisted count given as null) made a version, or settled as
// plain usage. Each now holds as usage that cannot be read: no version, no checker or stand-in call, its charge unknown at
// no less than its reservation, and every further call held after a Retry and after a restart and a Retry. Explicit zeros
// in those members are measured and the job completes as before.
test('a gpt-6.2-sol builder reply whose breakdown holds a member that is not a count makes no version and holds; zeros settle', async t => {
  for (const [label, usageOf, held] of [
    ['an image count written as text', s => ({ ...plain(s), prompt_tokens_details: { image_tokens: '64' } }), true],
    ['an unlisted completion count given as null', s => ({ ...plain(s), completion_tokens_details: { reasoning_tokens: 0, unlisted_tokens: null } }), true],
    ['zero image, cache write and unlisted counts', s => ({ ...plain(s), prompt_tokens_details: { cached_tokens: 0, image_tokens: 0, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0, unlisted_tokens: 0 } }), false]]) {
    const w = await solBuilder(t, usageOf);
    const v = w.engine.view(w.id), [build] = v.attempts, { counts } = w.first;
    const priced = counts.inputTokens * 2 + counts.outputTokens * 10;
    if (!held) {
      assert.deepEqual([v.status, build.costState, build.actualMicros, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId),
        v.billing.unpricedExposure ?? false, w.requests.length], ['complete', 'measured', priced, null, [build.id], false, 1], label);
      t.mock.restoreAll();
      continue;
    }
    const liability = Math.max(build.reservedMicros, priced);
    assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.suggestion, build.state, build.costState, build.usage, build.usageProblem,
      build.usageContradiction?.problem, build.usageContradiction?.liabilityMicros, v.candidates, v.billing.unpricedExposure, v.attempts.map(a => a.id), w.requests.length],
      ['paused', 'usage_contradiction', null, 'failed', 'unknown', null, undefined, 'usage_unreadable', liability, [], true, [build.id], 1], label);
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true, label);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    const retried = w.engine.view(w.id);
    assert.deepEqual([retried.blocked?.reason, retried.candidates, retried.attempts.length, w.requests.length], ['unpriced_billing_tier', [], 1, 1], label + ', after a Retry');
    const { reopened, after } = await restartAndRetry(w, w.id, { openai_compat: openaiCompat });
    assert.deepEqual([reopened.billing, reopened.candidates, after.blocked?.reason, after.billing, after.candidates, after.attempts.length, w.requests.length],
      [v.billing, [], 'unpriced_billing_tier', v.billing, [], 1, 1], label + ', after a restart and a Retry');
    t.mock.restoreAll();
  }
});

// The engine's own rule where no report of the usage block reaches it (a worker other than this adapter): an OpenAI reply
// that names no usage, or whose usage the reader flagged missing, malformed or contradicting itself, holds with that code,
// and decoded counts past the request's limits hold too. A category no price here covers, with no contradiction, keeps its
// own rule (the reply is used and every further call is held).
test('an OpenAI reply holds on the reader\'s own code and its decoded counts even when no report of its usage reaches the engine', async t => {
  for (const [label, read, held] of [['no usage and no code', {}, 'usage_unreadable'], ['usage flagged missing', { usageProblem: 'missing' }, 'usage_unreadable'],
    ['usage flagged malformed', { usageProblem: 'malformed' }, 'usage_unreadable'], ['reasoning flagged above the completion', { usageProblem: 'reasoning_exceeds_output' }, 'reasoning_exceeds_output'],
    ['a total flagged as not its counts added', { usageProblem: 'total_mismatch' }, 'total_mismatch'],
    ['2,049 decoded completion tokens', { usage: { inputTokens: 900, outputTokens: 2049 } }, 'output_exceeds_limit'],
    ['a category no price here covers', { usageProblem: 'unpriced_category' }, null]]) {
    const simulator = createFakeWorker();
    let calls = 0;
    const worker = { call: async args => {
      calls++;
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: args.connection.model }, system: args.system, user: args.user });
      return { text: s.text, usage: null, model: args.connection.model, stopReason: 'stop', serviceTier: 'default', ...read };
    } };
    const w = setup({ workers: { openai_compat: worker } });
    const { c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 2048 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 0.25, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    if (held) {
      const reported = read.usage ? { prompt_tokens: 900, completion_tokens: 2049 } : {};
      const liability = Math.max(build.reservedMicros, read.usage ? 900 * 2 + 2049 * 10 : 0);
      assert.deepEqual([v.status, v.blocked?.reason, build.state, build.costState, build.usageContradiction, v.candidates, calls],
        ['paused', 'usage_contradiction', 'failed', 'unknown', { problem: held, reported, liabilityMicros: liability }, [], 1], label);
    } else {
      assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.usageProblem, build.usageContradiction ?? null, v.candidates.map(x => x.attemptId), calls],
        ['paused', 'unpriced_billing_tier', 'unknown', 'unpriced_category', null, [build.id], 1], label);
    }
    assert.equal((await verifyReceipt(await w.engine.receipt(job.id), w.engine.checkpoint(job.id))).ok, true, label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, calls], ['unpriced_billing_tier', 1], label);
  }
});

// A saved key in the text of an OpenAI reply stops the job tree whatever its usage reports, as for an Anthropic reply: a
// builder reply that carries the saved key and reports 2,049 completion tokens against 2,048 is refused unread, its output is
// redacted and the job stops; its charge is still recorded as the contradiction's. The control reports 2,048 and stops the
// same way, measured.
test('a saved key in an OpenAI reply stops the job even when its usage contradicts its request, and its charge is still recorded', async t => {
  for (const completion of [2049, 2048]) {
    const w = await solBuilder(t, s => ({ ...plain(s), completion_tokens: completion }), { text: s => s.text + '\n' + FAKE_KEY });
    const v = w.engine.view(w.id), [build] = v.attempts;
    const receipt = await w.engine.receipt(w.id);
    const events = receipt.events.map(e => e.type).filter(type => type.startsWith('cost.') || type.startsWith('job.stopped') || type.startsWith('job.paused'));
    const over = completion > 2048;
    assert.deepEqual([v.status, build.state, build.outputRedacted, build.model, build.costState, build.usageContradiction?.problem ?? null, v.candidates,
      w.requests.length], ['stopped', 'refused_output', true, null, over ? 'unknown' : 'measured', over ? 'output_exceeds_limit' : null, [], 1], String(completion));
    assert.deepEqual(events, over ? ['cost.usage_contradiction', 'job.stopped'] : ['job.stopped']);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.equal(JSON.stringify(w.store.data).includes(FAKE_KEY), false, 'the key is stored nowhere');
    t.mock.restoreAll();
  }
});

// Codex's review of 73e7548 (his model-mismatch control): a read reply whose charge is held unknown (from another
// model or naming none, on a tier no price here covers, or reporting usage or a geography no price here covers) kept only its
// reservation and discarded its counts. It now keeps the counts it reported, and where the route the provider actually
// reported has a trusted rate (a price for that model at this endpoint, a tier and categories that price covers) its
// liability is the larger of the reservation and that estimate; otherwise no price is invented and the reservation stays
// counted. Either way the reply is held as before, the unresolved exposure stays flagged, and nothing more is sent, also
// after a Retry and a restart. [the approved builder's kind and model, the reply's model, tier and usage block, whether its
// content is used, the hold reason, the counts the record keeps, and the rate and estimate where one applies]
const SONNET = 'claude-sonnet-5-5', FABLE = 'claude-fable-5-2', MINI = 'gpt-5.4-mini-2026-03-17', HAIKU = 'claude-haiku-5-5';
const fableUsage = { input_tokens: 2000, output_tokens: 7000 };
const HELD_UNPRICED = {
  'a claude-fable-5-2 reply, priced past the reservation at its trusted rate': ['anthropic', FABLE, 'standard', fableUsage, false, 'model_not_admitted',
    fableUsage, { model: FABLE, inputPerMTok: 8, outputPerMTok: 40 }, 2000 * 8 + 7000 * 40],
  'a claude-opus-5-5 reply, priced below the reservation at its trusted rate': ['anthropic', 'claude-opus-5-5', 'standard', { input_tokens: 100, output_tokens: 50 },
    false, 'model_not_admitted', { input_tokens: 100, output_tokens: 50 }, { model: 'claude-opus-5-5', inputPerMTok: 4, outputPerMTok: 20 }, 100 * 4 + 50 * 20],
  // The record names the rates the estimate applied (Codex's later review note, where it named the upper-tier rates): a
  // claude-haiku-5-5 reply with a short prompt is priced at that model's short-prompt rates, $0.10 and $0.50 per million
  // tokens, and one with input past the short-prompt bound at its upper-tier rates, $0.50 and $2.50.
  'a claude-haiku-5-5 reply with a short prompt, priced at its short-prompt rates': ['anthropic', HAIKU, 'standard', fableUsage, false, 'model_not_admitted',
    fableUsage, { model: HAIKU, inputPerMTok: 0.1, outputPerMTok: 0.5 }, 2000 * 0.1 + 7000 * 0.5],
  'a claude-haiku-5-5 reply with input past its short-prompt bound, priced at its upper-tier rates': ['anthropic', HAIKU, 'standard',
    { input_tokens: 100001, output_tokens: 7000 }, false, 'model_not_admitted', { input_tokens: 100001, output_tokens: 7000 },
    { model: HAIKU, inputPerMTok: 0.5, outputPerMTok: 2.5 }, 100001 * 0.5 + 7000 * 2.5],
  'a dated claude-fable-5-2 id that no price here names': ['anthropic', FABLE + '-20261101', 'standard', fableUsage, false, 'model_not_admitted', fableUsage, null, null],
  'a reply naming no model': ['anthropic', null, 'standard', fableUsage, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply on the priority tier': ['anthropic', FABLE, 'priority', fableUsage, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply reporting US inference': ['anthropic', FABLE, 'standard', { ...fableUsage, inference_geo: 'us' }, false, 'model_not_admitted',
    fableUsage, null, null],
  'a claude-fable-5-2 reply reporting an unlisted count': ['anthropic', FABLE, 'standard', { ...fableUsage, unlisted_tokens: 3 }, false, 'model_not_admitted',
    fableUsage, null, null],
  // Route evidence that conflicts leaves the price unresolved (Codex's later review note): a usage step that names another model,
  // tier, speed or geography than the reply (or, where the reply names no tier, other than the standard one) gives no rate,
  // so the reservation stays counted; a step that agrees with the reply keeps its rate.
  'a claude-fable-5-2 reply whose usage step agrees with it, priced at its trusted rate': ['anthropic', FABLE, 'standard',
    { ...fableUsage, iterations: [{ type: 'message', model: FABLE, ...fableUsage, service_tier: 'standard' }] }, false, 'model_not_admitted', fableUsage,
    { model: FABLE, inputPerMTok: 8, outputPerMTok: 40 }, 2000 * 8 + 7000 * 40],
  'a claude-fable-5-2 reply whose usage step reports the priority tier': ['anthropic', FABLE, 'standard',
    { ...fableUsage, iterations: [{ type: 'message', model: FABLE, ...fableUsage, service_tier: 'priority' }] }, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply naming no tier whose usage step reports the priority tier': ['anthropic', FABLE, undefined,
    { ...fableUsage, iterations: [{ type: 'message', model: FABLE, ...fableUsage, service_tier: 'priority' }] }, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply whose usage step names another model': ['anthropic', FABLE, 'standard',
    { ...fableUsage, iterations: [{ type: 'message', model: SONNET, ...fableUsage }] }, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply whose usage step reports fast mode': ['anthropic', FABLE, 'standard',
    { ...fableUsage, iterations: [{ type: 'message', model: FABLE, ...fableUsage, speed: 'fast' }] }, false, 'model_not_admitted', fableUsage, null, null],
  'a claude-fable-5-2 reply whose usage step reports US inference': ['anthropic', FABLE, 'standard',
    { ...fableUsage, iterations: [{ type: 'message', model: FABLE, ...fableUsage, inference_geo: 'us' }] }, false, 'model_not_admitted', fableUsage, null, null],
  'the approved model reporting an unlisted count': ['anthropic', SONNET, 'standard', { input_tokens: 100, output_tokens: 50, unlisted_tokens: 3 }, true,
    'unpriced_billing_tier', { input_tokens: 100, output_tokens: 50 }, null, null],
  'the approved model on the priority tier': ['anthropic', SONNET, 'priority', { input_tokens: 100, output_tokens: 50 }, false, 'unpriced_billing_tier',
    { input_tokens: 100, output_tokens: 50 }, null, null],
  'a gpt-5.4-mini reply, priced past the reservation at its trusted rate': ['openai_compat', MINI, 'default', { prompt_tokens: 1200, completion_tokens: 60000,
    total_tokens: 61200 }, false, 'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 60000, total_tokens: 61200 },
    { model: MINI, inputPerMTok: 0.75, outputPerMTok: 4.5 }, 1200 * 0.75 + 60000 * 4.5],
  'a gpt-5.4-mini reply, priced below the reservation at its trusted rate': ['openai_compat', MINI, 'default', { prompt_tokens: 1200, completion_tokens: 200 }, false,
    'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 200 }, { model: MINI, inputPerMTok: 0.75, outputPerMTok: 4.5 }, 1200 * 0.75 + 200 * 4.5],
  'a gpt-5.4-mini reply naming no tier': ['openai_compat', MINI, undefined, { prompt_tokens: 1200, completion_tokens: 60000 }, false, 'model_not_admitted',
    { prompt_tokens: 1200, completion_tokens: 60000 }, null, null],
  'a gpt-5.4-mini reply reporting a cache write': ['openai_compat', MINI, 'default', { prompt_tokens: 1200, completion_tokens: 60000,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 64 } }, false, 'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 60000 }, null, null],
  'a dated gpt-6.2-sol id that no price here names': ['openai_compat', SOL + '-2026-11-01', 'default', { prompt_tokens: 1200, completion_tokens: 200 }, false,
    'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 200 }, null, null],
  'the approved model on the flex tier': ['openai_compat', SOL, 'flex', { prompt_tokens: 1200, completion_tokens: 200 }, false, 'unpriced_billing_tier',
    { prompt_tokens: 1200, completion_tokens: 200 }, null, null],
  // On a gpt-5.4-mini route a gpt-6.2-sol reply has Sol's trusted rate, for the default tier and short context only.
  'a gpt-6.2-sol reply on a gpt-5.4-mini route, priced past the reservation at its trusted rate': ['openai_compat', SOL, 'default', { prompt_tokens: 1200,
    completion_tokens: 60000 }, false, 'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 60000 }, { model: SOL, inputPerMTok: 2, outputPerMTok: 10 },
    1200 * 2 + 60000 * 10, MINI],
  'a gpt-6.2-sol reply on a gpt-5.4-mini route, with input past the short-context bound': ['openai_compat', SOL, 'default', { prompt_tokens: SHORT_CONTEXT_TOKENS + 1,
    completion_tokens: 200 }, false, 'model_not_admitted', { prompt_tokens: SHORT_CONTEXT_TOKENS + 1, completion_tokens: 200 }, null, null, MINI],
  // The gpt-5.4-mini route's own price rule names no tier, but Sol's names the default tier: a Sol reply that names none has
  // no rate either, so no price is assumed for it (the mutation check of 304c16f: this rule was otherwise untested).
  'a gpt-6.2-sol reply on a gpt-5.4-mini route, naming no tier': ['openai_compat', SOL, undefined, { prompt_tokens: 1200, completion_tokens: 60000 }, false,
    'model_not_admitted', { prompt_tokens: 1200, completion_tokens: 60000 }, null, null, MINI],
};
test('a held reply keeps its counts, and its charge is the larger of its reservation and the trusted estimate of the route it reported, where one applies', async t => {
  for (const [label, [kind, model, tier, usage, used, reason, reported, rate, estimate, approved]] of Object.entries(HELD_UNPRICED)) {
    const simulator = createFakeWorker();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      const payload = JSON.parse(opts.body);
      requests.push(payload);
      const openai = kind === 'openai_compat';
      const s = await simulator.call({ connection: { id: 'fixture', label: 'fixture', model: payload.model }, system: openai ? payload.messages[0].content : payload.system,
        user: openai ? payload.messages[1].content : payload.messages[0].content });
      return Response.json(openai ? { ...(model ? { model } : {}), ...(tier ? { service_tier: tier } : {}), choices: [{ message: { content: s.text }, finish_reason: 'stop' }], usage }
        : { ...(model ? { model } : {}), content: [{ type: 'text', text: s.text }], stop_reason: 'end_turn', usage: { ...usage, ...(tier ? { service_tier: tier } : {}) } });
    });
    const w = setup({ workers: { openai_compat: openaiCompat, anthropic } });
    const { c } = await fakes(w.engine);
    const b = await w.engine.addConnection(PERSON, kind === 'openai_compat' ? { kind, model: approved ?? SOL, baseUrl: OPENAI, key: FAKE_KEY, maxOutputTokens: 2048 }
      : { kind, model: SONNET, baseUrl: 'https://api.anthropic.com', key: FAKE_KEY, maxOutputTokens: 1024 });
    const { job, card } = await w.engine.createJob(PERSON, { goal: 'Draft a fictional seed catalog description', builder: b.id, checker: c.id,
      caps: { maxCalls: 3, maxRepairRounds: 1, maxCostUsd: 1, maxMinutes: 5 } });
    await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(w.engine);
    const v = w.engine.view(job.id), [build] = v.attempts;
    const liability = Math.max(build.reservedMicros, estimate ?? 0);
    if (estimate !== null) assert.equal(liability > build.reservedMicros, estimate > build.reservedMicros, label);
    const record = { reported, rate, ...(estimate !== null ? { estimateMicros: Math.ceil(estimate) } : {}), liabilityMicros: Math.ceil(liability) };
    assert.deepEqual([v.status, v.blocked?.reason, build.costState, build.actualMicros, build.usageContradiction ?? null, build.unpricedUsage,
      v.candidates.map(x => x.attemptId), v.billing.unpricedExposure, requests.length],
      ['paused', reason, 'unknown', null, null, record, used ? [build.id] : [], true, 1], label);
    assert.equal(v.billing.unknownLiabilityUsd, (record.liabilityMicros / 1e6).toFixed(6), label);
    const receipt = await w.engine.receipt(job.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(job.id))).ok, true, label);
    assert.deepEqual([receipt.attempts.find(a => a.id === build.id).unpricedUsage, receipt.events.filter(e => e.type === 'cost.unpriced_usage').map(e => e.data)],
      [record, [{ attemptId: build.id, ...record }]], label);
    await w.engine.retry(PERSON, job.id, rev(w.engine, job.id));
    await quiet(w.engine);
    const { reopened, after } = await restartAndRetry(w, job.id, { openai_compat: openaiCompat, anthropic });
    assert.deepEqual([w.engine.view(job.id).blocked?.reason, reopened.billing, after.blocked?.reason, after.billing, after.attempts.find(a => a.id === build.id).unpricedUsage,
      requests.length], ['unpriced_billing_tier', v.billing, 'unpriced_billing_tier', v.billing, record, 1], label);
    t.mock.restoreAll();
  }
});
