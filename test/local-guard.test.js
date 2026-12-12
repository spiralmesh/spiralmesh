import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalGuard, guardSession, guardTurn } from '../src/local-guard.js';

// Product owner decision (2026-12-01): SPIRALMESH never sends local work behind one of its own requests that is still running on the
// local model service, or whose release the service has not confirmed. These tests use a scripted service report; no
// model or local service is contacted.
const MODEL = 'gpt-oss:20b';
const scripted = (frames) => { let i = 0; return async () => frames[Math.min(i++, frames.length - 1)]; };
const loaded = (expires_at) => [{ name: MODEL, expires_at }];

test('nothing recorded, or a reply arrived: the service is free', async () => {
  const guard = createLocalGuard(scripted([[]]), { pauseMs: 1 });
  assert.deepEqual(await guard.state(), { busy: false, released: [] });
  const token = guard.begin(MODEL, null);
  assert.equal((await guard.state()).kind, 'running', 'a request in flight keeps the service busy');
  guard.end(token);
  assert.equal((await guard.state()).busy, false);
});

test('an abandoned request stays busy until the service shows its release; a loaded model is not proof of idleness', async () => {
  // Loaded before the request (expiry E0). While the cancelled request still runs, the expiry stays E0: not released.
  const reads = [loaded('E0'), loaded('E0'), loaded('E0'), loaded('E1'), loaded('E1')];
  const guard = createLocalGuard(scripted(reads), { pauseMs: 1, readActivity: async () => 0 });
  const token = guard.begin(MODEL, 'E0', 'att-1');
  guard.abandon(token, 'cancelled');
  const waiting = await guard.state();
  assert.equal(waiting.busy, true);
  assert.equal(waiting.kind, 'releasing');
  // The expiry moved from E0 to E1 between reads: not yet settled.
  assert.equal((await guard.state()).busy, true);
  // Settled on E1, different from E0: the runtime ended the request.
  const free = await guard.state();
  assert.equal(free.busy, false);
  assert.equal(free.released.length, 1);
  assert.deepEqual({ attemptId: free.released[0].attemptId, reason: free.released[0].reason },
    { attemptId: 'att-1', reason: 'cancelled' });
  assert.match(free.released[0].evidence, /^model expiry reset after the request ended, and the runtime was idle \(0 CPU-ms per second\)$/);
});

// The acceptance reviewer's review of the pinned scheduler: the scheduler records a request as finished when its HTTP
// context ends, so a settled new expiry alone does not prove the runner stopped. It must also be idle.
test('a settled new expiry is not a release while the runner still computes or its activity cannot be read', async () => {
  let cpu = 11700;
  const guard = createLocalGuard(scripted([loaded('E1')]), { pauseMs: 1, readActivity: async () => { if (cpu === null) throw new Error('unreadable'); return cpu; } });
  guard.abandon(guard.begin(MODEL, 'E0'), 'cancelled');
  const computing = await guard.state();
  assert.equal(computing.busy, true);
  assert.match(computing.detail, /still computing \(11700 CPU-ms per second\)/);
  cpu = null;
  const unreadable = await guard.state();
  assert.equal(unreadable.busy, true);
  assert.match(unreadable.detail, /could not be read/);
  cpu = 3;
  const free = await guard.state();
  assert.equal(free.busy, false);
  assert.match(free.released[0].evidence, /runtime was idle \(3 CPU-ms per second\)/);
  // Without an activity reading the expiry path never confirms a release.
  const blind = createLocalGuard(scripted([loaded('E1')]), { pauseMs: 1 });
  blind.abandon(blind.begin(MODEL, 'E0'), 'cancelled');
  assert.equal((await blind.state()).busy, true);
});

test('the first request after a load reports a moving expiry, which is never taken as a release', async () => {
  const reads = [loaded('T1'), loaded('T2'), loaded('T3'), loaded('T4'), loaded('F'), loaded('F')];
  const guard = createLocalGuard(scripted(reads), { pauseMs: 1, readActivity: async () => 0 });
  guard.abandon(guard.begin(MODEL, null), 'no reply');
  assert.equal((await guard.state()).busy, true);
  assert.equal((await guard.state()).busy, true);
  assert.equal((await guard.state()).busy, false, 'settled after the request ended');
});

