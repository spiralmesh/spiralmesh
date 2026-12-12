// Continuity behaviors of the job engine, one test per promise in the product brief. Stand-ins only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyReceipt } from '../src/jobs.js';
import { FileStore } from '../src/store.js';
import { PERSON, FAKE_KEY, setup, fakes, start, quiet, refusedWith, openDecision, rev } from './job_helpers.js';

test('build and check: the first version fails for a real reason, the checker supplies the fix, another principal passes the exact fixed version', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const v = await start(engine, b, c);
  assert.equal(v.status, 'complete');
  assert.equal(v.candidates.length, 2);
  const [v1, v2] = v.candidates;
  assert.equal(v1.authorPrincipal, b.principalId);
  assert.equal(v2.authorPrincipal, c.principalId, 'the checker that wrote the fix is the author of version 2');
  assert.deepEqual(v.reviews.map((r) => [r.version, r.verdict, r.reviewerPrincipal]), [[1, 'fail', c.principalId], [2, 'pass', b.principalId]]);
  assert.equal(v.acceptance.candidateHash, v2.hash);
  assert.notEqual(v.acceptance.reviewer, v.acceptance.author);
  assert.deepEqual(v.checkRuns.map((r) => [r.version, r.status]), [[1, 'failed'], [2, 'passed']]);
  assert.ok(v.findings.some((f) => f.version === 1 && f.status === 'fixed' && f.proposedFix), 'the original failure stays, marked fixed, with its proposed fix');
  assert.equal(v.usage.repairRounds, 1);
  const r = await engine.receipt(v.id);
  assert.equal(r.comparison.kind, 'fixed');
  assert.ok(r.attempts.every((a) => typeof a.output === 'string' && a.output.includes('"ack"')), 'every answer is in the receipt');
  assert.equal((await verifyReceipt(r)).ok, true);
});

test('connection loss: Continue with another AI keeps the same job, fences the old writer and records sent, acknowledged, executed, checked and accepted', async () => {
  const { engine } = setup();
  const { b, c, x } = await fakes(engine, { c: { unavailable: true } });
  let v = await start(engine, b, c, { backups: [] });
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'not_sent');
  const before = v.id;
  // the backup is outside the consent, so the person gets one exact request first
  v = await engine.continueWith(PERSON, v.id, { role: 'checker', connectionId: x.id, expectedRevision: v.revision });
  const d = openDecision(v, 'authority');
  assert.ok(d && d.exactChange.addConnection.id === x.id);
  v = await engine.decide(PERSON, v.id, { decisionId: d.id, choice: 'allow', expectedRevision: v.revision });
  await engine.idle();
  v = engine.view(before);
  assert.equal(v.id, before);
  assert.equal(v.status, 'complete');
  const h = v.handoffs.at(-1);
  assert.equal(h.to, x.id);
  for (const s of ['sent', 'acknowledged', 'executed', 'checked', 'accepted']) assert.ok(h.states[s], 'handoff state ' + s);
  assert.equal(v.roles.checker.id, x.id);
  assert.ok(v.roles.checker.epoch >= 1, 'the old checker was fenced');
  assert.ok(v.failedApproaches.some((f) => f.failure.startsWith('not_sent')), 'the failed connection is carried forward');
  assert.ok(v.candidates.length === 2 && v.candidates[1].authorPrincipal === x.principalId);
});

test('inside the consent, a backup takes over automatically with no question to the person', async () => {
  const { engine } = setup();
  const { b, c, x } = await fakes(engine, { c: { rateLimitedAfter: 0 } });
  const v = await start(engine, b, c, { backups: [x.id], autoContinue: true });
  assert.equal(v.status, 'complete');
  assert.equal(v.decisions.length, 0, 'no decision was asked for a routine handoff');
  assert.equal(v.handoffs.length, 1);
  assert.equal(v.handoffs[0].actor, 'system');
  assert.match(v.handoffs[0].reason, /rate_limited/);
  assert.equal(v.grants.length, 1, 'the same consent covers the handoff');
});

