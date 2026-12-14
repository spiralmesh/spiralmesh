// OI-0131, second part (THE_BRIDGE's repair order of 2026-12-10). One bell is not enough: a bell that reaches Claude Code
// while it is still starting, or before the owner has answered Claude Code's own question about the channel, is lost,
// and the task then waits in silence until the 10 minute stall rule. A window that was rung and has not opened its task
// is rung again at the end of each wait, until it opens the task. A repeat is a reminder: no new hand-off, nothing added
// to the history. No real AI runs here; the test speaks the window's own calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';

const ASK = 'Write a short guide to brewing green tea';

async function boot(t, { option = true, now } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-ring-again-'));
  // S10: started with the developer option (unless a test says otherwise), so that the stand-in windows of this file,
  // which ask to be rung, are rung.
  const app = await createApp({ demo: true, log: () => {}, beta1: true, claudeRing: option, dataDir, prepareCodexWork: async () => ({ async start() { return {}; } }),
    openClaudeWindow: async () => {}, workWaitMs: 150, ...(now ? { workNow: now } : {}) });
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `ring-key-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const seat = (session = randomBytes(16).toString('hex')) => ({ session, async post(action, body = {}, headers = {}) {
    const ticket = JSON.parse(readFileSync(path.join(dataDir, 'brain-work', 'claude.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session,
        // Beta 1.1 (R4): this stand-in window asks to be rung, as the bridge's ring mode does on each wait.
        ...(action === 'wait' ? { 'x-spiralmesh-work-ring': '1' } : {}), ...headers } });
    return { status: r.status, json: await r.json() };
  } });
  const created = await call('POST', '/api/brain/projects', { ask: ASK });
  const id = created.json.project.id;
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: created.json.plan.revision, sha256: created.json.plan.sha256 });
  assert.equal(approved.status, 200);
  const rungEvents = () => JSON.parse(readFileSync(path.join(dataDir, 'brain', 'brain.json'), 'utf8')).events.filter(event => event.kind === 'task-rung').length;
  const eventCount = () => JSON.parse(readFileSync(path.join(dataDir, 'brain', 'brain.json'), 'utf8')).events.length;
  return { id, call, seat, rungEvents, eventCount };
}

async function firstBell(window) {
  for (let i = 0; i < 40; i++) {
    const { ring } = (await window.post('wait')).json;
    if (ring) return ring;
    await sleep(25);
  }
  throw Error('The window was not rung.');
}

test('a window that was rung and has not opened its task is rung again at the end of each wait, until it opens the task', async t => {
  const b = await boot(t);
  const window = b.seat();
  const bell = await firstBell(window);
  assert.equal(bell.task, 'T1');
  // Nothing opens the task. Each further wait ends with the same bell, for the same hand-off.
  for (let i = 0; i < 3; i++) assert.deepEqual((await window.post('wait')).json, { ring: bell });
  // The repeats are reminders: one hand-off was rung once in the history.
  assert.equal(b.rungEvents(), 1);
  // The window opens the task, and the bell stops.
  const opened = await window.post('open', {}, { 'x-spiralmesh-work-dispatch': bell.dispatch });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  for (let i = 0; i < 2; i++) assert.deepEqual((await window.post('wait')).json, { ring: null });
  assert.equal(b.rungEvents(), 1);
});

test('the bell is repeated only to the window that was rung: another listening window hears nothing for that task', async t => {
  const b = await boot(t);
  const rung = b.seat();
  const other = b.seat();
  const bell = await firstBell(rung);
  assert.deepEqual((await other.post('wait')).json, { ring: null });
  assert.deepEqual((await rung.post('wait')).json, { ring: bell });
  assert.deepEqual((await other.post('wait')).json, { ring: null });
});

// S10 (the review of S2, finding 6): the route behind Ring Claude Code again. Without the developer option nothing is rung,
// so a request made by hand is refused before it changes the hand-off or writes a decision that speaks of a ring.
test('Ring Claude Code again is refused in a workspace without the developer option, and with the option while no open window asked to be rung, before it changes the hand-off or the history; with the option and a ring window it is taken', async t => {
  const taskOne = async b => (await b.call('GET', `/api/brain/projects/${b.id}`)).json.work.tasks[0];
  const handedOut = async b => { for (let i = 0; i < 80; i++) { const task = await taskOne(b); if (task.state === 'dispatched') return task; await sleep(25); } throw Error('Task 1 was not handed out.'); };
  const plain = await boot(t, { option: false });
  const before = await handedOut(plain);
  assert.equal(before.dispatch.state, 'reserved');
  const events = plain.eventCount();
  const refused = await plain.call('POST', `/api/brain/projects/${plain.id}/work/ring`, { task: 'T1', attempt: before.attempt });
  assert.deepEqual([refused.status, refused.json.error], [409, 'CLAUDE_RING_OFF']);
  assert.deepEqual((await taskOne(plain)).dispatch, before.dispatch, 'the hand-off is as it was');
  assert.equal(plain.eventCount(), events, 'nothing was written to the history');
  // S11 (the final review of the store, finding 6): with the option on and no window that asked to be rung (the person's own
  // switches keep the ring off, so the window opened plain), the same request is refused too. Before, it wrote a decision
  // that spoke of a ring, set a plain window's opened task back, and rang no window.
  const ringing = await boot(t);
  const task = await handedOut(ringing);
  const count = ringing.eventCount();
  const plainWindow = ringing.seat();
  assert.equal((await plainWindow.post('open', { code: task.dispatch.code })).json.task?.id, 'T1', 'a plain window opens the task by the typed line');
  const opened = (await taskOne(ringing)).dispatch;
  const written = ringing.eventCount();
  const early = await ringing.call('POST', `/api/brain/projects/${ringing.id}/work/ring`, { task: 'T1', attempt: task.attempt });
  assert.deepEqual([early.status, early.json.error], [409, 'CLAUDE_RING_OFF'], 'the option is on and no window asked to be rung');
  assert.deepEqual([(await taskOne(ringing)).dispatch, ringing.eventCount()], [opened, written], 'the hand-off and the history are as they were');
  // With a window that asked to be rung, the request is the owner's decision, recorded.
  const ringWindow = ringing.seat();
  await ringWindow.post('wait');
  const taken = await ringing.call('POST', `/api/brain/projects/${ringing.id}/work/ring`, { task: 'T1', attempt: task.attempt });
  assert.equal(taken.status, 200, JSON.stringify(taken.json));
  assert.ok(ringing.eventCount() > count, 'the decision was recorded');
});

test('no bell is repeated once the owner has stopped the work', async t => {
  const b = await boot(t);
  const window = b.seat();
  const bell = await firstBell(window);
  assert.deepEqual((await window.post('wait')).json, { ring: bell });
  assert.equal((await b.call('POST', `/api/brain/projects/${b.id}/work/stop`, {})).status, 200);
  // The stop notice comes first, then silence.
  const told = (await window.post('wait')).json;
  assert.equal(told.notice?.kind, 'stop');
  for (let i = 0; i < 2; i++) assert.deepEqual((await window.post('wait')).json, { ring: null });
});
// S11 (the final review of the screens, finding 1): Home's own read, GET /api/brain, lists a project whose Claude Code task
// was opened by a window that is gone. S10 had put that on the answer to a repeated request only, and its test called the
// helper by hand, so the read the page makes still said Working while the project screen said Needs you. This test asks
// the workspace the way the page does, with the runner's clock moved by hand.
test('Home\'s own read lists a project under Needs you, with the task number for the line, once the window that opened its Claude Code task is gone, as the project\'s own read says', async t => {
  let clock = Date.now();
  const { id, call, seat } = await boot(t, { option: false, now: () => clock });
  const home = async () => {
    const row = (await call('GET', '/api/brain')).json.projects.find(item => item.id === id);
    return [row.needsYou === true, row.claudeLine ?? null];
  };
  const unheld = async () => (await call('GET', `/api/brain/projects/${id}`)).json.live.claudeUnheld;
  // Handed over and no window opened it: the store's own count already lists it.
  for (let i = 0; i < 80 && (await home())[0] !== true; i++) await sleep(25);
  assert.deepEqual(await home(), [true, 1]);
  // The typed line in a plain window: the task is opened with no hand-off named.
  const window = seat();
  const code = (await call('GET', `/api/brain/projects/${id}`)).json.work.tasks[0].dispatch.code;
  const homeCode = async () => (await call('GET', '/api/brain')).json.projects.find(item => item.id === id).claudeCode ?? null;
  assert.equal(await homeCode(), code, 'Home gives the line its task code');
  const card = (await window.post('open', { code })).json;
  assert.equal(card.task?.id, 'T1', JSON.stringify(card).slice(0, 300));
  assert.equal(await homeCode(), null, 'a window holds the task: Home shows no line');
  assert.deepEqual(await home(), [false, null], 'a window opened the task: nothing is due');
  assert.deepEqual(await unheld(), []);
  // Three minutes with no call from that window: it is gone.
  clock += 3 * 60_000;
  assert.deepEqual(await unheld(), [{ project: id, task: 'T1', position: 1, code }], 'the project\'s own read names the task');
  assert.deepEqual(await home(), [true, 1], 'and Home lists the project under Needs you, with the task\'s number for the line');
  // S22: Home's line for that task ends with its code again, as the page Home reads gives it.
  assert.equal(await homeCode(), code, 'the line Home shows for a task whose window is gone has its code');
  // A new window types a line with no code: nothing opens. With the line Home shows, it takes the task: nothing is due again.
  const second = seat();
  assert.equal((await second.post('open')).json.error, 'WORK_PICK_A_PROJECT');
  assert.deepEqual(await home(), [true, 1]);
  assert.equal((await second.post('open', { code: await homeCode() })).json.task?.id, 'T1');
  assert.deepEqual(await home(), [false, null]);
});
