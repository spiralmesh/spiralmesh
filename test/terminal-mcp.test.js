// bin/terminal-mcp.mjs in its native attempt mode (--native-attempt <file>): the stdio MCP server of the Claude Code that
// SPIRALMESH starts, which forwards each call to the attempt's own channel (src/claude-attempt-channel.js). beta.10 grows the
// rest of this file into the SPIRALMESH project connector (test/connector-mcp.test.js); this mode stays as it was, under its
// own server name, with its three tools, one call at a time and no instructions (DESIGN-CONNECTOR-001-r2 1.1). The channel
// here is the real one, answered by a scripted supervisor. Offline: no Claude Code, no provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { claudeTools, openClaudeChannel } from '../src/claude-attempt-channel.js';

const script = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const MODERN = '2026-07-28';
const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} };
const textOf = response => response.result.content[0].text;
const UNCONFIRMED = 'Could not confirm the local operation. Check the running workspace and job before retrying.';

async function fixture(t, supervise) {
  const dir = await mkdtemp(join(tmpdir(), 'spiralmesh-native-test-'));
  const seen = [];
  const channel = await openClaudeChannel(async (type, body) => {
    seen.push({ type, body });
    return supervise(body);
  });
  const toolFile = join(dir, 'mcp-binding.json');
  await writeFile(toolFile, JSON.stringify(channel.assignment('tool')));
  const child = spawn(process.execPath, [script, '--native-attempt', toolFile], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = once(child, 'exit').then(([code]) => code);
  const replies = new Map();
  const waiters = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line);
    const key = msg.id ?? null;
    if (waiters.has(key)) {
      waiters.get(key)(msg);
      waiters.delete(key);
    } else replies.set(key, msg);
  });
  // The channel and the temporary folder always go, even when the server misbehaves; then its exit is checked.
  t.after(async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    let code;
    try {
      code = await exit;
    } finally {
      clearTimeout(timer);
      channel.close();
      const target = await realpath(dir);
      assert.equal(dirname(target), await realpath(tmpdir()));
      assert.match(basename(target), /^spiralmesh-native-test-/);
      await rm(target, { recursive: true, force: true });
    }
    assert.equal(code, 0);
    assert.equal(stderr, '');
  });
  let serial = 0;
  const send = (method, params = {}) => {
    const id = ++serial;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return id;
  };
  const reply = (key, ms = 12_000) => {
    if (replies.has(key)) {
      const msg = replies.get(key);
      replies.delete(key);
      return Promise.resolve(msg);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(key); reject(new Error('No reply to request ' + key)); }, ms);
      waiters.set(key, msg => { clearTimeout(timer); resolve(msg); });
    });
  };
  const rpc = (method, params) => reply(send(method, params));
  const notify = (method, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  const init = async () => {
    const response = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.332' } });
    notify('notifications/initialized');
    return response.result;
  };
  return { child, seen, send, reply, has: key => replies.has(key), rpc, notify, init };
}

test('native mode serves the three native tools under its own server name, asks the attempt channel first, and gives no instructions', async t => {
  const f = await fixture(t, () => ({ ok: true }));
  assert.deepEqual(await f.init(), { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'spiralmesh-terminal', version: '1.0.0' } });
  const listed = await f.rpc('tools/list');
  assert.deepEqual(listed.result, { tools: claudeTools });
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['spiralmesh_read_task', 'spiralmesh_save_file', 'spiralmesh_decline']);
  assert.deepEqual(f.seen, [{ type: 'tool', body: { inventory: 'tools/list' } }]);
  const discovered = await f.rpc('server/discover', { _meta: meta });
  assert.deepEqual(discovered.result, { resultType: 'complete', supportedVersions: [MODERN, '2025-11-25', '2025-06-18', '2024-11-05'],
    capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'spiralmesh-terminal', version: '1.0.0' } },
    ttlMs: 0, cacheScope: 'private' });
  // The connector's tools are not offered here.
  assert.equal((await f.rpc('tools/call', { name: 'spiralmesh_status', arguments: {} })).error.code, -32602);
});