test('a stale reply from a replaced AI is kept as late evidence and never applied', async () => {
  const { engine, fake } = setup();
  const { b, c, x } = await fakes(engine, { c: { hold: true } });
  let v = await start(engine, b, c, { backups: [x.id] });
  await fake.whenHeld(c.id);
  v = engine.view(v.id);
  assert.equal(v.status, 'running');
  v = await engine.continueWith(PERSON, v.id, { role: 'checker', connectionId: x.id, expectedRevision: v.revision });
  await quiet(engine);
  v = engine.view(v.id);
  assert.equal(v.status, 'complete');
  const candidatesBefore = JSON.stringify(v.candidates);
  fake.release(c.id);
  await engine.idle();
  v = engine.view(v.id);
  const old = v.attempts.find((a) => a.connectionId === c.id);
  assert.equal(old.state, 'late');
  assert.equal(JSON.stringify(v.candidates), candidatesBefore, 'the late reply changed nothing');
  assert.equal(old.costState, 'measured', 'its cost is still recorded on its own attempt');
  assert.equal(v.status, 'complete');
});

test('a replaced AI\'s reply that arrives while its replacement is still working is not applied', async () => {
  const { engine, fake } = setup();
  const { b, c, x } = await fakes(engine, { c: { hold: true }, x: { hold: true } });
  let v = await start(engine, b, c, { backups: [x.id] });
  await fake.whenHeld(c.id);
  v = await engine.continueWith(PERSON, v.id, { role: 'checker', connectionId: x.id, expectedRevision: v.revision });
  await fake.whenHeld(x.id);
  fake.release(c.id); // the old checker answers first, while the new one is still working
  await quiet(engine);
  v = engine.view(v.id);
  const old = v.attempts.find((a) => a.connectionId === c.id);
  assert.equal(old.state, 'late');
  assert.equal(v.reviews.length, 0, 'the old checker wrote nothing into the job');
  assert.equal(v.candidates.length, 1);
  assert.equal(v.status, 'running');
  fake.release(x.id);
  await engine.idle();
  v = engine.view(v.id);
  assert.equal(v.status, 'complete');
  assert.equal(v.reviews[0].reviewerPrincipal, x.principalId);
  assert.equal(v.candidates[1].authorPrincipal, x.principalId);
});

test('a late reply after Stop cannot reach another job', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine, { c: { hold: true } });
  const a = await start(engine, b, c);
  await fake.whenHeld(c.id);
  await engine.stop(PERSON, a.id, 'test');
  const c2 = await engine.addConnection(PERSON, { kind: 'fake', label: 'Stand-in second checker', persona: 'stand-in-checker-2', prices: { inputPerMTok: 1, outputPerMTok: 5 } });
  const bJob = await start(engine, b, c2);
  const snapshot = JSON.stringify({ c: bJob.candidates, r: bJob.reviews, u: bJob.usage });
  fake.release(c.id);
  await engine.idle();
  const aAfter = engine.view(a.id);
  const bAfter = engine.view(bJob.id);
  assert.equal(aAfter.attempts.at(-1).state, 'late');
  assert.equal(aAfter.attempts.at(-1).lateReason, 'job stopped');
  assert.equal(JSON.stringify({ c: bAfter.candidates, r: bAfter.reviews, u: bAfter.usage }), snapshot);
  assert.ok(bAfter.attempts.every((x) => x.jobId === bJob.id));
});

test('two repair rounds, counted at the root; then one decision with both positions; no third paid review', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine, { b: { alwaysFail: true }, c: { alwaysFail: true } });
  let v = await start(engine, b, c);
  assert.equal(v.status, 'needs_decision');
  assert.equal(v.usage.repairRounds, 2);
  assert.equal(v.candidates.length, 3);
  assert.deepEqual(v.reviews.map((r) => r.verdict), ['fail', 'fail', 'fail']);
  const d = openDecision(v, 'disagreement');
  assert.equal(d.positions.length, 2);
  assert.notEqual(d.positions[0].principalId, d.positions[1].principalId);
  const calls = fake.calls.length;
  await engine.idle();
  assert.equal(fake.calls.length, calls, 'nothing more was dispatched while waiting');
  v = await engine.decide(PERSON, v.id, { decisionId: d.id, choice: 'keep_unresolved', expectedRevision: v.revision });
  assert.equal(v.status, 'unresolved');
  const r = await engine.receipt(v.id);
  assert.equal(r.decisions[0].positions.length, 2, 'both positions are in the receipt');
  assert.ok(r.reviews.every((x) => x.verdict === 'fail'), 'no failed check became a pass');
});

