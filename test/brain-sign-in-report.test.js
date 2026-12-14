// Beta 1.1 (design 1, ruling R6): the Claude Code window opens for any signed-in Claude Code, so SPIRALMESH no longer
// says a Claude plan pays for Claude Code's work. The payer the owner approves is the account that window is signed in
// with (claude-code-sign-in), and each window reports what Claude Code said it is signed in with: one word of a closed
// list, from the launcher (bin/spiralmesh-claude-work.mjs) through the window's bridge (bin/terminal-mcp.mjs
// --reported-sign-in, the header x-spiralmesh-work-sign-in) and the runner (src/brain-runner.js) into the task-delivered
// event, the work view and the receipt (src/brain-work.js). It is a report: nothing here checks it against Anthropic.
// A run approved under Beta 1 holds the payer claude-plan. It is never rewritten, and it still passes the history check,
// a hand-off and the backup rule: test/fixtures/beta1-claude-plan-run.json is such a store, written by the released Beta 1
// tree's own store code.
// No AI runs here. A Claude Code window and a Codex chat are this test speaking their calls to the runner with the
// seat's local ticket; the bridge tests run the real stdio bridge in its own process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { canonical, openBrain } from '../src/brain.js';
import { CODEX_APP_ROUTE, PAYER_TEXT, SIGN_IN_REPORTED_BY, WINDOW_SIGN_INS, WORK_PAYERS, WORK_ROUTES, legacyPayer } from '../src/brain-work.js';
import { brainRunner } from '../src/brain-runner.js';
import { plan as claudeWindowPlan } from '../bin/spiralmesh-claude-work.mjs';
import { shownLine } from './typed-line.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const ASK = 'Write a short guide to brewing green tea';
const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const SIGN_IN_HEADER = 'x-spiralmesh-work-sign-in';
const NEW_TEXT = 'The account your Claude Code is signed in with, in the window you open on this PC: your Claude plan, or another ' +
  'account if you signed Claude Code in differently. Its limits and prices apply; SPIRALMESH sets no dollar cap.';
const BETA1_TEXT = 'Your Claude plan, in the Claude Code window you open on this PC. Its usage limits apply; SPIRALMESH sets no dollar cap.';
const REPORTED_BY = 'Claude Code (claude auth status) when the window opened; relayed by the window, not verified by SPIRALMESH';

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// One store folder with a store and a runner on the codex-app route, as Beta 1.1 runs: SPIRALMESH starts no Codex.
function place(t, dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-sign-in-'))) {
  const brain = openBrain(dataDir);
  const runner = brainRunner(brain, { dataDir, waitMs: 150, checkSource: async () => ({ ok: true }), openClaude: async () => {} });
  runner.start('http://127.0.0.1:9');
  t.after(() => { try { runner.close(); brain.close(); } catch { /* closed in the test */ } rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, brain, runner };
}

// A seat's calls as SPIRALMESH's tools make them. report is the sign-in header this window sends with every call, as the
// bridge does; undefined sends none. open() with no hand-off named is the typed line, with the task code of the line the
// page shows (S22).
function seat(world, client, report) {
  const session = randomBytes(16).toString('hex');
  const call = async (action, dispatch, body = {}, sent = report) => {
    const ticket = JSON.parse(readFileSync(path.join(world.dataDir, 'brain-work', client + '.json'), 'utf8'));
    const headers = { authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
      ...(dispatch ? { 'x-spiralmesh-work-dispatch': dispatch } : {}), ...(sent === undefined ? {} : { [SIGN_IN_HEADER]: sent }) };
    try { return await world.runner.handle(action, headers, body); } catch (error) { return { refused: error.code, status: error.status }; }
  };
  return { session, call,
    wait: sent => call('wait', undefined, {}, sent === undefined ? report : sent),
    open: (dispatch, sent) => call('open', dispatch, dispatch ? {} : shownLine(world.brain, client), sent === undefined ? report : sent),
    save: (card, text) => call('save', card.dispatch, { delivery: card.delivery, text,
      ...(card.save.verdicts ? { verdicts: card.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true })) } : {}) }) };
}

function approve(world, ask = ASK) {
  const made = world.brain.createProject({ ask }, 'owner');
  world.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  world.runner.schedule();
  return made.project.id;
}
const taskOf = (world, id, task) => world.brain.project(id).work.tasks.find(item => item.id === task);
const handedOut = (world, id, task) => until(() => taskOf(world, id, task).state === 'dispatched', task + ' was not handed out.');
// The task-delivered events of a project, as the history holds them.
function delivered(world, id) {
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
  try { return db.prepare("SELECT actor, body FROM events WHERE project = ? AND kind = 'task-delivered' ORDER BY seq").all(id)
    .map(event => ({ actor: event.actor, ...JSON.parse(event.body) })); } finally { db.close(); }
}
async function does(world, id, window, task, text) {
  await handedOut(world, id, task);
  const card = await window.open();
  assert.equal(card.task?.id, task, JSON.stringify(card));
  assert.equal((await window.save(card, text)).status, 'saved');
  return card;
}

