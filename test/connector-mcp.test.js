// beta.10 connector build, builder A (DESIGN-CONNECTOR-001-r2 7.7): the connector process, bin/terminal-mcp.mjs and its two
// entry scripts, driven by a scripted JSON-RPC client through real stdio children, against a stand-in for the app that follows
// the contract exactly (the routes and bodies of design 1.8, the file of 2.3, the refusal codes of 1.7 with their HTTP
// status). Offline: no real client, no provider, no network beyond the loopback address. Every connector this file starts
// is checked afterwards: no line it wrote holds a ticket, an install token, a lease token or a session id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DATA_LINE, ERRORS, FINISH_NEXT, FORMATS, INSTRUCTIONS, LIMITS, NOTES_LINE, PROTOCOL_VERSIONS, READER_INSTRUCTION, SERVER_INFO,
  SESSION_HEADER, STATUS_END, TOOLS, fileEndMarker, partEndMarker, refusalText, sentence } from '../src/connector-protocol.js';
import { callQueue, connectionOf, schemaProblem } from '../bin/terminal-mcp.mjs';
import { connectorRoundTrip } from './connector-roundtrip.mjs';

const script = fileURLToPath(new URL('../bin/terminal-mcp.mjs', import.meta.url));
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const MODERN = PROTOCOL_VERSIONS.modern;
const hex = bytes => randomBytes(bytes).toString('hex');
const sha = text => createHash('sha256').update(text).digest('hex');
const CODE = 'K7QM42';
const LATER = '2030-01-01T00:00:00.000Z';
const meta = clientInfo => ({ 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {},
  ...(clientInfo && { 'io.modelcontextprotocol/clientInfo': clientInfo }) });
const textOf = result => result.content[0].text;
// An answer that is missing, late, malformed or too large: SPIRALMESH refused nothing, so the model reads that the call was not
// confirmed (review finding 22), under the code the contract has for it until a later revision.
const UNCONFIRMED = 'SPIRALMESH did not confirm this call (APP_NOT_RUNNING). ';
const UNKNOWN = /^SPIRALMESH did not confirm this call \(APP_NOT_RUNNING\)\. SPIRALMESH (?:did not answer in the form|answered in a form) this connector (?:accepts|does not accept)/;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, what, ms = 5000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('Timed out waiting for ' + what);
    await sleep(10);
  }
}
function refused(result, code, detail) {
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.equal(result.structuredContent, undefined);
  assert.equal(textOf(result), refusalText(code, detail));
}
function notConfirmed(result, detail) {
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.equal(result.structuredContent, undefined);
  assert.equal(textOf(result), UNCONFIRMED + detail);
}
// A refusal as the app sends it: the code's own HTTP status and { error, detail }.
const refuseWith = (code, detail) => [ERRORS[code].http, { error: code, ...(detail !== undefined && { detail }) }];

// ---------- the stand-in app ----------

const FILES = { 'index.js': 'export const sum = (a, b) => a - b;\n', 'lib/util.js': 'export const twice = x => x * 2;\n' };
const TESTS = { 'test/sum.test.js': 'import assert from \'node:assert\';\nimport { sum } from \'../index.js\';\nassert.equal(sum(2, 3), 5);\n' };
const fingerprintOf = files => sha(JSON.stringify(Object.keys(files).sort().map(path => [path, files[path]])));
const fileItem = (path, text, role = 'editable') => ({ kind: 'file', path, role, sha256: sha(text), totalChars: text.length, sliceStart: 0,
  sliceEnd: text.length, text, end: fileEndMarker(path, 0, text.length, text.length) });
