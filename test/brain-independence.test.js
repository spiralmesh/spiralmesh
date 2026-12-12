// SPIRALMESH Beta 1, candidate 4, item 3 (KIPP's isolated guard design, 9a36b227): every guard that keeps a check
// independent of the work under that check has a test of its own, named after the guard. The guards are in
// src/brain-work.js (takeoverPlan, groupMovePlan, keepCheckIndependent, the Start again refusal and the finish rule in
// unreviewed) and in src/brain-plan.js (planProblems). The drill group c4_ind mutates one guard at a time and expects
// exactly the test named after that guard to fail.
//
// No test here starts the runner, makes an HTTP call, sets a timer or sleeps. Each drives the Shared Brain store
// directly, in its own temporary folder, and asserts task ids and codes only. A stall enters through work.ended, the call
// the runner makes when no Claude Code window opens a task in time or a Codex run ends without a result
// (src/brain-runner.js).
//
// IND-3 and IND-4 cannot reach their guard through product calls alone: the guards that run earlier always leave an
// independent checker. Each adds one 'task-taken-over' event to the store directly, chained like every other event (the
// intrude pattern of test/brain-integrity.test.js), and that event gives the task to the backup its approved plan names.
// The integrity check stays ok, so only the guard under test can hold. Both restate a known limit: a consistent forged
// event passes the local check (test/brain-integrity.test.js, "the limit, stated").
//
// IND-A tests fix (a): the plan and the approval receipt show when a check's backup checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical, openBrain } from '../src/brain.js';
import { WORK_ROUTES } from '../src/brain-work.js';
import { backupOnlyIfWorkMoves } from '../src/brain-plan.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const ASK = 'Write a short guide to brewing green tea';

// The task shapes of the design. W: Claude Code writes the guide, with Codex as backup. C: Codex checks the guide, with
// Claude Code as backup. W2: a second piece of work like W. C2: Codex checks both pieces of work, with no backup.
const W = { id: 'T1', role: 'work', ai: 'claude', backup: 'codex', title: 'Write the guide', reason: 'Claude Code writes the guide.',
  checks: ['The guide names the water temperature', 'The guide names the steeping time'] };
const C = { id: 'T2', role: 'check', ai: 'codex', backup: 'claude', reviews: ['T1'], title: 'Check the guide against the ask',
  reason: 'Codex checks the guide that Claude Code wrote.', checks: ['Every check of task 1 is marked pass or fail'] };
const W2 = { id: 'T2', role: 'work', ai: 'claude', backup: 'codex', title: 'Write the shopping list', reason: 'Claude Code writes the list.',
  checks: ['The list names the tea and the kettle'] };
const C2 = { id: 'T3', role: 'check', ai: 'codex', reviews: ['T1', 'T2'], title: 'Check the guide and the list against the ask',
  reason: 'Codex checks the work that Claude Code did.', checks: ['Every check of tasks 1 and 2 is marked pass or fail'] };
const noBackup = ({ backup, ...rest }) => rest;

const passAll = card => card.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));

// A store in its own temporary folder, holding the owner's plan: the starter plan for ASK, replaced by these tasks in
// revision 2 under the goal the owner's screen shows, then approved with the one approval (or left as a draft).
function planned(t, tasks, { approve = true } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-independence-'));
  const brain = openBrain(dataDir);
  t.after(() => {
    try { brain.close(); } catch { /* closed already */ }
    rmSync(dataDir, { recursive: true, force: true });
  });
  const made = brain.createProject({ ask: ASK }, 'owner');
  const id = made.project.id;
  const goal = brain.view().goal;
  const revised = brain.revisePlan(id, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256, tasks, leftOut: [], unchecked: [] }, 'owner');
  assert.equal(revised.plan.revision, 2);
  if (approve) brain.approvePlan(id, { revision: 2, sha256: revised.plan.sha256 }, 'owner');
  return { dataDir, brain, work: brain.work, id, revised };
}

