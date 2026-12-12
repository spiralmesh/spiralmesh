// The connector end to end (DESIGN-CONNECTOR-001-r2 7.1): a real app (createApp, project workspace) on loopback with the
// owner's cookie, the real connector started through bin/spiralmesh-codex.mjs (and once through bin/terminal-mcp.mjs
// --client codex --data-dir), driven by a scripted MCP client in both eras. A Codex first job and a Continue in Codex job
// from Claude Code's saved files: the protected checks and the Anthropic review run on the exact bytes Codex returned, and a
// restart brings back the same project ZIP, receipt and checkpoint with no new call. Then the hand-offs back to the OpenAI
// API (a reported stop, a lease that ran out, the person's button) and Codex again with a late API hand-off.
// OpenAI and Anthropic are an in-memory transport with made-up keys; loopback requests go to the real fetch. Claude Code is
// simulated through the managed controller's own entry points, as test/cloud-route.test.js does: nothing runs Codex, Claude
// Code or a provider. The protected checks run in the pinned Docker image: without it the test skips during development and
// fails in the release run (SPIRALMESH_RELEASE_RUN=1, design 7.10).
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { IMAGE } from '../src/project-command.js';
import { createApp } from '../src/server.js';
import { verifyReceipt } from '../src/jobs.js';
import { FINISH_NEXT, INSTRUCTIONS, LIMITS, TOOLS, fileEndMarker, partEndMarker, sentence } from '../src/connector-protocol.js';
import { quiet } from './job_helpers.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
const docker = process.env.SPIRALMESH_RELEASE_RUN === '1' ? {} : { skip: !hasImage && 'Pinned project-test image unavailable' };
// Each job runs its baseline and its protected checks in Docker: the tests take their own time limit of 5 minutes, above
// the suite's 30 seconds (a test's own timeout option wins over --test-timeout).
const slow = { ...docker, timeout: 300_000 };

const OPENAI = 'https://api.openai.com/v1', ANTHROPIC = 'https://api.anthropic.com';
const SOL = 'gpt-6.2-sol', OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';
const OPENAI_KEY = 'made-up-openai-key-for-the-e2e-0123456789', ANTHROPIC_KEY = 'made-up-anthropic-key-for-the-e2e-0123456789';
const MODERN = '2026-07-28';
// The client information key of the 2026-07-28 era (LEAD-DECISIONS-001 item 5: builder A pins it from the MCP lifecycle page).
const CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';

// ---- rc-recovery saves (begin) ----
// The rc-recovery change as exact replacements of the approved files (with plain node, the four protected checks pass on
// the changed files, and the approved files fail test/parser-path.js): lib/utils.js gives json() the caller's parser and
// the file's absolute path, and index.js picks the parser first and passes each settings file's absolute path. Each
// anchor occurs once.
export const RC_EDITS = {
  'lib/utils.js': [[
    'var json = exports.json = function () {\n  var content = file.apply(null, arguments)\n  return content ? parse(content) : null\n}',
    'var json = exports.json = function () {\n  var args = [].slice.call(arguments)\n  var parser = typeof args[args.length - 1] === \'function\' ? args.pop() : parse\n' +
    '  var content = file.apply(null, args)\n  return content ? parser(content, path.resolve(path.join.apply(null, args))) : null\n}']],
  'index.js': [
    ['var join = require(\'path\').join\n', 'var join = require(\'path\').join\nvar resolve = require(\'path\').resolve\n'],
    ['  defaults = (\n      \'string\' === typeof defaults\n    ? cc.json(defaults) : defaults\n    ) || {}\n\n  parse = parse || cc.parse\n',
     '  parse = parse || cc.parse\n\n  defaults = (\n      \'string\' === typeof defaults\n    ? cc.json(defaults, parse) : defaults\n    ) || {}\n'],
    ['configs.push(parse(fileConfig))', 'configs.push(parse(fileConfig, resolve(file)))']],
};
export function RC_SAVES(index, utils) {
  const apply = (text, edits) => edits.reduce((out, [find, replace]) => {
    assert.equal(out.split(find).length, 2, 'one anchor in the approved file');
    return out.replace(find, replace);
  }, text);
  return { 'index.js': apply(index, RC_EDITS['index.js']), 'lib/utils.js': apply(utils, RC_EDITS['lib/utils.js']) };
}
// ---- rc-recovery saves (end) ----

// The OpenAI replacement's reply: the edits still missing from the files it was given (check_edit, as the API worker returns).
function replacementReply(inputs) {
  const edits = [];
  for (const [file, pairs] of Object.entries(RC_EDITS))
    for (const [find, replace] of pairs) if (inputs.editableFiles[file]?.includes(find)) edits.push({ path: file, find, replace });
  return { tool: 'check_edit', edits };
}
const reviewerInputs = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n')));
const passReview = payload => ({ decision: 'pass', findings: [], reviewBinding: reviewerInputs(payload).reviewBinding });

