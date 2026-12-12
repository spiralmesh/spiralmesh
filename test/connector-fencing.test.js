// Leases, epochs, sessions and fencing of the project connector (builder C, DESIGN-CONNECTOR-001-r2 3.5 to 3.8 and 7.2): every
// way a Codex step ends, the lost-reply re-take, the person's three buttons, the finish races, the timed job lock, renewals,
// the exact limits, and the connector connection refused on every other card. Each gate has a test that fails without it.
// Engine calls stand in for the connector service and the connector process; no real client, provider or account is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeSignIn } from '../src/native-claude-contract.js';
import { verifyReceipt } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { setup, fakes, PERSON as HELPER_PERSON, CRITERIA, CHECKS, quiet as fakeQuiet } from './job_helpers.js';
import { FIXED_OP, GatedStore, MINUTE, PERSON, READER_SESSION, cardSpec, connections, docker, editable, engineOf, projectOf, quiet,
  refused, sha, session, take, transport, world } from './connector_helpers.js';

const PARTIAL = 'module.exports=(a,b)=>a*b; // started\n';
const writes = (w, s, token, fingerprint) => [
  ['save', () => w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'lib/op.js', content: PARTIAL + '// late\n' })],
  ['checkpoint', () => w.engine.connectorCheckpoint(w.bind('codex'), { session: s, lease: token })],
  ['finish', () => w.engine.connectorFinish(w.bind('codex'), { session: s, lease: token, fingerprint })],
];
// The old process's save, check-in and finish are each refused with one of codes, and change no state the job holds.
async function oldWritesRefused(w, s, token, fingerprint, codes) {
  const job = w.job();
  const before = { revision: job.revision, progress: structuredClone(job.progress), candidates: job.candidates.length };
  for (const [name, call] of writes(w, s, token, fingerprint)) {
    await assert.rejects(call(), e => codes.includes(e.code), name);
  }
  assert.deepEqual({ revision: job.revision, progress: job.progress, candidates: job.candidates.length }, before);
}
const held = handlers => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  return { release, handlers: { ...handlers, gate: async record => { if (record.provider === 'openai') await gate; } } };
};

test('a reported stop, Codex stopped, a new window, the API button: the old lease never writes again', docker, async t => {
  const hold = held();
  const w = await world(t, { handlers: hold.handlers, card: { backup: 'none', alternate: true, steps: 4 } });
  // A reported stop: the step ends, the session is not retired, Codex steps remain, so Codex again.
  let first = await take(w);
  let saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorReportStop(w.bind('codex'), { session: first.s, lease: first.token, reason: 'cannot_finish' });
  await quiet(w.engine);
  await oldWritesRefused(w, first.s, first.token, saved.fingerprint, ['LEASE_FENCED']);
  // Nor can it read the task of the step that ended (review T3).
  await refused(w.engine.connectorReadTask(w.bind('codex'), { session: first.s, lease: first.token }), 'LEASE_FENCED');
  const refusals = w.job().events.filter(e => e.type === 'connector.refused');
  assert.ok(refusals.length >= 1 && refusals.every(e => e.data.code === 'LEASE_FENCED' && e.data.bindingId === w.bind('codex').bindingId));
  assert.equal(new Set(refusals.map(e => e.data.attemptId + e.data.code)).size, refusals.length, 'at most one record per binding, attempt and code');
  // Codex stopped (the person): the session is retired; with steps left the same app is offered the next step.
  const second = await take(w, { s: first.s });
  assert.equal(second.result.start.fingerprint, saved.fingerprint);
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: second.result.step.id, then: 'next' });
  await quiet(w.engine);
  await oldWritesRefused(w, first.s, second.token, saved.fingerprint, ['LEASE_FENCED']);
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: first.s }), 'SESSION_RETIRED');
  const fence = w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1);
  assert.deepEqual([fence.data.kind, fence.data.by, fence.data.retiredSessionSha256], ['person_stopped', 'owner', first.s.sha256]);
  // A new window: the old window is shut out whether it calls before or after the new one.
  const third = await take(w, { s: session(2) });
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: third.result.step.id, then: 'same' });
  await quiet(w.engine);
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: session(2) }), 'SESSION_RETIRED');
  const fourth = await take(w, { s: session(3) });
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: session(2) }), 'SESSION_RETIRED');
  await oldWritesRefused(w, session(2), third.token, saved.fingerprint, ['LEASE_FENCED', 'NO_LEASE_HERE']);
  // The API button: the step ends and gpt-6.2-sol continues from the last save; Codex's late writes change nothing.
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: fourth.result.step.id, then: 'api' });
  await new Promise(resolve => setTimeout(resolve, 50));
  await oldWritesRefused(w, session(3), fourth.token, saved.fingerprint, ['LEASE_FENCED']);
  // A button that names a step that changed answers STALE_STEP.
  await refused(w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: fourth.result.step.id, then: 'next' }), 'STALE_STEP');
  hold.release();
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

test('two sessions, a lost take_step reply, and a reader ticket with a valid lease token', docker, async t => {
  const w = await world(t, { card: { reader: true } });
  const codex = w.bind('codex'), reader = w.bind('claude');
  const lost = await take(w, { s: session(1) });
  // Another session cannot take the step while the lease lives, and has no lease to write with.
  await refused(w.engine.connectorTakeStep(codex, { session: session(2) }), 'STEP_TAKEN');
  await refused(w.engine.connectorSaveFile(codex, { session: session(2), lease: lost.token, path: 'lib/op.js', content: PARTIAL }), 'NO_LEASE_HERE');
  // The reply was lost: the same session takes it again while it is unused, with a new token and the next lease number.
  const again = await take(w, { s: session(1) });
  assert.notEqual(again.token, lost.token);
  const taken = w.job().events.filter(e => e.type === 'connector.step_taken');
  assert.deepEqual(taken.map(e => [e.data.leaseNo, e.data.retake]), [[1, false], [2, true]]);
  await refused(w.engine.connectorSaveFile(codex, { session: session(1), lease: lost.token, path: 'lib/op.js', content: PARTIAL }), 'LEASE_FENCED');
  // Presenting the live token gives the same step back, with no new lease and no event.
  const same = await w.engine.connectorTakeStep(codex, { session: session(1), lease: again.token });
  assert.deepEqual([same.step.id, Object.hasOwn(same.lease, 'token')], [again.result.step.id, false]);
  assert.equal(w.job().events.filter(e => e.type === 'connector.step_taken').length, 2);
  // A reader's ticket with Codex's valid lease token: every write is refused.
  for (const call of [() => w.engine.connectorSaveFile(reader, { session: session(1), lease: again.token, path: 'lib/op.js', content: PARTIAL }),
    () => w.engine.connectorCheckpoint(reader, { session: session(1), lease: again.token }),
    () => w.engine.connectorReportStop(reader, { session: session(1), lease: again.token, reason: 'cannot_finish' }),
    () => w.engine.connectorFinish(reader, { session: session(1), lease: again.token, fingerprint: sha('x') })]) await refused(call(), 'SCOPE_NOT_ALLOWED');
  // Once the lease is used, a retry without the token is another caller.
  await w.engine.connectorSaveFile(codex, { session: session(1), lease: again.token, path: 'lib/op.js', content: PARTIAL });
  await refused(w.engine.connectorTakeStep(codex, { session: session(1) }), 'STEP_TAKEN');
  // A session that reported Claude Code on the Codex binding: the honest mistake is refused (a guard, not a boundary).
  await refused(w.engine.connectorTakeStep(codex, { session: session(4, { name: 'claude-code', family: 'claude' }) }), 'CLIENT_MISMATCH');
  await refused(w.engine.connectorReadTask(codex, { session: session(4, { name: 'claude-code', family: 'claude' }), lease: again.token }), 'CLIENT_MISMATCH');
  assert.equal(w.engine.connectorLeaseHeld(w.id, again.result.step.id), true);
  assert.equal(w.engine.connectorLeaseHeld(w.id, 'att-unknown'), false);
});

test('every lease test refuses on its own, with its code, and a passing write uses the lease', docker, async t => {
  const w = await world(t);
  const { s, token, result } = await take(w);
  const job = w.job(), at = job.attempts.find(a => a.id === result.step.id), grant = job.grants[0];
  const save = () => w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'lib/op.js', content: PARTIAL });
  // Each record edit stands for one way the step could have moved on; it is put back before the next.
  const cases = [
    ['the attempt in flight', () => { const was = job.inflight; job.inflight = 'att-other'; return () => { job.inflight = was; }; }, 'LEASE_FENCED'],
    ['the attempt state', () => { at.state = 'fenced'; return () => { at.state = 'sent'; }; }, 'LEASE_FENCED'],
    ['the epoch', () => { job.roles.builder.epoch += 1; return () => { job.roles.builder.epoch -= 1; }; }, 'LEASE_FENCED'],
    ['the grant', () => { const was = at.terminalGrantId; at.terminalGrantId = 'grant-other'; return () => { at.terminalGrantId = was; }; }, 'LEASE_FENCED'],
    ['the card', () => { const was = grant.cardDigest; grant.cardDigest = '0'.repeat(64); return () => { grant.cardDigest = was; }; }, 'LEASE_FENCED'],
    ['the binding', () => { const was = at.connector.bindingId; at.connector.bindingId = 'cbind-other'; return () => { at.connector.bindingId = was; }; }, 'LEASE_FENCED'],
    ['the expiry', () => { w.advance(20 * MINUTE); return () => w.advance(-20 * MINUTE); }, 'LEASE_EXPIRED'],
    // The lease and the binding never outlive the deadline; both are moved past it so that only the deadline test is left.
    ['the deadline', () => { const b = job.connectorBindings[0], was = [at.connector.expiresAt, b.expiresAt], later = new Date(w.clock() + 300 * MINUTE).toISOString();
      at.connector.expiresAt = later; b.expiresAt = later; w.advance(240 * MINUTE);
      return () => { w.advance(-240 * MINUTE); [at.connector.expiresAt, b.expiresAt] = was; }; }, 'DEADLINE_PASSED'],
    ['the finish', () => { at.connector.finishRequestedAt = new Date(w.clock()).toISOString(); return () => { at.connector.finishRequestedAt = null; }; }, 'ALREADY_FINISHED'],
    ['the job state', () => { job.status = 'paused'; return () => { job.status = 'running'; }; }, 'JOB_NOT_RUNNING'],
  ];
  for (const [name, edit, code] of cases) {
    const restore = edit();
    await refused(save(), code).catch(e => { throw new Error(name + ': ' + e.message); });
    restore();
  }
  assert.equal(at.connector.leaseUsed, false, 'no refused write used the lease');
  await save();
  assert.equal(at.connector.leaseUsed, true);
  // The path is a string matched against the approved list; nothing is opened by it.
  for (const path of ['test/index.js', '../index.js', 'INDEX.JS', 'index.js ', 'lib\\op.js', 'spiralmesh-project.json'])
    await refused(w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path, content: 'x' }), 'PATH_NOT_EDITABLE');
  await refused(w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'index.js', content: 'a\u0000b' }), 'CONTENT_INVALID');
  await refused(w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'index.js', content: 'x'.repeat(100_001) }), 'CONTENT_INVALID');
  await refused(w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'index.js', content: 'y'.repeat(99_990) }), 'FILES_TOO_LARGE');
  await refused(w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'index.js', content: '// sk-proj-' + 'B'.repeat(30) + '\n' }), 'SECRET_IN_TEXT');
  // A CRLF file is normal on Windows: carriage returns and tabs are accepted in a project file.
  await w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: token, path: 'index.js', content: "module.exports=require('./lib/op');\r\n\t\r\n" });
  await refused(w.engine.connectorCheckpoint(w.bind('codex'), { session: s, lease: token, fingerprint: sha('another') }), 'FINGERPRINT_MISMATCH');
  await refused(w.engine.connectorReportStop(w.bind('codex'), { session: s, lease: token, reason: 'other' }), 'BAD_INPUT');
  await refused(w.engine.connectorReportStop(w.bind('codex'), { session: s, lease: token, reason: 'cannot_finish', detail: 'mail ' + 'someone' + '@' + 'example.com' }),
    'PERSONAL_DATA_IN_TEXT');
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: session(5), reportedModel: 'sk-proj-' + 'C'.repeat(24) }), 'SECRET_IN_TEXT');
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: session(5), reportedModel: 'gpt\u2028' }), 'CONTENT_INVALID');
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: null }), 'BAD_INPUT');
});

