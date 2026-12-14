// Route (ii) for SPIRALMESH Beta 1, candidate 4, stage 1 (THE_BRIDGE's item 4): Codex works in a chat in the person's own
// Codex app, on the person's own ChatGPT plan. SPIRALMESH starts no Codex process for such a task and cannot ring Codex:
// the task waits on the codex-app route until the person types one line in a Codex chat, whose SPIRALMESH tools then open
// the task, read the owner's files and save the result. This file covers the store, the history check and the runner
// (src/brain-work.js, src/brain-integrity.js, src/brain-runner.js); the bridge, the setup folder and the page come later.
//
// No AI runs here. A Codex chat and a Claude Code window are this test speaking their calls to the runner, each with the
// seat's local ticket read again on every call, as SPIRALMESH's tools do. Every runner but those of the first test and the
// codex-exec control is given the codex-app route and a Codex launcher that only records a start: that launcher must never
// be called. The codex-exec control (review B1) gets a stand-in for the Codex app instead, whose runs start nothing and
// stay open until stopped. Time is simulated (the store and the runner read one clock, and the test ticks the runner by
// hand), except in the two real-time tests of the deadlines, which measure each deadline from the hand-off's own recorded
// time (critique G5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { canonical, openBrain } from '../src/brain.js';
import { CODEX_APP_ROUTE } from '../src/brain-work.js';
import { brainRunner } from '../src/brain-runner.js';
import { shownLine } from './typed-line.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };
const ASK = 'Write a short guide to brewing green tea';
const LISTED = 'Things to do:\n- write the launch email\n- build the signup script\n- compare three mail services';
const PACKING = 'Write a packing list for a weekend trip';
const PICNIC = 'Write a shopping list for a picnic';
const b64 = value => Buffer.from(value).toString('base64');
// Invented files for the owner's file rule (OI-0132): one with Windows line ends, one with Unix line ends.
const FILES = [{ name: 'trip.txt', base64: b64('Trip notes (invented)\r\nTwo nights, one rainy day\r\n') },
  { name: 'facts.md', base64: b64('# Facts (invented)\n- The cabin has no towels\n') }];
// A third invented file, for a second project only.
const MENU_TEXT = 'Picnic menu (invented)\nBread, cheese, apples\n';
const MENU = { name: 'menu.txt', base64: b64(MENU_TEXT) };
const textOf = file => Buffer.from(file.base64, 'base64').toString('utf8');

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// One store folder and one clock. open() gives a store and a runner, as one run of the workspace has. launcher is true
// (the codex-app route, with a launcher that must never be called), false (no launcher: the default route) or 'exec'
// (the default route given a launcher, codex-exec, with a stand-in for the Codex app: each run the stand-in starts is
// recorded in world.runs, starts nothing and stays open until stopped).
function place(t, { real = false, stall = STALL, launcher = true } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-codex-app-'));
  const world = { dataDir, skip: 0, launches: [], runs: [], presses: 0, opened: [], run: null };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, real ? {} : { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, claudeRing: true, ...(real ? {} : { now: world.now }), stall, waitMs: 150, checkSource: async () => ({ ok: true }),
      // The Open Claude Code button's stand-in: it records the press and opens nothing.
      openClaude: async () => { world.presses++; },
      ...(launcher === 'exec' ? { prepareCodex: async options => {
        world.launches.push(options);
        return { async start(started) {
          await started.beforeSpawn?.();
          world.runs.push(started);
          return { completion: new Promise(resolve => started.signal?.addEventListener('abort', () => resolve({ state: 'stopped' }), { once: true })) };
        } };
      } }
      // A Codex launcher that records each start and starts nothing. On the codex-app route it is never called.
      : launcher ? { codexRoute: CODEX_APP_ROUTE, prepareCodex: async options => {
        world.launches.push(options);
        throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' });
      } } : {}) });
    runner.start('http://127.0.0.1:9');
    const run = { brain, runner, close() { runner.close(); brain.close(); } };
    world.opened.push(run);
    world.run = run;
    return run;
  };
  t.after(() => {
    for (const run of world.opened) { try { run.close(); } catch { /* closed in the test */ } }
    rmSync(dataDir, { recursive: true, force: true });
  });
  return world;
}

// A seat's calls as SPIRALMESH's tools make them: a Claude Code window ('claude') or a chat in the person's own Codex app
// ('codex', with no dispatch token). The seat's ticket is read again on every call, so the seat keeps working across a
// restart of the workspace. A refusal comes back as its code and status.
function seat(world, client) {
  const session = randomBytes(16).toString('hex');
  const headers = (dispatch, extra = {}) => {
    const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', client + '.json'), 'utf8'));
    return { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
      ...(dispatch ? { 'x-spiralmesh-work-dispatch': dispatch } : {}), ...extra };
  };
  const call = async (action, dispatch, body = {}, extra) => {
    try { return await world.run.runner.handle(action, headers(dispatch, extra), body); }
    catch (error) { return { refused: error.code, status: error.status }; }
  };
  return {
    session,
    // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
    wait: () => call('wait', undefined, {}, { 'x-spiralmesh-work-ring': '1' }),
    // S22: with no hand-off named, the seat sends the task code of the line the page shows, where exactly one task waits
    // for a seat of its kind. openBody({}) is a line with no code.
    open: (dispatch, extra) => call('open', dispatch, dispatch || extra ? {} : shownLine(world.run.brain, client), extra),
    // S19: the line the person typed gave a task code, and the chat passes it on. openBody sends any body at all.
    openCode: code => call('open', undefined, { code }),
    openBody: body => call('open', undefined, body),
    read: (card, file, part) => call('read', card.dispatch, { file, part }),
    async readAll(card) {
      for (const item of card.ownerFiles ?? [])
        for (let part = 1; part <= item.parts; part++) {
          const read = await call('read', card.dispatch, { file: item.file, part });
          assert.equal(read.refused, undefined, JSON.stringify(read));
        }
    },
    blocked: (card, why) => call('blocked', card.dispatch, { delivery: card.delivery, why }),
    save: (card, text, verdicts, extra) => call('save', card.dispatch, { delivery: card.delivery, text, ...(verdicts ? { verdicts } : {}) }, extra),
  };
}

const passAll = card => card.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));

// A Claude Code window that listens until it is rung, opens the task and saves a result.
async function claudeDoes(window, text) {
  let ring = null;
  await until(async () => { ring = (await window.wait()).ring; return ring; }, 'Claude Code was not rung.');
  const card = await window.open(ring.dispatch);
  assert.equal(card.refused, undefined, JSON.stringify(card));
  const saved = await window.save(card, text, card.save.verdicts ? passAll(card) : undefined);
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  return card;
}

// The starter plan for the ask, approved once.
function approve(run, ask = ASK) {
  const made = run.brain.createProject({ ask }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}

// A one-task plan for Codex, with Claude Code as its backup, approved once.
function approveCodexTask(run, { ask = PACKING, files } = {}) {
  const made = run.brain.createProject({ ask, ...(files ? { files } : {}) }, 'owner');
  const goal = run.brain.view().goal;
  const revised = run.brain.revisePlan(made.project.id, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the list', reason: 'Codex writes the list.',
      checks: ['It names every item once.'] }], leftOut: [], unchecked: ['T1'] }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 2, sha256: revised.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}

