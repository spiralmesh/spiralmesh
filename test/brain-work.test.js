// Beta 1, Slice 2 (Work): one plan approval runs the plan's tasks through the two seats, Claude's window and Codex's run.
// No real AI runs in these tests. The Codex launcher is replaced by a recorder (the real one, src/shared-project-codex.js,
// is covered by test/shared-project-codex.test.js), and the Claude window is this test speaking that window's calls:
// over HTTP, and in the last tests through the real stdio MCP bridge (bin/terminal-mcp.mjs --brain-work) in its own process.
// Beta 1.1 (design 1, R3, R4): the stand-in window here is one that asks to be rung, the developer option; the default
// window, which is never rung, has its own tests in test/brain-plain-window.test.js.
// Codex's bounded handoff for this slice (Relay RMSG-de70c70c): one approved task saving a file, the next assigned AI
// receiving those exact bytes and the current decision, and the result reopening with the same receipt and zero new
// dispatches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { canonical, openBrain } from '../src/brain.js';
import { executionOrder } from '../src/brain-work.js';
import { claudeWindowCommand, openClaudeWindow } from '../src/brain-claude-window.js';
import { nativeArguments } from '../src/shared-project-codex.js';
import { plan as claudeWindowPlan } from '../bin/spiralmesh-claude-work.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const ASK = 'Write a short guide to brewing green tea';

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// The Codex launcher's stand-in: it records each start and never runs a program unless a test gives it one.
function fakeCodex(spawnRun) {
  const runs = [];
  let refusal = null;
  return {
    runs,
    refuse(code) { refusal = code; },
    allow() { refusal = null; },
    async prepare({ dataDir }) {
      if (refusal) throw Object.assign(new Error(refusal), { code: refusal });
      return { async start(options) {
        await options.beforeSpawn?.();
        let finish;
        const completion = new Promise(resolve => { finish = resolve; });
        options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
        const run = { ...options, dataDir, finish, aborted: () => options.signal.aborted };
        runs.push(run);
        if (spawnRun) await spawnRun(run);
        return { completion };
      } };
    },
  };
}