test('lease expiry hands on without retiring the session; take_step handles an expired lease first; the tick and the deadline', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 3, apiCalls: 2 } });
  const codex = w.bind('codex');
  const first = await take(w);
  const saved = await w.engine.connectorSaveFile(codex, { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  w.advance(20 * MINUTE);
  await refused(w.engine.connectorSaveFile(codex, { session: first.s, lease: first.token, path: 'index.js', content: 'x' }), 'LEASE_EXPIRED');
  // A read under a lease that ran out is refused too, before the tick ends the step (review T4).
  await refused(w.engine.connectorReadTask(codex, { session: first.s, lease: first.token }), 'LEASE_EXPIRED');
  // take_step finds the expired lease, ends that step as the tick would, and answers with what waits now.
  await refused(w.engine.connectorTakeStep(codex, { session: first.s }), 'NO_WAITING_STEP');
  await quiet(w.engine);
  const fence = w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1);
  assert.deepEqual([fence.data.kind, fence.data.retiredSessionSha256, fence.data.hash], ['lease_expired', null, saved.fingerprint]);
  assert.equal(w.job().attempts.find(a => a.id === first.result.step.id).error.kind, 'connector_lease_expired');
  // The same slow session takes the next step, which starts from its last save.
  const second = await take(w, { s: first.s });
  assert.equal(second.result.start.fingerprint, saved.fingerprint);
  // The tick: a lease that ran out is ended at the next tick.
  w.advance(21 * MINUTE);
  await w.engine.connectorTick();
  await quiet(w.engine);
  assert.equal(w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'lease_expired');
  // The third and last step waits; at the deadline the tick ends it, the job holds and the binding expires.
  const third = await take(w, { s: first.s });
  assert.equal(third.result.step.number, 3);
  w.set(Date.parse(w.job().connectorBindings[0].expiresAt));
  await refused(w.engine.connectorTakeStep(codex, { session: session(9) }), 'BINDING_EXPIRED');
  await w.engine.connectorTick();
  await quiet(w.engine);
  const job = w.job();
  assert.deepEqual([job.status, job.blocked.reason], ['paused', 'trial_limit']);
  assert.deepEqual(job.connectorBindings.map(b => b.revokedWhy), ['expired']);
  assert.equal(job.events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'deadline');
  await refused(w.engine.connectorStatus(codex, { session: first.s }), 'BINDING_EXPIRED');
});

test('the deadline is exact, Codex steps end at the card\'s number, and a card with more than 7 calls uses all of them', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 6, apiCalls: 2 } });
  const codex = w.bind('codex');
  for (let n = 1; n <= 5; n++) {
    const step = await take(w, { s: session(n) });
    assert.equal(step.result.step.number, n);
    await w.engine.connectorReportStop(codex, { session: session(n), lease: step.token, reason: 'cannot_finish' });
    await quiet(w.engine);
  }
  // The sixth step: 6 calls used before the review, which the local card's call rule would have held (design 3.3).
  const last = await take(w, { s: session(6) });
  const saved = await w.engine.connectorSaveFile(codex, { session: session(6), lease: last.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(codex, { session: session(6), lease: last.token, fingerprint: saved.fingerprint });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.view().usage.calls, 7);
  // Steps at the limit: a card with 2 steps holds after the second ends.
  const two = await world(t, { card: { backup: 'none', steps: 2, apiCalls: 2 } });
  let handoffs = 0;
  for (const n of [1, 2]) {
    const step = await take(two, { s: session(n) });
    handoffs = two.job().handoffs.length;
    await two.engine.connectorReportStop(two.bind('codex'), { session: session(n), lease: step.token, reason: 'usage_limit' });
    await quiet(two.engine);
  }
  assert.deepEqual([two.job().status, two.job().blocked.reason], ['paused', 'connector_step_limit']);
  // The last step's end counts the steps itself: no hand-off is prepared for a step the card does not allow.
  assert.equal(two.job().handoffs.length, handoffs);
  // A Retry offers no third step: the card's dispatch rule holds it at the same reason.
  const attempts = two.job().attempts.length;
  await two.engine.retry(PERSON, two.id, { expectedRevision: two.view().revision });
  await quiet(two.engine);
  assert.deepEqual([two.job().status, two.job().blocked?.reason, two.job().attempts.length], ['paused', 'connector_step_limit', attempts]);
  // The deadline: a take one millisecond before it works, at it is refused.
  const late = await world(t, { card: { backup: 'none', steps: 1, apiCalls: 2, minutes: 60 } });
  late.advance(60 * MINUTE - 1);
  await take(late);
  late.advance(1);
  await refused(late.engine.connectorTakeStep(late.bind('codex'), { session: session(2) }), 'BINDING_EXPIRED');
});

test('64 saves per step, renewals at most once per 2 minutes, every renewal recorded and saved', docker, async t => {
  const w = await world(t);
  const codex = w.bind('codex');
  const { s, token, result } = await take(w);
  const at = w.job().attempts.find(a => a.id === result.step.id);
  const saves = () => w.store.saves;
  // Check-ins 30 seconds apart: the store is written only when one renews.
  const counted = [];
  for (let i = 1; i <= 8; i++) {
    w.advance(30_000);
    const before = saves();
    const check = await w.engine.connectorCheckpoint(codex, { session: s, lease: token });
    counted.push([check.renewed, saves() - before]);
  }
  assert.deepEqual(counted, [[false, 0], [false, 0], [false, 0], [true, 1], [false, 0], [false, 0], [false, 0], [true, 1]]);
  assert.equal(w.job().events.filter(e => e.type === 'connector.checkpoint').length, 2);
  assert.equal(at.connector.expiresAt, new Date(w.clock() + 20 * MINUTE).toISOString());
  for (let i = 1; i <= 64; i++) await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a+b; // ' + i + '\n' });
  await refused(w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP }), 'SAVE_LIMIT');
  assert.equal(at.connector.saves, 64);
  // The same bytes as the last save are no save.
  const same = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a+b; // 64\n' });
  assert.equal(same.saves.used, 64);
});

test('the timed job lock: a connector write that cannot get the lock in time does nothing and answers JOB_BUSY', docker, async t => {
  const store = new GatedStore();
  const w = await world(t, { engine: engineOf({ store, lockWaitMs: 100 }), card: { reader: true } });
  const codex = w.bind('codex');
  const { s, token } = await take(w);
  // A note's save is held: its write keeps the job's lock.
  const gate = store.arm();
  const note = w.engine.connectorAddNote(w.bind('claude'), { session: READER_SESSION, text: 'A note held in its save.' });
  await gate.reached;
  const events = w.job().events.length, revision = w.job().revision;
  // A busy write answers within the lock wait; one that waits for the lock instead fails here, naming the code it owed.
  const answered = promise => Promise.race([promise, new Promise((resolve, reject) =>
    setTimeout(() => reject(Error('expected JOB_BUSY within 5 seconds, but the write waited for the lock')), 5000).unref())]);
  for (const call of [() => w.engine.connectorTakeStep(codex, { session: session(2) }),
    () => w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: PARTIAL }),
    () => w.engine.connectorCheckpoint(codex, { session: s, lease: token }),
    () => w.engine.connectorReportStop(codex, { session: s, lease: token, reason: 'cannot_finish' }),
    () => w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: sha('x') }),
    () => w.engine.connectorAddNote(codex, { session: s, text: 'busy' })]) await answered(refused(call(), 'JOB_BUSY'));
  assert.deepEqual([w.job().events.length, w.job().revision], [events, revision], 'the busy calls changed nothing');
  gate.release();
  assert.equal((await note).duplicate, false);
  // The chain is not left blocked: writes work again at once.
  const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: PARTIAL });
  assert.equal(saved.saves.used, 1);
  // Status and read_task take no lock.
  const again = store.arm();
  const held = w.engine.connectorAddNote(w.bind('claude'), { session: READER_SESSION, text: 'Another held note.' });
  await again.reached;
  assert.equal((await w.engine.connectorStatus(codex, { session: s, lease: token })).jobs[0].whoMayChange.heldByThisSession, true);
  assert.equal((await w.engine.connectorReadTask(codex, { session: s, lease: token })).part, 1);
  again.release();
  await held;
});

test('finish races: Stop overtakes a finish (late), a write after finish, the deadline at the request, the tick, a restart and a crash', docker, async t => {
  // Stop after finish, before the settle: the step is fenced, the settle records it late, and no version is added.
  {
    const store = new GatedStore();
    const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }) });
    const codex = w.bind('codex');
    const { s, token } = await take(w);
    const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
    const gate = store.arm();
    const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
    await gate.reached;
    // The Stop is requested while the finish is recorded: a write queued before it runs answers JOB_NOT_RUNNING.
    const stop = w.engine.stop(PERSON, w.id);
    await new Promise(resolve => setTimeout(resolve, 30));
    const write = w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'index.js', content: 'late\n' });
    gate.release();
    assert.equal((await finish).status, 'received');
    await stop;
    await refused(write, 'JOB_NOT_RUNNING');
    await quiet(w.engine);
    const at = w.job().attempts.find(a => a.lane === 'connector');
    assert.deepEqual([at.state, w.job().candidates.length, w.job().status], ['late', 0, 'stopped']);
    assert.ok(w.job().events.some(e => e.type === 'attempt.late' && e.data.attemptId === at.id));
    const verified = await verifyReceipt(await w.engine.receipt(w.id));
    assert.equal(verified.ok, true, JSON.stringify(verified));
  }
  // Finish before the deadline, settled after it: judged at the request, the version is applied.
  {
    const store = new GatedStore();
    const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }), card: { minutes: 60, backup: 'none', apiCalls: 2 } });
    const codex = w.bind('codex');
    const { s, token } = await take(w);
    const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
    // Check-ins keep the lease alive to a minute before the deadline; the last renewal stops at the deadline.
    for (const minutes of [19, 19, 19, 2]) {
      w.advance(minutes * MINUTE);
      assert.equal((await w.engine.connectorCheckpoint(codex, { session: s, lease: token })).renewed, true);
    }
    assert.equal(w.job().attempts.find(a => a.lane === 'connector').connector.expiresAt, w.job().connectorBindings[0].expiresAt);
    const gate = store.arm();
    const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
    await gate.reached;
    w.advance(2 * MINUTE);
    gate.release();
    await finish;
    await quiet(w.engine);
    assert.equal(w.job().candidates.length, 1, JSON.stringify(w.job().blocked));
    assert.equal(w.job().candidates[0].hash, saved.fingerprint);
    assert.notEqual(w.job().blocked?.reason, 'expired_reply');
  }
  // Finish, then the lease expiry passes and the tick runs before the settle: the tick skips it and it settles.
  {
    const store = new GatedStore();
    const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }) });
    const codex = w.bind('codex');
    const { s, token } = await take(w);
    const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
    const gate = store.arm();
    const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
    await gate.reached;
    w.advance(25 * MINUTE);
    const tick = w.engine.connectorTick();
    await new Promise(resolve => setTimeout(resolve, 30));
    gate.release();
    await finish;
    await tick;
    await quiet(w.engine);
    assert.equal(w.job().events.some(e => e.type === 'connector.writer_fenced'), false, 'the tick ignored the finished step');
    assert.equal(w.job().candidates[0]?.hash, saved.fingerprint);
  }
  // A write queued behind a finish, before its settle: the step already finished. Then a restart between finish and settle:
  // init settles it before the first tick.
  {
    const store = new GatedStore();
    const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }) });
    const codex = w.bind('codex');
    const { s, token } = await take(w);
    const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
    const gate = store.arm();
    const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
    await gate.reached;
    const write = w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'index.js', content: 'late\n' });
    gate.release();
    await finish;
    await refused(write, 'ALREADY_FINISHED');
    // The process dies before its settle saves anything: the old engine's next save never lands.
    store.arm();
    const after = new MemoryStore();
    after.data = structuredClone(store.data);
    const next = engineOf({ store: after, vault: w.vault });
    await next.engine.init();
    await next.engine.connectorTick();
    await quiet(next.engine);
    const job = next.engine.state.jobs[w.id];
    assert.equal(job.candidates[0]?.hash, saved.fingerprint, JSON.stringify(job.blocked));
    assert.equal(job.status, 'complete', JSON.stringify(job.blocked));
  }
  // A settle whose work throws is caught: the job holds with an internal error, and nothing is left unhandled.
  {
    const store = new GatedStore();
    const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }) });
    const codex = w.bind('codex');
    const { s, token } = await take(w);
    const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
    const gate = store.arm();
    const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
    await gate.reached;
    w.job().progress.content = w.job().progress.content.replace('a+b', 'a/b');
    gate.release();
    await finish;
    await quiet(w.engine);
    assert.deepEqual([w.job().status, w.job().blocked.reason], ['paused', 'internal_error']);
  }
});