const STEP = { id: 'att-0007', action: 'build', number: 1, of: 3 };
const jobStatus = (code, held = false) => ({
  job: code, state: 'waiting_for_codex', sentence: sentence(code),
  whoMayChange: { now: 'Codex in the person\'s own app, once it takes the waiting step', step: STEP, epoch: 0, lease: null, heldByThisSession: held },
  limitsLeft: { codexSteps: 2, apiCalls: 6, apiDollars: '1.5000', repairRounds: 1, minutes: 239 },
  unfinished: { request: 'Make sum add its two inputs.', examples: [], failingChecks: [], openFindings: [], next: 'build', holdReason: null },
  rules: ['Only the person approves, in the SPIRALMESH window.'], notes: { line: NOTES_LINE, items: [], notesOmitted: 0 },
});
function taskPart(code, part, reader) {
  const items = part === 1
    ? [{ kind: 'header', request: 'Make sum add its two inputs.', examples: ['sum(2, 3) is 5'], requirementRevision: 1,
      snapshotSha256: fingerprintOf(FILES), from: 'approved files', checksStatus: 'failed' },
    { kind: 'check', command: 'node test/sum.test.js', status: 'failed', exitCode: 1, detail: 'sum(2, 3) gave -1', output: '' },
    fileItem('index.js', FILES['index.js'])]
    : [fileItem('lib/util.js', FILES['lib/util.js']), fileItem('test/sum.test.js', TESTS['test/sum.test.js'], 'protected test')];
  return { format: FORMATS.task, job: code, view: reader ? 'reader' : 'step', part, parts: 2, inputsDigest: sha('inputs of ' + code),
    step: reader ? null : STEP, heldDraft: false, instruction: reader ? READER_INSTRUCTION : 'Make the requested change in the editable files only.',
    dataLine: DATA_LINE, items, partEnd: partEndMarker(part, 2) };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'spiralmesh-connector-test-'));
  await mkdir(join(root, 'connector'));
  const installs = new Map();   // install token -> client
  const everyInstall = [];      // every install token ever issued, for the stdout check
  const bindings = new Map();   // job ticket -> { client, code }
  const issued = { codex: null, claude: null };
  const jobs = new Map();       // client:code -> { lease, session, files, saves, finished, notes }
  const leaseTokens = [];
  const sessions = new Set();
  const requests = [];
  let override = null;
  const refuse = (code, detail) => [ERRORS[code].http, { error: code, ...(detail && { detail }) }];

  function app(entry) {
    const { route, token, session, body } = entry;
    if (route === 'hello') return installs.has(token) ? [200, { ok: true }] : refuse('BINDING_UNKNOWN');
    const binding = bindings.get(token);
    if (!binding) return refuse('BINDING_UNKNOWN');
    const { client, code } = binding;
    const key = client + ':' + code;
    if (!jobs.has(key)) jobs.set(key, { lease: null, session: null, files: { ...FILES }, saves: 0, finished: null, notes: 0 });
    const job = jobs.get(key);
    const held = typeof body.lease === 'string' && body.lease === job.lease && session === job.session;
    if (route === 'status') return [200, { format: FORMATS.status, app: 'running', client, jobs: [jobStatus(code, held)], end: STATUS_END }];
    if (route === 'add-note') {
      job.notes++;
      return [200, { format: FORMATS.note, job: code, noteId: 'note-' + job.notes, sha256: sha(body.text), notesUsed: job.notes, notesMax: 20,
        yoursUsed: job.notes, yoursMax: 10, duplicate: false }];
    }
    if (route === 'read-task' && client === 'claude') {
      return body.part >= 1 && body.part <= 2 ? [200, taskPart(code, body.part, true)] : refuse('PART_OUT_OF_RANGE');
    }
    if (client !== 'codex') return refuse('SCOPE_NOT_ALLOWED');
    if (route === 'take-step') {
      if (job.lease && !held && session !== job.session) return refuse('STEP_TAKEN', 'Another session of this app holds the step until 13:41.');
      if (!held) {
        job.lease = hex(32);
        job.session = session;
        leaseTokens.push(job.lease);
      }
      // The same session presenting its live token gets the same step back with no token, as the engine answers (design 1.4).
      return [200, { format: FORMATS.step, job: code, step: STEP,
        lease: { ...(held ? {} : { token: job.lease }), expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
        start: { fingerprint: fingerprintOf(FILES), from: 'approved files' }, approval: { grant: 1, cardFingerprint: '9f2c41aa07be' },
        deadline: LATER, next: 'Read every part of the task, then save each changed editable file whole.' }];
    }
    if (!held) return refuse(job.lease ? 'LEASE_FENCED' : 'NO_LEASE_HERE');
    if (route === 'read-task') return body.part >= 1 && body.part <= 2 ? [200, taskPart(code, body.part, false)] : refuse('PART_OUT_OF_RANGE');
    if (job.finished && route !== 'finish') return refuse('ALREADY_FINISHED');
    if (route === 'save-file') {
      if (!Object.hasOwn(FILES, body.path)) return refuse('PATH_NOT_EDITABLE');
      job.files[body.path] = body.content;
      job.saves++;
      return [200, { format: FORMATS.save, job: code, path: body.path, sha256: sha(body.content), fingerprint: fingerprintOf(job.files),
        saves: { used: job.saves, max: 64 }, lease: { expiresAt: LATER } }];
    }
    const fingerprint = fingerprintOf(job.files);
    if (route === 'checkpoint') {
      if (body.fingerprint !== undefined && body.fingerprint !== fingerprint) return refuse('FINGERPRINT_MISMATCH');
      return [200, { format: FORMATS.checkpoint, job: code, fingerprint, renewed: true, lease: { expiresAt: LATER }, deadline: LATER,
        limitsLeft: { codexSteps: 2 } }];
    }
    if (route === 'report-stop') {
      return [200, { format: FORMATS.stop, job: code, savedFingerprint: fingerprint, next: 'The next approved AI continues from the saved files.',
        status: 'stopped' }];
    }
    if (route === 'finish') {
      if (body.fingerprint !== fingerprint) return refuse('FINGERPRINT_MISMATCH');
      const again = job.finished === fingerprint;
      job.finished = fingerprint;
      return [200, { format: FORMATS.finish, job: code, fingerprint, status: again ? 'already_received' : 'received', next: FINISH_NEXT }];
    }
    return [404, { error: 'NOT_FOUND' }];
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = JSON.parse(text); } catch { /* recorded as null */ }
    const entry = {
      route: req.url.startsWith('/api/connector/') ? req.url.slice('/api/connector/'.length) : req.url, method: req.method,
      token: /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1] ?? null, session: req.headers[SESSION_HEADER],
      contentType: req.headers['content-type'], origin: req.headers.origin, host: req.headers.host, body,
      aborted: new Promise(resolve => res.on('close', () => resolve(!res.writableFinished))),
    };
    if (typeof entry.session === 'string') sessions.add(entry.session);
    requests.push(entry);
    let answer = override ? await override(entry) : undefined;
    if (answer === undefined) {
      answer = req.method !== 'POST' || entry.contentType !== 'application/json' || !/^[0-9a-f]{32}$/.test(entry.session ?? '') ||
        !entry.token || body === null || typeof body !== 'object' || Array.isArray(body) ? refuse('BAD_INPUT') : app(entry);
    }
    if (res.destroyed) return;
    if (answer.raw) {
      const [status, headers, raw] = answer.raw;
      res.writeHead(status, headers);
      res.end(raw);
    } else {
      res.writeHead(answer[0], { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer[1]));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  // Tokens for one client: an install token and a ticket for each job code, known to the stand-in.
  function issue(client, codes = [CODE]) {
    if (issued[client]) installs.delete(issued[client].install);
    const install = hex(32);
    installs.set(install, client);
    everyInstall.push(install);
    const tickets = Object.fromEntries(codes.map(code => [code, hex(32)]));
    for (const [code, ticket] of Object.entries(tickets)) bindings.set(ticket, { client, code });
    issued[client] = { install, tickets };
    return issued[client];
  }
  const running = (client = 'codex', changes = {}) => ({ version: 2, origin, client, install: issued[client].install,
    jobs: Object.entries(issued[client].tickets).map(([job, ticket]) => ({ job, ticket, expiresAt: LATER })), ...changes });
  const write = (client, value, dir = root) => writeFile(join(dir, 'connector', client + '.json'), typeof value === 'string' ? value : JSON.stringify(value));
  issue('codex');
  issue('claude');
  await write('codex', running('codex'));
  await write('claude', running('claude'));

  const children = [];
  function launch({ client = 'codex', args, cwd = root, expectExit = 0 } = {}) {
    const child = spawn(process.execPath, args ?? [script, '--client', client, '--data-dir', root], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exit = once(child, 'exit').then(([code]) => code);
    const stdout = [];
    const replies = new Map();
    const waiters = new Map();
    createInterface({ input: child.stdout }).on('line', line => {
      stdout.push(line);
      const msg = JSON.parse(line);
      const key = msg.id ?? null;
      if (waiters.has(key)) {
        waiters.get(key)(msg);
        waiters.delete(key);
      } else replies.set(key, msg);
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
    const has = key => replies.has(key);
    const rpc = (method, params) => reply(send(method, params));
    const notify = (method, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    const init = async (name = client === 'codex' ? 'codex-mcp-client' : 'claude-code', protocolVersion = '2025-11-25', version = '1.0.0') => {
      const response = await rpc('initialize', { protocolVersion, capabilities: {}, clientInfo: { name, version } });
      notify('notifications/initialized');
      return response.result;
    };
    const call = async (name, args = {}, extra = {}) => (await rpc('tools/call', { name, arguments: args, ...extra })).result;
    const c = { child, client, stdout, stderr: () => stderr, exit, expectExit, send, reply, has, rpc, notify, init, call };
    children.push(c);
    return c;
  }

  // The stand-in and the temporary folder always go, even when a connector misbehaves; then every problem is reported.
  t.after(async () => {
    override = null;
    const problems = [];
    try {
      for (const c of children) {
        c.child.stdin.end();
        const timer = setTimeout(() => c.child.kill(), 5000);
        const code = await c.exit;
        clearTimeout(timer);
        if (code !== c.expectExit) problems.push('a connector exited with ' + code + ', not ' + c.expectExit);
        else if (c.expectExit === 0 && c.stderr() !== '') problems.push('a connector wrote to stderr');
      }
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      const target = await realpath(root);
      if (dirname(target) === await realpath(tmpdir()) && /^spiralmesh-connector-test-/.test(basename(target))) await rm(target, { recursive: true, force: true });
      else problems.push('the temporary folder is not where it was made');
    }
    const secrets = [...everyInstall, ...bindings.keys(), ...leaseTokens, ...sessions];
    if (secrets.length < 4) problems.push('too few secrets to check');
    for (const c of children) {
      const out = c.stdout.join('\n').toLowerCase();
      if (secrets.some(secret => out.includes(secret.toLowerCase()))) problems.push('a connector wrote a secret to stdout');
    }
    assert.deepEqual(problems, []);
  });

  return { root, origin, requests, leaseTokens, sessions, issued, jobs, issue, running, write, launch,
    respond: fn => { override = fn; }, calls: route => requests.filter(r => r.route === route) };
}

// ---------- the tests ----------

test('both eras: tools/list serves TOOLS, and initialize and discover carry INSTRUCTIONS byte for byte', async t => {
  const f = await fixture(t);
  const legacy = f.launch();
  const init = await legacy.init();
  assert.deepEqual(init, { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'spiralmesh', version: '2.0.0' },
    instructions: INSTRUCTIONS });
  assert.deepEqual(init.serverInfo, { ...SERVER_INFO });
  // Codex asks servers to keep the first 512 characters self-contained: the opening and rules 1 to 4 are there whole.
  for (const line of init.instructions.split('\n').slice(0, 5)) assert.ok(init.instructions.slice(0, 512).includes(line), line);
  assert.deepEqual((await legacy.rpc('tools/list')).result, { tools: JSON.parse(JSON.stringify(TOOLS)) });
  for (const version of ['2025-06-18', '2024-11-05', '1999-01-01']) {
    const other = f.launch();
    assert.equal((await other.init('codex-mcp-client', version)).protocolVersion, version === '1999-01-01' ? '2025-11-25' : version);
  }
  const modern = f.launch();
  const discovered = await modern.rpc('server/discover', { _meta: meta({ name: 'codex-mcp-client', version: '1' }) });
  assert.deepEqual(discovered.result, { resultType: 'complete', supportedVersions: [MODERN, ...PROTOCOL_VERSIONS.legacy],
    capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'spiralmesh', version: '2.0.0' } },
    instructions: INSTRUCTIONS, ttlMs: 0, cacheScope: 'private' });
  assert.equal(discovered.result.instructions, init.instructions);
  const listed = await modern.rpc('tools/list', { _meta: meta() });
  assert.deepEqual(listed.result, { resultType: 'complete', tools: JSON.parse(JSON.stringify(TOOLS)), ttlMs: 0, cacheScope: 'private' });
  const unsupported = await modern.rpc('server/discover', { _meta: { ...meta(), 'io.modelcontextprotocol/protocolVersion': '2999-01-01' } });
  assert.deepEqual(unsupported.error, { code: -32022, message: 'Unsupported protocol version',
    data: { requested: '2999-01-01', supported: [MODERN, ...PROTOCOL_VERSIONS.legacy] } });
});

test('a build step: the lease token never reaches the model, stays in memory and is sent again with every write', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const status = await c.call('spiralmesh_status', { job: CODE });
  assert.equal(status.isError, false);
  assert.deepEqual(JSON.parse(textOf(status)), status.structuredContent);
  assert.equal(status.structuredContent.jobs[0].sentence, sentence(CODE));
  // A job code in lower case is the same job.
  const step = await c.call('spiralmesh_take_step', { job: CODE.toLowerCase(), reportedModel: 'gpt-5.5-codex' });
  assert.equal(step.isError, false, textOf(step));
  const token = f.leaseTokens[0];
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(step.structuredContent.lease, { expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 });
  assert.equal(textOf(step).includes(token), false);
  assert.deepEqual(f.calls('take-step')[0].body, { reportedModel: 'gpt-5.5-codex' });
  for (const part of [1, 2]) {
    const read = await c.call('spiralmesh_read_task', { job: CODE, part });
    assert.equal(read.structuredContent.partEnd, partEndMarker(part, 2));
  }
  assert.deepEqual(f.calls('read-task').map(r => r.body), [{ lease: token, part: 1 }, { lease: token, part: 2 }]);
  const content = 'export const sum = (a, b) => a + b;\n';
  const saved = await c.call('spiralmesh_save_file', { job: CODE, path: 'index.js', content });
  assert.equal(saved.isError, false, textOf(saved));
  assert.deepEqual(f.calls('save-file')[0].body, { lease: token, path: 'index.js', content });
  const fingerprint = saved.structuredContent.fingerprint;
  const checked = await c.call('spiralmesh_checkpoint', { job: CODE, fingerprint });
  assert.equal(checked.structuredContent.renewed, true);
  assert.deepEqual(f.calls('checkpoint')[0].body, { lease: token, fingerprint });
  // The same session asking again with its live token gets the same step back with no token, as the engine answers (design
  // 1.4); the connector keeps the token it holds and sends it with every later call.
  const again = await c.call('spiralmesh_take_step', { job: CODE });
  assert.equal(again.isError, false, textOf(again));
  assert.deepEqual(again.structuredContent.lease, { expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 });
  assert.deepEqual(f.calls('take-step')[1].body, { lease: token });
  assert.equal(f.leaseTokens.length, 1);
  // An app that sends the same live token back is accepted too, and the token stays the one this process holds.
  f.respond(entry => entry.route === 'take-step' ? [200, { format: FORMATS.step, job: CODE, step: STEP,
    lease: { token, expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
    start: { fingerprint: fingerprintOf(FILES), from: 'approved files' }, approval: { grant: 1, cardFingerprint: '9f2c41aa07be' },
    deadline: LATER, next: 'Read every part of the task, then save each changed editable file whole.' }] : undefined);
  const echoed = await c.call('spiralmesh_take_step', { job: CODE });
  assert.equal(echoed.isError, false, textOf(echoed));
  assert.equal(textOf(echoed).includes(token), false);
  assert.deepEqual(f.calls('take-step')[2].body, { lease: token });
  f.respond(null);
  const held = await c.call('spiralmesh_status', { job: CODE });
  assert.equal(held.structuredContent.jobs[0].whoMayChange.heldByThisSession, true);
  assert.deepEqual(f.calls('status')[1].body, { lease: token });
  const finished = await c.call('spiralmesh_finish', { job: CODE, fingerprint });
  assert.deepEqual(finished.structuredContent, { format: FORMATS.finish, job: CODE, fingerprint, status: 'received', next: FINISH_NEXT });
  assert.deepEqual(f.calls('finish')[0].body, { lease: token, fingerprint });
  const note = await c.call('spiralmesh_add_note', { job: CODE, text: 'The sum now adds.' });
  assert.equal(note.structuredContent.notesUsed, 1);
  assert.deepEqual(f.calls('add-note')[0].body, { text: 'The sum now adds.' });
  const stop = await c.call('spiralmesh_report_stop', { job: CODE, reason: 'needs_person', detail: 'Done; please look.' });
  refused(stop, 'ALREADY_FINISHED');
  assert.deepEqual(f.calls('report-stop')[0].body, { lease: token, reason: 'needs_person', detail: 'Done; please look.' });
  // Every call: POST to the loopback route, JSON, this job's ticket (the install token for hello only), no Origin header.
  const ticket = f.issued.codex.tickets[CODE];
  for (const r of f.requests) {
    assert.equal(r.method, 'POST');
    assert.equal(r.contentType, 'application/json');
    assert.equal(r.origin, undefined);
    assert.equal(r.host, f.origin.slice('http://'.length));
    assert.equal(r.token, r.route === 'hello' ? f.issued.codex.install : ticket, r.route);
  }
});

test('the session id is on every loopback call, hello included, the same within a process, new in the next, never on stdout', async t => {
  const f = await fixture(t);
  const first = f.launch();
  await first.init();
  await first.call('spiralmesh_status', { job: CODE });
  await first.call('spiralmesh_take_step', { job: CODE });
  await waitFor(() => f.calls('hello').length === 1, 'the hello');
  const sessions = new Set(f.requests.map(r => r.session));
  assert.equal(sessions.size, 1);
  const [session] = sessions;
  assert.match(session, /^[0-9a-f]{32}$/);
  const second = f.launch();
  await second.init();
  await second.call('spiralmesh_status', { job: CODE });
  const next = new Set(f.requests.map(r => r.session));
  assert.equal(next.size, 2);
  // A second session cannot take a step another session holds: the app's refusal reaches the model as its code and detail.
  refused(await second.call('spiralmesh_take_step', { job: CODE }), 'STEP_TAKEN', 'Another session of this app holds the step until 13:41.');
});

test('hello: once per app start, with the install token, the reported name and version cut to 64 and 32 characters', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init('codex-' + 'n'.repeat(80), '2025-06-18', 'v'.repeat(40));
  await waitFor(() => f.calls('hello').length === 1, 'the hello');
  await c.rpc('tools/list');
  await c.call('spiralmesh_status', { job: CODE });
  await sleep(100);
  assert.equal(f.calls('hello').length, 1);
  const [hello] = f.calls('hello');
  assert.equal(hello.token, f.issued.codex.install);
  assert.deepEqual(hello.body, { client: 'codex', clientName: ('codex-' + 'n'.repeat(80)).slice(0, 64), clientVersion: 'v'.repeat(32),
    protocolVersion: '2025-06-18', mismatch: false });
  // The app restarted: every token rotated. The next request says hello again, with the new install token.
  f.issue('codex');
  await f.write('codex', f.running('codex'));
  await untilHellos(c, 2);
  assert.equal(f.calls('hello')[1].token, f.issued.codex.install);
  // Modern era: the name comes from the request's io.modelcontextprotocol/clientInfo (MCP draft, the reserved _meta keys).
  const modern = f.launch();
  await modern.rpc('server/discover', { _meta: meta({ name: 'codex-mcp-client', version: '0.150.0' }) });
  await waitFor(() => f.calls('hello').length === 3, 'the modern hello');
  assert.deepEqual(f.calls('hello')[2].body, { client: 'codex', clientName: 'codex-mcp-client', clientVersion: '0.150.0',
    protocolVersion: MODERN, mismatch: false });
  // A cut never splits a character, and a hello the app could not take is tried again at the next request.
  let refuseNext = true;
  f.respond(entry => {
    if (entry.route !== 'hello' || !refuseNext) return undefined;
    refuseNext = false;
    return [503, { error: 'STARTING' }];
  });
  const late = f.launch();
  await late.init('a'.repeat(63) + String.fromCodePoint(0x1F600));
  await waitFor(() => f.calls('hello').length === 4, 'the refused hello');
  await untilHellos(late, 5);
  assert.equal(f.calls('hello')[4].body.clientName, 'a'.repeat(63));
  assert.equal(f.calls('hello')[4].token, f.issued.codex.install);
  // Requests while a hello is under way add none, and once one is delivered none follows until the next app start.
  for (let i = 0; i < 5; i++) await late.rpc('tools/list');
  await sleep(100);
  assert.equal(f.calls('hello').length, 5);

  // A request starts a hello only when none is under way, so the test asks until the app has heard the next one.
  async function untilHellos(c, count) {
    for (let i = 0; i < 100 && f.calls('hello').length < count; i++) {
      await c.rpc('tools/list');
      await sleep(20);
    }
    assert.equal(f.calls('hello').length, count);
  }
});

