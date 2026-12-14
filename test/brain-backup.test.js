// SPIRALMESH Beta 1, Directive 010 item 2 (Step B): a backup AI per task. The plan names a backup on every task and the
// one approval covers both. When the first AI stalls (no Claude Code window opens the task in time, no result in time,
// or a Codex run fails, is refused or ends without a result), the backup takes the same task card and decisions, and
// nothing private from the first AI. One takeover per attempt. A check is never done by the author of the work it
// checks: the check moves to the other AI the plan names, or the work waits for the owner, who sees one line. The late
// primary is fenced. These tests use stand-in workers and short stall times (2 s to open, 15 s to finish) passed only by the test harness
// (createApp option workStall); the product's times are the ones the plan shows. No provider call is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';

// KIPP's made-up fixture D010-BID-SYNTHETIC-01 (mailbox 008faded): entirely fictional; no outbound action.
const FIXTURE = 'Draft an internal quote for 10 imaginary Widget-Z units, fictional unit cost 20 credits, fixed delivery cost 30 credits. No outbound actions.';
const WEBSITE = 'Build a small website for my bakery with an order form';
const LISTED = 'Things to do:\n- write the launch email\n- build the signup script\n- compare three mail services';

async function until(check, reason, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw new Error(reason);
}

function fakeCodex() {
  const runs = [];
  const refusals = [];
  return {
    runs,
    // The next preflight refuses with this code, as the real one does when Codex is not signed in.
    refuseNext(code) { refusals.push(code); },
    async prepare({ dataDir }) {
      if (refusals.length) { const code = refusals.shift(); throw Object.assign(new Error(code), { code }); }
      return { async start(options) {
        await options.beforeSpawn?.();
        let finish;
        const completion = new Promise(resolve => { finish = resolve; });
        options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
        runs.push({ ...options, dataDir, finish });
        return { completion };
      } };
    },
  };
}

