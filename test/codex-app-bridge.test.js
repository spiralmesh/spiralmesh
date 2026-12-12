// Route (ii) for SPIRALMESH Beta 1, candidate 4, stage 2 (THE_BRIDGE's item 4): the work bridge's app mode
// (bin/terminal-mcp.mjs --brain-work-app --client codex) and its entry script (bin/spiralmesh-codex-work.mjs), each in its own
// process, as the person's own Codex app starts them. A chat there is this test speaking JSON-RPC over the bridge's stdio.
// No Codex or Claude Code program runs, and SPIRALMESH starts none: the Beta 1 workspace here runs on the codex-app route
// (createApp is given no Codex launcher), so a Codex task waits for a chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const FOUR = ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked'];
const APP_LINE = 'The person types a line in a Codex chat to hand this task to Codex; SPIRALMESH does not start Codex. ';
const NOTHING = 'There is no SPIRALMESH task for you right now. Do nothing more.';
const HELLO = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: 'test' } };
const PAIR = { SPIRALMESH_HANDOFF_ASSIGNMENT: 'a'.repeat(64), SPIRALMESH_HANDOFF_TOKEN: 'b'.repeat(64) };

// One cleanup list per test, run last in, first out (node:test runs its after hooks in the order they were added): the
// bridges end first, then the workspace closes, then the temporary folders go.
function cleanup(t) {
  const jobs = [];
  t.after(async () => { for (const job of jobs.reverse()) await job(); });
  return job => jobs.push(job);
}
function temp(later, prefix = 'codex-app-bridge-') {
  const parent = path.resolve(tmpdir());
  const dir = mkdtempSync(path.join(parent, prefix));
  later(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until(check, reason, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw Error(reason);
}

// One bridge process, started with the bundled Node.js that runs this test, with only the environment given (the two
// hand-off variables of this PC's own environment are left out).
function bridge(args, env = {}) {
  const clean = { ...process.env };
  delete clean.SPIRALMESH_HANDOFF_ASSIGNMENT;
  delete clean.SPIRALMESH_HANDOFF_TOKEN;
  const child = spawn(process.execPath, args, { env: { ...clean, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(child, 'exit').then(([code]) => code);
  // A bridge that refused to start has closed its input; a write to it then fails, and only the exit code counts.
  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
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
  const next = (match, reason) => {
    const found = messages.find(match);
    if (found) { messages.splice(messages.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timed out waiting for ' + reason)), 10_000);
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
  // The exit code within the time given, or 'still running' (then the process is ended). The timer is cleared as soon as
  // the bridge exits, so a finished test never waits on it.
  const exit = async (ms = 10_000) => {
    const timer = new AbortController();
    const code = await Promise.race([exited, sleep(ms, 'still running', { signal: timer.signal }).catch(() => 'cleared')]);
    timer.abort();
    if (code === 'still running') { child.kill(); await exited; }
    return code;
  };
  return { child, request, tool, exit, stderr: () => stderr, async close() { child.stdin.end(); return exit(); } };
}

// A Beta 1 workspace with no Codex launcher (the codex-app route), and the owner's calls with his session and this origin.
// The profile folder, where the SPIRALMESH Codex folder would go, is a temporary folder, never the real one.
async function workspace(later, dataDir) {
  const app = await createApp({ demo: true, log: () => {}, beta1: true, dataDir, profileDir: temp(later, 'codex-app-profile-'),
    openClaudeWindow: async () => {}, workWaitMs: 150 });
  later(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const base = url.replace(/\/$/, '');
  const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, p, body) => {
    const headers = { cookie: sid, origin: base };
    if (method === 'POST') { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `codex-app-${++n}-${Date.now()}`; }
    const r = await fetch(base + p, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: r.status, json: await r.json() };
  };
  return { app, call };
}

// A one-task plan for Codex, with Claude Code as its backup, approved once by the owner.
async function approveCodexTask(call, ask = 'Write a packing list for a weekend trip') {
  const made = await call('POST', '/api/brain/projects', { ask });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const id = made.json.project.id;
  const goal = (await call('GET', '/api/brain')).json.goal;
  const revised = await call('POST', `/api/brain/projects/${id}/plan`, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the list', reason: 'Codex writes the list.',
      checks: ['It names every item once.'] }], leftOut: [], unchecked: ['T1'] });
  assert.equal(revised.status, 200, JSON.stringify(revised.json));
  const approved = await call('POST', `/api/brain/projects/${id}/approve`, { revision: revised.json.plan.revision, sha256: revised.json.plan.sha256 });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return id;
}

test('Route (ii) bridge: the app bridge refuses a dispatch from its environment, and the plain Codex work bridge still needs one', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const app = [script, '--brain-work-app', '--client', 'codex', '--data-dir', dataDir];
  const plain = [script, '--brain-work', '--client', 'codex', '--data-dir', dataDir];
  // A chat in the person's own Codex app is no run that SPIRALMESH started: a hand-off named in the app bridge's environment,
  // whole or in part, is refused, and the bridge does not start (exit code 1).
  for (const env of [PAIR, { SPIRALMESH_HANDOFF_ASSIGNMENT: PAIR.SPIRALMESH_HANDOFF_ASSIGNMENT }, { SPIRALMESH_HANDOFF_TOKEN: PAIR.SPIRALMESH_HANDOFF_TOKEN }]) {
    const refused = bridge(app, env);
    assert.equal(await refused.exit(), 1, 'app bridge with ' + Object.keys(env).join(' and '));
  }
  // The app mode serves Codex only.
  assert.equal(await bridge([script, '--brain-work-app', '--client', 'claude', '--data-dir', dataDir]).exit(), 1);
  // The plain Codex work bridge, for a run SPIRALMESH starts, still needs its hand-off: without one it does not start.
  assert.equal(await bridge(plain).exit(), 1);
  // Controls: the plain Codex work bridge with its hand-off starts, and so does the app bridge with none. Neither has a channel.
  for (const [args, env] of [[plain, PAIR], [app, {}]]) {
    const started = bridge(args, env);
    // Review blocking item 4: the bridge is ended even when an assertion below fails, so a failing control never leaves a
    // process running (that kept the test process, and with it the release check, waiting).
    later(() => started.close());
    const hello = await started.request('initialize', HELLO);
    assert.equal(hello.result.serverInfo.name, 'spiralmesh-work');
    assert.deepEqual(hello.result.capabilities, { tools: {} });
    assert.equal(await started.close(), 0);
    assert.equal(started.stderr(), '');
  }
});

test('Route (ii) bridge: the app bridge offers the four work tools with no channel, and its tools and instructions say plainly that the person types the line and SPIRALMESH does not start Codex', async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const chat = bridge([script, '--brain-work-app', '--client', 'codex', '--data-dir', dataDir]);
  const window = bridge([script, '--brain-work', '--client', 'claude', '--data-dir', dataDir]);
  later(async () => { await chat.close(); await window.close(); });
  const hello = await chat.request('initialize', HELLO);
  assert.deepEqual(hello.result.capabilities, { tools: {} }, 'no channel: nothing rings a Codex chat');
  assert.match(hello.result.instructions, /^When the person asks you to continue this project, call continue_this_project/);
  assert.match(hello.result.instructions, /SPIRALMESH did not start Codex and never rings this chat: the person types the line\./);
  assert.doesNotMatch(hello.result.instructions, /SPIRALMESH rings/);
  const tools = (await chat.request('tools/list')).result.tools;
  assert.deepEqual(tools.map(tool => tool.name), FOUR);
  for (const tool of tools) assert.ok(tool.description.startsWith(APP_LINE), tool.name + ': ' + tool.description);
  // The same tools as the Claude Code window's, schema for schema; only the descriptions add the line about the chat.
  await window.request('initialize', { ...HELLO, clientInfo: { name: 'claude-code', version: 'test' } });
  const windowTools = (await window.request('tools/list')).result.tools;
  assert.deepEqual(tools.map(({ description, ...rest }) => rest), windowTools.map(({ description, ...rest }) => rest));
  assert.deepEqual(tools.map(tool => tool.description), windowTools.map(tool => APP_LINE + tool.description));
  for (const tool of windowTools) assert.doesNotMatch(tool.description, /Codex chat|did not start Codex/);
  // A tool called before a task is open is answered here, without any call to SPIRALMESH.
  assert.deepEqual(await chat.tool('save_task_result', { delivery: 'a'.repeat(64), text: 'x' }),
    { isError: true, text: 'Open the task with continue_this_project first, then save with the delivery id it gives you.' });
});

test("Route (ii) bridge: a Codex chat's bridge finds no task until the owner approves, then opens the Codex task; a second chat takes the task over, and the first chat is told in a Codex chat's words", async t => {
  const later = cleanup(t);
  const dataDir = temp(later);
  const { call } = await workspace(later, dataDir);
  assert.equal((await call('GET', '/api/brain')).json.live.codexRoute, 'codex-app');
  const args = [script, '--brain-work-app', '--client', 'codex', '--data-dir', dataDir];
  const first = bridge(args);
  const second = bridge(args);
  later(async () => { await first.close(); await second.close(); });
  await first.request('initialize', HELLO);
  // The connection test: the person types the line while no task waits, and the chat is told there is none.
  assert.deepEqual(await first.tool('continue_this_project'), { isError: true, text: NOTHING });

  const id = await approveCodexTask(call);
  await until(async () => (await call('GET', `/api/brain/projects/${id}`)).json.work.tasks[0].state === 'dispatched', 'Task 1 was not handed over.');
  let view = (await call('GET', `/api/brain/projects/${id}`)).json;
  assert.deepEqual([view.work.tasks[0].dispatch.route, view.work.tasks[0].dispatch.state], ['codex-app', 'reserved']);
  assert.deepEqual([view.live.codexRoute, view.live.codexRunning], ['codex-app', 0], 'SPIRALMESH started no Codex run');

  const opened = await first.tool('continue_this_project');
  assert.equal(opened.isError, false, opened.text);
  const card = JSON.parse(opened.text);
  assert.equal(card.task.id, 'T1');
  // The person types the line again in a new chat, which takes the task over.
  await second.request('initialize', HELLO);
  const again = await second.tool('continue_this_project');
  assert.equal(again.isError, false, again.text);
  const held = JSON.parse(again.text);
  assert.equal(held.dispatch, card.dispatch);
  // The first chat no longer holds the task, and the refusal names a Codex chat, never a Claude window.
  const late = await first.tool('save_task_result', { delivery: card.delivery, text: 'The list, from the first chat.' });
  assert.deepEqual(late, { isError: true, text: 'This task is now open in another Codex chat. Do nothing more in this chat.' });
  assert.doesNotMatch(late.text, /Claude/);
  const saved = await second.tool('save_task_result', { delivery: held.delivery, text: 'The list, from the second chat.',
    verdicts: held.save.verdicts ? held.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true })) : undefined });
  assert.equal(saved.isError, false, saved.text);
  view = (await call('GET', `/api/brain/projects/${id}`)).json;
  assert.equal(view.work.tasks[0].state, 'done');
  assert.equal(view.live.codexRunning, 0);
});

