// Beta 1.1 S21 (Codex's single-waiter case of 2026-12-14, with CASE's note on it): the Claude Code line names its task, the
// way the Codex line does since S19. The project screen shows the line with the task code of the hand-off (the first 8
// characters of its id); a Claude Code window that passes the code gets that task, or a refusal before any task card is
// made; a line with no code is refused where it would choose between tasks of more than one project. So the line of one
// project never opens the task of another: not the older project's while two wait, and not the next project's after the
// project the line was copied from was stopped.
//
// No AI runs here. In the first part a Claude Code window is this test speaking its calls to the runner with the seat's
// local ticket; in the second part it is the real bridge process (bin/terminal-mcp.mjs --brain-work --client claude)
// against a real workspace. The runner is given no Codex launcher, as in the shipped start, so a Codex task waits on
// the codex-app route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openBrain } from '../src/brain.js';
import { brainRunner } from '../src/brain-runner.js';
import { createApp } from '../src/server.js';

const PACKING = 'Write a packing list for a weekend trip';
const PICNIC = 'Write a shopping list for a picnic';
const TEA = 'Write a short guide to brewing green tea';
const ORDERS = [['packing first', [PACKING, PICNIC]], ['picnic first', [PICNIC, PACKING]]];
const STALE = { refused: 'WORK_TASK_CODE_STALE' };
const PICK_ONE = { refused: 'WORK_PICK_A_PROJECT' };
const INVALID = { refused: 'WORK_REQUEST_INVALID' };

