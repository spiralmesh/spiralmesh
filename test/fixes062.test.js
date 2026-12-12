// Regressions for the 0.6.2 corrections: Codex review 002 and its review note.
// Stand-ins and loopback fake servers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { ollama } from '../src/adapters/models.js';
import { createApp } from '../src/server.js';
import { startFakeServer } from './fake_servers.js';
import { PERSON, FAKE_KEY, CRITERIA, CHECKS, setup, fakes, fixturePrice, start, quiet, refusedWith, openDecision, rev } from './job_helpers.js';

test('billing is qualified by the exact endpoint: a priced model behind another endpoint, or an AI off this computer, has no trusted price', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const real = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Provider', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', key: FAKE_KEY });
  assert.equal(real.costBound, 'trusted');
  const proxy = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Same model, other operator', baseUrl: 'https://proxy.example', model: 'claude-opus-5-5', key: FAKE_KEY });
  assert.equal(proxy.costBound, 'unknown');
  assert.deepEqual(proxy.prices, { inputPerMTok: 0, outputPerMTok: 0 }, 'no tariff borrowed from another endpoint');
  await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: proxy.id, checker: c.id }), 'ROUTE_NOT_BOUNDED');
  const publicOllama = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Hosted runtime', baseUrl: 'https://models.example', model: 'm' });
  assert.equal(publicOllama.costBound, 'unknown', 'an AI off this computer is not free just because of its runtime');
  await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: b.id, checker: publicOllama.id }), 'ROUTE_NOT_BOUNDED');
});

test('Stop chosen on a decision stops the whole job tree, like Stop', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const root = await start(engine, b, c, { caps: { maxCalls: 1 } });
  assert.equal(root.status, 'needs_decision');
  const child = await engine.spawnChild(PERSON, root.id, { goal: 'A smaller part' });
  await quiet(engine);
  assert.equal(engine.view(child.id).status, 'needs_decision', 'the child waits on the same root limit');
  const d = openDecision(engine.view(root.id), 'cap');
  await engine.decide(PERSON, root.id, { decisionId: d.id, choice: 'stop', ...rev(engine, root.id) });
  assert.equal(engine.view(root.id).status, 'stopped');
  assert.equal(engine.view(child.id).status, 'stopped', 'the child stopped too');
});

class GatedVault extends MemoryVault {
  hold() { this.gate = new Promise((r) => { this.open = r; }); this.reached = new Promise((r) => { this.waiting = r; }); }
  async use(handle) { if (this.gate) { this.waiting?.(); await this.gate; } return super.use(handle); }
}

async function queuedJob(opts = {}) {
  const vault = new GatedVault();
  const env = setup({ vault });
  const b = await env.engine.addConnection(PERSON, { kind: 'fake', label: 'Keyed stand-in', persona: 'keyed', key: FAKE_KEY });
  const { c } = await fakes(env.engine);
  vault.hold();
  const { job, card } = await env.engine.createJob(PERSON, { goal: 'g', criteria: CRITERIA, checks: CHECKS, builder: b.id, checker: c.id, ...opts });
  await env.engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(env.engine, job.id) });
  await vault.reached;
  return { ...env, vault, jobId: job.id };
}

test('the time limit is checked again right before dispatch: a call queued before the deadline and sent after it never goes out', async () => {
  const { engine, fake, vault, advance, jobId } = await queuedJob({ caps: { maxMinutes: 1 } });
  advance(61_000);
  vault.open();
  await quiet(engine);
  const v = engine.view(jobId);
  assert.equal(fake.calls.length, 0);
  assert.equal(v.attempts[0].state, 'not_dispatched');
  assert.equal(v.attempts[0].lateReason, 'the time limit passed');
  assert.ok(openDecision(v, 'cap'), 'the person is asked about the time limit');
});