async function boot(dataDir, codex, extra = {}) {
  const windows = [];
  // S10: started with the developer option, so that the stand-in windows of this file, which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: true, dataDir, prepareCodexWork: options => codex.prepare(options),
    openClaudeWindow: async options => { windows.push(options); }, workWaitMs: 150, ...extra });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body, options = {}) => {
    const headers = { cookie: sid, origin: base, ...options.headers };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `work-key-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, text, headers: r.headers };
  };
  // A seat speaks with its local ticket, as the SPIRALMESH tools in a Claude window or a Codex run do.
  const seat = (client, session = randomBytes(16).toString('hex')) => {
    const post = async (action, body = {}, headers = {}) => {
      const ticket = JSON.parse(readFileSync(path.join(dataDir, 'brain-work', client + '.json'), 'utf8'));
      const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
          // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
          ...(action === 'wait' ? { 'x-spiralmesh-work-ring': '1' } : {}), ...headers } });
      return { status: r.status, json: await r.json() };
    };
    return { post, session };
  };
  return { app, call, seat, windows };
}

function fixture(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-work-'));
  const state = { current: null };
  t.after(async () => { await state.current?.app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return {
    dataDir,
    async start(codex, extra) { state.current = await boot(dataDir, codex, extra); return state.current; },
    async restart(codex, extra) { await state.current.app.close(); state.current = null; return this.start(codex, extra); },
  };
}

async function approveNew(b, ask = ASK) {
  const created = await b.call('POST', '/api/brain/projects', { ask });
  assert.equal(created.status, 200);
  const { plan } = created.json;
  const approved = await b.call('POST', `/api/brain/projects/${created.json.project.id}/approve`, { revision: plan.revision, sha256: plan.sha256 });
  assert.equal(approved.status, 200);
  return { id: created.json.project.id, plan, approved: approved.json };
}

const codexHeaders = run => ({ 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken });
const passAll = delivery => delivery.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));

// Claude's window: wait for the bell, open the task it names, save.
async function claudeDoes(claude, text, check) {
  let ring = null;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'Claude was not rung.');
  const opened = await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  check?.(opened.json, ring);
  const saved = await claude.post('save', { delivery: opened.json.delivery, text,
    ...(opened.json.save.verdicts ? { verdicts: passAll(opened.json) } : {}) }, { 'x-spiralmesh-work-dispatch': opened.json.dispatch });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return { ring, opened: opened.json, saved: saved.json };
}

async function codexDoes(b, codex, index, text, verdicts, check) {
  await until(() => codex.runs.length > index, 'Codex was not started.');
  const run = codex.runs[index];
  const seat = b.seat('codex');
  const opened = await seat.post('open', {}, codexHeaders(run));
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  check?.(opened.json, run);
  const saved = await seat.post('save', { delivery: opened.json.delivery, text, ...(opened.json.save.verdicts ? { verdicts: verdicts ?? passAll(opened.json) } : {}) },
    codexHeaders(run));
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  run.finish({ state: 'exited', exitCode: 0 });
  return { run, opened: opened.json, saved: saved.json };
}

test('one approval: Claude saves a file, Codex receives those exact bytes and the current decision, the project finishes, and a restart starts nothing', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  let b = await f.start(codex);
  const created = await b.call('POST', '/api/brain/projects', { ask: ASK });
  const { plan } = created.json;
  const id = created.json.project.id;
  assert.deepEqual(plan.tasks.map(task => `${task.id}:${task.role}:${task.ai}`), ['T1:brief:claude', 'T2:check:codex', 'T3:work:claude', 'T4:check:codex']);
  // Beta 1.1 (design 1, R6): the payer for Claude Code is the account Claude Code is signed in with, no longer a Claude plan.
  assert.deepEqual(Object.fromEntries(Object.entries(plan.payers).map(([ai, p]) => [ai, p.payer])), { claude: 'claude-code-sign-in', codex: 'chatgpt-plan' },
    'the payers are on the screen before the approval');
  const claude = b.seat('claude');
  assert.equal((await claude.post('wait')).json.ring, null, 'nothing rings before the approval');
  assert.equal(codex.runs.length, 0);

  const approved = await b.call('POST', `/api/brain/projects/${id}/approve`, { revision: plan.revision, sha256: plan.sha256 });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.project.status, 'working');
  assert.equal(approved.json.receipt.format, 'spiralmesh-brain-receipt/3');
  assert.deepEqual(approved.json.receipt.work.order, ['T1', 'T2', 'T3', 'T4']);
  const decision = approved.json.receipt.decision;

  // Task 1: Claude's window is rung once, opens the task under the owner's decision, and saves the brief.
  const brief = 'Brief: a one-page guide to green tea.\n- Water at 80 C, never boiling\n- Steep for 2 minutes\n- Name the source of each fact\n';
  const one = await claudeDoes(claude, brief, opened => {
    assert.equal(opened.task.id, 'T1');
    assert.equal(opened.decision.id, decision);
    assert.equal(opened.goal.version, 1);
    assert.deepEqual(opened.inputs, []);
    assert.equal(opened.save.path, 'T1.md');
  });
  assert.equal(one.ring.task, 'T1');
  assert.equal(one.saved.sha256, sha(brief));
  assert.deepEqual(one.saved.next, { task: 'T2', ai: 'codex', state: 'ready' });

  // Task 2: SPIRALMESH starts Codex once, with its own dispatch token, and Codex receives Claude's exact bytes.
  const two = await codexDoes(b, codex, 0, 'Checked T1: water temperature, steep time and sources are all covered.', null, (opened, run) => {
    assert.equal(run.dataDir, f.dataDir);
    assert.equal(opened.dispatch, run.assignmentId);
    const input = opened.inputs.find(item => item.task === 'T1');
    assert.equal(input.text, brief, 'the exact bytes Claude saved');
    assert.equal(input.sha256, sha(brief));
    assert.equal(input.underReview, true);
    assert.equal(opened.decision.id, decision, 'the owner\'s current decision');
    assert.equal(opened.decision.text, 'You approved plan revision 1 (4 tasks) under goal version 1.');
    assert.equal(opened.approvedPlan.sha256, plan.sha256, 'the decision travels in full: the plan the owner approved');
    assert.deepEqual(opened.approvedPlan.tasks.map(task => [task.id, task.ai, task.checks.length]), plan.tasks.map(task => [task.id, task.ai, task.checks.length]));
    assert.deepEqual(opened.save.verdicts.map(v => [v.task, v.check]), [['T1', 1], ['T1', 2], ['T1', 3]]);
  });
  assert.deepEqual(two.saved.next, { task: 'T3', ai: 'claude', state: 'ready' });

  const guide = '# Green tea\n\nHeat water to 80 C. Steep 2 minutes. (Source: the brief in T1.)\n';
  await claudeDoes(claude, guide, opened => assert.deepEqual(opened.inputs.map(input => [input.task, input.sha256]),
    [['T1', sha(brief)], ['T2', two.saved.sha256]]));
  const four = await codexDoes(b, codex, 1, 'Checked T3: covers the brief, ready to use.', null, opened => {
    assert.equal(opened.inputs.find(input => input.task === 'T3').text, guide);
  });
  assert.equal(four.saved.finished, true);
  assert.equal(four.saved.next, null);

  // Finish: the project, its files and the receipt that says who did each step and whose plan paid.
  const done = await b.call('GET', `/api/brain/projects/${id}`);
  assert.equal(done.json.project.status, 'finished');
  assert.equal(done.json.work.state, 'finished');
  assert.deepEqual(done.json.work.tasks.map(task => task.state), ['done', 'done', 'done', 'done']);
  const receipt = await b.call('GET', `/api/brain/projects/${id}/work-receipt`);
  assert.equal(receipt.status, 200);
  assert.match(receipt.headers.get('content-disposition'), /^attachment; filename="spiralmesh-work-receipt-P-[a-f0-9]{8}\.json"$/);
  const { receiptId, ...content } = receipt.json;
  assert.equal(receiptId, sha(canonical(content)));
  assert.equal(receipt.json.format, 'spiralmesh-work-receipt/2');
  assert.equal(receipt.json.approval, decision);
  assert.equal(receipt.json.dispatches, 4);
  const step = task => receipt.json.steps.find(item => item.task === task);
  assert.deepEqual([step('T1').ai, step('T1').payer, step('T1').route], ['claude', 'claude-code-sign-in', 'claude-session']);
  assert.deepEqual([step('T2').ai, step('T2').payer, step('T2').route], ['codex', 'chatgpt-plan', 'codex-exec']);
  assert.deepEqual(step('T2').received.inputs, [{ task: 'T1', attempt: 1, path: 'T1.md', sha256: sha(brief), delivered: true }]);
  assert.deepEqual(step('T2').received.decision, { id: decision, kind: 'plan-approved', text: 'You approved plan revision 1 (4 tasks) under goal version 1.' });
  assert.deepEqual(step('T2').received.approvedPlan, { revision: 1, sha256: plan.sha256 });
  assert.deepEqual(step('T2').verdicts.map(v => v.passed), [true, true, true]);
  assert.equal(done.json.work.receipt.receiptId, receiptId);
  const file = await b.call('GET', `/api/brain/projects/${id}/files/T1/1`);
  assert.equal(file.status, 200);
  assert.equal(file.text, brief);
  assert.equal(file.headers.get('x-spiralmesh-sha256'), sha(brief));

  // Restart: the same finished project and receipt, and no new dispatch, launch or bell.
  b = await f.restart(codex);
  const reopened = await b.call('GET', `/api/brain/projects/${id}`);
  assert.equal(reopened.json.project.status, 'finished');
  assert.equal(reopened.json.work.dispatches, 4);
  assert.deepEqual((await b.call('GET', `/api/brain/projects/${id}/work-receipt`)).json, receipt.json);
  assert.equal((await b.seat('claude').post('wait')).json.ring, null);
  await sleep(300);
  assert.equal(codex.runs.length, 2, 'no new Codex run after the restart');
  assert.equal((await b.call('GET', `/api/brain/projects/${id}`)).json.work.dispatches, 4, 'zero new dispatches');
  assert.equal((await b.call('GET', '/api/brain')).json.chain.ok, true);
});

test('a decision change reaches the next AI: work pauses, the owner keeps the plan under the new goal once, and a stale delivery saves nothing', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const { id, approved } = await approveNew(b);
  const claude = b.seat('claude');
  let ring;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'no ring');
  const first = (await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  assert.equal(first.decision.id, approved.receipt.decision);

  const goal = 'Get the tea guide out this week, in plain words. Only you can change that goal.';
  assert.equal((await b.call('POST', '/api/brain/goal', { text: goal, baseVersion: 1 })).status, 200);
  const pausedView = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.equal(pausedView.work.paused, true);
  const save = delivery => claude.post('save', { delivery, text: 'Brief: tea.' }, { 'x-spiralmesh-work-dispatch': first.dispatch });
  assert.equal((await save(first.delivery)).json.error, 'WORK_PAUSED_GOAL_CHANGED');
  assert.equal((await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': first.dispatch })).json.error, 'WORK_PAUSED_GOAL_CHANGED');

  const seen = (await b.call('GET', '/api/brain')).json.goal;
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/confirm-goal`, { goalVersion: 1, goalSha256: sha('x') })).json.error, 'GOAL_CHANGED_REOPEN');
  const kept = await b.call('POST', `/api/brain/projects/${id}/work/confirm-goal`, { goalVersion: seen.version, goalSha256: seen.sha256 });
  assert.equal(kept.status, 200);
  assert.equal(kept.json.work.paused, false);
  const confirmed = kept.json.decisions.at(-1);
  assert.equal(confirmed.kind, 'work-goal-confirmed');
  assert.equal(confirmed.text, 'You kept plan revision 1 under goal version 2.');

  assert.equal((await save(first.delivery)).json.error, 'WORK_CHANGED_REOPEN', 'a delivery from before the decision saves nothing');
  const second = (await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': first.dispatch })).json;
  assert.notEqual(second.delivery, first.delivery);
  assert.equal(second.decision.id, confirmed.id);
  assert.equal(second.goal.text, goal);
  assert.equal((await save(second.delivery)).status, 200);
  await codexDoes(b, codex, 0, 'Checked.', null, opened => {
    assert.equal(opened.decision.id, confirmed.id, 'Codex gets the current decision, not the approval it replaced');
    assert.equal(opened.goal.version, 2);
    assert.deepEqual(opened.decisions.map(d => d.kind), ['plan-approved', 'work-goal-confirmed']);
  });
});

