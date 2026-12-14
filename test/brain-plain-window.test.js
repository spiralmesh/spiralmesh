// Beta 1.1 (design 1, rulings R2, R3 and R4): by default a Claude Code window asks for no channel. Its bridge
// (bin/terminal-mcp.mjs --brain-work) still asks the workspace on the same schedule, so that the screens know a window is
// open, and the runner (src/brain-runner.js) never rings it, never marks its task rung and sends it no notice: the task
// stays reserved until the owner types Continue this project in the window. The ring is the developer option: the
// workspace started with --claude-ring, the launcher's --ring and the bridge's --brain-work-ring, whose wait calls carry
// the header x-spiralmesh-work-ring: 1. The 10 minute and 45 minute times are the same for both kinds of window.
// No real AI runs here. The runner tests read one simulated clock; the bridge tests run the real stdio bridge in its own
// process against this file's stand-in workspace or a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { openBrain } from '../src/brain.js';
import { RESTART_GRACE_MS, brainRunner, homeWithUnheld } from '../src/brain-runner.js';
import { plan as claudeWindowPlan } from '../bin/spiralmesh-claude-work.mjs';
import { shownLine } from './typed-line.mjs';

const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };
const ASK = 'Write a short guide to brewing green tea';
const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const entry = fileURLToPath(new URL('../bin/spiralmesh.mjs', import.meta.url));
const RING_HEADER = 'x-spiralmesh-work-ring';

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// ---------- the runner, on a simulated clock ----------