// The in-memory provider transport: OpenAI and Anthropic only, every request kept; loopback requests go to the real fetch.
function providers(t) {
  const realFetch = globalThis.fetch;
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const target = String(url);
    if (/^http:\/\/127\.0\.0\.1:\d+\//.test(target)) return realFetch(url, opts);
    const openai = target === OPENAI + '/chat/completions';
    assert.ok(openai || target === ANTHROPIC + '/v1/messages', 'Only the two providers: ' + target);
    const payload = JSON.parse(opts.body);
    sent.push({ provider: openai ? 'openai' : 'anthropic', payload });
    if (openai) {
      const inputs = JSON.parse(payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
      return Response.json({ model: SOL, service_tier: 'default', choices: [{ message: { content: JSON.stringify(replacementReply(inputs)) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400, completion_tokens_details: { reasoning_tokens: 120 } } });
    }
    return Response.json({ model: OPUS, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 300, service_tier: 'standard' } });
  });
  return sent;
}

// A copy of the package (bin, src, package.json) in a temporary folder, so the entry script's default data folder
// (<package>/.spiralmesh-workspace) belongs to this test.
async function packageCopy(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'sm-connector-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }));
  for (const name of ['bin', 'src']) await cp(path.join(ROOT, name), path.join(root, name), { recursive: true });
  await cp(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  return { root, dataDir: path.join(root, '.spiralmesh-workspace') };
}

// The app on loopback, with the launch link's cookie for the owner routes and a synthetic owner session for the managed
// controller's entry points, which the page never calls.
async function openApp(dataDir, clock) {
  const app = await createApp({ dataDir, projectWorkspace: true, log: () => {}, ...(clock ? { clock } : {}) });
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const sid = 'e2e-owner-' + randomUUID();
  app.sessions.add(sid);
  const call = async (method, route, body) => {
    const response = await fetch(url + route.slice(1), { method, headers: { cookie, ...(method === 'POST' ? { 'content-type': 'application/json',
      'idempotency-key': 'e2e-' + randomUUID() } : {}) }, body: method === 'POST' ? JSON.stringify(body) : undefined });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, bytes, json: () => JSON.parse(bytes.toString('utf8')) };
  };
  const ok = async (method, route, body) => {
    const out = await call(method, route, body);
    assert.ok(out.status >= 200 && out.status < 300, method + ' ' + route + ': ' + out.status + ' ' + out.bytes.toString('utf8').slice(0, 400));
    return out.json();
  };
  return { app, url, sid, call, ok, view: id => ok('GET', '/api/jobs/' + encodeURIComponent(id)) };
}

// The workers of Connect AIs, made as the page makes them: the connection to Codex in the person's own app, the managed
// Claude Code connection, and the two API workers on the person's keys.
async function workers(a) {
  return {
    codex: await a.ok('POST', '/api/connections', { kind: 'manual', connector: { client: 'codex' } }),
    claude: await a.ok('POST', '/api/connections', { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] }),
    sol: await a.ok('POST', '/api/connections', { kind: 'openai_compat', label: 'OpenAI gpt-6.2-sol (cloud replacement)', model: SOL, baseUrl: OPENAI,
      capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000, key: OPENAI_KEY }),
    opus: await a.ok('POST', '/api/connections', { kind: 'anthropic', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', model: OPUS, baseUrl: ANTHROPIC,
      capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000, key: ANTHROPIC_KEY }),
  };
}

// A connector card on the rc-recovery example, as Choose your AIs sends it (ui/developer-ui.js connectorCardSpec).
async function connectorCard(a, w, { first = 'codex', backup = 'openai_api', alternate = false, steps = 3, calls = 6, usd = 2, minutes = 240, interruption = false } = {}) {
  const { files } = await a.ok('GET', '/api/project-examples/rc-recovery');
  const request = JSON.parse(files['spiralmesh-project.json']).changes[0].request;
  const approvedCheck = await a.ok('POST', '/api/project-check-preview', { files, request });
  const builder = first === 'codex' ? w.codex.id : w.claude.id;
  const backups = backup === 'openai_api' ? [w.sol.id] : backup === 'codex' ? [w.codex.id] : [];
  const created = await a.ok('POST', '/api/jobs', { projectId: 'static-project-repair', project: { files, request }, builder, checker: w.opus.id, backups,
    alternates: alternate ? [w.sol.id] : [], readers: [], autoContinue: true, recoveryTrial: 'rc-connector-v1', controlledInterruption: interruption,
    codexSteps: steps, strictTotalSpend: false, approvedCheck,
    caps: { maxCalls: (first === 'claude_code' ? 1 : 0) + steps + calls, maxMinutes: minutes, maxRepairRounds: 1, maxCostUsd: usd } });
  assert.equal(created.job.recoveryTrial.policy, 'rc-connector-v1');
  assert.equal(created.job.recoveryTrial.firstLane, first);
  return { id: created.job.id, card: created.card, files, request };
}