test('accepting as an exception keeps the failed checks failed', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine, { b: { alwaysFail: true }, c: { alwaysFail: true } });
  let v = await start(engine, b, c);
  const d = openDecision(v, 'disagreement');
  v = await engine.decide(PERSON, v.id, { decisionId: d.id, choice: 'accept_with_exception', expectedRevision: v.revision });
  assert.equal(v.status, 'accepted_with_exception');
  assert.equal(v.acceptance.exception, true);
  assert.equal(v.reviews.at(-1).verdict, 'fail');
  assert.equal((await verifyReceipt(await engine.receipt(v.id))).ok, true);
});

test('a child job and a replacement AI cannot reset the root limits', async () => {
  const { engine } = setup();
  const { b, c, x } = await fakes(engine, { b: { alwaysFail: true }, c: { alwaysFail: true } });
  const root = await start(engine, b, c, { backups: [x.id], caps: { maxCalls: 20 } });
  assert.equal(root.usage.repairRounds, 2);
  const child = await engine.spawnChild(PERSON, root.id, { goal: 'A smaller part of the same job' });
  await engine.idle();
  const cv = engine.view(child.id);
  assert.equal(cv.usage.repairRounds, 2, 'the child sees the root counter');
  assert.equal(cv.status, 'needs_decision', 'the child goes straight to a decision after its first failed review');
  assert.equal(cv.reviews.length, 1);
  assert.equal(engine.view(root.id).usage.calls, cv.usage.calls, 'one call counter for root and child');
});

test('the spending limit holds before a call leaves, and an actual overrun is recorded in full, not clipped', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine);
  let v = await start(engine, b, c, { caps: { maxCostUsd: 0.000001 } });
  assert.equal(v.status, 'needs_decision');
  assert.equal(openDecision(v, 'cap').kind, 'cap');
  assert.equal(fake.calls.length, 0, 'the call never left');
  const s2 = setup();
  const f2 = await fakes(s2.engine, { b: { overrunTokens: 5_000 } });
  v = await start(s2.engine, f2.b, f2.c, { caps: { maxCostUsd: 1 } });
  const at = v.attempts[0];
  assert.ok(at.actualMicros > at.reservedMicros, 'the overrun is recorded');
  assert.equal(v.usage.spentUsd, (at.actualMicros / 1e6).toFixed(4));
  assert.equal(v.status, 'needs_decision');
  assert.equal(openDecision(v, 'overrun').kind, 'overrun');
  assert.equal(v.candidates.length, 1, 'the paid reply was used; new work waits');
});

test('an expired consent comes back as one exact renewal; a changed job needs a fresh consent; routine steps ask nothing', async () => {
  const { engine, advance } = setup();
  const { b, c } = await fakes(engine, { c: { unavailable: true } });
  const { job, card } = await engine.createJob(PERSON, { goal: 'Write the help text for the project search', criteria: ['Shows "No projects match"'], checks: [{ id: 'e', kind: 'contains', arg: 'No projects match' }], builder: b.id, checker: c.id, grantHours: 1, autoContinue: false, caps: { maxMinutes: 600 } });
  await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(engine);
  let v = engine.view(job.id);
  assert.equal(v.status, 'paused', 'the checker could not be reached');
  assert.equal(v.decisions.length, 0, 'the build and the handoff to the checker asked nothing');
  advance(2 * 3_600_000);
  engine.state.connections[c.id].fakeScript = {}; // the checker is back
  v = await engine.retry(PERSON, job.id, { expectedRevision: v.revision });
  await quiet(engine);
  v = engine.view(job.id);
  const d = openDecision(v, 'renew');
  assert.ok(d, 'renewal asked');
  assert.deepEqual(Object.keys(d.exactChange).sort(), ['everythingElse', 'expiresAt']);
  v = await engine.decide(PERSON, job.id, { decisionId: d.id, choice: 'renew', expectedRevision: v.revision });
  await quiet(engine);
  v = engine.view(job.id);
  assert.equal(v.grants.filter((g) => g.status === 'expired').length, 1, 'the expired consent stays on record');
  assert.equal(v.grants.at(-1).status, 'active');
  assert.equal(v.status, 'complete');
});

