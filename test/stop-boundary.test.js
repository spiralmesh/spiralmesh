import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/store.js';
import { PERSON, NOT_PERSON, CRITERIA, CHECKS, setup, fakes } from './job_helpers.js';

class DelayedSave extends MemoryStore {
  waits = new Map();

  hold(jobId, state) {
    const reached = Promise.withResolvers();
    const release = Promise.withResolvers();
    this.waits.set(jobId, { state, reached, release });
    return { reached: reached.promise, release: release.resolve };
  }

  async save(state) {
    for (const [id, wait] of this.waits) {
      if (state.jobs[id]?.attempts.at(-1)?.state !== wait.state) continue;
      this.waits.delete(id);
      wait.reached.resolve();
      await wait.release.promise;
      break;
    }
    await super.save(state);
  }
}

async function draft(engine, b, c) {
  return engine.createJob(PERSON, { goal: 'Write the empty search message', criteria: CRITERIA, checks: CHECKS, builder: b.id, checker: c.id });
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

for (const state of ['queued', 'sent']) {
  test('Stop during ' + state + ' persistence cancels an unsent call and refunds its reservation', async () => {
    const store = new DelayedSave();
    const { engine, fake } = setup({ store });
    const { b, c } = await fakes(engine);
    const { job, card } = await draft(engine, b, c);
    const gate = store.hold(job.id, state);
    await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
    await gate.reached;
    const stopping = engine.stop(PERSON, job.id);
    await nextTurn(); // the person verifier resolves while the send path holds the root lock
    gate.release();
    await stopping;
    await engine.idle();
    const view = engine.view(job.id);
    assert.equal(fake.calls.length, 0, 'adapter never started');
    assert.equal(view.status, 'stopped');
    assert.equal(view.attempts.length, 1);
    assert.equal(view.attempts[0].state, 'not_dispatched');
    assert.equal(view.attempts[0].costState, 'not_sent');
    assert.equal(view.attempts[0].sentAt, null);
    assert.equal(view.usage.calls, 0);
    assert.equal(view.usage.heldUsd, '0.0000');
    assert.equal(view.usage.spentUsd, '0.0000');
    assert.equal(view.usage.unknownUsd, '0.0000');
    assert.equal(view.reconciliations.length, 0);
    assert.deepEqual(view.brakes[0].lists.failed_or_unobserved, []);
    assert.equal(store.data.jobs[job.id].status, 'stopped');
    assert.equal(store.data.jobs[job.id].events.some((e) => e.type === 'attempt.sent'), false);
  });
}

test('a refused Stop during send-intent persistence does not cancel the worker', async () => {
  const store = new DelayedSave();
  const { engine, fake } = setup({ store });
  const { b, c } = await fakes(engine);
  const { job, card } = await draft(engine, b, c);
  const gate = store.hold(job.id, 'sent');
  await engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await gate.reached;
  await assert.rejects(engine.stop(NOT_PERSON, job.id), { code: 'NOT_A_PERSON' });
  gate.release();
  await engine.idle();
  assert.ok(fake.calls.some((call) => call.connectionId === b.id));
  assert.ok(store.data.jobs[job.id].events.some((e) => e.type === 'attempt.sent'));
});

for (const all of [false, true]) {
  test(all ? 'Stop all protects the second root while the first is still saving' : 'stopping one root lets an unrelated root dispatch', async () => {
    const store = new DelayedSave();
    const { engine, fake } = setup({ store });
    const first = await fakes(engine);
    const second = await fakes(engine);
    const a = await draft(engine, first.b, first.c);
    const b = await draft(engine, second.b, second.c);
    const gateA = store.hold(a.job.id, 'sent');
    const gateB = store.hold(b.job.id, 'sent');
    await engine.consent(PERSON, a.job.id, { cardDigest: a.card.digest, expectedRevision: a.job.revision });
    await gateA.reached;
    await engine.consent(PERSON, b.job.id, { cardDigest: b.card.digest, expectedRevision: b.job.revision });
    await gateB.reached;
    const stopping = all ? engine.stopAll(PERSON) : engine.stop(PERSON, a.job.id);
    await nextTurn();
    gateB.release();
    // A can only finish once this test releases it. Observe B resolving the send boundary first.
    try {
      for (let i = 0; i < 10000; i++) {
        if (engine.view(b.job.id).attempts[0].state === 'not_dispatched' || fake.calls.length) break;
        await nextTurn();
      }
      if (all) assert.equal(engine.view(b.job.id).attempts[0].state, 'not_dispatched');
      else assert.ok(fake.calls.some((call) => call.connectionId === second.b.id));
    } finally {
      gateA.release();
      await stopping;
      await engine.idle();
    }
    assert.equal(fake.calls.some((call) => call.connectionId === first.b.id), false);
    if (all) {
      assert.equal(fake.calls.length, 0);
      assert.equal(engine.view(b.job.id).status, 'stopped');
      assert.equal(engine.view(b.job.id).usage.calls, 0);
    }
  });
}