// The scripted MCP client: one connector process, the client's own requests and nothing else.
function mcpClient(root, { dataDir, era = 'legacy', name = 'codex-e2e-client' } = {}) {
  const args = dataDir ? [path.join(root, 'bin', 'terminal-mcp.mjs'), '--client', 'codex', '--data-dir', dataDir] : [path.join(root, 'bin', 'spiralmesh-codex.mjs')];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP)$/i.test(key)));
  const child = spawn(process.execPath, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  const stdout = [], waiting = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    stdout.push(line);
    let message;
    try { message = JSON.parse(line); } catch { return; }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  child.stderr.resume();
  const info = { name, version: '1.0.0' };
  let serial = 0;
  async function request(method, params = {}) {
    const id = ++serial;
    const answer = new Promise((resolve, reject) => {
      waiting.set(id, resolve);
      setTimeout(() => { if (waiting.delete(id)) reject(Error('No answer to ' + method)); }, 30_000).unref();
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method,
      params: era === 'modern' ? { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, [CLIENT_INFO]: info } } : params }) + '\n');
    const message = await answer;
    assert.equal(message.error, undefined, method + ': ' + JSON.stringify(message.error));
    return message.result;
  }
  async function open() {
    if (era === 'modern') return request('server/discover');
    const result = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: info });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return result;
  }
  const call = (tool, toolArgs) => request('tools/call', { name: tool, arguments: toolArgs });
  async function tool(tool, toolArgs) {
    const result = await call(tool, toolArgs);
    assert.notEqual(result.isError, true, tool + ': ' + result.content?.[0]?.text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, 'the text block is the same JSON');
    return result.structuredContent;
  }
  async function refused(tool, toolArgs) {
    const result = await call(tool, toolArgs);
    assert.equal(result.isError, true, tool + ' was not refused');
    return /^SPIRALMESH refused: ([A-Z_]+)\./.exec(result.content[0].text)?.[1] ?? result.content[0].text;
  }
  async function close() {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 2000);
    timer.unref();
    try { await exited; } finally { clearTimeout(timer); lines.close(); }
  }
  return { open, request, call, tool, refused, close, stdout: () => stdout.join('\n') };
}

// Every part of the task for the step this session holds: each part within 16,000 characters, every end marker as the
// contract writes it, and each file put back together from its slices.
async function readTask(mcp, job) {
  const files = new Map();
  let digest = null;
  for (let part = 1, total = 1; part <= total; part++) {
    const value = await mcp.tool('spiralmesh_read_task', { job, part });
    total = value.parts;
    assert.ok(JSON.stringify(value).length <= LIMITS.taskPartChars, 'part ' + part + ' is ' + JSON.stringify(value).length + ' characters');
    assert.equal(value.partEnd, partEndMarker(part, total));
    assert.equal(value.view, 'step');
    digest ??= value.inputsDigest;
    assert.equal(value.inputsDigest, digest, 'every part names the same inputs');
    for (const item of value.items.filter(entry => entry.kind === 'file')) {
      assert.equal(item.end, fileEndMarker(item.path, item.sliceStart, item.sliceEnd, item.totalChars));
      const file = files.get(item.path) ?? { role: item.role, text: '', total: item.totalChars };
      assert.equal(item.sliceStart, file.text.length, 'the slices of ' + item.path + ' arrive in order');
      file.text += item.text;
      files.set(item.path, file);
    }
  }
  for (const [file, value] of files) assert.equal(value.text.length, value.total, 'all of ' + file);
  return { digest, editable: Object.fromEntries([...files].filter(([, v]) => v.role === 'editable').map(([file, v]) => [file, v.text])),
    tests: Object.fromEntries([...files].filter(([, v]) => v.role === 'protected test').map(([file, v]) => [file, v.text])) };
}

