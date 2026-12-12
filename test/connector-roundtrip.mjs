// A scripted MCP client drives the shipped SPIRALMESH connector (bin/terminal-mcp.mjs, or an entry script for the default
// data folder) with the tool calls Codex makes for one build step: tools/list, spiralmesh_status, spiralmesh_take_step, every
// spiralmesh_read_task part, one spiralmesh_save_file for each changed editable file, a check-in and spiralmesh_finish. With
// read: true it is a reader instead (Claude Code in the person's own app): status, every reader part and, when given, one
// note. It checks every end marker, puts sliced files back together, and holds that no line the connector writes carries a
// ticket or the install token of the connector file. It replaces test/terminal-roundtrip.mjs (design 8, builder A); the
// installed-browser project journey uses it against the real app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { TOOLS, fileEndMarker, partEndMarker } from '../src/connector-protocol.js';

const MODERN = '2026-07-28';

// root: the package folder; dataDir: the app's data folder (omit it to start the client's entry script, which reads the
// package's default data folder); job: the job code; change(files, task): the new content of each editable file to save.
export async function connectorRoundTrip({ root, dataDir, client = 'codex', job, change = () => ({}), read = false, note,
  era = 'legacy', reportedModel, timeoutMs = 15000 }) {
  const args = dataDir ? [join(root, 'bin', 'terminal-mcp.mjs'), '--client', client, '--data-dir', dataDir]
    : [join(root, 'bin', 'spiralmesh-' + client + '.mjs')];
  const connection = JSON.parse(await readFile(join(dataDir ?? join(root, '.spiralmesh-workspace'), 'connector', client + '.json'), 'utf8'));
  const secrets = [connection.install, ...(connection.jobs ?? []).map(entry => entry.ticket)].filter(Boolean).map(value => value.toLowerCase());
  const child = spawn(process.execPath, args, { env: {}, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const output = [];
  const peer = { name: client === 'codex' ? 'codex-scripted-peer' : 'claude-scripted-peer', version: '1' };
  const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': peer,
    'io.modelcontextprotocol/clientCapabilities': {} };
  let serial = 0;
  async function call(method, params = {}) {
    const id = ++serial;
    const reply = once(lines, 'line', { signal: AbortSignal.timeout(timeoutMs) });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: era === 'modern' ? { ...params, _meta: meta } : params }) + '\n');
    const [line] = await reply;
    output.push(line);
    for (const secret of secrets) assert.ok(!line.toLowerCase().includes(secret), 'The connector wrote a ticket or the install token');
    const response = JSON.parse(line);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }
  async function tool(name, toolArgs) {
    const result = await call('tools/call', { name, arguments: toolArgs });
    assert.notEqual(result.isError, true, result.content?.[0]?.text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  }
  // Every part of the task, with each file put back together from its slices; every end marker checked.
  async function task() {
    const parts = [];
    const files = new Map();
    for (let part = 1, total = 1; part <= total; part++) {
      const value = await tool('spiralmesh_read_task', { job, part });
      total = value.parts;
      assert.equal(value.part, part);
      assert.equal(value.partEnd, partEndMarker(part, total));
      assert.equal(value.inputsDigest, (parts[0] ?? value).inputsDigest);
      for (const item of value.items.filter(entry => entry.kind === 'file')) {
        assert.equal(item.end, fileEndMarker(item.path, item.sliceStart, item.sliceEnd, item.totalChars));
        const file = files.get(item.path) ?? { role: item.role, text: '', total: item.totalChars };
        assert.equal(item.sliceStart, file.text.length, 'Slices of ' + item.path + ' arrive in order');
        file.text += item.text;
        files.set(item.path, file);
      }
      parts.push(value);
    }
    for (const [path, file] of files) assert.equal(file.text.length, file.total, 'All of ' + path + ' arrived');
    const pick = role => Object.fromEntries([...files].filter(([, file]) => file.role === role).map(([path, file]) => [path, file.text]));
    return { parts, editable: pick('editable'), tests: pick('protected test') };
  }
  try {
    if (era === 'modern') {
      const discovered = await call('server/discover');
      assert.equal(discovered.resultType, 'complete');
    } else {
      await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: peer });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    }
    const listed = await call('tools/list');
    assert.deepEqual(listed.tools.map(entry => entry.name), TOOLS.map(entry => entry.name));
    const status = await tool('spiralmesh_status', { job });
    if (read) {
      const reader = await task();
      const added = note === undefined ? null : await tool('spiralmesh_add_note', { job, text: note });
      return { status, ...reader, note: added, output };
    }
    const step = await tool('spiralmesh_take_step', { job, ...(reportedModel !== undefined && { reportedModel }) });
    assert.equal(Object.hasOwn(step.lease, 'token'), false, 'The lease token reached the model');
    const inputs = await task();
    const changed = await change({ ...inputs.editable }, { status, step, ...inputs });
    let fingerprint = step.start.fingerprint;
    const saves = [];
    for (const [path, content] of Object.entries(changed)) {
      const saved = await tool('spiralmesh_save_file', { job, path, content });
      fingerprint = saved.fingerprint;
      saves.push(saved);
    }
    const checkpoint = await tool('spiralmesh_checkpoint', { job, fingerprint });
    const finish = await tool('spiralmesh_finish', { job, fingerprint });
    return { status, step, ...inputs, saves, checkpoint, finish, fingerprint, output };
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 1500);
    timer.unref();
    try { await exited; } finally { clearTimeout(timer); lines.close(); }
  }
}