test('a model that is no longer loaded has nothing running; an unreadable service stays busy', async () => {
  const gone = createLocalGuard(scripted([[], []]), { pauseMs: 1 });
  gone.abandon(gone.begin(MODEL, 'E0'), 'cancelled');
  const free = await gone.state();
  assert.equal(free.busy, false);
  assert.equal(free.released[0].evidence, 'model no longer loaded');
  const silent = createLocalGuard(async () => { throw new Error('refused'); }, { pauseMs: 1 });
  silent.abandon(silent.begin(MODEL, 'E0'), 'cancelled');
  const state = await silent.state();
  assert.equal(state.busy, true);
  assert.match(state.detail, /did not answer/);
  // An unreadable expiry before the request can only be released by the model leaving.
  const unknown = createLocalGuard(scripted([loaded('E9'), loaded('E9')]), { pauseMs: 1 });
  unknown.abandon(unknown.begin(MODEL, undefined), 'cancelled');
  assert.equal((await unknown.state()).busy, true);
});

test('a local session sends with the caller allowance, passes the cancellation signal, and abandons only a request with no reply', async () => {
  const guard = createLocalGuard(scripted([loaded('E0')]), { pauseMs: 1 });
  const control = new AbortController();
  const seen = [];
  const base = async (endpoint, body, ms, id, signal) => {
    seen.push({ endpoint, ms, signal });
    if (endpoint !== '/api/chat') return { ok: true };
    if (body.mode === 'refuse') throw Object.assign(new Error('refused'), { kind: 'local_runtime' });
    if (body.mode === 'hang') return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { kind: 'uncertain' })), { once: true }));
    return { message: { content: 'ok' } };
  };
  const session = guardSession(base, guard, control.signal, 'att-9');
  assert.deepEqual(await session.request('/api/show', { model: MODEL }, 1000, null), { ok: true });
  assert.equal(seen[0].signal, control.signal);
  await session.prepare(MODEL, 1000);
  await session.request('/api/chat', { model: MODEL }, 777, null);
  assert.equal(seen.at(-1).ms, 777, 'the caller allowance is sent as given');
  assert.equal((await guard.state()).busy, false, 'a reply ends the record');
  await assert.rejects(session.request('/api/chat', { model: MODEL, mode: 'refuse' }, 1000, null));
  assert.equal((await guard.state()).busy, false, 'a refusal came from the service');
  await session.prepare(MODEL, 1000);
  const hanging = session.request('/api/chat', { model: MODEL, mode: 'hang' }, 1000, null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await guard.state()).kind, 'running');
  control.abort();
  await assert.rejects(hanging);
  assert.equal((await guard.state()).kind, 'releasing', 'cancelled without a reply: busy until the release is confirmed');
  await assert.rejects(session.request('/api/chat', { model: MODEL }, 1000, null), { detailCode: 'local_cancelled' });
  assert.equal(seen.filter((s) => s.endpoint === '/api/chat').length, 3, 'nothing sent after Stop');
});

// Codex's verification: the expiry read used to run inside the request wrapper, after the generation
// was counted and after the caller computed its allowance; with 10 ms left and a 45 ms read it sent 59 ms later with the
// stale 10 ms. Now the read runs before the generation is counted, and a Stop or deadline that wins during it counts and
// sends nothing.
test('a deadline or Stop that wins during the expiry read counts no generation and sends nothing', async () => {
  const slow = (ms) => createLocalGuard(async () => { await new Promise((r) => setTimeout(r, ms)); return []; }, { pauseMs: 1 });
  let sends = 0, counted = 0;
  const base = async () => { sends++; return { message: { content: 'ok' } }; };
  const deadline = Date.now() + 10;
  const turn = { assertCurrent: () => deadline - Date.now(), startGeneration: async () => { counted++; } };
  const late = guardTurn(turn, guardSession(base, slow(45), new AbortController().signal), MODEL);
  await assert.rejects(late.startGeneration({ number: 1 }), { kind: 'local_limit' });
  const control = new AbortController();
  const stopping = guardTurn({ assertCurrent: () => 60_000, startGeneration: async () => { counted++; } }, guardSession(base, slow(30), control.signal), MODEL);
  setTimeout(() => control.abort(), 5);
  await assert.rejects(stopping.startGeneration({ number: 1 }), { detailCode: 'local_cancelled' });
  assert.equal(counted, 0, 'no generation counted');
  assert.equal(sends, 0, 'nothing sent');
  // With time left, the read runs first and the generation is counted once, before the send.
  const fine = guardTurn({ assertCurrent: () => 60_000, startGeneration: async () => { counted++; } }, guardSession(base, slow(5), new AbortController().signal), MODEL);
  await fine.startGeneration({ number: 1 });
  assert.equal(counted, 1);
});