test('native mode forwards each call with its tool_use id and returns the channel\'s answer; a retry is an error result', async t => {
  const f = await fixture(t, body => {
    if (body.name === 'spiralmesh_read_task') return { request: 'Update source.js', files: { 'source.js': 'x\n' } };
    if (body.name === 'spiralmesh_save_file') return { status: 'retry', detail: 'Not saved: the previous save is still being confirmed. Send this save again in your next response.' };
    throw Error('The supervisor refuses this call.');
  });
  await f.init();
  const read = await f.rpc('tools/call', { name: 'spiralmesh_read_task', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_01' } });
  assert.equal(read.result.isError, false);
  assert.deepEqual(JSON.parse(textOf(read)), { request: 'Update source.js', files: { 'source.js': 'x\n' } });
  assert.deepEqual(f.seen.at(-1), { type: 'tool', body: { name: 'spiralmesh_read_task', args: {}, toolUseId: 'toolu_01' } });
  const save = await f.rpc('tools/call', { name: 'spiralmesh_save_file', arguments: { path: 'source.js', content: 'y\n' } });
  assert.equal(save.result.isError, true);
  assert.equal(textOf(save), 'Not saved: the previous save is still being confirmed. Send this save again in your next response.');
  assert.deepEqual(f.seen.at(-1), { type: 'tool', body: { name: 'spiralmesh_save_file', args: { path: 'source.js', content: 'y\n' } } });
  const declined = await f.rpc('tools/call', { name: 'spiralmesh_decline', arguments: {} });
  assert.equal(declined.result.isError, true);
  assert.equal(textOf(declined), UNCONFIRMED);
});

test('native mode answers one call at a time: a second call while one runs is refused, ping is answered, a cancelled call gets no answer', async t => {
  const gate = Promise.withResolvers();
  const f = await fixture(t, async body => {
    if (body.name === 'spiralmesh_read_task' && body.toolUseId === 'held') await gate.promise;
    return { request: 'Update source.js' };
  });
  await f.init();
  const held = f.send('tools/call', { name: 'spiralmesh_read_task', arguments: {}, _meta: { 'claudecode/toolUseId': 'held' } });
  while (!f.seen.some(entry => entry.body.toolUseId === 'held')) await new Promise(resolve => setTimeout(resolve, 10));
  const second = await f.rpc('tools/call', { name: 'spiralmesh_read_task', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_02' } });
  assert.equal(second.result.isError, true);
  assert.equal(textOf(second), 'A terminal operation is in progress. Wait for its result.');
  assert.deepEqual((await f.rpc('ping')).result, {});
  f.notify('notifications/cancelled', { requestId: held });
  // The cancelled exchange ends on its next turn; then the next call runs.
  await new Promise(resolve => setTimeout(resolve, 200));
  const after = await f.rpc('tools/call', { name: 'spiralmesh_read_task', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_03' } });
  assert.equal(after.result.isError, false);
  assert.equal(f.has(held), false);
  gate.resolve();
});

test('native mode: unsupported versions, malformed and oversized frames, unknown methods and tools leave the channel usable', async t => {
  const f = await fixture(t, () => ({ ok: true }));
  assert.equal((await f.rpc('tools/list')).error.code, -32002);
  await f.init();
  f.child.stdin.write('not JSON\n');
  assert.deepEqual((await f.reply(null)).error, { code: -32700, message: 'Invalid JSON frame' });
  f.child.stdin.write(Buffer.alloc(1400 * 1024, 'x'));
  f.child.stdin.write('\n');
  assert.deepEqual((await f.reply(null)).error, { code: -32700, message: 'JSON frame exceeds the size limit' });
  const unsupported = await f.rpc('tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '2999-01-01' } });
  assert.equal(unsupported.error.code, -32022);
  assert.equal((await f.rpc('resources/list')).error.code, -32601);
  assert.equal((await f.rpc('tools/call', { name: 'run_shell', arguments: {} })).error.code, -32602);
  assert.equal((await f.rpc('tools/call', { name: 'spiralmesh_read_task', arguments: 'x' })).error.code, -32602);
  assert.deepEqual((await f.rpc('ping')).result, {});
});
