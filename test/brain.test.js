// Beta 1, Slice 1 (Open, Ask, Plan): the Shared Brain store (src/brain.js), its starter planner (src/brain-plan.js) and
// its routes. No AI runs anywhere in these tests; nothing in Slice 1 starts one. The three cases from Codex's review of
// 711638e (mailbox 9d490d22) are reproduced here as he described them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROSTER, askItems, assignable, planProblems, starterPlan, validatePlan } from '../src/brain-plan.js';
import { PINNED_GOAL, canonical, openBrain } from '../src/brain.js';
import { createApp } from '../src/server.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const refusal = code => error => error.code === code;
const shape = plan => plan.tasks.map(task => `${task.role}:${task.ai}`);
const unproblematic = ask => { const plan = validatePlan(starterPlan(ask), askItems(ask)); assert.deepEqual(planProblems(plan, askItems(ask)), []); return plan; };
const shownOf = brain => { const goal = brain.view().goal; return { goalVersion: goal.version, goalSha256: goal.sha256 }; };
const editable = plan => ({ tasks: plan.tasks.map(task => ({ ...task, checks: [...task.checks] })), leftOut: [...plan.leftOut], unchecked: [...plan.unchecked] });

test('the starter planner: a brief and its check, the work, and every piece of work checked by a different AI', () => {
  assert.deepEqual(shape(unproblematic('Build a small website for my bakery with an order form')),
    ['brief:claude', 'check:codex', 'work:codex', 'check:claude']);
  assert.deepEqual(shape(unproblematic('Write a thank-you letter to our volunteers')),
    ['brief:claude', 'check:codex', 'work:claude', 'check:codex']);
  assert.deepEqual(shape(unproblematic('Sort out the garden plans')), ['brief:claude', 'check:codex', 'work:claude', 'check:codex']);
  const listed = unproblematic('Things to do:\n- write the launch email\n- build the signup script\n- compare three mail services');
  assert.deepEqual(shape(listed), ['brief:claude', 'check:codex', 'work:claude', 'work:codex', 'work:claude', 'check:codex', 'check:claude']);
  assert.deepEqual(listed.tasks.filter(task => task.role === 'work').map(task => task.covers), [[1], [2], [3]]);
  assert.deepEqual(listed.tasks[5].reviews, ['T3', 'T5']);
  assert.deepEqual(listed.tasks[6].reviews, ['T4']);
  assert.equal(assignable('ember'), false, 'Ember takes work only on her own yes');
  assert.ok(ROSTER.every(ai => Object.isFrozen(ai)));
});

test("Codex's case 2: a website and a written guide never have Claude checking its own guide", () => {
  const plan = unproblematic('Build a website for the club and write a guide for new members');
  assert.deepEqual(shape(plan), ['brief:claude', 'check:codex', 'work:codex', 'work:claude', 'check:claude', 'check:codex']);
  for (const work of plan.tasks.filter(task => task.role !== 'check')) {
    const checkers = plan.tasks.filter(task => task.role === 'check' && task.reviews.includes(work.id));
    assert.ok(checkers.length && checkers.every(check => check.ai !== work.ai), work.title);
  }
  // An owner edit that hands the guide's check back to its author is stored, shown as a problem, and cannot be approved.
  // Changing who does a task moves its backup too; a backup equal to the task's own AI is refused as malformed.
  const stale = editable(plan);
  stale.tasks[5].ai = 'claude';
  assert.throws(() => validatePlan(stale, []), { code: 'PLAN_TASK_BACKUP' });
  const edited = editable(plan);
  edited.tasks[5].ai = 'claude';
  edited.tasks[5].backup = 'codex';
  const problems = planProblems(validatePlan(edited, []), []);
  assert.deepEqual(problems.map(problem => problem.code), ['SELF_CHECK', 'UNCHECKED_WORK']);
  assert.equal(problems[0].text, "Task 6 has Claude Code checking Claude Code's own work in task 4.");
});

