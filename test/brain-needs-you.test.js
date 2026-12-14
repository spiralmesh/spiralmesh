// Candidate 4 review, Tally's ruling F2 (a): a labeled action that is due shows as needing the person. On route (ii) a Codex
// task handed to the person's own Codex app moves only when the person types the one line in a Codex chat, so until a chat
// opens it the store counts it as needing the owner (src/brain-work.js needsOwner), and the Home row says so with the task's
// number (src/brain.js view, codexChat). The need ends when a chat opens the task, when the backup takes it, when the owner
// stops the work, or when a goal change pauses the work (then his goal decision comes first). Control: a Codex run on the
// codex-exec route never counts. Beta 1.1 (design 1, ruling R5): by default no Claude Code window is rung, so a Claude Code
// task that no window has opened moves only when the person types the line in a Claude Code window. Until a window opens
// it the store counts it as claude-line with the task's number, and the Home row carries claudeLine. That includes a task
// a window was rung for (the developer option; S8): the bell may go unheard, and the project screen says Needs you then.
// A task a window holds does not count.
//
// No AI runs here. A Codex chat and a Claude Code window are this test speaking their calls to the runner with the seat's
// local ticket, as SPIRALMESH's tools do (test/brain-codex-app.test.js). Time is simulated: the store and the runner read one
// clock, and the test ticks the runner by hand. No Codex or Claude Code program is started: the default route has no Codex
// launcher, and the codex-exec control's stand-in launcher starts nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { openBrain } from '../src/brain.js';
import { brainRunner } from '../src/brain-runner.js';
import { shownLine } from './typed-line.mjs';

const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };
const ASK = 'Write a short guide to brewing green tea';
const PACKING = 'Write a packing list for a weekend trip';
const PICNIC = 'Write a shopping list for a picnic';

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// One store folder and one clock; open() gives a store and a runner, as one run of the workspace has. exec: the codex-exec
// route, with a stand-in for the Codex app whose runs start nothing and stay open until stopped.
function place(t, { exec = false } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-needs-you-'));
  const world = { dataDir, skip: 0, runs: [], opened: [], run: null };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, claudeRing: true, now: world.now, stall: STALL, waitMs: 150, checkSource: async () => ({ ok: true }),
      openClaude: async () => {},
      ...(exec ? { prepareCodex: async () => ({ async start(started) {
        await started.beforeSpawn?.();
        world.runs.push(started);
        return { completion: new Promise(resolve => started.signal?.addEventListener('abort', () => resolve({ state: 'stopped' }), { once: true })) };
      } }) } : {}) });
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
// ('codex'). A refusal comes back as its code and status.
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
    // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
    wait: () => call('wait', undefined, {}, { 'x-spiralmesh-work-ring': '1' }),
    // A plain window (the default) asks without the ring header, so nothing is rung for it.
    ask: () => call('wait'),
    // S22: with no hand-off named, the seat sends the task code of the line the page shows.
    open: (dispatch, extra) => call('open', dispatch, dispatch ? {} : shownLine(world.run.brain, client), extra),
    // A line with no code.
    bare: () => call('open'),
    save: (card, text, verdicts) => call('save', card.dispatch, { delivery: card.delivery, text, ...(verdicts ? { verdicts } : {}) }),
  };
}
const passAll = card => card.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));
async function claudeDoes(window, text) {
  let ring = null;
  await until(async () => { ring = (await window.wait()).ring; return ring; }, 'Claude Code was not rung.');
  const card = await window.open(ring.dispatch);
  assert.equal(card.refused, undefined, JSON.stringify(card));
  assert.equal((await window.save(card, text, card.save.verdicts ? passAll(card) : undefined)).status, 'saved');
}

// The starter plan for the ask (Claude Code, Codex, Claude Code, Codex), approved once.
function approve(run, ask = ASK) {
  const made = run.brain.createProject({ ask }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}
// A one-task plan for Codex, with Claude Code as its backup, approved once.
function approveCodexTask(run, ask = PACKING) {
  const made = run.brain.createProject({ ask }, 'owner');
  const goal = run.brain.view().goal;
  const revised = run.brain.revisePlan(made.project.id, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the list', reason: 'Codex writes the list.',
      checks: ['It names every item once.'] }], leftOut: [], unchecked: ['T1'] }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 2, sha256: revised.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}