test('R6: the payer the owner approves for Claude Code is the account Claude Code is signed in with, in the ruling\'s words; Codex\'s payer is unchanged', t => {
  const world = place(t);
  assert.deepEqual({ ...WORK_PAYERS }, { claude: 'claude-code-sign-in', codex: 'chatgpt-plan' });
  assert.equal(PAYER_TEXT['claude-code-sign-in'], NEW_TEXT);
  assert.equal(PAYER_TEXT['claude-plan'], BETA1_TEXT, 'a run approved under Beta 1 keeps the words it was approved with');
  const made = world.brain.createProject({ ask: ASK }, 'owner');
  assert.deepEqual(made.plan.payers.claude, { payer: 'claude-code-sign-in', text: NEW_TEXT }, 'on the plan before the approval');
  const approved = world.brain.approvePlan(made.project.id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
  assert.deepEqual(approved.receipt.payers.claude, { payer: 'claude-code-sign-in', text: NEW_TEXT }, 'in the approval receipt');
  assert.deepEqual(world.brain.project(made.project.id).work.payers, { claude: { payer: 'claude-code-sign-in', text: NEW_TEXT },
    codex: { payer: 'chatgpt-plan', text: PAYER_TEXT['chatgpt-plan'] } }, 'bound into the work; nothing is reported before a window opens a task');
  // Only Beta 1's own value for Claude Code is a legacy payer.
  assert.equal(legacyPayer('claude', 'claude-plan'), true);
  for (const [ai, payer] of [['codex', 'claude-plan'], ['claude', 'chatgpt-plan'], ['claude', 'api-billing'], ['claude', undefined], ['constructor', 'claude-plan'],
    ['claude', 'claude-plan '], ['codex', 'chatgpt-plan']]) assert.equal(legacyPayer(ai, payer), false, ai + ' ' + payer);
});

test('R6: the runner takes a window\'s sign-in report only as one whole word of the closed list, keeps the first word of each window, and hands it to the store with the open', async t => {
  const world = place(t);
  const id = approve(world);
  await handedOut(world, id, 'T1');
  assert.deepEqual([...WINDOW_SIGN_INS], ['plan', 'api', 'provider', 'unknown']);
  // Anything but one whole word of the list is refused, and such a caller is not counted as an open window.
  for (const bad of [' api', 'api ', 'API', 'api,api', 'plan, api', '', 'claude-plan', 'none', 'not-reported', 'api\n', 'apix', 'pla'])
    for (const action of ['wait', 'open']) {
      const stray = seat(world, 'claude', bad);
      assert.deepEqual(await stray.call(action), { refused: 'WORK_SIGN_IN_INVALID', status: 403 }, JSON.stringify(bad) + ' on ' + action);
    }
  assert.equal(world.runner.live().claudeWindows, 0, 'a refused call opens no window');
  assert.equal(taskOf(world, id, 'T1').dispatch.state, 'reserved');
  assert.deepEqual(delivered(world, id), []);
  // The first word a window names is that window's report: a later, different word does not replace it.
  const window = seat(world, 'claude', 'api');
  assert.deepEqual(await window.wait(), { ring: null });
  const card = await window.open(undefined, 'plan');
  assert.equal(card.task?.id, 'T1', JSON.stringify(card));
  assert.equal(Object.hasOwn(card, 'signIn'), false, 'the report is no part of the task card');
  const events = delivered(world, id);
  assert.deepEqual(events.map(event => [event.actor, event.task, event.attempt, event.signIn]), [['claude', 'T1', 1, 'api']]);
  assert.equal(events[0].delivery, card.delivery);
  assert.equal(card.delivery, sha(canonical((({ delivery, ...body }) => body)(card))), 'the delivery id is the digest of the card, as before');
  assert.equal((await window.save(card, 'A brief.')).status, 'saved');
  assert.equal(world.brain.integrity(id).ok, true);
  assert.deepEqual(world.brain.project(id).work.payers.claude, { payer: 'claude-code-sign-in', text: NEW_TEXT,
    reported: [{ task: 'T1', attempt: 1, signIn: 'api', at: world.brain.project(id).work.payers.claude.reported[0].at }], reportedBy: REPORTED_BY });
});

test('R6: each window has its own report; a window that names none is recorded as not reported; a Codex chat reports nothing, whatever it sends', async t => {
  const world = place(t);
  const id = approve(world);
  // Task 1 in a window whose first call names no sign-in and whose open does: the first word named is kept.
  const late = seat(world, 'claude');
  await handedOut(world, id, 'T1');
  assert.deepEqual(await late.wait(), { ring: null });
  const one = await late.open(undefined, 'provider');
  assert.equal(one.task?.id, 'T1', JSON.stringify(one));
  assert.equal((await late.save(one, 'A brief.')).status, 'saved');
  // Task 2 is Codex's, in a chat. The header from a chat is not read.
  const chat = seat(world, 'codex', 'api');
  await does(world, id, chat, 'T2', 'Checked T1.');
  // Task 3 in a second window, which names no sign-in at all.
  const silent = seat(world, 'claude');
  await does(world, id, silent, 'T3', 'The guide.');
  assert.deepEqual(delivered(world, id).map(event => [event.actor, event.task, Object.hasOwn(event, 'signIn') ? event.signIn : 'no field']),
    [['claude', 'T1', 'provider'], ['codex', 'T2', 'no field'], ['claude', 'T3', 'no field']]);
  const payers = world.brain.project(id).work.payers;
  assert.deepEqual(payers.claude.reported.map(item => [item.task, item.attempt, item.signIn]), [['T1', 1, 'provider'], ['T3', 1, 'not-reported']]);
  assert.equal(payers.claude.reportedBy, REPORTED_BY);
  assert.deepEqual(payers.codex, { payer: 'chatgpt-plan', text: PAYER_TEXT['chatgpt-plan'] }, 'nothing is reported for Codex');
  assert.equal(world.brain.integrity(id).ok, true);
});

test('R6: the store itself writes only a word of the closed list, and only for a Claude Code window', async t => {
  const world = place(t);
  const id = approve(world);
  await handedOut(world, id, 'T1');
  const session = 'c'.repeat(32);
  // Past the runner: the store is handed something that is no word of the list. It writes no report.
  const first = world.brain.work.open('claude', { session, signIn: 'someone@example.com', ...shownLine(world.brain, 'claude') });
  assert.equal(first.task.id, 'T1');
  assert.deepEqual(delivered(world, id).map(event => Object.hasOwn(event, 'signIn')), [false]);
  world.brain.work.save('claude', { dispatch: first.dispatch, session }, { delivery: first.delivery, text: 'A brief.' });
  world.runner.schedule();
  await handedOut(world, id, 'T2');
  const second = world.brain.work.open('codex', { session: 'd'.repeat(32), signIn: 'api', ...shownLine(world.brain, 'codex') });
  assert.equal(second.task.id, 'T2');
  assert.deepEqual(delivered(world, id).map(event => [event.actor, Object.hasOwn(event, 'signIn')]), [['claude', false], ['codex', false]]);
  assert.deepEqual(world.brain.project(id).work.payers.claude.reported.map(item => [item.task, item.signIn]), [['T1', 'not-reported']]);
});

test('R6: the finished project\'s receipt names, beside the approved payer, what each Claude Code window reported, as reported and not verified', async t => {
  const world = place(t);
  const id = approve(world);
  const chat = seat(world, 'codex');
  await does(world, id, seat(world, 'claude', 'plan'), 'T1', 'A brief.');
  await does(world, id, chat, 'T2', 'Checked T1.');
  await does(world, id, seat(world, 'claude', 'api'), 'T3', 'The guide.');
  await does(world, id, chat, 'T4', 'Checked T3.');
  const view = world.brain.project(id);
  assert.equal(view.work.state, 'finished');
  const receipt = world.brain.work.receipt(id);
  assert.equal(receipt.format, 'spiralmesh-work-receipt/2', 'the receipt format is the one Beta 1 wrote');
  const { receiptId, ...content } = receipt;
  assert.equal(receiptId, sha(canonical(content)));
  assert.deepEqual(Object.keys(receipt.payers.claude).sort(), ['payer', 'reported', 'reportedBy', 'text']);
  assert.deepEqual([receipt.payers.claude.payer, receipt.payers.claude.text], ['claude-code-sign-in', NEW_TEXT]);
  assert.deepEqual(receipt.payers.claude.reported.map(({ at, ...item }) => item),
    [{ task: 'T1', attempt: 1, signIn: 'plan' }, { task: 'T3', attempt: 1, signIn: 'api' }]);
  for (const item of receipt.payers.claude.reported) assert.match(item.at, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  assert.equal(receipt.payers.claude.reportedBy, REPORTED_BY);
  assert.equal(SIGN_IN_REPORTED_BY, REPORTED_BY);
  assert.deepEqual(receipt.payers.codex, { payer: 'chatgpt-plan', text: PAYER_TEXT['chatgpt-plan'] });
  assert.deepEqual(receipt.steps.map(step => [step.task, step.ai, step.payer]),
    [['T1', 'claude', 'claude-code-sign-in'], ['T2', 'codex', 'chatgpt-plan'], ['T3', 'claude', 'claude-code-sign-in'], ['T4', 'codex', 'chatgpt-plan']]);
  assert.deepEqual(view.work.payers, receipt.payers, 'the work view shows the same');
  assert.equal(world.brain.integrity(id).ok, true);
});

// ---------- a run approved under Beta 1 ----------

// The stored Beta 1 run, copied into a fresh store folder row by row with its own tables and triggers, then opened by
// this build.
function beta1Store(t) {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/beta1-claude-plan-run.json', import.meta.url), 'utf8'));
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-sign-in-beta1-'));
  mkdirSync(path.join(dataDir, 'brain'));
  const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  for (const item of fixture.schema.filter(entry => entry.type === 'table')) db.exec(item.sql);
  for (const [table, rows] of Object.entries(fixture.tables))
    for (const row of rows) {
      const names = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(name => row[name]));
    }
  for (const item of fixture.schema.filter(entry => entry.type !== 'table')) db.exec(item.sql);
  db.close();
  return { ...place(t, dataDir), id: fixture.project, fixture };
}
// A restart starts no AI work by itself: the stored run's ready task waits for the owner, who starts it again. That
// step, too, first checks the stored run against its history.
function startAgain(world, task) {
  assert.deepEqual([taskOf(world, world.id, task).state, taskOf(world, world.id, task).reason], ['interrupted', 'WORKSPACE_RESTARTED']);
  world.brain.retryWork(world.id, { task, attempt: 1 }, 'owner');
  world.runner.schedule();
  return handedOut(world, world.id, task);
}

test('a run approved under Beta 1 (payer claude-plan) still passes the history check and a hand-off, keeps its approved payer and words, and its receipt says what each window reported', async t => {
  const world = beta1Store(t);
  const { id, fixture } = world;
  assert.equal(JSON.parse(fixture.tables.work_runs[0].payers).claude, 'claude-plan', 'the stored run holds Beta 1\'s payer');
  assert.deepEqual(fixture.tasks, ['T1:claude:done', 'T2:codex:done', 'T3:claude:ready', 'T4:codex:waiting']);
  assert.deepEqual(world.brain.integrity(id), { ok: true, chain: world.brain.integrity(id).chain, problems: [], more: 0 }, 'the stored run passes the history check');
  assert.equal(world.brain.integrity('*').ok, true);
  const stored = world.brain.project(id).work.payers;
  assert.deepEqual(stored.claude, { payer: 'claude-plan', text: BETA1_TEXT,
    reported: [{ task: 'T1', attempt: 1, signIn: 'not-reported', at: stored.claude.reported[0].at }], reportedBy: REPORTED_BY },
  'the approved payer and its words are kept; the Beta 1 window reported nothing');
  // S11 (the final review of the screens, finding 3): the card of the plan that run was approved for names the same payer, in
  // the same words, so one screen never names two payers for one AI. Before, the card took today's payer for every plan.
  const card = world.brain.project(id).plan.payers;
  assert.deepEqual([card.claude, card.codex], [{ payer: 'claude-plan', text: BETA1_TEXT }, { payer: 'chatgpt-plan', text: stored.codex.text }]);
  // The hand-off of the next Claude Code task goes out under the payer the owner approved.
  await startAgain(world, 'T3');
  const rows = () => { const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
    try { return db.prepare('SELECT task, ai, payer FROM work_dispatches WHERE project = ? ORDER BY event').all(id).map(row => Object.values(row).join(':')); } finally { db.close(); } };
  assert.deepEqual(rows(), ['T1:claude:claude-plan', 'T2:codex:chatgpt-plan', 'T3:claude:claude-plan']);
  assert.equal(world.brain.integrity(id).ok, true, 'and the history check passes with that hand-off');
  // A Beta 1.1 window signed in with an API account does the task; the chat does the check.
  await does(world, id, seat(world, 'claude', 'api'), 'T3', 'The guide.');
  await does(world, id, seat(world, 'codex'), 'T4', 'Checked T3.');
  assert.equal(world.brain.project(id).work.state, 'finished');
  const receipt = world.brain.work.receipt(id);
  assert.equal(receipt.format, 'spiralmesh-work-receipt/2');
  assert.deepEqual([receipt.payers.claude.payer, receipt.payers.claude.text], ['claude-plan', BETA1_TEXT]);
  assert.deepEqual(receipt.payers.claude.reported.map(({ at, ...item }) => item),
    [{ task: 'T1', attempt: 1, signIn: 'not-reported' }, { task: 'T3', attempt: 1, signIn: 'api' }]);
  assert.equal(receipt.payers.claude.reportedBy, REPORTED_BY);
  assert.deepEqual(receipt.steps.map(step => [step.task, step.payer]), [['T1', 'claude-plan'], ['T2', 'chatgpt-plan'], ['T3', 'claude-plan'], ['T4', 'chatgpt-plan']]);
  assert.equal(world.brain.integrity(id).ok, true);
  // A new project in the same store is approved under the new payer; the stored run is not rewritten.
  const next = approve(world, 'Write a packing list for a weekend trip');
  assert.equal(world.brain.project(next).work.payers.claude.payer, 'claude-code-sign-in');
  assert.equal(world.brain.project(next).plan.payers.claude.payer, 'claude-code-sign-in', 'and its plan card names the new payer');
  assert.equal(world.brain.project(id).plan.payers.claude.payer, 'claude-plan');
  assert.equal(world.brain.project(id).work.payers.claude.payer, 'claude-plan');
  assert.equal(world.brain.integrity('*').ok, true);
});

test('a run approved under Beta 1: a payer that is neither the current one nor Beta 1\'s own still holds the work, and so does Beta 1\'s value on Codex', t => {
  for (const payers of [{ claude: 'api-billing', codex: 'chatgpt-plan' }, { claude: 'claude-plan', codex: 'claude-plan' }]) {
    const world = beta1Store(t);
    world.runner.close();
    world.brain.close();
    const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
    db.prepare('UPDATE work_runs SET payers = ? WHERE project = ?').run(JSON.stringify(payers), world.id);
    db.close();
    const brain = openBrain(world.dataDir);
    try {
      const checked = brain.integrity(world.id);
      assert.equal(checked.ok, false, JSON.stringify(payers));
      assert.ok(checked.problems.some(item => item.area === 'work_runs' && item.check === 'payer'), JSON.stringify(checked.problems));
    } finally { brain.close(); }
  }
});

test('a run approved under Beta 1: the backup rule still counts Claude Code\'s approved payer, so a stalled Claude Code task moves to Codex and its check to Claude Code', async t => {
  const world = beta1Store(t);
  const { id } = world;
  await startAgain(world, 'T3');
  const handOff = (() => { const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
    try { return db.prepare("SELECT id FROM work_dispatches WHERE project = ? AND task = 'T3'").get(id).id; } finally { db.close(); } })();
  // No Claude Code window opened task 3 in time. Codex is its backup; the check of that work (task 4) is Codex's, with
  // Claude Code as its backup. The move is made only while the AI left to check, Claude Code, is paid for by the
  // approval: with Beta 1's payer no longer counted, the task would wait for the owner with no independent checker.
  assert.equal(world.brain.work.ended(handOff, 'CLAUDE_WINDOW_NOT_OPEN'), true);
  const moved = world.brain.project(id);
  assert.deepEqual(moved.work.takeovers.map(item => [item.task, item.from, item.to, item.reason]), [['T3', 'claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN']]);
  assert.deepEqual([taskOf(world, id, 'T3').ai, taskOf(world, id, 'T3').state], ['codex', 'ready']);
  world.runner.schedule();
  await does(world, id, seat(world, 'codex'), 'T3', 'The guide, by the backup.');
  // The check of Codex's work goes to Claude Code, under the payer the owner approved in Beta 1.
  await does(world, id, seat(world, 'claude', 'plan'), 'T4', 'Checked T3.');
  const view = world.brain.project(id);
  assert.deepEqual(view.work.takeovers.map(item => [item.task, item.from, item.to]), [['T3', 'claude', 'codex'], ['T4', 'codex', 'claude']]);
  assert.deepEqual(view.work.tasks.map(task => [task.id, task.ai]), [['T1', 'claude'], ['T2', 'codex'], ['T3', 'codex'], ['T4', 'claude']]);
  assert.deepEqual(view.work.payers.claude.reported.map(item => [item.task, item.signIn]), [['T1', 'not-reported'], ['T4', 'plan']]);
  assert.equal(world.brain.project(id).work.state, 'finished');
  assert.equal(world.brain.integrity(id).ok, true);
});

// S11 (the final review of the store, finding 4): S10 named a window that took a card over only once it had saved. A window
// that takes the card, works on its own account and never saves (it reports the task blocked, runs out of time, or is
// stopped) was named nowhere. The record of the take-over now carries what that window reported.
test('S11: a window that takes an open task card over by the typed line is in the sign-in record from the take-over on, with what it reported, and stays there when it reports the task blocked and saves nothing', async t => {
  const world = place(t);
  const id = approve(world);
  await handedOut(world, id, 'T1');
  const work = world.brain.work;
  const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);
  const reported = () => world.brain.project(id).work.payers.claude.reported.map(({ task, attempt, signIn, takenBy, savedBy }) => [task, attempt, signIn, takenBy, savedBy]);
  const records = () => { const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'));
    try { return db.prepare("SELECT actor, body FROM events WHERE project = ? AND kind = 'task-window-gone' ORDER BY seq").all(id)
      .map(event => [event.actor, JSON.parse(event.body).takenBy, JSON.parse(event.body).signIn]); } finally { db.close(); } };
  const first = work.open('claude', { session: A, signIn: 'plan', ...shownLine(world.brain, 'claude') });
  assert.deepEqual(reported(), [['T1', 1, 'plan', undefined, undefined]]);
  // The window that holds the card opens it again: that is no take-over.
  work.open('claude', { session: A, signIn: 'plan' });
  assert.deepEqual([reported(), records()], [[['T1', 1, 'plan', undefined, undefined]], []]);
  // A window signed in with a Console account takes the card over.
  const second = work.open('claude', { session: B, signIn: 'api', holderAlive: () => false, ...shownLine(world.brain, 'claude') });
  assert.equal(second.delivery, first.delivery, 'the same task card');
  assert.deepEqual(reported(), [['T1', 1, 'plan', ['api'], undefined]], 'named from the take-over on');
  assert.deepEqual(records(), [['spiralmesh', 'typed-line', 'api']]);
  // A third window, which names no sign-in, takes it next: it is recorded as not reported, and a word outside the closed
  // list is never written.
  work.open('claude', { session: C, signIn: 'someone@example.com', holderAlive: () => false, ...shownLine(world.brain, 'claude') });
  assert.deepEqual(reported(), [['T1', 1, 'plan', ['api', 'not-reported'], undefined]]);
  assert.deepEqual(records().at(-1), ['spiralmesh', 'typed-line', undefined]);
  // That window reports the task blocked and saves nothing: all three are still named.
  work.reportBlocked('claude', { session: C, dispatch: second.dispatch }, { delivery: second.delivery, why: 'The price list is missing.' });
  assert.deepEqual([taskOf(world, id, 'T1').state, taskOf(world, id, 'T1').reason], ['blocked', 'AI_BLOCKED']);
  assert.deepEqual(reported(), [['T1', 1, 'plan', ['api', 'not-reported'], undefined]]);
  assert.equal(world.brain.integrity(id).ok, true, 'the history check passes with these records');
  // The ring path's own record of a window that went away (the developer option) is no take-over by the typed line: the
  // task is handed out again, and the window that then opens it is the card's holder like any other.
  const ring = place(t);
  const id2 = approve(ring);
  await handedOut(ring, id2, 'T1');
  const held = ring.brain.work.open('claude', { session: A, signIn: 'plan', ...shownLine(ring.brain, 'claude') });
  assert.equal(ring.brain.work.windowGone(held.dispatch), true);
  ring.brain.work.open('claude', { session: B, signIn: 'api', ...shownLine(ring.brain, 'claude') });
  assert.deepEqual(ring.brain.project(id2).work.payers.claude.reported.map(({ task, signIn, takenBy }) => [task, signIn, takenBy]), [['T1', 'plan', undefined]]);
  // A task a ring window was only rung for and never opened: the window that then opens it takes nothing over. No record
  // is written, and the card's record names that window alone.
  const rung = place(t);
  const id3 = approve(rung);
  await handedOut(rung, id3, 'T1');
  const handOff = rung.brain.work.claudeOpen().find(item => item.project === id3);
  rung.brain.work.rung(handOff.id, A);
  assert.equal(taskOf(rung, id3, 'T1').dispatch.state, 'rung');
  rung.brain.work.open('claude', { session: B, signIn: 'api', ...shownLine(rung.brain, 'claude') });
  const gone = new DatabaseSync(path.join(rung.dataDir, 'brain', 'brain.sqlite'));
  try { assert.equal(gone.prepare("SELECT COUNT(*) AS n FROM events WHERE project = ? AND kind = 'task-window-gone'").get(id3).n, 0); } finally { gone.close(); }
  assert.deepEqual(rung.brain.project(id3).work.payers.claude.reported.map(({ task, signIn, takenBy }) => [task, signIn, takenBy]), [['T1', 'api', undefined]]);
});