test("Codex's case 3: a nine-line ask keeps its ninth line, and leaving a line out is the owner's visible choice", () => {
  const ask = ['Write these sections:', ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `- write section ${n} of the handbook`),
    '- Include the emergency contact card'].join('\n');
  const items = askItems(ask);
  assert.equal(items.length, 9);
  const plan = unproblematic(ask);
  const covered = plan.tasks.flatMap(task => task.covers ?? []).sort((a, b) => a - b);
  assert.deepEqual(covered, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(plan.tasks.some(task => task.covers?.includes(9) && task.checks.some(check => check.includes('emergency contact card'))));
  assert.equal(plan.tasks.length, 11, 'one shared task for lines 1 and 2, then one task per line');
  // Removing the task the way the screen does: its id also leaves every check that named it.
  const dropped = editable(plan);
  const gone = dropped.tasks.find(task => task.covers?.includes(9)).id;
  dropped.tasks = dropped.tasks.filter(task => task.id !== gone);
  for (const task of dropped.tasks) if (task.reviews) task.reviews = task.reviews.filter(id => id !== gone);
  const problems = planProblems(validatePlan(dropped, items), items);
  assert.deepEqual(problems.map(problem => [problem.code, problem.line]), [['ASK_LINE_MISSING', 9]]);
  assert.match(problems[0].text, /^Line 9 of your ask is not in the plan: Include the emergency contact card$/);
  dropped.leftOut = [9];
  assert.deepEqual(planProblems(validatePlan(dropped, items), items), []);
});

test('the shape check refuses a malformed plan before anything is stored', () => {
  const plan = editable(starterPlan('Build it'));
  const bad = change => { const copy = editable(plan); change(copy); return () => validatePlan(copy, []); };
  assert.doesNotThrow(bad(() => {}));
  assert.throws(bad(copy => { copy.tasks = []; }), refusal('PLAN_TASKS_1_TO_12'));
  assert.throws(bad(copy => { copy.tasks[1].id = 'T1'; }), refusal('PLAN_TASK_ID'));
  assert.throws(bad(copy => { copy.tasks[0].role = 'boss'; }), refusal('PLAN_TASK_ROLE'));
  assert.throws(bad(copy => { copy.tasks[2].ai = 'ember'; }), refusal('PLAN_TASK_AI_UNAVAILABLE'));
  assert.throws(bad(copy => { copy.tasks[2].checks = []; }), refusal('PLAN_TASK_CHECKS'));
  assert.throws(bad(copy => { copy.tasks[2].checks = ['two\nlines']; }), refusal('PLAN_TASK_CHECKS'));
  assert.throws(bad(copy => { copy.tasks[0].actor = 'owner'; }), refusal('PLAN_TASK_UNKNOWN_FIELD'));
  assert.throws(bad(copy => { copy.tasks[2].reviews = ['T1']; }), refusal('PLAN_TASK_REVIEWS'));
  assert.throws(bad(copy => { copy.tasks[1].reviews = ['T9']; }), refusal('PLAN_TASK_REVIEWS'));
  assert.throws(bad(copy => { copy.tasks[2].covers = [1]; }), refusal('PLAN_TASK_COVERS'));
  assert.throws(bad(copy => { copy.leftOut = [1]; }), refusal('PLAN_LEFT_OUT'));
  assert.throws(bad(copy => { copy.unchecked = ['T2']; }), refusal('PLAN_UNCHECKED'));
  assert.throws(() => validatePlan({ ...plan, goal: { version: 9 } }, []), refusal('PLAN_INVALID'));
});