const work = (run, id) => run.brain.project(id).work;
const taskOf = (run, id, n) => work(run, id).tasks[n - 1];
const takeovers = (run, id) => work(run, id).takeovers.map(item => [item.task, item.from, item.to, item.reason]);
const handOffs = (run, id) => run.brain.work.exportRows().workDispatches.filter(d => d.project === id);
const tick = async run => { run.runner.schedule(); await sleep(200); };
// S19: the task code the project screen shows for a Codex chat's task, and how many task cards were ever made.
const codeOf = (run, id, n = 1) => taskOf(run, id, n).dispatch.code;
function cardsMade(world) {
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'), { readOnly: true });
  try { return db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'task-delivered'").get().n; } finally { db.close(); }
}

// Another program writing to brain.sqlite directly (the intrude pattern of test/brain-integrity.test.js): one hand-off,
// its 'task-dispatched' event chained at the head of the history exactly as src/brain.js append() chains every event.
function forgeHandOff(dataDir, project, fields) {
  const id = randomBytes(32).toString('hex');
  const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  try {
    const head = db.prepare('SELECT seq, sha256 FROM events ORDER BY seq DESC LIMIT 1').get();
    const body = { ...fields, dispatch: id };
    const event = { seq: head.seq + 1, at: new Date().toISOString(), actor: 'spiralmesh', kind: 'task-dispatched', project, body };
    db.prepare('INSERT INTO events (seq, at, actor, kind, project, body, prev, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(event.seq, event.at, event.actor, event.kind, project, canonical(body), head.sha256, sha(head.sha256 + '\n' + canonical(event)));
    db.prepare("INSERT INTO work_dispatches (id, project, task, attempt, ai, route, payer, token_hash, state, reason, session, at, event) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'reserved', '', '', ?, ?)")
      .run(id, project, fields.task, fields.attempt, fields.ai, fields.route, fields.payer, event.at, event.seq);
    db.prepare("UPDATE work_tasks SET state = 'dispatched', reason = '', dispatch = ? WHERE project = ? AND task = ?").run(id, project, fields.task);
  } finally { db.close(); }
  return id;
}

test("Route (ii): with no Codex launcher, a Codex task waits for the person's own Codex app, and a chat there opens it with the exact bytes Claude Code saved and saves it", async t => {
  const world = place(t, { launcher: false });
  const run = world.open();
  assert.equal(run.runner.live().codexRoute, 'codex-app', 'with no Codex launcher, Codex works in the person\'s own Codex app');
  // Control (Tally's ruling b): a runner given a Codex launcher keeps the codex-exec route, and a route that is not one of
  // Codex's two is refused.
  const given = brainRunner(run.brain, { dataDir: world.dataDir, prepareCodex: async () => { throw Error('never called'); } });
  assert.equal(given.live().codexRoute, 'codex-exec');
  given.close();
  assert.throws(() => brainRunner(run.brain, { dataDir: world.dataDir, codexRoute: 'claude-session' }), { code: 'WORK_ROUTE_INVALID' });
  // Review S7: the codex-exec route with no launcher is refused when the runner is made, before any Codex task waits.
  assert.throws(() => brainRunner(run.brain, { dataDir: world.dataDir, codexRoute: 'codex-exec' }), { code: 'WORK_ROUTE_INVALID' });

  const id = approve(run);
  const brief = 'Brief: a one-page guide to green tea.\n- Water at 80 C, never boiling\n- Steep for 2 minutes\n';
  await claudeDoes(seat(world, 'claude'), brief);
  await until(() => taskOf(run, id, 2).state === 'dispatched', 'Task 2 was not handed over.');
  assert.deepEqual([taskOf(run, id, 2).ai, taskOf(run, id, 2).dispatch.route, taskOf(run, id, 2).dispatch.state], ['codex', 'codex-app', 'reserved']);
  await tick(run);
  assert.equal(taskOf(run, id, 2).dispatch.state, 'reserved', 'nothing starts Codex: the task waits for a Codex chat');
  assert.equal(run.runner.live().codexRunning, 0, 'SPIRALMESH started no Codex run');

  // The person types the line in a Codex chat, and SPIRALMESH's tools there open the task.
  const chat = seat(world, 'codex');
  const card = await chat.open();
  assert.equal(card.refused, undefined, JSON.stringify(card));
  assert.deepEqual([card.task.id, card.task.ai], ['T2', 'codex']);
  const input = card.inputs.find(item => item.task === 'T1');
  assert.equal(input.text, brief, 'the exact bytes Claude Code saved');
  assert.equal(input.sha256, sha(brief));
  assert.deepEqual(input.writtenBy, { ai: 'claude', task: 'T1', attempt: 1, stampedBy: 'spiralmesh' });
  const saved = await chat.save(card, 'Checked task 1: the water temperature and the steeping time are both there.', passAll(card));
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.deepEqual(saved.next, { task: 'T3', ai: 'claude', state: 'ready' });
  assert.deepEqual([taskOf(run, id, 2).state, taskOf(run, id, 2).files.map(file => file.ai)], ['done', ['codex']]);
  assert.equal(run.runner.live().codexRunning, 0);
  assert.equal(run.brain.integrity(id).ok, true);
});

test("Route (ii): a Codex chat never reaches a Claude Code task, and a Claude Code window never reaches a Codex chat's task", async t => {
  const world = place(t);
  const run = world.open();
  const id = approve(run);
  const claude = seat(world, 'claude');
  const chat = seat(world, 'codex');
  let ring = null;
  await until(async () => { ring = (await claude.wait()).ring; return ring; }, 'Claude Code was not rung.');
  const first = await claude.open(ring.dispatch);
  assert.deepEqual([first.task.id, first.task.ai], ['T1', 'claude']);
  // Task 1 is Claude Code's. A chat reaches nothing of it, whether it names the hand-off or not.
  assert.deepEqual(await chat.open(), { refused: 'WORK_NOTHING_FOR_YOU', status: 404 });
  // S19: a chat that names a hand-off that is not a Codex chat's open task is told so, and gets nothing.
  assert.deepEqual(await chat.open(first.dispatch), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  assert.deepEqual(await chat.save(first, 'Brief.'), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.deepEqual(await chat.read(first, 'F1', 1), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.deepEqual(await chat.blocked(first, 'Something the task needs is missing.'), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.deepEqual(await chat.wait(), { refused: 'WORK_REQUEST_INVALID', status: 400 }, 'a chat has no bell to wait for');
  assert.deepEqual(await chat.open(undefined, { 'x-spiralmesh-work-token': 'a'.repeat(64) }), { refused: 'WORK_DISPATCH_INVALID', status: 403 },
    'SPIRALMESH started no Codex run, so a chat that presents a run token is refused');
  assert.equal((await claude.save(first, 'Brief: water at 80 C, two minutes.')).status, 'saved');

  // Task 2 is a Codex chat's. A Claude Code window reaches nothing of it, and is never rung for it.
  await until(() => taskOf(run, id, 2).state === 'dispatched', 'Task 2 was not handed over.');
  assert.deepEqual(await claude.open(), { refused: 'WORK_NOTHING_FOR_YOU', status: 404 });
  const second = await chat.open();
  assert.deepEqual([second.task.id, second.task.ai], ['T2', 'codex']);
  // S22: a window that names a hand-off that is no Claude Code task is told that task is not waiting for it. Before, the
  // window fell back to the oldest Claude Code task, found none, and was told there was no task.
  assert.deepEqual(await claude.open(second.dispatch), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  assert.deepEqual(await claude.save(second, 'Checked.', passAll(second)), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.deepEqual(await claude.read(second, 'F1', 1), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.deepEqual(await claude.blocked(second, 'Something the task needs is missing.'), { refused: 'WORK_DISPATCH_REQUIRED', status: 403 });
  assert.equal((await claude.wait()).ring, null);
  assert.equal((await chat.save(second, 'Checked task 1: both points are there.', passAll(second))).status, 'saved');
  assert.equal(world.launches.length, 0, 'the Codex launcher was never called');
  assert.equal(run.brain.integrity(id).ok, true);
});

test("Route (ii): when no Codex chat opens a task in the window time, Codex work goes to its backup, and a Codex check of Claude Code's work waits for the owner", async t => {
  const world = place(t);
  const run = world.open();
  const id = approve(run, LISTED);
  assert.deepEqual(work(run, id).tasks.map(task => [task.id, task.ai, task.backup ?? null, task.reviews ?? null]),
    [['T1', 'claude', 'codex', null], ['T2', 'codex', 'claude', ['T1']], ['T3', 'claude', 'codex', null], ['T4', 'codex', 'claude', null],
      ['T5', 'claude', 'codex', null], ['T6', 'codex', 'claude', ['T3', 'T5']], ['T7', 'claude', 'codex', ['T4']]]);
  const claude = seat(world, 'claude');
  const chat = seat(world, 'codex');
  await claudeDoes(claude, 'Brief for the launch.');

  // Task 2 checks Claude Code's brief. No Codex chat opens it within the window time, so it has stalled; its backup,
  // Claude Code, wrote the work under that check, so the task waits for the owner.
  await until(() => taskOf(run, id, 2).state === 'dispatched', 'Task 2 was not handed over.');
  assert.equal(taskOf(run, id, 2).dispatch.route, 'codex-app');
  world.pass(9);
  await tick(run);
  assert.equal(taskOf(run, id, 2).state, 'dispatched', 'nine minutes: inside the window time');
  world.pass(2);
  await tick(run);
  await until(() => taskOf(run, id, 2).state === 'interrupted', 'Task 2 did not stall.');
  const two = taskOf(run, id, 2);
  assert.deepEqual([two.ai, two.reason, two.takeover], ['codex', 'CODEX_CHAT_NOT_OPEN', { ok: false, code: 'BACKUP_WROTE_THE_WORK' }]);
  assert.deepEqual(takeovers(run, id), []);
  assert.equal(run.brain.view().projects.find(row => row.id === id).needsYou, true);

  // The owner starts task 2 again, and a chat does it this time; then Claude Code does task 3.
  run.brain.retryWork(id, { task: 'T2', attempt: 1 }, 'owner');
  run.runner.schedule();
  await until(() => taskOf(run, id, 2).state === 'dispatched', 'Task 2 was not handed over again.');
  const card = await chat.open();
  assert.equal(card.task.id, 'T2');
  assert.equal((await chat.save(card, 'Review of the brief.', passAll(card))).status, 'saved');
  await claudeDoes(claude, 'The launch email.');

  // Task 4 is Codex's own work. No chat opens it in time, so its backup, Claude Code, takes the same task under the one
  // approval, and the check of task 4 stays with an AI that did not write it.
  await until(() => taskOf(run, id, 4).state === 'dispatched', 'Task 4 was not handed over.');
  assert.equal(taskOf(run, id, 4).dispatch.route, 'codex-app');
  world.pass(11);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'Task 4 did not go to its backup.');
  assert.deepEqual(takeovers(run, id), [['T4', 'codex', 'claude', 'CODEX_CHAT_NOT_OPEN']]);
  await until(() => taskOf(run, id, 4).dispatch?.route === 'claude-session', 'Task 4 was not handed to Claude Code.');
  const four = taskOf(run, id, 4);
  assert.deepEqual([four.ai, four.planned, four.state, four.dispatch.ai], ['claude', 'codex', 'dispatched', 'claude']);
  let ring = null;
  await until(async () => { ring = (await claude.wait()).ring; return ring; }, 'Claude Code was not rung for task 4.');
  assert.equal(ring.task, 'T4');
  assert.equal(world.launches.length, 0);
  assert.equal(run.brain.integrity(id).ok, true);
});

test('Route (ii): a task a Codex chat opened ends at the result time, not at the window time', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed over.');
  world.pass(1);
  const chat = seat(world, 'codex');
  const card = await chat.open();
  assert.equal(card.task.id, 'T1');
  assert.equal(taskOf(run, id, 1).dispatch.state, 'opened');
  // 44 minutes after the hand-off: long past the window time, inside the result time.
  world.pass(43);
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOf(run, id, 1).state], [[], 'dispatched'], 'an opened task is inside its result time');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The result time did not end the hand-off.');
  assert.deepEqual(takeovers(run, id), [['T1', 'codex', 'claude', 'NO_RESULT_IN_TIME']]);
  assert.deepEqual(await chat.save(card, 'A late list.'), { refused: 'WORK_CHANGED_REOPEN', status: 409 }, 'the late save is refused');
  assert.equal(world.launches.length, 0);
});

// The two deadline timers, in real time: after the hand-off nothing ticks the runner, so only the timer planned at the
// hand-off can end it. Each floor is measured from the hand-off's own recorded time, never from when the test saw it.
// The hand-off comes 150 ms after the run starts, so a clock that started with the run instead ends the task before
// the floor (review S3). Each test waits up to 15 s for the deadline (review S1), so a slow machine is no false failure.
test('Route (ii): the window deadline of a Codex task fires by itself (real time, no manual tick)', async t => {
  const world = place(t, { real: true, stall: { windowMs: 300, resultMs: 8000 } });
  const run = world.open();
  await sleep(150);
  const id = approveCodexTask(run);
  await until(() => takeovers(run, id).length === 1, 'The window deadline did not fire by itself.', 15_000);
  assert.deepEqual(takeovers(run, id), [['T1', 'codex', 'claude', 'CODEX_CHAT_NOT_OPEN']]);
  const handed = handOffs(run, id).find(d => d.route === 'codex-app');
  assert.ok(Date.parse(work(run, id).takeovers[0].at) - Date.parse(handed.at) >= 300, 'not before the window time from the hand-off');
  assert.equal(world.launches.length, 0);
});

test('Route (ii): the result deadline of a Codex task fires by itself when the window time is longer (real time, no manual tick)', async t => {
  const world = place(t, { real: true, stall: { windowMs: 60_000, resultMs: 700 } });
  const run = world.open();
  await sleep(150);
  const id = approveCodexTask(run);
  await until(() => takeovers(run, id).length === 1, 'The next check was planned past the result deadline.', 15_000);
  assert.deepEqual(takeovers(run, id), [['T1', 'codex', 'claude', 'NO_RESULT_IN_TIME']]);
  const handed = handOffs(run, id).find(d => d.route === 'codex-app');
  assert.ok(Date.parse(work(run, id).takeovers[0].at) - Date.parse(handed.at) >= 700, 'not before the result time from the hand-off');
  assert.equal(world.launches.length, 0);
});

test('Route (ii): Keep this plan after a goal change gives a Codex task a fresh clock', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed over.');
  world.pass(5);
  const before = run.brain.view().goal;
  run.brain.setGoal({ text: 'Pack light: one bag for the whole trip.', baseVersion: before.version }, 'owner');
  world.pass(11);
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOf(run, id, 1).state], [[], 'dispatched'], 'paused work does not stall');
  const goal = run.brain.view().goal;
  run.brain.confirmWorkGoal(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOf(run, id, 1).state], [[], 'dispatched'], 'Keep this plan 16 minutes after the hand-off is no stall');
  world.pass(9);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], 'nine minutes after Keep this plan');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The window time did not run from Keep this plan.');
  assert.deepEqual(takeovers(run, id), [['T1', 'codex', 'claude', 'CODEX_CHAT_NOT_OPEN']]);
  assert.equal(world.launches.length, 0);
});