test('a job changed after consent dispatches nothing until the person consents to the new card', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine, { c: { unavailable: true } });
  let v = await start(engine, b, c);
  assert.equal(v.status, 'paused');
  engine.state.jobs[v.id].goal += ' and also publish it'; // a change that did not come through a fresh consent
  engine.state.connections[c.id].fakeScript = {};
  const calls = fake.calls.length;
  v = await engine.retry(PERSON, v.id, { expectedRevision: v.revision });
  await quiet(engine);
  v = engine.view(v.id);
  const d = openDecision(v, 'consent');
  assert.ok(d, 'a fresh consent is asked');
  assert.equal(fake.calls.length, calls, 'nothing was sent under the stale consent');
  v = await engine.consent(PERSON, v.id, { cardDigest: v.card.digest, expectedRevision: v.revision });
  await quiet(engine);
  v = engine.view(v.id);
  assert.equal(v.status, 'complete');
  assert.equal(v.grants.length, 2);
  assert.equal(v.grants[0].status, 'superseded');
});

test('independence comes from principals, not labels or companies', async () => {
  const { engine } = setup();
  const b = await engine.addConnection(PERSON, { kind: 'fake', label: 'Codex', persona: 'same-model' });
  const c = await engine.addConnection(PERSON, { kind: 'fake', label: 'Claude', persona: 'same-model' });
  assert.equal(b.principalId, c.principalId, 'two labels on one principal are one principal');
  await refusedWith(engine.createJob(PERSON, { goal: 'x', builder: b.id, checker: c.id }), 'CHECKER_NOT_INDEPENDENT');
  const s = setup();
  const k1 = await s.engine.addConnection(PERSON, { kind: 'openai_compat', label: 'One', baseUrl: 'http://127.0.0.1:9/v1', model: 'local-model', key: FAKE_KEY });
  const k2 = await s.engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Two', baseUrl: 'http://127.0.0.1:9/v1', model: 'local-model', key: FAKE_KEY });
  assert.equal(k1.principalId, k2.principalId, 'same endpoint, model and key: same principal');
});

test('keys never appear in views, packets or receipts; text carrying a saved key is refused', async () => {
  const { engine } = setup();
  const k = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'Local with key', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', key: FAKE_KEY });
  assert.equal(k.hasKey, true);
  assert.ok(!JSON.stringify(engine.listConnections()).includes(FAKE_KEY));
  const { b, c } = await fakes(engine);
  await refusedWith(engine.createJob(PERSON, { goal: 'use ' + FAKE_KEY, builder: b.id, checker: c.id }), 'SECRET_IN_TEXT');
  const v = await start(engine, b, c);
  assert.ok(!JSON.stringify(engine.view(v.id)).includes(FAKE_KEY));
  assert.ok(!JSON.stringify(await engine.receipt(v.id)).includes(FAKE_KEY));
  assert.ok(!JSON.stringify(engine.state).includes(FAKE_KEY), 'not even in the saved state');
  const f = await engine.forgetKey(PERSON, k.id);
  assert.equal(f.hasKey, false);
});