// ---------- the launcher's plan and the real bridge, in its own process ----------

// S10 (the review of S6, finding 2): the card's own event is written once, for the window the card first went to. Another
// window, signed in otherwise, can take the open card over and save it, and its account is then the one that did the work.
test('S10: when another window takes an open task card over and saves it, the record names what the saving window reported beside what the first window reported; when the same window saves, it names one report', async t => {
  const world = place(t);
  const id = approve(world);
  await handedOut(world, id, 'T1');
  const work = world.brain.work;
  const A = 'a'.repeat(32), B = 'b'.repeat(32);
  const first = work.open('claude', { session: A, signIn: 'plan', ...shownLine(world.brain, 'claude') });
  // The first window is gone. A second window, signed in with a Console account, types the line and gets the same card.
  const second = work.open('claude', { session: B, signIn: 'api', holderAlive: () => false, ...shownLine(world.brain, 'claude') });
  assert.equal(second.delivery, first.delivery, 'the same task card');
  assert.deepEqual(delivered(world, id).map(event => [event.task, event.signIn]), [['T1', 'plan']], 'the card\'s event was written once, for the first window');
  const reported = () => world.brain.project(id).work.payers.claude.reported.map(({ task, attempt, signIn, savedBy }) => [task, attempt, signIn, savedBy]);
  assert.deepEqual(reported(), [['T1', 1, 'plan', undefined]], 'before the result is saved');
  assert.equal(work.save('claude', { session: B, signIn: 'api', dispatch: second.dispatch }, { delivery: second.delivery, text: 'A brief.' }).status, 'saved');
  assert.deepEqual(reported(), [['T1', 1, 'plan', 'api']], 'the window that saved reported another sign-in');
  assert.equal(world.brain.integrity(id).ok, true);

  // The same window opens and saves: one report, and no second word.
  const other = place(t);
  const id2 = approve(other);
  await handedOut(other, id2, 'T1');
  const card = other.brain.work.open('claude', { session: A, signIn: 'api', ...shownLine(other.brain, 'claude') });
  assert.equal(other.brain.work.save('claude', { session: A, signIn: 'api', dispatch: card.dispatch }, { delivery: card.delivery, text: 'A brief.' }).status, 'saved');
  assert.deepEqual(other.brain.project(id2).work.payers.claude.reported.map(({ task, signIn, savedBy }) => [task, signIn, savedBy]), [['T1', 'api', undefined]]);

  // A card that went to a window that named no sign-in (every Beta 1 window), saved by a window that names one: both are said.
  const third = place(t);
  const id3 = approve(third);
  await handedOut(third, id3, 'T1');
  const old = third.brain.work.open('claude', { session: A, ...shownLine(third.brain, 'claude') });
  assert.equal(third.brain.work.save('claude', { session: A, signIn: 'plan', dispatch: old.dispatch }, { delivery: old.delivery, text: 'A brief.' }).status, 'saved');
  assert.deepEqual(third.brain.project(id3).work.payers.claude.reported.map(({ task, signIn, savedBy }) => [task, signIn, savedBy]), [['T1', 'not-reported', 'plan']]);
  // A word outside the closed list is never written with a result either, and a Codex chat's save carries none.
  const fourth = place(t);
  const id4 = approve(fourth);
  await handedOut(fourth, id4, 'T1');
  const opened = fourth.brain.work.open('claude', { session: A, signIn: 'plan', ...shownLine(fourth.brain, 'claude') });
  fourth.brain.work.save('claude', { session: A, signIn: 'someone@example.com', dispatch: opened.dispatch }, { delivery: opened.delivery, text: 'A brief.' });
  const db = new DatabaseSync(path.join(fourth.dataDir, 'brain', 'brain.sqlite'));
  try {
    const saved = db.prepare("SELECT body FROM events WHERE project = ? AND kind = 'task-saved'").all(id4).map(event => JSON.parse(event.body));
    assert.equal(saved.length, 1);
    assert.equal(Object.hasOwn(saved[0], 'signIn'), false, 'no word outside the closed list is written');
  } finally { db.close(); }
  assert.deepEqual(fourth.brain.project(id4).work.payers.claude.reported.map(({ signIn, savedBy }) => [signIn, savedBy]), [['plan', 'not-reported']]);
});

