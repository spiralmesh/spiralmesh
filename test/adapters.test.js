// The real adapters against fake model servers on loopback ports the system assigns. Request shape, keys only
// in headers, usage, error kinds, deadlines and size caps; then a whole job with a local builder and a
// cloud-format checker. No real model, account or outside network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openaiCompat, ollama, anthropic, ANTHROPIC_VERSION } from '../src/adapters/models.js';
import { startFakeServer } from './fake_servers.js';
import { PERSON, FAKE_KEY, fixturePrice, setup, quiet } from './job_helpers.js';

const SYSTEM = 'The "ack" field must be exactly: 0123456789abcdef';
const PACKET = { next: { action: 'build' }, goal: 'Say hello', criteria: ['Says "hello there"'] };
const USER = 'PACKET:\n' + JSON.stringify(PACKET);

function conn(kind, server, extra = {}) {
  const base = kind === 'openai' ? server.origin + '/v1' : server.origin;
  return { id: 'c1', kind, label: 'test', model: kind + '-stand-in', baseUrl: base, origin: server.origin, timeoutMs: 3000, ...extra };
}

test('OpenAI-compatible local server: path, body, key in the header only, usage and model', async () => {
  const s = await startFakeServer('openai');
  try {
    const r = await openaiCompat.call({ connection: conn('openai', s), secret: FAKE_KEY, system: SYSTEM, user: USER, maxOutputTokens: 300, timeoutMs: 3000 });
    const q = s.requests[0];
    assert.equal(q.url, '/v1/chat/completions');
    assert.equal(q.headers.authorization, 'Bearer ' + FAKE_KEY);
    assert.equal(q.body.max_tokens, 300);
    assert.equal(q.body.stream, false);
    assert.deepEqual(q.body.messages.map((m) => m.role), ['system', 'user']);
    assert.ok(!JSON.stringify(q.body).includes(FAKE_KEY), 'the key is not in the body');
    assert.equal(JSON.parse(r.text).ack, '0123456789abcdef');
    assert.ok(Number.isSafeInteger(r.usage.inputTokens) && Number.isSafeInteger(r.usage.outputTokens));
    assert.equal(r.model, 'openai-stand-in');
    const m = await openaiCompat.listModels({ connection: conn('openai', s), secret: null, timeoutMs: 3000 });
    assert.deepEqual(m.models, [{ id: 'openai-stand-in' }]);
    // a server without a key gets no authorization header
    await openaiCompat.call({ connection: conn('openai', s), secret: null, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 3000 });
    assert.equal(s.requests.at(-1).headers.authorization, undefined);
  } finally { await s.close(); }
});

test('OpenAI cloud origin uses max_completion_tokens; a missing usage block is reported as unknown', async () => {
  const s = await startFakeServer('openai', { noUsage: true });
  try {
    const r = await openaiCompat.call({ connection: conn('openai', s, { origin: 'https://api.openai.com' }), secret: FAKE_KEY, system: SYSTEM, user: USER, maxOutputTokens: 77, timeoutMs: 3000 });
    assert.equal(s.requests[0].body.max_completion_tokens, 77);
    assert.equal(s.requests[0].body.max_tokens, undefined);
    assert.equal(r.usage, null);
  } finally { await s.close(); }
});

test('Ollama native: /api/chat with num_predict, counts from prompt_eval_count and eval_count, digests from /api/tags', async () => {
  const s = await startFakeServer('ollama');
  try {
    const r = await ollama.call({ connection: conn('ollama', s), system: SYSTEM, user: USER, maxOutputTokens: 123, timeoutMs: 3000 });
    assert.equal(s.requests[0].url, '/api/chat');
    assert.equal(s.requests[0].body.options.num_predict, 123);
    assert.equal(s.requests[0].body.stream, false);
    assert.ok(r.usage.inputTokens > 0);
    const m = await ollama.listModels({ connection: conn('ollama', s), timeoutMs: 3000 });
    assert.match(m.models[0].digest, /^sha256:b{64}$/);
  } finally { await s.close(); }
});

test('Anthropic Messages: version header, key header, no sampling fields, text blocks joined, refusal passed on', async () => {
  const s = await startFakeServer('anthropic');
  try {
    const r = await anthropic.call({ connection: conn('anthropic', s), secret: FAKE_KEY, system: SYSTEM, user: USER, maxOutputTokens: 16000, timeoutMs: 3000 });
    const q = s.requests[0];
    assert.equal(q.url, '/v1/messages');
    assert.equal(q.headers['x-api-key'], FAKE_KEY);
    assert.equal(q.headers['anthropic-version'], ANTHROPIC_VERSION);
    assert.equal(ANTHROPIC_VERSION, '2026-10-21');
    for (const f of ['temperature', 'top_p', 'top_k']) assert.equal(q.body[f], undefined, f + ' must not be sent');
    assert.equal(q.body.max_tokens, 16000);
    assert.equal(q.body.inference_geo, 'global');
    assert.equal(q.body.service_tier, 'standard_only');
    assert.equal(q.body.system, SYSTEM);
    assert.equal(JSON.parse(r.text).ack, '0123456789abcdef', 'the thinking block is skipped and the text block read');
    await assert.rejects(anthropic.call({ connection: conn('anthropic', s), secret: null, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 3000 }), (e) => e.kind === 'auth_failed');
  } finally { await s.close(); }
  const s2 = await startFakeServer('anthropic', { mode: 'refusal' });
  try {
    const r = await anthropic.call({ connection: conn('anthropic', s2), secret: FAKE_KEY, system: SYSTEM, user: USER, maxOutputTokens: 100, timeoutMs: 3000 });
    assert.equal(r.stopReason, 'refusal');
  } finally { await s2.close(); }
});