test('Route (ii): after a restart, the chat that opened a Codex task still saves it, and a task no chat had opened waits for the owner', async t => {
  const world = place(t);
  let run = world.open();
  const kept = approveCodexTask(run, { ask: PACKING });
  const unopened = approveCodexTask(run, { ask: PICNIC });
  await until(() => taskOf(run, kept, 1).state === 'dispatched' && taskOf(run, unopened, 1).state === 'dispatched', 'The tasks were not handed over.');
  const chat = seat(world, 'codex');
  // S19: tasks of two projects wait, so the chat opens the one the person's line names.
  const card = await chat.openCode(codeOf(run, kept));
  assert.equal(card.project.id, kept, 'the task the line names');
  // The owner closes SPIRALMESH while the chat holds that task, and opens SPIRALMESH again an hour later.
  run.close();
  world.pass(60);
  run = world.open();
  await tick(run);
  const held = taskOf(run, unopened, 1);
  assert.deepEqual([held.state, held.reason, held.dispatch.state], ['interrupted', 'WORKSPACE_RESTARTED', 'ended'], 'a task no chat had opened waits for the owner');
  assert.deepEqual(takeovers(run, unopened), [], 'a restart is no stall: no backup takes the task');
  assert.equal(run.brain.view().projects.find(row => row.id === unopened).needsYou, true);
  const still = taskOf(run, kept, 1);
  assert.deepEqual([still.state, still.dispatch.state, still.dispatch.route], ['dispatched', 'opened', 'codex-app'], 'the opened task stays with its chat');
  assert.deepEqual(takeovers(run, kept), [], 'an hour-old hand-off is no stall on the first tick after the restart');
  const saved = await chat.save(card, 'Packing list: rain jacket, two shirts, socks.');
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.equal(work(run, kept).state, 'finished');
  assert.deepEqual([handOffs(run, kept).length, handOffs(run, unopened).length], [1, 1], 'no new hand-off');
  const receipt = run.brain.workReceipt(kept);
  assert.deepEqual(receipt.steps.map(step => [step.task, step.ai, step.route]), [['T1', 'codex', 'codex-app']]);
  assert.deepEqual(receipt.runs.map(item => [item.task, item.ai, item.route, item.state]), [['T1', 'codex', 'codex-app', 'saved']]);
  assert.equal(world.launches.length, 0);
  assert.deepEqual([run.brain.integrity(kept).ok, run.brain.integrity(unopened).ok], [true, true]);
});