test('CLIENT_MISMATCH in both eras: a Claude Code name on the Codex entry, a Codex name on the Claude Code entry', async t => {
  const f = await fixture(t);
  const codexEntry = f.launch({ client: 'codex' });
  await codexEntry.init('claude-code');
  assert.deepEqual((await codexEntry.rpc('tools/list')).result.tools.map(tool => tool.name), TOOLS.map(tool => tool.name));
  refused(await codexEntry.call('spiralmesh_status', { job: CODE }), 'CLIENT_MISMATCH');
  refused(await codexEntry.call('spiralmesh_take_step', { job: CODE }), 'CLIENT_MISMATCH');
  await waitFor(() => f.calls('hello').length === 1, 'the hello');
  assert.equal(f.calls('hello')[0].body.mismatch, true);
  assert.equal(f.calls('hello')[0].body.clientName, 'claude-code');
  const claudeEntry = f.launch({ client: 'claude' });
  const codexName = { name: 'codex-mcp-client', version: '0.150.0' };
  assert.equal((await claudeEntry.rpc('tools/list', { _meta: meta(codexName) })).result.tools.length, 8);
  refused((await claudeEntry.rpc('tools/call', { name: 'spiralmesh_status', arguments: { job: CODE }, _meta: meta(codexName) })).result,
    'CLIENT_MISMATCH');
  // A first request that is itself the call is refused too.
  const direct = f.launch({ client: 'claude' });
  refused((await direct.rpc('tools/call', { name: 'spiralmesh_status', arguments: {}, _meta: meta({ name: 'ChatGPT', version: '1' }) })).result,
    'CLIENT_MISMATCH');
  await waitFor(() => f.calls('hello').length === 3, 'the hellos');
  assert.deepEqual(f.calls('status'), []);
  // An unknown name, and a name of the entry's own family, are no mismatch.
  const unknown = f.launch({ client: 'codex' });
  await unknown.init('cursor');
  assert.equal((await unknown.call('spiralmesh_status', { job: CODE })).isError, false);
  const own = f.launch({ client: 'claude' });
  const result = (await own.rpc('tools/call', { name: 'spiralmesh_status', arguments: { job: CODE },
    _meta: meta({ name: 'claude-code', version: '2.1.332' }) })).result;
  assert.equal(result.isError, false, textOf(result));
  assert.equal(result.resultType, 'complete');
});