function place(t, options = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-'));
  const world = { dataDir, skip: 0, windows: [], opened: [] };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  world.open = () => {
    const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
    const runner = brainRunner(brain, { dataDir, now: world.now, stall: STALL, waitMs: 150, checkSource: async () => ({ ok: true }),
      // The Open Claude Code button's stand-in: it records what the runner asked for and opens nothing.
      openClaude: async asked => { world.windows.push(asked); },
      prepareCodex: async () => { throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' }); }, ...options });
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

// A Claude Code window speaking its own calls with the seat's local ticket. A plain window (the default) sends no ring
// header; a ring window sends it on each wait, as the bridge's ring mode does. open() with no hand-off named is the
// typed line: continue_this_project in a window that holds no bell, with the task code of the line the page shows (S22).
// bare() is a line with no code.
function claudeWindow(world, run, { ring, session = randomBytes(16).toString('hex') } = {}) {
  const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const headers = { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session };
  const on = dispatch => (dispatch ? { ...headers, 'x-spiralmesh-work-dispatch': dispatch } : headers);
  const tried = async fn => { try { return await fn(); } catch (error) { return { refused: error.code }; } };
  return { session,
    wait: () => run.runner.handle('wait', ring === undefined ? headers : { ...headers, [RING_HEADER]: ring }, {}),
    open: dispatch => tried(() => run.runner.handle('open', on(dispatch), dispatch ? {} : shownLine(run.brain, 'claude'))),
    bare: () => tried(() => run.runner.handle('open', headers, {})),
    save: card => tried(() => run.runner.handle('save', on(card.dispatch), { delivery: card.delivery, text: 'A brief.' })) };
}

function claudeHasTaskOne(run) {
  const made = run.brain.createProject({ ask: ASK }, 'owner');
  run.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  run.runner.schedule();
  return made.project.id;
}
const taskOne = (run, id) => run.brain.project(id).work.tasks[0];
const takeovers = (run, id) => run.brain.project(id).work.takeovers.map(item => [item.from, item.to, item.reason]);
const tick = async run => { run.runner.schedule(); await sleep(200); };
const events = (world, run, id, kind) => run.brain.project(id) &&
  JSON.parse(readFileSync(path.join(world.dataDir, 'brain', 'brain.json'), 'utf8')).events.filter(event => event.kind === kind).length;
async function handedOut(world, run) {
  const id = claudeHasTaskOne(run);
  await until(() => taskOne(run, id).state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  return id;
}

// N2
test('a plain Claude Code window is counted as open and ends the wait after Open Claude Code, and is never rung: its task stays reserved, with no task-rung event, until the typed line opens it', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  assert.equal(run.runner.live().claudeRing, false, 'the developer option is off unless the workspace was started with it');
  await run.runner.openClaude();
  assert.deepEqual(world.windows, [{ dataDir: world.dataDir, ring: false }], 'by default Open Claude Code asks the launcher for no ring');
  assert.ok(run.runner.live().claudePending, 'waiting for the window the press opened');
  const window = claudeWindow(world, run);
  // Three waits, each to its end: no first bell and no repeat of one.
  for (let i = 0; i < 3; i++) assert.deepEqual(await window.wait(), { ring: null }, 'wait ' + (i + 1));
  assert.equal(run.runner.live().claudeWindows, 1, 'the screens know a window is open');
  assert.equal(run.runner.live().claudePending, null, 'the window the press opened connected');
  assert.equal(taskOne(run, id).dispatch.state, 'reserved', 'never marked rung');
  assert.equal(events(world, run, id, 'task-rung'), 0, 'no task-rung event is written for a plain window');
  // Only the exact header value asks for the ring.
  for (const value of ['0', 'true', '']) assert.deepEqual(await claudeWindow(world, run, { ring: value }).wait(), { ring: null }, JSON.stringify(value));
  assert.equal(taskOne(run, id).dispatch.state, 'reserved');
  // The owner types the line: the window opens its task without a bell, and saves it.
  const card = await window.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.equal(taskOne(run, id).dispatch.state, 'opened');
  assert.equal((await window.save(card)).status, 'saved');
  assert.equal(events(world, run, id, 'task-rung'), 0);
  assert.equal(run.brain.project(id).integrity.ok, true);
});

// N3
test('with a plain window and a ring window open, only the ring window gets the bell, also when the plain one is idle and the ring one is busy', async t => {
  // The ring exists only in a workspace that runs with the developer option.
  const world = place(t, { claudeRing: true });
  const run = world.open();
  const id = await handedOut(world, run);
  const plain = claudeWindow(world, run);
  const ringing = claudeWindow(world, run, { ring: '1' });
  // The plain window asks first, so it is first in line.
  let quiet = plain.wait();
  let bell = (await ringing.wait()).ring;
  assert.deepEqual([bell?.project, bell?.task], [id, 'T1']);
  assert.deepEqual(await quiet, { ring: null });
  assert.equal(taskOne(run, id).dispatch.state, 'rung');
  assert.equal(events(world, run, id, 'task-rung'), 1);
  // The ring window opens that task and holds it. A second project's task comes up while the plain window is idle.
  const card = await ringing.open(bell.dispatch);
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  const second = await handedOut(world, run);
  quiet = plain.wait();
  bell = (await ringing.wait()).ring;
  assert.deepEqual([bell?.project, bell?.task], [second, 'T1'], 'the busy ring window is rung; the idle plain window is not');
  assert.deepEqual(await quiet, { ring: null });
  assert.equal(taskOne(run, second).dispatch.state, 'rung');
});

// S8: what the screens are told about the windows that are open.
test('live() counts the open windows that asked to be rung on their latest wait: a plain window is none, the developer option alone counts none, and a window that is gone is not counted', async t => {
  const world = place(t, { claudeRing: true });
  const run = world.open();
  const counts = () => { const { claudeWindows, claudeRingWindows, claudeRing } = run.runner.live(); return [claudeWindows, claudeRingWindows, claudeRing]; };
  assert.deepEqual(counts(), [0, 0, true], 'the option is on and no window is open: nothing asked to be rung');
  const plain = claudeWindow(world, run);
  assert.deepEqual(await plain.wait(), { ring: null });
  assert.deepEqual(counts(), [1, 0, true], 'a plain window is open; the option does not make it a ring window');
  const ringing = claudeWindow(world, run, { ring: '1' });
  assert.deepEqual(await ringing.wait(), { ring: null }, 'no task is waiting, so no bell');
  assert.deepEqual(counts(), [2, 1, true], 'one of the two open windows asked to be rung');
  // A window's latest wait decides: the same window asking once without the header is no ring window from then on.
  const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  assert.deepEqual(await run.runner.handle('wait', { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': ringing.session }, {}), { ring: null });
  assert.deepEqual(counts(), [2, 0, true]);
  assert.deepEqual(await ringing.wait(), { ring: null });
  assert.deepEqual(counts(), [2, 1, true]);
  // Three minutes without a call: both windows are gone, and a gone window is not a ring window.
  world.pass(3);
  assert.deepEqual(counts(), [0, 0, true]);
  // Without the option, a window that asks to be rung (one left open from a run that had it) is open and is no ring window (S10).
  const other = place(t);
  const run2 = other.open();
  assert.deepEqual(await claudeWindow(other, run2, { ring: '1' }).wait(), { ring: null });
  const live2 = run2.runner.live();
  assert.deepEqual([live2.claudeWindows, live2.claudeRingWindows, live2.claudeRing], [1, 0, false]);
});

// S10 (the review of S2, finding 2): R3 held in the runner, not only in the launcher.
test('a workspace started without the developer option rings no window, whatever the window sends: a window that sends the ring header is open but is no ring window, its task stays reserved with no task-rung event, and a stop gives it no notice', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  const asking = claudeWindow(world, run, { ring: '1' });
  for (let i = 0; i < 3; i++) assert.deepEqual(await asking.wait(), { ring: null }, 'wait ' + (i + 1));
  const live = run.runner.live();
  assert.deepEqual([live.claudeWindows, live.claudeRingWindows, live.claudeRing], [1, 0, false]);
  assert.equal(taskOne(run, id).dispatch.state, 'reserved', 'never marked rung');
  assert.equal(events(world, run, id, 'task-rung'), 0);
  // The typed line still opens the task there, and a stop is told only by the answer to that window's next call.
  const card = await asking.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  run.runner.stopProject(id, {});
  for (let i = 0; i < 2; i++) assert.deepEqual(await asking.wait(), { ring: null }, 'no notice');
  assert.deepEqual(await asking.save(card), { refused: 'WORK_STOPPED' });
});

// S10 (the review of S2, finding 4): what a wait answers follows what that wait asked.
test('with the developer option, a window that stops asking is a plain window from then on: no repeat of an earlier bell, and nothing queued while it did not ask reaches it later', async t => {
  const world = place(t, { claudeRing: true });
  const run = world.open();
  const id = await handedOut(world, run);
  const window = claudeWindow(world, run, { ring: '1' });
  const bell = (await window.wait()).ring;
  assert.deepEqual([bell?.project, bell?.task], [id, 'T1']);
  assert.equal(taskOne(run, id).dispatch.state, 'rung');
  // The control: while the window asks, the bell is repeated at the end of each wait.
  assert.equal((await window.wait()).ring?.task, 'T1', 'the repeat, for a window that asks');
  // The same window, by its session, now waits without the header.
  const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const plainWait = () => run.runner.handle('wait', { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': window.session }, {});
  for (let i = 0; i < 2; i++) assert.deepEqual(await plainWait(), { ring: null }, 'no repeat for a window that does not ask');
  // A stop while it does not ask queues nothing for it. When it asks again, no notice from that time arrives.
  const card = await window.open(bell.dispatch);
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.deepEqual(await plainWait(), { ring: null });
  run.runner.stopProject(id, {});
  assert.deepEqual(await plainWait(), { ring: null });
  assert.deepEqual(await window.wait(), { ring: null }, 'asking again brings no notice from the time it did not ask');
  assert.deepEqual(await window.save(card), { refused: 'WORK_STOPPED' });
  // A notice that was queued while the window asked, and not yet given, is dropped when the window stops asking: its next
  // wait, without the header, brings nothing, and neither does a later wait that asks again.
  const second = await handedOut(world, run);
  const other = claudeWindow(world, run, { ring: '1' });
  const bell2 = (await other.wait()).ring;
  assert.equal(bell2?.project, second);
  const card2 = await other.open(bell2.dispatch);
  run.runner.stopProject(second, {});
  assert.deepEqual(await run.runner.handle('wait', { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': other.session }, {}), { ring: null },
    'the queued stop notice is not given to a wait that does not ask');
  assert.deepEqual(await other.wait(), { ring: null }, 'and it is gone when the window asks again');
  assert.deepEqual(await other.save(card2), { refused: 'WORK_STOPPED' });
});

// S10 (the review of S2, finding 1): the default path when the window that opened a task goes away. Nothing rings another
// window, so the screens must say that the line is due again; the store is not changed, since the window may come back.
test('a plain window that opened a task and went away: the hand-off stays as it was, live() names the task once the window is gone, Home lists the project as needing the person with that task, and the typed line in a new window takes the task', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  const first = claudeWindow(world, run);
  const card = await first.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  const home = () => { const row = homeWithUnheld(run.brain.view(), run.runner.live().claudeUnheld).projects.find(item => item.id === id); return [row.needsYou, row.claudeLine]; };
  assert.deepEqual(run.runner.live().claudeUnheld, [], 'the window is there');
  assert.deepEqual(home(), [false, undefined]);
  world.pass(3);
  const code = taskOne(run, id).dispatch.code;
  assert.match(code, /^[a-f0-9]{8}$/);
  assert.deepEqual(run.runner.live().claudeUnheld, [{ project: id, task: 'T1', position: 1, code }], 'three minutes without a call: the window is gone');
  // S22: Home's row for that task carries its code, so the line Home shows ends with the code. A line with no code would
  // open nothing in the new window.
  assert.equal(homeWithUnheld(run.brain.view(), run.runner.live().claudeUnheld).projects.find(item => item.id === id).claudeCode, code);
  assert.deepEqual(await claudeWindow(world, run).bare(), { refused: 'WORK_PICK_A_PROJECT' }, 'a new window with a line that has no code');
  assert.equal(taskOne(run, id).dispatch.state, 'opened', 'the hand-off is as it was');
  assert.equal(events(world, run, id, 'task-window-gone'), 0, 'nothing was written to the history');
  assert.deepEqual(home(), [true, 1], 'Home lists the project under Needs you, with the task\'s number for the line');
  // A new window: the typed line takes the task. The first window can no longer save it.
  const second = claudeWindow(world, run);
  const again = await second.open();
  assert.equal(again.task?.id, 'T1', JSON.stringify(again));
  assert.deepEqual(run.runner.live().claudeUnheld, []);
  assert.deepEqual(home(), [false, undefined]);
  assert.deepEqual(await first.save(card), { refused: 'WORK_OPEN_ELSEWHERE' });
  assert.equal((await second.save(again)).status, 'saved');
  // A task no window opened is not in that list: the store itself already counts it (claude-line).
  const next = await handedOut(world, run);
  world.pass(3);
  assert.deepEqual(run.runner.live().claudeUnheld.filter(item => item.project === next), []);
});

test('homeWithUnheld marks only a row that is not on hold and does not already need the person, changes no row of the store\'s own view, and leaves every other answer as it is', () => {
  const view = { projects: [{ id: 'P-1', needsYou: false, held: false }, { id: 'P-2', needsYou: true, held: false, codexChat: 2 },
    { id: 'P-3', needsYou: true, held: true }, { id: 'P-4', needsYou: false, held: false }], roster: ['kept'] };
  const unheld = [{ project: 'P-1', task: 'T3', position: 3, code: 'ab12cd34' }, { project: 'P-2', task: 'T1', position: 1, code: 'ffffffff' },
    { project: 'P-3', task: 'T1', position: 1, code: '00000000' }];
  const out = homeWithUnheld(view, unheld);
  assert.deepEqual(out.projects, [{ id: 'P-1', needsYou: true, held: false, claudeLine: 3, claudeCode: 'ab12cd34' }, view.projects[1], view.projects[2], view.projects[3]]);
  assert.equal(out.roster, view.roster);
  assert.deepEqual(view.projects[0], { id: 'P-1', needsYou: false, held: false }, 'the store\'s own row is not changed');
  for (const [given, list] of [[view, []], [view, undefined], [{ __status: 409, payload: { error: 'X' } }, unheld], [null, unheld], [{ project: { id: 'P-1' } }, unheld]])
    assert.equal(homeWithUnheld(given, list), given);
  // The server gives Home's rows through it, with what the runner knows.
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('homeWithUnheld(brain.view(), workRunner?.live().claudeUnheld ?? [])'), 'the call on the answer to a repeated request');
  // S11: the read Home itself makes. test/brain-ring-again.test.js asks the workspace for it the way the page does.
  assert.ok(server.includes('return { ...homeWithUnheld(brain.view(), live?.claudeUnheld ?? []), live,'), 'the call in the read Home makes');
});

// N4
test('the window time is the same for a plain window: its asking does not hold the 10 minutes, and without the typed line the task stalls', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  const window = claudeWindow(world, run);
  assert.deepEqual(await window.wait(), { ring: null });
  world.pass(9);
  assert.deepEqual(await window.wait(), { ring: null });
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).ai, taskOne(run, id).dispatch.state], [[], 'claude', 'reserved'], 'nine minutes: inside the window time');
  world.pass(2);
  assert.deepEqual(await window.wait(), { ring: null });
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The window time did not end a hand-off that no typed line opened.', 3000);
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
});

test('the typed line at nine minutes ends the window time for a plain window; the 45 minute result time still ends the hand-off', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  const window = claudeWindow(world, run);
  world.pass(9);
  const card = await window.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  world.pass(2);
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).dispatch.state], [[], 'opened'], 'eleven minutes: the task was opened in time');
  world.pass(33);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], '44 minutes: inside the result time');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The result time did not end the hand-off.', 3000);
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'NO_RESULT_IN_TIME']]);
});