test('a spending hold placed while a call waits is checked right before dispatch', async () => {
  const { engine, fake, vault, jobId } = await queuedJob();
  engine.state.jobs[jobId].counters.overrunHold = true; // as if another job under this root had just overrun
  vault.open();
  await quiet(engine);
  const v = engine.view(jobId);
  assert.equal(fake.calls.length, 0);
  assert.equal(v.attempts[0].state, 'not_dispatched');
  assert.equal(v.attempts[0].lateReason, 'spending is on hold after an overrun');
});

test('an unpriced hold placed while a call waits is checked right before dispatch, and its reason names no billing tier alone', async () => {
  // The hold follows a reply from another model as well as one on another tier (the runner review of 3d70aa8, problem 4).
  const { engine, fake, vault, jobId } = await queuedJob();
  engine.state.jobs[jobId].counters.unpricedHold = true; // as if another job under this root had a reply no trusted price covers
  vault.open();
  await quiet(engine);
  const v = engine.view(jobId);
  assert.equal(fake.calls.length, 0);
  assert.equal(v.attempts[0].state, 'not_dispatched');
  assert.equal(v.attempts[0].lateReason, 'spending is on hold after a reply no trusted price covers');
});

test('a restart reconciles every call that was out, including one already replaced', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-062-'));
  try {
    const one = setup({ store: new FileStore(dir) });
    const { b, c, x } = await fakes(one.engine, { c: { hold: true }, x: { hold: true } });
    let v = await start(one.engine, b, c, { backups: [x.id] });
    await one.fake.whenHeld(c.id);
    v = await one.engine.continueWith(PERSON, v.id, { role: 'checker', connectionId: x.id, expectedRevision: v.revision });
    await one.fake.whenHeld(x.id);
    const two = setup({ store: new FileStore(dir) });
    await two.engine.init();
    const w = two.engine.view(v.id);
    const old = w.attempts.find((a) => a.connectionId === c.id);
    const cur = w.attempts.find((a) => a.connectionId === x.id);
    assert.equal(old.state, 'uncertain', 'the replaced call is reconciled too');
    assert.equal(old.costState, 'unknown');
    assert.equal(cur.state, 'uncertain');
    assert.equal(w.usage.heldUsd, '0.0000', 'no reservation is left hanging');
    assert.ok(Number(w.usage.unknownUsd) > 0);
    assert.equal(w.status, 'paused');
    assert.equal(w.reconciliations.length, 3, 'fenced at handoff, then both calls at restart');
    one.fake.release(c.id); one.fake.release(x.id);
    await one.engine.idle();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a local model digest is bound to the consent: Test never replaces it, an unpinned model is refused, and dispatch checks the consented bytes', async () => {
  let served = 'sha256:' + 'a'.repeat(64);
  const srv = await startFakeServer('ollama', { persona: 'local-model', digest: () => served });
  try {
    const { engine } = setup({ workers: { ollama }, prices: fixturePrice('ollama', 'local-model', srv.origin) });
    const { b, c } = await fakes(engine);
    const o = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Local', baseUrl: srv.origin, model: 'local-model' });
    await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: b.id, checker: o.id }), 'MODEL_NOT_PINNED');
    let t = await engine.testConnection(PERSON, o.id);
    assert.equal(t.pinned.digest, served);
    served = 'sha256:' + 'e'.repeat(64);
    t = await engine.testConnection(PERSON, o.id);
    assert.equal(t.changed, true, 'Test reports the change');
    assert.equal(t.pinned.digest, 'sha256:' + 'a'.repeat(64), 'and does not replace the pin');
    // a job consents to the pinned bytes; the server now serves other bytes: nothing is sent
    served = 'sha256:' + 'a'.repeat(64);
    const { job, card } = await engine.createJob(PERSON, { goal: 'Write the help text', criteria: CRITERIA, checks: CHECKS, builder: b.id, checker: o.id });
    assert.equal(engine.state.jobs[job.id].modelPins[o.id], 'sha256:' + 'a'.repeat(64));
    // even if the connection's own pin moves (say, trusted in another job), this job keeps its consented digest
    engine.state.connections[o.id].pin = { model: 'local-model', digest: 'sha256:' + 'e'.repeat(64), at: 'elsewhere' };
    served = 'sha256:' + 'e'.repeat(64);
    await engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(engine, job.id) });
    await quiet(engine);
    const v = engine.view(job.id);
    const d = openDecision(v, 'model_changed');
    assert.ok(d, 'the consented digest is what counts');
    assert.equal(d.exactChange.digest.from, 'sha256:' + 'a'.repeat(64));
    assert.ok(!srv.requests.some((q) => q.url === '/api/chat'), 'no chat call left');
    const builderAttempt = v.attempts.find((a) => a.connectionId === b.id);
    assert.match(builderAttempt.modelEvidence, /stand-in/);
    const r = await engine.receipt(job.id);
    assert.ok(r.attempts.every((a) => typeof a.modelEvidence === 'string'), 'the receipt says how strong each model claim is');
  } finally {
    await srv.close();
  }
});

