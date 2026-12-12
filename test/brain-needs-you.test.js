// Candidate 4 review, Tally's ruling F2 (a): a labeled action that is due shows as needing the person. On route (ii) a Codex
// task handed to the person's own Codex app moves only when the person types the one line in a Codex chat, so until a chat
// opens it the store counts it as needing the owner (src/brain-work.js needsOwner), and the Home row says so with the task's
// number (src/brain.js view, codexChat). The need ends when a chat opens the task, when the backup takes it, when the owner
// stops the work, or when a goal change pauses the work (then his goal decision comes first). Control: a Codex run on the
// codex-exec route never counts, and no Claude Code task counts in the store: whether a Claude Code window is open is the
// runner's to know, and only the screen shows Open Claude Code as needing him (ruling F2 (b), test/codex-app-page.test.js).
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
    const runner = brainRunner(brain, { dataDir, now: world.now, stall: STALL, waitMs: 150, checkSource: async () => ({ ok: true }),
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
    wait: () => call('wait'),
    open: (dispatch, extra) => call('open', dispatch, {}, extra),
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
// What the store says the owner owes, and the Home row: [needsYou] or, when a typed line is due, [needsYou, codexChat].
const need = (run, id) => run.brain.work.needsOwner(id);
const row = (run, id) => run.brain.view().projects.find(item => item.id === id);
const home = (run, id) => { const r = row(run, id); return Object.hasOwn(r, 'codexChat') ? [r.needsYou, r.codexChat] : [r.needsYou]; };
const dispatched = (run, id, n) => until(() => taskOf(run, id, n).state === 'dispatched', 'Task ' + n + ' was not handed over.');

test("F2 store: a Codex task handed to the person's own Codex app that no Codex chat has opened needs the owner, named by its task number on Home; the need ends when a chat opens the task", async t => {
  const world = place(t);
  const run = world.open();
  assert.equal(run.runner.live().codexRoute, 'codex-app');
  const id = approve(run);
  // Task 1 is Claude Code's: the store counts no Claude Code task (ruling F2 (b) is the screen's).
  await dispatched(run, id, 1);
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'a Claude Code task');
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
  // Task 3 is Claude Code's again; then task 4 is for Codex, and Home names task 4.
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

test('F2 store: the need for the typed line ends when the backup takes the task, and when the owner stops the work', async t => {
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
  assert.deepEqual([need(run, id), home(run, id)], [false, [false]], 'the backup took the task');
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
  assert.deepEqual(await seat(world, 'codex').open(), { refused: 'WORK_NOTHING_FOR_YOU', status: 404 }, 'no chat opens paused work');
  // Keep this plan under the new goal: the line is due again.
  const goal = run.brain.view().goal;
  run.brain.confirmWorkGoal(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  assert.deepEqual([need(run, id), home(run, id)], [{ why: 'codex-chat', task: 1 }, [true, 1]], 'after Keep this plan');
  assert.equal(run.brain.integrity(id).ok, true);
});

test('F2 store control: nothing on the codex-exec route and no Claude Code task counts: a Codex run SPIRALMESH started, a Claude Code task no window has, one a window was rung for, and one a window holds', async t => {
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

  // Claude Code on the default route: no window yet, a window rung for the task, and a window that holds it.
  const other = place(t);
  const run2 = other.open();
  const id2 = approve(run2);
  await until(() => taskOf(run2, id2, 1).state === 'dispatched', 'Task 1 was not handed over.');
  assert.equal(taskOf(run2, id2, 1).dispatch.state, 'reserved');
  assert.deepEqual([need(run2, id2), home(run2, id2)], [false, [false]], 'no Claude Code window has the task');
  const window = seat(other, 'claude');
  let ring = null;
  await until(async () => { ring = (await window.wait()).ring; return ring; }, 'Claude Code was not rung.');
  assert.equal(taskOf(run2, id2, 1).dispatch.state, 'rung');
  assert.deepEqual([need(run2, id2), home(run2, id2)], [false, [false]], 'a window was rung for the task');
  assert.equal((await window.open(ring.dispatch)).task?.id, 'T1');
  assert.equal(taskOf(run2, id2, 1).dispatch.state, 'opened');
  assert.deepEqual([need(run2, id2), home(run2, id2)], [false, [false]], 'a window holds the task');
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