// S11 (the final review of the store, finding 3): the take-over of an opened task by the typed line. Before, the window that
// took the task worked against the first window's clock: 45 minutes after the FIRST hand-off the task went to the backup
// and the new window's result was refused. The ring path (the developer option, and Beta 1) had started the time again.
test('S11: a window that takes an opened task over by the typed line gets the result time from the take-over, as a window rung for it does: the history holds one record of it, the task stays with Claude Code past the first window\'s 45 minutes, and the time then runs from the take-over', async t => {
  const world = place(t);
  const run = world.open();
  const id = await handedOut(world, run);
  const first = claudeWindow(world, run);
  assert.equal((await first.open()).task?.id, 'T1');
  // While the first window is there, the line typed in another window is told that the task is open elsewhere, not that
  // there is no task.
  const second = claudeWindow(world, run);
  assert.deepEqual(await second.open(), { refused: 'WORK_OPEN_ELSEWHERE' });
  assert.equal(events(world, run, id, 'task-window-gone'), 0, 'a refused line writes nothing');
  world.pass(40);
  const card = await second.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.equal(events(world, run, id, 'task-window-gone'), 1, 'the take-over is one record in the history');
  assert.equal(taskOne(run, id).dispatch.state, 'opened');
  // The window that holds the task opens it once more (the line typed again): no second record.
  assert.equal((await second.open()).task?.id, 'T1');
  assert.equal(events(world, run, id, 'task-window-gone'), 1);
  world.pass(6);
  await tick(run);
  assert.deepEqual([takeovers(run, id), taskOne(run, id).dispatch.state], [[], 'opened'], '46 minutes after the first hand-off: still with Claude Code');
  world.pass(38);
  await tick(run);
  assert.deepEqual(takeovers(run, id), [], '44 minutes after the take-over: inside the result time');
  world.pass(2);
  await tick(run);
  await until(() => takeovers(run, id).length === 1, 'The result time did not end the hand-off.', 3000);
  assert.deepEqual(takeovers(run, id), [['claude', 'codex', 'NO_RESULT_IN_TIME']], '46 minutes after the take-over');

  // With a result: the window that took the task saves it 46 minutes after the first hand-off.
  const again = place(t);
  const run2 = again.open();
  const id2 = await handedOut(again, run2);
  assert.equal((await claudeWindow(again, run2).open()).task?.id, 'T1');
  again.pass(40);
  const taker = claudeWindow(again, run2);
  const card2 = await taker.open();
  again.pass(6);
  await tick(run2);
  assert.equal((await taker.save(card2)).status, 'saved');
  assert.deepEqual(takeovers(run2, id2), []);
  assert.equal(run2.brain.integrity(id2).ok, true);
});