test("Codex's case 1: a plan made under a replaced goal is refused until the owner confirms it under the current goal", () => {
  const brain = openBrain(null);
  try {
    const opened = brain.createProject({ ask: 'Build a website for the bakery' }, 'owner');
    const id = opened.project.id;
    assert.deepEqual(opened.plan.goal, { version: 1, sha256: sha(PINNED_GOAL) });
    const corrected = 'Printed materials only for the bakery this month, no website.';
    brain.setGoal({ text: corrected, baseVersion: 1 }, 'owner');
    const stale = brain.project(id);
    assert.equal(stale.plan.goalCurrent, false);
    assert.throws(() => brain.approvePlan(id, { revision: 1, sha256: opened.plan.sha256 }, 'owner'), refusal('GOAL_CHANGED_RECONCILE'));
    assert.throws(() => brain.reconcilePlan(id, { baseRevision: 1, ...shownOf(brain) }, 'spiralmesh'), refusal('OWNER_ONLY'));
    const confirmed = brain.reconcilePlan(id, { baseRevision: 1, ...shownOf(brain) }, 'owner');
    assert.equal(confirmed.plan.revision, 2);
    assert.equal(confirmed.plan.source, 'owner-reconcile');
    assert.deepEqual(confirmed.plan.goal, { version: 2, sha256: sha(corrected) });
    assert.deepEqual(confirmed.plan.tasks, opened.plan.tasks);
    assert.throws(() => brain.reconcilePlan(id, { baseRevision: 2, ...shownOf(brain) }, 'owner'), refusal('PLAN_UNCHANGED'));
    const approved = brain.approvePlan(id, { revision: 2, sha256: confirmed.plan.sha256 }, 'owner');
    // Slice 2: the approval receipt names the payers and that the approval starts the plan's tasks (format 3).
    assert.equal(approved.receipt.format, 'spiralmesh-brain-receipt/3');
    assert.deepEqual(approved.receipt.goal, { version: 2, sha256: sha(corrected) });
    assert.equal(approved.decisions[0].text, 'You approved plan revision 2 (4 tasks) under goal version 2.');
  } finally { brain.close(); }
});

test('ask, change and one approval: the owner decides, open problems block approval, and every write is logged', () => {
  const brain = openBrain(null);
  try {
    const start = brain.view();
    assert.equal(start.goal.text, PINNED_GOAL);
    assert.equal(start.goal.version, 1);
    assert.equal(start.goal.actor, 'spiralmesh');

    assert.throws(() => brain.createProject({ ask: 'Build it' }, 'spiralmesh'), refusal('OWNER_ONLY'));
    assert.throws(() => brain.createProject({ ask: 'Build it', actor: 'owner' }, 'owner'), refusal('ASK_INVALID'));
    const opened = brain.createProject({ ask: 'Build a page that lists my books' }, 'owner');
    const id = opened.project.id;
    assert.match(id, /^P-[a-f0-9]{8}$/);
    assert.equal(opened.plan.source, 'spiralmesh-starter');
    assert.equal(opened.plan.actor, 'spiralmesh');
    assert.equal(opened.plan.sha256, sha(canonical({ tasks: opened.plan.tasks, leftOut: [], unchecked: [], goal: opened.plan.goal })));
    assert.deepEqual(opened.plan.problems, []);

    // The owner removes the check of Codex's build: stored, shown as a problem, approval refused.
    const plan = editable(opened.plan);
    plan.tasks = plan.tasks.filter(task => task.id !== 'T4');
    assert.throws(() => brain.revisePlan(id, { baseRevision: 0, ...plan, ...shownOf(brain) }, 'owner'), refusal('PLAN_CHANGED_REOPEN'));
    assert.throws(() => brain.revisePlan(id, { baseRevision: 1, ...plan, ...shownOf(brain) }, 'spiralmesh'), refusal('OWNER_ONLY'));
    assert.throws(() => brain.revisePlan(id, { baseRevision: 1, ...plan }, 'owner'), refusal('PLAN_INVALID'), 'the goal the screen showed is required');
    const changed = brain.revisePlan(id, { baseRevision: 1, ...plan, ...shownOf(brain) }, 'owner');
    assert.equal(changed.plan.revision, 2);
    assert.deepEqual(changed.plan.problems.map(problem => problem.code), ['UNCHECKED_WORK']);
    assert.throws(() => brain.approvePlan(id, { revision: 2, sha256: changed.plan.sha256 }, 'owner'), refusal('PLAN_HAS_PROBLEMS'));

    // The owner says plainly that this work needs no check; the receipt names that choice.
    const resolved = brain.revisePlan(id, { baseRevision: 2, ...plan, unchecked: ['T3'], ...shownOf(brain) }, 'owner');
    assert.deepEqual(resolved.plan.problems, []);
    assert.throws(() => brain.approvePlan(id, { revision: 2, sha256: changed.plan.sha256 }, 'owner'), refusal('PLAN_CHANGED_REOPEN'));
    const approved = brain.approvePlan(id, { revision: 3, sha256: resolved.plan.sha256 }, 'owner');
    assert.equal(approved.project.status, 'working', 'Slice 2: the one approval starts the work');
    assert.equal(approved.receipt.approvedBy, 'owner');
    assert.deepEqual(approved.receipt.unchecked, [{ task: 3, title: opened.plan.tasks[2].title }]);
    assert.deepEqual(brain.receipt(id, approved.receipt.decision), approved.receipt);
    assert.throws(() => brain.approvePlan(id, { revision: 3, sha256: resolved.plan.sha256 }, 'owner'), refusal('PLAN_ALREADY_APPROVED'));
    assert.throws(() => brain.revisePlan(id, { baseRevision: 3, ...plan, ...shownOf(brain) }, 'owner'), refusal('PLAN_APPROVED_CHANGE_LATER'));

    assert.throws(() => brain.setGoal({ text: 'A new goal for the team', baseVersion: 1 }, 'spiralmesh'), refusal('OWNER_ONLY'));
    const goal = brain.setGoal({ text: 'A new goal for the team', baseVersion: 1 }, 'owner');
    assert.equal(goal.goal.version, 2);
    assert.deepEqual(goal.goalVersions.map(v => Boolean(v.replacedAt)), [true, false]);
    assert.throws(() => brain.setGoal({ text: 'Another goal for the team', baseVersion: 1 }, 'owner'), refusal('GOAL_CHANGED_REOPEN'));

    const chain = brain.verify();
    assert.equal(chain.ok, true);
    // goal-set, project-asked, three plan-proposed, plan-approved, work-started, goal-changed
    assert.equal(chain.events, 8);
  } finally { brain.close(); }
});