test('R6: the launcher hands the reported kind to the window\'s bridge as one argument, only for a word of the closed list', () => {
  const dataDir = path.join(os.tmpdir(), 'brain-sign-in-plan');
  const args = options => claudeWindowPlan(dataDir, options).mcp.mcpServers.spiralmesh.args.slice(1);
  const plain = ['--brain-work', '--client', 'claude', '--data-dir', dataDir];
  for (const kind of WINDOW_SIGN_INS) assert.deepEqual(args({ signIn: kind }), [...plain, '--reported-sign-in', kind], kind);
  assert.deepEqual(args({ ring: true, signIn: 'api' }), ['--brain-work-ring', '--client', 'claude', '--data-dir', dataDir, '--reported-sign-in', 'api']);
  for (const other of [undefined, null, '', 'API', ' plan', 'claude-plan', 'not-reported', { kind: 'plan' }, ['plan']])
    assert.deepEqual(args({ signIn: other }), plain, JSON.stringify(other));
  assert.deepEqual(args(), plain);
  // Nothing else in the window's arguments changes with the report.
  const without = claudeWindowPlan(dataDir), withReport = claudeWindowPlan(dataDir, { signIn: 'provider' });
  assert.deepEqual(withReport.args.map(item => (item === JSON.stringify(withReport.mcp) ? 'the bridge' : item)),
    without.args.map(item => (item === JSON.stringify(without.mcp) ? 'the bridge' : item)));
});