test('Stop, Resume and the same binding: the next Codex step starts from the stopped step\'s saves', docker, async t => {
  const store = new GatedStore();
  const w = await world(t, { engine: engineOf({ store, lockWaitMs: 2_000 }), card: { backup: 'none', alternate: true } });
  const codex = w.bind('codex');
  const first = await take(w);
  const saved = await w.engine.connectorSaveFile(codex, { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  // A write that comes while a Stop is requested and not yet applied answers JOB_NOT_RUNNING.
  const gate = store.arm();
  const note = w.engine.connectorAddNote(codex, { session: first.s, text: 'Holding the lock for a moment.' });
  await gate.reached;
  const write = w.engine.connectorSaveFile(codex, { session: first.s, lease: first.token, path: 'index.js', content: 'x\n' });
  const stop = w.engine.stop(PERSON, w.id);
  await new Promise(resolve => setTimeout(resolve, 30));
  gate.release();
  await note;
  await refused(write, 'JOB_NOT_RUNNING');
  await stop;
  await oldWritesRefused(w, first.s, first.token, saved.fingerprint, ['JOB_NOT_RUNNING']);
  assert.equal(w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'job_stopped');
  assert.deepEqual(w.job().connectorBindings.map(b => b.revokedAt), [null], 'Stop does not revoke');
  await w.engine.resume(PERSON, w.id, { expectedRevision: w.view().revision });
  await quiet(w.engine);
  const second = await take(w, { s: first.s });
  assert.equal(second.result.start.fingerprint, saved.fingerprint, 'the saves of the stopped step travel');
});

test('revocation, Reconnect, rotation at start, the install token, and a reopened store re-exports identical receipts', docker, async t => {
  const hold = held();
  const w = await world(t, { handlers: hold.handlers });
  const codex = w.bind('codex');
  const { s, token } = await take(w);
  await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: PARTIAL });
  // Disconnect Codex from this job: the ticket is refused, the live lease is fenced and the job is handed on.
  const revokedTicket = w.tickets.filter(x => x.jobId === w.id && x.client === 'codex').at(-1).token;
  assert.equal(w.engine.connectorBindingByTokenHash(sha(revokedTicket))?.bindingId, codex.bindingId);
  await w.engine.connectorRevoke(PERSON, w.id, { client: 'codex' });
  // The revoked binding leaves the live-binding index (design 2.3 and 2.4), so the service drops its ticket from the file.
  assert.equal(w.engine.connectorBindingByTokenHash(sha(revokedTicket)), null);
  await refused(w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP }), 'BINDING_REVOKED');
  assert.equal(w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'revoked');
  assert.ok(w.changes.includes(w.id));
  // Reconnect issues a working ticket under the same grant and the same job code.
  const code = w.job().connectorJobCode;
  await w.engine.connectorReconnect(PERSON, w.id, { client: 'codex' });
  const fresh = w.bind('codex');
  assert.notEqual(fresh.bindingId, codex.bindingId);
  assert.equal((await w.engine.connectorStatus(fresh, { session: s })).jobs[0].job, code);
  // Rotation at start: every live binding and each install token gets a new ticket; the old ticket names nothing.
  const oldTicket = w.tickets.at(-1).token;
  const rotated = await w.engine.connectorRotateAll();
  assert.equal(w.engine.connectorBindingByTokenHash(sha(oldTicket)), null);
  assert.deepEqual(rotated.tickets.map(x => [x.jobId, x.jobCode, x.client]), [[w.id, code, 'codex']]);
  assert.deepEqual(w.engine.connectorBindingByTokenHash(sha(rotated.install.codex)), { client: 'codex', install: true });
  assert.deepEqual(w.engine.connectorBindingByTokenHash(sha(rotated.install.claude)), { client: 'claude', install: true });
  hold.release();
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  // A closed job: its receipt and checkpoint come back byte for byte from a reopened store, and nothing is added.
  const receipt = JSON.stringify(await w.engine.receipt(w.id)), checkpoint = JSON.stringify(w.engine.checkpoint(w.id));
  const reopened = engineOf({ store: Object.assign(new MemoryStore(), { data: structuredClone(w.store.data) }), vault: w.vault });
  await reopened.engine.init();
  await reopened.engine.connectorRotateAll();
  await reopened.engine.connectorTick();
  await quiet(reopened.engine);
  assert.equal(JSON.stringify(await reopened.engine.receipt(w.id)), receipt);
  assert.equal(JSON.stringify(reopened.engine.checkpoint(w.id)), checkpoint);
  assert.equal(reopened.engine.state.jobs[w.id].events.length, w.job().events.length);
  assert.deepEqual(reopened.tickets, [], 'a closed job gets no ticket');
});

test('a connection to the person\'s own app is refused on every other card, and paste, the manual prompt and the callback on this one', docker, async t => {
  const w = await world(t);
  // A cloud card draft that names Codex in the person's own app.
  const cloud = cardSpec(w.project, { codex: w.codex, replacement: w.replacement, reviewer: w.reviewer, claude: w.claude });
  await refused(w.engine.createJob(PERSON, { ...cloud, recoveryTrial: 'rc-native-cloud-v1', builder: w.claude.id, backups: [w.codex.id], alternates: [], readers: [],
    caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 2 } }), 'CONNECTION_NOT_ALLOWED');
  // Paste, the manual prompt and the callback: bytes that did not come through the connector and its lease.
  const at = w.job().attempts.find(a => a.lane === 'connector');
  await refused(w.engine.paste(PERSON, w.id, { attemptId: at.id, text: '{}' }), 'NOT_WAITING');
  await refused(w.engine.manualPrompt(PERSON, w.id, at.id), 'NOT_WAITING');
  await refused(w.engine.callback({ jobId: w.id, attemptId: at.id, epoch: at.epoch, token: at.callbackToken, text: '{}' }), 'NOT_WAITING');
  // Continue with another AI never reaches the API alternate: it builds only after the person's Let the API backup continue
  // instead on a Codex step. Nothing changes, and the waiting step stays where it was.
  const alt = await world(t, { card: { backup: 'none', alternate: true } });
  const waiting = alt.job().attempts.find(a => a.lane === 'connector'), revision = alt.view().revision;
  await refused(alt.engine.continueWith(PERSON, alt.id, { role: 'builder', connectionId: alt.replacement.id, expectedRevision: revision }),
    'CONNECTION_NOT_ALLOWED');
  assert.deepEqual([alt.view().revision, alt.job().attempts.length, waiting.state], [revision, 1, 'sent']);
  // While a Codex step's lease is live, no other AI takes the job (design 3.5, primaryReleased).
  await take(alt);
  await refused(alt.engine.continueWith(PERSON, alt.id, { role: 'builder', connectionId: alt.reviewer.id, expectedRevision: alt.view().revision }),
    'NOT_WAITING');
  // A step that waits untaken: Continue with another AI hands the job to the approved backup and fences the step as the
  // person's (design 3.5 and 3.7). The backup's fix is accepted and the receipt verifies.
  await w.engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: w.replacement.id, expectedRevision: w.view().revision });
  await quiet(w.engine);
  const handed = w.job().events.find(e => e.type === 'connector.writer_fenced');
  assert.deepEqual([handed.data.attemptId, handed.data.kind, handed.data.by, handed.data.retiredSessionSha256], [at.id, 'person_stopped', 'owner', null]);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  const handedReceipt = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(handedReceipt.ok, true, JSON.stringify(handedReceipt));
  // An ordinary job: continue with another AI names Codex, and the person's allow is refused where it would hand over.
  const plain = setup();
  const f = await fakes(plain.engine, { b: { hold: true } });
  const codexConn = await plain.engine.addConnection(HELPER_PERSON, { kind: 'manual', connector: { client: 'codex' } });
  const { job, card } = await plain.engine.createJob(HELPER_PERSON, { goal: 'Write the help text for the project search', criteria: CRITERIA, checks: CHECKS,
    builder: f.b.id, checker: f.c.id, autoContinue: false });
  await refused(plain.engine.createJob(HELPER_PERSON, { goal: 'Another', criteria: CRITERIA, checks: CHECKS, builder: codexConn.id, checker: f.c.id }), 'CONNECTION_NOT_ALLOWED');
  await plain.engine.consent(HELPER_PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await new Promise(resolve => setTimeout(resolve, 20));
  const asked = await plain.engine.continueWith(HELPER_PERSON, job.id, { role: 'builder', connectionId: codexConn.id, expectedRevision: plain.engine.view(job.id).revision });
  const decision = asked.decisions.find(d => d.status === 'open' && d.kind === 'authority');
  await refused(plain.engine.decide(HELPER_PERSON, job.id, { decisionId: decision.id, choice: 'allow', expectedRevision: asked.revision }), 'CONNECTION_NOT_ALLOWED');
  plain.fake.release(f.b.id);
  await fakeQuiet(plain.engine);
});