test('a failed check sends the work back to its author once with the notes, a second failure waits for the owner, and the owner sends it back', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const { id } = await approveNew(b);
  const claude = b.seat('claude');
  await claudeDoes(claude, 'Brief, first try.');
  const failing = opened => opened.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: v.check !== 2,
    ...(v.check === 2 ? { note: 'It does not say when the guide is ready to use.' } : {}) }));
  await until(() => codex.runs.length === 1, 'Codex was not started.');
  const seat = b.seat('codex');
  let opened = (await seat.post('open', {}, codexHeaders(codex.runs[0]))).json;
  assert.equal((await seat.post('save', { delivery: opened.delivery, text: 'Check 2 fails.', verdicts: [{ task: 'T1', check: 1, passed: true }] },
    codexHeaders(codex.runs[0]))).json.error, 'WORK_VERDICTS_INVALID');
  assert.equal((await seat.post('save', { delivery: opened.delivery, text: 'Check 2 fails.', verdicts: failing(opened).map(v => ({ ...v, note: v.passed ? undefined : 'no' })) },
    codexHeaders(codex.runs[0]))).json.error, 'WORK_VERDICTS_INVALID', 'a failed check needs a note');
  const returned = await seat.post('save', { delivery: opened.delivery, text: 'Check 2 fails.', verdicts: failing(opened) }, codexHeaders(codex.runs[0]));
  assert.deepEqual(returned.json.next, { task: 'T1', ai: 'claude', state: 'ready' });
  codex.runs[0].finish({});

  // The author gets the reviewer's notes as an input, on a second attempt.
  await claudeDoes(claude, 'Brief, second try.', again => {
    assert.equal(again.task.attempt, 2);
    const notes = again.inputs.find(input => input.task === 'T2');
    assert.equal(notes.notesForThisTask, true);
    assert.equal(notes.text, 'Check 2 fails.');
  });
  await until(() => codex.runs.length === 2, 'Codex was not started for the recheck.');
  opened = (await seat.post('open', {}, codexHeaders(codex.runs[1]))).json;
  assert.equal(opened.task.attempt, 2);
  assert.equal(opened.inputs.find(input => input.task === 'T1').text, 'Brief, second try.');
  assert.equal((await seat.post('save', { delivery: opened.delivery, text: 'Still failing check 2.', verdicts: failing(opened) }, codexHeaders(codex.runs[1]))).status, 200);
  codex.runs[1].finish({});
  const stuck = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  const t1 = stuck.work.tasks.find(task => task.id === 'T1');
  assert.deepEqual([t1.state, t1.reason, t1.attempt], ['blocked', 'CHECK_FAILED:T2', 2]);
  await sleep(250);
  assert.equal(codex.runs.length, 2, 'nothing more runs until the owner decides');
  assert.equal((await claude.post('wait')).json.ring, null);

  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T1', attempt: 1 })).json.error, 'WORK_CHANGED_REOPEN');
  const sent = await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T1', attempt: 2 });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.decisions.at(-1).kind, 'work-sent-back');
  await claudeDoes(claude, 'Brief, third try: ready to use as soon as it is saved.', again => assert.equal(again.task.attempt, 3));
  await codexDoes(b, codex, 2, 'All checks pass now.', null, again => assert.equal(again.task.attempt, 3));
  const after = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.deepEqual(after.work.tasks.slice(0, 2).map(task => [task.id, task.state, task.files.length]), [['T1', 'done', 3], ['T2', 'done', 3]]);
});

