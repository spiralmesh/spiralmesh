// F-W5 (CASE's witness run of 2026-12-10, THE_BRIDGE's run of 2026-12-11): the Claude Code window the owner opens connects
// only after he answers Claude Code's warning. The 10-minute window time ran out while it waited, and the backup took the
// task. The runner now remembers the owner's press: until a window connects (for at most the result time after the press)
// the window time does not run, a window that connects later gets the window time from then, and the result time still
// ends a hand-off. Time is simulated: the store and the runner read one clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openBrain } from '../src/brain.js';
import { brainRunner } from '../src/brain-runner.js';

const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

function place(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-window-pending-'));
  const world = { dataDir, skip: 0, presses: 0, opened: [] };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, claudeRing: true, now: world.now, stall: STALL, waitMs: 150, checkSource: async () => ({ ok: true }),
      // The Open Claude Code button's stand-in: it records the press and opens nothing.
      openClaude: async () => { world.presses++; },
      prepareCodex: async () => { throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' }); } });
    runner.start('http://127.0.0.1:9');
    const run = { brain, runner, close() { runner.close(); brain.close(); } };
    world.opened.push(run);
    return run;
  };
  t.after(() => {
    for (const run of world.opened) { try { run.close(); } catch { /* closed in the test */ } }
    rmSync(dataDir, { recursive: true, force: true });
  });
  return world;
}

function claudeWindow(world, run) {
  const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const headers = { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': randomBytes(16).toString('hex') };
  // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
  return { wait: () => run.runner.handle('wait', { ...headers, 'x-spiralmesh-work-ring': '1' }, {}) };
}

function claudeHasTaskOne(run) {
  const made = run.brain.createProject({ ask: 'Write a short guide to brewing green tea' }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}
const taskOne = (run, id) => run.brain.project(id).work.tasks[0];
const takeovers = (run, id) => run.brain.project(id).work.takeovers.map(item => [item.from, item.to, item.reason]);
const tick = async run => { run.runner.schedule(); await sleep(200); };

test('F-W5: after Open Claude Code, the window time waits while that window has not connected; a late window gets the window time from when it connected', async t => {
  const world = place(t);
  const run = world.open();
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await run.runner.openClaude();
  assert.equal(world.presses, 1);
  const pressed = world.now();
  assert.equal(Math.abs(Date.parse(run.runner.live().claudePending) - pressed) < 1000, true, 'the screen is told when the window was opened');
  // Eleven minutes at Claude Code's warning: past the window time, and no stall.
  world.pass(11);
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai, taskOne(run, id).state], [[], 'claude', 'dispatched']);
  assert.ok(run.runner.live().claudePending, 'still waiting for that window');
  // The owner answers the warning: the window connects and is rung, and does not open the task.
  const window = claudeWindow(world, run);
  assert.equal((await window.wait()).ring?.task, 'T1');
  assert.equal(run.runner.live().claudePending, null, 'the window connected');
  world.pass(9);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], 'nine minutes after it connected: inside the window time');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The window time did not run from when the window connected.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

// Codex's read of cee9ade (RMSG-1682ea2b): a window that connects late planned its next check at the window deadline
// only, so the task stayed handed out past its result time until then. The 45 minutes are simulated; the last 2.5 s run
// in real time, and nothing ticks the runner after the connection: only the timer planned then can end the hand-off.
test('F-W5: a window that connects in the last seconds of the result time does not keep the task past it (no manual tick)', async t => {
  const world = place(t);
  const run = world.open();
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await run.runner.openClaude();
  const handed = Date.parse(taskOne(run, id).dispatch.at);
  world.skip += handed + STALL.resultMs - 2500 - world.now();
  const window = claudeWindow(world, run);
  assert.equal((await window.wait()).ring?.task, 'T1', 'still handed out when the window connected');
  await until(() => takeovers(run, id).length === 1, 'A late connection kept the task past its result time.', 9000);
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'NO_RESULT_IN_TIME']]);
});