test('Route (ii) entry: spiralmesh-codex-work.mjs takes no arguments and runs the app bridge on its own package\'s default data folder', async t => {
  // A package of its own, with only the three files the entry needs, and its default data folder, where a Beta 1 workspace
  // writes the seats' tickets.
  const later = cleanup(t);
  const root = temp(later);
  const pkg = path.join(root, 'pkg');
  mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  mkdirSync(path.join(pkg, 'src'));
  for (const name of ['bin/terminal-mcp.mjs', 'bin/spiralmesh-codex-work.mjs', 'src/connector-protocol.js'])
    copyFileSync(path.join(packageRoot, name), path.join(pkg, name));
  const dataDir = path.join(pkg, '.spiralmesh-workspace');
  mkdirSync(dataDir);
  await workspace(later, dataDir);
  const entry = path.join(pkg, 'bin', 'spiralmesh-codex-work.mjs');

  const chat = bridge([entry]);
  later(() => chat.close());
  const hello = await chat.request('initialize', HELLO);
  assert.deepEqual([hello.result.serverInfo.name, hello.result.capabilities], ['spiralmesh-work', { tools: {} }]);
  const tools = (await chat.request('tools/list')).result.tools;
  assert.deepEqual(tools.map(tool => tool.name), FOUR);
  assert.ok(tools.every(tool => tool.description.startsWith(APP_LINE)), 'the app mode');
  // The entry reached this workspace through its package's default data folder: with no task waiting, it finds none.
  assert.deepEqual(await chat.tool('continue_this_project'), { isError: true, text: NOTHING });

  // An argument is refused with the entry's own usage line, and a hand-off from the environment is refused too.
  const extra = bridge([entry, '--data-dir', root]);
  assert.equal(await extra.exit(), 2);
  assert.equal(extra.stderr(), 'Usage: node spiralmesh-codex-work.mjs (it takes no arguments)\n');
  assert.equal(await bridge([entry], PAIR).exit(), 1);
});