async function until(read, what, ms = 180_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw Error('Timed out waiting for ' + (typeof what === 'function' ? what() : what));
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
// A job that never settles names where it stands (review nit 18): its status, hold, next step and the workers in flight.
const settled = (a, id) => {
  let last = null;
  return until(async () => {
    last = await a.view(id);
    return ['complete', 'paused', 'needs_decision', 'stopped', 'unresolved'].includes(last.status) ? last : null;
  }, () => 'the job to settle (status ' + last?.status + ', blocked ' + JSON.stringify(last?.blocked ?? null) + ', next ' + JSON.stringify(last?.next ?? null) +
    ', in flight ' + JSON.stringify((last?.attempts ?? []).filter(x => ['queued', 'sent'].includes(x.state)).map(x => x.connectionLabel)) + ')');
};
const sha = value => createHash('sha256').update(value).digest('hex');

// No line the connector wrote carries a ticket or the install token of its file, a lease token or a session id. The test
// never sees the last two: the engine keeps only their SHA-256 (design 2.2 and 3.5), so every run of 32 or 64 hex
// characters on stdout is hashed and compared with those.
function assertNoSecrets(stdout, files, app, jobIds) {
  const lower = stdout.toLowerCase();
  for (const file of files)
    for (const secret of [file.install, ...(file.jobs ?? []).map(entry => entry.ticket)].filter(Boolean))
      assert.equal(lower.includes(secret.toLowerCase()), false, 'the connector wrote a ticket or the install token');
  const hashes = new Set();
  for (const id of jobIds) {
    const job = app.engine.state.jobs[id];
    for (const at of job.attempts) for (const field of ['leaseSha256', 'sessionSha256']) if (at.connector?.[field]) hashes.add(at.connector[field]);
    for (const binding of app.engine.state.jobs[job.rootId ?? id].connectorBindings ?? []) if (binding.tokenSha256) hashes.add(binding.tokenSha256);
  }
  assert.ok(hashes.size >= 3, 'the engine keeps the hashes of the lease tokens, sessions and tickets (' + hashes.size + ')');
  for (const run of lower.match(/[0-9a-f]{32,}/g) ?? [])
    for (const size of [32, 64])
      for (let at = 0; at + size <= run.length; at++) {
        const piece = run.slice(at, at + size);
        assert.equal(hashes.has(sha(piece)) || hashes.has(sha(Buffer.from(piece, 'hex'))), false, 'stdout holds a lease token, a session id or a ticket');
      }
}

// The managed Claude Code lane, simulated through the controller's own entry points (test/cloud-route.test.js): a Start
// claim on the plan sign-in, one saved file, then the controlled interruption test stops it and the files are captured.
const planSignIn = { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' };
const evidence = savedPaths => ({ format: 'spiralmesh.native-claude.v1', transport: 'interactive-mcp-hooks', model: SONNET, modelProvider: 'anthropic_subscription',
  sessionId: randomUUID(), turnId: null, savedPaths, explicitCheckpoints: 0, explicitFinals: 0, providerRetries: null, turnUsage: null,
  providerCharges: 'unobserved', decidedBy: 'session_end', signIn: planSignIn, billingAcknowledged: 'plan' });
async function claudeSavesOneFileAndIsStopped(a, id, project, saved) {
  const engine = a.app.engine;
  const attemptId = engine.view(id).attempts.find(at => at.state === 'sent').id;
  await engine.claimNativeTrialStart(id, attemptId, { signIn: planSignIn, billingAcknowledged: 'plan' });
  const files = engine.attemptFiles;
  const prepared = files.prepare({ jobId: id, attemptId, files: project.files, writablePaths: ['index.js', 'lib/utils.js'] });
  for (const [name, text] of Object.entries(saved)) await writeFile(path.join(prepared.directory, ...name.split('/')), text);
  files.observeSaved({ jobId: id, attemptId, writesSettled: true, commandsSettled: true });
  await engine.receiveFilesystemInterruption(a.sid, id, { attemptId, expectedRevision: engine.view(id).revision, kind: 'worker_lost',
    source: 'controlled_worker_interruption', nativeEvidence: evidence(Object.keys(saved)),
    reconcileAndCapture: () => files.fenceAndCapture({ jobId: id, attemptId,
      reconcile: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) }) });
  await quiet(engine);
  return attemptId;
}

const download = async (a, id, version) => ({
  zip: (await a.call('GET', '/api/jobs/' + id + '/artifacts/' + version + '/download')).bytes,
  receipt: (await a.call('GET', '/api/jobs/' + id + '/receipt')).bytes,
  checkpoint: (await a.call('GET', '/api/jobs/' + id + '/checkpoint')).bytes,
});

test('Codex first, then Continue in Codex from Claude Code\'s saved files: checks and review on the exact returned bytes, and a restart brings back the same results', slow, async t => {
  const sent = providers(t);
  const { root, dataDir } = await packageCopy(t);
  let a = await openApp(dataDir);
  t.after(() => a.app.close().catch(() => {}));
  const w = await workers(a);
  assert.deepEqual([w.codex.label, w.codex.connector], ['Codex in your own app', { client: 'codex', company: 'openai' }]);

  // ---------- 1. Codex first, the OpenAI API as the backup: 3 steps, 6 calls, $2, 4 hours ----------
  const one = await connectorCard(a, w);
  const consent = await a.call('POST', '/api/jobs/' + one.id + '/consent', { cardDigest: one.card.digest, expectedRevision: (await a.view(one.id)).revision });
  assert.equal(consent.status, 200, consent.bytes.toString('utf8'));
  let v = await a.view(one.id);
  const code = v.connectorRoute.jobCode;
  assert.equal(v.connectorRoute.sentence, sentence(code));
  // The connector file in the owner-only folder lists the one job; every version of it is kept for the stdout check.
  const connectorFile = () => readFile(path.join(dataDir, 'connector', 'codex.json'), 'utf8').then(JSON.parse, () => null);
  const file = await until(async () => { const f = await connectorFile(); return f?.jobs?.length ? f : null; }, 'the connector file', 10_000);
  assert.deepEqual([file.version, file.client, file.jobs.map(entry => entry.job)], [2, 'codex', [code]], 'the connector file lists the one job');
  const seenFiles = [file];

  // The modern era: discover with the instructions, and the eight tools with every hint set.
  const modern = mcpClient(root, { era: 'modern' });
  try {
    const discovered = await modern.open();
    assert.equal(discovered.instructions, INSTRUCTIONS);
    const listed = await modern.request('tools/list');
    assert.deepEqual(listed.tools.map(entry => entry.name), TOOLS.map(entry => entry.name));
    for (const entry of listed.tools)
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof entry.annotations[hint], 'boolean', entry.name + ' ' + hint);
    assert.equal((await modern.tool('spiralmesh_status', { job: code })).jobs[0].state, 'waiting_for_codex');
  } finally { await modern.close(); }

  // The legacy era through the entry script does the step.
  const codex = mcpClient(root);
  let codexOut = '';
  try {
    const opened = await codex.open();
    assert.equal(opened.instructions, INSTRUCTIONS);
    assert.deepEqual((await codex.request('tools/list')).tools.map(entry => entry.name), TOOLS.map(entry => entry.name));
    const status = await codex.tool('spiralmesh_status', { job: code.toLowerCase() });
    assert.deepEqual([status.app, status.client, status.jobs[0].job, status.jobs[0].state], ['running', 'codex', code, 'waiting_for_codex']);
    assert.equal(await codex.refused('spiralmesh_read_task', { job: code }), 'NO_LEASE_HERE', 'no task data before the step is taken');
    const step = await codex.tool('spiralmesh_take_step', { job: code, reportedModel: 'gpt-5.5-codex' });
    assert.equal(Object.hasOwn(step.lease, 'token'), false, 'the lease token never reaches the model');
    assert.deepEqual([step.step.action, step.step.number, step.step.of, step.lease.lengthMinutes], ['build', 1, 3, 20]);
    const task = await readTask(codex, code);
    assert.deepEqual(task.editable, { 'index.js': one.files['index.js'], 'lib/utils.js': one.files['lib/utils.js'] }, 'the approved files, byte for byte');
    assert.equal(task.tests['test/parser-path.js'], one.files['test/parser-path.js']);
    const saves = RC_SAVES(task.editable['index.js'], task.editable['lib/utils.js']);
    let fingerprint = step.start.fingerprint;
    for (const [name, content] of Object.entries(saves)) fingerprint = (await codex.tool('spiralmesh_save_file', { job: code, path: name, content })).fingerprint;
    assert.equal((await codex.tool('spiralmesh_checkpoint', { job: code, fingerprint })).fingerprint, fingerprint);
    // The same session asking again with its live token gets the same step back with no new lease (design 1.4), and the
    // lease it holds keeps working: the finish below uses it.
    const again = await codex.tool('spiralmesh_take_step', { job: code });
    assert.deepEqual([again.step.id, again.step.number, Object.hasOwn(again.lease, 'token')], [step.step.id, 1, false]);
    const finish = await codex.tool('spiralmesh_finish', { job: code, fingerprint });
    assert.deepEqual([finish.status, finish.next], ['received', FINISH_NEXT]);
    v = await settled(a, one.id);
    assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
    // The checks and the review ran on the exact bytes Codex saved.
    assert.equal(v.candidates.at(-1).hash, fingerprint);
    assert.deepEqual([v.checkRuns.at(-1).candidateHash, v.checkRuns.at(-1).status], [fingerprint, 'passed']);
    const review = sent.filter(s => s.provider === 'anthropic').at(-1);
    assert.equal(reviewerInputs(review.payload).versionSha256, fingerprint);
    assert.equal(sent.some(s => s.provider === 'openai'), false, 'the API backup was not needed');
    const identity = v.reviews.at(-1).identity;
    assert.deepEqual([identity.authorKind, identity.authorCompany, identity.reviewerCompany], ['connector', 'openai', 'anthropic']);
    assert.equal(v.reviews.at(-1).countsAsIndependent, true);
    // The job closed, which revoked its binding: the connector file no longer lists it (design 2.4).
    seenFiles.push(await until(async () => { const f = await connectorFile(); return f && !f.jobs.some(entry => entry.job === code) ? f : null; },
      'the closed job to leave the connector file', 10_000));
    codexOut = codex.stdout();
  } finally { await codex.close(); }
  const receiptOne = await a.ok('GET', '/api/jobs/' + one.id + '/receipt');
  assert.equal((await verifyReceipt(receiptOne, await a.ok('GET', '/api/jobs/' + one.id + '/checkpoint'))).ok, true);
  assert.equal(JSON.stringify(receiptOne).includes('"leaseSha256"'), false, 'no lease hash in a receipt');

  // ---------- 2. Claude Code first with Codex as the backup, the interruption test on: Continue in Codex ----------
  const two = await connectorCard(a, w, { first: 'claude_code', backup: 'codex', interruption: true });
  // Agree and start would check Claude Code on this PC: the consent goes to the engine, and the managed lane is simulated.
  await a.app.engine.consent(a.sid, two.id, { cardDigest: two.card.digest, expectedRevision: a.app.engine.view(two.id).revision });
  await quiet(a.app.engine);
  const claudeSaved = { 'lib/utils.js': RC_SAVES(two.files['index.js'], two.files['lib/utils.js'])['lib/utils.js'] };
  const claudeAttempt = await claudeSavesOneFileAndIsStopped(a, two.id, two, claudeSaved);
  const captured = (await a.ok('GET', '/api/jobs/' + two.id + '/receipt')).events.find(e => e.type === 'terminal.files_captured' && e.data.attemptId === claudeAttempt);
  assert.equal(captured?.data.status, 'captured');
  v = await a.view(two.id);
  assert.equal(v.status, 'running', JSON.stringify(v.blocked));
  assert.equal(v.connectorRoute.codexStep?.number, 1, 'the step waits for Codex: Your work is saved. Continue in Codex.');
  const codeTwo = v.connectorRoute.jobCode;
  seenFiles.push(await until(async () => { const f = await connectorFile(); return f?.jobs?.some(entry => entry.job === codeTwo) ? f : null; },
    'the connector file with the second job', 10_000));
  // Through the flag form, on the same data folder.
  const flag = mcpClient(root, { dataDir });
  try {
    await flag.open();
    const step = await flag.tool('spiralmesh_take_step', { job: codeTwo });
    assert.equal(step.start.fingerprint, captured.data.hash, 'the step starts from the captured bytes');
    const task = await readTask(flag, codeTwo);
    assert.deepEqual(task.editable, { 'index.js': two.files['index.js'], 'lib/utils.js': claudeSaved['lib/utils.js'] }, 'Claude Code\'s saved bytes, byte for byte');
    const second = RC_SAVES(two.files['index.js'], two.files['lib/utils.js'])['index.js'];
    const saved = await flag.tool('spiralmesh_save_file', { job: codeTwo, path: 'index.js', content: second });
    const finish = await flag.tool('spiralmesh_finish', { job: codeTwo, fingerprint: saved.fingerprint });
    assert.equal(finish.status, 'received');
    v = await settled(a, two.id);
    assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
    assert.equal(v.candidates.at(-1).hash, saved.fingerprint);
    assert.equal(v.checkRuns.at(-1).candidateHash, saved.fingerprint);
    assert.equal(reviewerInputs(sent.filter(s => s.provider === 'anthropic').at(-1).payload).versionSha256, saved.fingerprint);
    codexOut += '\n' + flag.stdout();
  } finally { await flag.close(); }
  assert.equal((await verifyReceipt(await a.ok('GET', '/api/jobs/' + two.id + '/receipt'), await a.ok('GET', '/api/jobs/' + two.id + '/checkpoint'))).ok, true);
  assertNoSecrets(codexOut, seenFiles, a.app, [one.id, two.id]);

  // ---------- 5. Restart: the same files, no call, no event; the stopped marker meanwhile ----------
  const before = { one: await download(a, one.id, (await a.view(one.id)).candidates.at(-1).version),
    two: await download(a, two.id, (await a.view(two.id)).candidates.at(-1).version) };
  const usage = { one: (await a.view(one.id)).usage, two: (await a.view(two.id)).usage };
  const calls = sent.length;
  await a.app.close();
  const stopped = JSON.parse(await readFile(path.join(dataDir, 'connector', 'codex.json'), 'utf8'));
  assert.deepEqual(stopped, { version: 2, client: 'codex', stopped: true });
  const closed = mcpClient(root);
  try {
    await closed.open();
    const status = await closed.tool('spiralmesh_status', {});
    assert.deepEqual([status.app, status.jobs], ['not_running', []]);
    assert.equal(await closed.refused('spiralmesh_take_step', { job: code }), 'APP_NOT_RUNNING');
  } finally { await closed.close(); }
  a = await openApp(dataDir);
  const after = { one: await download(a, one.id, (await a.view(one.id)).candidates.at(-1).version),
    two: await download(a, two.id, (await a.view(two.id)).candidates.at(-1).version) };
  for (const job of ['one', 'two'])
    for (const kind of ['zip', 'receipt', 'checkpoint']) assert.deepEqual(after[job][kind], before[job][kind], job + ' ' + kind + ' after the restart');
  assert.deepEqual({ one: (await a.view(one.id)).usage, two: (await a.view(two.id)).usage }, usage, 'the counters are unchanged');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(sent.length, calls, 'no new provider call after the restart');
});