// Codex's read of cee9ade (RMSG-e1787f5b): any Claude window's call after the press ended the wait, including a poll from
// a window that was connected before the press. Only a window first seen at or after the press ends it now.
test('F-W5: a window that called before the press does not end the wait; the fresh window the press opened does', async t => {
  const world = place(t);
  const run = world.open();
  const old = claudeWindow(world, run);
  assert.equal((await old.wait()).ring, null);
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await run.runner.openClaude();
  const pending = run.runner.live().claudePending;
  assert.ok(pending);
  assert.equal((await old.wait()).ring?.task, 'T1');
  assert.equal(run.runner.live().claudePending, pending, 'an old window does not end the wait');
  world.pass(11);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], 'the window time did not run from the old window');
  // The old window went quiet past the window-gone time, so the fresh window is rung.
  const fresh = claudeWindow(world, run);
  assert.equal((await fresh.wait()).ring?.task, 'T1');
  assert.equal(run.runner.live().claudePending, null, 'the fresh window ended the wait');
  world.pass(9);
  await tick(run);
  assert.deepEqual(takeovers(run, id), []);
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The window time did not run from the fresh window.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

test('F-W5: a window that went quiet before the press and calls again with the same session is still an old window', async t => {
  const world = place(t);
  const run = world.open();
  const old = claudeWindow(world, run);
  assert.equal((await old.wait()).ring, null);
  world.pass(3);
  assert.equal(run.runner.live().claudeWindows, 0, 'past the window-gone time the screen counts no window');
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await run.runner.openClaude();
  const pending = run.runner.live().claudePending;
  assert.ok(pending);
  assert.equal((await old.wait()).ring?.task, 'T1');
  assert.equal(run.runner.live().claudePending, pending, 'the same session after a quiet spell is not the window the press opened');
});

test('F-W5: a window that never connects holds the window time only; the result time still ends the hand-off', async t => {
  const world = place(t);
  const run = world.open();
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await run.runner.openClaude();
  world.pass(44);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], 'inside the result time');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The result time did not end the hand-off.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'NO_RESULT_IN_TIME']]);
});

test('F-W5: control: with no press, the window time runs from the hand-off as before', async t => {
  const world = place(t);
  const run = world.open();
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  assert.equal(run.runner.live().claudePending, null);
  world.pass(11);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The window time did not run.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

test('F-W5: a press older than the result time no longer holds the window time of a later hand-off', async t => {
  const world = place(t);
  const run = world.open();
  await run.runner.openClaude();
  world.pass(46);
  assert.equal(run.runner.live().claudePending, null, 'the press is too old to wait on');
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  world.pass(11);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'An old press held the window time.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

test('F-W5: when the window connects, the stall timer is planned again from that moment (real time, no manual tick)', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-window-pending-real-'));
  const brain = openBrain(dataDir);
  const runner = brainRunner(brain, { dataDir, claudeRing: true, stall: { windowMs: 400, resultMs: 8000 }, waitMs: 150, checkSource: async () => ({ ok: true }),
    openClaude: async () => {}, prepareCodex: async () => { throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' }); } });
  t.after(() => { runner.close(); brain.close(); rmSync(dataDir, { recursive: true, force: true }); });
  runner.start('http://127.0.0.1:9');
  const id = claudeHasTaskOne({ brain, runner });
  await until(() => taskOne({ brain }, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  await runner.openClaude();
  await sleep(700);
  assert.deepEqual(takeovers({ brain }, id), [], 'past the window time while the window had not connected: no stall');
  const window = claudeWindow({ dataDir }, { runner });
  await window.wait();
  const connected = Date.now();
  // The window time (400 ms) runs from the connection; without a new plan the timer would wait for the result time (8 s).
  await until(() => takeovers({ brain }, id).length === 1, 'The stall timer was not planned again when the window connected.', 3000);
  assert.deepEqual(takeovers({ brain }, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
  assert.ok(Date.now() - connected >= 350, 'not before the window time from the connection');
});