test('one call at a time: four wait in arrival order, the next gets BUSY, a cancelled waiting call gets no answer, a cancelled running call is aborted', async t => {
  const f = await fixture(t);
  const codes = ['AAAAAA', 'BBBBBB', 'CCCCCC', 'DDDDDD', 'EEEEEE', 'FFFFFF'];
  f.issue('codex', codes);
  await f.write('codex', f.running('codex'));
  const codeOfTicket = ticket => Object.entries(f.issued.codex.tickets).find(([, value]) => value === ticket)?.[0];
  const holds = new Map(codes.slice(0, 2).map(code => [code, Promise.withResolvers()]));
  f.respond(entry => entry.route === 'status' && holds.has(codeOfTicket(entry.token)) ? holds.get(codeOfTicket(entry.token)).promise : undefined);
  const c = f.launch();
  await c.init();
  const ids = codes.map(code => c.send('tools/call', { name: 'spiralmesh_status', arguments: { job: code } }));
  // The sixth call finds one running and four waiting.
  refused((await c.reply(ids[5])).result, 'BUSY');
  await waitFor(() => f.calls('status').length === 1, 'the first call');
  assert.deepEqual((await c.rpc('ping')).result, {});
  c.notify('notifications/cancelled', { requestId: ids[2], reason: 'The person moved on.' });
  holds.get('AAAAAA').resolve(undefined);
  assert.equal((await c.reply(ids[0])).result.isError, false);
  await waitFor(() => f.calls('status').length === 2, 'the second call');
  const second = f.calls('status')[1];
  c.notify('notifications/cancelled', { requestId: ids[1] });
  assert.equal(await second.aborted, true);
  for (const id of [ids[3], ids[4]]) assert.equal((await c.reply(id)).result.isError, false);
  assert.deepEqual(f.calls('status').map(r => codeOfTicket(r.token)), ['AAAAAA', 'BBBBBB', 'DDDDDD', 'EEEEEE']);
  assert.deepEqual((await c.rpc('ping')).result, {});
  assert.equal(c.has(ids[1]) || c.has(ids[2]), false);
  holds.get('BBBBBB').resolve(undefined);
});

test('callQueue: a waiting call gives up after its limit with BUSY, and the queue goes on in order', async () => {
  const queue = callQueue({ waiting: 2, waitMs: 60 });
  const gate = Promise.withResolvers();
  const order = [];
  const run = (name, wait) => async signal => { order.push(name); if (wait) await wait; return name + (signal.aborted ? ' aborted' : ''); };
  const first = queue.add(1, run('first', gate.promise));
  const second = queue.add(2, run('second'));
  const third = queue.add(3, run('third'));
  assert.deepEqual(await queue.add(4, run('fourth')), { busy: 'full' });
  assert.deepEqual(queue.counts(), { running: 1, waiting: 2 });
  assert.equal(queue.cancel(3), true);
  assert.deepEqual(await third, { cancelled: true });
  assert.deepEqual(queue.counts(), { running: 1, waiting: 1 });
  assert.deepEqual(await second, { busy: 'waited' });
  assert.deepEqual(queue.counts(), { running: 1, waiting: 0 });
  gate.resolve();
  assert.deepEqual(await first, { value: 'first' });
  assert.deepEqual(await queue.add(5, run('fifth')), { value: 'fifth' });
  assert.deepEqual(order, ['first', 'fifth']);
  assert.equal(queue.cancel(99), false);
  // A call frees its slot on the turn after it ends.
  const turn = () => new Promise(resolve => setImmediate(resolve));
  await turn();
  assert.deepEqual(queue.counts(), { running: 0, waiting: 0 });
  // A running call is aborted; the next one then runs.
  const held = Promise.withResolvers();
  let aborted = false;
  const running = queue.add(6, signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => {
    aborted = true;
    reject(new Error('aborted'));
  })));
  const waiting = queue.add(7, () => held.promise);
  assert.deepEqual(queue.counts(), { running: 1, waiting: 1 });
  await turn();
  assert.equal(queue.cancel(6), true);
  assert.equal(aborted, true);
  assert.deepEqual(await running, { cancelled: true });
  held.resolve('seventh');
  assert.deepEqual(await waiting, { value: 'seventh' });
  // A call cancelled before its turn to start never runs.
  await turn();
  let ran = false;
  const early = queue.add(8, () => { ran = true; return 'eighth'; });
  assert.equal(queue.cancel(8), true);
  assert.deepEqual(await early, { cancelled: true });
  assert.equal(ran, false);
  await queue.close();
});

