import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeWorker } from '../src/adapters/fake.js';
import { digest } from '../src/canon.js';
import { verifyReceipt } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { fakes, openDecision, setup, start } from './job_helpers.js';

for (const [limit, minutes, decision] of [['consent', 60, 'renew'], ['job deadline', 5, 'cap']]) {
  test(limit + ' at the final persistence boundary refunds the unsent call', async () => {
    const store = new MemoryStore();
    const { engine, fake, advance } = setup({ store });
    const save = store.save.bind(store);
    let expired = false;
    store.save = async state => {
      await save(state);
      if (!expired && Object.values(state.jobs).some(j => j.events.at(-1)?.type === 'attempt.dispatch_intent')) {
        expired = true;
        advance(minutes * 60_000);
      }
    };
    const { b, c } = await fakes(engine);
    const job = await start(engine, b, c, { grantHours: 1, caps: { maxMinutes: decision === 'renew' ? 120 : minutes } });
    assert.equal(expired, true);
    assert.equal(fake.calls.length, 0);
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].state, 'not_dispatched');
    assert.equal(job.attempts[0].sentAt, null);
    assert.equal(job.attempts[0].costState, 'not_sent');
    assert.equal(job.usage.calls, 0);
    assert.equal(job.usage.spentUsd, '0.0000');
    assert.equal(job.usage.heldUsd, '0.0000');
    assert.equal(job.usage.unknownUsd, '0.0000');
    assert.ok(openDecision(job, decision));
    assert.ok(store.data.jobs[job.id].events.every(e => e.type !== 'attempt.sent'));
  });
}

async function reviewed(reportedAuthor, reportedChecker) {
  const worker = createFakeWorker();
  const { engine } = setup({ workers: { fake: {
    async call(args) {
      const reply = await worker.call(args);
      return { ...reply, model: args.connection.model === 'stand-in-builder' ? reportedAuthor : reportedChecker };
    },
  } } });
  const { b, c } = await fakes(engine, { b: { draftPerfect: true } });
  const job = await start(engine, b, c);
  return { job, receipt: await engine.receipt(job.id), checkpoint: engine.checkpoint(job.id) };
}

for (const [label, author, reviewer] of [
  ['same reported model', 'shared-model', 'shared-model'],
  ['same canonical model', 'openai/shared-model-2025-04-14', 'SHARED-MODEL'],
  ['unknown author', null, 'reviewer'],
  ['unknown reviewer', 'author', null],
  ['unknown model placeholder', 'unknown', 'reviewer'],
]) {
  test(label + ' with distinct configured aliases cannot earn independent review', async () => {
    const { job, receipt, checkpoint } = await reviewed(author, reviewer);
    assert.equal(job.status, 'needs_decision');
    assert.equal(job.acceptance, null);
    assert.ok(openDecision(job, 'no_independent_check'));
    assert.equal(receipt.reviews.at(-1).countsAsIndependent, false);
    assert.equal((await verifyReceipt(receipt, checkpoint)).ok, true);
  });
}

test('distinct observed models and their exact attempts are bound to the accepted version and the checkpoint', async () => {
  const { job, receipt, checkpoint } = await reviewed('actual-author', 'actual-checker');
  assert.equal(job.status, 'complete');
  const a = receipt.acceptance;
  assert.equal(a.authorModel, 'actual-author');
  assert.equal(a.reviewerModel, 'actual-checker');
  assert.equal(a.identity.authorConfiguredModel, 'stand-in-builder');
  assert.equal(a.identity.reviewerConfiguredModel, 'stand-in-checker');
  assert.equal(a.identity.authorAttemptId, receipt.candidates.at(-1).attemptId);
  assert.equal(a.identity.reviewerAttemptId, receipt.reviews.at(-1).attemptId);
  assert.equal((await verifyReceipt(receipt, checkpoint)).ok, true);
  const { payloadDigest, ...body } = structuredClone(receipt);
  body.attempts.find(at => at.id === a.identity.reviewerAttemptId).model = 'actual-author';
  assert.equal((await verifyReceipt({ ...body, payloadDigest: await digest(body) }, checkpoint)).reason, 'REVIEW_IDENTITY');
});