test('approved late, the job holds at the grant\'s end; renewed, the old ticket is refused and the next Codex step continues from the saves', docker, async t => {
  // Approved 25 hours after the card was drawn: the grant ends before the 4-hour window does (design 3.1, grantHours).
  const w = await world(t, { approve: false });
  w.advance(25 * 3_600_000);
  await w.engine.consent(PERSON, w.id, { cardDigest: w.card.digest, expectedRevision: w.view().revision });
  await quiet(w.engine);
  const grantEnd = Date.parse(w.job().grants[0].expiresAt);
  assert.equal(w.job().connectorBindings[0].expiresAt, new Date(grantEnd).toISOString(), 'the deadline is the grant\'s end');
  const oldBinding = w.bind('codex');
  const first = await take(w);
  w.advance(60_000);
  const saved = await w.engine.connectorSaveFile(oldBinding, { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  // At the grant's end the tick ends the step and the job holds; nothing new starts.
  w.set(grantEnd);
  await w.engine.connectorTick();
  await quiet(w.engine);
  assert.deepEqual([w.job().status, w.job().blocked.reason], ['paused', 'trial_limit']);
  // The person retries: the approval ran out, so the job asks to renew it; renewing binds Codex again under the new grant.
  await w.engine.retry(PERSON, w.id, { expectedRevision: w.view().revision });
  await quiet(w.engine);
  const renew = w.view().decisions.find(d => d.status === 'open' && d.kind === 'renew');
  assert.ok(renew, JSON.stringify(w.view().blocked));
  await w.engine.decide(PERSON, w.id, { decisionId: renew.id, choice: 'renew', expectedRevision: w.view().revision });
  await quiet(w.engine);
  const job = w.job();
  assert.deepEqual(job.connectorBindings.map(b => b.revokedWhy), ['expired', null]);
  await refused(w.engine.connectorTakeStep(oldBinding, { session: first.s }), 'BINDING_EXPIRED');
  const fresh = w.bind('codex');
  assert.equal(fresh.bindingId, job.connectorBindings[1].id);
  assert.equal(w.tickets.at(-1).jobCode, w.tickets[0].jobCode, 'the job code never changes');
  // The next Codex step is handed over from the saved files (the engine's rule that Codex again goes through a hand-off).
  const second = await w.engine.connectorTakeStep(fresh, { session: first.s });
  assert.equal(second.start.fingerprint, saved.fingerprint);
  assert.equal(job.handoffs.at(-1).reason, 'continued in the same app from the saved files');
});

test('a client\'s 33rd live binding is refused at consent, and a connector connection on another job\'s record holds it', docker, async t => {
  const w = await world(t, { approve: false });
  // 32 live Codex bindings on other jobs (stand-in records with only what the count reads).
  for (let i = 0; i < 32; i++) w.engine.state.jobs['job-other-' + i] = { id: 'job-other-' + i, rootId: 'job-other-' + i,
    connectorBindings: [{ id: 'cbind-other-' + i, client: 'codex', revokedAt: null, expiresAt: new Date(w.clock() + 3_600_000).toISOString() }] };
  const view = w.view();
  const refusal = await refused(w.engine.consent(PERSON, w.id, { cardDigest: view.card.digest, expectedRevision: view.revision }), 'CONNECTOR_JOBS_FULL');
  assert.match(refusal.message, /Codex is connected to 32 running jobs\. Finish or disconnect one, then approve again\./);
  assert.deepEqual([w.job().grants.length, w.job().connectorBindings ?? []], [0, []], 'nothing was recorded');
  w.engine.state.jobs['job-other-0'].connectorBindings[0].revokedAt = new Date(w.clock()).toISOString();
  await w.engine.consent(PERSON, w.id, { cardDigest: view.card.digest, expectedRevision: view.revision });
  assert.equal(w.job().connectorBindings.length, 1);
  for (let i = 0; i < 32; i++) delete w.engine.state.jobs['job-other-' + i];
  // A record made any other way: an ordinary job whose builder became a connector connection pauses before anything is sent.
  const plain = setup();
  const f = await fakes(plain.engine, { b: { unavailable: true } });
  const codexConn = await plain.engine.addConnection(HELPER_PERSON, { kind: 'manual', connector: { client: 'codex' } });
  const { job, card } = await plain.engine.createJob(HELPER_PERSON, { goal: 'Write the help text for the project search', criteria: CRITERIA, checks: CHECKS,
    builder: f.b.id, checker: f.c.id, autoContinue: false });
  await plain.engine.consent(HELPER_PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await fakeQuiet(plain.engine);
  const record = plain.engine.state.jobs[job.id];
  assert.equal(record.status, 'paused');
  record.roles.builder.connectionId = codexConn.id;
  await plain.engine.retry(HELPER_PERSON, job.id, { expectedRevision: record.revision });
  await fakeQuiet(plain.engine);
  // The connector rule holds it, before the consent's own list is even read.
  assert.deepEqual([record.status, record.blocked.reason, record.blocked.detail], ['paused', 'CONNECTION_NOT_ALLOWED',
    'Codex or Claude Code in your own app works on a connector card only.']);
  assert.equal(record.attempts.filter(a => a.connectionId === codexConn.id).length, 0);
});

test('Claude Code first: the API key sign-in is accepted at the launch claim, and the receipt verifies it', docker, async t => {
  const w = await world(t, { card: { first: 'claude', backup: 'codex' } });
  const primary = w.view().attempts[0];
  const signIn = claudeSignIn('spiralmesh_key', 'firstParty');
  await w.engine.claimNativeTrialStart(w.id, primary.id, { signIn, billingAcknowledged: 'api_key' });
  const launch = w.job().events.find(e => e.type === 'trial.native_launch_intent');
  assert.deepEqual([launch.data.signIn.via, launch.data.billingAcknowledged], ['spiralmesh_key', 'api_key']);
  const verified = await verifyReceipt(await w.engine.receipt(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // A Codex step is never offered while Claude Code builds: Codex has no waiting step.
  await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: session(1) }), 'NO_WAITING_STEP');
});

test('a receipt that is not a connector card carries nothing of the connector', docker, async t => {
  const w = await world(t);
  await take(w);
  const receipt = await w.engine.receipt(w.id);
  assert.equal((await verifyReceipt(receipt)).ok, true);
  const { resealed } = await import('./connector_helpers.js');
  for (const change of [r => { r.recoveryTrial.policy = 'rc-native-cloud-v1'; r.events.find(e => e.type === 'job.created').data.recoveryTrial.policy = 'rc-native-cloud-v1'; },
    r => { r.recoveryTrial = undefined; delete r.recoveryTrial; delete r.trialUsage; delete r.connectorNotes; }]) {
    const altered = await resealed(receipt, change);
    const result = await verifyReceipt(altered);
    assert.equal(result.reason, 'CONNECTOR_SCOPE', JSON.stringify(result));
  }
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review finding 3: each re-take is recorded and saved, so re-takes are bounded as every other connector write is: a take and
// three re-takes; a fourth answers STEP_TAKEN and records nothing. The session that holds the live lease still gets its step.
test('a take and three re-takes of one step; a fourth re-take is refused and records nothing', docker, async t => {
  const w = await world(t);
  const s = session(1);
  let last;
  for (let n = 0; n < 4; n++) last = await w.engine.connectorTakeStep(w.bind('codex'), { session: s });
  assert.deepEqual(w.job().events.filter(e => e.type === 'connector.step_taken').map(e => [e.data.leaseNo, e.data.retake]),
    [[1, false], [2, true], [3, true], [4, true]]);
  const job = w.job(), before = { events: job.events.length, revision: job.revision, saves: w.store.saves };
  const refusal = await refused(w.engine.connectorTakeStep(w.bind('codex'), { session: s }), 'STEP_TAKEN');
  assert.match(refusal.message, /This app took this step again 3 times without a save\./);
  assert.deepEqual({ events: job.events.length, revision: job.revision, saves: w.store.saves }, before);
  const same = await w.engine.connectorTakeStep(w.bind('codex'), { session: s, lease: last.lease.token });
  assert.equal(same.step.id, last.step.id);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: last.lease.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(w.bind('codex'), { session: s, lease: last.lease.token, fingerprint: saved.fingerprint });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review findings 7 and 25: Let the API backup continue instead checks the API worker before it ends the Codex step. A key the
// app no longer holds, a price that no longer bounds the worker and a removed connection each refuse with their code and leave
// the step, the job and the record as they were; with the key typed again, the button hands the step over.
test('the API button checks the API worker first: a refusal leaves the Codex step running, so the job never stalls', docker, async t => {
  const w = await world(t, { card: { backup: 'none', alternate: true, steps: 3 } });
  const first = await take(w);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  const job = w.job(), stepId = job.inflight, api = job.recoveryTrial.apiAlternate, conn = w.engine.state.connections[api];
  const now = () => ({ revision: job.revision, events: job.events.length, inflight: job.inflight, state: job.attempts.find(a => a.id === stepId).state,
    status: job.status, blocked: job.blocked });
  const before = now();
  const press = () => w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: stepId, then: 'api' });
  await w.engine.forgetKey(PERSON, api);
  const noKey = await refused(press(), 'NO_KEY');
  assert.match(noKey.message, /Type it again on this page first; the Codex step goes on meanwhile\./);
  assert.deepEqual(now(), before);
  await w.engine.replaceKey(PERSON, api, 'made-up-openai-key-for-tests-4567');
  const bound = conn.costBound;
  conn.costBound = 'unknown';
  await refused(press(), 'ROUTE_NOT_BOUNDED');
  conn.costBound = bound;
  assert.deepEqual(now(), before);
  // An API connection that can no longer build (a record edited in place).
  const capabilities = conn.capabilities;
  conn.capabilities = [];
  await refused(press(), 'CONNECTION_LACKS_CAPABILITY');
  conn.capabilities = capabilities;
  assert.deepEqual(now(), before);
  // The Codex window goes on under its lease meanwhile.
  assert.equal(w.engine.connectorLeaseHeld(w.id, stepId), true);
  await w.engine.connectorCheckpoint(w.bind('codex'), { session: first.s, lease: first.token });
  // With the key held again, the button ends the step and gpt-6.2-sol continues from the last save.
  await press();
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'api_instead');
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // A removed connection is refused the same way.
  const w2 = await world(t, { card: { backup: 'none', alternate: true, steps: 3 } });
  const step2 = await take(w2);
  await w2.engine.removeConnection(PERSON, w2.job().recoveryTrial.apiAlternate);
  await refused(w2.engine.connectorStopByPerson(PERSON, w2.id, { attemptId: step2.result.step.id, then: 'api' }), 'NO_SUCH_CONNECTION');
  assert.equal(w2.engine.connectorLeaseHeld(w2.id, step2.result.step.id), true);
});

// Review finding 7, the engine's half: a hand-off that #continueLocked refuses after a step ended holds the job with that code,
// so the job never runs on with nothing in flight and no hold. Here the Codex connection can no longer build (a record edited
// in place stands for any refusal there), and Codex reports a usage limit on a card with no backup.
test('a hand-off refused after the step ended holds the job with its code instead of running on with nothing in flight', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 3, apiCalls: 2 } });
  const first = await take(w);
  await w.engine.connectorSaveFile(w.bind('codex'), { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  w.engine.state.connections[w.job().recoveryTrial.codex].capabilities = [];
  const answer = await w.engine.connectorReportStop(w.bind('codex'), { session: first.s, lease: first.token, reason: 'usage_limit' });
  assert.equal(answer.status, 'stopped');
  await quiet(w.engine);
  const job = w.job();
  assert.deepEqual([job.status, job.blocked?.reason, job.inflight], ['paused', 'CONNECTION_LACKS_CAPABILITY', null]);
  assert.equal(job.events.at(-1).type, 'job.paused');
});

// Review findings 14 and 27 (T2), nit 17: I will continue in a new Codex window hands the job to Codex again while Codex steps
// remain, also on a card whose backup is the OpenAI API, and sends nothing to OpenAI; on the last Codex step it hands on as
// Codex stopped does: the API backup continues, or with no backup the job holds, and a stale button says the job is held.
test('a new Codex window: Codex again while steps remain, also with the API backup; on the last step the backup, else the hold', docker, async t => {
  const w = await world(t, { card: { backup: 'api', steps: 2 } });
  const one = await take(w);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: one.result.step.id, then: 'same' });
  await quiet(w.engine);
  assert.deepEqual([w.view().connectorRoute.codexStep?.number, w.sent.filter(x => x.provider === 'openai').length], [2, 0], 'Codex again, and nothing sent to OpenAI');
  const two = await take(w, { s: session(2) });
  assert.deepEqual([two.result.step.number, two.result.step.of, two.result.start.fingerprint], [2, 2, saved.fingerprint]);
  assert.equal(w.sent.filter(x => x.provider === 'openai').length, 0, 'nothing was sent to OpenAI');
  // The last Codex step: no new step can wait for a new window, so the API backup continues from the saved files.
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: two.result.step.id, then: 'same' });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // With no backup, the job holds at the end of the Codex steps; a button that names the old step says why nothing moves.
  const alone = await world(t, { card: { backup: 'none', steps: 1, apiCalls: 2 } });
  const last = await take(alone);
  await alone.engine.connectorStopByPerson(PERSON, alone.id, { attemptId: last.result.step.id, then: 'same' });
  await quiet(alone.engine);
  assert.deepEqual([alone.job().status, alone.job().blocked?.reason], ['paused', 'connector_step_limit']);
  assert.equal(alone.view().summary.happening, 'Paused: the Codex steps this card allows are used, and no other AI on the card can take over from this hold, ' +
    'so only stopping the job ends it.');
  const stale = await refused(alone.engine.connectorStopByPerson(PERSON, alone.id, { attemptId: last.result.step.id, then: 'next' }), 'STALE_STEP');
  assert.match(stale.message, /No Codex step is open while the job is held, so no button can hand it on\./);
});

// Review finding 23: when Codex says it needs the person, the job holds for the person, and the page says where Codex's
// message is.
test('Codex needs the person: the job holds and the page says where Codex\'s message is', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 2, apiCalls: 2 } });
  const one = await take(w);
  await w.engine.connectorReportStop(w.bind('codex'), { session: one.s, lease: one.token, reason: 'needs_person', detail: 'Which file should change?' });
  await quiet(w.engine);
  assert.deepEqual([w.job().status, w.job().blocked?.reason], ['paused', 'connector_needs_person']);
  assert.equal(w.view().summary.happening, 'Paused: Codex in your own app reported that it needs you; its message is under Notes from other AIs on the job page.');
  assert.deepEqual(w.view().connectorRoute.notes.items.map(n => [n.kind, n.text]), [['stop_detail', 'Which file should change?']]);
});

// Review T11: on a card that names no OpenAI API worker, the API button is BAD_CHOICE and changes nothing.
test('the API button on a card without the OpenAI API is BAD_CHOICE and changes nothing', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 2, apiCalls: 2 } });
  const one = await take(w);
  const job = w.job(), now = () => [job.revision, job.events.length, job.inflight, job.attempts.find(a => a.id === one.result.step.id).state];
  const before = now();
  const refusal = await refused(w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: one.result.step.id, then: 'api' }), 'BAD_CHOICE');
  assert.match(refusal.message, /This card names no OpenAI API worker\./);
  assert.deepEqual(now(), before);
  assert.equal(w.engine.connectorLeaseHeld(w.id, one.result.step.id), true);
});

// Review nit 2: a lease counts as used only once a write is recorded and saved. A check-in inside 2 minutes records nothing,
// so it leaves the lease unused, in memory as on disk, and a restart re-exports the same attempts.
test('a check-in that records nothing leaves the lease unused, in memory and after a restart alike', docker, async t => {
  const w = await world(t);
  const s = session(1);
  const first = await take(w, { s });
  assert.equal((await w.engine.connectorCheckpoint(w.bind('codex'), { session: s, lease: first.token })).renewed, false);
  const before = await w.engine.receipt(w.id);
  assert.equal(before.attempts.find(a => a.lane === 'connector').connector.leaseUsed, false);
  const again = engineOf({ store: w.store, vault: w.vault });
  again.set(w.clock());
  await again.engine.init();
  const after = await again.engine.receipt(w.id);
  assert.equal(JSON.stringify(after.attempts), JSON.stringify(before.attempts));
  // A recorded save uses it.
  await w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  assert.equal(w.job().attempts.find(a => a.lane === 'connector').connector.leaseUsed, true);
});