test('answers that echo a ticket, the install token, a held lease token or the session id are refused and never shown', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  assert.equal((await c.call('spiralmesh_take_step', { job: CODE })).isError, false);
  const [lease] = f.leaseTokens;
  const [session] = f.sessions;
  const ticket = f.issued.codex.tickets[CODE];
  for (const secret of [ticket, ticket.toUpperCase(), f.issued.codex.install, lease, lease.toUpperCase(), session]) {
    f.respond(entry => entry.route === 'status' ? [200, { format: FORMATS.status, app: 'running', client: 'codex',
      jobs: [{ ...jobStatus(CODE), sentence: 'Look: ' + secret }], end: STATUS_END }] : undefined);
    const result = await c.call('spiralmesh_status', { job: CODE });
    assert.equal(result.isError, true);
    assert.match(textOf(result), UNKNOWN);
    assert.equal(textOf(result).toLowerCase().includes(secret.toLowerCase()), false);
  }
  // A refusal whose detail echoes the ticket is not shown either.
  f.respond(entry => entry.route === 'status' ? refuseWith('JOB_BUSY', 'Busy with ' + ticket) : undefined);
  assert.match(textOf(await c.call('spiralmesh_status', { job: CODE })), UNKNOWN);
  // A take-step whose new lease token is a ticket is refused, and its token is never kept.
  f.respond(entry => entry.route === 'take-step' ? [200, { format: FORMATS.step, job: CODE, step: STEP,
    lease: { token: ticket, expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
    start: { fingerprint: fingerprintOf(FILES), from: 'approved files' }, approval: { grant: 1, cardFingerprint: 'x' }, deadline: LATER, next: 'n' }] : undefined);
  assert.match(textOf(await c.call('spiralmesh_take_step', { job: CODE })), UNKNOWN);
  f.respond(null);
  await c.call('spiralmesh_checkpoint', { job: CODE });
  assert.equal(f.calls('checkpoint').at(-1).body.lease, lease);
});

test('the connector file: any shape outside the contract is NOT_CONNECTED and calls nothing; a code the file lacks is NO_SUCH_JOB', async t => {
  const f = await fixture(t);
  const file = join(f.root, 'connector', 'codex.json');
  await rm(file);
  const c = f.launch();
  await c.init();
  refused(await c.call('spiralmesh_status', { job: CODE }), 'NOT_CONNECTED');
  const unreadable = 'The connection file could not be read or checked. Ask the person to open SPIRALMESH, which writes it again.';
  const valid = f.running('codex');
  const job = valid.jobs[0];
  const tooMany = Array.from({ length: 33 }, (_, i) => ({ job: 'A' + String(i).padStart(5, '0'), ticket: hex(32), expiresAt: LATER }));
  const variants = {
    'not JSON': '{"version":2,',
    'version 1': { ...valid, version: 1 },
    'version as text': { ...valid, version: '2' },
    'the other client': { ...valid, client: 'claude' },
    'a host name': { ...valid, origin: 'http://localhost:' + new URL(f.origin).port },
    'another address': { ...valid, origin: 'http://127.0.0.2:' + new URL(f.origin).port },
    'a port out of range': { ...valid, origin: 'http://127.0.0.1:65536' },
    'a path in the origin': { ...valid, origin: f.origin + '/' },
    'https': { ...valid, origin: f.origin.replace('http:', 'https:') },
    'an install token in capitals': { ...valid, install: valid.install.toUpperCase() },
    'a short install token': { ...valid, install: valid.install.slice(1) },
    'jobs not a list': { ...valid, jobs: {} },
    'a code in lower case': { ...valid, jobs: [{ ...job, job: CODE.toLowerCase() }] },
    'a code of 7 characters': { ...valid, jobs: [{ ...job, job: CODE + 'A' }] },
    'a code outside the alphabet': { ...valid, jobs: [{ ...job, job: 'K7QM4U' }] },
    'a repeated code': { ...valid, jobs: [job, { ...job, ticket: hex(32) }] },
    'a repeated ticket': { ...valid, jobs: [job, { ...job, job: 'K7QM43' }] },
    'a ticket equal to the install token': { ...valid, jobs: [{ ...job, ticket: valid.install }] },
    'a time that is no ISO time': { ...valid, jobs: [{ ...job, expiresAt: 'tomorrow' }] },
    'an extra field': { ...valid, note: 'x' },
    'an extra job field': { ...valid, jobs: [{ ...job, scope: 'build' }] },
    'a missing field': { version: 2, origin: valid.origin, client: 'codex', jobs: valid.jobs },
    '33 jobs': { ...valid, jobs: tooMany },
    'a stopped marker with jobs': { version: 2, client: 'codex', stopped: true, jobs: [] },
    'a stopped marker that is not stopped': { version: 2, client: 'codex', stopped: false },
    'a stopped marker of the other client': { version: 2, client: 'claude', stopped: true },
    'over 64 KiB': JSON.stringify(valid) + ' '.repeat(LIMITS.connectorFileBytes + 1 - JSON.stringify(valid).length),
  };
  for (const [name, value] of Object.entries(variants)) {
    await f.write('codex', value);
    const result = await c.call('spiralmesh_status', { job: CODE });
    assert.equal(textOf(result), refusalText('NOT_CONNECTED', unreadable), name);
  }
  await rm(file);
  await mkdir(file);
  assert.equal(textOf(await c.call('spiralmesh_take_step', { job: CODE })), refusalText('NOT_CONNECTED', unreadable), 'a folder');
  await rm(file, { recursive: true });
  assert.deepEqual(f.requests, []);
  // Exactly 64 KiB is read, and so are 32 jobs.
  await f.write('codex', JSON.stringify(valid) + ' '.repeat(LIMITS.connectorFileBytes - JSON.stringify(valid).length));
  assert.equal((await c.call('spiralmesh_status', { job: CODE })).isError, false);
  refused(await c.call('spiralmesh_status', { job: 'K7QM43' }), 'NO_SUCH_JOB');
  refused(await c.call('spiralmesh_save_file', { job: 'ZZZZZZ', path: 'index.js', content: 'x' }), 'NO_SUCH_JOB');
  assert.deepEqual(f.calls('status').length, 1);
  const codes = Array.from({ length: 32 }, (_, i) => 'B' + String(i).padStart(5, '0'));
  f.issue('codex', codes);
  await f.write('codex', f.running('codex'));
  const all = await c.call('spiralmesh_status');
  assert.equal(all.isError, false, textOf(all));
  assert.deepEqual(all.structuredContent.jobs.map(entry => entry.job), codes);
});

test('the stopped marker and a closed port: status says the app is not running, every other tool APP_NOT_RUNNING', async t => {
  const f = await fixture(t);
  await f.write('codex', { version: 2, client: 'codex', stopped: true });
  const c = f.launch();
  await c.init();
  const notRunning = { format: FORMATS.status, app: 'not_running', client: 'codex', jobs: [], end: STATUS_END };
  for (const args of [{}, { job: CODE }]) {
    const result = await c.call('spiralmesh_status', args);
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent, notRunning);
  }
  for (const [name, args] of [['spiralmesh_take_step', { job: CODE }], ['spiralmesh_read_task', { job: CODE }],
    ['spiralmesh_add_note', { job: CODE, text: 'A note.' }]]) refused(await c.call(name, args), 'APP_NOT_RUNNING');
  await sleep(100);
  assert.deepEqual(f.requests, [], 'the stopped marker calls nothing, hello included');
  const closed = createServer();
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const port = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  await f.write('codex', f.running('codex', { origin: 'http://127.0.0.1:' + port }));
  assert.deepEqual((await c.call('spiralmesh_status', { job: CODE })).structuredContent, notRunning);
  refused(await c.call('spiralmesh_take_step', { job: CODE }), 'APP_NOT_RUNNING');
});

test('BINDING_UNKNOWN: the connector rereads its file once and retries once', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const old = f.issued.codex.tickets[CODE];
  let rotated = false;
  f.respond(async entry => {
    if (entry.route !== 'status' || rotated) return undefined;
    rotated = true;
    f.issue('codex');
    await f.write('codex', f.running('codex'));
    return refuseWith('BINDING_UNKNOWN');
  });
  const result = await c.call('spiralmesh_status', { job: CODE });
  assert.equal(result.isError, false, textOf(result));
  assert.deepEqual(f.calls('status').map(r => r.token), [old, f.issued.codex.tickets[CODE]]);
  f.respond(entry => entry.route === 'status' ? refuseWith('BINDING_UNKNOWN') : undefined);
  refused(await c.call('spiralmesh_status', { job: CODE }), 'BINDING_UNKNOWN');
  assert.equal(f.calls('status').length, 4);
  // After the reread the app may be closed.
  f.respond(async entry => {
    if (entry.route !== 'take-step') return undefined;
    await f.write('codex', { version: 2, client: 'codex', stopped: true });
    return refuseWith('BINDING_UNKNOWN');
  });
  refused(await c.call('spiralmesh_take_step', { job: CODE }), 'APP_NOT_RUNNING');
});