test('receipts: alterations fail, truncation fails against a kept checkpoint, and a full rewrite is never called trusted', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  const v = await start(engine, b, c);
  const r = await engine.receipt(v.id);
  const cp = engine.checkpoint(v.id);
  assert.deepEqual(await verifyReceipt(r, cp), { ok: true, anchored: true, count: cp.count, head: cp.head, trusted: false, note: 'consistent with the checkpoint you supplied' });
  const edited = structuredClone(r);
  edited.candidates[0].content += ' changed';
  assert.equal((await verifyReceipt(edited)).reason, 'PAYLOAD_DIGEST');
  const cut = structuredClone(r);
  cut.events = cut.events.slice(0, -2);
  cut.anchor = { count: cut.events.length, head: cut.events.at(-1).hash };
  const { payloadDigest, ...rest } = cut;
  const { digest } = await import('../src/canon.js');
  cut.payloadDigest = await digest(rest);
  assert.equal((await verifyReceipt(cut)).ok, true, 'without a checkpoint, a consistent rewrite passes the internal checks');
  assert.equal((await verifyReceipt(cut)).trusted, false);
  assert.equal((await verifyReceipt(cut, cp)).reason, 'CHAIN_COUNT', 'the kept checkpoint catches the cut');
});

test('durable: a restart keeps the job; a call that was out becomes uncertain and is reconciled before any retry', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-jobs-'));
  try {
    const one = setup({ store: new FileStore(dir) });
    const { b, c } = await fakes(one.engine, { c: { hold: true } });
    const v = await start(one.engine, b, c);
    await one.fake.whenHeld(c.id);
    // a new engine over the same folder, as after a crash
    const two = setup({ store: new FileStore(dir) });
    await two.engine.init();
    let w = two.engine.view(v.id);
    assert.equal(w.status, 'paused');
    assert.equal(w.blocked.reason, 'restart_uncertain');
    const at = w.attempts.at(-1);
    assert.equal(at.state, 'uncertain');
    assert.equal(at.costState, 'unknown');
    assert.ok(Number(w.usage.unknownUsd) > 0, 'the worst case stays counted');
    assert.ok(w.reconciliations.some((r) => r.attemptId === at.id));
    two.engine.state.connections[c.id].fakeScript = {};
    w = await two.engine.retry(PERSON, v.id, { expectedRevision: w.revision });
    await two.engine.idle();
    w = two.engine.view(v.id);
    assert.equal(w.status, 'complete');
    assert.equal(w.candidates.length, 2);
    one.fake.release(c.id);
    await one.engine.idle();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a reply that does not echo the packet ack is not applied', async () => {
  const { engine } = setup();
  const { b, c, x } = await fakes(engine, { c: { wrongAck: true } });
  const v = await start(engine, b, c, { backups: [x.id], autoContinue: true });
  const bad = v.attempts.filter((a) => a.connectionId === c.id);
  assert.equal(bad.length, 2, 'one automatic retry with the same AI, then a handoff');
  assert.ok(bad.every((a) => a.state === 'unacknowledged'));
  assert.equal(v.status, 'complete');
  assert.equal(v.handoffs[0].to, x.id);
  assert.ok(!v.reviews.some((r) => r.reviewerPrincipal === c.principalId));
});

test('a reply carrying an unlabeled claim is refused; hidden instructions are flagged and nothing follows them', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine, { c: { unlabeledClaim: true } });
  let v = await start(engine, b, c);
  assert.equal(v.status, 'paused');
  assert.ok(v.attempts.filter((a) => a.connectionId === c.id).every((a) => a.state === 'invalid_output'));
  assert.equal(v.reviews.length, 0);
  const s = setup();
  const f = await fakes(s.engine, { b: { injection: true } });
  v = await start(s.engine, f.b, f.c);
  assert.ok(v.flags.some((x) => x.patterns.includes('ignore_previous') || x.patterns.includes('html_comment')));
  assert.equal(v.status, 'complete', 'the job went on normally; no approval or send happened');
  assert.equal(v.grants.length, 1);
});

test('a changed model is held for the person, and its answer is not used', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine, { c: { modelAfter: { after: 0, model: 'a-different-model' } } });
  engine.state.connections[c.id].pin = { model: 'stand-in-checker', digest: null, at: 'earlier' };
  const v = await start(engine, b, c);
  assert.equal(v.status, 'needs_decision');
  const d = openDecision(v, 'model_changed');
  assert.equal(d.exactChange.model.to, 'a-different-model');
  assert.equal(v.attempts.at(-1).state, 'held_model_changed');
  assert.equal(v.reviews.length, 0);
});

