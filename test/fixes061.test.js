// Regressions for the 0.6.1 corrections: Codex's review 001 and follow-up
// note, and the rules reviewer's review 001. Stand-ins and loopback fake servers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyReceipt, buildPrompt } from '../src/jobs.js';
import { digest } from '../src/canon.js';
import { FileStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { ollama, openaiCompat } from '../src/adapters/models.js';
import { createApp } from '../src/server.js';
import { startFakeServer } from './fake_servers.js';
import { PERSON, FAKE_KEY, CRITERIA, CHECKS, setup, fakes, fixturePrice, start, quiet, refusedWith, openDecision, rev } from './job_helpers.js';

test('Codex 1: a waiting pasted-reply step survives a restart with the same attempt, packet and call count, and a pasted reply never passes the independence gate', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-061-'));
  try {
    const one = setup({ store: new FileStore(dir) });
    const m = await one.engine.addConnection(PERSON, { kind: 'manual', label: 'Pasted AI' });
    const { c } = await fakes(one.engine);
    const v = await start(one.engine, m, c);
    const before = one.engine.state.jobs[v.id].attempts;
    assert.equal(before.length, 1);
    assert.equal(before[0].state, 'sent');
    const two = setup({ store: new FileStore(dir) });
    await two.engine.init();
    const after = two.engine.state.jobs[v.id];
    assert.equal(after.status, 'running');
    assert.equal(after.attempts.length, 1, 'the same single attempt');
    assert.equal(after.attempts[0].id, before[0].id);
    assert.equal(after.attempts[0].packetHash, before[0].packetHash);
    assert.equal(after.attempts[0].state, 'sent', 'still waiting for the paste');
    assert.equal(after.counters.calls, 1, 'one call counted, no new one');
    // paste a reply that echoes the exact packet: the stand-in checker then reviews it, but the author's model is unknown
    const p = await two.engine.manualPrompt(PERSON, v.id, before[0].id);
    const ack = p.text.match(/must be exactly: ([0-9a-f]{16})/)[1];
    await two.engine.paste(PERSON, v.id, { attemptId: before[0].id, text: JSON.stringify({ ack, candidate: '# Help\n- No projects match\n- Show all projects', notes: 'pasted', claims: [] }) });
    await quiet(two.engine);
    const w = two.engine.view(v.id);
    assert.equal(w.reviews.at(-1).verdict, 'pass');
    assert.equal(w.reviews.at(-1).countsAsIndependent, false);
    assert.equal(w.status, 'needs_decision', 'a second opinion cannot pass the gate');
    assert.ok(openDecision(w, 'no_independent_check'));
    assert.equal(w.acceptance, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

class GatedVault extends MemoryVault {
  constructor() { super(); this.gate = null; this.waiting = null; }
  hold() { this.gate = new Promise((r) => { this.open = r; }); this.reached = new Promise((r) => { this.waiting = r; }); }
  async use(handle) {
    if (this.gate) { this.waiting?.(); await this.gate; }
    return super.use(handle);
  }
}

test('Codex 4: a Stop that lands while the key is being fetched means the adapter is never called and nothing is charged', async () => {
  const vault = new GatedVault();
  const { engine, fake } = setup({ vault });
  const b = await engine.addConnection(PERSON, { kind: 'fake', label: 'Keyed stand-in', persona: 'keyed', key: FAKE_KEY, prices: { inputPerMTok: 1, outputPerMTok: 5 } });
  const { c } = await fakes(engine);
  vault.hold();
  const { job, card } = await engine.createJob(PERSON, { goal: 'g', criteria: CRITERIA, checks: CHECKS, builder: b.id, checker: c.id });
  await engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(engine, job.id) });
  await vault.reached;
  assert.equal(engine.state.jobs[job.id].attempts[0].state, 'queued');
  await engine.stop(PERSON, job.id, 'stop while the key is fetched');
  vault.open();
  await engine.idle();
  const v = engine.view(job.id);
  assert.equal(fake.calls.length, 0, 'the adapter was never called');
  assert.equal(v.attempts[0].state, 'not_dispatched');
  assert.equal(v.usage.calls, 0);
  assert.equal(v.usage.heldUsd, '0.0000');
  assert.equal(v.status, 'stopped');
});

test('Codex 1b: a call prepared but not yet sent when the service stops is released on restart, and the job goes on with one call', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-061-'));
  try {
    const vault = new GatedVault();
    const one = setup({ store: new FileStore(dir), vault });
    const b = await one.engine.addConnection(PERSON, { kind: 'fake', label: 'Keyed stand-in', persona: 'keyed', key: FAKE_KEY });
    const { c } = await fakes(one.engine);
    vault.hold();
    const { job, card } = await one.engine.createJob(PERSON, { goal: 'g', criteria: CRITERIA, checks: CHECKS, builder: b.id, checker: c.id });
    await one.engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(one.engine, job.id) });
    await vault.reached; // the first service now "stops" here, before sending; it never resumes
    const v2 = new MemoryVault(); // as if the key had been kept encrypted on disk
    for (const [h, e] of one.vault.entries) v2.entries.set(h, e);
    const two = setup({ store: new FileStore(dir), vault: v2 });
    await two.engine.init();
    await quiet(two.engine);
    const w = two.engine.view(job.id);
    assert.equal(w.attempts[0].state, 'not_dispatched');
    assert.equal(one.fake.calls.length, 0);
    assert.equal(w.status, 'complete');
    assert.equal(w.usage.calls, two.fake.calls.length, 'calls counted equal calls made');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Codex 3: the exact local model bytes are checked at every dispatch; a changed digest sends nothing and asks the person', async () => {
  let digestNow = 'sha256:' + 'a'.repeat(64);
  const srv = await startFakeServer('ollama', { persona: 'local-checker', digest: () => digestNow });
  try {
    const prices = fixturePrice('ollama', 'local-checker', srv.origin);
    const { engine } = setup({ workers: { ollama }, prices });
    const { b } = await fakes(engine);
    const o = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Local checker', baseUrl: srv.origin, model: 'local-checker' });
    await engine.testConnection(PERSON, o.id);
    let v = await start(engine, b, o);
    const chats = () => srv.requests.filter((q) => q.url === '/api/chat').length;
    assert.ok(chats() >= 1);
    assert.equal(engine.listConnections().find((x) => x.id === o.id).pin.digest, 'sha256:' + 'a'.repeat(64), 'pinned at first dispatch');
    assert.equal(v.status, 'complete');
    // a model pinned to other bytes than the server now serves: nothing is sent
    const s2 = setup({ workers: { ollama }, prices });
    const f2 = await fakes(s2.engine, { c: { unavailable: true } });
    const o2 = await s2.engine.addConnection(PERSON, { kind: 'ollama', label: 'Local builder', baseUrl: srv.origin, model: 'local-checker' });
    const before = chats();
    digestNow = 'sha256:' + 'a'.repeat(64);
    s2.engine.state.connections[o2.id].pin = { model: 'local-checker', digest: 'sha256:' + 'c'.repeat(64), at: 'earlier' };
    v = await start(s2.engine, o2, f2.c);
    assert.equal(chats(), before, 'no chat request left');
    const d = openDecision(v, 'model_changed');
    assert.ok(d);
    assert.equal(d.exactChange.digest.to, 'sha256:' + 'a'.repeat(64));
    assert.equal(v.attempts[0].state, 'not_dispatched');
  } finally {
    await srv.close();
  }
});

