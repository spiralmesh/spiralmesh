// Security review F20 (THE_BRIDGE's hardening directive of 2026-12-08): the stall clock of a Claude Code hand-off. It ran
// from the first hand-off only, so Ring Claude Code again or Keep this plan more than 10 minutes later ended the task as
// stalled in the same moment, and after a restart an old hand-off stalled on the first tick and the Codex backup started
// with no action from the owner. The clock now starts at the latest of the hand-off, the owner's last ring-again or goal
// confirmation for it, and the start of this run. Time is simulated: the store and the runner read one clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openBrain } from '../src/brain.js';
import { brainRunner } from '../src/brain-runner.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// One store folder and one simulated clock. open() gives a store and a runner, as one run of the workspace has.
function place(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-stall-clock-'));
  const world = { dataDir, skip: 0, codexStarts: [], opened: [] };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, claudeRing: true, now: world.now, stall: STALL, waitMs: 150, openClaude: async () => {}, checkSource: async () => ({ ok: true }),
      // A stand-in for the Codex app: it records that SPIRALMESH tried to start a Codex run, and starts nothing.
      prepareCodex: async options => { world.codexStarts.push(options); throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' }); } });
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

// A Claude Code window: it waits for the bell and opens the task, with the seat's local ticket, as the real tool does.
function claudeWindow(world, run) {
  const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const headers = { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': randomBytes(16).toString('hex') };
  // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
  return { wait: () => run.runner.handle('wait', { ...headers, 'x-spiralmesh-work-ring': '1' }, {}),
    open: dispatch => run.runner.handle('open', { ...headers, 'x-spiralmesh-work-dispatch': dispatch }, {}) };
}

async function claudeHoldsTaskOne(world, run) {
  const made = run.brain.createProject({ ask: 'Write a short guide to brewing green tea' }, 'owner');
  const id = made.project.id;
  run.brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  const window = claudeWindow(world, run);
  let ring = null;
  await until(async () => { ring = (await window.wait()).ring; return ring; }, 'Claude Code was not rung.');
  const card = await window.open(ring.dispatch);
  assert.deepEqual([card.task.id, card.task.ai], ['T1', 'claude']);
  return { id, window };
}
const taskOne = (run, id) => run.brain.project(id).work.tasks[0];
const takeovers = (run, id) => run.brain.project(id).work.takeovers.map(item => [item.from, item.to, item.reason]);

test('stall clock: Ring Claude Code again after the window time gives the hand-off a fresh clock; the stall rule then runs from the re-ring', async t => {
  const world = place(t);
  const run = world.open();
  const { id, window } = await claudeHoldsTaskOne(world, run);
  // Claude Code has had the task open for 11 minutes: inside its 45, past the 10-minute window time.
  world.pass(11);
  run.runner.schedule();
  await sleep(200);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai], [[], 'claude'], 'an open task is inside its result time');
  // The owner presses Ring Claude Code again. A window is listening.
  const bell = window.wait();
  run.brain.ringClaudeAgain(id, { task: 'T1', attempt: 1 }, 'owner');
  run.runner.schedule();
  assert.equal((await bell).ring?.task, 'T1', 'the window is rung again');
  await sleep(200);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai, taskOne(run, id).state, world.codexStarts.length], [[], 'claude', 'dispatched', 0],
    'the re-ring is not a stall: no takeover, no Codex run');
  // No window opens it for another 11 minutes: now it has stalled, and the backup takes it, as the plan says.
  world.pass(11);
  run.runner.schedule();
  await until(() => takeovers(run, id).length === 1, 'The stall rule did not run after the re-ring.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

test('stall clock: Keep this plan after a goal change, more than the window time after the hand-off, is not a stall', async t => {
  const world = place(t);
  const run = world.open();
  const { id, window } = await claudeHoldsTaskOne(world, run);
  const before = run.brain.view().goal;
  run.brain.setGoal({ text: 'Give me a tea guide that a new brewer can follow alone.', baseVersion: before.version }, 'owner');
  world.pass(11);
  run.runner.schedule();
  await sleep(200);
  assert.deepEqual(takeovers(run, id), [], 'paused work does not stall');
  const goal = run.brain.view().goal;
  const bell = window.wait();
  run.brain.confirmWorkGoal(id, { goalVersion: goal.version, goalSha256: goal.sha256 }, 'owner');
  run.runner.schedule();
  assert.equal((await bell).ring?.task, 'T1', 'the window is rung again under the new goal');
  await sleep(200);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai, world.codexStarts.length], [[], 'claude', 0]);
});

test('stall clock: after a restart an old Claude Code hand-off is not timed out on the first tick, and no Codex backup starts by itself', async t => {
  const world = place(t);
  let run = world.open();
  const { id } = await claudeHoldsTaskOne(world, run);
  // The owner closes SPIRALMESH with the task open in his Claude Code window, and opens it again an hour later.
  run.close();
  world.pass(60);
  run = world.open();
  run.runner.schedule();
  await sleep(400);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai, taskOne(run, id).state, world.codexStarts.length], [[], 'claude', 'dispatched', 0],
    'a restart starts no AI work by itself');
  // The hand-off then has its usual time from this start: 46 minutes later with no result, it has stalled.
  world.pass(46);
  run.runner.schedule();
  await until(() => takeovers(run, id).length === 1, 'The stall rule did not run after the restart.');
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'NO_RESULT_IN_TIME']]);
});
