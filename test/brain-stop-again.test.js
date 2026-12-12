// Security review F21 (THE_BRIDGE's hardening directive of 2026-12-08): Stop this work, then Start again, while a task
// waits for the owner after failing its check twice. Stop used to reset that task; Start again then handed it out at the
// same try, where a saved result already exists, so no save could succeed and each attempt spent plan usage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBrain } from '../src/brain.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const verdictsOf = (delivery, passed) => delivery.save.verdicts.map(v => ({ task: v.task, check: v.check, passed, ...(passed ? {} : { note: 'Not met.' }) }));

test('Stop then Start again keeps a task that failed its check twice waiting for the owner; Send back then runs it and its check again, and the work finishes', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-stop-again-'));
  const brain = openBrain(dataDir);
  t.after(() => { try { brain.close(); } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }); });
  const made = brain.createProject({ ask: 'Write a short guide to brewing green tea' }, 'owner');
  const id = made.project.id;
  brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  const work = brain.work;
  let n = 0;
  // Each AI does its next task: Claude Code writes, Codex checks with its own one-run value.
  const claude = text => {
    const d = work.reserve(work.readyTasks()[0], { route: 'claude-session' });
    const card = work.open('claude', { dispatch: d.id });
    work.save('claude', { dispatch: d.id }, { delivery: card.delivery, text });
    return card;
  };
  const codex = (text, passed) => {
    const tokenHash = sha('run ' + ++n);
    const d = work.reserve(work.readyTasks()[0], { route: 'codex-exec', tokenHash });
    const card = work.open('codex', { dispatch: d.id, tokenHash });
    work.save('codex', { dispatch: d.id, tokenHash }, { delivery: card.delivery, text, verdicts: verdictsOf(card, passed) });
    return card;
  };
  const task = taskId => brain.project(id).work.tasks.find(item => item.id === taskId);
  claude('Brief: steep the leaves at 80 C for two minutes.');
  codex('The brief holds.', true);
  claude('The guide, try 1.');
  codex('Review 1: it fails.', false);
  claude('The guide, try 2.');
  codex('Review 2: it fails.', false);
  assert.deepEqual([task('T3').state, task('T3').reason, task('T3').attempt], ['blocked', 'CHECK_FAILED:T4', 2]);

  // He stops the work and starts it again: the task still waits for him, at the same try, with its reason.
  brain.stopWork(id, {}, 'owner');
  assert.deepEqual([brain.project(id).project.status, task('T3').state, task('T3').reason], ['stopped', 'blocked', 'CHECK_FAILED:T4']);
  const goal = brain.view().goal;
  brain.resumeWork(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  assert.deepEqual([brain.project(id).project.status, task('T3').state, task('T3').reason, task('T3').attempt], ['working', 'blocked', 'CHECK_FAILED:T4', 2]);
  assert.deepEqual(work.readyTasks(), [], 'nothing is handed out at a try that already has a saved result');

  // His Send back raises the try; the third result saves, the check runs again and passes, and the work finishes.
  brain.retryWork(id, { task: 'T3', attempt: 2 }, 'owner');
  const third = claude('The guide, try 3.');
  assert.deepEqual([third.task.id, third.task.attempt], ['T3', 3]);
  const recheck = codex('Review 3: it holds.', true);
  assert.equal(recheck.task.id, 'T4');
  const done = brain.project(id);
  assert.equal(done.project.status, 'finished');
  assert.deepEqual([task('T3').state, task('T3').attempt, task('T4').state], ['done', 3, 'done']);
  assert.deepEqual(brain.workReceipt(id).steps.filter(step => step.task === 'T3').map(step => step.attempt), [1, 2, 3], 'each try is in the receipt');
  assert.equal(done.integrity.ok, true);
});

// The narrow rule above must stay narrow: a task blocked because its hand-off could not start has no saved result at its
// try, so Stop and Start again restart it, as before.
test('Stop then Start again still restarts a task that was blocked for another reason', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-stop-again-'));
  const brain = openBrain(dataDir);
  t.after(() => { try { brain.close(); } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }); });
  const made = brain.createProject({ ask: 'Write a short guide to brewing green tea' }, 'owner');
  const id = made.project.id;
  brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  const work = brain.work;
  const task = () => brain.project(id).work.tasks[0];
  assert.equal(work.block(work.readyTasks()[0], 'CURRENT_PROJECT_UNAVAILABLE'), true);
  assert.deepEqual([task().state, task().reason], ['blocked', 'CURRENT_PROJECT_UNAVAILABLE']);
  brain.stopWork(id, {}, 'owner');
  assert.deepEqual([task().state, task().reason], ['stopped', 'OWNER_STOPPED']);
  const goal = brain.view().goal;
  brain.resumeWork(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  assert.deepEqual(work.readyTasks().map(item => [item.task, item.attempt]), [['T1', 1]], 'it is handed out again');
});