// S11 (the final review of the store, finding 2): a window from before a restart. The workspace cannot know whether it is
// still open, so it waits for it to ask again. It waited two minutes, as for a window that goes quiet between two calls;
// a window that is open asks within seconds, so thirty seconds is the wait now.
test('S11: after a restart, the window that held a task before it counts as present for thirty seconds, not two minutes: a new window\'s typed line is told the task is open elsewhere for that long and then takes the task; a window that is still open and asks again keeps its task', async t => {
  assert.equal(RESTART_GRACE_MS, 30_000);
  const world = place(t);
  let run = world.open();
  const id = await handedOut(world, run);
  assert.equal((await claudeWindow(world, run).open()).task?.id, 'T1');
  run.close();
  run = world.open();
  assert.equal(taskOne(run, id).dispatch.state, 'opened', 'an opened hand-off is kept over a restart');
  const fresh = claudeWindow(world, run);
  assert.deepEqual(await fresh.open(), { refused: 'WORK_OPEN_ELSEWHERE' }, 'right after the start');
  world.pass(0.4);
  assert.deepEqual(await fresh.open(), { refused: 'WORK_OPEN_ELSEWHERE' }, '24 seconds after the start');
  assert.deepEqual(run.runner.live().claudeUnheld, []);
  world.pass(0.2);
  assert.deepEqual(run.runner.live().claudeUnheld, [{ project: id, task: 'T1', position: 1, code: taskOne(run, id).dispatch.code }],
    '36 seconds: the earlier window did not ask again, so it is gone');
  assert.equal((await fresh.open()).task?.id, 'T1', 'and the typed line takes the task');

  // The other case: the earlier window is still open. It asks again within seconds and then holds its task as before.
  const other = place(t);
  let run2 = other.open();
  await handedOut(other, run2);
  const kept = claudeWindow(other, run2);
  const card = await kept.open();
  run2.close();
  run2 = other.open();
  const back = claudeWindow(other, run2, { session: kept.session });
  other.pass(0.1);
  assert.deepEqual(await back.wait(), { ring: null }, 'the same window asks again six seconds after the start');
  other.pass(1);
  assert.deepEqual(await claudeWindow(other, run2).open(), { refused: 'WORK_OPEN_ELSEWHERE' }, '66 seconds after the start: the window that asked again holds its task');
  assert.deepEqual(run2.runner.live().claudeUnheld, []);
  assert.equal((await back.save(card)).status, 'saved');
});