test("Route (ii): a decision the owner records leaves a Codex chat's task in place; the save under the old decision is refused and the reopened card carries the new one", async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed over.');
  const chat = seat(world, 'codex');
  const card = await chat.open();
  const decided = run.brain.decideWork(id, { text: 'Pack for rain as well.' }, 'owner');
  assert.deepEqual(decided.ended, [], 'no Codex run to end: the task stays with the chat');
  const decision = decided.decisions.at(-1);
  assert.equal(decision.kind, 'work-decided');
  const now = taskOf(run, id, 1);
  assert.deepEqual([now.state, now.dispatch.state, now.dispatch.route], ['dispatched', 'opened', 'codex-app']);
  assert.deepEqual(await chat.save(card, 'Packing list without rain gear.'), { refused: 'WORK_CHANGED_REOPEN', status: 409 });
  const reopened = await chat.open(card.dispatch);
  assert.equal(reopened.dispatch, card.dispatch, 'the same hand-off');
  assert.notEqual(reopened.delivery, card.delivery);
  assert.equal(reopened.decision.id, decision.id, 'the reopened card carries the new decision');
  assert.equal((await chat.save(reopened, 'Packing list: rain jacket, umbrella, two shirts.')).status, 'saved');
  assert.equal(world.launches.length, 0);
  assert.equal(run.brain.integrity(id).ok, true);
});

test('Route (ii): the history check holds a Claude Code hand-off recorded on the Codex app route', t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-codex-app-history-'));
  const brain = openBrain(dataDir);
  t.after(() => { try { brain.close(); } catch { /* closed already */ } rmSync(dataDir, { recursive: true, force: true }); });
  const made = brain.createProject({ ask: ASK }, 'owner');
  const id = made.project.id;
  brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  assert.deepEqual(brain.work.readyTasks().map(task => [task.task, task.ai]), [['T1', 'claude']]);
  assert.equal(brain.integrity(id).ok, true);
  // Another program records a hand-off of task 1 to Claude Code on the codex-app route, consistent in every other way.
  const forged = forgeHandOff(dataDir, id, { task: 'T1', attempt: 1, ai: 'claude', route: CODEX_APP_ROUTE, payer: 'claude-code-sign-in' });
  const checked = brain.integrity(id);
  assert.equal(checked.ok, false);
  assert.deepEqual(checked.problems, [{ area: 'work_dispatches', key: id + '/T1/1', check: 'route' }], 'held for its route alone');
  const row = brain.view().projects.find(item => item.id === id);
  assert.deepEqual([row.held, row.needsYou], [true, true]);
  // Neither seat reaches that hand-off.
  assert.throws(() => brain.work.open('claude', { dispatch: forged, session: 'a'.repeat(32) }), { code: 'WORK_TASK_CODE_STALE' });
  assert.throws(() => brain.work.open('codex', { dispatch: forged, session: 'b'.repeat(32) }), { code: 'WORK_TASK_CODE_STALE' });
  assert.throws(() => brain.work.open('codex', { code: forged.slice(0, 8), session: 'b'.repeat(32) }), { code: 'WORK_TASK_CODE_STALE' });
  // And the store never records one itself: in a second project, the same hand-off is refused.
  const other = brain.createProject({ ask: PACKING }, 'owner');
  brain.approvePlan(other.project.id, { revision: 1, sha256: other.plan.sha256 }, 'owner');
  const ready = brain.work.readyTasks().find(task => task.project === other.project.id);
  assert.equal(ready.ai, 'claude');
  assert.throws(() => brain.work.reserve(ready, { route: CODEX_APP_ROUTE }), { code: 'WORK_ROUTE_INVALID' });
});

test("Route (ii): a second Codex chat that opens the task must read the owner's files before a save counts, and the first chat can no longer save", async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run, { files: FILES });
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed over.');
  const first = seat(world, 'codex');
  const card = await first.open();
  assert.deepEqual(card.ownerFiles.map(item => item.file), ['F1', 'F2']);
  await first.readAll(card);
  // The person types the line again, in a new Codex chat. That chat opens the same task and holds it now.
  const second = seat(world, 'codex');
  const taken = await second.open();
  assert.deepEqual([taken.dispatch, taken.delivery], [card.dispatch, card.delivery], 'the same hand-off and task card');
  assert.deepEqual(await second.save(taken, 'A list.'), { refused: 'WORK_READ_FILES_FIRST', status: 409 }, 'what the first chat read counts for nothing');
  assert.deepEqual(await first.save(card, 'A list.'), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 });
  assert.deepEqual(await first.read(card, 'F1', 1), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 });
  assert.deepEqual(await first.blocked(card, 'The trip dates are missing.'), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 });
  await second.readAll(taken);
  assert.deepEqual(await first.save(card, 'A list.'), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 }, 'the first chat cannot save on what the second chat read');
  const saved = await second.save(taken, 'Packing list: rain jacket, towels, two shirts.');
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.equal(world.launches.length, 0);
  assert.equal(run.brain.integrity(id).ok, true);
});

test('Route (ii): a Codex chat is not a Claude Code window: the screen never counts a chat as a window, and a chat never ends the wait for the window Open Claude Code opened', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed over.');
  // The owner presses Open Claude Code; that window has not connected yet.
  await run.runner.openClaude();
  assert.equal(world.presses, 1);
  const pending = run.runner.live().claudePending;
  assert.ok(pending);
  const windows = () => [run.runner.live().claudeWindows, run.runner.live().claudePending];
  assert.deepEqual(windows(), [0, pending]);
  const chat = seat(world, 'codex');
  const card = await chat.open();
  assert.equal(card.task.id, 'T1');
  assert.deepEqual(windows(), [0, pending], 'after a chat opened its task');
  assert.deepEqual(await chat.wait(), { refused: 'WORK_REQUEST_INVALID', status: 400 });
  assert.deepEqual(windows(), [0, pending], 'after a chat asked for a bell');
  assert.equal((await chat.save(card, 'Packing list: two shirts, socks, a jacket.')).status, 'saved');
  assert.deepEqual(windows(), [0, pending], 'after a chat saved its task');
  // Control: the first Claude Code window to connect after the press is counted, and ends the wait.
  await seat(world, 'claude').wait();
  assert.deepEqual(windows(), [1, null]);
  assert.equal(world.launches.length, 0);
});