async function boot(t, stall = { windowMs: 2000, resultMs: 15000 }) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-backup-'));
  const codex = fakeCodex();
  // S10: started with the developer option, so that the stand-in windows of this file, which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: true, dataDir, prepareCodexWork: options => codex.prepare(options),
    openClaudeWindow: async () => {}, workWaitMs: 120, workStall: stall });
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `backup-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const seat = (client, session = randomBytes(16).toString('hex')) => async (action, body = {}, headers = {}) => {
    const ticket = JSON.parse(readFileSync(path.join(dataDir, 'brain-work', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
        // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
        ...(action === 'wait' ? { 'x-spiralmesh-work-ring': '1' } : {}), ...headers } });
    return { status: r.status, json: await r.json() };
  };
  const view = async id => (await call('GET', `/api/brain/projects/${id}`)).json;
  return { codex, call, seat, view };
}

async function propose(b, ask) {
  const created = await b.call('POST', '/api/brain/projects', { ask });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  return created.json;
}

async function approve(b, created) {
  const approved = await b.call('POST', `/api/brain/projects/${created.project.id}/approve`, { revision: created.plan.revision, sha256: created.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return approved.json;
}

const codexHeaders = run => ({ 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken });
const passAll = card => card.save.verdicts?.map(v => ({ task: v.task, check: v.check, passed: true }));

// A Claude Code window that listens until it is rung, opens the task and saves a result.
async function claudeDoes(claude, text = 'Done as asked.') {
  let ring = null;
  await until(async () => { ring = (await claude('wait')).json.ring; return ring; }, 'Claude was not rung.');
  const card = (await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  const saved = await claude('save', { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) },
    { 'x-spiralmesh-work-dispatch': card.dispatch });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return card;
}

async function codexDoes(b, codex, index, text = 'Done as asked.') {
  await until(() => b.codex.runs.length > index, `Codex run ${index + 1} did not start.`);
  const card = (await codex('open', {}, codexHeaders(b.codex.runs[index]))).json;
  const saved = await codex('save', { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, codexHeaders(b.codex.runs[index]));
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return card;
}

test("D010-BID-SYNTHETIC-01 (KIPP's made-up quote): no Claude Code window opens task 1 in time, so Codex takes the same task card and decision under the one approval; its check moves to Claude Code and waits visibly rather than let Codex check its own work; one result, no new approval", async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, FIXTURE);
  assert.deepEqual(created.plan.tasks.map(task => [task.id, task.ai, task.backup]),
    [['T1', 'claude', 'codex'], ['T2', 'codex', 'claude'], ['T3', 'claude', 'codex'], ['T4', 'codex', 'claude']], 'every task names a backup before approval');
  assert.deepEqual(Object.keys(created.plan.payers), ['claude', 'codex'], 'the one approval covers both plans');
  const approved = await approve(b, created);
  assert.deepEqual(approved.receipt.backups.map(item => [item.task, item.ai, item.backup]), [[1, 'claude', 'codex'], [2, 'codex', 'claude'], [3, 'claude', 'codex'], [4, 'codex', 'claude']]);
  assert.deepEqual(approved.receipt.stall, { window: 10, result: 45 });
  assert.match(approved.receipt.note, /If an AI stalls, the backup named on that task takes the same task under this approval/);
  const id = created.project.id;
  const decisions = approved.decisions.length;

  // No window listens. After the window time, task 1 goes to Codex: the same task card, decision and goal.
  await until(() => b.codex.runs.length === 1, 'Codex did not take task 1.');
  const card = (await codex('open', {}, codexHeaders(b.codex.runs[0]))).json;
  assert.deepEqual([card.task.id, card.task.ai, card.task.insteadOf, card.task.checks], ['T1', 'codex', 'claude', created.plan.tasks[0].checks]);
  assert.equal(card.decision.id, approved.receipt.decision, 'the decision the owner approved');
  let now = await b.view(id);
  assert.deepEqual(now.work.takeovers.map(item => [item.task, item.from, item.to, item.reason, item.stalled]), [['T1', 'claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN', 'T1']]);
  assert.deepEqual([now.work.tasks[0].ai, now.work.tasks[0].planned], ['codex', 'claude']);
  assert.equal((await codex('save', { delivery: card.delivery, text: 'Internal quote draft: cost 230 credits, total 276 credits. No outbound action.' },
    codexHeaders(b.codex.runs[0]))).status, 200);

  // Task 2 checks Codex's work, so it moves to Claude Code. With no window there either, it stalls; its backup is Codex,
  // who wrote the work, so nothing moves: the owner sees why, and starts it again when a window is open.
  await until(async () => (now = await b.view(id)).work.tasks[1].state === 'interrupted', 'Task 2 was not held.');
  assert.deepEqual(now.work.takeovers.slice(1).map(item => [item.task, item.from, item.to, item.reason]), [['T2', 'codex', 'claude', 'INDEPENDENCE']]);
  assert.deepEqual([now.work.tasks[1].ai, now.work.tasks[1].reason, now.work.tasks[1].takeover], ['claude', 'CLAUDE_WINDOW_NOT_OPEN', { ok: false, code: 'BACKUP_WROTE_THE_WORK' }]);
  assert.equal(b.codex.runs.length, 1, 'Codex never checks its own work');
  assert.equal((await b.call('GET', '/api/brain')).json.projects.find(row => row.id === id).needsYou, true);
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T2', attempt: 1 })).status, 200);
  // F-W6 (CASE's witness run of 2026-12-10): the decision names the AI that has the task after the independence move,
  // not the AI the plan first named.
  assert.equal((await b.view(id)).decisions.at(-1).text, 'You started task 2 again, with Claude Code.');
  const review = await claudeDoes(claude, 'Checked: 10 x 20 + 30 = 230; plus 20 percent is 276.');
  assert.deepEqual([review.task.id, review.task.ai, review.task.insteadOf], ['T2', 'claude', 'codex']);
  assert.ok(review.inputs.some(input => input.task === 'T1' && input.writtenBy.ai === 'codex'), 'the check reads the work as Codex wrote it');

  await claudeDoes(claude, 'Quote package draft for review. Not sent.');
  await codexDoes(b, codex, 1, 'Review of the package.');
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  const receipt = (await b.call('GET', `/api/brain/projects/${id}/work-receipt`)).json;
  assert.deepEqual(receipt.tasks.map(task => [task.task, task.ai, task.doneBy ?? task.ai]), [['T1', 'claude', 'codex'], ['T2', 'codex', 'claude'], ['T3', 'claude', 'claude'], ['T4', 'codex', 'codex']]);
  assert.deepEqual(receipt.takeovers.map(item => [item.task, item.from, item.to, item.reason]), [['T1', 'claude', 'codex', 'CLAUDE_WINDOW_NOT_OPEN'], ['T2', 'codex', 'claude', 'INDEPENDENCE']]);
  assert.ok(receipt.runs.some(run => run.task === 'T1' && run.ai === 'claude' && run.state === 'ended' && run.reason === 'CLAUDE_WINDOW_NOT_OPEN'), 'the stalled hand-off is in the receipt');
  assert.equal(done.decisions.length, decisions + 1, 'one owner decision (his retry), no new approval');
  assert.equal(done.decisions.filter(item => item.kind === 'plan-approved').length, 1);
  assert.equal(done.integrity.ok, true);
});

test('A late primary is fenced: Claude Code opened task 1 but had no result in time, so Codex took it; Claude\'s later save is refused, its window is told to stop, a second wake gets nothing, and only one result counts', async t => {
  // The result time is 3 s, not 0.9 s: a task not yet opened is now checked at the earlier of its window and result
  // deadlines (F-W5, Codex's read of cee9ade), so the window must open task 1 within the result time.
  const b = await boot(t, { windowMs: 4000, resultMs: 3000 });
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, FIXTURE);
  await approve(b, created);
  const id = created.project.id;
  let ring = null;
  await until(async () => { ring = (await claude('wait')).json.ring; return ring; }, 'Claude was not rung.');
  const late = (await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  await until(() => b.codex.runs.length === 1, 'Codex did not take task 1 after the result time.');
  const refused = await claude('save', { delivery: late.delivery, text: 'Late quote draft.' }, { 'x-spiralmesh-work-dispatch': late.dispatch });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, 'WORK_CHANGED_REOPEN');
  const told = (await claude('wait')).json;
  assert.match(told.notice?.text ?? '', /no result in time, so it went to its backup or waits for the owner\. Stop work on task 1 and do not save it\./);
  assert.equal((await claude('wait')).json.ring ?? null, null, 'a second wake gets nothing for task 1');
  const card = await codexDoes(b, codex, 0, 'Quote draft by the backup.');
  assert.equal(card.task.insteadOf, 'claude');
  const now = await b.view(id);
  assert.deepEqual(now.work.tasks[0].files.map(file => [file.attempt, file.ai]), [[1, 'codex']], 'one result for the task');
  assert.deepEqual(now.work.takeovers.map(item => [item.task, item.reason]), [['T1', 'NO_RESULT_IN_TIME'], ['T2', 'INDEPENDENCE']],
    'Codex wrote task 1, so its check moved to Claude Code');
  assert.equal(now.integrity.ok, true);
});

test('A Codex run that ends without a result goes to Claude Code; the check of that work moves to Codex; one takeover per attempt: when the backup also stalls, the task waits for the owner', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, WEBSITE);
  assert.deepEqual(created.plan.tasks.map(task => [task.id, task.ai, task.backup]), [['T1', 'claude', 'codex'], ['T2', 'codex', 'claude'], ['T3', 'codex', 'claude'], ['T4', 'claude', 'codex']]);
  await approve(b, created);
  const id = created.project.id;
  await claudeDoes(claude, 'Brief for the bakery site.');
  await codexDoes(b, codex, 0, 'Review of the brief.');
  await until(() => b.codex.runs.length === 2, 'Codex did not start task 3.');
  b.codex.runs[1].finish({ state: 'failed' });
  const site = await claudeDoes(claude, 'index.html with the order form.');
  assert.deepEqual([site.task.id, site.task.ai, site.task.insteadOf], ['T3', 'claude', 'codex']);
  await codexDoes(b, codex, 2, 'Review of the site.');
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  assert.deepEqual(done.work.takeovers.map(item => [item.task, item.from, item.to, item.reason]),
    [['T3', 'codex', 'claude', 'CODEX_ENDED_WITHOUT_SAVING'], ['T4', 'claude', 'codex', 'INDEPENDENCE']]);

  // One takeover per attempt: a second project where the backup stalls too.
  const again = await propose(b, FIXTURE);
  await approve(b, again);
  await until(() => b.codex.runs.length === 4, 'Codex did not take task 1 of the second project.');
  b.codex.runs[3].finish({ state: 'failed' });
  let held;
  await until(async () => (held = await b.view(again.project.id)).work.tasks[0].state === 'interrupted', 'Task 1 was not held.');
  assert.deepEqual([held.work.tasks[0].ai, held.work.tasks[0].reason, held.work.tasks[0].takeover], ['codex', 'CODEX_ENDED_WITHOUT_SAVING', { ok: false, code: 'ALREADY_TAKEN_OVER' }]);
  await sleep(300);
  assert.equal(b.codex.runs.length, 4, 'nothing else starts');
  assert.equal(held.integrity.ok, true);
});

test('Only the stalled task moves: other work stays with the AI its approved task names until it stalls itself; a move that would leave one check over work by both AIs holds, and the owner sees why', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, LISTED);
  assert.deepEqual(created.plan.tasks.map(task => [task.id, task.ai, task.reviews ?? null]),
    [['T1', 'claude', null], ['T2', 'codex', ['T1']], ['T3', 'claude', null], ['T4', 'codex', null], ['T5', 'claude', null], ['T6', 'codex', ['T3', 'T5']], ['T7', 'claude', ['T4']]]);
  await approve(b, created);
  const id = created.project.id;
  await claudeDoes(claude, 'Brief.');
  await codexDoes(b, codex, 0, 'Review of the brief.');
  // No window opens task 3. Task 6 checks tasks 3 and 5 together, and task 5 stays with Claude Code: moving task 3 alone
  // would leave task 6 over work by both AIs, so nothing moves.
  let held;
  await until(async () => (held = await b.view(id)).work.tasks[2].state === 'interrupted', 'Task 3 was not held.');
  assert.deepEqual([held.work.tasks[2].reason, held.work.tasks[2].takeover], ['CLAUDE_WINDOW_NOT_OPEN', { ok: false, code: 'CHECK_WOULD_MIX' }]);
  assert.deepEqual(held.work.takeovers, []);
  assert.equal(held.work.tasks[4].ai, 'claude', 'task 5 stays with Claude Code until it stalls itself');
  assert.equal(b.codex.runs.length, 1);
  // The owner starts task 3 again with a window open; the work goes on with its approved AIs.
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T3', attempt: 1 })).status, 200);
  await claudeDoes(claude, 'Launch email.');
  await codexDoes(b, codex, 1, 'Signup script.');
  await claudeDoes(claude, 'Mail services compared.');
  await codexDoes(b, codex, 2, 'Review of tasks 3 and 5.');
  await claudeDoes(claude, 'Review of task 4.');
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  assert.deepEqual(done.work.takeovers, []);
  assert.equal(done.integrity.ok, true);
});

test("Codex RMSG-ad57b53f: a sibling whose approved task names no backup stays with its AI, and the takeover holds because its check would then cover work by both AIs", async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, LISTED);
  const goal = (await b.call('GET', '/api/brain')).json.goal;
  const tasks = created.plan.tasks.map(task => (task.id === 'T5' ? Object.fromEntries(Object.entries(task).filter(([key]) => key !== 'backup')) : task));
  const edited = await b.call('POST', `/api/brain/projects/${created.project.id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks, leftOut: [], unchecked: [] });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.deepEqual(edited.json.plan.tasks.map(task => task.backup ?? null), ['codex', 'claude', 'codex', 'claude', null, 'claude', 'codex']);
  await approve(b, edited.json);
  await claudeDoes(claude, 'Brief.');
  await codexDoes(b, codex, 0, 'Review of the brief.');
  let held;
  await until(async () => (held = await b.view(created.project.id)).work.tasks[2].state === 'interrupted', 'Task 3 was not held.');
  assert.deepEqual([held.work.tasks[2].reason, held.work.tasks[2].takeover], ['CLAUDE_WINDOW_NOT_OPEN', { ok: false, code: 'CHECK_WOULD_MIX' }]);
  assert.deepEqual(held.work.takeovers, [], 'neither task 3 nor task 5 moved');
  assert.equal(held.work.tasks[4].ai, 'claude', 'task 5 stays with the AI its approval names');
  assert.equal(b.codex.runs.length, 1);
  assert.equal(held.integrity.ok, true);
});

