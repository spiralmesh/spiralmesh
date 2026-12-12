// Codex's integrated review checkpoint: the manual and terminal routes refuse a recovery trial before
// any write (test/recovery-trial-budget.test.js), and that refusal must not reach an ordinary manual job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSON, setup, fakes, start, quiet } from './job_helpers.js';

test('an ordinary manual job keeps its manual prompt and callback: the reply settles the waiting step', async () => {
  const { engine } = setup();
  const m = await engine.addConnection(PERSON, { kind: 'manual', label: 'Pasted AI' });
  const { c } = await fakes(engine);
  const v = await start(engine, m, c);
  const at = engine.state.jobs[v.id].attempts.at(-1);
  assert.deepEqual([engine.state.jobs[v.id].recoveryTrial, at.state], [undefined, 'sent']);
  const p = await engine.manualPrompt(PERSON, v.id, at.id);
  assert.deepEqual(p.callback, { jobId: v.id, attemptId: at.id, epoch: at.epoch, token: at.callbackToken });
  const ack = p.text.match(/must be exactly: ([0-9a-f]{16})/)[1];
  const reply = { ack, candidate: '# Help\n- No projects match\n- Show all projects', notes: 'sent through the callback', claims: [] };
  assert.deepEqual(await engine.callback({ ...p.callback, text: JSON.stringify(reply) }), { applied: 'executed' });
  await quiet(engine);
  const after = engine.view(v.id);
  assert.equal(after.attempts.find((a) => a.id === at.id).state, 'executed');
  assert.ok(after.candidates.some((cand) => cand.attemptId === at.id), 'the callback reply became the step\'s candidate');
});

test('an ordinary manual job still refuses a stale epoch and records the rejection, as before', async () => {
  const { engine } = setup();
  const m = await engine.addConnection(PERSON, { kind: 'manual', label: 'Pasted AI' });
  const { c } = await fakes(engine);
  const v = await start(engine, m, c);
  const at = engine.state.jobs[v.id].attempts.at(-1);
  const events = engine.state.jobs[v.id].events.length;
  await assert.rejects(engine.callback({ jobId: v.id, attemptId: at.id, epoch: at.epoch + 1, token: at.callbackToken, text: '{}' }), { code: 'STALE_RESULT' });
  const recorded = engine.state.jobs[v.id].events.slice(events);
  assert.deepEqual(recorded.map((e) => [e.type, e.data.reason]), [['callback.rejected', 'old epoch']]);
  assert.equal(engine.state.jobs[v.id].attempts.at(-1).state, 'sent');
});
