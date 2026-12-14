// OI-0133 (THE_BRIDGE's repair order of 2026-12-10). CASE's practice run: task 3 stalled, moving it alone to the backup
// would have left one check over work by both AIs, so the plan held, and the owner had nothing to press but Start again
// with the AI that had just stalled. He can now give every unfinished task under that check to the backup together, as
// one decision with a receipt. Also: after a move, Start again names the AI that really has the task (it named the AI
// the plan first named). No real AI runs here; the stall times are shortened.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';

const LISTED = 'Things to do:\n- write the launch email\n- build the signup script\n- compare three mail services';

async function until(check, reason, ms = 9000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw new Error(reason);
}

async function boot(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-group-move-'));
  const runs = [];
  const refusals = [];
  // S10: started with the developer option, so that the stand-in windows of this file, which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: true, dataDir, openClaudeWindow: async () => {}, workWaitMs: 120,
    workStall: { windowMs: 1500, resultMs: 15000 },
    prepareCodexWork: async () => {
      if (refusals.length) { const code = refusals.shift(); throw Object.assign(new Error(code), { code }); }
      return { async start(options) {
        await options.beforeSpawn?.();
        let finish;
        const completion = new Promise(resolve => { finish = resolve; });
        options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
        runs.push({ ...options, finish });
        return { completion };
      } };
    } });
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `group-${++n}-${Date.now()}`; }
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
  const start = async edit => {
    let created = (await call('POST', '/api/brain/projects', { ask: LISTED })).json;
    assert.deepEqual(created.plan.tasks.map(task => [task.id, task.ai, task.reviews ?? null]),
      [['T1', 'claude', null], ['T2', 'codex', ['T1']], ['T3', 'claude', null], ['T4', 'codex', null], ['T5', 'claude', null], ['T6', 'codex', ['T3', 'T5']], ['T7', 'claude', ['T4']]]);
    if (edit) {
      const goal = (await call('GET', '/api/brain')).json.goal;
      const edited = await call('POST', `/api/brain/projects/${created.project.id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
        tasks: edit(created.plan.tasks), leftOut: [], unchecked: [] });
      assert.equal(edited.status, 200, JSON.stringify(edited.json));
      created = edited.json;
    }
    const approved = await call('POST', `/api/brain/projects/${created.project.id}/approve`, { revision: created.plan.revision, sha256: created.plan.sha256 });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    return created.project.id;
  };
  return { runs, refusals, call, seat, view, start };
}

const codexHeaders = run => ({ 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken });
const passAll = card => card.save.verdicts?.map(v => ({ task: v.task, check: v.check, passed: true }));
async function claudeDoes(claude, expect) {
  let ring = null;
  await until(async () => { ring = (await claude('wait')).json.ring; return ring; }, 'Claude Code was not rung.');
  const card = (await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  if (expect) assert.equal(card.task.id, expect);
  const saved = await claude('save', { delivery: card.delivery, text: 'Done as asked.', ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, { 'x-spiralmesh-work-dispatch': card.dispatch });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return card;
}
async function codexDoes(b, codex, index, expect) {
  await until(() => b.runs.length > index, `Codex run ${index + 1} did not start.`);
  const card = (await codex('open', {}, codexHeaders(b.runs[index]))).json;
  if (expect) assert.equal(card.task.id, expect);
  const saved = await codex('save', { delivery: card.delivery, text: 'Done as asked.', ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, codexHeaders(b.runs[index]));
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return card;
}
// Task 3 stalls: no Claude Code window opens it in time. Its check, task 6, also covers task 5.
async function taskThreeHeld(b, id, claude, codex) {
  await claudeDoes(claude, 'T1');
  await codexDoes(b, codex, 0, 'T2');
  let held;
  await until(async () => (held = await b.view(id)).work.tasks[2].state === 'interrupted', 'Task 3 was not held.');
  assert.deepEqual([held.work.tasks[2].reason, held.work.tasks[2].takeover], ['CLAUDE_WINDOW_NOT_OPEN', { ok: false, code: 'CHECK_WOULD_MIX' }]);
  return held;
}

test('the owner gives every unfinished task under the shared check to the backup together: one decision, both tasks move, the first AI checks, the work finishes', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const id = await b.start();
  const held = await taskThreeHeld(b, id, claude, codex);
  // The screen can offer the move: tasks 3 and 5 to Codex, under the check in task 6.
  assert.deepEqual(held.work.tasks[2].groupMove, { ok: true, to: 'codex', tasks: [3, 5], checks: [6] });
  assert.deepEqual(held.work.takeovers, []);
  const moved = await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T3', attempt: 1 });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  // His decision, in his history with a receipt.
  const decision = moved.json.decisions.at(-1);
  assert.equal(decision.kind, 'work-group-moved');
  assert.equal(decision.text, 'You gave tasks 3 and 5 to Codex together, after Claude Code stalled on task 3. Codex now does all the work that task 6 checks, and work is never checked by the AI that did it.');
  const receipt = (await b.call('GET', `/api/brain/projects/${id}/receipts/${decision.id}`)).json;
  assert.deepEqual([receipt.kind, receipt.task, receipt.attempt, receipt.after, receipt.moved, receipt.from, receipt.to, receipt.checks],
    ['work-group-moved', 'T3', 1, 'CLAUDE_WINDOW_NOT_OPEN', ['T3', 'T5'], 'claude', 'codex', ['T6']]);
  // Each task that moved is a takeover that names the stalled task, and both now belong to Codex.
  assert.deepEqual(moved.json.work.takeovers.map(item => [item.task, item.from, item.to, item.reason, item.stalled]),
    [['T3', 'claude', 'codex', 'OWNER_MOVED_GROUP', 'T3'], ['T5', 'claude', 'codex', 'OWNER_MOVED_GROUP', 'T3']]);
  assert.deepEqual(moved.json.work.tasks.map(task => task.ai), ['claude', 'codex', 'codex', 'codex', 'codex', 'codex', 'claude']);
  assert.equal(Object.hasOwn(moved.json.work.tasks[2], 'groupMove'), false);
  // Codex does tasks 3, 4 and 5. Task 6 was Codex's check: Codex wrote what it checks now, so it goes to Claude Code.
  await codexDoes(b, codex, 1, 'T3');
  await codexDoes(b, codex, 2, 'T4');
  await codexDoes(b, codex, 3, 'T5');
  const check = await claudeDoes(claude, 'T6');
  assert.deepEqual([check.task.ai, check.task.insteadOf], ['claude', 'codex']);
  await claudeDoes(claude, 'T7');
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  assert.equal(done.integrity.ok, true);
  assert.deepEqual(done.work.takeovers.map(item => [item.task, item.to, item.reason]),
    [['T3', 'codex', 'OWNER_MOVED_GROUP'], ['T5', 'codex', 'OWNER_MOVED_GROUP'], ['T6', 'claude', 'INDEPENDENCE']]);
  const work = (await b.call('GET', `/api/brain/projects/${id}/work-receipt`)).json;
  assert.deepEqual(work.tasks.map(task => task.doneBy ?? task.ai), ['claude', 'codex', 'codex', 'codex', 'codex', 'claude', 'claude']);
  for (const step of work.steps.filter(item => item.verdicts))
    for (const reviewed of [...new Set(step.verdicts.map(v => v.task))])
      assert.notEqual(work.steps.find(item => item.task === reviewed && !item.verdicts).ai, step.reviewer, `task ${step.task} is not checked by its own author`);
});

test('after the move, Start again names the AI that has the task now, and that AI is the one started', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const id = await b.start();
  await taskThreeHeld(b, id, claude, codex);
  // Codex cannot start either (not signed in): task 3 waits again, now with Codex.
  b.refusals.push('CODEX_CHATGPT_SIGN_IN_REQUIRED');
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T3', attempt: 1 })).status, 200);
  let held;
  await until(async () => (held = await b.view(id)).work.tasks[2].state === 'blocked', 'Task 3 was not held after Codex could not start.');
  assert.deepEqual([held.work.tasks[2].ai, held.work.tasks[2].planned, held.work.tasks[2].reason], ['codex', 'claude', 'CODEX_CHATGPT_SIGN_IN_REQUIRED']);
  assert.equal(Object.hasOwn(held.work.tasks[2], 'groupMove'), false, 'one takeover per try: nothing more to move');
  const again = await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T3', attempt: 1 });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.decisions.at(-1).text, 'You started task 3 again, with Codex.');
  await codexDoes(b, codex, 1, 'T3');
});

test('the move is not offered, and is refused, when part of the work under the check is already finished by the first AI', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const id = await b.start();
  await claudeDoes(claude, 'T1');
  await codexDoes(b, codex, 0, 'T2');
  await claudeDoes(claude, 'T3');
  await codexDoes(b, codex, 1, 'T4');
  // Task 5 stalls. Task 3, under the same check, is finished work by Claude Code: Codex taking task 5 would mix the check.
  let held;
  await until(async () => (held = await b.view(id)).work.tasks[4].state === 'interrupted', 'Task 5 was not held.');
  assert.deepEqual([held.work.tasks[4].takeover, held.work.tasks[4].groupMove], [{ ok: false, code: 'CHECK_WOULD_MIX' }, { ok: false, code: 'GROUP_HAS_FINISHED_WORK' }]);
  assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T5', attempt: 1 }), { status: 409, json: { error: 'WORK_GROUP_MOVE_REFUSED' } });
  assert.deepEqual((await b.view(id)).work.takeovers, []);
  // Start again still works, with Claude Code.
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T5', attempt: 1 })).status, 200);
  await claudeDoes(claude, 'T5');
});

test('the move is refused when the plan names no backup for one of the tasks, and for a task that is not waiting after a stall', async t => {
  const b = await boot(t);
  const claude = b.seat('claude');
  const codex = b.seat('codex');
  const id = await b.start(tasks => tasks.map(task => (task.id === 'T5' ? Object.fromEntries(Object.entries(task).filter(([key]) => key !== 'backup')) : task)));
  const held = await taskThreeHeld(b, id, claude, codex);
  assert.deepEqual(held.work.tasks[2].groupMove, { ok: false, code: 'NO_BACKUP' });
  const refused = { status: 409, json: { error: 'WORK_GROUP_MOVE_REFUSED' } };
  assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T3', attempt: 1 }), refused);
  assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T3', attempt: 2 }), { status: 409, json: { error: 'WORK_CHANGED_REOPEN' } });
  assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T4', attempt: 1 }), { status: 409, json: { error: 'WORK_NOTHING_TO_MOVE' } });
  for (const body of [{}, { task: 'T3' }, { task: 'T3', attempt: '1' }, { task: 'T3', attempt: 1, to: 'codex' }, { task: '../T3', attempt: 1 }])
    assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, body), { status: 400, json: { error: 'WORK_MOVE_INVALID' } }, JSON.stringify(body));
  assert.deepEqual((await b.view(id)).work.takeovers, []);
  assert.equal((await b.call('POST', `/api/brain/projects/${id}/work/stop`, {})).status, 200);
  assert.deepEqual(await b.call('POST', `/api/brain/projects/${id}/work/move-group`, { task: 'T3', attempt: 1 }), { status: 409, json: { error: 'WORK_STOPPED' } });
});