test('Codex 3 and rules review items 3 and 4: no typed prices for paid routes; unpriced cloud models and home-network AIs are declined; loopback aliases are one address', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const cheap = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Typed tiny price', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', key: FAKE_KEY, prices: { inputPerMTok: 0.000001, outputPerMTok: 0.000001 } });
  assert.deepEqual(cheap.prices, { inputPerMTok: 4, outputPerMTok: 20 }, 'the typed price is ignored; the trusted one is used');
  assert.equal(cheap.costBound, 'trusted');
  const unknown = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Unpriced cloud', baseUrl: 'https://llm.example/v1', model: 'some-model', key: FAKE_KEY, prices: { inputPerMTok: 1, outputPerMTok: 1 } });
  assert.equal(unknown.costBound, 'unknown');
  await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: unknown.id, checker: c.id }), 'ROUTE_NOT_BOUNDED');
  const lan = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Home box', baseUrl: 'http://192.168.1.50:4000/v1', model: 'lan-model' });
  assert.equal(lan.addressClass, 'network');
  assert.equal(lan.costBound, 'unknown');
  await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: b.id, checker: lan.id }), 'ROUTE_NOT_BOUNDED');
  await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: b.id, checker: c.id, backups: [lan.id] }), 'ROUTE_NOT_BOUNDED');
  await refusedWith(engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Plain http cloud', baseUrl: 'http://llm.example/v1', model: 'm', key: FAKE_KEY }), 'BAD_CONNECTION');
  const l1 = await engine.addConnection(PERSON, { kind: 'ollama', label: 'L1', baseUrl: 'http://localhost:7', model: 'x' });
  const l2 = await engine.addConnection(PERSON, { kind: 'ollama', label: 'L2', baseUrl: 'http://127.0.0.1:7', model: 'x' });
  assert.equal(l1.origin, l2.origin);
  assert.equal(l1.connectionIdentity, l2.connectionIdentity);
  // the worst case includes 1,024 tokens of message overhead on top of every byte sent
  const s = setup();
  const f = await fakes(s.engine);
  const v = await start(s.engine, f.b, f.c);
  const at = s.engine.state.jobs[v.id].attempts[0];
  const p = buildPrompt(at.action, at.packet, at.ackToken);
  assert.equal(at.promptBytes, Buffer.byteLength(p.system, 'utf8') + Buffer.byteLength(p.user, 'utf8') + 1024);
  assert.equal(at.reservedMicros, Math.ceil(at.promptBytes * 1e6 / 1e6) + Math.ceil(at.maxOutputTokens * 5e6 / 1e6));
});