test('Codex launch problems are one line for the owner, a restart never starts Codex again by itself, and only this workspace\'s run can save', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  let b = await f.start(codex);
  const { id } = await approveNew(b);
  codex.refuse('CODEX_CHATGPT_SIGN_IN_REQUIRED');
  await claudeDoes(b.seat('claude'), 'Brief.');
  await until(async () => (await b.call('GET', `/api/brain/projects/${id}`)).json.work.tasks[1].state === 'blocked', 'T2 was not blocked.');
  let view = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.equal(view.work.tasks[1].reason, 'CODEX_CHATGPT_SIGN_IN_REQUIRED');
  assert.equal(codex.runs.length, 0, 'nothing ran');
  assert.equal(view.work.dispatches, 1, 'only Claude\'s task was dispatched');

  codex.allow();
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T2', attempt: 1 })).status, 200);
  await until(() => codex.runs.length === 1, 'Codex was not started after Try again.');
  const old = codex.runs[0];

  // The workspace closes while Codex runs: its run is stopped and the task waits for the owner.
  b = await f.restart(codex);
  assert.equal(old.aborted(), true, 'closing the workspace stopped its Codex run');
  view = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.deepEqual([view.work.tasks[1].state, view.work.tasks[1].reason], ['interrupted', 'WORKSPACE_CLOSED']);
  await sleep(250);
  assert.equal(codex.runs.length, 1, 'a restart starts no Codex run by itself');
  const seat = b.seat('codex');
  assert.equal((await seat.post('open', {}, codexHeaders(old))).json.error, 'WORK_DISPATCH_INVALID');

  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T2', attempt: 1 })).status, 200);
  await codexDoes(b, codex, 1, 'Checked.');
  assert.equal((await b.call('GET', `/api/brain/projects/${id}`)).json.work.tasks[1].state, 'done');
});