// Review B1: the chat clock reads codex-app hand-offs only. On the codex-exec route, which the shipped product keeps until
// stage 2, a Codex run that SPIRALMESH started ends when the run ends or fails, never at the window or the result time.
test('Route (ii) control: a Codex run on the codex-exec route that stays open is never ended by the chat clock, past the window time or the result time', async t => {
  const world = place(t, { launcher: 'exec' });
  const run = world.open();
  assert.equal(run.runner.live().codexRoute, 'codex-exec', 'given a Codex launcher, SPIRALMESH starts Codex as before');
  // Two Codex runs that stay open and save nothing. In the first project the run opened the task; in the second the run
  // did not.
  const opened = approveCodexTask(run, { ask: PACKING });
  const unopened = approveCodexTask(run, { ask: PICNIC });
  const handOff = id => handOffs(run, id)[0];
  await until(() => [opened, unopened].every(id => handOff(id)?.state === 'started'), 'The Codex runs did not start.');
  const started = id => world.runs.find(item => item.assignmentId === handOff(id).id);
  const token = id => ({ 'x-spiralmesh-work-token': started(id).sessionToken });
  const codex = seat(world, 'codex');
  const card = await codex.open(handOff(opened).id, token(opened));
  assert.deepEqual([card.project?.id, card.task?.id, card.task?.ai], [opened, 'T1', 'codex'], JSON.stringify(card.refused));
  const now = () => [opened, unopened].map(id => [handOff(id).route, handOff(id).state, taskOf(run, id, 1).state, takeovers(run, id).length,
    run.brain.work.stillDispatched(handOff(id).id), started(id).signal.aborted]);
  const still = [['codex-exec', 'opened', 'dispatched', 0, true, false], ['codex-exec', 'started', 'dispatched', 0, true, false]];
  assert.deepEqual(now(), still);
  for (const [minutes, when] of [[11, 'eleven minutes: past the window time'], [35, 'forty-six minutes: past the result time']]) {
    world.pass(minutes);
    await tick(run);
    assert.deepEqual(now(), still, when);
    assert.equal(run.runner.live().codexRunning, 2, when);
  }
  // The run that opened the task still saves the result.
  const saved = await codex.save(card, 'Packing list: rain jacket, two shirts, socks.', undefined, token(opened));
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.equal(world.launches.length, 2);
});

// Review S5: with two projects, a second chat that named no task got the oldest open one and took that task over from the
// first chat, while the other project's task still waited for a chat.
// S22: a chat that names no task gets no new task at all, so the second chat opens its task by its own line.
test("Route (ii): a second Codex chat whose line has no code gets no task, neither the one no chat holds yet nor the first chat's; its own line opens its task, and the first chat still saves; after the owner's Stop, a chat's save is refused", async t => {
  const world = place(t);
  const run = world.open();
  const first = approveCodexTask(run, { ask: PACKING });
  const second = approveCodexTask(run, { ask: PICNIC });
  await until(() => taskOf(run, first, 1).state === 'dispatched' && taskOf(run, second, 1).state === 'dispatched', 'The tasks were not handed over.');
  const firstChat = seat(world, 'codex');
  // S19: tasks of two projects wait and no chat holds one, so the bare line opens nothing; the line with the first
  // project's code opens that project's task.
  assert.deepEqual(await firstChat.open(), { refused: 'WORK_PICK_A_PROJECT', status: 409 });
  const card = await firstChat.openCode(codeOf(run, first));
  assert.equal(card.project?.id, first, 'the task the line names');
  // The recheck of S5: the first chat opens again without naming a task and keeps its own, not the other project's.
  const again = await firstChat.open();
  assert.equal(again.project?.id, first, 'a chat that opens again keeps the task that chat holds');
  // The person types a line with no code in a second Codex chat while the other project's task still waits for a chat.
  // S22: that opens nothing. (S5 gave that chat the task no chat held yet: the one task that still waited, whichever
  // project the person meant.) No hand-off changes.
  const secondChat = seat(world, 'codex');
  const before = JSON.stringify([handOffs(run, first), handOffs(run, second)]);
  assert.deepEqual(await secondChat.openBody({}), { refused: 'WORK_PICK_A_PROJECT', status: 409 });
  assert.equal(JSON.stringify([handOffs(run, first), handOffs(run, second)]), before, 'nothing was opened and nothing was taken over');
  // The line of the second project, with its code, opens that project's task in the second chat.
  const other = await secondChat.openCode(codeOf(run, second));
  assert.equal(other.project?.id, second, "the task that line names, not the first chat's");
  const saved = await firstChat.save(again, 'Packing list: rain jacket, two shirts, socks.');
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.equal(work(run, first).state, 'finished');
  // Review S8: the owner stops the second project while the second chat holds the task. That chat's save is refused.
  run.runner.stopProject(second, {});
  assert.deepEqual(await secondChat.save(other, 'Shopping list: bread, cheese, apples.'), { refused: 'WORK_STOPPED', status: 409 });
  assert.deepEqual([work(run, second).state, taskOf(run, second, 1).state, handOffs(run, second).map(d => d.state)], ['stopped', 'stopped', ['stopped']]);
  assert.equal(world.launches.length, 0);
  assert.deepEqual([run.brain.integrity(first).ok, run.brain.integrity(second).ok], [true, true]);
});

// KIPP item 3 (0b31c150), the outside-source check on route (ii): a chat in the person's own Codex app reads the owner's
// files through SPIRALMESH only as the task that chat holds lists them, with the refusals a Claude Code window gets for the
// same calls (test/brain-owner-files.test.js): WORK_FILE_NOT_FOUND for a file or part the task does not list,
// WORK_OPEN_FIRST for a hand-off no chat opened yet, and WORK_OPEN_ELSEWHERE for a hand-off another chat holds.
test("Route (ii): a Codex chat reads only the owner's files listed for the task that chat holds; a file listed elsewhere or nowhere, and another project's files, are refused", async t => {
  const world = place(t);
  const run = world.open();
  // Two projects with a Codex task each. The second project's F1 is a different file, and the second has one more file,
  // so F3 is listed for the second project only.
  const first = approveCodexTask(run, { ask: PACKING, files: FILES });
  const second = approveCodexTask(run, { ask: PICNIC, files: [MENU, ...FILES] });
  await until(() => taskOf(run, first, 1).state === 'dispatched' && taskOf(run, second, 1).state === 'dispatched', 'The tasks were not handed over.');
  const [firstHandOff] = handOffs(run, first);
  const [secondHandOff] = handOffs(run, second);
  const chat = seat(world, 'codex');
  const card = await chat.open(firstHandOff.id);
  assert.deepEqual([card.project?.id, card.ownerFiles?.map(item => [item.file, item.name, item.parts])],
    [first, [['F1', 'trip.txt', 1], ['F2', 'facts.md', 1]]]);
  const missing = { refused: 'WORK_FILE_NOT_FOUND', status: 404 };
  assert.deepEqual(await chat.read(card, 'F3', 1), missing, 'F3 is listed for the other project only');
  assert.deepEqual(await chat.read(card, 'F4', 1), missing, 'F4 is listed for no project');
  assert.deepEqual(await chat.read(card, 'F1', 2), missing, 'F1 has one part');
  // The other project's hand-off: before any chat opened that task, and once another chat holds it.
  assert.deepEqual(await chat.read({ dispatch: secondHandOff.id }, 'F3', 1), { refused: 'WORK_OPEN_FIRST', status: 409 });
  const otherChat = seat(world, 'codex');
  const other = await otherChat.open(secondHandOff.id);
  assert.deepEqual([other.project?.id, other.ownerFiles?.map(item => [item.file, item.name])],
    [second, [['F1', 'menu.txt'], ['F2', 'trip.txt'], ['F3', 'facts.md']]]);
  assert.deepEqual(await chat.read(other, 'F3', 1), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 });
  assert.deepEqual(await otherChat.read(card, 'F1', 1), { refused: 'WORK_OPEN_ELSEWHERE', status: 409 });
  // The refused calls read nothing for either task: each chat must still read the files of the task that chat holds.
  assert.deepEqual(await chat.save(card, 'A list.'), { refused: 'WORK_READ_FILES_FIRST', status: 409 });
  assert.deepEqual(await otherChat.save(other, 'A list.'), { refused: 'WORK_READ_FILES_FIRST', status: 409 });
  // Under the same id, F1, each chat gets the file of the project whose task that chat holds.
  assert.deepEqual([(await chat.read(card, 'F1', 1)).text, (await otherChat.read(other, 'F1', 1)).text], [textOf(FILES[0]), MENU_TEXT]);
  await chat.readAll(card);
  await otherChat.readAll(other);
  assert.equal((await chat.save(card, 'Packing list: rain jacket, towels, two shirts.')).status, 'saved');
  assert.equal((await otherChat.save(other, 'Shopping list: bread, cheese, apples.')).status, 'saved');
  assert.equal(world.launches.length, 0);
  assert.deepEqual([run.brain.integrity(first).ok, run.brain.integrity(second).ok], [true, true]);
});