test('a repeated child-job request returns the child it created, not the parent', async () => {
  const app = await createApp({ demo: true, log: () => {} });
  try {
    const { url, launchUrl } = await app.listen(0);
    const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    const post = (p, body, key) => fetch(url.replace(/\/$/, '') + p, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) }).then((r) => r.json());
    const st = await (await fetch(url + 'api/state', { headers: { cookie } })).json();
    const id = (l) => st.connections.find((c) => c.label === l).id;
    const created = await post('/api/jobs', { goal: 'Parent', criteria: CRITERIA, builder: id('Stand-in builder'), checker: id('Stand-in checker'), caps: { maxCalls: 1 } }, 'child-key-parent-1');
    await post(`/api/jobs/${created.job.id}/consent`, { cardDigest: created.card.digest, expectedRevision: created.job.revision }, 'child-key-consent-1');
    await app.engine.idle();
    const first = await post(`/api/jobs/${created.job.id}/children`, { goal: 'A child' }, 'child-key-child-0001');
    const again = await post(`/api/jobs/${created.job.id}/children`, { goal: 'A child' }, 'child-key-child-0001');
    assert.equal(first.parentId, created.job.id);
    assert.equal(again.id, first.id, 'the replay names the created child');
  } finally {
    await app.close();
  }
});

test('Rules re-check item 2: two local names serving the same pinned bytes are one checker, at selection and at handoff', async () => {
  const same = 'sha256:' + '7'.repeat(64);
  const a = await startFakeServer('ollama', { persona: 'name-a', digest: same });
  const b2 = await startFakeServer('ollama', { persona: 'name-b', digest: same });
  try {
    const { engine } = setup({ workers: { ollama }, prices: { ...fixturePrice('ollama', 'name-a', a.origin), ...fixturePrice('ollama', 'name-b', b2.origin) } });
    const { c } = await fakes(engine, { c: { unavailable: true } });
    const oa = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Local A', baseUrl: a.origin, model: 'name-a' });
    const ob = await engine.addConnection(PERSON, { kind: 'ollama', label: 'Local B', baseUrl: b2.origin, model: 'name-b' });
    await engine.testConnection(PERSON, oa.id);
    await engine.testConnection(PERSON, ob.id);
    assert.notEqual(engine.listConnections().find((x) => x.id === oa.id).principalId, engine.listConnections().find((x) => x.id === ob.id).principalId, 'different names');
    await refusedWith(engine.createJob(PERSON, { goal: 'g', builder: oa.id, checker: ob.id }), 'CHECKER_NOT_INDEPENDENT');
    const v = await start(engine, oa, c, { backups: [ob.id] });
    assert.equal(v.status, 'paused', 'the checker could not be reached, and the only backup has the builder\'s bytes');
    await refusedWith(engine.continueWith(PERSON, v.id, { role: 'checker', connectionId: ob.id, expectedRevision: v.revision }), 'CHECKER_NOT_INDEPENDENT');
  } finally {
    await a.close(); await b2.close();
  }
});