const taskOf = (run, id, n) => run.brain.project(id).work.tasks[n - 1];
const takeovers = (run, id) => run.brain.project(id).work.takeovers.map(item => [item.task, item.from, item.to, item.reason]);
const tick = async run => { run.runner.schedule(); await sleep(200); };
// What the store says the owner owes, and the Home row: [needsYou]; when the line for a Codex chat is due,
// [needsYou, codexChat]; when the line for a Claude Code window is due, [needsYou, { claudeLine }].
// S19: while the line for a Codex chat is due, the store also gives that task's code, the first 8 characters of the
// hand-off's id, and Home's row carries it as codexCode. need() checks both and gives the rest, as before.
const need = (run, id) => {
  const { code, ...rest } = run.brain.work.needsOwner(id) || {};
  const home = row(run, id);
  if (rest.why === 'codex-chat') {
    const waiting = run.brain.work.exportRows().workDispatches.filter(d => d.project === id && d.route === 'codex-app' && d.state === 'reserved');
    assert.deepEqual([waiting.length, code, home.held ? code : home.codexCode], [1, waiting[0].id.slice(0, 8), code]);
  } else if (rest.why === 'claude-line') {
    // S21: the same for the line typed in a Claude Code window: the code of the one Claude Code hand-off that no window
    // has opened, and Home's row carries it as claudeCode.
    const waiting = run.brain.work.exportRows().workDispatches.filter(d => d.project === id && d.route === 'claude-session' &&
      ['reserved', 'started', 'rung'].includes(d.state));
    assert.deepEqual([waiting.length, code, home.held ? code : home.claudeCode, Object.hasOwn(home, 'codexCode')], [1, waiting[0].id.slice(0, 8), code, false]);
  } else assert.deepEqual([code, Object.hasOwn(home ?? {}, 'codexCode'), Object.hasOwn(home ?? {}, 'claudeCode')], [undefined, false, false]);
  return run.brain.work.needsOwner(id) === false ? false : rest;
};
const row = (run, id) => run.brain.view().projects.find(item => item.id === id);
const home = (run, id) => { const r = row(run, id); return [r.needsYou, ...(Object.hasOwn(r, 'codexChat') ? [r.codexChat] : []),
  ...(Object.hasOwn(r, 'claudeLine') ? [{ claudeLine: r.claudeLine }] : [])]; };
const dispatched = (run, id, n) => until(() => taskOf(run, id, n).state === 'dispatched', 'Task ' + n + ' was not handed over.');

test("F2 store: a Codex task handed to the person's own Codex app that no Codex chat has opened needs the owner, named by its task number on Home; the need ends when a chat opens the task", async t => {
  const world = place(t);
  const run = world.open();
  assert.equal(run.runner.live().codexRoute, 'codex-app');
  const id = approve(run);
  // Task 1 is Claude Code's and no window has opened it: its own line is due (Beta 1.1, ruling R5), and Home names task 1.
  await dispatched(run, id, 1);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'a Claude Code task');
  await claudeDoes(seat(world, 'claude'), 'Brief: a one-page guide to green tea.');
  // Task 2 is for Codex and waits for a chat: the line is due, and Home names task 2.
  await dispatched(run, id, 2);
  assert.deepEqual([taskOf(run, id, 2).dispatch.route, taskOf(run, id, 2).dispatch.state], ['codex-app', 'reserved']);
  assert.deepEqual(need(run, id), { why: 'codex-chat', task: 2 });
  assert.deepEqual(home(run, id), [true, 2]);
  // The person types the line, and a chat opens task 2: the need ends.
  const chat = seat(world, 'codex');
  const card = await chat.open();
  assert.equal(card.task?.id, 'T2', JSON.stringify(card));
  assert.equal(taskOf(run, id, 2).dispatch.state, 'opened');
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'a chat opened task 2');
  assert.equal((await chat.save(card, 'Checked task 1: both points are there.', passAll(card))).status, 'saved');
  // Task 3 is Claude Code's again, and Home names task 3; then task 4 is for Codex, and Home names task 4.
  await dispatched(run, id, 3);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 3 }, [true, { claudeLine: 3 }]]);
  await claudeDoes(seat(world, 'claude'), '# Green tea\n\nHeat the water to 80 C and steep for 2 minutes.\n');
  await dispatched(run, id, 4);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 4 }, [true, 4]]);
  const second = seat(world, 'codex');
  const card4 = await second.open();
  assert.equal(card4.task?.id, 'T4', JSON.stringify(card4));
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'a chat opened task 4');
  assert.equal((await second.save(card4, 'Checked task 3: it follows the brief.', passAll(card4))).status, 'saved');
  assert.equal(run.brain.project(id).work.state, 'finished');
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'finished');
  assert.equal(run.brain.integrity(id).ok, true);
});

