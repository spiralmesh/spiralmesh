// Codex's check of 7dc0552 (Relay RMSG-e4b97b02): a note that a file part was read was kept per hand-off, so after the
// owner's Ring Claude Code again, or when another window took a hand-off whose window had gone, the new holder inherited
// the old holder's notes and could save without reading the owner's files itself. Read notes now count for the holder
// that made them: they are cleared whenever a hand-off gets a new holder. And OI-0134: a task whose Claude Code window
// went away is handed out again to the next window that listens, with a fresh stall clock. Time is simulated here: the
// store and the runner read one clock. No real AI runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openBrain } from '../src/brain.js';
import { brainRunner, WINDOW_GONE_MS } from '../src/brain-runner.js';
import { shownLine } from './typed-line.mjs';

const MINUTE = 60_000;
const STALL = { windowMs: 10 * MINUTE, resultMs: 45 * MINUTE };
const b64 = value => Buffer.from(value).toString('base64');
const FILES = [{ name: 'extract.txt', base64: b64('Solicitation extract (invented)\r\nItem 1: forty blue widgets\r\n') },
  { name: 'facts.md', base64: b64('# Facts (invented)\n- Delivery within 30 days\n') }];

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

function place(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-reads-holder-'));
  const world = { dataDir, skip: 0 };
  world.now = () => Date.now() + world.skip;
  world.pass = minutes => { world.skip += minutes * MINUTE; };
  const brain = openBrain(dataDir, { clock: () => new Date(world.now()).toISOString() });
  const runner = brainRunner(brain, { dataDir, claudeRing: true, now: world.now, stall: STALL, waitMs: 150, openClaude: async () => {}, checkSource: async () => ({ ok: true }),
    prepareCodex: async () => { throw Object.assign(Error('stand-in'), { code: 'CODEX_PREFLIGHT_FAILED' }); } });
  runner.start('http://127.0.0.1:9');
  t.after(() => { try { runner.close(); brain.close(); } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }); });
  const made = brain.createProject({ ask: 'Write a short guide to brewing green tea', files: FILES }, 'owner');
  brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  runner.schedule();
  return { ...world, world, brain, runner, id: made.project.id };
}