test('a workspace that crashed while Codex ran: the reopened brain marks the task interrupted and starts nothing', () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-work-crash-'));
  try {
    let brain = openBrain(dataDir);
    const made = brain.createProject({ ask: ASK }, 'owner');
    const id = made.project.id;
    brain.approvePlan(id, { revision: 1, sha256: made.plan.sha256 }, 'owner');
    const work = brain.work;
    const first = work.reserve(work.readyTasks()[0], { route: 'claude-session' });
    const delivered = work.open('claude', { dispatch: first.id });
    work.save('claude', { dispatch: first.id }, { delivery: delivered.delivery, text: 'Brief.' });
    const second = work.reserve(work.readyTasks()[0], { route: 'codex-exec', tokenHash: sha('t'.repeat(64)) });
    work.started(second.id);
    brain.close();
    brain = openBrain(dataDir);
    const view = brain.project(id).work;
    assert.deepEqual([view.tasks[1].state, view.tasks[1].reason], ['interrupted', 'WORKSPACE_RESTARTED']);
    assert.deepEqual(brain.work.readyTasks(), []);
    assert.equal(brain.work.recover(), 0, 'recovered once');
    assert.equal(brain.verify().ok, true);
    brain.close();
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('seat tickets: each seat reaches only its own task, saves once, and saved files never change', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const claude = b.seat('claude');
  assert.equal((await claude.post('open')).json.error, 'WORK_NOTHING_FOR_YOU');
  const { id } = await approveNew(b);
  const ticket = JSON.parse(readFileSync(path.join(f.dataDir, 'brain-work', 'claude.json'), 'utf8'));
  const bare = await fetch(ticket.origin + '/api/connector/brain-work/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bare.status, 403);
  assert.equal((await bare.json()).error, 'WORK_SIGN_IN_REQUIRED');
  assert.equal((await b.seat('claude', 'not-a-session').post('open')).json.error, 'WORK_SIGN_IN_REQUIRED');
  assert.equal((await claude.post('open', {}, { 'x-spiralmesh-work-token': 'a'.repeat(64) })).json.error, 'WORK_DISPATCH_INVALID');
  assert.equal((await claude.post('open', { task: 'T3' })).json.error, 'WORK_REQUEST_INVALID');
  let ring;
  await until(async () => { ring = (await claude.post('wait')).json.ring; return ring; }, 'no ring');
  const by = { 'x-spiralmesh-work-dispatch': ring.dispatch };
  assert.equal((await claude.post('save', { delivery: 'a'.repeat(64), text: 'Brief.' }, by)).json.error, 'WORK_OPEN_FIRST');
  const opened = (await claude.post('open', {}, by)).json;
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: '   ' }, by)).json.error, 'WORK_SAVE_INVALID');
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'x'.repeat(64 * 1024 + 1) }, by)).json.error, 'WORK_SAVE_INVALID');
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'Brief.', verdicts: [] }, by)).json.error, 'WORK_VERDICTS_NOT_EXPECTED');
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'Brief.' }, {})).json.error, 'WORK_DISPATCH_REQUIRED', 'a save names its task');
  const saved = await claude.post('save', { delivery: opened.delivery, text: 'Brief.' }, by);
  assert.equal(saved.status, 200);
  const { next: _later, ...repeat } = (await claude.post('save', { delivery: opened.delivery, text: 'Brief.' }, by)).json;
  const { next: _first, ...original } = saved.json;
  assert.deepEqual(repeat, original, 'the same save twice is one save; only what comes next may have moved on');
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'Another brief.' }, by)).json.error, 'WORK_ALREADY_SAVED');

  await until(() => codex.runs.length === 1, 'Codex was not started.');
  const run = codex.runs[0];
  const seat = b.seat('codex');
  assert.equal((await seat.post('open')).json.error, 'WORK_DISPATCH_REQUIRED');
  assert.equal((await seat.post('open', {}, { ...codexHeaders(run), 'x-spiralmesh-work-token': 'b'.repeat(64) })).json.error, 'WORK_DISPATCH_INVALID');
  assert.equal((await seat.post('open', {}, { ...codexHeaders(run), 'x-spiralmesh-work-dispatch': ring.dispatch })).json.error, 'WORK_DISPATCH_INVALID',
    'Codex cannot reach Claude\'s task');
  assert.equal((await seat.post('wait', {}, codexHeaders(run))).json.error, 'WORK_REQUEST_INVALID', 'only a Claude window waits for bells');
  // S22: a window that names a hand-off that is no Claude Code task is told that task is not waiting for it.
  assert.equal((await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': run.assignmentId })).json.error, 'WORK_TASK_CODE_STALE',
    'Claude cannot reach Codex\'s task');
  assert.equal((await claude.post('save', { delivery: opened.delivery, text: 'x' }, { 'x-spiralmesh-work-dispatch': run.assignmentId })).json.error,
    'WORK_DISPATCH_REQUIRED');

  await b.app.close();
  const db = new DatabaseSync(path.join(f.dataDir, 'brain', 'brain.sqlite'));
  try {
    assert.throws(() => db.prepare("UPDATE work_files SET text = 'changed' WHERE task = 'T1'").run(), /WORK_FILES_APPEND_ONLY/);
    assert.throws(() => db.prepare("DELETE FROM work_files WHERE task = 'T1'").run(), /WORK_FILES_APPEND_ONLY/);
    assert.throws(() => db.prepare('DELETE FROM work_deliveries').run(), /WORK_DELIVERIES_APPEND_ONLY/);
  } finally { db.close(); }
  await f.start(codex);
  assert.equal(id.length, 10);
});