// ---------- 3 and 4: back to the OpenAI API, and Codex again with a late API hand-off ----------

// The OpenAI request continued from exactly the bytes Codex saved last (design 3.6): its snapshot is that save's fingerprint.
const lastOpenAI = sent => JSON.parse(sent.filter(s => s.provider === 'openai').at(-1).payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));

test('after a Codex stop, a lease that ran out or the person\'s button, the OpenAI API continues from Codex\'s last save', slow, async t => {
  const sent = providers(t);
  const { root, dataDir } = await packageCopy(t);
  let offset = 0;
  const a = await openApp(dataDir, () => Date.now() + offset);
  t.after(() => a.app.close().catch(() => {}));
  const w = await workers(a);
  for (const ending of ['usage_limit', 'lease', 'button']) {
    const job = await connectorCard(a, w);
    await a.ok('POST', '/api/jobs/' + job.id + '/consent', { cardDigest: job.card.digest, expectedRevision: (await a.view(job.id)).revision });
    const code = (await a.view(job.id)).connectorRoute.jobCode;
    const codex = mcpClient(root);
    let lastSave;
    try {
      await codex.open();
      await codex.tool('spiralmesh_take_step', { job: code });
      const task = await readTask(codex, code);
      lastSave = await codex.tool('spiralmesh_save_file', { job: code, path: 'lib/utils.js', content: RC_SAVES(task.editable['index.js'], task.editable['lib/utils.js'])['lib/utils.js'] });
      if (ending === 'usage_limit') assert.equal((await codex.tool('spiralmesh_report_stop', { job: code, reason: 'usage_limit' })).status, 'stopped');
      if (ending === 'lease') { offset += 21 * 60_000; await a.app.engine.connectorTick(); }
      // The button sends the step the page shows (ui/developer-ui.js connectorPanel).
      if (ending === 'button') await a.ok('POST', '/api/jobs/' + job.id + '/connector/stop', { attemptId: (await a.view(job.id)).connectorRoute.codexStep.attemptId, then: 'api' });
      // The stopped step can never write again (the receipt's CONNECTOR_WRITE rule checks the same below). A check run of
      // the successor may hold the job, so the refusal can also be JOB_BUSY: nothing is written either way.
      assert.match(await codex.refused('spiralmesh_save_file', { job: code, path: 'index.js', content: 'module.exports = 1\n' }), /^(?:LEASE_FENCED|LEASE_EXPIRED|JOB_BUSY)$/);
    } finally { await codex.close(); }
    const v = await settled(a, job.id);
    assert.equal(v.status, 'complete', ending + ': ' + JSON.stringify(v.blocked));
    assert.equal(lastOpenAI(sent).snapshotSha256, lastSave.fingerprint, ending + ': the API continued from Codex\'s last save');
    assert.equal((await verifyReceipt(await a.ok('GET', '/api/jobs/' + job.id + '/receipt'), await a.ok('GET', '/api/jobs/' + job.id + '/checkpoint'))).ok, true, ending);
  }
});