test('results stay within 24,000 characters, and a read_task part within 16,000', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const statusOf = length => {
    const value = { format: FORMATS.status, app: 'running', client: 'codex', jobs: [{ ...jobStatus(CODE), sentence: '' }], end: STATUS_END };
    value.jobs[0].sentence = 'x'.repeat(length - JSON.stringify(value).length);
    assert.equal(JSON.stringify(value).length, length);
    return value;
  };
  f.respond(entry => entry.route === 'status' ? [200, statusOf(LIMITS.toolResultChars)] : undefined);
  assert.equal((await c.call('spiralmesh_status', { job: CODE })).isError, false);
  f.respond(entry => entry.route === 'status' ? [200, statusOf(LIMITS.toolResultChars + 1)] : undefined);
  const long = await c.call('spiralmesh_status', { job: CODE });
  notConfirmed(long, 'SPIRALMESH answered with more text than one tool result may hold, so the connector did not pass it on. Ask the person to check the job in SPIRALMESH.');
  f.respond(null);
  await c.call('spiralmesh_take_step', { job: CODE });
  const partOf = length => {
    const value = taskPart(CODE, 1, false);
    const item = value.items[2];
    const sized = text => ({ ...item, text, sha256: sha(text), totalChars: text.length, sliceEnd: text.length,
      end: fileEndMarker(item.path, 0, text.length, text.length) });
    value.items[2] = sized('');
    let text = 'y'.repeat(length - JSON.stringify(value).length);
    value.items[2] = sized(text);
    while (JSON.stringify(value).length > length) value.items[2] = sized(text = text.slice(1));
    assert.equal(JSON.stringify(value).length, length);
    return value;
  };
  f.respond(entry => entry.route === 'read-task' ? [200, partOf(LIMITS.taskPartChars)] : undefined);
  assert.equal((await c.call('spiralmesh_read_task', { job: CODE })).isError, false);
  f.respond(entry => entry.route === 'read-task' ? [200, partOf(LIMITS.taskPartChars + 1)] : undefined);
  assert.equal((await c.call('spiralmesh_read_task', { job: CODE })).isError, true);
});

test('answers outside the contract are refused as unknown; a plain refusal detail is shown, any other is replaced', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const good = () => [200, { format: FORMATS.status, app: 'running', client: 'codex', jobs: [jobStatus(CODE)], end: STATUS_END }];
  const cases = {
    'a redirect': { raw: [302, { location: f.origin + '/elsewhere' }, ''] },
    'a code the contract lacks': [403, { error: 'NOT_A_PERSON' }],
    'a code with another HTTP status': [409, { error: 'BINDING_REVOKED' }],
    'a code the app never sends': [409, { error: 'BUSY' }],
    'no code': [409, { detail: 'Nothing here.' }],
    'a server error': [500, { error: 'INTERNAL' }],
    'not JSON': { raw: [200, { 'content-type': 'application/json' }, 'not JSON'] },
    'not an object': [200, [good()[1]]],
    'another format': [200, { ...good()[1], format: FORMATS.step }],
    'another client': [200, { ...good()[1], client: 'claude' }],
    'a closed app said running': [200, { ...good()[1], app: 'not_running' }],
    'another job': [200, { ...good()[1], jobs: [jobStatus('K7QM43')] }],
    'two jobs': [200, { ...good()[1], jobs: [jobStatus(CODE), jobStatus(CODE)] }],
    'an extra field': [200, { ...good()[1], extra: true }],
    'no end marker': [200, { ...good()[1], end: 'END' }],
    'over 2 MiB': { raw: [200, { 'content-type': 'application/json' }, JSON.stringify({ ...good()[1], pad: 'z'.repeat(LIMITS.loopbackResponseBytes) })] },
  };
  for (const [name, answer] of Object.entries(cases)) {
    f.respond(entry => entry.route === 'status' ? answer : undefined);
    const result = await c.call('spiralmesh_status', { job: CODE });
    assert.equal(result.isError, true, name);
    assert.match(textOf(result), UNKNOWN, name);
  }
  f.respond(entry => entry.route === 'status' ? { raw: [200, { 'content-type': 'application/json' }, JSON.stringify({ ...good()[1], pad: 'z'.repeat(LIMITS.loopbackResponseBytes) })] } : undefined);
  assert.match(textOf(await c.call('spiralmesh_status', { job: CODE })), /\(too large\)/);
  // A take-step must name the same job and carry its lease token.
  f.respond(entry => entry.route === 'take-step' ? [200, { format: FORMATS.step, job: 'K7QM43', step: STEP,
    lease: { token: hex(32), expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
    start: { fingerprint: fingerprintOf(FILES), from: 'a' }, approval: { grant: 1, cardFingerprint: 'x' }, deadline: LATER, next: 'n' }] : undefined);
  assert.match(textOf(await c.call('spiralmesh_take_step', { job: CODE })), /\(another job\)/);
  f.respond(entry => entry.route === 'take-step' ? [200, { format: FORMATS.step, job: CODE, step: STEP,
    lease: { expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
    start: { fingerprint: fingerprintOf(FILES), from: 'a' }, approval: { grant: 1, cardFingerprint: 'x' }, deadline: LATER, next: 'n' }] : undefined);
  assert.match(textOf(await c.call('spiralmesh_take_step', { job: CODE })), /\(lease\)/);
  // Every other tool's answer is checked against its own result schema too.
  f.respond(null);
  assert.equal((await c.call('spiralmesh_take_step', { job: CODE })).isError, false);
  f.respond(entry => entry.route === 'read-task' ? [200, { ...taskPart(CODE, 1, false), partEnd: undefined }] : undefined);
  assert.match(textOf(await c.call('spiralmesh_read_task', { job: CODE })), /\(partEnd is missing\)/);
  f.respond(entry => entry.route === 'save-file' ? [200, { format: FORMATS.save, job: CODE, path: 'index.js', sha256: 'a'.repeat(64),
    fingerprint: 'b'.repeat(64), saves: { used: 1, max: 65 }, lease: { expiresAt: LATER } }] : undefined);
  assert.match(textOf(await c.call('spiralmesh_save_file', { job: CODE, path: 'index.js', content: 'x' })), /\(saves\.max is not the expected value\)/);
  // A refusal with its own code and HTTP status reaches the model with the app's plain detail, else with the code's message.
  f.respond(entry => entry.route === 'status' ? refuseWith('JOB_BUSY', 'SPIRALMESH runs the protected checks until about 13:52.') : undefined);
  refused(await c.call('spiralmesh_status', { job: CODE }), 'JOB_BUSY', 'SPIRALMESH runs the protected checks until about 13:52.');
  for (const detail of ['Line one\nline two', 'A right-to-left ' + String.fromCharCode(0x202E) + 'mark', '', 'x'.repeat(1001), 42]) {
    f.respond(entry => entry.route === 'status' ? refuseWith('RATE_LIMITED', detail) : undefined);
    refused(await c.call('spiralmesh_status', { job: CODE }), 'RATE_LIMITED');
  }
});

test('an answer slower than 10 seconds is refused: its result is unknown', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const hold = Promise.withResolvers();
  f.respond(entry => entry.route === 'status' ? hold.promise : undefined);
  const started = Date.now();
  const result = await c.call('spiralmesh_status', { job: CODE });
  assert.ok(Date.now() - started >= LIMITS.loopbackTimeoutMs - 50, String(Date.now() - started));
  notConfirmed(result, 'SPIRALMESH did not answer within 10 seconds, so the result of this call is unknown. Check with spiralmesh_status before you call this tool again.');
  assert.equal(await f.calls('status')[0].aborted, true);
  hold.resolve(undefined);
});