async function until(check, reason, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

function place(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-claude-line-'));
  const brain = openBrain(dataDir, {});
  // The Open Claude Code button's stand-in opens nothing.
  const runner = brainRunner(brain, { dataDir, waitMs: 150, checkSource: async () => ({ ok: true }), openClaude: async () => {} });
  runner.start('http://127.0.0.1:9');
  t.after(() => { runner.close(); brain.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, brain, runner };
}

// A Claude Code window, or a chat in the person's own Codex app. line() is the line with no code, coded() the line with
// its task code, rung() a Claude Code window that names the hand-off a ring gave it (the developer option). A refusal
// comes back as its code.
function seatOf(run, client) {
  const session = randomBytes(16).toString('hex');
  const headers = dispatch => {
    const ticket = JSON.parse(readFileSync(path.join(run.dataDir, 'brain-work', client + '.json'), 'utf8'));
    return { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session, ...(dispatch ? { 'x-spiralmesh-work-dispatch': dispatch } : {}) };
  };
  const call = async (action, dispatch, body = {}) => {
    try { return await run.runner.handle(action, headers(dispatch), body); } catch (error) { return { refused: error.code }; }
  };
  const opened = card => (card.refused ? card : { ...card, opened: card.project.id });
  return { session,
    line: async () => opened(await call('open')),
    coded: async code => opened(await call('open', undefined, { code })),
    body: body => call('open', undefined, body),
    rung: async (dispatch, body = {}) => opened(await call('open', dispatch, body)),
    // Every part of every file the owner gave the project, as the tools read them before a save.
    async readAll(card) {
      for (const item of card.ownerFiles ?? [])
        for (let part = 1; part <= item.parts; part++)
          assert.equal((await call('read', card.dispatch, { file: item.file, part })).refused, undefined);
    },
    save: (card, more = {}) => call('save', card.dispatch, { delivery: card.delivery, text: 'The list.', ...more }) };
}

const taskOf = (run, id, n) => run.brain.project(id).work.tasks[n - 1];
const codeOf = (run, id, n = 1) => taskOf(run, id, n).dispatch.code;
const shown = (run, id, n = 1) => JSON.stringify(taskOf(run, id, n));
// What the history and the store hold: how many task cards were ever made, and the whole id of the hand-off a code names.
function inStore(run, sql, ...values) {
  const db = new DatabaseSync(path.join(run.dataDir, 'brain', 'brain.sqlite'), { readOnly: true });
  try { return db.prepare(sql).get(...values); } finally { db.close(); }
}
function allInStore(run, sql) {
  const db = new DatabaseSync(path.join(run.dataDir, 'brain', 'brain.sqlite'), { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); } finally { db.close(); }
}
const cardsMade = run => inStore(run, "SELECT count(*) AS n FROM events WHERE kind = 'task-delivered'").n;
const handOffOf = (run, code) => inStore(run, 'SELECT id FROM work_dispatches WHERE substr(id, 1, 8) = ?', code).id;
// The starter plan for the ask (Claude Code, Codex, Claude Code, Codex), approved once; its task 1 waits for Claude Code.
async function waits(run, ask) {
  const made = run.brain.createProject({ ask }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  await until(() => taskOf(run, made.project.id, 1).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  assert.deepEqual([taskOf(run, made.project.id, 1).ai, taskOf(run, made.project.id, 1).dispatch.route], ['claude', 'claude-session']);
  return made.project.id;
}

for (const [order, asks] of ORDERS) for (const meant of [0, 1])
  test('S21: two projects wait for Claude Code, ' + order + ', and the ' + (meant ? 'younger' : 'older') + ' one is meant: the page, the need and Home ' +
    'give each task its code, a line with no code opens nothing, the line with the code opens that task and only that one, and after the save it opens nothing', async t => {
    const run = place(t);
    const ids = [await waits(run, asks[0]), await waits(run, asks[1])];
    const codes = ids.map(id => codeOf(run, id));
    for (const code of codes) assert.match(code, /^[a-f0-9]{8}$/);
    assert.notEqual(codes[0], codes[1]);
    ids.forEach((id, i) => {
      assert.deepEqual(run.brain.work.needsOwner(id), { why: 'claude-line', task: 1, code: codes[i] });
      const row = run.brain.view().projects.find(item => item.id === id);
      assert.deepEqual([row.claudeLine, row.claudeCode], [1, codes[i]]);
    });
    const before = ids.map(id => shown(run, id));
    const window = seatOf(run, 'claude');
    // The line with no code: it would be a choice between two projects, so nothing opens and no card is made.
    assert.deepEqual(await window.line(), PICK_ONE);
    assert.equal(cardsMade(run), 0);
    assert.deepEqual(ids.map(id => shown(run, id)), before, 'both tasks are as they were');

    const card = await window.coded(codes[meant]);
    assert.equal(card.opened, ids[meant], 'the line opens the task its code names');
    assert.equal(card.dispatch.slice(0, 8), codes[meant], 'the code is the first 8 characters of the hand-off');
    assert.equal(shown(run, ids[1 - meant]), before[1 - meant], "the other project's task is as it was");
    assert.equal(cardsMade(run), 1);
    assert.equal((await window.coded(codes[meant])).opened, ids[meant], 'typed again, the same task');
    assert.equal(cardsMade(run), 1, 'and the same card');
    // S22: one task is open in this window and one is not opened. The line with no code shows this window the task it
    // holds, the same card, and never the other project's task. (S21 refused it here, as a choice between two projects.)
    assert.equal((await window.line()).opened, ids[meant]);
    assert.equal(cardsMade(run), 1, 'and the same card');
    assert.equal(shown(run, ids[1 - meant]), before[1 - meant]);

    assert.equal((await window.save(card)).status, 'saved');
    assert.deepEqual(await window.coded(codes[meant]), STALE, 'the line of a saved task opens nothing');
    assert.equal(shown(run, ids[1 - meant]), before[1 - meant]);
    // S22: one project waits for Claude Code now, and the line with no code opens nothing (S21 opened that project's task).
    assert.deepEqual(await window.line(), PICK_ONE);
    assert.deepEqual([shown(run, ids[1 - meant]), cardsMade(run)], [before[1 - meant], 1]);
    // Its own line opens it.
    assert.equal((await window.coded(codes[1 - meant])).opened, ids[1 - meant]);
    assert.equal(cardsMade(run), 2);
  });

for (const [order, asks] of ORDERS)
  test("S21, Codex's single-waiter case, " + order + ': the line copied from a project that was then stopped opens nothing, though one other project waits; ' +
    'S22: a line with no code opens nothing either, and that project opens by its own line', async t => {
    const run = place(t);
    const stopped = await waits(run, asks[0]);
    const saved = codeOf(run, stopped);
    run.runner.stopProject(stopped, {});
    assert.equal(run.brain.project(stopped).work.state, 'stopped');
    const waiting = await waits(run, asks[1]);
    const before = shown(run, waiting);
    const window = seatOf(run, 'claude');
    assert.deepEqual(await window.coded(saved), STALE);
    assert.equal(cardsMade(run), 0, 'no card was made');
    assert.equal(shown(run, waiting), before, "the waiting project's task is as it was");
    // S22: a line with no code names no task, and it opens nothing, also while the task of exactly one project waits.
    // (S21 opened that task here, though the line the person had was the one copied for the stopped project.)
    assert.deepEqual(await window.line(), PICK_ONE);
    assert.equal(cardsMade(run), 0, 'no card was made');
    assert.equal(shown(run, waiting), before, "the waiting project's task is as it was");
    assert.equal((await window.coded(codeOf(run, waiting))).opened, waiting);
    assert.equal(cardsMade(run), 1);
    assert.deepEqual(await window.coded(saved), STALE, 'still nothing for the stopped project');
  });

test('S21: a task code from a Claude Code window is 8 characters of 0 to 9 and a to f, whole; any other shape and any other body are refused at the door ' +
  'and never reach the store, and no call but the opening one takes a code', async t => {
  const run = place(t);
  const id = await waits(run, PACKING);
  const code = codeOf(run, id);
  const window = seatOf(run, 'claude');
  const reached = [];
  const storeOpen = run.brain.work.open;
  run.brain.work.open = (client, auth) => { reached.push([client, auth.code]); return storeOpen(client, auth); };
  for (const wrong of [code.toUpperCase() === code ? 'ABCDEF12' : code.toUpperCase(), code.slice(0, 7), code + '0', ' ' + code, code + ' ', code + '\n', '\t' + code,
    code.slice(0, 7) + 'g', '', 12345678, null, [code], { code }])
    assert.deepEqual(await window.body({ code: wrong }), INVALID, JSON.stringify(wrong));
  assert.deepEqual(await window.body({ code, project: id }), INVALID, 'nothing else travels with a code');
  assert.deepEqual(await window.body({ project: id }), INVALID);
  assert.deepEqual(reached, [], 'the runner refused every one of them before the store');
  // The watch works: the whole code does reach the store.
  run.brain.work.open = (client, auth) => { reached.push([client, auth.code]); throw Object.assign(Error('watched'), { code: 'WATCHED', status: 409 }); };
  assert.deepEqual([await window.body({ code }), reached], [{ refused: 'WATCHED' }, [['claude', code]]]);
  run.brain.work.open = storeOpen;
  // The store refuses a wrong shape itself, and a code on a call that reads or saves.
  for (const wrong of [code + ' ', code.slice(0, 7), 12345678])
    assert.throws(() => run.brain.work.open('claude', { code: wrong, session: window.session }), { code: 'WORK_REQUEST_INVALID' }, JSON.stringify(wrong));
  assert.throws(() => run.brain.work.readFile('claude', { code, session: window.session }, { file: 'F1', part: 1 }), { code: 'WORK_REQUEST_INVALID' });
  assert.equal(cardsMade(run), 0);
  assert.equal((await window.coded(code)).opened, id);
  assert.equal(cardsMade(run), 1);
});

test('S21: a code names a task of its own kind: the code of a Claude Code task opens nothing in a Codex chat, and the code of a Codex task opens nothing in a ' +
  'Claude Code window', async t => {
  const run = place(t);
  const first = await waits(run, PACKING);
  const second = await waits(run, PICNIC);
  const window = seatOf(run, 'claude');
  assert.equal((await window.save(await window.coded(codeOf(run, second)))).status, 'saved');
  await until(() => taskOf(run, second, 2).state === 'dispatched', 'Task 2 was not handed over.');
  assert.deepEqual([taskOf(run, second, 2).ai, taskOf(run, second, 2).dispatch.route], ['codex', 'codex-app']);
  const forClaude = codeOf(run, first);
  const forCodex = codeOf(run, second, 2);
  const chat = seatOf(run, 'codex');
  const before = [shown(run, first), shown(run, second, 2)];
  assert.deepEqual(await chat.coded(forClaude), STALE);
  assert.deepEqual(await window.coded(forCodex), STALE);
  assert.deepEqual([shown(run, first), shown(run, second, 2), cardsMade(run)], [...before, 1], 'nothing was opened');
  assert.equal((await chat.coded(forCodex)).opened, second);
  assert.equal((await window.coded(forClaude)).opened, first);
});

test('S21: a task that is open in another Claude Code window that is still there is not handed to a second window by its code, and a code of the right ' +
  'shape that no task has opens nothing', async t => {
  const run = place(t);
  const id = await waits(run, PACKING);
  const code = codeOf(run, id);
  const holder = seatOf(run, 'claude');
  assert.equal((await holder.coded(code)).opened, id);
  const other = seatOf(run, 'claude');
  assert.deepEqual(await other.coded(code), { refused: 'WORK_OPEN_ELSEWHERE' });
  const unused = ['00000000', 'ffffffff', 'abcdef12'].find(item => item !== code);
  assert.deepEqual(await holder.coded(unused), STALE);
  assert.equal(cardsMade(run), 1);
  assert.equal((await holder.coded(code)).opened, id, 'the window that holds the task opens it again');
});

test('S21: a project paused by a change of the goal opens nothing by its code, and opens again once its plan is kept', async t => {
  const run = place(t);
  const id = await waits(run, PACKING);
  const window = seatOf(run, 'claude');
  const goal = run.brain.view().goal;
  run.brain.setGoal({ text: 'Pack light: one bag for the whole trip.', baseVersion: goal.version }, 'owner');
  assert.deepEqual(await window.coded(codeOf(run, id)), { refused: 'WORK_PAUSED_GOAL_CHANGED' });
  assert.equal(cardsMade(run), 0);
  const now = run.brain.view().goal;
  run.brain.confirmWorkGoal(id, { goalVersion: now.version, goalSha256: now.sha256 }, 'owner');
  assert.equal((await window.coded(codeOf(run, id))).opened, id);
});

// CASE's acceptance list for S21 (2026-12-14): how the task that is meant stops being current while another project's
// task waits, a window that is gone, a project on hold, and the records of a run. Here time passes by hand, and open()
// gives a store and a runner on the same folder, as one run of the workspace has.
const MINUTE = 60_000;
function timed(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-claude-line-'));
  const world = { dataDir, skip: 0, opened: [] };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, now: world.now, stall: { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE }, waitMs: 150,
      checkSource: async () => ({ ok: true }), openClaude: async () => {} });
    runner.start('http://127.0.0.1:9');
    const run = { dataDir, brain, runner, close() { runner.close(); brain.close(); } };
    world.opened.push(run);
    return run;
  };
  t.after(() => {
    for (const run of world.opened) { try { run.close(); } catch { /* closed in the test */ } }
    rmSync(dataDir, { recursive: true, force: true });
  });
  return world;
}
const tick = async run => { run.runner.schedule(); await sleep(200); };

// How the task that is meant stops being current. Each gives the windows that were there, and the new line if there is one.
const CAUSES = {
  // The owner stops the project while a window holds its task.
  async stopped({ run, meant, code }) {
    const holder = seatOf(run, 'claude');
    assert.equal((await holder.coded(code)).opened, meant);
    run.runner.stopProject(meant, {});
    return { run, windows: [holder] };
  },
  // A window saves the task.
  async saved({ run, meant, code }) {
    const holder = seatOf(run, 'claude');
    assert.equal((await holder.save(await holder.coded(code))).status, 'saved');
    return { run, windows: [holder] };
  },
  // No window opens the task in time, so its backup, Codex, takes it. A window holds the other project's task, so that
  // task has not stalled.
  async backup({ world, run, meant, other }) {
    const elsewhere = seatOf(run, 'claude');
    assert.equal((await elsewhere.coded(codeOf(run, other))).opened, other);
    world.pass(11);
    await tick(run);
    await until(() => taskOf(run, meant, 1).dispatch?.route === 'codex-app', 'The task did not go to its backup.');
    return { run, windows: [elsewhere], fresh: ['codex', codeOf(run, meant)] };
  },
  // The owner closes SPIRALMESH before a window opens the task, opens it again and presses Continue the work: a new
  // hand-off, with a new code. A window holds the other project's task through the restart.
  async again({ world, run, meant, other, code }) {
    const elsewhere = seatOf(run, 'claude');
    assert.equal((await elsewhere.coded(codeOf(run, other))).opened, other);
    run.close();
    const next = world.open();
    await tick(next);
    assert.deepEqual([taskOf(next, meant, 1).state, taskOf(next, meant, 1).reason], ['interrupted', 'WORKSPACE_RESTARTED']);
    next.brain.retryWork(meant, { task: 'T1', attempt: 1 }, 'owner');
    next.runner.schedule();
    await until(() => taskOf(next, meant, 1).state === 'dispatched', 'The task was not handed over again.');
    assert.notEqual(codeOf(next, meant), code, 'the new hand-off has a new code');
    return { run: next, windows: [], fresh: ['claude', codeOf(next, meant)] };
  },
};

for (const [order, asks] of ORDERS) for (const olderMeant of [false, true]) for (const cause of Object.keys(CAUSES))
  test('S21: two projects wait for Claude Code, ' + order + ', the ' + (olderMeant ? 'older' : 'younger') + ' one is meant and its task is no longer current (' +
    cause + "): its line opens nothing, in the window that was there and in a new one, and the other project's task is never opened in its place", async t => {
    const world = timed(t);
    const first = world.open();
    const ids = [await waits(first, asks[0]), await waits(first, asks[1])];
    const [meant, other] = olderMeant ? ids : [ids[1], ids[0]];
    const code = codeOf(first, meant);
    const { run, windows, fresh } = await CAUSES[cause]({ world, run: first, meant, other, code });
    const before = [shown(run, other), cardsMade(run)];
    for (const window of [...windows, seatOf(run, 'claude')]) assert.deepEqual(await window.coded(code), STALE);
    assert.deepEqual([shown(run, other), cardsMade(run)], before, "the other project's task is as it was, and no task card was made");
    // A task that was handed off again opens by its new line, in a window or a chat of its own kind, and only that task.
    if (fresh) {
      assert.deepEqual(await seatOf(run, fresh[0] === 'claude' ? 'codex' : 'claude').coded(fresh[1]), STALE);
      assert.equal((await seatOf(run, fresh[0]).coded(fresh[1])).opened, meant);
      assert.equal(shown(run, other), before[0]);
    }
    assert.deepEqual([run.brain.integrity(meant).ok, run.brain.integrity(other).ok], [true, true]);
  });

// Invented files the owner gives a project.
const b64 = value => Buffer.from(value).toString('base64');
const FILES = [{ name: 'trip.txt', base64: b64('Trip notes (invented)\r\nTwo nights, one rainy day\r\n') },
  { name: 'facts.md', base64: b64('# Facts (invented)\n- The cabin has no towels\n') }];
const goneRecords = run => allInStore(run, "SELECT body FROM events WHERE kind = 'task-window-gone' ORDER BY seq").map(row => JSON.parse(row.body));

test('S21: a window that is gone no longer holds its task: the line with the code, typed in another window, moves the task there with one record, ' +
  'and that window starts with nothing read', async t => {
  const world = timed(t);
  const run = world.open();
  const made = run.brain.createProject({ ask: PACKING, files: FILES }, 'owner');
  const id = made.project.id;
  run.brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  await until(() => taskOf(run, id, 1).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  const code = codeOf(run, id);
  const first = seatOf(run, 'claude');
  const card = await first.coded(code);
  assert.equal(card.ownerFiles.length, 2);
  await first.readAll(card);
  const second = seatOf(run, 'claude');
  assert.deepEqual(await second.coded(code), { refused: 'WORK_OPEN_ELSEWHERE' }, 'the first window is still there');
  assert.deepEqual(goneRecords(run), []);
  // Three minutes without a call: the first window is gone.
  world.pass(3);
  const taken = await second.coded(code);
  assert.deepEqual([taken.opened, taken.dispatch, taken.delivery], [id, card.dispatch, card.delivery], 'the same hand-off and the same task card');
  assert.deepEqual(goneRecords(run), [{ task: 'T1', attempt: 1, dispatch: card.dispatch, takenBy: 'typed-line' }], 'the move is one record in the history');
  assert.equal(cardsMade(run), 1);
  assert.equal(codeOf(run, id), code, 'the line is the same line');
  assert.deepEqual(await second.save(taken), { refused: 'WORK_READ_FILES_FIRST' }, 'what the gone window read counts for nothing');
  assert.deepEqual(await first.save(card), { refused: 'WORK_OPEN_ELSEWHERE' }, 'the gone window can no longer save it');
  await second.readAll(taken);
  assert.equal((await second.save(taken)).status, 'saved');
  assert.equal(goneRecords(run).length, 1);
  assert.deepEqual([await first.coded(code), await second.coded(code)], [STALE, STALE]);
  assert.equal(run.brain.integrity(id).ok, true);
});

for (const held of [0, 1])
  test('S21: a project on hold does not stand in the way of another project (the ' + (held ? 'younger' : 'older') + ' of two is on hold): its own line opens ' +
    "nothing, and the other project's line opens that project's task", async t => {
    const run = place(t);
    const ids = [await waits(run, PACKING), await waits(run, PICNIC)];
    const codes = ids.map(id => codeOf(run, id));
    // Another program changes the record of one project's hand-off, so that project no longer matches its history.
    const db = new DatabaseSync(path.join(run.dataDir, 'brain', 'brain.sqlite'));
    try { db.prepare("UPDATE work_dispatches SET payer = 'api-billing' WHERE project = ?").run(ids[held]); } finally { db.close(); }
    assert.deepEqual(ids.map(id => run.brain.integrity(id).ok), [held !== 0, held !== 1]);
    const window = seatOf(run, 'claude');
    assert.deepEqual(await window.coded(codes[held]), { refused: 'BRAIN_INTEGRITY_HOLD' });
    // A line with no code still names no project.
    assert.deepEqual(await window.line(), PICK_ONE);
    assert.equal(cardsMade(run), 0);
    const card = await window.coded(codes[1 - held]);
    assert.equal(card.opened, ids[1 - held], "the other project's line opens its own task");
    assert.equal((await window.save(card)).status, 'saved');
    assert.equal(cardsMade(run), 1);
    assert.deepEqual(await window.coded(codes[held]), { refused: 'BRAIN_INTEGRITY_HOLD' }, 'the project on hold stays closed');
  });

// The records of a run. Its ids, its hashes of ids and its times differ from run to run, so each is replaced by its
// place in the order of first appearance; everything else must be the same, character for character.
function leveled(text) {
  const places = new Map();
  return text.replace(/\b[a-f0-9]{64}\b|\b[A-Z]-[a-f0-9]{8}\b|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, hit => {
    if (hit.endsWith('Z')) return '<time>';
    if (!places.has(hit)) places.set(hit, '<id ' + (places.size + 1) + '>');
    return places.get(hit);
  });
}
// One project worked to its end: the Claude Code window names each task by the code of the person's line, or by the
// hand-off itself, as a window that was rung does. (S22: a line with no code opens no new task, so no run is made of those.)
async function finished(t, withCode) {
  const run = place(t);
  const id = await waits(run, PACKING);
  const seats = { claude: seatOf(run, 'claude'), codex: seatOf(run, 'codex') };
  for (let n = 1; n <= 4; n++) {
    await until(() => taskOf(run, id, n).state === 'dispatched', 'Task ' + n + ' was not handed over.');
    const seat = seats[taskOf(run, id, n).ai];
    const card = seat === seats.claude && !withCode ? await seat.rung(handOffOf(run, codeOf(run, id, n))) : await seat.coded(codeOf(run, id, n));
    assert.equal(card.opened, id, JSON.stringify(card));
    const verdicts = card.save?.verdicts?.map(v => ({ task: v.task, check: v.check, passed: true }));
    assert.equal((await seat.save(card, verdicts ? { verdicts } : {})).status, 'saved');
  }
  await until(() => run.brain.project(id).work.state === 'finished', 'The work did not finish.');
  assert.equal(run.brain.integrity(id).ok, true);
  return { receipt: leveled(JSON.stringify(run.brain.workReceipt(id))),
    history: leveled(JSON.stringify(allInStore(run, 'SELECT actor, kind, body FROM events ORDER BY seq'))) };
}

test('S21: a task code leaves no trace in the records: a run whose Claude Code lines carried a code has the same history and the same receipt as a run ' +
  'whose windows named each hand-off itself, but for its ids and its times', async t => {
  const [bare, coded] = [await finished(t, false), await finished(t, true)];
  assert.match(bare.receipt, /"format":"spiralmesh-work-receipt\/2"/);
  assert.match(bare.receipt, /<id 1>/);
  assert.doesNotMatch(bare.receipt + bare.history, /[a-f0-9]{64}|\dT\d\d:/, 'every id and every time was leveled');
  assert.equal(coded.receipt, bare.receipt);
  assert.equal(coded.history, bare.history);
  assert.equal(JSON.parse(bare.history).filter(event => event.kind === 'task-delivered').length, 4);
});

// S22. Codex's measurements of 2026-12-14 on S20 and S21, and CASE's corrected item 4: (1) the line a person had before
// S21 is Continue this project with no code, and a client can drop a code; while exactly one project waited, that call
// opened the waiting project's task, whichever project the person meant. (2) A bell of the developer option that came for
// a task the owner then stopped opened the next project's task. The rule since S22, for both lines and for the ring: a
// call opens the task it names (by its code, or by the hand-off a bell gave) or nothing; a call that names no task gets
// only a task its own window or chat already holds.
const KIND_NAME = { claude: 'a Claude Code window', codex: 'a Codex chat' };
const POSITION = { claude: 1, codex: 2 };
// A project whose task waits for a seat of the kind: Claude Code's task 1, or Codex's task 2 once task 1 is saved.
async function waitsFor(run, kind, ask) {
  const id = await waits(run, ask);
  if (kind === 'claude') return id;
  const window = seatOf(run, 'claude');
  assert.equal((await window.save(await window.coded(codeOf(run, id)))).status, 'saved');
  await until(() => taskOf(run, id, 2).state === 'dispatched', 'Task 2 was not handed over.');
  assert.deepEqual([taskOf(run, id, 2).ai, taskOf(run, id, 2).dispatch.route], ['codex', 'codex-app']);
  return id;
}
const eventsMade = run => inStore(run, 'SELECT count(*) AS n FROM events').n;
const handOffRows = run => JSON.stringify(allInStore(run, 'SELECT id, state, session FROM work_dispatches ORDER BY event'));

for (const kind of ['claude', 'codex']) for (const [order, asks] of ORDERS)
  test('S22, ' + KIND_NAME[kind] + ', ' + order + ': the line with no code that the person had for a project that was then stopped opens nothing, though ' +
    'exactly one other project waits: no task card, no record, no hand-off changed; a call that lost its code is that same call; the waiting project opens ' +
    'by its own line', async t => {
    const run = place(t);
    const n = POSITION[kind];
    const stopped = await waitsFor(run, kind, asks[0]);
    const old = codeOf(run, stopped, n);
    run.runner.stopProject(stopped, {});
    assert.equal(run.brain.project(stopped).work.state, 'stopped');
    const waiting = await waitsFor(run, kind, asks[1]);
    const now = () => [shown(run, waiting, n), cardsMade(run), eventsMade(run), handOffRows(run)];
    const before = now();
    const seat = seatOf(run, kind);
    // The old instruction is the line with no code. A client that drops the code of the stopped project's line sends
    // that same call. Each is refused, at the runner and by the store itself.
    assert.deepEqual(await seat.line(), PICK_ONE);
    assert.deepEqual(await seat.body({}), PICK_ONE);
    assert.throws(() => run.brain.work.open(kind, { session: seat.session }), { code: 'WORK_PICK_A_PROJECT' });
    assert.throws(() => run.brain.work.open(kind, { session: seat.session, code: undefined, dispatch: undefined }), { code: 'WORK_PICK_A_PROJECT' });
    // The stopped project's own line, with its code.
    assert.deepEqual(await seat.coded(old), STALE);
    // Nothing is saved for the waiting task by a seat that opened no task, though it names the task's hand-off.
    const refusedSave = await seat.save({ dispatch: handOffOf(run, codeOf(run, waiting, n)), delivery: 'a'.repeat(64) });
    assert.equal(typeof refusedSave.refused, 'string', JSON.stringify(refusedSave));
    assert.deepEqual(now(), before, 'nothing was opened, recorded or changed');

    const card = await seat.coded(codeOf(run, waiting, n));
    assert.equal(card.opened, waiting, 'the line of the waiting project opens its task');
    assert.equal(cardsMade(run), before[1] + 1);
    // The seat holds that task now, so its line with no code shows it that same task card. Another seat's still opens nothing.
    const again = await seat.line();
    assert.deepEqual([again.opened, again.dispatch, again.delivery], [waiting, card.dispatch, card.delivery]);
    assert.equal(cardsMade(run), before[1] + 1, 'no second card');
    assert.deepEqual(await seatOf(run, kind).line(), kind === 'claude' ? { refused: 'WORK_OPEN_ELSEWHERE' } : PICK_ONE);
    assert.equal(run.brain.integrity(waiting).ok, true);
  });

test('S22: a line with no code takes no task over from a window that is gone; the line with the code does, and the window that came back still has its task ' +
  'until then', async t => {
  const world = timed(t);
  const run = world.open();
  const id = await waits(run, PACKING);
  const code = codeOf(run, id);
  const first = seatOf(run, 'claude');
  const card = await first.coded(code);
  // Three minutes without a call: the first window is gone, and the task waits for a line again.
  world.pass(3);
  const second = seatOf(run, 'claude');
  const before = [shown(run, id), handOffRows(run), eventsMade(run)];
  assert.deepEqual(await second.line(), PICK_ONE, 'S21 and earlier: this line took the task over');
  assert.deepEqual([shown(run, id), handOffRows(run), eventsMade(run)], before, 'nothing was taken over and nothing was recorded');
  // The first window is the holder still: its own line with no code shows it its task.
  assert.deepEqual([(await first.line()).delivery, goneRecords(run)], [card.delivery, []]);
  world.pass(3);
  const taken = await second.coded(code);
  assert.deepEqual([taken.opened, taken.dispatch, taken.delivery], [id, card.dispatch, card.delivery]);
  assert.deepEqual(goneRecords(run), [{ task: 'T1', attempt: 1, dispatch: card.dispatch, takenBy: 'typed-line' }]);
  assert.equal(run.brain.integrity(id).ok, true);
});

test('S22: a window that holds tasks of two projects is given neither by a line with no code; once it holds one, that line shows it that one, though ' +
  'another project has waited longer', async t => {
  const run = place(t);
  const ids = [await waits(run, PACKING), await waits(run, PICNIC), await waits(run, TEA)];
  const window = seatOf(run, 'claude');
  // The window opens the two younger tasks by their lines. The oldest task waits unopened throughout.
  const cards = [await window.coded(codeOf(run, ids[1])), await window.coded(codeOf(run, ids[2]))];
  assert.deepEqual(cards.map(card => card.opened), [ids[1], ids[2]]);
  const oldest = shown(run, ids[0]);
  assert.deepEqual(await window.line(), PICK_ONE);
  assert.equal(cardsMade(run), 2);
  assert.equal((await window.save(cards[0])).status, 'saved');
  // It holds the youngest task alone now. The line with no code gives it that one, never the task that waited longest.
  const again = await window.line();
  assert.deepEqual([again.opened, again.delivery], [ids[2], cards[1].delivery]);
  assert.deepEqual([shown(run, ids[0]), cardsMade(run)], [oldest, 2]);
});

test('S22: the ring of the developer option opens the task its bell names or nothing: an old bell is refused, also while exactly one project waits, and ' +
  "the code of the person's line beats a bell", async t => {
  const run = place(t);
  const first = await waits(run, PACKING);
  const window = seatOf(run, 'claude');
  const card = await window.coded(codeOf(run, first));
  assert.equal(card.opened, first);
  assert.equal((await window.save(card)).status, 'saved');
  const older = await waits(run, PICNIC);
  const younger = await waits(run, TEA);
  const before = [shown(run, older), shown(run, younger)];
  assert.deepEqual(await window.line(), PICK_ONE);
  // The store itself: a call that names nothing is one refusal; anything given as a hand-off that is no open Claude Code
  // hand-off is the other. None falls back to a task that waits.
  assert.throws(() => run.brain.work.open('claude', { session: window.session }), { code: 'WORK_PICK_A_PROJECT' });
  for (const dispatch of ['', 'zz', card.dispatch.slice(0, 63), card.dispatch, 'f'.repeat(64), null])
    assert.throws(() => run.brain.work.open('claude', { dispatch, session: window.session }), { code: 'WORK_TASK_CODE_STALE' }, String(dispatch));
  // An old bell (the saved task's hand-off). S21 and earlier gave the window the task that had waited longest.
  assert.deepEqual(await window.rung(card.dispatch), STALE);
  assert.deepEqual([shown(run, older), shown(run, younger), cardsMade(run)], [...before, 1], 'nothing was opened');
  // A bell names its hand-off: the younger project's bell opens the younger project's task, though the older has waited longer.
  assert.equal((await window.rung(handOffOf(run, codeOf(run, younger)))).opened, younger);
  assert.equal(shown(run, older), before[0]);
  // Exactly one project waits unopened now. The old bell still opens nothing, in this window and in a new one.
  assert.deepEqual(await window.rung(card.dispatch), STALE);
  assert.deepEqual(await seatOf(run, 'claude').rung(card.dispatch), STALE);
  assert.deepEqual([shown(run, older), cardsMade(run)], [before[0], 2]);
  // The person's line beats a bell: the code decides.
  assert.equal((await window.rung(card.dispatch, { code: codeOf(run, older) })).opened, older);
});

test('S22: a window that was rung for a task and has not opened it does not hold that task: its line with no code opens nothing, and its bell opens the task', async t => {
  const run = place(t);
  const id = await waits(run, PACKING);
  const window = seatOf(run, 'claude');
  const handOff = handOffOf(run, codeOf(run, id));
  run.brain.work.rung(handOff, window.session);
  assert.deepEqual([taskOf(run, id, 1).dispatch.state, inStore(run, 'SELECT session FROM work_dispatches WHERE id = ?', handOff).session], ['rung', window.session]);
  assert.deepEqual(await window.line(), PICK_ONE);
  assert.equal(cardsMade(run), 0);
  assert.equal((await window.rung(handOff)).opened, id);
  assert.equal(cardsMade(run), 1);
});

// The real bridge of a Claude Code window against a real workspace.
const script = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const HELLO = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } };
const PLAIN_SCHEMA = { type: 'object', properties: {}, additionalProperties: false };
const CODE_SCHEMA = { type: 'object', properties: { code: { type: 'string', pattern: '^[a-f0-9]{8}$' } }, additionalProperties: false };
const CODE_LINE = ' If the line the person typed gives a task code, pass it as code, exactly as written.';
const CODE_SHAPE = 'Nothing was opened: a task code is 8 characters, the digits 0 to 9 and the letters a to f. Pass the code exactly as the line the person typed gives it, or call continue_this_project with no code if the line gives none.';
const CODE_STALE = 'Nothing was opened: the task that line names is not waiting for Claude Code now. It was stopped, finished or handed off again. Tell the person to copy the line that the SPIRALMESH project page shows now. Do nothing more.';
// S22: a call that names no task opens no new task, whatever waits.
const PICK = 'Nothing was opened: the call named no task. If the line the person typed ends with a task code, call continue_this_project again and pass that code as code. If it does not, tell the person to copy the line from the page of the project they mean; that line ends with a task code. Do nothing else.';
const UNAVAILABLE = 'Project connection unavailable. Check that SPIRALMESH is open on this PC, then try again.';