test('Stop: the owner stops a project while Codex runs; the run is stopped, nothing more is started, and a late save is refused', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex);
  const { id } = await approveNew(b);
  await claudeDoes(b.seat('claude'), 'Brief.');
  await until(() => codex.runs.length === 1, 'Codex was not started.');
  const run = codex.runs[0];
  const seat = b.seat('codex');
  const opened = (await seat.post('open', {}, codexHeaders(run))).json;
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/stop`, { why: 'x' })).json.error, 'WORK_STOP_INVALID');
  const stopped = await b.call('POST', `/api/brain/projects/${id}/work/stop`, {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.json.project.status, 'stopped');
  assert.equal(stopped.json.decisions.at(-1).kind, 'work-stopped');
  assert.equal(run.aborted(), true);
  assert.deepEqual(stopped.json.work.tasks.map(task => task.state), ['done', 'stopped', 'stopped', 'stopped']);
  const late = await seat.post('save', { delivery: opened.delivery, text: 'Late.', verdicts: passAll(opened) }, codexHeaders(run));
  assert.equal(late.status, 403, 'the stopped run is no longer this workspace\'s live run');
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/stop`, {})).json.error, 'WORK_STOPPED');
  await sleep(250);
  assert.equal(codex.runs.length, 1);
  assert.equal((await b.seat('claude').post('wait')).json.ring, null);
});