// Review nit 1: a renewed approval's new tickets reach the connector service only after the store holds their bindings, so a
// failed save never leaves the service a ticket whose binding exists only in memory.
class FailingStore extends MemoryStore {
  async save(state) {
    if (this.fail) throw Error('disk full (made up)');
    return super.save(state);
  }
}
test('a renewal whose save fails hands the connector service no new ticket', docker, async t => {
  const store = new FailingStore();
  const w = await world(t, { approve: false, engine: engineOf({ store }) });
  w.advance(25 * 3_600_000);
  await w.engine.consent(PERSON, w.id, { cardDigest: w.card.digest, expectedRevision: w.view().revision });
  await quiet(w.engine);
  w.set(Date.parse(w.job().grants[0].expiresAt));
  await w.engine.connectorTick();
  await quiet(w.engine);
  assert.equal(w.view().summary.happening, 'Paused: a limit this card sets was reached, so nothing new starts.');
  await w.engine.retry(PERSON, w.id, { expectedRevision: w.view().revision });
  await quiet(w.engine);
  const renew = w.view().decisions.find(d => d.status === 'open' && d.kind === 'renew');
  assert.ok(renew, JSON.stringify(w.view().blocked));
  const delivered = w.tickets.length;
  store.fail = true;
  await assert.rejects(w.engine.decide(PERSON, w.id, { decisionId: renew.id, choice: 'renew', expectedRevision: w.view().revision }), /disk full/);
  assert.equal(w.tickets.length, delivered, 'no ticket reached the service before its binding was saved');
});

// Review T1, T5, T13 and T14 (missed mutants): a step whose finish was requested, before its settle. A button names it
// STALE_STEP, take_step answers that it finished even after its lease time passed, and the settle then applies it. A finish
// whose bytes the project would refuse is CONTENT_INVALID and records nothing.
test('a finished step before its settle: the buttons are STALE_STEP, take_step says it finished, and a finish the project refuses records nothing', docker, async t => {
  const store = new GatedStore();
  const w = await world(t, { engine: engineOf({ store, lockWaitMs: 5_000 }) });
  const codex = w.bind('codex');
  const { s, token, result } = await take(w);
  const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
  const gate = store.arm();
  const finish = w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
  await gate.reached;
  // Both wait for the job's lock behind the finish and run before its settle, which the finish queues after its save.
  w.advance(25 * MINUTE);
  const button = w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: result.step.id, then: 'next' });
  const again = w.engine.connectorTakeStep(codex, { session: session(2) });
  await new Promise(resolve => setTimeout(resolve, 30));
  gate.release();
  assert.equal((await finish).status, 'received');
  const [pressed, taken] = await Promise.allSettled([button, again]);
  assert.equal(pressed.reason?.code, 'STALE_STEP', 'a button that names a finished step is STALE_STEP');
  assert.match(pressed.reason.message, /That step changed or already finished\./);
  assert.equal(taken.reason?.code, 'NO_WAITING_STEP', 'take_step after a finish is NO_WAITING_STEP');
  assert.match(taken.reason.message, /The step finished and the protected checks are running\./);
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.job().events.some(e => e.type === 'connector.writer_fenced'), false, 'nothing ended the finished step');
  // A saved draft edited in place to bytes the project refuses (a stand-in for a record no save could make): the finish is
  // refused before anything is recorded.
  const { canonical } = await import('../src/canon.js');
  const w2 = await world(t);
  const step = await take(w2);
  await w2.engine.connectorSaveFile(w2.bind('codex'), { session: step.s, lease: step.token, path: 'lib/op.js', content: FIXED_OP });
  const at = w2.job().attempts.find(a => a.id === step.result.step.id);
  const outside = canonical({ 'index.js': "module.exports=require('./lib/op');\n" });
  Object.assign(w2.job().progress, { content: outside, hash: sha(outside) });
  at.connector.savedHash = sha(outside);
  const events = w2.job().events.length;
  await refused(w2.engine.connectorFinish(w2.bind('codex'), { session: step.s, lease: step.token, fingerprint: sha(outside) }), 'CONTENT_INVALID');
  assert.deepEqual([w2.job().events.length, at.connector.finishRequestedAt], [events, null]);
});

// Review T15 (missed mutant): a step's draft is kept as the step found it. A step that saves, saves the approved bytes back and
// finishes gives the job back the draft it found, not its own earlier save.
test('a step that saves and then returns the approved files restores the draft it found, not its own earlier save', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 3, apiCalls: 2 } });
  const one = await take(w);
  const found = await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorReportStop(w.bind('codex'), { session: one.s, lease: one.token, reason: 'usage_limit' });
  await quiet(w.engine);
  const two = await take(w);
  assert.equal(two.result.start.fingerprint, found.fingerprint);
  await w.engine.connectorSaveFile(w.bind('codex'), { session: two.s, lease: two.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b; // second\n' });
  const approved = await w.engine.connectorSaveFile(w.bind('codex'), { session: two.s, lease: two.token, path: 'lib/op.js', content: projectOf().files['lib/op.js'] });
  await w.engine.connectorFinish(w.bind('codex'), { session: two.s, lease: two.token, fingerprint: approved.fingerprint });
  await quiet(w.engine);
  const job = w.job();
  assert.deepEqual([job.status, job.blocked?.reason], ['paused', 'approved_files_unchanged']);
  assert.equal(job.progress.hash, found.fingerprint, 'the draft the step found');
});