test('error kinds: rate limit, refused key, bad request, server error, unreachable, deadline, oversize; the key never appears in an error', async () => {
  const cases = [['rate_limit', 'rate_limited'], ['auth', 'auth_failed'], ['bad', 'bad_request'], ['server', 'provider_error']];
  for (const [mode, kind] of cases) {
    const s = await startFakeServer('openai', { mode });
    try {
      await assert.rejects(openaiCompat.call({ connection: conn('openai', s), secret: FAKE_KEY, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 3000 }), (e) => {
        assert.equal(e.kind, kind);
        assert.ok(!String(e.message).includes(FAKE_KEY) && !JSON.stringify(e).includes(FAKE_KEY));
        if (kind === 'rate_limited') assert.equal(e.retryAfterMs, 7000);
        return true;
      });
    } finally { await s.close(); }
  }
  // unreachable: a port that was open a moment ago and is now closed
  const tmp = http.createServer();
  await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
  const closedPort = tmp.address().port;
  await new Promise((r) => tmp.close(r));
  await assert.rejects(openaiCompat.call({ connection: { model: 'm', baseUrl: `http://127.0.0.1:${closedPort}/v1`, origin: `http://127.0.0.1:${closedPort}` }, secret: null, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 3000 }), (e) => e.kind === 'not_sent');
  const slow = await startFakeServer('openai', { mode: 'slow', slowMs: 1500 });
  try {
    await assert.rejects(openaiCompat.call({ connection: conn('openai', slow), secret: null, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 200 }), (e) => e.kind === 'uncertain');
  } finally { await slow.close(); }
  const huge = await startFakeServer('openai', { mode: 'huge', hugeBytes: 4_100_000 });
  try {
    await assert.rejects(openaiCompat.call({ connection: conn('openai', huge), secret: null, system: SYSTEM, user: USER, maxOutputTokens: 10, timeoutMs: 5000 }), (e) => e.kind === 'too_large');
  } finally { await huge.close(); }
});

test('a whole job through the real adapters: a local OpenAI-compatible builder, an Anthropic-format checker, a local Ollama backup', async () => {
  const local = await startFakeServer('openai', { persona: 'local-builder-model', label: 'Local builder' });
  const cloud = await startFakeServer('anthropic', { persona: 'cloud-checker-model', label: 'Cloud checker', mode: (n) => (n === 1 ? 'rate_limit' : null) });
  const backup = await startFakeServer('ollama', { persona: 'local-backup-model', label: 'Local backup' });
  const prices = {
    ...fixturePrice('openai_compat', 'local-builder-model', local.origin + '/v1'),
    ...fixturePrice('anthropic', 'cloud-checker-model', cloud.origin, 4, 20),
    ...fixturePrice('ollama', 'local-backup-model', backup.origin),
  };
  const { engine } = setup({ workers: { openai_compat: openaiCompat, anthropic, ollama }, prices });
  try {
    const b = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Local builder', baseUrl: local.origin + '/v1', model: 'local-builder-model' });
    const c = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Cloud checker', baseUrl: cloud.origin, model: 'cloud-checker-model', key: FAKE_KEY, prices: { inputPerMTok: 4, outputPerMTok: 20 } });
    const x = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Local backup', baseUrl: backup.origin, model: 'local-backup-model' });
    await engine.testConnection(PERSON, x.id); // pins the local model's exact digest before a job may use it
    assert.equal(b.local, true);
    assert.equal(b.prices.inputPerMTok, 0, 'this injected fake-server tariff is free');
    const { job, card } = await engine.createJob(PERSON, { goal: 'Write the help text for the project search', criteria: ['Shows "No projects match" when a search finds nothing', 'Offers "Show all projects"'], checks: [{ id: 'empty', kind: 'contains', arg: 'No projects match' }], builder: b.id, checker: c.id, backups: [x.id], autoContinue: true, caps: { maxCostUsd: 2 } });
    assert.match(card.lines[4], /can spend up to \$2\.0000, including work already running/);
    await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await quiet(engine);
    const v = engine.view(job.id);
    assert.equal(v.status, 'complete');
    assert.equal(v.handoffs.length, 1, 'the cloud checker hit its limit; the local backup continued the same job');
    assert.equal(v.handoffs[0].to, x.id);
    assert.equal(v.attempts.find((a) => a.connectionId === c.id).costState, 'not_billed_refused_before_work');
    assert.ok(v.attempts.filter((a) => a.connectionId !== c.id).every((a) => a.costState === 'no_charge'));
    assert.equal(cloud.requests[0].headers['x-api-key'], FAKE_KEY, 'the key went only to the cloud server, in its header');
    assert.ok(!local.requests.some((q) => JSON.stringify(q).includes(FAKE_KEY)) && !backup.requests.some((q) => JSON.stringify(q).includes(FAKE_KEY)));
    assert.ok(!JSON.stringify(await engine.receipt(job.id)).includes(FAKE_KEY));
    assert.equal(v.acceptance.reviewer, b.principalId, 'the builder checked the backup-written fix');
  } finally {
    await local.close(); await cloud.close(); await backup.close();
  }
});