test('F2 store: the need for the line typed in a Codex chat ends when the backup takes the task, and when the owner stops the work', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await dispatched(run, id, 1);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 1 }, [true, 1]]);
  world.pass(9);
  await tick(run);
  assert.deepEqual(need(run, id), { why: 'codex-chat', task: 1 }, 'nine minutes: the line is still due');
  // No chat opened task 1 within the window time: its backup, Claude Code, takes it under the one approval.
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'Task 1 did not go to its backup.');
  assert.deepEqual(takeovers(run, id), [['T1', 'codex', 'claude', 'CODEX_CHAT_NOT_OPEN']]);
  await until(() => taskOf(run, id, 1).dispatch?.route === 'claude-session', 'Task 1 was not handed to Claude Code.');
  // The line for a Codex chat is no longer due. Claude Code has the task now and no window has opened it, so the line for
  // a Claude Code window is due instead (Beta 1.1, ruling R5).
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'the backup took the task');
  // A second project's Codex task waits for a chat; the owner stops that work.
  const other = approveCodexTask(run, PICNIC);
  await dispatched(run, other, 1);
  assert.deepEqual([need(run, other), home(run, other)], [{ why: 'codex-chat', task: 1 }, [true, 1]]);
  run.runner.stopProject(other, {});
  assert.equal(run.brain.project(other).work.state, 'stopped');
  assert.deepEqual([need(run, other), home(run, other)], [false, [false]], 'stopped');
  assert.deepEqual([run.brain.integrity(id).ok, run.brain.integrity(other).ok], [true, true]);
});

test("F2 store: a goal change pauses the work, so the owner's goal decision comes first and no line is offered; after Keep this plan the line is due again; a decision the owner records leaves it due", async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await dispatched(run, id, 1);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 1 }, [true, 1]]);
  // A decision the owner records leaves the task where it is: it still waits for the line.
  run.brain.decideWork(id, { text: 'Pack for rain as well.' }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 1 }, [true, 1]], 'after a decision');
  // The goal changes: the work pauses, no chat can open its task, and the owner's goal decision comes first.
  const before = run.brain.view().goal;
  run.brain.setGoal({ text: 'Pack light: one bag for the whole trip.', baseVersion: before.version }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'decide' }, [true]], 'paused: no line is offered');
  // S22: a line with no code finds nothing waiting; the line copied before the goal changed, with its code, is told why.
  const pausedChat = seat(world, 'codex');
  assert.deepEqual(await pausedChat.bare(), { refused: 'WORK_NOTHING_FOR_YOU', status: 404 }, 'no chat opens paused work');
  assert.deepEqual(await pausedChat.open(), { refused: 'WORK_PAUSED_GOAL_CHANGED', status: 409 }, 'nor does the line with its code');
  // Keep this plan under the new goal: the line is due again.
  const goal = run.brain.view().goal;
  run.brain.confirmWorkGoal(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 1 }, [true, 1]], 'after Keep this plan');
  assert.equal(run.brain.integrity(id).ok, true);
});

test('F2 store control: nothing on the codex-exec route counts: a Codex run SPIRALMESH started, before and after the run opens its task', async t => {
  const world = place(t, { exec: true });
  const run = world.open();
  assert.equal(run.runner.live().codexRoute, 'codex-exec');
  const id = approveCodexTask(run);
  await until(() => world.runs.length === 1, 'The Codex run did not start.');
  assert.equal(taskOf(run, id, 1).dispatch.route, 'codex-exec');
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'a Codex run SPIRALMESH started');
  const started = world.runs[0];
  const card = await seat(world, 'codex').open(started.assignmentId, { 'x-spiralmesh-work-token': started.sessionToken });
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'the run opened its task');
});

// Beta 1.1 (design 1, ruling R5, store side). Before 1.1 this was the control that no Claude Code task counts in the store.
test('R5 store: a Claude Code task that no window has opened needs the owner as claude-line, named by its task number on Home, also while a plain window asks; the need ends when the typed line opens the task; a task a window was rung for counts until that window opens it', async t => {
  // The default: a plain window asks and is not rung, so the task stays reserved and the line stays due.
  const world = place(t);
  const run = world.open();
  const id = approve(run);
  await dispatched(run, id, 1);
  assert.deepEqual([taskOf(run, id, 1).dispatch.route, taskOf(run, id, 1).dispatch.state], ['claude-session', 'reserved']);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'no Claude Code window has the task');
  const plain = seat(world, 'claude');
  assert.deepEqual(await plain.ask(), { ring: null });
  assert.equal(taskOf(run, id, 1).dispatch.state, 'reserved');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'a plain window asked');
  // The person types the line, and the window opens task 1: the need ends.
  const card = await plain.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.equal(taskOf(run, id, 1).dispatch.state, 'opened');
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'the typed line opened the task');

  // The developer option: a window that asks to be rung gets the bell. The line stays due until that window opens the
  // task (S8), so Home and the project screen say the same.
  const other = place(t);
  const run2 = other.open();
  const id2 = approve(run2);
  await dispatched(run2, id2, 1);
  assert.deepEqual([need(run2, id2), home(run2, id2)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'before the bell');
  const window = seat(other, 'claude');
  let ring = null;
  await until(async () => { ring = (await window.wait()).ring; return ring; }, 'Claude Code was not rung.');
  assert.equal(taskOf(run2, id2, 1).dispatch.state, 'rung');
  assert.deepEqual([need(run2, id2), home(run2, id2)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'a window was rung for the task and has not opened it');
  assert.equal((await window.open(ring.dispatch)).task?.id, 'T1');
  assert.equal(taskOf(run2, id2, 1).dispatch.state, 'opened');
  assert.deepEqual([need(run2, id2), home(run2, id2)], [false, [false]], 'a window holds the task');
  assert.deepEqual([run.brain.integrity(id).ok, run2.brain.integrity(id2).ok], [true, true]);
});