// Review nit 4: verifyReceipt's own CONNECTOR_SCOPE rule names every field connectorDataIn names, so the receipt of any other
// card that carries one of them is refused: an attempt's company and the three fields the engine never exports included.
test('verifyReceipt refuses every kind of connector data on another card, as connectorDataIn names it', async () => {
  const { connectorDataIn } = await import('../src/connector-receipts.js');
  const { resealed } = await import('./connector_helpers.js');
  const plain = setup();
  const f = await fakes(plain.engine);
  const { job, card } = await plain.engine.createJob(HELPER_PERSON, { goal: 'Write the help text for the project search', criteria: CRITERIA, checks: CHECKS,
    builder: f.b.id, checker: f.c.id });
  await plain.engine.consent(HELPER_PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await fakeQuiet(plain.engine);
  const receipt = await plain.engine.receipt(job.id);
  assert.equal((await verifyReceipt(receipt)).ok, true);
  assert.ok(receipt.attempts.length > 0);
  for (const [what, change] of [
    ['an attempt with a company', r => { r.attempts[0].company = 'openai'; }],
    ['an attempt with a lane', r => { r.attempts[0].lane = 'connector'; }],
    ['the bindings', r => { r.connectorBindings = []; }],
    ['the retired sessions', r => { r.connectorRetiredSessions = []; }],
    ['the job code', r => { r.connectorJobCode = 'K7QM42'; }],
    ['the notes', r => { r.connectorNotes = []; }],
  ]) {
    const altered = await resealed(receipt, change);
    assert.equal(connectorDataIn(altered), true, what);
    const result = await verifyReceipt(altered);
    assert.equal(result.reason, 'CONNECTOR_SCOPE', what + ': ' + JSON.stringify(result));
  }
});

// ---------- the step-limit hand-off (the lead rule of 2026-12-05) ----------

// On rows 2 and 3 Let the API backup continue instead also works from the connector_step_limit hold: only there, only to the
// card's own API alternate, only by the person's button naming the hold, and only once the API worker and the card's authority
// are checked. A refusal changes nothing, and the Codex attempt the hold names stays as it ended.
const LIMIT_CARD = { backup: 'none', alternate: true, steps: 1, apiCalls: 4 };
// A store that keeps each state it saves, so a test can find the first save that holds an event (review of 578caf9).
class RecordingStore extends MemoryStore {
  constructor() { super(); this.states = []; }
  async save(state) { this.states.push(JSON.stringify(state)); return super.save(state); }
}
// A Codex step saves a file and reports a usage limit; with no Codex step left and no backup, the job holds at
// connector_step_limit, naming that step.
async function heldAtStepLimit(t, card = LIMIT_CARD, options = {}) {
  const w = await world(t, { card, ...options });
  const step = await take(w);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: step.s, lease: step.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorReportStop(w.bind('codex'), { session: step.s, lease: step.token, reason: 'usage_limit' });
  await quiet(w.engine);
  assert.deepEqual([w.job().status, w.job().blocked?.reason, w.job().blocked?.attemptId], ['paused', 'connector_step_limit', step.result.step.id]);
  return { w, step, saved };
}
// What a refusal leaves as it was: the whole job record, the connections, and the store's save count and saved state, so nothing
// is saved (review of 578caf9), as a SHA-256 of their JSON.
const frozenState = w => sha(JSON.stringify({ job: w.job(), connections: w.engine.state.connections, saves: w.store.saves, stored: w.store.data }));
const pressApi = (w, attemptId) => w.engine.connectorStopByPerson(PERSON, w.id, { attemptId, then: 'api' });
async function refusedUnchanged(w, attemptId, code, what) {
  const before = frozenState(w);
  const refusal = await refused(pressApi(w, attemptId), code);
  assert.equal(frozenState(w), before, what + ': nothing changed');
  assert.equal(w.job().events.some(e => e.type === 'connector.api_after_limit'), false, what + ': no choice recorded');
  return refusal;
}

test('Let the API backup continue instead outside the step-limit hold: a live step, every other hold, a stopped and a closed job refuse with their code and change nothing', docker, async t => {
  const alt = { backup: 'none', alternate: true, steps: 2, apiCalls: 4 };
  // Every other hold keeps its own words on a card with the alternate (review of 578caf9).
  const OWN_WORDS = { connector_needs_person: 'Paused: Codex in your own app reported that it needs you; its message is under Notes from other AIs on the job page.',
    safety_refusal: 'Paused: the request was declined for safety.', trial_limit: 'Paused: a limit this card sets was reached, so nothing new starts.',
    no_independent_reviewer: 'Paused: no independent checker is available.' };
  // Running, with the next Codex step waiting: the step that ended is no hold and no live step.
  const live = await world(t, { card: alt });
  const first = await take(live);
  await live.engine.connectorReportStop(live.bind('codex'), { session: first.s, lease: first.token, reason: 'usage_limit' });
  await quiet(live.engine);
  assert.equal(live.job().status, 'running');
  await refusedUnchanged(live, first.result.step.id, 'STALE_STEP', 'running');
  // Every other hold names its step, and none of them is the step-limit hold.
  for (const [reason, hold] of [['needs_person', 'connector_needs_person'], ['refused_task', 'safety_refusal']]) {
    const w = await world(t, { card: alt });
    const one = await take(w);
    await w.engine.connectorReportStop(w.bind('codex'), { session: one.s, lease: one.token, reason });
    await quiet(w.engine);
    assert.deepEqual([w.job().status, w.job().blocked?.reason, w.job().blocked?.attemptId], ['paused', hold, one.result.step.id]);
    assert.deepEqual([w.view().summary.happening, w.view().summary.needsYou], [OWN_WORDS[hold], 'Retry or stop the job'], hold + ': its own words');
    await refusedUnchanged(w, one.result.step.id, 'STALE_STEP', hold);
  }
  const late = await world(t, { card: { ...alt, minutes: 60 } });
  const lateStep = await take(late);
  late.advance(60 * MINUTE);
  await late.engine.connectorTick();
  await quiet(late.engine);
  assert.deepEqual([late.job().status, late.job().blocked?.reason, late.job().blocked?.attemptId], ['paused', 'trial_limit', lateStep.result.step.id]);
  assert.equal(late.view().summary.happening, OWN_WORDS.trial_limit, 'trial_limit: its own words');
  await refusedUnchanged(late, lateStep.result.step.id, 'STALE_STEP', 'trial_limit');
  const hint = await world(t, { card: alt });
  const hinted = await take(hint, { reportedModel: 'claude-opus-5-5' });
  const fixed = await hint.engine.connectorSaveFile(hint.bind('codex'), { session: hinted.s, lease: hinted.token, path: 'lib/op.js', content: FIXED_OP });
  await hint.engine.connectorFinish(hint.bind('codex'), { session: hinted.s, lease: hinted.token, fingerprint: fixed.fingerprint });
  await quiet(hint.engine);
  assert.deepEqual([hint.job().status, hint.job().blocked?.reason], ['paused', 'no_independent_reviewer']);
  assert.equal(hint.view().summary.happening, OWN_WORDS.no_independent_reviewer, 'no_independent_reviewer: its own words');
  await refusedUnchanged(hint, hinted.result.step.id, 'STALE_STEP', 'no_independent_reviewer');
  // A record that names the step-limit hold while the job is not paused (no release writes one) is no hold either.
  const { w, step } = await heldAtStepLimit(t);
  w.job().status = 'running';
  await refusedUnchanged(w, step.result.step.id, 'STALE_STEP', 'a hold record on a job that is not paused');
  w.job().status = 'paused';
  // Stopped at the hold, and a closed job.
  await w.engine.stop(PERSON, w.id);
  assert.equal(w.job().status, 'stopped');
  await refusedUnchanged(w, step.result.step.id, 'STALE_STEP', 'stopped');
  const done = await world(t, { card: alt });
  const last = await take(done);
  const saved = await done.engine.connectorSaveFile(done.bind('codex'), { session: last.s, lease: last.token, path: 'lib/op.js', content: FIXED_OP });
  await done.engine.connectorFinish(done.bind('codex'), { session: last.s, lease: last.token, fingerprint: saved.fingerprint });
  await quiet(done.engine);
  assert.equal(done.job().status, 'complete');
  await refusedUnchanged(done, last.result.step.id, 'JOB_CLOSED', 'closed');
});

test('at the step-limit hold the button needs the card\'s API alternate, the hold the person saw, a ready API worker and the card\'s authority; a refusal changes nothing', docker, async t => {
  // A card that names no OpenAI API: BAD_CHOICE, as on a live step.
  const none = await heldAtStepLimit(t, { backup: 'none', steps: 1, apiCalls: 2 });
  assert.match((await refusedUnchanged(none.w, none.step.result.step.id, 'BAD_CHOICE', 'no OpenAI API')).message, /This card names no OpenAI API worker\./);
  // Row 1: the OpenAI API is the automatic backup, not an alternate. Its key is gone when Codex stops, so the backup cannot take
  // over and the job holds; the button is no way around that.
  const row1 = await world(t, { card: { backup: 'api', steps: 1 } });
  const one = await take(row1);
  await row1.engine.forgetKey(PERSON, row1.job().recoveryTrial.backup);
  await row1.engine.connectorReportStop(row1.bind('codex'), { session: one.s, lease: one.token, reason: 'usage_limit' });
  await quiet(row1.engine);
  assert.deepEqual([row1.job().status, row1.job().blocked?.reason], ['paused', 'connector_step_limit']);
  assert.match((await refusedUnchanged(row1, one.result.step.id, 'BAD_CHOICE', 'row 1')).message, /Only an OpenAI API alternate can take over from this hold/);
  // Row 1's hold keeps its words on the job page and in spiralmesh_status, and Job status details name Stop (review of 578caf9).
  const ONLY_STOP = 'Paused: the Codex steps this card allows are used, and no other AI on the card can take over from this hold, so only stopping the job ends it.';
  const row1Status = (await row1.engine.connectorStatus(row1.bind('codex'), { session: one.s })).jobs[0];
  assert.deepEqual([row1.view().summary.happening, row1Status.unfinished.holdReason, row1.view().summary.needsYou],
    [ONLY_STOP, ONLY_STOP.slice('Paused: '.length, -1), 'Stop the job'], 'row 1: only stopping ends this hold');
  // Nor does the continue route hand that hold on, even once the backup's key is typed again (design 6.3; review of 578caf9).
  await row1.engine.replaceKey(PERSON, row1.job().recoveryTrial.backup, 'made-up-openai-key-for-tests-4567');
  const row1Before = frozenState(row1);
  assert.match((await refused(row1.engine.continueWith(PERSON, row1.id, { role: 'builder', connectionId: row1.job().recoveryTrial.backup,
    expectedRevision: row1.job().revision }), 'CONNECTION_NOT_ALLOWED')).message,
  /Only Stop, or Let the API backup continue instead on a card whose OpenAI API is the alternate, ends this hold\./);
  assert.equal(frozenState(row1), row1Before, 'the continue route at row 1\'s hold: nothing changed');
  // Row 2 with two Codex steps, so an earlier step's id is at hand; the hold names the second.
  const w = await world(t, { card: { backup: 'none', alternate: true, steps: 2, apiCalls: 4 } });
  const a = await take(w);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: a.s, lease: a.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorReportStop(w.bind('codex'), { session: a.s, lease: a.token, reason: 'usage_limit' });
  await quiet(w.engine);
  const b = await take(w, { s: session(2) });
  await w.engine.connectorReportStop(w.bind('codex'), { session: b.s, lease: b.token, reason: 'cannot_finish' });
  await quiet(w.engine);
  const job = w.job(), hold = b.result.step.id, api = job.recoveryTrial.apiAlternate, conn = w.engine.state.connections[api];
  assert.deepEqual([job.status, job.blocked?.reason, job.blocked?.attemptId], ['paused', 'connector_step_limit', hold]);
  // Only the hold the person saw: an earlier step, a made-up id or none; and a hold recorded without its step.
  for (const [id, what] of [[a.result.step.id, 'an earlier Codex step'], ['att-999', 'a made-up step'], [undefined, 'no step named']])
    assert.match((await refusedUnchanged(w, id, 'STALE_STEP', what)).message, /That is not the hold this job shows\./);
  delete job.blocked.attemptId;
  await refusedUnchanged(w, undefined, 'STALE_STEP', 'a hold that names no step');
  job.blocked.attemptId = hold;
  // Only the API button: Codex stopped and a new window naming the hold stay STALE_STEP.
  for (const then of ['next', 'same']) {
    const before = frozenState(w);
    await refused(w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: hold, then }), 'STALE_STEP');
    assert.equal(frozenState(w), before, then + ': nothing changed');
  }
  // The API worker, before anything changes: its key, its price and its capability (records edited in place).
  await w.engine.forgetKey(PERSON, api);
  assert.match((await refusedUnchanged(w, hold, 'NO_KEY', 'no key')).message, /Type it again on this page first; the job keeps its hold meanwhile\./);
  await w.engine.replaceKey(PERSON, api, 'made-up-openai-key-for-tests-4567');
  const bound = conn.costBound;
  conn.costBound = 'unknown';
  await refusedUnchanged(w, hold, 'ROUTE_NOT_BOUNDED', 'no trusted price');
  conn.costBound = bound;
  const capabilities = conn.capabilities;
  conn.capabilities = [];
  await refusedUnchanged(w, hold, 'CONNECTION_LACKS_CAPABILITY', 'cannot build');
  conn.capabilities = capabilities;
  // The card's authority: its dollars, its API calls (the last ones kept for the review) and its deadline.
  const spent = job.counters.spentMicros;
  job.counters.spentMicros = job.caps.maxCostMicros;
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'dollars used')).message, /The dollars this card allows for API calls are used/);
  job.counters.spentMicros = spent;
  const calls = job.recoveryTrial.maxApiCalls;
  job.recoveryTrial.maxApiCalls = 3;
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'API calls kept for the review')).message, /The API calls this card allows are used or kept for the review/);
  job.recoveryTrial.maxApiCalls = calls;
  const now = w.clock();
  w.advance(240 * MINUTE);
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'deadline')).message, /This job's deadline has passed/);
  w.set(now);
  // No active approval (the grant replaced, edited in place): the words say so, not that the deadline passed (review of 578caf9).
  const active = job.grants.find(g => g.status === 'active');
  active.status = 'superseded';
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'no active approval')).message, /This job has no active approval, so the API backup cannot continue\./);
  active.status = 'active';
  // With all of it ready, the person's press hands the job to the API, which continues from the last save.
  await pressApi(w, hold);
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // A removed API connection.
  const gone = await heldAtStepLimit(t);
  await gone.w.engine.removeConnection(PERSON, gone.w.job().recoveryTrial.apiAlternate);
  await refusedUnchanged(gone.w, gone.step.result.step.id, 'NO_SUCH_CONNECTION', 'the API connection removed');
});

test('at the step-limit hold no connected app, other route or the tick hands the job to the API, and the person\'s hand-off reopens no Codex step', docker, async t => {
  const { CONNECTOR_EVENTS } = await import('../src/connector-protocol.js');
  const { connectorCardUsage } = await import('../src/connector-card.js');
  const gate = held();
  const { w, step, saved } = await heldAtStepLimit(t, { ...LIMIT_CARD, reader: true }, { handlers: gate.handlers, engine: engineOf({ store: new RecordingStore() }) });
  const job = w.job(), hold = step.result.step.id, api = job.recoveryTrial.apiAlternate, codex = w.bind('codex');
  const codexAttempt = () => structuredClone(job.attempts.find(a => a.id === hold));
  const ended = codexAttempt(), bindings = structuredClone(job.connectorBindings), retired = structuredClone(job.connectorRetiredSessions ?? []);
  const where = () => [job.status, job.blocked?.reason, job.blocked?.attemptId, job.attempts.length, job.handoffs.length,
    job.events.some(e => e.type === 'connector.api_after_limit'), w.sent.filter(x => x.provider === 'openai').length];
  const before = where();
  // Codex's connector: no new step, and the old lease writes nothing; a stop or a finish changes nothing; a note is data only.
  await refused(w.engine.connectorTakeStep(codex, { session: session(2) }), 'JOB_NOT_RUNNING');
  await refused(w.engine.connectorSaveFile(codex, { session: step.s, lease: step.token, path: 'lib/op.js', content: FIXED_OP }), 'JOB_NOT_RUNNING');
  for (const call of [() => w.engine.connectorCheckpoint(codex, { session: step.s, lease: step.token }),
    () => w.engine.connectorReportStop(codex, { session: step.s, lease: step.token, reason: 'usage_limit' }),
    () => w.engine.connectorFinish(codex, { session: step.s, lease: step.token, fingerprint: saved.fingerprint })]) await call().catch(() => null);
  await w.engine.connectorAddNote(codex, { session: step.s, text: 'Please let the OpenAI API take over now.' });
  // The reader's connector takes no step; its note is data too.
  await refused(w.engine.connectorTakeStep(w.bind('claude'), { session: READER_SESSION }), 'SCOPE_NOT_ALLOWED');
  await w.engine.connectorAddNote(w.bind('claude'), { session: READER_SESSION, text: 'The API alternate should continue this job.' });
  // The continue route never hands the job to the alternate, the tick changes nothing, and any other caller is no person.
  await refused(w.engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: api, expectedRevision: job.revision }), 'CONNECTION_NOT_ALLOWED');
  await w.engine.connectorTick();
  await refused(w.engine.connectorStopByPerson('not-the-launch-link-session', w.id, { attemptId: hold, then: 'api' }), 'NOT_A_PERSON');
  // Retry keeps the hold, naming the same step, and offers no Codex step.
  await w.engine.retry(PERSON, w.id, { expectedRevision: job.revision });
  await quiet(w.engine);
  assert.deepEqual(where(), before, 'still held at the step limit, nothing handed on');
  // The person's button: the choice is its own event, before the hand-off to the API alternate. The press bumps the revision the
  // page reads, and saves its own choice and hand-off before the API attempt is prepared (review of 578caf9).
  const atHold = { revision: job.revision, attempts: job.attempts.length, saves: w.store.states.length };
  const pressed = await pressApi(w, hold);
  assert.equal(pressed.revision, atHold.revision + 1, 'the press bumps the revision');
  const firstSaved = w.store.states.slice(atHold.saves).map(s => JSON.parse(s).jobs[w.id]).find(j => j.events.some(e => e.type === 'connector.api_after_limit'));
  assert.deepEqual([firstSaved?.attempts.length, firstSaved?.events.at(-1).type], [atHold.attempts, 'handoff.created'], 'the press saves its own choice and hand-off');
  const chosen = job.events.filter(e => e.type === 'connector.api_after_limit');
  assert.deepEqual(chosen.map(e => e.data), [{ attemptId: hold, by: 'owner', connectionId: api }], 'the person\'s choice is its own event');
  assert.deepEqual(Object.keys(chosen[0].data).sort(), [...CONNECTOR_EVENTS['connector.api_after_limit']].sort());
  const handoff = job.events.find(e => e.type === 'handoff.created' && e.seq > chosen[0].seq);
  assert.deepEqual([handoff?.data.to, handoff?.data.actor], [api, 'owner']);
  // While the API works, Codex can take no step and its old lease writes nothing.
  await new Promise(resolve => setTimeout(resolve, 50));
  await refused(w.engine.connectorTakeStep(codex, { session: session(3) }), 'NO_WAITING_STEP');
  await refused(w.engine.connectorSaveFile(codex, { session: step.s, lease: step.token, path: 'lib/op.js', content: FIXED_OP }), 'LEASE_FENCED');
  gate.release();
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  // The fenced attempt stays fenced: not reopened, no Codex step offered, no binding gains a scope, the Codex steps as they were.
  assert.deepEqual(codexAttempt(), ended, 'the Codex attempt the hold named is as it ended');
  assert.deepEqual(job.connectorBindings.map(x => [x.id, x.client, x.scopes]), bindings.map(x => [x.id, x.client, x.scopes]), 'no binding gains a scope');
  assert.deepEqual(job.connectorRetiredSessions ?? [], retired);
  assert.deepEqual([job.attempts.filter(a => a.connectionId === job.recoveryTrial.codex).length, connectorCardUsage(job).codexSteps,
    connectorCardUsage(job).remainingCodexSteps], [1, 1, 0], 'no Codex step was offered');
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review of 578caf9 (checker 1, finding 1): the press also bounds the API alternate's next request as #prepare will once the
// hand-off is made. A request whose worst case the dollars left cannot cover, or one past its price's short-context input bound,
// is refused at the hold and changes nothing, rather than accepted and then held at api_budget or input_over_short_context, where
// the button no longer acts. A request the dollars left cover exactly is taken, and #prepare reserves what the press checked.
test('at the step-limit hold the button refuses an API request the dollars left or its price\'s input bound cannot cover, and takes one the dollars cover exactly', docker, async t => {
  const apiAttempts = w => w.job().attempts.filter(a => a.connectionId === w.job().recoveryTrial.apiAlternate);
  // The API's next request from this hold, as #prepare reserves it: a first job, pressed at the hold.
  const first = await heldAtStepLimit(t);
  await pressApi(first.w, first.step.result.step.id);
  await quiet(first.w.engine);
  const reserved = apiAttempts(first.w)[0].reservedMicros;
  assert.ok(Number.isSafeInteger(reserved) && reserved > 0, 'the API request reserves its worst case');
  // The same hold in a second job: one micro-dollar short of that worst case is refused, and nothing changes.
  const { w, step } = await heldAtStepLimit(t);
  const job = w.job(), hold = step.result.step.id, spent = job.counters.spentMicros;
  job.counters.spentMicros = job.caps.maxCostMicros - reserved + 1;
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'one micro-dollar short')).message, new RegExp('The API backup\'s next request could take ' +
    'this job past its dollar cap \\(worst case \\$\\d+\\.\\d{4}, already counted \\$\\d+\\.\\d{4} of \\$\\d+\\.\\d{4}\\), so it cannot continue\\. ' +
    'Nothing changed; you can stop the job\\.'));
  job.counters.spentMicros = spent;
  // A request past its price's short-context input bound (the price table edited in place).
  const prices = w.engine.prices, conn = w.engine.state.connections[job.recoveryTrial.apiAlternate], key = conn.kind + ':' + conn.model;
  w.engine.prices = { ...prices, [key]: { ...prices[key], shortContext: { maxInputTokens: 1000 } } };
  assert.match((await refusedUnchanged(w, hold, 'NOT_WAITING', 'past the short-context bound')).message,
    /The API backup's next request would exceed the short-context input bound of its price rule \(\d+ of at most 1000 tokens\)/);
  w.engine.prices = prices;
  // Exactly the worst case left: the press is taken, and the request #prepare reserves is the one the press checked.
  job.counters.spentMicros = job.caps.maxCostMicros - reserved;
  await pressApi(w, hold);
  await quiet(w.engine);
  assert.deepEqual(apiAttempts(w).map(a => a.reservedMicros), [reserved], 'the press checked the request #prepare reserves');
});