test('a restart reopens the same goal, plan and decision, and the plain JSON copy matches the store', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-'));
  let brain = openBrain(dataDir);
  // One hook, in this order: Windows refuses to remove a SQLite file that is still open.
  t.after(() => { brain.close(); rmSync(dataDir, { force: true, recursive: true }); });
  const opened = brain.createProject({ ask: 'Research the three best note apps for a small team' }, 'owner');
  const approved = brain.approvePlan(opened.project.id, { revision: 1, sha256: opened.plan.sha256 }, 'owner');
  brain.close();

  brain = openBrain(dataDir);
  const again = brain.project(opened.project.id);
  assert.deepEqual(again.plan, approved.plan);
  assert.deepEqual(again.decisions, approved.decisions);
  assert.equal(brain.view().goal.version, 1, 'reopening adds no second starting goal');
  assert.equal(brain.verify().ok, true);

  const copy = JSON.parse(readFileSync(brain.exportFile, 'utf8'));
  assert.equal(copy.format, 'spiralmesh-brain/1');
  assert.equal(copy.chain.ok, true);
  assert.equal(copy.events.length, brain.verify().events);
  assert.deepEqual(copy.decisions[0].receipt, approved.receipt);
  assert.deepEqual(copy.plans[0].body.tasks, approved.plan.tasks);

  // The log refuses edits and deletions.
  const raw = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  try {
    assert.throws(() => raw.exec("UPDATE events SET actor = 'someone' WHERE seq = 2"), /EVENTS_APPEND_ONLY/);
    assert.throws(() => raw.exec('DELETE FROM events WHERE seq = 2'), /EVENTS_APPEND_ONLY/);
  } finally { raw.close(); }
});