test("R5 store: a goal change pauses the work, so the owner's goal decision comes first and no Claude Code line is offered; after Keep this plan the line is due again, also for a task a window had opened", async t => {
  const world = place(t);
  const run = world.open();
  const id = approve(run);
  await dispatched(run, id, 1);
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]]);
  const keep = () => { const goal = run.brain.view().goal; run.brain.confirmWorkGoal(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner'); };
  // The goal changes before any window opened the task: the decision comes first, and the typed line opens nothing.
  run.brain.setGoal({ text: 'Keep every guide to one page.', baseVersion: run.brain.view().goal.version }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'decide' }, [true]], 'paused: no line is offered');
  const window = seat(world, 'claude');
  // S22: a line with no code finds nothing waiting; the line copied before the goal changed, with its code, is told why.
  assert.deepEqual(await window.bare(), { refused: 'WORK_NOTHING_FOR_YOU', status: 404 }, 'no window opens paused work');
  assert.deepEqual(await window.open(), { refused: 'WORK_PAUSED_GOAL_CHANGED', status: 409 }, 'nor does the line with its code');
  keep();
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'after Keep this plan');
  // A window opens the task; the goal changes again. Keep this plan hands the task out again, and with no bell by default
  // that means the line is due once more.
  assert.equal((await window.open()).task?.id, 'T1');
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'a window holds the task');
  run.brain.setGoal({ text: 'Keep every guide to one page, in plain words.', baseVersion: run.brain.view().goal.version }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'decide' }, [true]], 'paused again');
  keep();
  assert.equal(taskOf(run, id, 1).dispatch.state, 'reserved');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'claude-line', task: 1 }, [true, { claudeLine: 1 }]], 'handed out again');
  assert.equal(run.brain.integrity(id).ok, true);
});

test('F2 store: a held project shows On hold and offers no line to type, since no chat can open its task', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await dispatched(run, id, 1);
  assert.deepEqual(home(run, id), [true, 1]);
  // Another program changes the hand-off's payer in brain.sqlite: the record no longer matches its history.
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
  try { db.prepare("UPDATE work_dispatches SET payer = 'api-billing' WHERE project = ?").run(id); } finally { db.close(); }
  assert.equal(run.brain.integrity(id).ok, false);
  const held = row(run, id);
  assert.deepEqual([held.held, held.needsYou, Object.hasOwn(held, 'codexChat')], [true, true, false], 'On hold, with no line');
  assert.deepEqual(await seat(world, 'codex').open(), { refused: 'BRAIN_INTEGRITY_HOLD', status: 409 }, 'no chat opens a held task');
  // The same for a Claude Code task that waits for its line (Beta 1.1, ruling R5): held, the row offers no line.
  const other = approve(run, PICNIC);
  await dispatched(run, other, 1);
  assert.deepEqual(home(run, other), [true, { claudeLine: 1 }]);
  const db2 = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
  try { db2.prepare("UPDATE work_dispatches SET payer = 'api-billing' WHERE project = ?").run(other); } finally { db2.close(); }
  const held2 = row(run, other);
  assert.deepEqual([held2.held, held2.needsYou, Object.hasOwn(held2, 'claudeLine')], [true, true, false], 'On hold, with no line');
  assert.deepEqual(await seat(world, 'claude').open(), { refused: 'BRAIN_INTEGRITY_HOLD', status: 409 }, 'no window opens a held task');
});

// The fix-up review's blocking item: the Home row reads no work record of a held project, so a record that another program
// damaged (here the work's goal binding, no longer JSON) lists the project On hold instead of failing Home for every project.
test('F2 store: Home still lists a project whose work record another program damaged, On hold with no line, instead of failing', async t => {
  const world = place(t);
  const run = world.open();
  const id = approveCodexTask(run);
  await dispatched(run, id, 1);
  assert.deepEqual(home(run, id), [true, 1]);
  run.runner.close();
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
  try { db.prepare("UPDATE work_runs SET goal = 'not json' WHERE project = ?").run(id); } finally { db.close(); }
  assert.equal(run.brain.integrity(id).ok, false);
  const held = row(run, id);
  assert.deepEqual([held.held, held.needsYou, Object.hasOwn(held, 'codexChat')], [true, true, false], 'On hold, with no line');
});
