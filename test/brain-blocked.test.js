// OI-0134 (THE_BRIDGE's repair order of 2026-12-10). In CASE's practice run an AI that could not do its task had no way
// to say so: Claude Code refused in its window and the page went on saying it was working, and Codex saved a result whose
// text said BLOCKED, which a check then had to fail. An AI can now report in one line that it cannot do the task it
// opened. The hand-off ends at once, the task waits for the owner with the AI's own words, nothing is saved as a result,
// and no backup takes the task: what one AI lacks the other lacks too. No real AI runs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';

const bridge = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const ASK = 'Write a short guide to brewing green tea';
const WHY = 'The tasting notes for the green tea are not among the files I was given.';
const b64 = value => Buffer.from(value).toString('base64');

async function until(check, reason, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

async function boot(t, spawnRun) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-blocked-'));
  const runs = [];
  // S10: started with the developer option, so that the stand-in windows of this file, which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: true, dataDir, openClaudeWindow: async () => {}, workWaitMs: 150,
    prepareCodexWork: async () => ({ async start(options) {
      await options.beforeSpawn?.();
      let finish;
      const completion = new Promise(resolve => { finish = resolve; });
      options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
      const run = { ...options, dataDir, finish };
      runs.push(run);
      if (spawnRun) await spawnRun(run);
      return { completion };
    } }) });
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `blocked-key-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const seat = (client, session = randomBytes(16).toString('hex')) => ({ session, async post(action, body = {}, headers = {}) {
    const ticket = JSON.parse(readFileSync(path.join(dataDir, 'brain-work', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
        // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
        ...(action === 'wait' ? { 'x-spiralmesh-work-ring': '1' } : {}), ...headers } });
    return { status: r.status, json: await r.json() };
  } });
  const approveNew = async files => {
    const created = await call('POST', '/api/brain/projects', { ask: ASK, ...(files ? { files } : {}) });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const approved = await call('POST', `/api/brain/projects/${created.json.project.id}/approve`, { revision: created.json.plan.revision, sha256: created.json.plan.sha256 });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    return created.json.project.id;
  };
  const view = async id => (await call('GET', `/api/brain/projects/${id}`)).json;
  const events = () => JSON.parse(readFileSync(path.join(dataDir, 'brain', 'brain.json'), 'utf8')).events;
  return { dataDir, runs, call, seat, approveNew, view, events };
}

const under = card => ({ 'x-spiralmesh-work-dispatch': card.dispatch });
const codexHeaders = run => ({ 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken });
const result = (card, text = 'Done as asked.') => ({ delivery: card.delivery, text,
  ...(card.save.verdicts ? { verdicts: card.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true })) } : {}) });
async function rung(window) {
  let ring = null;
  await until(async () => { ring = (await window.post('wait')).json.ring; return ring; }, 'The window was not rung.');
  return ring;
}
async function opens(window) {
  const ring = await rung(window);
  const opened = await window.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  return opened.json;
}

test('an AI that cannot do its task says so in one line: the hand-off ends, the task waits for the owner with the AI\'s own words, and no other AI takes it', async t => {
  const b = await boot(t);
  const id = await b.approveNew();
  const claude = b.seat('claude');
  const card = await opens(claude);
  assert.match(card.rules, /If you cannot do this task as written, because something it needs is missing or it cannot be done, do not save a result that says so: call report_blocked with this delivery id and one line that says what is missing, and the owner decides\. Your result is the work itself: put no notes about your own tools, sandbox, memory or file paths into it\. Save one complete result with save_task_result and this delivery id\.$/);
  const reported = await claude.post('blocked', { delivery: card.delivery, why: '  ' + WHY + ' ' }, under(card));
  assert.deepEqual(reported, { status: 200, json: { status: 'reported', project: id, task: 'T1', attempt: 1 } });

  const held = await b.view(id);
  const task = held.work.tasks[0];
  assert.deepEqual([task.state, task.reason, task.dispatch.state, task.dispatch.reason], ['blocked', 'AI_BLOCKED', 'ended', 'AI_BLOCKED']);
  assert.deepEqual({ ...task.blocked, at: null }, { by: 'claude', at: null, why: WHY });
  assert.equal(Object.hasOwn(task, 'takeover'), false, 'a blocked report is an answer, not a stall');
  assert.deepEqual(held.work.takeovers, []);
  assert.equal(b.runs.length, 0, 'no other AI was started on it');
  assert.equal(held.work.tasks[0].files.length, 0, 'nothing was saved as a result');
  assert.deepEqual(held.work.blockedReports.map(({ task: name, attempt, by, why }) => ({ task: name, attempt, by, why })), [{ task: 'T1', attempt: 1, by: 'claude', why: WHY }]);
  assert.equal(held.integrity.ok, true);
  assert.equal((await b.call('GET', '/api/brain')).json.projects.find(item => item.id === id).needsYou, true);
  // The report is in the history, from the seat that sent it, with the hand-off it ends.
  const event = b.events().filter(item => item.kind === 'task-blocked-by-ai');
  assert.equal(event.length, 1);
  assert.equal(event[0].actor, 'claude');
  assert.deepEqual(event[0].body, { task: 'T1', attempt: 1, dispatch: card.dispatch, delivery: card.delivery, ai: 'claude', why: WHY });

  // The hand-off is over: a late result or a second report under it is refused, and nothing rings.
  const late = { status: 409, json: { error: 'WORK_CHANGED_REOPEN' } };
  assert.deepEqual(await claude.post('save', result(card), under(card)), late);
  assert.deepEqual(await claude.post('blocked', { delivery: card.delivery, why: WHY }, under(card)), late);
  assert.deepEqual((await claude.post('wait')).json, { ring: null });

  // The owner starts the task again: a decision of his, a new hand-off, and the work goes on to the end.
  const again = await b.call('POST', `/api/brain/projects/${id}/work/retry`, { task: 'T1', attempt: 1 });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.decisions.at(-1).text, 'You started task 1 again, with Claude Code.');
  const second = await opens(claude);
  assert.notEqual(second.dispatch, card.dispatch);
  assert.equal((await claude.post('save', result(second), under(second))).status, 200);
  for (let step = 0, codexRuns = 0; step < 10; step++) {
    const now = await b.view(id);
    if (now.project.status === 'finished') break;
    const next = now.work.tasks.find(item => item.state !== 'done');
    if (next.ai === 'claude') { const c = await opens(claude); assert.equal((await claude.post('save', result(c), under(c))).status, 200); continue; }
    await until(() => b.runs.length > codexRuns, 'Codex was not started.');
    const headers = codexHeaders(b.runs[codexRuns++]);
    const codex = b.seat('codex');
    const c = (await codex.post('open', {}, headers)).json;
    assert.equal((await codex.post('save', result(c), headers)).status, 200);
  }
  const done = await b.view(id);
  assert.equal(done.project.status, 'finished');
  const receipt = (await b.call('GET', `/api/brain/projects/${id}/work-receipt`)).json;
  assert.deepEqual(receipt.blockedReports.map(({ task: name, attempt, by, why }) => ({ task: name, attempt, by, why })), [{ task: 'T1', attempt: 1, by: 'claude', why: WHY }]);
  assert.deepEqual(receipt.runs.filter(item => item.task === 'T1').map(item => [item.state, item.reason]), [['ended', 'AI_BLOCKED'], ['saved', '']]);
});

test('what is refused as a blocked report: a line that is not one, a task that is not open, another window\'s hand-off, a saved task', async t => {
  const b = await boot(t);
  const id = await b.approveNew();
  const claude = b.seat('claude');
  const ring = await rung(claude);
  const any = 'a'.repeat(64);
  // Before the task is opened.
  assert.deepEqual(await claude.post('blocked', { delivery: any, why: WHY }, { 'x-spiralmesh-work-dispatch': ring.dispatch }), { status: 409, json: { error: 'WORK_OPEN_FIRST' } });
  assert.deepEqual(await claude.post('blocked', { delivery: any, why: WHY }), { status: 403, json: { error: 'WORK_DISPATCH_REQUIRED' } });
  const card = (await claude.post('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch })).json;
  const invalid = { status: 400, json: { error: 'WORK_BLOCKED_INVALID' } };
  for (const body of [{}, { delivery: card.delivery }, { why: WHY }, { delivery: 'not-an-id', why: WHY }, { delivery: card.delivery, why: 'no' },
    { delivery: card.delivery, why: 'x'.repeat(401) }, { delivery: card.delivery, why: 'two\nlines' }, { delivery: card.delivery, why: 'hidden\u200bcharacter' },
    { delivery: card.delivery, why: 7 }, { delivery: card.delivery, why: WHY, text: 'A result too.' }])
    assert.deepEqual(await claude.post('blocked', body, under(card)), invalid, JSON.stringify(body));
  // A delivery id this hand-off never had.
  assert.deepEqual(await claude.post('blocked', { delivery: any, why: WHY }, under(card)), { status: 409, json: { error: 'WORK_OPEN_FIRST' } });
  // Another window names this hand-off.
  assert.deepEqual(await b.seat('claude').post('blocked', { delivery: card.delivery, why: WHY }, under(card)), { status: 409, json: { error: 'WORK_OPEN_ELSEWHERE' } });
  assert.equal((await b.view(id)).work.tasks[0].state, 'dispatched', 'none of that ended the hand-off');
  // The owner records a decision while the task is open: the card the AI holds is no longer the current one, so a report on
  // it is refused, as a result would be. The AI opens the task again and reads the new decision first.
  const decided = await b.call('POST', `/api/brain/projects/${id}/work/decide`, { text: 'Brew at 80 degrees, never boiling.' });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  assert.deepEqual(await claude.post('blocked', { delivery: card.delivery, why: WHY }, under(card)), { status: 409, json: { error: 'WORK_CHANGED_REOPEN' } });
  const current = (await claude.post('open', {}, under(card))).json;
  assert.notEqual(current.delivery, card.delivery);
  // After a saved result.
  assert.equal((await claude.post('save', result(current), under(current))).status, 200);
  assert.deepEqual(await claude.post('blocked', { delivery: current.delivery, why: WHY }, under(current)), { status: 409, json: { error: 'WORK_TASK_SAVED' } });
});

test('an AI reads the owner\'s files before it may report that something is missing', async t => {
  const b = await boot(t);
  const id = await b.approveNew([{ name: 'extract.txt', base64: b64('Solicitation extract (invented)\r\nItem 1: forty blue widgets\r\n') }]);
  const claude = b.seat('claude');
  const card = await opens(claude);
  assert.deepEqual(await claude.post('blocked', { delivery: card.delivery, why: WHY }, under(card)), { status: 409, json: { error: 'WORK_READ_FILES_FIRST' } });
  assert.equal((await claude.post('read', { file: 'F1', part: 1 }, under(card))).status, 200);
  assert.equal((await claude.post('blocked', { delivery: card.delivery, why: WHY }, under(card))).status, 200);
  assert.equal((await b.view(id)).work.tasks[0].reason, 'AI_BLOCKED');
});

test('Codex reports through its own run: the task waits for the owner, and the end of that run changes nothing', async t => {
  const b = await boot(t);
  const id = await b.approveNew();
  const claude = b.seat('claude');
  const first = await opens(claude);
  assert.equal((await claude.post('save', result(first), under(first))).status, 200);
  await until(() => b.runs.length > 0, 'Codex was not started.');
  const headers = codexHeaders(b.runs[0]);
  const codex = b.seat('codex');
  const card = (await codex.post('open', {}, headers)).json;
  assert.equal(card.task.id, 'T2');
  assert.deepEqual(await codex.post('blocked', { delivery: card.delivery, why: WHY }, headers), { status: 200, json: { status: 'reported', project: id, task: 'T2', attempt: 1 } });
  b.runs[0].finish({ state: 'exited' });
  await sleep(200);
  const held = await b.view(id);
  assert.deepEqual([held.work.tasks[1].state, held.work.tasks[1].reason, held.work.tasks[1].blocked.by], ['blocked', 'AI_BLOCKED', 'codex']);
  assert.deepEqual(held.work.takeovers, [], 'Claude Code did not take the check of its own brief, or anything else');
  assert.equal(b.runs.length, 1);
  assert.deepEqual(await codex.post('save', result(card), headers), { status: 403, json: { error: 'WORK_DISPATCH_INVALID' } });
});

// ---------- across the real process boundary ----------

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
      const text = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!text.trim()) continue;
      const message = JSON.parse(text);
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

test('across the process boundary: the Claude Code window\'s own bridge has report_blocked, and it reports for the task the window opened', async t => {
  const b = await boot(t);
  // Beta 1.1 (R3): this window awaits a bell, so its bridge runs in the ring mode.
  const claude = mcpProcess(['--brain-work-ring', '--client', 'claude', '--data-dir', b.dataDir]);
  t.after(async () => { await claude.close(); });
  await claude.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: 'test' } });
  const listed = (await claude.request('tools/list')).result.tools;
  assert.deepEqual(listed.map(item => item.name), ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked']);
  assert.deepEqual(listed[3].inputSchema, { type: 'object', properties: { delivery: { type: 'string', pattern: '^[a-f0-9]{64}$' }, why: { type: 'string' } },
    required: ['delivery', 'why'], additionalProperties: false });
  assert.deepEqual(await claude.tool('report_blocked', { delivery: 'a'.repeat(64), why: WHY }),
    { isError: true, text: 'Open the task with continue_this_project first, then save with the delivery id it gives you.' });
  const id = await b.approveNew();
  await claude.next(message => message.method === 'notifications/claude/channel', 'the channel bell');
  const card = JSON.parse((await claude.tool('continue_this_project')).text);
  assert.deepEqual(await claude.tool('report_blocked', { delivery: card.delivery, why: 'no' }),
    { isError: true, text: 'Not reported: give the delivery id of the task you opened and one line of 3 to 400 characters that says what is missing.' });
  const reported = await claude.tool('report_blocked', { delivery: card.delivery, why: WHY });
  assert.equal(reported.isError, false, reported.text);
  assert.deepEqual(JSON.parse(reported.text), { status: 'reported', project: id, task: 'T1', attempt: 1 });
  assert.equal((await b.view(id)).work.tasks[0].blocked.why, WHY);
});