test("Codex's recheck, case 4: a confirmation or an edit from a screen that showed an older goal writes nothing", () => {
  const brain = openBrain(null);
  try {
    const opened = brain.createProject({ ask: 'Build a website for the bakery' }, 'owner');
    const id = opened.project.id;
    brain.setGoal({ text: 'Goal two: printed materials first, then the website.', baseVersion: 1 }, 'owner');
    const sawGoal2 = shownOf(brain);
    // Another window changes the goal again while this screen still shows goal 2.
    brain.setGoal({ text: 'Goal three: the website only, before the holidays.', baseVersion: 2 }, 'owner');
    const before = { events: brain.verify().events, revisions: brain.project(id).revisions.length };
    assert.throws(() => brain.reconcilePlan(id, { baseRevision: 1, ...sawGoal2 }, 'owner'), refusal('GOAL_CHANGED_REOPEN'));
    assert.throws(() => brain.revisePlan(id, { baseRevision: 1, ...editable(opened.plan), ...sawGoal2 }, 'owner'), refusal('GOAL_CHANGED_REOPEN'));
    assert.deepEqual({ events: brain.verify().events, revisions: brain.project(id).revisions.length }, before, 'a stale screen wrote nothing');
    const confirmed = brain.reconcilePlan(id, { baseRevision: 1, ...shownOf(brain) }, 'owner');
    assert.equal(confirmed.plan.goal.version, 3);
    assert.equal(brain.approvePlan(id, { revision: 2, sha256: confirmed.plan.sha256 }, 'owner').receipt.goal.version, 3);
  } finally { brain.close(); }
});