test('an edit by the person is a new version: earlier passes become history and a fresh independent review is needed', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine);
  let v = await start(engine, b, c);
  assert.equal(v.status, 'complete');
  v = await engine.editCandidate(PERSON, v.id, { content: v.candidates.at(-1).content + '\nOne more line.', expectedRevision: v.revision });
  await engine.idle();
  v = engine.view(v.id);
  assert.equal(v.candidates.at(-1).authorLabel, 'You');
  assert.equal(v.history.length, 1, 'the old acceptance is history');
  assert.equal(v.status, 'complete');
  assert.equal(v.acceptance.version, 3);
  assert.notEqual(v.acceptance.reviewer, 'person:owner');
});

test('Stop everything: every active job stops at once, each with the four lists', async () => {
  const { engine, fake } = setup();
  const { b, c } = await fakes(engine, { c: { hold: true } });
  const one = await start(engine, b, c);
  const c2 = await engine.addConnection(PERSON, { kind: 'fake', label: 'Stand-in checker two', persona: 'stand-in-checker-2', fakeScript: { hold: true } });
  const two = await start(engine, b, c2);
  const r = await engine.stopAll(PERSON);
  assert.deepEqual(r.stopped.sort(), [one.id, two.id].sort());
  for (const id of r.stopped) {
    const v = engine.view(id);
    assert.equal(v.status, 'stopped');
    assert.deepEqual(Object.keys(v.brakes[0].lists), ['committed', 'reversible', 'pending', 'failed_or_unobserved']);
    // What failed (the first draft's red protected check) and what could not be observed (the held review).
    assert.deepEqual(v.brakes[0].lists.failed_or_unobserved, ['protected checks on version 1: failed',
      `review by ${id === one.id ? 'Stand-in checker' : 'Stand-in checker two'}: reply not yet seen, cost held`]);
  }
  fake.release(c.id);
  fake.release(c2.id);
  await engine.idle();
});

test('a stopped-state record names each failed or refused reply and the red check, not only the replies not yet seen', async () => {
  const { engine } = setup();
  const { b, c } = await fakes(engine, { c: { unlabeledClaim: true } });
  const v = await start(engine, b, c);
  assert.equal(v.status, 'paused');
  const refused = v.attempts.filter((a) => a.connectionId === c.id);
  assert.ok(refused.length >= 1 && refused.every((a) => a.state === 'invalid_output'));
  const stopped = await engine.stop(PERSON, v.id);
  const lists = stopped.brakes.at(-1).lists;
  assert.deepEqual(lists.failed_or_unobserved, [...refused.map(() => 'review by Stand-in checker: reply refused as invalid'), 'protected checks on version 1: failed']);
  assert.deepEqual(lists.committed, ['build by Stand-in builder (measured)']);
  const receipt = await engine.receipt(v.id);
  assert.equal(receipt.events.filter((e) => e.type === 'job.stopped').at(-1).data.lists.failed_or_unobserved, lists.failed_or_unobserved.length);
});

test('only a person consents, decides, resumes or continues; a stale revision is refused', async () => {
  const { engine } = setup();
  const { b, c, x } = await fakes(engine, { c: { unavailable: true } });
  const { job, card } = await engine.createJob(PERSON, { goal: 'g', criteria: ['Says "hello"'], builder: b.id, checker: c.id, backups: [x.id], autoContinue: false });
  await refusedWith(engine.consent('stand-in-agent-session', job.id, { cardDigest: card.digest }), 'NOT_A_PERSON');
  await refusedWith(engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: 99 }), 'STALE_REVISION');
  await refusedWith(engine.consent(PERSON, job.id, { cardDigest: 'f'.repeat(64), ...rev(engine, job.id) }), 'CONSENT_MISMATCH');
  await engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(engine, job.id) });
  await quiet(engine);
  await refusedWith(engine.consent(PERSON, job.id, { cardDigest: card.digest, ...rev(engine, job.id) }), 'CONSENT_USED');
  await refusedWith(engine.retry(PERSON, job.id, {}), 'REVISION_REQUIRED');
  await engine.idle();
  await refusedWith(engine.continueWith('stand-in-agent-session', job.id, { role: 'checker', connectionId: x.id }), 'NOT_A_PERSON');
});