// The first ready task, handed to the AI that has the task now: a Claude Code window by the hand-off id, a Codex run by
// the hand-off id and its token.
function handOut(work) {
  const task = work.readyTasks()[0];
  assert.ok(task, 'No task is ready.');
  const tokenHash = sha(randomBytes(32).toString('hex'));
  const d = work.reserve(task, task.ai === 'codex' ? { route: WORK_ROUTES.codex, tokenHash } : { route: WORK_ROUTES.claude });
  return { task, d, auth: task.ai === 'codex' ? { dispatch: d.id, tokenHash } : { dispatch: d.id } };
}

// The AI that has the first ready task opens the task and saves a result. A check passes every verdict.
function does(work, text) {
  const { task, auth } = handOut(work);
  const card = work.open(task.ai, auth);
  work.save(task.ai, auth, { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) });
  return task.task;
}

// The first ready task is handed out and stalls, through the call the runner makes.
function stalls(work, reason) {
  const { task, d } = handOut(work);
  assert.equal(work.ended(d.id, reason), true);
  return task.task;
}

// Another program writing to brain.sqlite directly (test/brain-integrity.test.js).
function intrude(dataDir, change) {
  const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  try { change(db); } finally { db.close(); }
}

// One 'task-taken-over' event at the head of the hash chain: the next seq, the head's digest as prev, and the digest
// that src/brain.js append() computes for every event.
function forgeTakeover(dataDir, project, body) {
  intrude(dataDir, db => {
    const head = db.prepare('SELECT seq, sha256 FROM events ORDER BY seq DESC LIMIT 1').get();
    const event = { seq: head.seq + 1, at: new Date().toISOString(), actor: 'spiralmesh', kind: 'task-taken-over', project, body };
    db.prepare('INSERT INTO events (seq, at, actor, kind, project, body, prev, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(event.seq, event.at, event.actor, event.kind, project, canonical(body), head.sha256, sha(head.sha256 + '\n' + canonical(event)));
  });
}

test('IND-C author change: the work moves on a stall and its check goes to a different AI', t => {
  const { brain, work, id } = planned(t, [W, C]);
  assert.equal(stalls(work, 'CLAUDE_WINDOW_NOT_OPEN'), 'T1');
  assert.equal(does(work, 'The guide: water at 80 C, two minutes.'), 'T1');
  assert.deepEqual(brain.project(id).work.takeovers.map(item => [item.task, item.reason]), [['T1', 'CLAUDE_WINDOW_NOT_OPEN'], ['T2', 'INDEPENDENCE']],
    'when Codex did the work, its check moved to Claude Code');
  assert.equal(does(work, 'Review: both checks of task 1 hold.'), 'T2');
  const view = brain.project(id);
  assert.deepEqual(view.work.takeovers.map(item => [item.task, item.from, item.to, item.reason, item.stalled]),
    [['T1', 'claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN', 'T1'], ['T2', 'codex', 'claude', 'INDEPENDENCE', null]]);
  assert.deepEqual([view.project.status, view.work.state], ['finished', 'finished']);
  const steps = brain.workReceipt(id).steps.map(step => [step.task, step.ai]);
  assert.deepEqual(steps, [['T1', 'codex'], ['T2', 'claude']]);
  assert.notEqual(steps[1][1], steps[0][1], 'the check was saved by a different AI than the work under that check');
  assert.equal(brain.integrity(id).ok, true);
});

test('IND-A fix (a): a check whose backup wrote its work names that backup only if the work moves', t => {
  const { brain, id, revised } = planned(t, [W, C], { approve: false });
  assert.deepEqual(brain.project(id).plan.onlyIfWorkMoves, ['T2']);
  const approved = brain.approvePlan(id, { revision: 2, sha256: revised.plan.sha256 }, 'owner');
  assert.deepEqual(approved.receipt.backups, [{ task: 1, ai: 'claude', backup: 'codex' }, { task: 2, ai: 'codex', backup: 'claude',
    onlyIfWorkMovesTo: 'codex', when: 'Claude Code checks only if the work this task checks moves to Codex first, so work is never checked by the AI that did it.' }]);
  assert.equal(backupOnlyIfWorkMoves({ tasks: [W, C] }, W), false, 'a work task');
  assert.equal(backupOnlyIfWorkMoves({ tasks: [W, noBackup(C)] }, noBackup(C)), false, 'a check with no backup');
  const selfCheck = { ...C, ai: 'claude', backup: 'codex' };
  assert.equal(backupOnlyIfWorkMoves({ tasks: [W, selfCheck] }, selfCheck), false, 'a check whose backup did not do the work');
});

test('IND-1a takeoverPlan check branch: a stalled check never goes to a backup that wrote its work', t => {
  const { brain, work, id } = planned(t, [W, C]);
  assert.equal(does(work, 'The guide: water at 80 C, two minutes.'), 'T1');
  assert.equal(stalls(work, 'CODEX_ENDED_WITHOUT_SAVING'), 'T2');
  const view = brain.project(id);
  const check = view.work.tasks.find(item => item.id === 'T2');
  assert.deepEqual([check.state, check.reason, check.ai, check.takeover],
    ['interrupted', 'CODEX_ENDED_WITHOUT_SAVING', 'codex', { ok: false, code: 'BACKUP_WROTE_THE_WORK' }]);
  assert.deepEqual(view.work.takeovers, []);
  assert.deepEqual(work.readyTasks(), []);
});

test('IND-1b takeoverPlan work branch: a stalled task stays when its check would lose its independent checker', t => {
  const { brain, work, id } = planned(t, [W, noBackup(C)]);
  assert.equal(stalls(work, 'CLAUDE_WINDOW_NOT_OPEN'), 'T1');
  const view = brain.project(id);
  const task = view.work.tasks.find(item => item.id === 'T1');
  assert.deepEqual([task.state, task.reason, task.ai, task.takeover],
    ['interrupted', 'CLAUDE_WINDOW_NOT_OPEN', 'claude', { ok: false, code: 'NO_INDEPENDENT_CHECKER' }]);
  assert.deepEqual(view.work.takeovers, []);
  assert.deepEqual(work.readyTasks(), []);
});

test('IND-2 groupMovePlan: the group move is refused when the shared check would lose its independent checker', t => {
  const { brain, work, id } = planned(t, [W, W2, C2]);
  assert.equal(stalls(work, 'CLAUDE_WINDOW_NOT_OPEN'), 'T1');
  const task = brain.project(id).work.tasks.find(item => item.id === 'T1');
  assert.deepEqual([task.state, task.takeover, task.groupMove],
    ['interrupted', { ok: false, code: 'CHECK_WOULD_MIX' }, { ok: false, code: 'NO_INDEPENDENT_CHECKER' }]);
  assert.throws(() => brain.moveWorkGroup(id, { task: 'T1', attempt: 1 }, 'owner'), { code: 'WORK_GROUP_MOVE_REFUSED' });
  const view = brain.project(id);
  assert.deepEqual(view.work.takeovers, []);
  assert.deepEqual(view.decisions.map(item => item.kind), ['plan-approved'], 'no work-group-moved decision');
});

test('IND-3 keepCheckIndependent: a check whose AI wrote the work, with no other AI, is blocked and Start again is refused', t => {
  const { dataDir, brain, work, id } = planned(t, [W, noBackup(C)]);
  // A stall cannot move task 1 in this plan (IND-1b), so the fixture records the move directly: task 1 to Codex, the
  // backup the plan names for task 1.
  forgeTakeover(dataDir, id, { task: 'T1', attempt: 1, from: 'claude', to: 'codex', reason: 'CLAUDE_WINDOW_NOT_OPEN', stalled: 'T1' });
  assert.equal(brain.integrity(id).ok, true, 'the added takeover passes the integrity check');
  assert.equal(does(work, 'The guide: water at 80 C, two minutes.'), 'T1');
  assert.equal(brain.integrity(id).ok, true);
  assert.deepEqual(brain.project(id).work.tasks.map(task => [task.id, task.ai, task.state, task.reason]),
    [['T1', 'codex', 'done', ''], ['T2', 'codex', 'blocked', 'NO_INDEPENDENT_CHECKER']]);
  assert.deepEqual(work.readyTasks(), []);
  assert.throws(() => brain.retryWork(id, { task: 'T2', attempt: 1 }, 'owner'), { code: 'WORK_CHECK_NOT_INDEPENDENT' });
  assert.equal(brain.view().projects.find(row => row.id === id).needsYou, true);
});

test('IND-4 unreviewed: a check saved by the author of its work certifies nothing', t => {
  const { dataDir, brain, work, id } = planned(t, [W, C]);
  assert.equal(does(work, 'The guide: water at 80 C, two minutes.'), 'T1');
  // A stall cannot move the check to Claude Code, who wrote task 1 (IND-1a), so the fixture records the move directly:
  // task 2 to Claude Code, the backup the plan names for task 2.
  forgeTakeover(dataDir, id, { task: 'T2', attempt: 1, from: 'codex', to: 'claude', reason: 'CODEX_ENDED_WITHOUT_SAVING', stalled: 'T2' });
  assert.equal(brain.integrity(id).ok, true, 'the added takeover passes the integrity check');
  const { task, auth } = handOut(work);
  assert.deepEqual([task.task, task.ai], ['T2', 'claude']);
  const card = work.open('claude', auth);
  assert.throws(() => work.save('claude', auth, { delivery: card.delivery, text: 'Review: both checks of task 1 hold.', verdicts: passAll(card) }),
    { code: 'WORK_FINISH_UNREVIEWED' });
  assert.equal(brain.integrity(id).ok, true);
  const view = brain.project(id);
  assert.deepEqual([view.project.status, view.work.state], ['working', 'working'], 'the work is not finished');
  assert.throws(() => brain.workReceipt(id), { code: 'RECEIPT_NOT_FOUND' });
  assert.deepEqual(view.work.tasks.find(item => item.id === 'T2').files, [], 'task 2 has no saved file');
});

test('IND-5 planProblems: a check by the author of its work blocks the approval', t => {
  const selfCheck = { ...C, ai: 'claude', backup: 'codex', reason: 'Claude Code checks the guide that Claude Code wrote.' };
  const { brain, id, revised } = planned(t, [W, selfCheck], { approve: false });
  assert.deepEqual(revised.plan.problems.map(problem => [problem.code, problem.task]), [['SELF_CHECK', 'T2'], ['UNCHECKED_WORK', 'T1']]);
  assert.throws(() => brain.approvePlan(id, { revision: 2, sha256: revised.plan.sha256 }, 'owner'), { code: 'PLAN_HAS_PROBLEMS' });
  assert.equal(brain.project(id).work, null);
});

// The independent review of this file (2026-12-11): in IND-5 the plan also has UNCHECKED_WORK, which blocks the approval
// by itself. Here the work has an independent check (Codex), so the self-check is the plan's only problem, and the
// approval is refused for it alone.
test('IND-5b planProblems: a plan whose only problem is a self-check cannot be approved', t => {
  const again = { ...C, id: 'T3', ai: 'claude', backup: 'codex', title: 'Check the guide a second time',
    reason: 'Claude Code checks the guide that Claude Code wrote.' };
  const { brain, id, revised } = planned(t, [W, C, again], { approve: false });
  assert.deepEqual(revised.plan.problems.map(problem => [problem.code, problem.task]), [['SELF_CHECK', 'T3']]);
  assert.throws(() => brain.approvePlan(id, { revision: 2, sha256: revised.plan.sha256 }, 'owner'), { code: 'PLAN_HAS_PROBLEMS' });
  assert.equal(brain.project(id).work, null);
});