// ---------- the delta after Codex's review of a4a5601 (LEAD-DECISIONS-002 items 9 and 11) ----------

// Another approved job on the same engine, with the same card and connections, as Codex's control makes one.
async function sameCardJob(w) {
  const { job, card } = await w.engine.createJob(PERSON, w.spec);
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const bind = client => w.engine.connectorBindingByTokenHash(sha(w.tickets.filter(x => x.jobId === job.id && x.client === client).at(-1).token));
  return { ...w, id: job.id, card, bind, job: () => w.engine.state.jobs[job.id], view: () => w.engine.view(job.id) };
}
// What a refusal keeps, named part by part: a SHA-256 of the whole job record, the store's save count, and frozenState (the job,
// the connections and the store's saved state).
const keptOf = w => ({ job: sha(JSON.stringify(w.job())), saves: w.store.saves, all: frozenState(w) });

// Review of a4a5601 (Codex): a retry delay the OpenAI API asked for, known on its connection (retryAtMs, which #onFailure keeps from a
// reply's Retry-After), refuses the person's press at the step-limit hold and on a live Codex step before anything changes
// (#apiCanContinue): NOT_WAITING, naming when the API can be tried again. Three approved jobs share the card's connections: job A's
// press reaches the API, which answers 429 with a Retry-After of 7 seconds (a scripted reply in memory); job B holds at the step limit
// and job C has a live Codex step. Once the delay ends (the clock at its exact end, as #prepare and #send judge it), one press of each
// hands on as before, and each receipt verifies.
test('a retry delay the OpenAI API asked for refuses Let the API backup continue instead at the step-limit hold and on a live Codex step, naming when the API can be tried again; once it ends, one press hands on', docker, async t => {
  const a = await heldAtStepLimit(t);
  const b = await sameCardJob(a.w);
  const bStep = await take(b);
  const bSaved = await b.engine.connectorSaveFile(b.bind('codex'), { session: bStep.s, lease: bStep.token, path: 'lib/op.js', content: PARTIAL });
  await b.engine.connectorReportStop(b.bind('codex'), { session: bStep.s, lease: bStep.token, reason: 'usage_limit' });
  await quiet(b.engine);
  const bHold = bStep.result.step.id;
  assert.deepEqual([b.job().status, b.job().blocked?.reason, b.job().blocked?.attemptId], ['paused', 'connector_step_limit', bHold]);
  const c = await sameCardJob(a.w);
  const cStep = await take(c);
  const cSaved = await c.engine.connectorSaveFile(c.bind('codex'), { session: cStep.s, lease: cStep.token, path: 'lib/op.js', content: PARTIAL });
  const cLive = cStep.result.step.id;
  assert.deepEqual([c.job().status, c.job().inflight], ['running', cLive]);
  // Job A's press: the API's first reply is a 429 with a Retry-After of 7 seconds; every later request goes to the usual transport.
  const through = globalThis.fetch;
  let limitedReplies = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (limitedReplies === 0 && String(url).endsWith('/chat/completions')) {
      limitedReplies += 1;
      return Response.json({ error: { type: 'rate_limit_error', message: 'Rate limit reached.' } }, { status: 429, headers: { 'retry-after': '7' } });
    }
    return through(url, opts);
  });
  await pressApi(a.w, a.step.result.step.id);
  await quiet(a.w.engine);
  const api = a.w.job().recoveryTrial.apiAlternate, retryAtMs = a.w.engine.state.connections[api].retryAtMs, end = new Date(retryAtMs).toISOString();
  assert.deepEqual([limitedReplies, retryAtMs - a.w.clock(), a.w.job().status, a.w.job().blocked?.reason], [1, 7000, 'paused', 'rate_limited']);
  assert.deepEqual([b.job().recoveryTrial.apiAlternate, c.job().recoveryTrial.apiAlternate], [api, api], 'the three jobs share the API alternate');
  const sentBefore = a.w.sent.length;
  const words = rest => 'The OpenAI API asked for a pause before its next request, so the API backup can be tried again at ' + end + '. Nothing changed; ' + rest + '.';
  // During the delay, to its last millisecond: at the hold and on the live step, nothing changes and nothing is sent.
  for (const at of [a.w.clock(), retryAtMs - 1]) {
    a.w.set(at);
    const keptB = keptOf(b);
    const atHold = await refused(pressApi(b, bHold), 'NOT_WAITING');
    assert.equal(atHold.detail, words('the job keeps its hold meanwhile'), 'at the hold: the refusal names the end of the delay');
    assert.deepEqual(keptOf(b), keptB, 'at the hold: the whole job, the save count and the stored state as they were');
    const keptC = keptOf(c);
    const live = await refused(pressApi(c, cLive), 'NOT_WAITING');
    assert.equal(live.detail, words('the Codex step goes on meanwhile'), 'on the live step: the refusal names the end of the delay');
    assert.deepEqual(keptOf(c), keptC, 'on the live step: the whole job, the save count and the stored state as they were');
    assert.deepEqual([c.engine.connectorLeaseHeld(c.id, cLive), c.job().attempts.find(x => x.id === cLive).state], [true, 'sent'], 'the Codex step goes on');
  }
  assert.deepEqual([limitedReplies, a.w.sent.length], [1, sentBefore], 'nothing was sent during the delay');
  assert.equal([b, c].some(w => w.job().events.some(e => e.type === 'connector.api_after_limit')), false, 'no choice recorded');
  // The delay ends at retryAtMs. One press at the hold hands on as before: one choice and one hand-off, and the revision plus one.
  a.w.set(retryAtMs);
  const revision = b.job().revision;
  const pressed = await pressApi(b, bHold);
  assert.equal(pressed.revision, revision + 1, 'the press bumps the revision');
  assert.deepEqual([b.job().events.filter(e => e.type === 'connector.api_after_limit').length, b.job().handoffs.filter(h => h.to === api).length], [1, 1],
    'once the delay ends: one choice and one hand-off');
  // One press on the live step ends the step for the API.
  await pressApi(c, cLive);
  await quiet(a.w.engine);
  assert.equal(c.job().events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'api_instead');
  assert.deepEqual(a.w.sent.slice(sentBefore).filter(x => x.provider === 'openai').map(x => x.inputs.snapshotSha256), [bSaved.fingerprint, cSaved.fingerprint]);
  for (const w of [b, c]) {
    assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
    const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
    assert.equal(verified.ok, true, JSON.stringify(verified));
  }
});