// N5
test('Stop while a plain window holds a task: no notice is queued for that window, and its save is answered that the owner stopped the work; a ring window is told', async t => {
  // With the developer option, so that the second half has a ring window; a plain window is plain either way.
  const world = place(t, { claudeRing: true });
  const run = world.open();
  const id = await handedOut(world, run);
  const plain = claudeWindow(world, run);
  // The window asks the workspace from its start, as the bridge does, before the owner types the line.
  assert.deepEqual(await plain.wait(), { ring: null });
  const card = await plain.open();
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  const asking = plain.wait();
  run.runner.stopProject(id, {});
  assert.deepEqual(await asking, { ring: null }, 'a plain window that is asking when the owner stops gets no notice');
  for (let i = 0; i < 2; i++) assert.deepEqual(await plain.wait(), { ring: null }, 'a plain window gets no notice');
  assert.deepEqual(await plain.save(card), { refused: 'WORK_STOPPED' });
  // The same stop with a ring window holding the task: that window is told at once.
  const second = await handedOut(world, run);
  const ringing = claudeWindow(world, run, { ring: '1' });
  const bell = (await ringing.wait()).ring;
  assert.equal(bell?.project, second);
  const held = await ringing.open(bell.dispatch);
  run.runner.stopProject(second, {});
  const told = await ringing.wait();
  assert.deepEqual([told.notice?.project, told.notice?.task, told.notice?.kind], [second, 'T1', 'stop']);
  assert.deepEqual(await ringing.save(held), { refused: 'WORK_STOPPED' });
});