// What the first Slice 1 candidate (711638e) wrote: tasks without an id or a role, receipt format 1. These rows follow
// its code (createProject, insertPlan, approvePlan at 711638e) and keep the event chain whole.
function seedFirstCandidate(dataDir) {
  openBrain(dataDir).close();
  const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  const at = '2026-12-07T06:50:00.000Z';
  const append = (actor, kind, project, body) => {
    const last = db.prepare('SELECT seq, sha256 FROM events ORDER BY seq DESC LIMIT 1').get();
    const seq = last.seq + 1;
    const digest = sha(last.sha256 + '\n' + canonical({ seq, at, actor, kind, project, body }));
    db.prepare('INSERT INTO events (seq, at, actor, kind, project, body, prev, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(seq, at, actor, kind, project, canonical(body), last.sha256, digest);
    return { seq, sha256: digest, prev: last.sha256 };
  };
  const tasks = [
    { n: 1, title: 'Write a one-page brief: what done looks like and how each part is checked', ai: 'claude',
      reason: 'Claude is the best fit for planning and writing, so it turns your words into the brief everyone works from.',
      checks: ['Every part of your ask appears in the brief', 'Each piece of work has a check that can pass or fail'] },
    { n: 2, title: 'Build it: write the code, run it on this PC and save the files', ai: 'codex',
      reason: 'Codex is the best fit for writing, running and fixing code.', checks: ['It runs on this PC without errors'] },
    { n: 3, title: 'Check the result against the brief, one check at a time', ai: 'claude',
      reason: 'Claude checks the work Codex did, so no AI checks its own work.', checks: ['Each problem found names a fix'] },
    { n: 4, title: 'Fix what the check found and hand in the final result', ai: 'codex',
      reason: 'Codex built it, so Codex makes the fixes fit the work.', checks: ['Every problem from the check is fixed or explained'] },
  ];
  const receipts = {};
  for (const [id, approve] of [['P-0000000a', false], ['P-0000000b', true]]) {
    const ask = approve ? 'Build a page that lists my books' : 'Build a website for the bakery';
    const asked = append('owner', 'project-asked', id, { title: ask, ask });
    db.prepare("INSERT INTO projects (id, title, ask, created_at, status, event) VALUES (?, ?, ?, ?, 'plan_draft', ?)").run(id, ask, ask, at, asked.seq);
    const plan = { tasks };
    const body = canonical(plan);
    const proposed = append('spiralmesh', 'plan-proposed', id, { revision: 1, source: 'spiralmesh-starter', sha256: sha(body), plan });
    db.prepare("INSERT INTO plans (project, revision, source, body, sha256, at, actor, state, event) VALUES (?, 1, 'spiralmesh-starter', ?, ?, ?, 'spiralmesh', 'draft', ?)")
      .run(id, body, sha(body), at, proposed.seq);
    if (!approve) continue;
    const decision = 'D-0000000b';
    const text = 'You approved plan revision 1 (4 tasks).';
    const event = append('owner', 'plan-approved', id, { decision, revision: 1, sha256: sha(body), text });
    const receipt = { format: 'spiralmesh-brain-receipt/1', kind: 'plan-approved', decision, project: { id, title: ask },
      plan: { revision: 1, sha256: sha(body), tasks: 4 }, approvedBy: 'owner', approvedAt: at, event,
      note: 'Approving stores your decision. In this build it starts no AI.' };
    db.prepare("UPDATE plans SET state = 'approved' WHERE project = ? AND revision = 1").run(id);
    db.prepare("UPDATE projects SET status = 'approved' WHERE id = ?").run(id);
    db.prepare('INSERT INTO decisions (id, project, kind, text, at, actor, event, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(decision, id, 'plan-approved', text, at, 'owner', event.seq, JSON.stringify(receipt));
    receipts[id] = JSON.stringify(receipt);
  }
  db.close();
  return { tasks, receipts };
}

test("Codex's recheck, case 5: a draft from the first candidate converts once, keeping its wording; its approved receipt stays as stored", t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-old-'));
  const { tasks, receipts } = seedFirstCandidate(dataDir);
  const brain = openBrain(dataDir);
  t.after(() => { brain.close(); rmSync(dataDir, { force: true, recursive: true }); });
  assert.equal(brain.verify().ok, true);
  assert.equal(JSON.stringify(brain.receipt('P-0000000b', 'D-0000000b')), receipts['P-0000000b'], 'the old receipt round-trips exactly');

  const old = brain.project('P-0000000a');
  assert.equal(old.plan.legacy, true);
  assert.deepEqual(old.plan.problems, []);
  const shown = shownOf(brain);
  assert.throws(() => brain.reconcilePlan('P-0000000a', { baseRevision: 1, ...shown }, 'owner'), refusal('PLAN_NEEDS_UPGRADE'));
  const fresh = editable(starterPlan('Build a website for the bakery'));
  assert.throws(() => brain.revisePlan('P-0000000a', { baseRevision: 1, ...fresh, ...shown }, 'owner'), refusal('PLAN_NEEDS_UPGRADE'));
  assert.throws(() => brain.approvePlan('P-0000000a', { revision: 1, sha256: old.plan.sha256 }, 'owner'), refusal('PLAN_NEEDS_UPGRADE'));
  const events = brain.verify().events;
  assert.throws(() => brain.upgradePlan('P-0000000a', { baseRevision: 1, goalVersion: 1, goalSha256: '0'.repeat(64) }, 'owner'), refusal('GOAL_CHANGED_REOPEN'));
  assert.equal(brain.verify().events, events, 'a stale conversion wrote nothing');

  const converted = brain.upgradePlan('P-0000000a', { baseRevision: 1, ...shown }, 'owner');
  assert.equal(converted.plan.revision, 2);
  assert.equal(converted.plan.source, 'owner-upgrade');
  assert.equal(converted.plan.legacy, false);
  assert.deepEqual(converted.revisions.map(r => [r.revision, r.state]), [[1, 'replaced'], [2, 'draft']]);
  assert.deepEqual(converted.plan.tasks.map(task => [task.id, task.role]), [['T1', 'brief'], ['T2', 'work'], ['T3', 'check'], ['T4', 'work']]);
  assert.deepEqual(converted.plan.tasks.map(({ title, ai, reason, checks }) => ({ title, ai, reason, checks })),
    tasks.map(({ title, ai, reason, checks }) => ({ title, ai, reason, checks })), 'the wording is kept');
  assert.deepEqual(converted.plan.tasks[2].reviews, ['T2', 'T4']);
  assert.deepEqual(converted.plan.problems.map(problem => [problem.code, problem.task]), [['UNCHECKED_WORK', 'T1']]);
  assert.throws(() => brain.upgradePlan('P-0000000a', { baseRevision: 2, ...shown }, 'owner'), refusal('PLAN_NOT_LEGACY'));
  const resolved = brain.revisePlan('P-0000000a', { baseRevision: 2, ...editable(converted.plan), unchecked: ['T1'], ...shown }, 'owner');
  assert.equal(brain.approvePlan('P-0000000a', { revision: 3, sha256: resolved.plan.sha256 }, 'owner').receipt.format, 'spiralmesh-brain-receipt/3');
  assert.equal(brain.verify().ok, true);
});

async function boot(opts) {
  const app = await createApp({ demo: true, log: () => {}, ...opts });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body, extra = {}) => {
    const headers = { cookie: sid, origin: base, ...extra.headers };
    if (extra.noCookie) delete headers.cookie;
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = extra.key ?? `brain-key-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, headers: r.headers };
  };
  return { app, call, base };
}

test('over HTTP: only the person with the launch link reads or writes the brain, a repeat never runs twice, a goal change needs one confirmation, and the receipt downloads', async t => {
  const { app, call, base } = await boot({ beta1: true });
  t.after(() => app.close());
  assert.equal((await call('GET', '/api/state')).json.beta1, true);
  assert.equal((await call('GET', '/api/brain', null, { noCookie: true })).status, 401);
  assert.equal((await call('POST', '/api/brain/projects', { ask: 'Build it' }, { noCookie: true })).status, 401);
  assert.equal((await call('POST', '/api/brain/projects', { ask: 'Build it' }, { headers: { origin: 'http://localhost:1' } })).status, 403);
  const home = await call('GET', '/api/brain');
  assert.equal(home.status, 200);
  assert.equal(home.json.goal.text, PINNED_GOAL);

  const first = await call('POST', '/api/brain/projects', { ask: 'Write a short guide to our team rules' }, { key: 'brain-same-key-1' });
  assert.equal(first.status, 200);
  const again = await call('POST', '/api/brain/projects', { ask: 'Write a short guide to our team rules' }, { key: 'brain-same-key-1' });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.equal(again.json.project.id, first.json.project.id);
  assert.equal((await call('GET', '/api/brain')).json.projects.length, 1, 'the repeat created no second project');

  const id = first.json.project.id;
  const plan = first.json.plan;
  assert.equal((await call('POST', `/api/brain/projects/${id}/approve`, { revision: plan.revision, sha256: '0'.repeat(64) })).json.error, 'PLAN_CHANGED_REOPEN');
  assert.equal((await call('POST', `/api/brain/projects/${id}/approve`, { revision: plan.revision, sha256: plan.sha256, by: 'ai' })).json.error, 'APPROVAL_INVALID');
  assert.equal((await call('POST', '/api/brain/goal', { text: 'Team rules first, short and plain.', baseVersion: 1 })).status, 200);
  assert.equal((await call('POST', `/api/brain/projects/${id}/approve`, { revision: plan.revision, sha256: plan.sha256 })).json.error, 'GOAL_CHANGED_RECONCILE');
  const seen = (await call('GET', '/api/brain')).json.goal;
  const confirmed = await call('POST', `/api/brain/projects/${id}/reconcile`, { baseRevision: plan.revision, goalVersion: seen.version, goalSha256: seen.sha256 });
  assert.equal(confirmed.status, 200);
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: confirmed.json.plan.revision, sha256: confirmed.json.plan.sha256 });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.receipt.approvedBy, 'owner');
  assert.equal(approved.json.receipt.goal.version, 2);
  const receipt = await call('GET', `/api/brain/projects/${id}/receipts/${approved.json.receipt.decision}`);
  assert.equal(receipt.status, 200);
  assert.match(receipt.headers.get('content-disposition'), /^attachment; filename="spiralmesh-receipt-D-[a-f0-9]{8}\.json"$/);
  assert.deepEqual(receipt.json, approved.json.receipt);
  assert.equal((await call('GET', `/api/brain/projects/${id}`)).json.plan.state, 'approved');
  assert.ok(base.startsWith('http://127.0.0.1:'));
});

test('without the Beta 1 launch the brain stays closed', async t => {
  const { app, call } = await boot({});
  t.after(() => app.close());
  assert.equal((await call('GET', '/api/state')).json.beta1, undefined);
  const closed = await call('GET', '/api/brain');
  assert.equal(closed.status, 404);
  assert.equal(closed.json.error, 'BRAIN_NOT_OPEN');
});