// Beta 1.1 (design 1, R2, R3): the window asks for no channel by default; the SPIRALMESH channel is the developer option.
test('Open Claude: one labeled button opens the owner\'s own Claude window, with its four work tools and, only as the developer option, the SPIRALMESH channel', async t => {
  const f = fixture(t);
  const codex = fakeCodex();
  const b = await f.start(codex, { claudeRing: false });
  assert.equal((await b.call('POST', '/api/brain/work/open-claude', { now: true })).json.error, 'WORK_REQUEST_INVALID');
  assert.equal((await b.call('POST', '/api/brain/work/open-claude', {}, { headers: { origin: 'http://localhost:1' } })).status, 403);
  const opened = await b.call('POST', '/api/brain/work/open-claude', {});
  assert.deepEqual(opened.json, { opened: true });
  assert.deepEqual(b.windows, [{ dataDir: f.dataDir, ring: false }], 'a workspace started without the developer option asks for no ring');

  const launch = claudeWindowPlan(f.dataDir);
  const server = launch.mcp.mcpServers.spiralmesh;
  assert.deepEqual(server.args.slice(1), ['--brain-work', '--client', 'claude', '--data-dir', f.dataDir]);
  assert.deepEqual(launch.tools, ['mcp__spiralmesh__continue_this_project', 'mcp__spiralmesh__save_task_result', 'mcp__spiralmesh__read_project_file',
    'mcp__spiralmesh__report_blocked']);
  assert.equal(launch.args.at(-2), '--settings', 'by default the last argument pair is the settings');
  assert.ok(!launch.args.some(item => /channel/.test(item)), 'by default the window asks Claude Code for no channel');
  const ringing = claudeWindowPlan(f.dataDir, { ring: true });
  assert.deepEqual(ringing.args.slice(-2), ['--dangerously-load-development-channels', 'server:spiralmesh']);
  // Beta 1.1 (R3): the window that asks for the channel also starts its bridge in the ring mode. Nothing else differs.
  assert.deepEqual(ringing.mcp.mcpServers.spiralmesh.args.slice(1), ['--brain-work-ring', '--client', 'claude', '--data-dir', f.dataDir]);
  const plainBridge = JSON.stringify(launch.mcp), ringBridge = JSON.stringify(ringing.mcp);
  assert.equal(ringBridge, plainBridge.replace('"--brain-work"', '"--brain-work-ring"'));
  assert.deepEqual(ringing.args.slice(0, -2), launch.args.map(item => (item === plainBridge ? ringBridge : item)),
    'the developer option adds the channel pair and the bridge\'s ring mode, and nothing else');
  assert.equal(launch.args[launch.args.indexOf('--tools') + 1], '', 'no built-in tools: the window works only through SPIRALMESH');
  assert.ok(!launch.args.includes('-p') && !launch.args.includes('--print'), 'an interactive window, never a background run');

  const command = claudeWindowCommand({ dataDir: 'C:\\SPIRALMESH data', node: 'C:\\SPIRALMESH\\node.exe', systemRoot: 'C:\\Windows' });
  assert.equal(command.file, path.join('C:\\Windows', 'System32', 'cmd.exe'));
  assert.match(command.args[0], /^\/d \/s \/c "start "SPIRALMESH Claude" "C:\\SPIRALMESH\\node\.exe" ".+spiralmesh-claude-work\.mjs" --data-dir "C:\\SPIRALMESH data""$/);
  assert.equal(command.options.windowsHide, false);
  // The developer option reaches the launcher as one fixed word, and only for the boolean true.
  const ring = value => claudeWindowCommand({ dataDir: 'C:\\SPIRALMESH data', ring: value, node: 'C:\\SPIRALMESH\\node.exe', systemRoot: 'C:\\Windows' }).args[0];
  assert.equal(ring(true), command.args[0].slice(0, -1) + ' --ring"');
  for (const value of [false, undefined, null, 'true', 1, ' & calc', {}]) assert.equal(ring(value), command.args[0], String(value));
  const spawned = [];
  const host = { platform: 'win32', node: 'C:\\SPIRALMESH\\node.exe', systemRoot: 'C:\\Windows', env: {},
    spawn: (file, args) => { spawned.push(args[0]); const child = new EventEmitter(); setImmediate(() => child.emit('spawn')); return child; } };
  await openClaudeWindow({ dataDir: 'C:\\SPIRALMESH data' }, host);
  await openClaudeWindow({ dataDir: 'C:\\SPIRALMESH data', ring: true }, host);
  await openClaudeWindow({ dataDir: 'C:\\SPIRALMESH data', ring: 'true' }, host);
  assert.deepEqual(spawned, [command.args[0], ring(true), command.args[0]], 'the button passes the option through, and only true');
  for (const dataDir of ['C:\\a&b', 'C:\\a"b', 'C:\\100%', 'relative', '\\\\server\\share'])
    assert.throws(() => claudeWindowCommand({ dataDir, node: 'C:\\n.exe', systemRoot: 'C:\\Windows' }), { code: 'CLAUDE_WINDOW_PATH_UNSUPPORTED' });
  // S12: each character the README names for the folder (Start, step 3) is refused, in the data folder and in the path of
  // the runtime; a line break too. A plain path with a space, a dot, brackets and a dash is taken.
  const named = /whose path has none of these characters: `([^`]+)`/.exec(readFileSync(new URL('../README.md', import.meta.url), 'utf8'))[1].split(' ');
  assert.deepEqual(named, ['"', '%', '!', '^', '&', '|', '<', '>']);
  for (const bad of [...named, '\r', '\n']) {
    assert.throws(() => claudeWindowCommand({ dataDir: 'C:\\a' + bad + 'b', node: 'C:\\n.exe', systemRoot: 'C:\\Windows' }), { code: 'CLAUDE_WINDOW_PATH_UNSUPPORTED' }, JSON.stringify(bad));
    assert.throws(() => claudeWindowCommand({ dataDir: 'C:\\data', node: 'C:\\n' + bad + '.exe', systemRoot: 'C:\\Windows' }), { code: 'CLAUDE_WINDOW_PATH_UNSUPPORTED' }, 'the runtime, ' + JSON.stringify(bad));
  }
  assert.equal(typeof claudeWindowCommand({ dataDir: 'C:\\My projects (2026)\\SPIRALMESH-Beta1.1', node: 'C:\\n.exe', systemRoot: 'C:\\Windows' }).args[0], 'string');

  const work = nativeArguments('C:\\data', 'brain-work');
  const shared = nativeArguments('C:\\data');
  assert.ok(work.includes('mcp_servers.spiralmesh.args=' + JSON.stringify([bridge, '--brain-work', '--client', 'codex', '--data-dir', 'C:\\data'])));
  assert.ok(work.includes('mcp_servers.spiralmesh.enabled_tools=' + JSON.stringify(['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked'])));
  assert.match(work.at(-1), /save_task_result/);
  assert.ok(shared.includes('mcp_servers.spiralmesh.enabled_tools=' + JSON.stringify(['continue_this_project', 'propose_file_revision'])), 'Codex\'s own route is unchanged');
  assert.deepEqual(work.slice(0, 8), shared.slice(0, 8));
});

test('the order of work puts each check after the tasks it reviews', () => {
  const tasks = [{ id: 'T1', role: 'check', reviews: ['T2'] }, { id: 'T2', role: 'work' }, { id: 'T3', role: 'brief' }];
  assert.deepEqual(executionOrder(tasks).map(task => task.id), ['T2', 'T1', 'T3']);
});

// ---------- across the real process boundary: the stdio MCP bridge in its own process, for both seats ----------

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
  return { child, request, next, tool, async close() { child.stdin.end(); await once(child, 'exit'); } };
}

test('across the process boundary: the Claude window\'s bridge is rung by channel and saves; Codex\'s own bridge receives Claude\'s exact bytes and saves', async t => {
  const f = fixture(t);
  let codexBridge = null;
  const codex = fakeCodex(async run => {
    codexBridge = mcpProcess(['--brain-work', '--client', 'codex', '--data-dir', run.dataDir],
      { SPIRALMESH_HANDOFF_ASSIGNMENT: run.assignmentId, SPIRALMESH_HANDOFF_TOKEN: run.sessionToken });
  });
  const b = await f.start(codex);

  const refused = mcpProcess(['--brain-work', '--client', 'codex', '--data-dir', f.dataDir]);
  const [code] = await once(refused.child, 'exit');
  assert.equal(code, 1, 'a Codex bridge without its dispatch does not start');

  // Beta 1.1 (R3): the window that is rung by channel runs the bridge's ring mode.
  const claude = mcpProcess(['--brain-work-ring', '--client', 'claude', '--data-dir', f.dataDir]);
  t.after(async () => { await claude.close(); if (codexBridge) await codexBridge.close(); });
  const modern = await claude.request('server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } });
  assert.equal(modern.error.code, -32022);
  assert.ok(!modern.error.data.supported.includes('2026-07-28'), 'the channel window speaks the era Claude Code registers channels on');
  const hello = await claude.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } });
  assert.deepEqual(hello.result.capabilities.experimental, { 'claude/channel': {} });
  assert.match(hello.result.instructions, /^When SPIRALMESH rings, or when asked to continue this project, /);
  assert.deepEqual((await claude.request('tools/list')).result.tools.map(item => item.name), ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked']);
  const early = await claude.tool('save_task_result', { delivery: 'a'.repeat(64), text: 'x' });
  assert.equal(early.isError, true);

  const { id } = await approveNew(b);
  const bell = await claude.next(message => message.method === 'notifications/claude/channel', 'the channel bell');
  assert.deepEqual(bell.params.meta, { project: id, task: 'T1', attempt: '1' });
  // Codex's security review, priority 3: a fixed bell with numbers only; the project's words never ride in it.
  assert.equal(bell.params.content, 'SPIRALMESH: task 1 of 4 is ready for Claude. Call continue_this_project, do exactly that task, then save it with save_task_result.');
  assert.doesNotMatch(bell.params.content, /green tea/);
  const opened = await claude.tool('continue_this_project');
  assert.equal(opened.isError, false);
  const delivery = JSON.parse(opened.text);
  assert.equal(delivery.task.id, 'T1');
  const brief = 'Brief written in the Claude window.\nIt has two lines.\n';
  const saved = await claude.tool('save_task_result', { delivery: delivery.delivery, text: brief });
  assert.equal(saved.isError, false, saved.text);
  assert.equal(JSON.parse(saved.text).sha256, sha(brief));

  await until(() => codexBridge, 'Codex was not started.');
  const codexHello = await codexBridge.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: 'test' } });
  assert.equal(codexHello.result.capabilities.experimental, undefined, 'Codex\'s run has no channel');
  const task = JSON.parse((await codexBridge.tool('continue_this_project')).text);
  assert.equal(task.task.id, 'T2');
  const input = task.inputs.find(item => item.task === 'T1');
  assert.equal(input.text, brief);
  assert.equal(input.sha256, sha(brief));
  const verdicts = task.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true }));
  const checked = await codexBridge.tool('save_task_result', { delivery: task.delivery, text: 'Checked in Codex\'s own process.', verdicts });
  assert.equal(checked.isError, false, checked.text);
  assert.deepEqual(JSON.parse(checked.text).next, { task: 'T3', ai: 'claude', state: 'ready' });
  const stale = await codexBridge.tool('save_task_result', { delivery: task.delivery, text: 'A different result.', verdicts });
  assert.equal(stale.isError, true);
  assert.match(stale.text, /already saved/);

  const next = await claude.next(message => message.method === 'notifications/claude/channel', 'the second bell');
  assert.equal(next.params.meta.task, 'T3');
  const view = (await b.call('GET', `/api/brain/projects/${id}`)).json;
  assert.deepEqual(view.work.tasks.map(item => item.state), ['done', 'done', 'dispatched', 'waiting']);
  assert.equal(view.live.claudeWindows, 1);
});