test('Codex again starts from the first step\'s last save, and a late API hand-off continues from it too', slow, async t => {
  const sent = providers(t);
  const { root, dataDir } = await packageCopy(t);
  const a = await openApp(dataDir);
  t.after(() => a.app.close().catch(() => {}));
  const w = await workers(a);
  const job = await connectorCard(a, w, { backup: 'none', alternate: true });
  await a.ok('POST', '/api/jobs/' + job.id + '/consent', { cardDigest: job.card.digest, expectedRevision: (await a.view(job.id)).revision });
  const code = (await a.view(job.id)).connectorRoute.jobCode;
  let first;
  const one = mcpClient(root);
  try {
    await one.open();
    await one.tool('spiralmesh_take_step', { job: code });
    const task = await readTask(one, code);
    first = await one.tool('spiralmesh_save_file', { job: code, path: 'lib/utils.js', content: RC_SAVES(task.editable['index.js'], task.editable['lib/utils.js'])['lib/utils.js'] });
    await one.tool('spiralmesh_report_stop', { job: code, reason: 'usage_limit' });
  } finally { await one.close(); }
  // No approved backup: the step is offered to Codex again, from the saved files.
  const v = await a.view(job.id);
  assert.deepEqual([v.status, v.connectorRoute.codexStep?.number], ['running', 2]);
  const two = mcpClient(root);
  try {
    await two.open();
    const step = await two.tool('spiralmesh_take_step', { job: code });
    assert.equal(step.start.fingerprint, first.fingerprint, 'the second step starts from the first step\'s last save');
    await a.ok('POST', '/api/jobs/' + job.id + '/connector/stop', { attemptId: (await a.view(job.id)).connectorRoute.codexStep.attemptId, then: 'api' });
  } finally { await two.close(); }
  const done = await settled(a, job.id);
  assert.equal(done.status, 'complete', JSON.stringify(done.blocked));
  assert.equal(lastOpenAI(sent).snapshotSha256, first.fingerprint, 'the API continued from the first step\'s last save');
  assert.equal((await verifyReceipt(await a.ok('GET', '/api/jobs/' + job.id + '/receipt'), await a.ok('GET', '/api/jobs/' + job.id + '/checkpoint'))).ok, true);
});