test('A refused Codex preflight (not signed in) hands the task to Claude Code under the same approval; its check moves to Codex', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const created = await propose(b, WEBSITE);
  await approve(b, created);
  const id = created.project.id;
  await claudeDoes(claude, 'Brief for the bakery site.');
  // The refusal is queued once Codex's task 2 run has started, before task 3's preflight can run.
  await until(() => b.codex.runs.length === 1, 'Codex did not start task 2.');
  b.codex.refuseNext('CODEX_CHATGPT_SIGN_IN_REQUIRED');
  await codexDoes(b, codex, 0, 'Review of the brief.');
  const site = await claudeDoes(claude, 'index.html with the order form.');
  assert.deepEqual([site.task.id, site.task.ai, site.task.insteadOf], ['T3', 'claude', 'codex']);
  await codexDoes(b, codex, 1, 'Review of the site.');
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  assert.deepEqual(done.work.takeovers.map(item => [item.task, item.from, item.to, item.reason]),
    [['T3', 'codex', 'claude', 'CODEX_CHATGPT_SIGN_IN_REQUIRED'], ['T4', 'claude', 'codex', 'INDEPENDENCE']]);
  assert.equal(done.integrity.ok, true);
});

test('A backup that does no other task in the plan is still covered by the one approval: its plan is among the payers, so it can take over', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const created = await propose(b, 'Write a packing list for a weekend trip');
  const goal = (await b.call('GET', '/api/brain')).json.goal;
  const shaped = await b.call('POST', `/api/brain/projects/${created.project.id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the packing list', reason: 'Codex writes it.', checks: ['It lists clothes for two days.'] }],
    leftOut: [], unchecked: ['T1'] });
  assert.equal(shaped.status, 200, JSON.stringify(shaped.json));
  assert.deepEqual(Object.keys(shaped.json.plan.payers), ['claude', 'codex'], 'the plan shows the backup\'s payer before approval');
  const approved = await approve(b, shaped.json);
  assert.deepEqual(Object.keys(approved.receipt.payers), ['claude', 'codex']);
  await until(() => b.codex.runs.length === 1, 'Codex did not start.');
  b.codex.runs[0].finish({ state: 'failed' });
  const card = await claudeDoes(claude, 'Packing list: two shirts, socks, a jacket.');
  assert.deepEqual([card.task.id, card.task.ai, card.task.insteadOf], ['T1', 'claude', 'codex']);
  const done = await b.view(created.project.id);
  assert.equal(done.project.status, 'finished');
  const receipt = (await b.call('GET', `/api/brain/projects/${created.project.id}/work-receipt`)).json;
  assert.deepEqual([receipt.tasks[0].ai, receipt.tasks[0].doneBy], ['codex', 'claude']);
  assert.equal(done.integrity.ok, true);
});