function mcpProcess(args) {
  const clean = { ...process.env };
  delete clean.SPIRALMESH_HANDOFF_ASSIGNMENT;
  delete clean.SPIRALMESH_HANDOFF_TOKEN;
  const child = spawn(process.execPath, [bridge, ...args], { env: clean, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const answers = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined) answers.set(message.id, message);
    }
  });
  let id = 0;
  const request = async (method, params = {}) => {
    const n = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    await until(() => answers.has(n), 'No answer to ' + method, 8000);
    return answers.get(n);
  };
  const tool = async (name, input = {}) => {
    const answer = await request('tools/call', { name, arguments: input });
    return { isError: answer.result.isError, text: answer.result.content[0].text };
  };
  return { child, request, tool, async close() { if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit'); } } };
}
const HELLO = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } };
const exitOf = child => Promise.race([once(child, 'exit').then(([code]) => code), sleep(5000).then(() => 'still running')]);

// A stand-in workspace that records what each call of the bridge carries.
async function recordingWorkspace(t, client = 'claude') {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-sign-in-bridge-'));
  const calls = [];
  const server = http.createServer((req, res) => {
    const action = req.url.split('/').pop();
    calls.push({ action, signIn: req.headers[SIGN_IN_HEADER] });
    req.resume();
    req.on('end', () => setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(action === 'wait' ? { ring: null } : { dispatch: 'd'.repeat(64), delivery: 'e'.repeat(64), task: { id: 'T1' } }));
    }, 40));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  mkdirSync(path.join(dataDir, 'brain-work'), { recursive: true });
  writeFileSync(path.join(dataDir, 'brain-work', client + '.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port, token: 'a'.repeat(64) }));
  t.after(async () => { server.closeAllConnections(); server.close(); await once(server, 'close'); rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, calls, of: action => calls.filter(call => call.action === action) };
}

test('R6: the window\'s bridge sends the reported sign-in with every call, each word of the closed list as the launcher hands it over, and none when the launcher named none', async t => {
  await Promise.all([...WINDOW_SIGN_INS, undefined].map(async kind => {
    const workspace = await recordingWorkspace(t);
    // The bridge's own arguments, exactly as the launcher builds them.
    const claude = mcpProcess(claudeWindowPlan(workspace.dataDir, { signIn: kind }).mcp.mcpServers.spiralmesh.args.slice(1));
    t.after(() => claude.close());
    await claude.request('initialize', HELLO);
    await until(() => workspace.of('wait').length >= 2, 'The bridge did not ask the workspace.');
    const opened = await claude.tool('continue_this_project');
    assert.equal(opened.isError, false, opened.text);
    const saved = await claude.tool('save_task_result', { delivery: 'e'.repeat(64), text: 'A brief.' });
    assert.equal(saved.isError, false, saved.text);
    assert.deepEqual(['wait', 'open', 'save'].map(action => [...new Set(workspace.of(action).map(call => call.signIn))]), [[kind], [kind], [kind]], String(kind));
  }));
});

test('R6: the bridge takes the report only as one word of the closed list, only for a Claude Code window, and only in its work modes', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-sign-in-refused-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const stops = async (args, why) => {
    const refused = mcpProcess(args);
    const code = await exitOf(refused.child);
    if (code === 'still running') refused.child.kill();
    assert.ok(code === 1 || code === 2, why + ' (exit ' + code + ')');
  };
  for (const bad of ['PLAN', ' plan', 'plan ', 'plan,api', 'claude-plan', 'none', ''])
    for (const mode of ['--brain-work', '--brain-work-ring'])
      await stops([mode, '--client', 'claude', '--data-dir', dataDir, '--reported-sign-in', bad], mode + ' with ' + JSON.stringify(bad));
  await stops(['--brain-work-app', '--client', 'codex', '--data-dir', dataDir, '--reported-sign-in', 'plan'], 'a Codex chat reports no sign-in');
  await stops(['--client', 'claude', '--data-dir', dataDir, '--reported-sign-in', 'plan'], 'the connector mode takes no report');
  // S12: nor do the shared-project modes of the earlier workbench, for either client. The bridge answers with its usage
  // line and exit 2, before it looks at anything else; without the report the same start ends differently (the control),
  // so this is the refusal of the argument and not of something else about the folder.
  const started = args => spawnSync(process.execPath, [bridge, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const [mode, client] of [['--shared-project', 'claude'], ['--shared-project-read', 'claude'], ['--shared-project-completed-read', 'claude'], ['--shared-project', 'codex']]) {
    const refused = started([mode, '--client', client, '--data-dir', dataDir, '--reported-sign-in', 'plan']);
    assert.deepEqual([refused.status, /^Usage: /.test(refused.stderr)], [2, true], mode + ' for ' + client + ' takes no report');
    assert.notEqual(started([mode, '--client', client, '--data-dir', dataDir]).status, 2, 'the control: ' + mode + ' for ' + client + ' without the report is no usage error');
  }
  // The control: the same word starts a Claude Code work bridge.
  const control = mcpProcess(['--brain-work', '--client', 'claude', '--data-dir', dataDir, '--reported-sign-in', 'plan']);
  t.after(() => control.close());
  assert.deepEqual((await control.request('initialize', HELLO)).result.capabilities, { tools: {} });
});

test('R6 across the process boundary: a real workspace records what the window\'s bridge reported, with the task card the window opened by the typed line', async t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-sign-in-real-'));
  const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, openClaudeWindow: async () => {}, workWaitMs: 150 });
  const claude = mcpProcess(claudeWindowPlan(dataDir, { signIn: 'api' }).mcp.mcpServers.spiralmesh.args.slice(1));
  t.after(async () => { await claude.close(); await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, body: method === 'POST' ? JSON.stringify(body) : undefined,
      headers: { cookie, origin: base, ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': `sign-in-real-${++n}-${Date.now()}` } : {}) } });
    return { status: r.status, json: await r.json() };
  };
  await claude.request('initialize', HELLO);
  const created = await call('POST', '/api/brain/projects', { ask: ASK });
  const id = created.json.project.id;
  assert.equal(created.json.plan.payers.claude.payer, 'claude-code-sign-in');
  assert.equal((await call('POST', `/api/brain/projects/${id}/approve`, { revision: created.json.plan.revision, sha256: created.json.plan.sha256 })).status, 200);
  const view = async () => (await call('GET', `/api/brain/projects/${id}`)).json;
  await until(async () => (await view()).work.tasks[0].state === 'dispatched', 'Task 1 was not handed to Claude Code.');
  // S22: the person types the line the project screen shows, and Claude Code passes its task code.
  const opened = await claude.tool('continue_this_project', { code: (await view()).work.tasks[0].dispatch.code });
  assert.equal(opened.isError, false, opened.text);
  assert.equal(JSON.parse(opened.text).task.id, 'T1');
  const shown = (await view()).work.payers.claude;
  assert.deepEqual([shown.payer, shown.text, shown.reportedBy], ['claude-code-sign-in', NEW_TEXT, REPORTED_BY]);
  assert.deepEqual(shown.reported.map(({ at, ...item }) => item), [{ task: 'T1', attempt: 1, signIn: 'api' }]);
});