test('arguments outside the tool schema are refused before any call; a write without a held lease is NO_LEASE_HERE', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const schema = problem => 'The arguments do not match the tool\'s schema: ' + problem + '.';
  const fingerprint = 'a'.repeat(64);
  const cases = [
    ['spiralmesh_status', { job: 'K7' }, 'BAD_INPUT', schema('job does not match its pattern')],
    ['spiralmesh_status', { job: CODE, extra: 1 }, 'BAD_INPUT', schema('extra is not allowed')],
    ['spiralmesh_take_step', {}, 'BAD_INPUT', schema('job is missing')],
    ['spiralmesh_take_step', { job: CODE, reportedModel: 'name@host' }, 'BAD_INPUT', schema('reportedModel does not match its pattern')],
    ['spiralmesh_read_task', { job: CODE, part: 0 }, 'BAD_INPUT', schema('part is below 1')],
    ['spiralmesh_read_task', { job: CODE, part: 1.5 }, 'BAD_INPUT', schema('part must be integer')],
    ['spiralmesh_save_file', { job: CODE, path: '', content: 'x' }, 'BAD_INPUT', schema('path is too short')],
    ['spiralmesh_save_file', { job: CODE, path: 'index.js', content: 'x'.repeat(LIMITS.saveFileChars + 1) }, 'BAD_INPUT', schema('content is too long')],
    ['spiralmesh_save_file', { job: CODE, path: 'index.js' }, 'BAD_INPUT', schema('content is missing')],
    ['spiralmesh_checkpoint', { job: CODE, fingerprint: 'ABC' }, 'BAD_INPUT', schema('fingerprint does not match its pattern')],
    ['spiralmesh_report_stop', { job: CODE, reason: 'bored' }, 'BAD_INPUT', schema('reason is not one of the allowed values')],
    ['spiralmesh_report_stop', { job: CODE, reason: 'cannot_finish', detail: 'd'.repeat(301) }, 'BAD_INPUT', schema('detail is too long')],
    ['spiralmesh_finish', { job: CODE }, 'BAD_INPUT', schema('fingerprint is missing')],
    ['spiralmesh_add_note', { job: CODE, text: '' }, 'BAD_INPUT', schema('text is too short')],
    ['spiralmesh_add_note', { job: CODE, text: 'n'.repeat(LIMITS.noteChars + 1) }, 'NOTE_TOO_LONG', undefined],
    ['spiralmesh_save_file', { job: CODE, path: 'index.js', content: 'x' }, 'NO_LEASE_HERE', undefined],
    ['spiralmesh_checkpoint', { job: CODE }, 'NO_LEASE_HERE', undefined],
    ['spiralmesh_report_stop', { job: CODE, reason: 'usage_limit' }, 'NO_LEASE_HERE', undefined],
    ['spiralmesh_finish', { job: CODE, fingerprint }, 'NO_LEASE_HERE', undefined],
  ];
  for (const [name, args, code, detail] of cases) refused(await c.call(name, args), code, detail);
  // A note of 2,000 characters counted as JSON Schema counts them, in code points, passes the connector's schema.
  assert.equal((await c.call('spiralmesh_add_note', { job: CODE, text: String.fromCodePoint(0x1F600).repeat(LIMITS.noteChars) })).isError, false);
  await waitFor(() => f.calls('hello').length === 1, 'the hello');
  assert.deepEqual(f.requests.map(r => r.route), ['hello', 'add-note']);
  // Arguments too large for the app's request bound are not sent.
  await c.call('spiralmesh_take_step', { job: CODE });
  refused(await c.call('spiralmesh_save_file', { job: CODE, path: 'index.js', content: String.fromCharCode(1).repeat(LIMITS.saveFileChars) }),
    'BAD_INPUT', 'The arguments are too large to send to SPIRALMESH.');
  assert.deepEqual(f.calls('save-file'), []);
});

test('status without a job lists each bound job in short form, skips a job whose binding ended, and calls nothing with no job', async t => {
  const f = await fixture(t);
  f.issue('codex', ['AAAAAA', 'BBBBBB', 'CCCCCC']);
  await f.write('codex', f.running('codex'));
  const gone = f.issued.codex.tickets.BBBBBB;
  f.respond(entry => entry.route === 'status' && entry.token === gone ? refuseWith('BINDING_REVOKED') : undefined);
  const c = f.launch();
  await c.init();
  const all = await c.call('spiralmesh_status');
  assert.equal(all.isError, false, textOf(all));
  const short = code => ({ job: code, state: 'waiting_for_codex', sentence: sentence(code),
    whoMayChange: { now: 'Codex in the person\'s own app, once it takes the waiting step' }, limitsLeft: jobStatus(code).limitsLeft });
  assert.deepEqual(all.structuredContent, { format: FORMATS.status, app: 'running', client: 'codex', jobs: [short('AAAAAA'), short('CCCCCC')],
    end: STATUS_END });
  assert.equal(f.calls('status').length, 3);
  f.respond(entry => entry.route === 'status' ? refuseWith('RATE_LIMITED') : undefined);
  refused(await c.call('spiralmesh_status'), 'RATE_LIMITED');
  f.issue('codex', []);
  await f.write('codex', f.running('codex'));
  const none = await c.call('spiralmesh_status');
  assert.deepEqual(none.structuredContent, { format: FORMATS.status, app: 'running', client: 'codex', jobs: [], end: STATUS_END });
  assert.equal(f.calls('status').length, 4);
});

test('both entry scripts start their own client on the default data folder and take no arguments', async t => {
  const f = await fixture(t);
  const pkg = join(f.root, 'pkg');
  await mkdir(join(pkg, 'bin'), { recursive: true });
  await mkdir(join(pkg, 'src'));
  await mkdir(join(pkg, '.spiralmesh-workspace', 'connector'), { recursive: true });
  for (const name of ['bin/terminal-mcp.mjs', 'bin/spiralmesh-codex.mjs', 'bin/spiralmesh-claude.mjs', 'src/connector-protocol.js'])
    await copyFile(join(packageRoot, name), join(pkg, name));
  for (const client of ['codex', 'claude']) {
    await f.write(client, f.running(client), join(pkg, '.spiralmesh-workspace'));
    const c = f.launch({ client, args: [join(pkg, 'bin', 'spiralmesh-' + client + '.mjs')] });
    await c.init(client === 'codex' ? 'codex-mcp-client' : 'claude-code');
    const status = await c.call('spiralmesh_status', { job: CODE });
    assert.equal(status.structuredContent.client, client);
    assert.equal(f.calls('status').at(-1).token, f.issued[client].tickets[CODE]);
    await waitFor(() => f.calls('hello').some(r => r.body.client === client), 'the ' + client + ' hello');
  }
  const reader = f.launch({ client: 'claude', args: [join(pkg, 'bin', 'spiralmesh-claude.mjs')] });
  await reader.init('claude-code');
  refused(await reader.call('spiralmesh_take_step', { job: CODE }), 'SCOPE_NOT_ALLOWED');
  for (const [args, usage] of [
    [[join(pkg, 'bin', 'spiralmesh-codex.mjs'), '--client', 'claude'], 'Usage: node spiralmesh-codex.mjs (it takes no arguments)'],
    [[join(pkg, 'bin', 'spiralmesh-claude.mjs'), '--data-dir', f.root], 'Usage: node spiralmesh-claude.mjs (it takes no arguments)'],
    [[script, '--client', 'grok', '--data-dir', f.root], 'Usage: node terminal-mcp.mjs --client codex|claude [--data-dir <absolute local data directory>]'],
    [[script, '--client', 'codex', '--data-dir', 'relative'], 'Usage: node terminal-mcp.mjs --client codex|claude [--data-dir <absolute local data directory>]'],
    [[script, '--native-attempt', 'relative.json'], 'Usage: node terminal-mcp.mjs --client codex|claude [--data-dir <absolute local data directory>]'],
    // A share is not a local data folder (review K4; localDataDir has the rule's own test on every platform).
    [[script, '--client', 'codex', '--data-dir', '\\\\made-up-server\\share\\spiralmesh'], 'Usage: node terminal-mcp.mjs --client codex|claude [--data-dir <absolute local data directory>]'],
  ]) {
    const c = f.launch({ args, expectExit: 2 });
    c.child.stdin.end();
    assert.equal(await c.exit, 2);
    assert.equal(c.stderr(), usage + '\n');
    assert.deepEqual(c.stdout, []);
  }
});