// S19 (Codex's two reproductions of 2026-12-13, and THE_BRIDGE's Open in Codex): the line on a project's page, and the
// link that writes it, carry a task code, the first 8 characters of the hand-off's id. A Codex chat that names a code gets
// that task or a refusal, never another task. A chat that names none is refused where the choice would lie between tasks of
// more than one project. Each refusal comes before a task card is made.
test("S19: the line of one project opens that project's Codex task and no other; a bare line between two projects, and the line of a stopped project, open nothing", async t => {
  const world = place(t);
  const run = world.open();
  const packing = approveCodexTask(run, { ask: PACKING });
  const picnic = approveCodexTask(run, { ask: PICNIC });
  await until(() => [packing, picnic].every(id => taskOf(run, id, 1).state === 'dispatched'), 'The tasks were not handed over.');
  const [older] = handOffs(run, packing);
  const [newer] = handOffs(run, picnic);
  assert.ok(older.event < newer.event, 'Packing was handed over first');
  // The code the screen shows is the first 8 characters of the hand-off's id.
  assert.deepEqual([codeOf(run, packing), codeOf(run, picnic)], [older.id.slice(0, 8), newer.id.slice(0, 8)]);
  assert.match(codeOf(run, picnic), /^[a-f0-9]{8}$/);
  assert.notEqual(codeOf(run, packing), codeOf(run, picnic));
  const states = () => [handOffs(run, packing)[0].state, handOffs(run, picnic)[0].state];
  const waitingStates = states();
  assert.equal(cardsMade(world), 0);
  const chat = seat(world, 'codex');
  // A bare line between two projects opens nothing: no task card is made and no hand-off changes.
  assert.deepEqual(await chat.open(), { refused: 'WORK_PICK_A_PROJECT', status: 409 });
  assert.deepEqual([states(), cardsMade(world)], [waitingStates, 0]);
  // The line of the newer project opens the newer project's task, though the older project's task waits too.
  const card = await chat.openCode(codeOf(run, picnic));
  assert.deepEqual([card.project?.id, card.dispatch], [picnic, newer.id]);
  assert.deepEqual([states(), cardsMade(world)], [[waitingStates[0], 'opened'], 1]);
  // That chat holds one task now, so its bare line keeps that task.
  assert.equal((await chat.open()).dispatch, newer.id);
  // The owner stops the newer project. Its line opens nothing now, by its code or by its hand-off, in any chat, and the
  // older project's task is never opened in its place.
  run.runner.stopProject(picnic, {});
  const other = seat(world, 'codex');
  for (const chatNow of [chat, other]) {
    assert.deepEqual(await chatNow.openCode(newer.id.slice(0, 8)), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
    assert.deepEqual(await chatNow.open(newer.id), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  }
  assert.deepEqual([handOffs(run, packing)[0].state, cardsMade(world)], [waitingStates[0], 1]);
  // Tasks of one project wait now, so a bare line opens that task, as before.
  const last = await other.open();
  assert.deepEqual([last.project?.id, last.dispatch], [packing, older.id]);
  assert.equal(world.launches.length, 0);
  assert.deepEqual([run.brain.integrity(packing).ok, run.brain.integrity(picnic).ok], [true, true]);
});

test('S19: a task code opens nothing once its task went to the backup or was saved, and a code no task has opens nothing', async t => {
  const world = place(t);
  const run = world.open();
  const moved = approveCodexTask(run, { ask: PACKING });
  await until(() => taskOf(run, moved, 1).state === 'dispatched', 'The task was not handed over.');
  const code = codeOf(run, moved);
  const chat = seat(world, 'codex');
  // No chat opens the task in time, so the backup, Claude Code, takes the task. The old line opens nothing.
  world.pass(11);
  await tick(run);
  await until(() => taskOf(run, moved, 1).dispatch?.route === 'claude-session', 'The task did not go to its backup.');
  // S21: the backup's hand-off has a task code of its own, for the Claude Code line. It is not the old one.
  assert.match(taskOf(run, moved, 1).dispatch.code, /^[a-f0-9]{8}$/);
  assert.notEqual(taskOf(run, moved, 1).dispatch.code, code);
  assert.deepEqual(await chat.openCode(code), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  assert.equal(cardsMade(world), 0);
  // A second project: the chat opens its task by the code and saves it. The same line then opens nothing.
  const done = approveCodexTask(run, { ask: PICNIC });
  await until(() => taskOf(run, done, 1).state === 'dispatched', 'The second task was not handed over.');
  const doneCode = codeOf(run, done);
  const card = await chat.openCode(doneCode);
  assert.equal(card.project?.id, done);
  assert.equal((await chat.save(card, 'Shopping list: bread, cheese, apples.')).status, 'saved');
  assert.deepEqual(await chat.openCode(doneCode), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  // A code of the right shape that no hand-off has.
  const unused = ['00000000', 'ffffffff', 'abcdef12'].find(item => ![code, doneCode].includes(item));
  assert.deepEqual(await chat.openCode(unused), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  assert.equal(world.launches.length, 0);
});

test('S19: a task code is 8 characters of 0 to 9 and a to f, whole; any other shape and any other body are refused as requests, and the code of a Codex task opens nothing in a Claude Code window', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run, { ask: PACKING });
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'The task was not handed over.');
  const code = codeOf(run, id);
  const chat = seat(world, 'codex');
  const invalid = { refused: 'WORK_REQUEST_INVALID', status: 400 };
  // The runner refuses each of these itself, at the workspace's door: not one of them reaches the store, which would
  // refuse it too. The store's open is watched for that.
  const reached = [];
  const storeOpen = run.brain.work.open;
  run.brain.work.open = (client, auth) => { reached.push([client, auth.code]); return storeOpen(client, auth); };
  for (const wrong of [code.toUpperCase() === code ? 'ABCDEF12' : code.toUpperCase(), code.slice(0, 7), code + '0', ' ' + code, code + ' ', code + '\n', '\t' + code,
    code.slice(0, 7) + 'g', '', 12345678, null, [code], { code }])
    assert.deepEqual(await chat.openBody({ code: wrong }), invalid, JSON.stringify(wrong));
  assert.deepEqual(await chat.openBody({ code, project: id }), invalid, 'nothing else travels with a code');
  assert.deepEqual(await chat.openBody({ project: id }), invalid);
  assert.deepEqual(reached, [], 'the runner refused every one of them before the store');
  // S21: a Claude Code window may name a code too, and the store answers it. This code names a Codex chat's task, which is
  // no Claude Code task: nothing opens.
  const claude = seat(world, 'claude');
  assert.deepEqual(await claude.openBody({ code }), { refused: 'WORK_TASK_CODE_STALE', status: 409 });
  assert.deepEqual(reached.splice(0), [['claude', code]]);
  // The watch works: a bare open by this chat does reach the store (and is answered there).
  run.brain.work.open = (client, auth) => { reached.push([client, auth.code]); throw Object.assign(Error('watched'), { code: 'WATCHED', status: 409 }); };
  assert.deepEqual([await chat.openBody({}), reached], [{ refused: 'WATCHED', status: 409 }, [['codex', undefined]]]);
  run.brain.work.open = storeOpen;
  assert.throws(() => run.brain.work.open('claude', { code, session: 'a'.repeat(32) }), { code: 'WORK_TASK_CODE_STALE' });
  assert.throws(() => run.brain.work.open('codex', { code: code + ' ', session: 'b'.repeat(32) }), { code: 'WORK_REQUEST_INVALID' });
  // None of that opened the task. The whole code does.
  assert.equal(cardsMade(world), 0);
  assert.equal((await chat.openCode(code)).project?.id, id);
  assert.equal(cardsMade(world), 1);
});

// S19, the reviewers' list (Codex's twelve runner checks of 2026-12-14 on the build before this slice, of which eight
// failed, and CASE's conditions of the same day). Tasks of two projects wait for a Codex chat. Whichever project was
// handed over first, and whichever of the two the person means: a line that names no task opens nothing; the line of the
// task that is meant opens that task, again and again, and one result is saved; and the line of a task that was stopped,
// saved, taken by the backup or handed off again opens nothing, in the chat that held the task and in a new one, while
// the other project's task stays exactly as it was.
const S19_ORDERS = [['packing first', [PACKING, PICNIC]], ['picnic first', [PICNIC, PACKING]]];
const S19_STALE = { refused: 'WORK_TASK_CODE_STALE', status: 409 };
// How many times the history says that a task moved from one Codex chat to another.
function movesOf(world) {
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'), { readOnly: true });
  try { return db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'task-chat-changed'").get().n; } finally { db.close(); }
}
async function s19Two(run, asks, olderMeant) {
  const ids = [];
  for (const ask of asks) {
    const id = approveCodexTask(run, { ask });
    await until(() => taskOf(run, id, 1).state === 'dispatched', 'A task was not handed over.');
    ids.push(id);
  }
  const [older, newer] = ids;
  assert.ok(handOffs(run, older)[0].event < handOffs(run, newer)[0].event, 'handed over in the order given');
  return olderMeant ? { meant: older, other: newer } : { meant: newer, other: older };
}

for (const [order, asks] of S19_ORDERS) for (const olderMeant of [false, true])
  test(`S19: two projects wait, ${order}, the ${olderMeant ? 'older' : 'newer'} one is meant: a bare line opens nothing, the line of the task opens that task again and again, and one result is saved`, async t => {
    const world = place(t);
    const run = world.open();
    const { meant, other } = await s19Two(run, asks, olderMeant);
    const states = () => [meant, other].map(id => handOffs(run, id)[0].state);
    const before = states();
    const chat = seat(world, 'codex');
    assert.deepEqual(await chat.open(), { refused: 'WORK_PICK_A_PROJECT', status: 409 });
    assert.deepEqual([states(), cardsMade(world)], [before, 0], 'nothing was claimed and no task card was made');
    const code = codeOf(run, meant);
    const card = await chat.openCode(code);
    assert.deepEqual([card.project?.id, card.dispatch], [meant, handOffs(run, meant)[0].id], 'the task the line names');
    assert.deepEqual([states(), cardsMade(world)], [['opened', before[1]], 1], "the other project's task was not touched");
    // The same line again in the same chat: the same hand-off and the same task card, and no second card.
    const again = await chat.openCode(code);
    assert.deepEqual([again.dispatch, again.delivery, cardsMade(world)], [card.dispatch, card.delivery, 1]);
    const text = 'A list with rain jacket, bread and two shirts.';
    const saved = await chat.save(card, text);
    assert.deepEqual([saved.status, saved.project], ['saved', meant], JSON.stringify(saved));
    assert.deepEqual(await chat.save(card, text), saved, 'the same save twice is one save');
    assert.deepEqual(['chatChanges' in work(run, meant), 'chatChanges' in run.brain.workReceipt(meant), movesOf(world)], [false, false, 0],
      'one chat held the task throughout: no move is recorded, and the receipt has no such member');
    assert.deepEqual([work(run, meant).state, taskOf(run, meant, 1).files.length, handOffs(run, meant).length], ['finished', 1, 1]);
    assert.deepEqual([work(run, other).state, handOffs(run, other)[0].state, taskOf(run, other, 1).files.length], ['working', before[1], 0]);
    assert.equal(world.launches.length, 0);
    assert.deepEqual([run.brain.integrity(meant).ok, run.brain.integrity(other).ok], [true, true]);
  });

// How the task that is meant stops being current. Each returns the chat that held the task, if one did.
const S19_CAUSES = {
  // The owner stops the project while a chat holds its task.
  async stopped({ world, run, meant, code }) {
    const holder = seat(world, 'codex');
    assert.equal((await holder.openCode(code)).project?.id, meant);
    run.runner.stopProject(meant, {});
    return { run, holder };
  },
  // A chat saves the task.
  async saved({ world, run, meant, code }) {
    const holder = seat(world, 'codex');
    const card = await holder.openCode(code);
    assert.equal((await holder.save(card, 'A finished list.')).status, 'saved');
    return { run, holder };
  },
  // No chat opens the task in time, so the backup, Claude Code, takes it. A chat holds the other project's task, so that
  // task has not stalled.
  async backup({ world, run, meant, other }) {
    const elsewhere = seat(world, 'codex');
    assert.equal((await elsewhere.openCode(codeOf(run, other))).project?.id, other);
    world.pass(11);
    await tick(run);
    await until(() => taskOf(run, meant, 1).dispatch?.route === 'claude-session', 'The task did not go to its backup.');
    return { run, holder: null };
  },
  // The owner closes SPIRALMESH before a chat opens the task, opens it again and starts the task again: a new hand-off,
  // with a new code. A chat holds the other project's task through the restart.
  async again({ world, run, meant, other, code }) {
    const elsewhere = seat(world, 'codex');
    assert.equal((await elsewhere.openCode(codeOf(run, other))).project?.id, other);
    run.close();
    const next = world.open();
    await tick(next);
    assert.deepEqual([taskOf(next, meant, 1).state, taskOf(next, meant, 1).reason], ['interrupted', 'WORKSPACE_RESTARTED']);
    next.brain.retryWork(meant, { task: 'T1', attempt: 1 }, 'owner');
    next.runner.schedule();
    await until(() => taskOf(next, meant, 1).state === 'dispatched', 'The task was not handed over again.');
    assert.notEqual(codeOf(next, meant), code, 'the new hand-off has a new code');
    return { run: next, holder: null, fresh: codeOf(next, meant) };
  },
};

for (const [order, asks] of S19_ORDERS) for (const olderMeant of [false, true]) for (const cause of Object.keys(S19_CAUSES))
  test(`S19: two projects wait, ${order}, the ${olderMeant ? 'older' : 'newer'} one is meant and its task is no longer current (${cause}): its line opens nothing, and the other project's task is never opened in its place`, async t => {
    const world = place(t);
    const first = world.open();
    const { meant, other } = await s19Two(first, asks, olderMeant);
    const code = codeOf(first, meant);
    const handOff = handOffs(first, meant)[0].id;
    const { run, holder, fresh } = await S19_CAUSES[cause]({ world, run: first, meant, other, code });
    const otherNow = () => { const d = handOffs(run, other)[0]; return [d.id, d.state, taskOf(run, other, 1).state, work(run, other).state]; };
    const before = [otherNow(), cardsMade(world)];
    for (const chat of [holder, seat(world, 'codex')].filter(Boolean)) {
      assert.deepEqual(await chat.openCode(code), S19_STALE, 'by the task code');
      assert.deepEqual(await chat.open(handOff), S19_STALE, 'by the hand-off');
    }
    assert.deepEqual([otherNow(), cardsMade(world)], before, "the other project's task is as it was, and no task card was made");
    // A task that was handed off again opens by its new line, and only that task.
    if (fresh) assert.deepEqual([(await seat(world, 'codex').openCode(fresh)).project?.id, otherNow()], [meant, before[0]]);
    assert.equal(world.launches.length, 0);
    assert.deepEqual([run.brain.integrity(meant).ok, run.brain.integrity(other).ok], [true, true]);
  });

// S19, the same list: the line sent in two chats (a double click on Open in Codex), the line after a restart, and the
// line after the owner recorded a decision. A second chat that sends the line holds the task from then on, as on every
// codex-app task (the person types the line again in a new chat when the first chat stopped; a Codex chat that the app
// started again has a new session id, so SPIRALMESH cannot tell it from a second chat). The first chat can then read,
// report and save nothing, and one result is saved.
test('S19: the same line in two Codex chats: the second chat holds the task, the first can save nothing, and one result is saved', async t => {
  const world = place(t);
  const run = world.open();
  const { meant, other } = await s19Two(run, S19_ORDERS[0][1], false);
  const code = codeOf(run, meant);
  const [one, two] = [seat(world, 'codex'), seat(world, 'codex')];
  const card = await one.openCode(code);
  const taken = await two.openCode(code);
  assert.deepEqual([taken.project?.id, taken.dispatch, taken.delivery, cardsMade(world)], [meant, card.dispatch, card.delivery, 1], 'one hand-off and one task card');
  const elsewhere = { refused: 'WORK_OPEN_ELSEWHERE', status: 409 };
  assert.deepEqual([await one.save(card, 'The first list.'), await one.blocked(card, 'The dates are missing.')], [elsewhere, elsewhere]);
  assert.equal((await two.save(taken, 'The second list.')).status, 'saved');
  assert.deepEqual(await one.save(card, 'The first list.'), { refused: 'WORK_ALREADY_SAVED', status: 409 }, 'a late save by the first chat changes nothing');
  assert.deepEqual([work(run, meant).state, taskOf(run, meant, 1).files.length, handOffs(run, meant).length], ['finished', 1, 1]);
  assert.deepEqual([await one.openCode(code), await two.openCode(code)], [S19_STALE, S19_STALE], 'a saved task opens for neither');
  // The move is one record: in the history, on the project view and in the work receipt, with the hand-off it is about.
  const record = [{ task: 'T1', attempt: 1, dispatch: card.dispatch }];
  const plainly = list => list.map(({ task, attempt, dispatch }) => ({ task, attempt, dispatch }));
  assert.deepEqual([movesOf(world), plainly(work(run, meant).chatChanges), plainly(run.brain.workReceipt(meant).chatChanges)], [1, record, record]);
  assert.match(run.brain.workReceipt(meant).chatChanges[0].at, /^20\d\d-\d\d-\d\dT/);
  assert.equal('chatChanges' in work(run, other), false, 'the other project has no such record');
  assert.deepEqual([work(run, other).state, handOffs(run, other)[0].state, cardsMade(world)], ['working', 'reserved', 1]);
  assert.equal(run.brain.integrity(meant).ok, true);
});

test('S19: after a restart of SPIRALMESH the line opens the same task in the same chat and in a new one, and after a decision the line opens the task with the new decision', async t => {
  const world = place(t);
  let run = world.open();
  const { meant, other } = await s19Two(run, S19_ORDERS[1][1], false);
  const code = codeOf(run, meant);
  const chat = seat(world, 'codex');
  const card = await chat.openCode(code);
  // The owner closes SPIRALMESH and opens it again. The other project's task, which no chat had opened, waits for the owner.
  run.close();
  run = world.open();
  await tick(run);
  assert.deepEqual([taskOf(run, other, 1).state, codeOf(run, meant)], ['interrupted', code], 'the opened task keeps its hand-off and its code');
  const same = await chat.openCode(code);
  assert.deepEqual([same.dispatch, same.delivery], [card.dispatch, card.delivery], 'the same chat, the same task card');
  // The Codex app was closed too: its chat comes back with a new session id, and the line still opens that task.
  const reopened = seat(world, 'codex');
  const back = await reopened.openCode(code);
  assert.deepEqual([back.project?.id, back.dispatch, back.delivery], [meant, card.dispatch, card.delivery]);
  assert.equal(movesOf(world), 1, 'the same chat opening again is no move; the chat with a new session id is one');
  // The owner records a decision. The card from before it saves nothing; the same line opens the task with the new decision.
  const decided = run.brain.decideWork(meant, { text: 'Pack for rain as well.' }, 'owner');
  const decision = decided.decisions.at(-1);
  assert.deepEqual(await reopened.save(back, 'A list without rain gear.'), { refused: 'WORK_CHANGED_REOPEN', status: 409 });
  const fresh = await reopened.openCode(code);
  assert.deepEqual([fresh.dispatch, fresh.decision.id], [card.dispatch, decision.id]);
  assert.notEqual(fresh.delivery, card.delivery);
  assert.equal((await reopened.save(fresh, 'A list with a rain jacket and an umbrella.')).status, 'saved');
  assert.deepEqual([work(run, meant).state, handOffs(run, meant).length], ['finished', 1]);
  assert.equal(world.launches.length, 0);
  assert.equal(run.brain.integrity(meant).ok, true);
});

// S19 (CASE's ask of 2026-12-14): a double click on Open in Codex, the line sent from two chats at the same moment. The
// store takes one open after the other, so one chat holds the task and the other is cut off at once: it reads no file,
// reports nothing and saves nothing. One task card, one saved result, one record of the move, and the other project's
// hand-off is as it was.
test('S19: a double click: the same line from two Codex chats at once leaves one holder, one saved result and one record of the move, and the other chat reads nothing more', async t => {
  const world = place(t);
  const run = world.open();
  const other = approveCodexTask(run, { ask: PICNIC });
  await until(() => taskOf(run, other, 1).state === 'dispatched', 'The first task was not handed over.');
  const meant = approveCodexTask(run, { ask: PACKING, files: FILES });
  await until(() => taskOf(run, meant, 1).state === 'dispatched', 'The second task was not handed over.');
  const code = codeOf(run, meant);
  const otherRow = () => JSON.stringify(handOffs(run, other)[0]);
  const before = otherRow();
  const chats = [seat(world, 'codex'), seat(world, 'codex')];
  const cards = await Promise.all(chats.map(chat => chat.openCode(code)));
  const handOff = handOffs(run, meant)[0].id;
  assert.deepEqual(cards.map(card => [card.project?.id, card.dispatch, card.delivery]), [0, 1].map(() => [meant, handOff, cards[0].delivery]), 'both got the one task card');
  assert.deepEqual([cardsMade(world), movesOf(world)], [1, 1]);
  const card = cards[0];
  // Exactly one chat reads the owner's files; the other is refused before it reads, reports or saves anything.
  const elsewhere = { refused: 'WORK_OPEN_ELSEWHERE', status: 409 };
  const reads = [];
  for (const chat of chats) reads.push(await chat.read(card, 'F1', 1));
  assert.deepEqual(reads.map(read => read.refused ?? 'read').sort(), ['WORK_OPEN_ELSEWHERE', 'read']);
  const holder = chats[reads.findIndex(read => !read.refused)];
  const cut = chats.find(chat => chat !== holder);
  assert.deepEqual([await cut.read(card, 'F2', 1), await cut.blocked(card, 'The trip dates are missing.'), await cut.save(card, 'The list of the chat that was cut off.')],
    [elsewhere, elsewhere, elsewhere]);
  await holder.readAll(card);
  const saved = await holder.save(card, 'Packing list: rain jacket, towels, two shirts.');
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.deepEqual(await cut.save(card, 'The list of the chat that was cut off.'), { refused: 'WORK_ALREADY_SAVED', status: 409 });
  assert.deepEqual([work(run, meant).state, taskOf(run, meant, 1).files.length, handOffs(run, meant).length, cardsMade(world), movesOf(world)], ['finished', 1, 1, 1, 1]);
  const receipt = run.brain.workReceipt(meant);
  assert.deepEqual(receipt.chatChanges.map(({ task, attempt, dispatch }) => ({ task, attempt, dispatch })), [{ task: 'T1', attempt: 1, dispatch: handOff }]);
  assert.deepEqual(receipt.steps.map(step => [step.task, step.saved.sha256]), [['T1', saved.sha256]], 'the one result in the receipt is the one the holder saved');
  assert.equal(otherRow(), before, "the other project's hand-off is as it was");
  assert.equal(world.launches.length, 0);
  assert.deepEqual([run.brain.integrity(meant).ok, run.brain.integrity(other).ok], [true, true]);
});