test('Rules review item 2: with no server checks, acceptance says zero ran, and the receipt verifier holds the count', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const v = await start(engine, b, c, { checks: [] });
  assert.equal(v.status, 'complete');
  assert.equal(v.acceptance.serverChecksRun, 0);
  assert.match(v.acceptance.rule, /No server checks were defined \(0 ran\)/);
  assert.match(v.card.lines[3], /zero run/);
  const r = await engine.receipt(v.id);
  assert.equal((await verifyReceipt(r)).ok, true);
  const bad = structuredClone(r);
  bad.acceptance.serverChecksRun = 2;
  const { payloadDigest, ...rest } = bad;
  bad.payloadDigest = await digest(rest);
  assert.equal((await verifyReceipt(bad)).reason, 'ACCEPTANCE_CHECK_COUNT');
  const second = structuredClone(r);
  second.reviews.find((x) => x.id === second.acceptance.reviewId).countsAsIndependent = false;
  const { payloadDigest: _pd, ...rest2 } = second;
  second.payloadDigest = await digest(rest2);
  assert.equal((await verifyReceipt(second)).reason, 'ACCEPTANCE_NOT_INDEPENDENT', 'a second opinion cannot stand as the acceptance');
  const w = await start(engine, b, c);
  assert.equal(w.acceptance.serverChecksRun, 2);
  assert.match(w.acceptance.rule, /All 2 server checks passed/);
  assert.ok(w.acceptance.authorModel && w.acceptance.reviewerModel && w.acceptance.authorModel !== w.acceptance.reviewerModel, 'the decision names both model identities');
});

test('Codex integration: a request claim is on disk before the operation and survives a restart: the repeat never runs again', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-061-'));
  const boot = async () => {
    const app = await createApp({ dataDir: dir, log: () => {} });
    const { url, launchUrl } = await app.listen(0);
    const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    const post = (p, body, key) => fetch(url.replace(/\/$/, '') + p, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    return { app, url, cookie, post };
  };
  try {
    let s = await boot();
    const spec = { kind: 'fake', label: 'Claimed once', persona: 'claimed-once' };
    const first = await s.post('/api/connections', spec, 'durable-key-0001');
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    await s.app.close();
    s = await boot();
    const again = await s.post('/api/connections', spec, 'durable-key-0001');
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    assert.equal((await again.json()).id, firstBody.id);
    const conflict = await s.post('/api/connections', { ...spec, label: 'Different' }, 'durable-key-0001');
    assert.equal(conflict.status, 409);
    const st = await (await fetch(s.url + 'api/state', { headers: { cookie: s.cookie } })).json();
    assert.equal(st.connections.filter((c) => c.label === 'Claimed once').length, 1, 'one result for the repeated request across the restart');
    await s.app.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