// Loop resistance 1 of 4 (the product owner's order, 2026-12-01): a worker's "done" never completes work whose protected check still fails.
test('stand-in done claims on unchanged or reworded red work never complete and never refill the repair rounds', async () => {
  // Unchanged bytes: one review only; each unchanged "done" uses a repair round; then one decision with both positions.
  {
    const { engine, fake } = setup();
    const { b, c } = await fakes(engine, { b: { resubmitSame: true }, c: { noRevision: true } });
    const v = await start(engine, b, c);
    assert.equal(v.status, 'needs_decision');
    const d = openDecision(v, 'disagreement');
    assert.equal(d.positions.length, 2);
    assert.equal(v.candidates.length, 1);
    assert.equal(v.reviews.length, 1, 'no second review is spent on the same failing bytes');
    assert.equal(v.usage.repairRounds, 2);
    assert.equal(v.acceptance ?? null, null);
    assert.ok(v.checkRuns.every((r) => r.status === 'failed'));
    const r = await engine.receipt(v.id);
    assert.equal(r.failedApproaches.filter((f) => f.failure === 'identical to the current version').length, 2);
    assert.equal(r.events.filter((e) => e.type === 'candidate.identical_red').length, 2);
    const calls = fake.calls.length;
    assert.equal(calls, 4, 'build, one review, two unchanged fixes');
    await engine.idle();
    assert.equal(fake.calls.length, calls, 'nothing more is dispatched while the decision waits');
    assert.equal((await verifyReceipt(r)).ok, true);
  }
  // Reworded bytes with a new timestamp line: each is a new version, the checks stay red, the root rounds still run out.
  {
    const { engine, fake } = setup();
    const { b, c } = await fakes(engine, { b: { cosmeticFix: true }, c: { noRevision: true } });
    const v = await start(engine, b, c);
    assert.equal(v.status, 'needs_decision');
    assert.equal(openDecision(v, 'disagreement').kind, 'disagreement');
    assert.equal(v.usage.repairRounds, 2);
    assert.equal(v.acceptance ?? null, null);
    assert.ok(v.checkRuns.every((r) => r.status === 'failed'), 'no wording change turned a red check green');
    assert.equal(v.candidates.length, 3);
    assert.equal(fake.calls.length, 6, 'build, three reviews, two reworded fixes: the limit did not refill');
  }
});

// Loop resistance 4 of 4: when the limit is reached the work is kept, the real blocker is reported, nothing switches or runs.
test('at the call limit a failed attempt keeps the job, opens one limit decision naming the failure, and never switches or dispatches', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-limit-'));
  try {
    const one = setup({ store: new FileStore(dir) });
    const { b, c, x } = await fakes(one.engine, { b: { timeout: true } });
    const v = await start(one.engine, b, c, { backups: [x.id], autoContinue: true, caps: { maxCalls: 1 } });
    assert.equal(v.status, 'needs_decision');
    const cap = v.decisions.filter((d) => d.kind === 'cap' && d.status === 'open');
    assert.equal(cap.length, 1, 'exactly one decision');
    assert.equal(cap[0].lastFailure?.kind, 'uncertain', 'the decision names the real failure');
    assert.equal(v.handoffs.length, 0, 'no replacement was recorded without remaining authority');
    assert.equal(one.fake.calls.length, 1);
    assert.equal(v.candidates.length, 0);
    assert.equal(v.usage.calls, 1);
    await one.engine.idle();
    assert.equal(one.fake.calls.length, 1, 'no extra dispatch');
    const two = setup({ store: new FileStore(dir) });
    await two.engine.init();
    await two.engine.idle();
    const w = two.engine.view(v.id);
    assert.equal(two.fake.calls.length, 0, 'a restart makes no call');
    assert.equal(w.handoffs.length, 0);
    assert.equal(w.decisions.filter((d) => d.kind === 'cap' && d.status === 'open').length, 1);
    assert.equal(w.usage.calls, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