// ---------- the step-limit hand-off (the lead rule of 2026-12-05) ----------

// On a card whose OpenAI API is the alternate, once the Codex steps are used the job holds; the paused job's Let the API backup
// continue instead hands it to the API through the owner route, naming the hold. Codex's ticket reaches no owner route, and
// after the hand-off Codex's connector can take no step and write nothing.
test('at the end of the Codex steps, the paused job\'s Let the API backup continue instead hands the job to the API through the owner route only', slow, async t => {
  const sent = providers(t);
  const { root, dataDir } = await packageCopy(t);
  const a = await openApp(dataDir);
  t.after(() => a.app.close().catch(() => {}));
  const w = await workers(a);
  const job = await connectorCard(a, w, { backup: 'none', alternate: true, steps: 1 });
  await a.ok('POST', '/api/jobs/' + job.id + '/consent', { cardDigest: job.card.digest, expectedRevision: (await a.view(job.id)).revision });
  const code = (await a.view(job.id)).connectorRoute.jobCode;
  const ticket = JSON.parse(await readFile(path.join(dataDir, 'connector', 'codex.json'), 'utf8')).jobs[0].ticket;
  let saved;
  const codex = mcpClient(root);
  try {
    await codex.open();
    await codex.tool('spiralmesh_take_step', { job: code });
    const task = await readTask(codex, code);
    saved = await codex.tool('spiralmesh_save_file', { job: code, path: 'lib/utils.js', content: RC_SAVES(task.editable['index.js'], task.editable['lib/utils.js'])['lib/utils.js'] });
    assert.equal((await codex.tool('spiralmesh_report_stop', { job: code, reason: 'usage_limit' })).status, 'stopped');
    const held = await a.view(job.id);
    assert.deepEqual([held.status, held.blocked?.reason, held.connectorRoute.codexStep], ['paused', 'connector_step_limit', null]);
    // Codex's ticket in place of the launch link's cookie reaches no owner route.
    const withTicket = await fetch(a.url + 'api/jobs/' + job.id + '/connector/stop', { method: 'POST',
      headers: { authorization: 'Bearer ' + ticket, 'content-type': 'application/json' }, body: JSON.stringify({ attemptId: held.blocked.attemptId, then: 'api' }) });
    assert.deepEqual([withTicket.status, (await withTicket.json()).error], [401, 'NOT_A_PERSON']);
    assert.equal((await a.view(job.id)).revision, held.revision, 'nothing changed');
    // The person's button on the paused job names the hold it saw.
    await a.ok('POST', '/api/jobs/' + job.id + '/connector/stop', { attemptId: held.blocked.attemptId, then: 'api' });
    assert.match(await codex.refused('spiralmesh_take_step', { job: code }), /^(?:NO_WAITING_STEP|JOB_NOT_RUNNING|JOB_BUSY)$/);
    assert.match(await codex.refused('spiralmesh_save_file', { job: code, path: 'index.js', content: 'module.exports = 1\n' }), /^(?:LEASE_FENCED|JOB_NOT_RUNNING|JOB_BUSY)$/);
  } finally { await codex.close(); }
  const done = await settled(a, job.id);
  assert.equal(done.status, 'complete', JSON.stringify(done.blocked));
  assert.equal(lastOpenAI(sent).snapshotSha256, saved.fingerprint, 'the API continued from Codex\'s last save');
  const receipt = await a.ok('GET', '/api/jobs/' + job.id + '/receipt');
  assert.equal(receipt.events.filter(e => e.type === 'connector.api_after_limit').length, 1);
  assert.equal((await verifyReceipt(receipt, await a.ok('GET', '/api/jobs/' + job.id + '/checkpoint'))).ok, true);
});