// One cleanup list per test, run last in, first out: the bridges end first, then the workspace closes, then the folders go.
function cleanup(t) {
  const jobs = [];
  t.after(async () => { for (const job of jobs.reverse()) await job(); });
  return job => jobs.push(job);
}
function temp(later, prefix = 'brain-claude-line-bridge-') {
  const dir = mkdtempSync(path.join(path.resolve(os.tmpdir()), prefix));
  later(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// One bridge process, started with the Node.js that runs this test, without this PC's own hand-off variables.
function bridge(args, env = {}) {
  const clean = { ...process.env };
  delete clean.SPIRALMESH_HANDOFF_ASSIGNMENT;
  delete clean.SPIRALMESH_HANDOFF_TOKEN;
  const child = spawn(process.execPath, args, { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(child, 'exit').then(([code]) => code);
  child.stdin.on('error', () => {});
  child.stderr.resume();
  const messages = [];
  const waiting = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const w = waiting.find(item => item.match(message));
      if (w) { waiting.splice(waiting.indexOf(w), 1); w.resolve(message); } else messages.push(message);
    }
  });
  const next = (match, reason) => {
    const found = messages.find(match);
    if (found) { messages.splice(messages.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timed out waiting for ' + reason)), 10_000);
      waiting.push({ match, resolve: message => { clearTimeout(timer); resolve(message); } });
    });
  };
  let id = 0;
  const request = (method, params = {}) => {
    const n = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    return next(message => message.id === n, method);
  };
  const tool = async (name, args = {}) => {
    const answer = await request('tools/call', { name, arguments: args });
    return { isError: answer.result.isError, text: answer.result.content[0].text };
  };
  return { request, tool, next, async close() {
    child.stdin.end();
    const timer = new AbortController();
    const code = await Promise.race([exited, sleep(10_000, 'still running', { signal: timer.signal }).catch(() => 'cleared')]);
    timer.abort();
    if (code === 'still running') { child.kill(); await exited; }
  } };
}
// A Beta 1 workspace with no Codex launcher, and the owner's calls with his session and this origin.
async function workspace(later, dataDir, options = {}) {
  const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, profileDir: temp(later, 'brain-claude-line-profile-'),
    openClaudeWindow: async () => {}, workWaitMs: 150, ...options });
  later(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `claude-line-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  return { call };
}
// The starter plan, approved once by the owner: its task 1 is for Claude Code.
async function approveClaudeTask(call, ask) {
  const made = await call('POST', '/api/brain/projects', { ask });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const id = made.json.project.id;
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: made.json.plan.revision, sha256: made.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return id;
}

test("S21 bridge: a Claude Code window is told to pass the task code of the person's line, and passes it; the line of one project never opens another " +
  "project's task, and each refusal says what to tell the person", async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const { call } = await workspace(later, dataDir);
  const window = bridge([script, '--brain-work', '--client', 'claude', '--data-dir', dataDir]);
  later(() => window.close());
  const hello = await window.request('initialize', HELLO);
  assert.match(hello.result.instructions, /The person types that line in this window once for each task\. If the line gives a task code, pass it as code\. /);
  const offered = (await window.request('tools/list')).result.tools;
  assert.deepEqual(offered.map(item => item.name), ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked']);
  assert.deepEqual(offered[0].inputSchema, CODE_SCHEMA);
  assert.ok(offered[0].description.endsWith(CODE_LINE), offered[0].description);
  assert.ok(offered.slice(1).every(item => !item.description.includes('task code')));

  const packing = await approveClaudeTask(call, PACKING);
  const picnic = await approveClaudeTask(call, PICNIC);
  const task = async id => (await call('GET', `/api/brain/projects/${id}`)).json.work.tasks[0];
  await until(async () => (await task(packing)).state === 'dispatched' && (await task(picnic)).state === 'dispatched', 'The tasks were not handed over.');
  const codes = [(await task(packing)).dispatch.code, (await task(picnic)).dispatch.code];
  for (const code of codes) assert.match(code, /^[a-f0-9]{8}$/);
  assert.notEqual(codes[0], codes[1]);
  // Home's rows carry the same codes, for the line Home shows.
  const rows = (await call('GET', '/api/brain')).json.projects;
  assert.deepEqual([packing, picnic].map(id => rows.find(row => row.id === id).claudeCode), codes);
  const states = async () => [(await task(packing)).dispatch.state, (await task(picnic)).dispatch.state];
  const waitingStates = await states();
  assert.ok(waitingStates.every(state => state !== 'opened'), JSON.stringify(waitingStates));
  // A line with no code between two projects: nothing opens.
  assert.deepEqual(await window.tool('continue_this_project'), { isError: true, text: PICK });
  // A code of the wrong shape never reaches the workspace, and the window is told what a code looks like.
  for (const wrong of [codes[1].toUpperCase() === codes[1] ? 'ABCDEF12' : codes[1].toUpperCase(), codes[1] + '.', ' ' + codes[1], codes[1].slice(0, 7), 12345678, ''])
    assert.deepEqual(await window.tool('continue_this_project', { code: wrong }), { isError: true, text: CODE_SHAPE }, JSON.stringify(wrong));
  // Any other argument is refused as before, with or without a code.
  for (const args of [{ project: picnic }, { code: codes[1], project: picnic }])
    assert.deepEqual(await window.tool('continue_this_project', args), { isError: true, text: UNAVAILABLE }, JSON.stringify(args));
  assert.deepEqual(await states(), waitingStates, 'nothing was opened so far');
  // The line of the picnic project opens the picnic task, though the packing task has waited longer.
  const opened = await window.tool('continue_this_project', { code: codes[1] });
  assert.equal(opened.isError, false, opened.text);
  assert.equal(JSON.parse(opened.text).project.id, picnic);
  assert.deepEqual(await states(), [waitingStates[0], 'opened']);
  // The owner stops the picnic project. Its line opens nothing now, and never the packing task.
  assert.equal((await call('POST', `/api/brain/projects/${picnic}/work/stop`, {})).status, 200);
  assert.deepEqual(await window.tool('continue_this_project', { code: codes[1] }), { isError: true, text: CODE_STALE });
  assert.equal((await task(packing)).dispatch.state, waitingStates[0]);
  // S22: exactly one project waits now, and the window holds no open task. The line the person had before S21, with no
  // code, opens nothing, and the window is told what to tell the person. (S21 opened the packing task here.)
  assert.deepEqual(await window.tool('continue_this_project'), { isError: true, text: PICK });
  assert.equal((await task(packing)).dispatch.state, waitingStates[0], 'the packing task is as it was');
  // The packing line opens the packing task.
  const second = await window.tool('continue_this_project', { code: codes[0] });
  assert.equal(second.isError, false, second.text);
  assert.equal(JSON.parse(second.text).project.id, packing);
  // The window holds that task: asked again with no code, it gets the same task card.
  const again = await window.tool('continue_this_project');
  assert.equal(again.isError, false, again.text);
  assert.equal(JSON.parse(again.text).delivery, JSON.parse(second.text).delivery);
});

test('S21 bridge: the developer option tells its window the same, and a Codex run that SPIRALMESH starts itself is offered no code and passes none', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  await workspace(later, dataDir);
  const rung = bridge([script, '--brain-work-ring', '--client', 'claude', '--data-dir', dataDir]);
  later(() => rung.close());
  const hello = await rung.request('initialize', HELLO);
  assert.match(hello.result.instructions, /^When SPIRALMESH rings, or when asked to continue this project, call continue_this_project and do only the task it gives\. If the line the person typed gives a task code, pass it as code\. /);
  assert.deepEqual((await rung.request('tools/list')).result.tools[0].inputSchema, CODE_SCHEMA);

  const plain = bridge([script, '--brain-work', '--client', 'codex', '--data-dir', dataDir],
    { SPIRALMESH_HANDOFF_ASSIGNMENT: 'a'.repeat(64), SPIRALMESH_HANDOFF_TOKEN: 'b'.repeat(64) });
  later(() => plain.close());
  const plainHello = await plain.request('initialize', { ...HELLO, clientInfo: { name: 'codex-mcp-client', version: 'test' } });
  // No person types a line to that run: its instructions are as they were, with no word of a code.
  assert.match(plainHello.result.instructions, /^When SPIRALMESH rings, or when asked to continue this project, call continue_this_project and do only the task it gives\. Only the goal, /);
  assert.doesNotMatch(plainHello.result.instructions, /task code/);
  const offered = (await plain.request('tools/list')).result.tools;
  assert.deepEqual(offered[0].inputSchema, PLAIN_SCHEMA);
  assert.ok(!offered[0].description.includes('task code'));
  // A code is an argument this bridge refuses itself, like any other: nothing goes to the workspace.
  assert.deepEqual(await plain.tool('continue_this_project', { code: 'abcdef12' }), { isError: true, text: UNAVAILABLE });
  assert.deepEqual(await plain.tool('continue_this_project', { code: 'not a code' }), { isError: true, text: UNAVAILABLE });
});

// S22, the developer option's ring, through the real bridge of a ring window against a real workspace that rings.
const NOTHING = 'There is no SPIRALMESH task for you right now. Do nothing more.';
const OPEN_FIRST = 'Open the task with continue_this_project first, then save with the delivery id it gives you.';
const BELL_STALE = 'Nothing was opened: the task SPIRALMESH rang this window for is not waiting for Claude Code now. It was stopped, finished or handed off again. Do nothing for that ring.';
const BELL_NEXT = ' Another ring is waiting: call continue_this_project again for it.';
const bellFor = (window, project) => window.next(message => message.method === 'notifications/claude/channel' && message.params.meta.project === project &&
  message.params.meta.attempt !== undefined, 'the bell for ' + project);
async function ringWindow(t) {
  const later = cleanup(t);
  const dataDir = temp(later);
  const { call } = await workspace(later, dataDir, { claudeRing: true });
  const window = bridge([script, '--brain-work-ring', '--client', 'claude', '--data-dir', dataDir]);
  later(() => window.close());
  await window.request('initialize', HELLO);
  const task = async id => (await call('GET', `/api/brain/projects/${id}`)).json.work.tasks[0];
  const stop = async id => assert.equal((await call('POST', `/api/brain/projects/${id}/work/stop`, {})).status, 200);
  return { call, window, task, stop };
}

test("S22 bridge, Codex's delayed-bell case: a ring window that was rung for a project the owner then stopped is given nothing for that bell, and never the " +
  "next project's task in its place: no task card and no file. The next bell stays, and opens its own task", async t => {
  const { call, window, task, stop } = await ringWindow(t);
  const packing = await approveClaudeTask(call, PACKING);
  await bellFor(window, packing);
  // Claude Code does not open the task yet. The owner stops that project and approves another, and its bell comes too.
  await stop(packing);
  const picnic = await approveClaudeTask(call, PICNIC);
  await bellFor(window, picnic);
  assert.equal((await task(picnic)).dispatch.state, 'rung');
  // Claude Code answers the first bell now. S21 and earlier answered with the picnic task's card.
  assert.deepEqual(await window.tool('continue_this_project'), { isError: true, text: BELL_STALE + BELL_NEXT });
  assert.equal((await task(picnic)).dispatch.state, 'rung', 'the next project was not opened in its place');
  assert.deepEqual(await window.tool('read_project_file', { file: 'F1', part: 1 }), { isError: true, text: OPEN_FIRST }, 'no file without a task');
  assert.deepEqual(await window.tool('save_task_result', { delivery: 'a'.repeat(64), text: 'x' }), { isError: true, text: OPEN_FIRST });
  // The stale bell is gone from the window, and only that one: the next call answers the picnic bell with the picnic task.
  const opened = await window.tool('continue_this_project');
  assert.equal(opened.isError, false, opened.text);
  assert.equal(JSON.parse(opened.text).project.id, picnic);
  assert.equal((await task(picnic)).dispatch.state, 'opened');
  // Asked again, the window gets the task it holds.
  assert.equal(JSON.parse((await window.tool('continue_this_project')).text).delivery, JSON.parse(opened.text).delivery);
});

test('S22 bridge: a stale bell with no other bell waiting says so and no more; a typed line whose code is stale is told so in the words for a line, and the ' +
  "window's live bell stays", async t => {
  const { call, window, task, stop } = await ringWindow(t);
  const packing = await approveClaudeTask(call, PACKING);
  await bellFor(window, packing);
  const old = (await task(packing)).dispatch.code;
  await stop(packing);
  assert.deepEqual(await window.tool('continue_this_project'), { isError: true, text: BELL_STALE });
  // No bell is left, so a call with no code names no task. Nothing waits for Claude Code, and the window is told that.
  assert.deepEqual(await window.tool('continue_this_project'), { isError: true, text: NOTHING });
  const picnic = await approveClaudeTask(call, PICNIC);
  await bellFor(window, picnic);
  // The person types the stopped project's old line, with its code, into this window. The code decides: nothing opens,
  // and the picnic bell is not used up.
  assert.deepEqual(await window.tool('continue_this_project', { code: old }), { isError: true, text: CODE_STALE });
  assert.equal((await task(picnic)).dispatch.state, 'rung');
  const opened = await window.tool('continue_this_project');
  assert.equal(opened.isError, false, opened.text);
  assert.equal(JSON.parse(opened.text).project.id, picnic);
});