// ---------- the developer option, from the workspace's start to the launcher ----------

test('the developer option: only a workspace started with claudeRing asks the launcher for the ring and tells the screens so; no request sets it', async t => {
  for (const [given, expected] of [[undefined, false], [true, true], ['true', false]]) {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-app-'));
    const windows = [];
    const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, openClaudeWindow: async asked => { windows.push(asked); },
      workWaitMs: 150, ...(given === undefined ? {} : { claudeRing: given }) });
    try {
      const { url, launchUrl } = await app.listen(0);
      const base = url.replace(/\/$/, '');
      const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
      const post = async (p, body, key) => {
        const r = await fetch(base + p, { method: 'POST', body: JSON.stringify(body),
          headers: { cookie, origin: base, 'content-type': 'application/json', 'idempotency-key': 'plain-window-' + key + '-' + Date.now() } });
        return { status: r.status, json: await r.json() };
      };
      // The route stays body-less: a request cannot ask for the ring.
      const asked = await post('/api/brain/work/open-claude', { ring: true }, 'a');
      assert.deepEqual([asked.status, asked.json.error], [400, 'WORK_REQUEST_INVALID'], String(given));
      assert.deepEqual(windows, [], 'a refused request opens nothing');
      assert.deepEqual((await post('/api/brain/work/open-claude', {}, 'b')).json, { opened: true });
      assert.deepEqual(windows, [{ dataDir, ring: expected }], String(given));
      const view = await (await fetch(base + '/api/brain', { headers: { cookie, origin: base } })).json();
      assert.equal(view.live.claudeRing, expected, String(given));
    } finally {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

test('the developer option: the workspace takes --claude-ring and hands it to the server; no shipped start passes it', async t => {
  // The start is refused before any workspace opens (Beta 1 without --workspace), which shows only that the option is known.
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-entry-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
  const start = args => spawnSync(process.execPath, [entry, ...args], { cwd, env, encoding: 'utf8', timeout: 20000, windowsHide: true });
  const known = start(['--beta1', '--claude-ring']);
  assert.equal(known.status, 1);
  assert.match(known.stderr, /Beta 1 opens only in the project workspace: add --workspace\./);
  const unknown = start(['--beta1', '--claude-rings']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option '--claude-rings'/);
  const source = readFileSync(entry, 'utf8');
  assert.match(source, /beta1: Boolean\(values\.beta1\), claudeRing: Boolean\(values\['claude-ring'\]\),/);
  for (const shipped of ['spiralmesh.cmd', 'spiralmesh.sh', 'make-shortcut.cmd'])
    assert.doesNotMatch(readFileSync(new URL('../' + shipped, import.meta.url), 'utf8'), /claude-ring/, shipped);
});

test('the launcher starts the window\'s bridge in its ring mode only for a window that asks for the channel', () => {
  const dataDir = path.join(os.tmpdir(), 'brain-plain-window-plan');
  const args = launch => launch.mcp.mcpServers.spiralmesh.args.slice(1);
  assert.deepEqual(args(claudeWindowPlan(dataDir)), ['--brain-work', '--client', 'claude', '--data-dir', dataDir]);
  assert.deepEqual(args(claudeWindowPlan(dataDir, { ring: true })), ['--brain-work-ring', '--client', 'claude', '--data-dir', dataDir]);
  for (const value of [false, undefined, 'true', 1]) assert.equal(args(claudeWindowPlan(dataDir, { ring: value }))[0], '--brain-work', String(value));
  // The bridge mode and the channel argument go together: a window never has one without the other.
  for (const ring of [true, false])
    assert.equal(claudeWindowPlan(dataDir, { ring }).args.includes('--dangerously-load-development-channels'),
      args(claudeWindowPlan(dataDir, { ring }))[0] === '--brain-work-ring', String(ring));
});

// ---------- the real bridge, in its own process ----------

function mcpProcess(args, env = {}) {
  const clean = { ...process.env };
  delete clean.SPIRALMESH_HANDOFF_ASSIGNMENT;
  delete clean.SPIRALMESH_HANDOFF_TOKEN;
  const child = spawn(process.execPath, [bridge, ...args], { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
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
  const next = (match, reason = 'MCP message') => {
    const found = messages.find(match);
    if (found) { messages.splice(messages.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timed out waiting for ' + reason)), 8000);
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
  // unasked: everything the bridge wrote that answered no request.
  return { child, request, next, tool, unasked: () => messages.filter(message => message.id === undefined),
    async close() { if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit'); } } };
}
const HELLO = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } };
const exitOf = child => Promise.race([once(child, 'exit').then(([code]) => code), sleep(5000).then(() => 'still running')]);

// A stand-in workspace that answers every wait at once, in turn with a bell and with a notice, whoever asks. The real
// runner sends a plain window neither; this one does, to show that the bridge's plain mode passes nothing on.
async function eagerWorkspace(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-bridge-'));
  const calls = [];
  const dispatch = 'd'.repeat(64);
  const server = http.createServer((req, res) => {
    const action = req.url.split('/').pop();
    calls.push({ action, ring: req.headers[RING_HEADER], dispatch: req.headers['x-spiralmesh-work-dispatch'] });
    req.resume();
    req.on('end', () => setTimeout(() => {
      const waits = calls.filter(call => call.action === 'wait').length;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(action !== 'wait' ? { dispatch, delivery: 'e'.repeat(64), task: { id: 'T1' } }
        : waits % 2 ? { ring: { dispatch, project: 'P1', task: 'T1', position: 1, of: 4, attempt: 1 } }
          : { notice: { project: 'P1', task: 'T1', kind: 'stop', text: 'SPIRALMESH: stop.' } }));
    }, 40));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  mkdirSync(path.join(dataDir, 'brain-work'), { recursive: true });
  writeFileSync(path.join(dataDir, 'brain-work', 'claude.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port, token: 'a'.repeat(64) }));
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, 'close'); rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, calls, dispatch, waits: () => calls.filter(call => call.action === 'wait') };
}

// N1
test('the bridge\'s plain mode declares no channel, promises no ring, keeps asking the workspace without the ring header, and passes no bell or notice to Claude Code', async t => {
  const workspace = await eagerWorkspace(t);
  const claude = mcpProcess(['--brain-work', '--client', 'claude', '--data-dir', workspace.dataDir]);
  t.after(() => claude.close());
  const hello = await claude.request('initialize', HELLO);
  assert.deepEqual(hello.result.capabilities, { tools: {} });
  assert.doesNotMatch(hello.result.instructions, /ring|bell|channel/i);
  assert.match(hello.result.instructions, /^When the person asks you to continue this project, call continue_this_project and do only the task it gives\. The person types that line in this window once for each task\. /);
  assert.deepEqual((await claude.request('tools/list')).result.tools.map(item => item.name), ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked']);
  // The bridge keeps asking: that is how the screens know the window is open. Four answers: two bells and two notices.
  await until(() => workspace.waits().length >= 5, 'The plain bridge stopped asking the workspace.');
  assert.deepEqual([...new Set(workspace.waits().map(call => call.ring))], [undefined], 'no wait asks to be rung');
  assert.deepEqual(claude.unasked(), [], 'nothing reaches Claude Code that Claude Code did not ask for');
  // The typed line names no hand-off: no bell was kept.
  const opened = await claude.tool('continue_this_project');
  assert.equal(opened.isError, false, opened.text);
  assert.deepEqual(workspace.calls.filter(call => call.action === 'open').map(call => [call.dispatch, call.ring]), [[undefined, undefined]]);
  assert.deepEqual(claude.unasked(), []);
});

// The same stand-in workspace and the ring mode: the control for the test above.
test('the bridge\'s ring mode declares the channel, asks to be rung on each wait and on no other call, and passes the bell and the notice on', async t => {
  const workspace = await eagerWorkspace(t);
  const claude = mcpProcess(['--brain-work-ring', '--client', 'claude', '--data-dir', workspace.dataDir]);
  t.after(() => claude.close());
  const hello = await claude.request('initialize', HELLO);
  assert.deepEqual(hello.result.capabilities, { tools: {}, experimental: { 'claude/channel': {} } });
  assert.match(hello.result.instructions, /^When SPIRALMESH rings, or when asked to continue this project, /);
  const bell = await claude.next(message => message.method === 'notifications/claude/channel' && message.params.meta.attempt === '1', 'the bell');
  assert.deepEqual(bell.params.meta, { project: 'P1', task: 'T1', attempt: '1' });
  const notice = await claude.next(message => message.method === 'notifications/claude/channel' && message.params.meta.kind === 'stop', 'the notice');
  assert.deepEqual(notice.params, { content: 'SPIRALMESH: stop.', meta: { project: 'P1', task: 'T1', kind: 'stop' } });
  assert.deepEqual([...new Set(workspace.waits().map(call => call.ring))], ['1'], 'every wait asks to be rung');
  const opened = await claude.tool('continue_this_project');
  assert.equal(opened.isError, false, opened.text);
  assert.deepEqual(workspace.calls.filter(call => call.action === 'open').map(call => [call.dispatch, call.ring]), [[workspace.dispatch, undefined]],
    'the open names the bell\'s hand-off and does not ask to be rung');
});

// N7
test('the ring mode is a Claude Code window\'s only: a Codex bridge asked to run in it does not start', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-codex-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  // A Codex run names its hand-off in its environment. The plain mode starts with it; the ring mode does not.
  const handOff = { SPIRALMESH_HANDOFF_ASSIGNMENT: 'b'.repeat(64), SPIRALMESH_HANDOFF_TOKEN: 'c'.repeat(64) };
  const plain = mcpProcess(['--brain-work', '--client', 'codex', '--data-dir', dataDir], handOff);
  t.after(() => plain.close());
  const hello = await plain.request('initialize', { ...HELLO, clientInfo: { name: 'codex-mcp-client', version: 'test' } });
  assert.deepEqual(hello.result.capabilities, { tools: {} }, 'the control: the same Codex run starts in the plain mode');
  for (const env of [handOff, {}]) {
    const refused = mcpProcess(['--brain-work-ring', '--client', 'codex', '--data-dir', dataDir], env);
    const code = await exitOf(refused.child);
    if (code === 'still running') refused.child.kill();
    assert.equal(code, 1, 'a Codex bridge does not start in the ring mode' + (env === handOff ? ', with its hand-off named' : ''));
  }
});

// R2 across the process boundary, with a real workspace.
test('across the process boundary: a plain window\'s bridge is counted as an open window, hears nothing when its task is ready, and opens and saves it by the typed line', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-plain-window-real-'));
  const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, openClaudeWindow: async () => {}, workWaitMs: 150 });
  const claude = mcpProcess(['--brain-work', '--client', 'claude', '--data-dir', dataDir]);
  t.after(async () => { await claude.close(); await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: method === 'POST' ? JSON.stringify(body) : undefined,
      headers: { cookie, origin: base, ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': `plain-real-${++n}-${Date.now()}` } : {}) } });
    return { status: r.status, json: await r.json() };
  };
  await claude.request('initialize', HELLO);
  const created = await call('POST', '/api/brain/projects', { ask: ASK });
  const id = created.json.project.id;
  assert.equal((await call('POST', `/api/brain/projects/${id}/approve`, { revision: created.json.plan.revision, sha256: created.json.plan.sha256 })).status, 200);
  const view = async () => (await call('GET', `/api/brain/projects/${id}`)).json;
  await until(async () => (await view()).work.tasks[0].state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  // Four waits of this workspace (150 ms each) pass: time enough for a bell and its repeats, had there been any.
  await sleep(700);
  const waiting = await view();
  assert.equal(waiting.live.claudeWindows, 1, 'the screens know the window is open');
  assert.equal(waiting.live.claudeRing, false);
  assert.equal(waiting.work.tasks[0].dispatch.state, 'reserved', 'not rung');
  assert.deepEqual(claude.unasked(), [], 'the window heard nothing');
  // S22: a line with no code opens no new task, and the window is told what to tell the person. The line the project
  // screen shows, with its task code, opens the task.
  assert.deepEqual(await claude.tool('continue_this_project'), { isError: true, text: 'Nothing was opened: the call named no task. If the line the person typed ends with a task code, call continue_this_project again and pass that code as code. If it does not, tell the person to copy the line from the page of the project they mean; that line ends with a task code. Do nothing else.' });
  assert.equal((await view()).work.tasks[0].dispatch.state, 'reserved', 'the line with no code opened nothing');
  const opened = await claude.tool('continue_this_project', { code: waiting.work.tasks[0].dispatch.code });
  assert.equal(opened.isError, false, opened.text);
  const card = JSON.parse(opened.text);
  assert.equal(card.task.id, 'T1');
  const saved = await claude.tool('save_task_result', { delivery: card.delivery, text: 'A brief from a plain window.' });
  assert.equal(saved.isError, false, saved.text);
  assert.equal((await view()).work.tasks[0].state, 'done');
  assert.deepEqual(claude.unasked(), []);
});