// A Claude Code window speaking its own calls, with the seat's local ticket.
function claudeWindow(p) {
  const ticket = JSON.parse(readFileSync(path.join(p.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const headers = { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': randomBytes(16).toString('hex') };
  const on = dispatch => ({ ...headers, 'x-spiralmesh-work-dispatch': dispatch });
  const tried = async fn => { try { return await fn(); } catch (error) { return { refused: error.code }; } };
  // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
  return { wait: () => p.runner.handle('wait', { ...headers, 'x-spiralmesh-work-ring': '1' }, {}),
    async rung() { let ring = null; await until(async () => { ring = (await this.wait()).ring; return ring; }, 'The window was not rung.'); return ring; },
    // S22: with no hand-off named, the window sends the task code of the line the page shows.
    open: dispatch => p.runner.handle('open', dispatch ? on(dispatch) : headers, dispatch ? {} : shownLine(p.brain, 'claude')),
    readAll: async card => { for (const item of card.ownerFiles) for (let part = 1; part <= item.parts; part++) await p.runner.handle('read', on(card.dispatch), { file: item.file, part }); },
    save: card => tried(() => p.runner.handle('save', on(card.dispatch), { delivery: card.delivery, text: 'A brief.' })) };
}
const taskOne = p => p.brain.project(p.id).work.tasks[0];
const kinds = (p, kind) => p.brain.project(p.id) && JSON.parse(readFileSync(path.join(p.dataDir, 'brain', 'brain.json'), 'utf8')).events.filter(event => event.kind === kind).length;

test('read notes count for the holder that made them: after the owner rings again, the next window reads the files itself before it can save', async t => {
  const p = place(t);
  const first = claudeWindow(p);
  const card = await first.open((await first.rung()).dispatch);
  await first.readAll(card);
  // The owner presses Ring Claude Code again. The hand-off is the same one; its holder is not.
  p.brain.ringClaudeAgain(p.id, { task: 'T1', attempt: 1 }, 'owner');
  const second = claudeWindow(p);
  const bell = await second.rung();
  assert.equal(bell.dispatch, card.dispatch, 'the same hand-off, rung again');
  const reopened = await second.open(bell.dispatch);
  assert.notEqual(reopened.delivery, card.delivery, 'the card now carries his ring-again decision');
  assert.deepEqual(await second.save(reopened), { refused: 'WORK_READ_FILES_FIRST' });
  assert.deepEqual(await first.save(card), { refused: 'WORK_OPEN_ELSEWHERE' });
  await second.readAll(reopened);
  assert.equal((await second.save(reopened)).status, 'saved');
});

test('read notes count for the holder that made them: the same window, rung again, reads again', async t => {
  const p = place(t);
  const window = claudeWindow(p);
  const card = await window.open((await window.rung()).dispatch);
  await window.readAll(card);
  p.brain.ringClaudeAgain(p.id, { task: 'T1', attempt: 1 }, 'owner');
  const again = await window.open((await window.rung()).dispatch);
  assert.deepEqual(await window.save(again), { refused: 'WORK_READ_FILES_FIRST' });
  await window.readAll(again);
  assert.equal((await window.save(again)).status, 'saved');
});

test('control: a window that reopens its own task keeps what it read', async t => {
  const p = place(t);
  const window = claudeWindow(p);
  const card = await window.open((await window.rung()).dispatch);
  await window.readAll(card);
  const reopened = await window.open(card.dispatch);
  assert.equal(reopened.delivery, card.delivery);
  assert.equal((await window.save(reopened)).status, 'saved');
});

test('a task whose Claude Code window went away is handed out again to the next window that listens, which reads the files itself', async t => {
  const p = place(t);
  assert.equal(WINDOW_GONE_MS, 2 * MINUTE);
  const first = claudeWindow(p);
  const card = await first.open((await first.rung()).dispatch);
  await first.readAll(card);
  assert.equal(taskOne(p).dispatch.state, 'opened');
  // A second window that listens while the first is alive hears nothing for that task.
  const second = claudeWindow(p);
  await first.wait();
  assert.deepEqual(await second.wait(), { ring: null });
  assert.equal(kinds(p, 'task-window-gone'), 0);
  // The first window closes: no call from it for more than two minutes. The task rings in the second window.
  p.world.pass(3);
  const bell = await second.rung();
  assert.equal(bell.dispatch, card.dispatch);
  assert.equal(kinds(p, 'task-window-gone'), 1);
  assert.equal(taskOne(p).dispatch.state, 'rung');
  const reopened = await second.open(bell.dispatch);
  assert.deepEqual(await second.save(reopened), { refused: 'WORK_READ_FILES_FIRST' }, 'what the gone window read counts for nothing');
  assert.deepEqual(await first.save(card), { refused: 'WORK_OPEN_ELSEWHERE' }, 'the gone window can no longer save it');
  await second.readAll(reopened);
  assert.equal((await second.save(reopened)).status, 'saved');
  assert.equal(p.brain.project(p.id).integrity.ok, true);
});

test('handing a task out again gives it a fresh stall clock: a window gone after 11 minutes is not a stall in the same moment', async t => {
  const p = place(t);
  const first = claudeWindow(p);
  await first.open((await first.rung()).dispatch);
  // The window goes away, and the next one listens 11 minutes after the hand-off: more than the 10 minute window time.
  p.world.pass(11);
  const second = claudeWindow(p);
  const bell = await second.rung();
  p.runner.schedule();
  await sleep(120);
  assert.deepEqual([taskOne(p).state, taskOne(p).dispatch.state], ['dispatched', 'rung'], 'rung in the new window, not stalled');
  // The new window does not open it either. Ten minutes after the hand-back, the stall rule applies as usual.
  p.world.pass(9);
  p.runner.schedule();
  await sleep(120);
  assert.equal(taskOne(p).state, 'dispatched');
  p.world.pass(2);
  p.runner.schedule();
  await until(() => taskOne(p).state !== 'dispatched', 'The stall rule did not apply after the hand-back.');
  assert.equal(p.brain.project(p.id).work.takeovers.at(-1)?.reason ?? taskOne(p).reason, 'CLAUDE_WINDOW_NOT_OPEN');
  assert.equal(bell.task, 'T1');
});

test('a window that takes a hand-off whose holder is gone, by being asked to continue, starts with nothing read', async t => {
  const p = place(t);
  const first = claudeWindow(p);
  const card = await first.open((await first.rung()).dispatch);
  await first.readAll(card);
  // The first window is gone. Nobody rings the second one: its owner types Continue this project, which opens the oldest
  // open task no live window holds, without naming a hand-off.
  p.world.pass(3);
  const second = claudeWindow(p);
  const taken = await second.open(undefined);
  assert.deepEqual([taken.dispatch, taken.delivery], [card.dispatch, card.delivery], 'the same hand-off and task card');
  assert.deepEqual(await second.save(taken), { refused: 'WORK_READ_FILES_FIRST' });
  await second.readAll(taken);
  assert.equal((await second.save(taken)).status, 'saved');
});