test('malformed, oversized and unknown requests leave the channel usable', async t => {
  const f = await fixture(t);
  const c = f.launch();
  assert.equal((await c.rpc('tools/list')).error.code, -32002);
  await c.init();
  c.notify('notifications/unknown');
  c.child.stdin.write('not JSON\n');
  assert.deepEqual((await c.reply(null)).error, { code: -32700, message: 'Invalid JSON frame' });
  c.child.stdin.write(Buffer.alloc(LIMITS.mcpFrameBytes + 1024, 'x'));
  c.child.stdin.write('\n');
  assert.deepEqual((await c.reply(null)).error, { code: -32700, message: 'JSON frame exceeds the size limit' });
  c.child.stdin.write('{"jsonrpc":"2.0","id":{},"method":"ping"}\n');
  assert.equal((await c.reply(null)).error.code, -32600);
  assert.equal((await c.rpc('resources/list')).error.code, -32601);
  assert.equal((await c.rpc('tools/call', { name: 'run_shell', arguments: {} })).error.code, -32602);
  assert.equal((await c.rpc('tools/call', { name: 'spiralmesh_status', arguments: [] })).error.code, -32602);
  assert.equal((await c.rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } })).error.code, -32602);
  assert.deepEqual((await c.rpc('ping')).result, {});
  await waitFor(() => f.calls('hello').length === 1, 'the hello');
  assert.deepEqual(f.requests.map(r => r.route), ['hello']);
});

test('connectorRoundTrip drives a build step and a reader through the connector in both eras', async t => {
  const f = await fixture(t);
  for (const era of ['legacy', 'modern']) {
    f.jobs.clear();
    const build = await connectorRoundTrip({ root: packageRoot, dataDir: f.root, client: 'codex', job: CODE, era, reportedModel: 'gpt-5.5-codex',
      change: files => ({ 'index.js': files['index.js'].replace('a - b', 'a + b') }) });
    assert.deepEqual(build.editable, FILES);
    assert.deepEqual(build.tests, TESTS);
    assert.equal(build.saves.length, 1);
    assert.equal(build.finish.status, 'received');
    assert.equal(f.jobs.get('codex:' + CODE).files['index.js'], 'export const sum = (a, b) => a + b;\n');
    const reader = await connectorRoundTrip({ root: packageRoot, dataDir: f.root, client: 'claude', job: CODE, era, read: true, note: 'Looks right.' });
    assert.equal(reader.parts[0].view, 'reader');
    assert.equal(reader.note.notesUsed, 1);
  }
});

test('schemaProblem checks the keywords of the tool schemas as JSON Schema does, and connectionOf the two file shapes', () => {
  const tool = name => TOOLS.find(entry => entry.name === name);
  assert.equal(schemaProblem(tool('spiralmesh_read_task').outputSchema, taskPart(CODE, 1, false)), null);
  const part = taskPart(CODE, 2, false);
  delete part.items[0].end;
  assert.equal(schemaProblem(tool('spiralmesh_read_task').outputSchema, part), 'items[0] matches 0 of its shapes');
  assert.equal(schemaProblem(tool('spiralmesh_take_step').outputSchema, { format: FORMATS.step, job: CODE, step: STEP,
    lease: { token: 'x', expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 }, start: { fingerprint: 'a'.repeat(64), from: 'a' },
    approval: { grant: 1, cardFingerprint: 'x' }, deadline: LATER, next: 'n' }), 'lease.token is not allowed');
  assert.equal(schemaProblem(tool('spiralmesh_add_note').inputSchema, { job: CODE, text: String.fromCodePoint(0x1F600).repeat(2000) }), null);
  assert.equal(schemaProblem(tool('spiralmesh_add_note').inputSchema, { job: CODE, text: String.fromCodePoint(0x1F600).repeat(2001) }), 'text is too long');
  assert.equal(schemaProblem(tool('spiralmesh_status').inputSchema, { job: 'K7QM4!' }), 'job does not match its pattern');
  assert.equal(schemaProblem({ $ref: '#/$defs/none' }, 1), 'the value has an unknown shape');
  const install = 'c'.repeat(64);
  const file = { version: 2, origin: 'http://127.0.0.1:53817', client: 'codex', install, jobs: [{ job: CODE, ticket: 'd'.repeat(64), expiresAt: LATER }] };
  assert.deepEqual(connectionOf(file, 'codex'), { state: 'running', port: 53817, install, jobs: new Map([[CODE, 'd'.repeat(64)]]) });
  assert.equal(connectionOf(file, 'claude'), null);
  assert.deepEqual(connectionOf({ version: 2, client: 'claude', stopped: true }, 'claude'), { state: 'stopped' });
  assert.equal(connectionOf({ ...file, origin: 'http://127.0.0.1:0' }, 'codex'), null);
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review K1 (missed mutant): a take-step answer that repeats its new lease token anywhere outside lease.token is refused as
// unknown, and the token never reaches the model.
test('a take-step answer that repeats its new lease token outside lease.token is refused, and the token never reaches stdout', async t => {
  const f = await fixture(t);
  const c = f.launch();
  await c.init();
  const token = hex(32);
  f.respond(entry => entry.route === 'take-step' ? [200, { format: FORMATS.step, job: CODE, step: STEP,
    lease: { token, expiresAt: LATER, lengthMinutes: 20, checkInWithinMinutes: 10 },
    start: { fingerprint: fingerprintOf(FILES), from: 'approved files' }, approval: { grant: 1, cardFingerprint: 'x' }, deadline: LATER,
    next: 'Your new lease token is ' + token + '.' }] : undefined);
  const result = await c.call('spiralmesh_take_step', { job: CODE });
  assert.equal(result.isError, true);
  assert.match(textOf(result), UNKNOWN);
  assert.equal(c.stdout.join('\n').includes(token), false);
  // The token was never kept: the next write has no lease to send.
  f.respond(null);
  refused(await c.call('spiralmesh_checkpoint', { job: CODE }), 'NO_LEASE_HERE');
});

// Review K5 (missed mutant): in the modern era every request names its client, and a later request that names the other
// client is refused too, not only the first.
test('CLIENT_MISMATCH from a later request that names the other client, not only from the first', async t => {
  const f = await fixture(t);
  const c = f.launch({ client: 'codex' });
  const codexName = { name: 'codex-mcp-client', version: '0.150.0' };
  assert.equal((await c.rpc('tools/list', { _meta: meta(codexName) })).result.tools.length, 8);
  const first = (await c.rpc('tools/call', { name: 'spiralmesh_status', arguments: { job: CODE }, _meta: meta(codexName) })).result;
  assert.equal(first.isError, false, textOf(first));
  const later = (await c.rpc('tools/call', { name: 'spiralmesh_status', arguments: { job: CODE }, _meta: meta({ name: 'claude-code', version: '2.1.332' }) })).result;
  assert.equal(textOf(later), refusalText('CLIENT_MISMATCH'), 'a later request that names Claude Code on the Codex entry is CLIENT_MISMATCH');
  refused(later, 'CLIENT_MISMATCH');
});

// Review K4 (missed mutant): the data folder rule, each part on its own. On Windows a share fails the drive-letter rule as well,
// so the two-slash rule has its own case here with the platform as an argument.
test('the data folder is absolute and local: never a share, and on Windows on a drive', async () => {
  const { localDataDir } = await import('../bin/terminal-mcp.mjs');
  const cases = [['//made-up-server/share/spiralmesh', 'linux', false], ['\\\\made-up-server\\share\\spiralmesh', 'linux', false],
    ['//made-up-server/share/spiralmesh', 'win32', false], ['\\\\made-up-server\\share\\spiralmesh', 'win32', false], ['relative/spiralmesh', 'linux', false],
    ['/made-up/spiralmesh', 'linux', true]];
  if (process.platform === 'win32') cases.push(['C:\\made-up\\spiralmesh', 'win32', true], ['D:/made-up/spiralmesh', 'win32', true], ['/made-up/spiralmesh', 'win32', false]);
  for (const [data, platform, ok] of cases) assert.equal(localDataDir(data, platform), ok, data + ' on ' + platform);
});

// Review nit 10 and finding 21: the setup's sentences claim nothing about when Claude Code asks before a tool runs, and the
// Workbench folder sentence names what makes the folder.
test('the setup\'s sentences: no claim that Claude Code runs a tool without asking, and the Workbench folder names what makes it', async () => {
  const { ROUTE_TEXTS } = await import('../src/connector-setup.js');
  assert.doesNotMatch(ROUTE_TEXTS.userScope.claude, /without asking|read-only/);
  assert.equal(ROUTE_TEXTS.workbench, 'When you continue a job, open Codex in the SPIRALMESH Workbench folder (spiralmesh.cmd connect codex --apply, or ' +
    'Prepare a SPIRALMESH folder for Codex on Connect AIs, makes it), not in your own project.');
});