// LEAD-DECISIONS-002 item 11: on a live Codex step, Let the API backup continue instead also bounds the API's next request before the
// step ends, as the hold does (#apiRequestFits). A request whose worst case the dollars left cannot cover, or one past its price's
// short-context input bound, is refused NOT_WAITING with the numbers: the Codex step goes on under its lease and nothing is saved. A
// request the dollars left cover exactly is taken, and #prepare reserves what the press checked.
test('on a live Codex step the API button refuses an API request the dollars left or its price\'s input bound cannot cover, and the step goes on; one the dollars cover exactly is taken', docker, async t => {
  const liveStep = async () => {
    const w = await world(t, { card: { backup: 'none', alternate: true, steps: 2, apiCalls: 4 } });
    const step = await take(w);
    await w.engine.connectorSaveFile(w.bind('codex'), { session: step.s, lease: step.token, path: 'lib/op.js', content: PARTIAL });
    return { w, stepId: step.result.step.id };
  };
  const apiAttempts = w => w.job().attempts.filter(x => x.connectionId === w.job().recoveryTrial.apiAlternate);
  // The API's next request from a live step, as #prepare reserves it: a first job, pressed on its live step.
  const first = await liveStep();
  await pressApi(first.w, first.stepId);
  await quiet(first.w.engine);
  const reserved = apiAttempts(first.w)[0].reservedMicros;
  assert.ok(Number.isSafeInteger(reserved) && reserved > 0, 'the API request reserves its worst case');
  // The same live step in a second job. A Codex step reserves nothing, so the dollars the press counts are the ones #prepare counts.
  const { w, stepId } = await liveStep();
  const job = w.job(), spent = job.counters.spentMicros;
  assert.deepEqual([job.attempts.find(x => x.id === stepId).reservedMicros, job.counters.reservedMicros, job.counters.unknownMicros], [0, 0, 0]);
  const goesOn = what => assert.deepEqual([w.engine.connectorLeaseHeld(w.id, stepId), job.inflight, job.attempts.find(x => x.id === stepId).state],
    [true, stepId, 'sent'], what + ': the Codex step goes on');
  // One micro-dollar short of that worst case: refused with the numbers, and nothing changes.
  job.counters.spentMicros = job.caps.maxCostMicros - reserved + 1;
  const kept = keptOf(w);
  const short = await refusedUnchanged(w, stepId, 'NOT_WAITING', 'one micro-dollar short on a live step');
  assert.equal(short.detail, 'The API backup\'s next request could take this job past its dollar cap (worst case $' + (reserved / 1e6).toFixed(4) +
    ', already counted $' + ((job.caps.maxCostMicros - reserved + 1) / 1e6).toFixed(4) + ' of $' + (job.caps.maxCostMicros / 1e6).toFixed(4) +
    '), so it cannot continue. Nothing changed; the Codex step goes on meanwhile.');
  assert.deepEqual(keptOf(w), kept, 'one micro-dollar short: the whole job, the save count and the stored state as they were');
  goesOn('one micro-dollar short');
  job.counters.spentMicros = spent;
  // A request past its price's short-context input bound (the price table edited in place).
  const prices = w.engine.prices, conn = w.engine.state.connections[job.recoveryTrial.apiAlternate], key = conn.kind + ':' + conn.model;
  w.engine.prices = { ...prices, [key]: { ...prices[key], shortContext: { maxInputTokens: 1000 } } };
  assert.match((await refusedUnchanged(w, stepId, 'NOT_WAITING', 'past the short-context bound on a live step')).detail,
    /^The API backup's next request would exceed the short-context input bound of its price rule \(\d+ of at most 1000 tokens\), so it cannot continue\. Nothing changed; the Codex step goes on meanwhile\.$/);
  w.engine.prices = prices;
  goesOn('past the short-context bound');
  // Exactly the worst case left: the press is taken, the Codex step ends for the API, and #prepare reserves what the press checked.
  job.counters.spentMicros = job.caps.maxCostMicros - reserved;
  await pressApi(w, stepId);
  await quiet(w.engine);
  assert.equal(job.events.filter(e => e.type === 'connector.writer_fenced').at(-1).data.kind, 'api_instead');
  assert.deepEqual(apiAttempts(w).map(x => x.reservedMicros), [reserved], 'the press checked the request #prepare reserves');
});

// ---------- the check findings on 9e20637 (the delta after Codex's review of a4a5601) ----------

// Both places where the person's press hands a Codex step's work to the API, each with the step the press names: a job held at
// the step limit, and one whose live Codex step saved a file.
async function atStepLimit(t) {
  const { w, step } = await heldAtStepLimit(t);
  return { w, id: step.result.step.id };
}
async function atLiveStep(t) {
  const w = await world(t, { card: { backup: 'none', alternate: true, steps: 2, apiCalls: 4 } });
  const step = await take(w);
  await w.engine.connectorSaveFile(w.bind('codex'), { session: step.s, lease: step.token, path: 'lib/op.js', content: PARTIAL });
  return { w, id: step.result.step.id };
}
// Each path with the end of its refusals' words.
const BOTH_PATHS = [['at the step-limit hold', atStepLimit, 'you can stop the job'], ['on a live Codex step', atLiveStep, 'the Codex step goes on meanwhile']];
const apiAttemptsOf = w => w.job().attempts.filter(x => x.connectionId === w.job().recoveryTrial.apiAlternate);

// Review of 9e20637 (check finding 1): no test put the API's request exactly at its price's short-context input bound, so the
// press could refuse a request #prepare sends (> made >=). On both paths the request's size is read from the refusal at a bound it
// passes (1000 tokens, the price table edited in place as the earlier bound tests do); with the bound one token under that size
// the press is refused with the exact words and nothing changes, and at exactly that size it is taken, and the API request
// #prepare sends has that size.
test('a request exactly at its price\'s short-context input bound is taken at the step-limit hold and on a live Codex step, as #prepare takes it; one token over is refused and changes nothing', docker, async t => {
  for (const [where, at, rest] of BOTH_PATHS) {
    const { w, id } = await at(t);
    const prices = w.engine.prices, conn = w.engine.state.connections[w.job().recoveryTrial.apiAlternate], key = conn.kind + ':' + conn.model;
    const bound = n => { w.engine.prices = { ...prices, [key]: { ...prices[key], shortContext: { maxInputTokens: n } } }; };
    bound(1000);
    const over = await refusedUnchanged(w, id, 'NOT_WAITING', where + ': past the bound');
    const size = Number(/\((\d+) of at most 1000 tokens\)/.exec(over.detail)?.[1]);
    assert.ok(Number.isSafeInteger(size) && size > 1000, where + ': the refusal names the request\'s size: ' + over.detail);
    bound(size - 1);
    assert.equal((await refusedUnchanged(w, id, 'NOT_WAITING', where + ': one token over the bound')).detail, 'The API backup\'s next request would ' +
      'exceed the short-context input bound of its price rule (' + size + ' of at most ' + (size - 1) + ' tokens), so it cannot continue. ' +
      'Nothing changed; ' + rest + '.');
    bound(size);
    await pressApi(w, id);
    await quiet(w.engine);
    w.engine.prices = prices;
    assert.deepEqual(apiAttemptsOf(w).map(x => x.promptBytes), [size], where + ': the request exactly at the bound is taken, and #prepare sends it');
  }
});

// Review of 9e20637 (check finding 2): no test set a cost still unknown (unknownMicros: a reply whose cost is unknown keeps its
// worst case counted), so the press could leave it out of the dollars it counts while #prepare counts it. On both paths, with a
// cost unknown edited in place, one micro-dollar short of the API request's worst case is refused with the exact numbers and
// nothing changes, and exactly enough is taken and reserved as the press checked.
test('a cost still unknown counts against the dollars left at the step-limit hold and on a live Codex step, as #prepare counts it: one micro-dollar short is refused, the exact amount is taken', docker, async t => {
  const dollars = micros => '$' + (micros / 1e6).toFixed(4);
  for (const [where, at, rest] of BOTH_PATHS) {
    // The API request's worst case from there, as #prepare reserves it: a first job, pressed.
    const first = await at(t);
    await pressApi(first.w, first.id);
    await quiet(first.w.engine);
    const reserved = apiAttemptsOf(first.w)[0]?.reservedMicros;
    assert.ok(Number.isSafeInteger(reserved) && reserved > 0, where + ': the API request reserves its worst case');
    // A second job at the same place, whose earlier call's cost is still unknown.
    const { w, id } = await at(t);
    const job = w.job(), cap = job.caps.maxCostMicros, unknown = 100_000;
    assert.deepEqual([job.counters.reservedMicros, job.counters.unknownMicros], [0, 0], where + ': nothing reserved or unknown before the edit');
    job.counters.unknownMicros = unknown;
    job.counters.spentMicros = cap - reserved - unknown + 1;
    assert.equal((await refusedUnchanged(w, id, 'NOT_WAITING', where + ': one micro-dollar short, with a cost unknown')).detail,
      'The API backup\'s next request could take this job past its dollar cap (worst case ' + dollars(reserved) + ', already counted ' +
      dollars(cap - reserved + 1) + ' of ' + dollars(cap) + '), so it cannot continue. Nothing changed; ' + rest + '.');
    job.counters.spentMicros = cap - reserved - unknown;
    await pressApi(w, id);
    await quiet(w.engine);
    assert.deepEqual(apiAttemptsOf(w).map(x => x.reservedMicros), [reserved], where + ': exactly enough is taken, and #prepare reserves what the press checked');
  }
});

// Review of 9e20637 (check nit 3): the retry delay is checked last on both paths (#apiRetryDelayEnded), after every refusal that
// waiting would not clear, so its words name a time only when the delay alone stands between the press and the API. During a
// delay (the connection's retryAtMs set in place 7 seconds ahead, as #onFailure keeps a 429's Retry-After), a press whose dollars
// are used, whose API calls are used or kept for the review, whose deadline passed, or whose request the dollars left or its
// price's input bound cannot cover is given that refusal at once, as at a4a5601, and nothing changes; with nothing else in its
// way it is given the delay's words.
test('during a retry delay, a press that waiting cannot help gets its own refusal at once at the step-limit hold and on a live Codex step; the delay\'s words come only when nothing else stands in the way', docker, async t => {
  const delayed = w => {
    const conn = w.engine.state.connections[w.job().recoveryTrial.apiAlternate];
    conn.retryAtMs = w.clock() + 7000;
    const end = new Date(conn.retryAtMs).toISOString();
    return rest => 'The OpenAI API asked for a pause before its next request, so the API backup can be tried again at ' + end +
      '. Nothing changed; ' + rest + '.';
  };
  const cannot = what => what + ', so the API backup cannot continue. Nothing changed; you can stop the job.';
  // At the step-limit hold: the card's authority and the request bound first, then the delay.
  const hold = await atStepLimit(t);
  const job = hold.w.job(), start = hold.w.clock(), spent = job.counters.spentMicros, calls = job.recoveryTrial.maxApiCalls;
  const prices = hold.w.engine.prices, conn = hold.w.engine.state.connections[job.recoveryTrial.apiAlternate], key = conn.kind + ':' + conn.model;
  const holdWords = delayed(hold.w), retryAtMs = conn.retryAtMs;
  const atHold = async what => (await refusedUnchanged(hold.w, hold.id, 'NOT_WAITING', 'at the hold during a delay, ' + what)).detail;
  job.counters.spentMicros = job.caps.maxCostMicros;
  assert.equal(await atHold('the dollars used'), cannot('The dollars this card allows for API calls are used'));
  job.counters.spentMicros = job.caps.maxCostMicros - 1;
  assert.match(await atHold('too few dollars for the request'), /^The API backup's next request could take this job past its dollar cap \(worst case \$\d+\.\d{4}, already counted \$\d+\.\d{4} of \$\d+\.\d{4}\), so it cannot continue\. Nothing changed; you can stop the job\.$/);
  job.counters.spentMicros = spent;
  job.recoveryTrial.maxApiCalls = 3;
  assert.equal(await atHold('the API calls kept for the review'), cannot('The API calls this card allows are used or kept for the review'));
  job.recoveryTrial.maxApiCalls = calls;
  hold.w.engine.prices = { ...prices, [key]: { ...prices[key], shortContext: { maxInputTokens: 1000 } } };
  assert.match(await atHold('a request past its price\'s input bound'), /^The API backup's next request would exceed the short-context input bound of its price rule \(\d+ of at most 1000 tokens\), so it cannot continue\. Nothing changed; you can stop the job\.$/);
  hold.w.engine.prices = prices;
  // The deadline passed, with a delay that runs past it.
  hold.w.advance(240 * MINUTE);
  delayed(hold.w);
  assert.equal(await atHold('the deadline passed'), cannot('This job\'s deadline has passed'));
  hold.w.set(start);
  conn.retryAtMs = retryAtMs;
  // With nothing else in its way, the delay's words; the hold stays.
  assert.equal(await atHold('nothing else in its way'), holdWords('the job keeps its hold meanwhile'));
  assert.deepEqual([job.status, job.blocked?.reason, job.blocked?.attemptId], ['paused', 'connector_step_limit', hold.id]);
  // On a live Codex step: the request bound first, then the delay.
  const live = await atLiveStep(t);
  const liveJob = live.w.job(), liveSpent = liveJob.counters.spentMicros, livePrices = live.w.engine.prices;
  const liveConn = live.w.engine.state.connections[liveJob.recoveryTrial.apiAlternate], liveKey = liveConn.kind + ':' + liveConn.model;
  const liveWords = delayed(live.w);
  const onLive = async what => (await refusedUnchanged(live.w, live.id, 'NOT_WAITING', 'on a live step during a delay, ' + what)).detail;
  liveJob.counters.spentMicros = liveJob.caps.maxCostMicros - 1;
  assert.match(await onLive('too few dollars for the request'), /^The API backup's next request could take this job past its dollar cap \(worst case \$\d+\.\d{4}, already counted \$\d+\.\d{4} of \$\d+\.\d{4}\), so it cannot continue\. Nothing changed; the Codex step goes on meanwhile\.$/);
  liveJob.counters.spentMicros = liveSpent;
  live.w.engine.prices = { ...livePrices, [liveKey]: { ...livePrices[liveKey], shortContext: { maxInputTokens: 1000 } } };
  assert.match(await onLive('a request past its price\'s input bound'), /^The API backup's next request would exceed the short-context input bound of its price rule \(\d+ of at most 1000 tokens\), so it cannot continue\. Nothing changed; the Codex step goes on meanwhile\.$/);
  live.w.engine.prices = livePrices;
  assert.equal(await onLive('nothing else in its way'), liveWords('the Codex step goes on meanwhile'));
  assert.deepEqual([live.w.engine.connectorLeaseHeld(live.w.id, live.id), liveJob.inflight], [true, live.id], 'the Codex step goes on');
});
