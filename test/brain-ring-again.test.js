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

async function boot(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-ring-again-'));
  const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, prepareCodexWork: async () => ({ async start() { return {}; } }),
    openClaudeWindow: async () => {}, workWaitMs: 150 });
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
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session, ...headers } });
    return { status: r.status, json: await r.json() };
  } });
  const created = await call('POST', '/api/brain/projects', { ask: ASK });
  const id = created.json.project.id;
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: created.json.plan.revision, sha256: created.json.plan.sha256 });
  assert.equal(approved.status, 200);
  const rungEvents = () => JSON.parse(readFileSync(path.join(dataDir, 'brain', 'brain.json'), 'utf8')).events.filter(event => event.kind === 'task-rung').length;
  return { id, call, seat, rungEvents };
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
