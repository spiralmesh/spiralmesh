// Builder B of the beta.10 connector build (plan 2, Phase 2): the app's side of the SPIRALMESH project connector
// (src/connector-service.js), its routes in src/server.js and the connector card in src/source-recovery-service.js, against
// DESIGN-CONNECTOR-001-r2 sections 1.8, 2.3, 2.6, 3.3 and 6.1, LEAD-DECISIONS-001 and ADAPT-3a1c36c. The engine's connector
// methods are stand-ins that follow the contract of src/jobs.js (design 3.9), which builder C builds; src/connector-setup.js
// is a stand-in with the functions builder A wrote. Module hooks put stand-ins behind the real server for the machine checks
// and Claude Code's check. No process starts except the workspace's own folder-permission helper, on folders inside this
// test's scratch folder. No network, no real Codex or Claude Code, no provider; every key, ticket, name and address is made
// up at run time.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spiralmesh-b10-connector-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const refused = [];
let helperRuns = 0;
const permissionHelper = cp.execFileSync;
cp.execFileSync = (file, args, options) => {
  const folder = options?.env?.SPIRALMESH_TERMINAL_DIRECTORY;
  if (path.basename(String(file)).toLowerCase() === 'powershell.exe' && typeof folder === 'string' && path.resolve(folder).startsWith(scratch + path.sep)) {
    helperRuns++;
    return permissionHelper(file, args, options);
  }
  refused.push(path.basename(String(file)));
  throw Error('This test starts no process.');
};
for (const name of ['exec', 'execFile', 'execSync', 'spawn', 'spawnSync', 'fork'])
  cp[name] = () => { refused.push(name); throw Error('This test starts no process.'); };
syncBuiltinESMExports();

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const hex = bytes => randomBytes(bytes).toString('hex');
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const iso = ms => new Date(ms).toISOString();
const BACKSLASH = String.fromCharCode(92), AT = String.fromCharCode(64);

// Builder A's src/connector-setup.js, as far as the app uses it (its functions and shapes as A wrote them): the paths of
// this installation for the app's data folder, the one Command Prompt line, the desktop app's form (none for Claude Code),
// the Workbench folder's file, what to do next, and prepare, which writes only that one new file.
function setupStandIn(workbench) {
  const seen = { paths: [], prepared: [] };
  return {
    seen,
    ROUTE_TEXTS: { signIn: { codex: 'Codex signs in itself. SPIRALMESH cannot see that sign-in.', claude: 'Claude Code signs in itself.' } },
    connectorPaths: ({ dataDir }) => { seen.paths.push(dataDir); return { dataDir, workbench }; },
    commandLine: name => name + ' mcp add spiralmesh -- "node" "spiralmesh-' + name + '.mjs"',
    desktopFormValues: name => name === 'codex' ? { name: 'spiralmesh', type: 'STDIO', command: 'node', argument: 'spiralmesh-codex.mjs',
      args: ['spiralmesh-codex.mjs'], oneLine: '"node" "spiralmesh-codex.mjs"' } : null,
    folderConfig: (name, paths) => ({ client: name, folder: path.join(paths.workbench, name),
      filename: path.join(paths.workbench, name, name === 'codex' ? 'config.toml' : 'mcp.json'), body: 'stand-in settings for ' + name + '\n' }),
    folderNext: project => ['Open the app in ' + project.folder + '.'],
    async prepare(project) {
      seen.prepared.push(project.client);
      if (fs.existsSync(project.filename) && fs.readFileSync(project.filename, 'utf8') !== project.body) throw Error('A different file is already there.');
      fs.mkdirSync(path.dirname(project.filename), { recursive: true });
      fs.writeFileSync(project.filename, project.body);
      return 'Prepared';
    },
  };
}

const src = new URL('../src/', import.meta.url).href;
globalThis.__bMachine = { docker: true, calls: 0 };
globalThis.__bMachineChecks = async () => {
  globalThis.__bMachine.calls++;
  return { docker: { available: globalThis.__bMachine.docker, detail: 'Stand-in.' }, local: { available: false, detail: 'Stand-in.' },
    review: { available: false, detail: 'Stand-in.' } };
};
globalThis.__bClaude = { calls: 0 };
globalThis.__bClaudeCheck = async () => { globalThis.__bClaude.calls++; return { available: false, signedIn: false, code: 'CLAUDE_CLIENT_REQUIRED', detail: 'Stand-in.' }; };
globalThis.__bSetup = setupStandIn(path.join(scratch, 'workbench'));
const wrappers = new Map([['native-claude-setup.js', 'export const claudeReadiness=globalThis.__bClaudeCheck;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__bMachineChecks;']].map(([name, body]) => {
  const url = new URL(name, src).href;
  return [url, 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(url) + ';\n' + body)];
}));
const serviceUrl = new URL('connector-service.js', src).href;
const setupUrl = 'data:text/javascript,' + encodeURIComponent('export const { connectorPaths, commandLine, desktopFormValues, folderConfig, ' +
  'folderNext, prepare, ROUTE_TEXTS } = globalThis.__bSetup;');
registerHooks({ resolve(specifier, context, next) {
  if (specifier === './connector-setup.js' && context.parentURL === serviceUrl) return { url: setupUrl, shortCircuit: true };
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && wrappers.has(found.url) ? { url: wrappers.get(found.url), shortCircuit: true } : found;
} });
const { createApp, consentAndStart } = await import(new URL('server.js', src).href);
const { MemoryStore } = await import(new URL('store.js', src).href);
const { JobRefused } = await import(new URL('jobs.js', src).href);
const { createConnectorService, CONNECTOR_ROUTES, CONNECTOR_PROBLEMS } = await import(serviceUrl);
const { privateDirectory } = await import(new URL('terminal-bridge.js', src).href);
const protocol = await import(new URL('connector-protocol.js', src).href);
const { rcExample, recoveryService, claudeStartTerms } = await import(new URL('source-recovery-service.js', src).href);
const { claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } = await import(new URL('native-claude-contract.js', src).href);
const { CONNECT_AIS_TEXTS, ERRORS, LIMITS, SESSION_HEADER } = protocol;

// ---------- the engine's connector methods, as stand-ins (design 3.9) ----------

const TICKET_METHODS = ['connectorStatus', 'connectorTakeStep', 'connectorReadTask', 'connectorSaveFile', 'connectorCheckpoint',
  'connectorReportStop', 'connectorFinish', 'connectorAddNote'];
// Puts builder C's service-side connector methods on target (a plain object, or the real engine of an app before it listens):
// bindings keyed by the SHA-256 of their ticket's 64 hex characters, an install token per client, a rotation that gives every
// live binding and each client a new token, and ticket routes that record what they were given.
function installStandIn(target) {
  const s = { calls: [], ticks: 0, rotations: 0, held: new Set(), bindings: new Map(), tokens: new Map(), installs: new Map(), install: null };
  const ticketFor = bindingId => {
    const token = hex(32);
    for (const [hash, id] of s.tokens) if (id === bindingId) s.tokens.delete(hash);
    s.tokens.set(sha(token), bindingId);
    return token;
  };
  // A binding a consent made before this start (seed), or makes now and hands to the service (bind), as the engine does.
  s.seed = (jobId, jobCode, client, expiresAt) => {
    const bindingId = 'cbind-' + hex(4);
    s.bindings.set(bindingId, { jobId, jobCode, client, scopes: [...protocol.CLIENT_SCOPES[client]], expiresAt });
    return bindingId;
  };
  s.bind = (jobId, jobCode, client, expiresAt) => {
    const bindingId = s.seed(jobId, jobCode, client, expiresAt);
    const token = ticketFor(bindingId);
    target.onConnectorTokens?.(jobId, [{ bindingId, client, jobCode, token, expiresAt }]);
    return { bindingId, token };
  };
  s.revoke = bindingId => {
    const { jobId } = s.bindings.get(bindingId);
    s.bindings.delete(bindingId);
    for (const [hash, id] of s.tokens) if (id === bindingId) s.tokens.delete(hash);
    target.onConnectorChange?.(jobId);
  };
  s.tokenOf = bindingId => s.lastTickets.find(ticket => ticket.bindingId === bindingId)?.token;
  target.connectorBindingByTokenHash = hash => {
    if (s.installs.has(hash)) return { client: s.installs.get(hash), install: true };
    const id = s.tokens.get(hash), binding = id && s.bindings.get(id);
    return binding ? { jobId: binding.jobId, bindingId: id, client: binding.client, scopes: [...binding.scopes] } : null;
  };
  target.connectorRotateAll = async () => {
    s.rotations++;
    s.tokens.clear();
    s.installs.clear();
    s.lastTickets = [...s.bindings].map(([bindingId, b]) => ({ jobId: b.jobId, jobCode: b.jobCode, bindingId, client: b.client,
      token: ticketFor(bindingId), expiresAt: b.expiresAt }));
    s.install = { codex: hex(32), claude: hex(32) };
    for (const [client, token] of Object.entries(s.install)) s.installs.set(sha(token), client);
    return { tickets: s.lastTickets.map(ticket => ({ ...ticket })), install: { ...s.install } };
  };
  target.connectorTick = async () => { s.ticks++; };
  target.connectorLeaseHeld = (jobId, attemptId) => s.held.has(jobId + '/' + attemptId);
  for (const method of TICKET_METHODS) target[method] = async (binding, args) => { s.calls.push({ method, binding, args }); return { format: 'stand-in', method }; };
  return s;
}

// One service on its own data folder, with the stand-in engine, a stand-in folder helper that counts its runs (the real one
// has its own test), this PC's two names made up, and the clock the test moves.
const ORIGIN = 'http://127.0.0.1:53817';
const SESSION = hex(16);
function unit(t, { privateHelper, setup, engine = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(scratch, 'unit-'));
  let now = Date.parse('2026-12-08T13:00:00.000Z');
  const connector = installStandIn(engine);
  const logs = [], helper = [];
  const fakeHelper = (data, purpose) => {
    helper.push(purpose);
    const dir = path.join(fs.realpathSync(data), purpose);
    fs.mkdirSync(dir, { recursive: true });
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Invalid private directory');
    return dir;
  };
  const values = setup ?? setupStandIn(path.join(dataDir, '..', path.basename(dataDir) + '-workbench'));
  const options = { dataDir, engine, clock: () => now, tickMs: HOUR, log: line => logs.push(line), setup: values,
    names: { userName: 'quillfeather', hostName: 'BRASSLANTERN7' }, privateDirectory: privateHelper ?? fakeHelper,
    secretIn: text => /\bsk-ant-[A-Za-z0-9_-]{20,}/.test(text) };
  const service = createConnectorService(options);
  t.after(() => service.close());
  const file = client => JSON.parse(fs.readFileSync(path.join(dataDir, 'connector', client + '.json'), 'utf8'));
  const call = (route, { token, session = SESSION, body = {}, authorization } = {}) => service.handle('/api/connector/' + route, {
    ...(session === null ? {} : { [SESSION_HEADER]: session }),
    ...(authorization !== undefined ? { authorization } : token ? { authorization: 'Bearer ' + token } : {}) }, body);
  return { service, engine, connector, dataDir, logs, helper, values, options, file, call, now: () => now, advance: ms => { now += ms; } };
}
const secretsIn = (u, extra = []) => [...(u.connector.lastTickets ?? []).map(t => t.token), ...Object.values(u.connector.install ?? {}), SESSION, ...extra]
  .filter(value => u.logs.join('\n').includes(value));

// ---------- the owner-only files ----------

test('a start rotates every ticket and writes each client\'s file in the running shape; a clean close writes the stopped marker; the next start rotates again', async t => {
  const u = unit(t);
  const expiresAt = iso(u.now() + 4 * HOUR);
  const codexBinding = u.connector.seed('job-a', 'K7QM42', 'codex', expiresAt);
  const claudeBinding = u.connector.seed('job-a', 'K7QM42', 'claude', expiresAt);
  await u.service.start(ORIGIN);
  assert.equal(u.connector.rotations, 1);
  // The engine's text screens get this PC's two names from the service, in memory.
  assert.deepEqual(u.engine.textScreenContext, { userName: 'quillfeather', hostName: 'BRASSLANTERN7' });
  for (const [client, bindingId] of [['codex', codexBinding], ['claude', claudeBinding]]) {
    const file = u.file(client);
    assert.deepEqual(Object.keys(file), ['version', 'origin', 'client', 'install', 'jobs']);
    assert.deepEqual(file, { version: 2, origin: ORIGIN, client, install: u.connector.install[client],
      jobs: [{ job: 'K7QM42', ticket: u.connector.tokenOf(bindingId), expiresAt }] });
  }
  const first = u.connector.tokenOf(codexBinding);
  assert.equal((await u.call('status', { token: first })).status, 200);
  await u.service.close();
  for (const client of protocol.CONNECTOR_CLIENTS) assert.deepEqual(u.file(client), { version: 2, client, stopped: true });
  assert.equal((await u.call('status', { token: first })).payload.error, 'CONNECTOR_UNAVAILABLE');
  // The next start on the same data folder rotates every ticket again and writes the running shape with the new origin.
  const again = createConnectorService({ ...u.options, engine: u.engine });
  t.after(() => again.close());
  await again.start('http://127.0.0.1:53818');
  assert.equal(u.connector.rotations, 2);
  const renewed = u.file('codex');
  assert.equal(renewed.origin, 'http://127.0.0.1:53818');
  assert.notEqual(renewed.jobs[0].ticket, first);
  assert.equal(renewed.jobs[0].ticket, u.connector.tokenOf(codexBinding));
  const headers = token => ({ [SESSION_HEADER]: SESSION, authorization: 'Bearer ' + token });
  assert.equal((await again.handle('/api/connector/status', headers(first), {})).payload.error, 'BINDING_UNKNOWN');
  assert.equal((await again.handle('/api/connector/status', headers(renewed.jobs[0].ticket), {})).status, 200);
  assert.deepEqual(secretsIn(u, [first]), []);
});

test('the owner-only folder helper runs once per start; a write is refused where the folder became a junction, and a plain folder put in its place is protected again first', async t => {
  const u = unit(t);
  const until = iso(u.now() + 4 * HOUR);
  await u.service.start(ORIGIN);
  assert.deepEqual(u.helper, ['connector']);
  u.connector.bind('job-b', 'P3RX7D', 'codex', until);
  assert.deepEqual([u.helper, u.file('codex').jobs.map(job => job.job)], [['connector'], ['P3RX7D']]);
  const folder = path.join(u.dataDir, 'connector');
  const elsewhere = fs.mkdtempSync(path.join(scratch, 'elsewhere-'));
  fs.rmSync(folder, { recursive: true });
  fs.symlinkSync(elsewhere, folder, 'junction');
  u.connector.bind('job-c', 'Q4SY8E', 'codex', until);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.deepEqual(u.helper, ['connector']);
  assert.ok(u.logs.includes('connector write: CONNECTOR_FOLDER_REPLACED'), u.logs.join('\n'));
  assert.equal((await u.service.connectAis()).problem, CONNECTOR_PROBLEMS.folder);
  fs.unlinkSync(folder);
  fs.mkdirSync(folder);
  u.connector.bind('job-d', 'R5TZ9F', 'codex', until);
  assert.deepEqual(u.helper, ['connector', 'connector']);
  assert.deepEqual(u.file('codex').jobs.map(job => job.job), ['P3RX7D', 'Q4SY8E', 'R5TZ9F']);
  assert.equal((await u.service.connectAis()).problem, null);
});

test('the real owner-only helper makes the connector folder, purpose connector, and no other purpose than the two this release uses', async t => {
  let runs = 0;
  const before = helperRuns;
  const u = unit(t, { privateHelper: (data, purpose) => { runs++; return privateDirectory(data, purpose); } });
  await u.service.start(ORIGIN);
  assert.equal(runs, 1);
  assert.equal(helperRuns - before, process.platform === 'win32' ? 1 : 0);
  assert.equal(u.file('codex').client, 'codex');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(u.dataDir, 'connector')).mode & 0o777, 0o700);
  for (const purpose of ['terminal', undefined, '..', 'connector/..']) assert.throws(() => privateDirectory(u.dataDir, purpose), /Unknown private directory/);
});

test('a start that cannot rotate leaves the connector unavailable, never half-open: both files become the stopped marker and the routes answer 503', async t => {
  for (const failure of ['NOT_BUILT', 'BAD_ROTATION']) {
    const u = unit(t);
    const live = { version: 2, origin: 'http://127.0.0.1:50000', client: 'codex', install: hex(32), jobs: [{ job: 'K7QM42', ticket: hex(32), expiresAt: iso(u.now() + HOUR) }] };
    fs.mkdirSync(path.join(u.dataDir, 'connector'));
    fs.writeFileSync(path.join(u.dataDir, 'connector', 'codex.json'), JSON.stringify(live));
    u.engine.connectorRotateAll = failure === 'NOT_BUILT' ? async () => { throw Object.assign(Error('NOT_BUILT: connectorRotateAll'), { code: 'NOT_BUILT' }); }
      : async () => ({ tickets: [{ jobId: 'job-a', jobCode: 'not a code', bindingId: 'cbind-1', client: 'codex', token: hex(32), expiresAt: iso(u.now()) }],
        install: { codex: hex(32), claude: hex(32) } });
    await u.service.start(ORIGIN);
    assert.equal(u.service.state, 'unavailable', failure);
    for (const client of protocol.CONNECTOR_CLIENTS) assert.deepEqual(u.file(client), { version: 2, client, stopped: true }, failure);
    assert.deepEqual(await u.call('status', { token: live.jobs[0].ticket }), { status: 503, payload: { error: 'CONNECTOR_UNAVAILABLE', detail: CONNECTOR_PROBLEMS.start } });
    const view = await u.service.connectAis();
    assert.deepEqual([view.available, view.problem], [false, CONNECTOR_PROBLEMS.start], failure);
    assert.deepEqual([u.logs, u.connector.ticks], [['connector unavailable: ' + failure], 0], failure);
  }
});

test('tickets from a consent or a Reconnect reach the file at once; a revocation or a closed job takes the job out; an expired ticket leaves at the tick', async t => {
  const u = unit(t);
  await u.service.start(ORIGIN);
  assert.deepEqual(u.file('codex').jobs, []);
  const a = u.connector.bind('job-a', 'K7QM42', 'codex', iso(u.now() + 4 * HOUR));
  const reader = u.connector.bind('job-a', 'K7QM42', 'claude', iso(u.now() + 4 * HOUR));
  const b = u.connector.bind('job-b', 'P3RX7D', 'codex', iso(u.now() + 10 * MINUTE));
  assert.deepEqual(u.file('codex').jobs.map(job => [job.job, job.ticket]), [['K7QM42', a.token], ['P3RX7D', b.token]]);
  assert.deepEqual(u.file('claude').jobs.map(job => job.ticket), [reader.token]);
  // Reconnect: a fresh binding for the same client of the same job replaces the old ticket, under the same job code.
  u.connector.revoke(a.bindingId);
  assert.deepEqual(u.file('codex').jobs.map(job => job.job), ['P3RX7D']);
  assert.equal((await u.call('status', { token: a.token })).payload.error, 'BINDING_UNKNOWN');
  const renewed = u.connector.bind('job-a', 'K7QM42', 'codex', iso(u.now() + 4 * HOUR));
  assert.deepEqual(u.file('codex').jobs.map(job => [job.job, job.ticket]), [['K7QM42', renewed.token], ['P3RX7D', b.token]]);
  assert.equal((await u.call('status', { token: renewed.token })).status, 200);
  // The job closes: both clients' tickets for it go.
  u.connector.revoke(renewed.bindingId);
  u.connector.revoke(reader.bindingId);
  assert.deepEqual([u.file('codex').jobs.map(job => job.job), u.file('claude').jobs], [['P3RX7D'], []]);
  // Past its expiry a ticket leaves the file at the next tick, even before the engine revokes it.
  u.advance(11 * MINUTE);
  await u.service.tick();
  assert.deepEqual(u.file('codex').jobs, []);
  assert.deepEqual(secretsIn(u, [a.token, reader.token, b.token, renewed.token]), []);
});

test('the engine\'s tick runs once at start and then every tickMs; a failing tick is logged once per code, by its code only', async t => {
  const u = unit(t);
  u.options.tickMs = 25;
  const fast = createConnectorService({ ...u.options });
  t.after(() => fast.close());
  await fast.start(ORIGIN);
  assert.equal(u.connector.ticks, 1, 'the tick runs once at start');
  await fast.tick();
  const seen = u.connector.ticks;
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.ok(u.connector.ticks > seen, 'the interval ran the tick again');
  u.engine.connectorTick = async () => { throw Object.assign(Error('NOT_BUILT: connectorTick at a path'), { code: 'NOT_BUILT' }); };
  for (let i = 0; i < 3; i++) await fast.tick();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(u.logs.filter(line => line.startsWith('connector tick')), ['connector tick: NOT_BUILT']);
  // After a clean close no tick runs.
  u.engine.connectorTick = async () => { u.connector.ticks++; };
  await fast.close();
  const closedAt = u.connector.ticks;
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(u.connector.ticks, closedAt);
});

// ---------- the loopback routes ----------

test('a call needs the session header: missing or malformed is BAD_INPUT, and nothing reaches the engine', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const ticket = u.connector.lastTickets[0].token;
  for (const session of [null, '', SESSION.slice(1), SESSION + 'a', SESSION.toUpperCase(), 'g'.repeat(32), SESSION + ', ' + SESSION, 42]) {
    const out = await u.call('status', { token: ticket, session });
    assert.deepEqual([out.status, out.payload.error], [400, 'BAD_INPUT'], String(session));
  }
  assert.deepEqual(u.connector.calls, []);
  assert.equal((await u.call('status', { token: ticket })).status, 200);
});

test('only a live ticket reaches the engine; the install token may only say hello, and a job ticket may never say it', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const ticket = u.connector.lastTickets[0].token;
  const unknown = await u.call('status', { token: hex(32) });
  assert.deepEqual(unknown, { status: 403, payload: { error: 'BINDING_UNKNOWN', detail: ERRORS.BINDING_UNKNOWN.message } });
  for (const authorization of ['', 'Bearer ' + ticket.toUpperCase(), 'Bearer ' + ticket + ' ', 'bearer ' + ticket, 'Basic ' + ticket, ticket])
    assert.equal((await u.call('status', { authorization })).payload.error, 'BINDING_UNKNOWN', JSON.stringify(authorization.slice(0, 7)));
  for (const route of CONNECTOR_ROUTES.filter(name => name !== 'hello'))
    assert.equal((await u.call(route, { token: u.connector.install.codex })).payload.error, 'BINDING_UNKNOWN', route);
  assert.equal((await u.call('hello', { token: ticket, body: { client: 'codex', clientName: 'codex-mcp-client' } })).payload.error, 'BINDING_UNKNOWN');
  assert.deepEqual(u.connector.calls, []);
  assert.deepEqual(await u.call('hello', { token: u.connector.install.codex, body: { client: 'codex', clientName: 'codex-mcp-client' } }),
    { status: 200, payload: { received: true } });
  assert.deepEqual(await u.call('no-such-route', { token: ticket }), { status: 404, payload: { error: 'NOT_FOUND' } });
});

test('a ticket reaches only its own job: the engine gets the binding the ticket names, and a body cannot name another job, binding or session', async t => {
  const u = unit(t);
  const a = u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  u.connector.seed('job-b', 'P3RX7D', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const ticket = u.connector.tokenOf(a);
  for (const extra of [{ job: 'P3RX7D' }, { jobId: 'job-b' }, { binding: { jobId: 'job-b' } }, { session: { sha256: 'a'.repeat(64) } }, { bindingId: 'other' }])
    assert.equal((await u.call('status', { token: ticket, body: extra })).payload.error, 'BAD_INPUT', JSON.stringify(extra));
  assert.equal((await u.call('status', { token: ticket })).status, 200);
  assert.deepEqual(u.connector.calls.map(call => call.binding), [{ jobId: 'job-a', bindingId: a, client: 'codex', scopes: ['read', 'note', 'build'] }]);
  assert.deepEqual(u.connector.calls[0].args, { session: { sha256: sha(SESSION), clientName: null, clientVersion: null, family: null } });
});

test('each ticket route takes only its own fields, each of its type; a write without a lease is NO_LEASE_HERE before the engine is asked', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const token = u.connector.lastTickets[0].token, lease = hex(32), fingerprint = hex(32);
  const good = { status: {}, 'take-step': { reportedModel: 'gpt-6.2-sol', lease }, 'read-task': { lease, part: 2 },
    'save-file': { lease, path: 'index.js', content: 'module.exports = 1;\r\n' }, checkpoint: { lease, fingerprint },
    'report-stop': { lease, reason: 'usage_limit', detail: 'Plan limit reached.' }, finish: { lease, fingerprint }, 'add-note': { text: 'A note.' } };
  for (const [route, body] of Object.entries(good)) {
    const out = await u.call(route, { token, body });
    assert.equal(out.status, 200, route + ' ' + JSON.stringify(out.payload));
    assert.deepEqual(u.connector.calls.at(-1).args, { session: { sha256: sha(SESSION), clientName: null, clientVersion: null, family: null }, ...body });
  }
  // The first part when none is named.
  await u.call('read-task', { token, body: { lease } });
  assert.equal(u.connector.calls.at(-1).args.part, 1);
  const calls = u.connector.calls.length;
  const bad = [['status', { lease: lease.toUpperCase() }], ['status', { lease: 'a'.repeat(63) }], ['take-step', { reportedModel: 42 }],
    ['read-task', { part: 0 }], ['read-task', { part: 513 }], ['read-task', { part: 1.5 }], ['read-task', { part: '1' }],
    ['save-file', { lease, path: 'index.js' }], ['save-file', { lease, content: '' }], ['save-file', { lease, path: 3, content: '' }],
    ['checkpoint', { lease, fingerprint: 'F'.repeat(64) }], ['report-stop', { lease, reason: 'tired' }], ['report-stop', { lease }],
    ['finish', { lease }], ['finish', { lease, fingerprint, claims: [] }], ['add-note', {}], ['add-note', { text: ['a'] }],
    ['add-note', { text: 'A note.', lease }], ['status', []], ['status', null], ['status', 'text']];
  for (const [route, body] of bad) assert.equal((await u.call(route, { token, body })).payload.error, 'BAD_INPUT', route + ' ' + JSON.stringify(body));
  for (const [route, body] of [['save-file', { path: 'index.js', content: 'x' }], ['checkpoint', {}], ['report-stop', { reason: 'cannot_finish' }],
      ['finish', { fingerprint }]])
    assert.deepEqual(await u.call(route, { token, body }), { status: 409, payload: { error: 'NO_LEASE_HERE', detail: ERRORS.NO_LEASE_HERE.message } }, route);
  assert.equal(u.connector.calls.length, calls);
});

test('the engine\'s refusals keep their code, status and plain detail; anything else is 500 with no detail, logged by code only', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const token = u.connector.lastTickets[0].token;
  for (const [code, { http }] of Object.entries(ERRORS).filter(([, entry]) => Number.isInteger(entry.http))) {
    u.engine.connectorStatus = async () => { throw new JobRefused(code, 'A plain detail for ' + code + '.'); };
    assert.deepEqual(await u.call('status', { token }), { status: http, payload: { error: code, detail: 'A plain detail for ' + code + '.' } }, code);
    u.engine.connectorStatus = async () => { throw new JobRefused(code); };
    assert.deepEqual(await u.call('status', { token }), { status: http, payload: { error: code, detail: ERRORS[code].message } }, code);
  }
  const path = ['C:', 'Users', 'quillfeather', 'secret.txt'].join(BACKSLASH);
  for (const error of [new JobRefused('STALE_REVISION', 'An owner code ' + path), Object.assign(Error('NOT_BUILT: connectorStatus'), { code: 'NOT_BUILT' }),
      Error('Something at ' + path), new JobRefused('APP_NOT_RUNNING')]) {
    u.engine.connectorStatus = async () => { throw error; };
    assert.deepEqual(await u.call('status', { token }), { status: 500, payload: { error: 'INTERNAL' } }, error.message);
  }
  assert.deepEqual(u.logs, ['connector status: STALE_REVISION', 'connector status: NOT_BUILT', 'connector status: ERROR', 'connector status: APP_NOT_RUNNING']);
  // An answer that would carry the ticket or the session id back, or that is not an object, is never sent.
  for (const result of [{ echo: token }, { session: SESSION }, null, 'text', [1]]) {
    u.engine.connectorStatus = async () => result;
    assert.deepEqual(await u.call('status', { token }), { status: 500, payload: { error: 'INTERNAL' } }, JSON.stringify(result)?.slice(0, 20));
  }
  assert.deepEqual(secretsIn(u, [token]), []);
});

test('each binding gets 120 calls a minute and 2,000 an hour, each install token too; a refused call does not count', async t => {
  const u = unit(t);
  const a = u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + 4 * HOUR));
  const b = u.connector.seed('job-b', 'P3RX7D', 'codex', iso(u.now() + 4 * HOUR));
  await u.service.start(ORIGIN);
  const [ta, tb] = [u.connector.tokenOf(a), u.connector.tokenOf(b)];
  for (let i = 0; i < LIMITS.callsPerMinute; i++) assert.equal((await u.call('status', { token: ta })).status, 200, String(i));
  assert.deepEqual(await u.call('status', { token: ta }), { status: 429, payload: { error: 'RATE_LIMITED', detail: ERRORS.RATE_LIMITED.message } });
  assert.equal((await u.call('status', { token: tb })).status, 200);
  u.advance(MINUTE + 1);
  assert.equal((await u.call('status', { token: ta })).status, 200);
  let made = LIMITS.callsPerMinute + 1;
  while (made < LIMITS.callsPerHour) {
    if (made % LIMITS.callsPerMinute === 0) u.advance(MINUTE + 1);
    assert.equal((await u.call('status', { token: ta })).status, 200, String(made));
    made++;
  }
  u.advance(MINUTE + 1);
  assert.equal((await u.call('status', { token: ta })).payload.error, 'RATE_LIMITED');
  u.advance(HOUR);
  assert.equal((await u.call('status', { token: ta })).status, 200);
  const install = u.connector.install.claude, hello = { client: 'claude', clientName: 'claude-code' };
  for (let i = 0; i < LIMITS.callsPerMinute; i++) assert.equal((await u.call('hello', { token: install, body: hello })).status, 200);
  assert.equal((await u.call('hello', { token: install, body: hello })).payload.error, 'RATE_LIMITED');
});

test('hello stores only a bounded, screened name and version; a mismatch shows on Connect AIs; the engine gets the session\'s reported family', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const install = u.connector.install.codex, ticket = u.connector.lastTickets[0].token;
  const hello = async (fields, session = hex(16)) => ({ session, out: await u.call('hello', { token: install, session, body: { client: 'codex', ...fields } }) });
  const heard = async () => (await u.service.connectAis()).codex;
  const plain = await hello({ clientName: 'codex-mcp-client', clientVersion: '0.150.0', protocolVersion: '2025-11-25', mismatch: false });
  assert.deepEqual(plain.out, { status: 200, payload: { received: true } });
  assert.deepEqual(await heard(), { lastHeardAt: iso(u.now()), clientName: 'codex-mcp-client', clientVersion: '0.150.0', mismatch: false,
    routes: (await heard()).routes });
  const address = 'quill' + AT + 'example.invalid';
  const profile = ['C:', 'Users', 'quillfeather', 'x'].join(BACKSLASH);
  const screened = ['codex for ' + address, 'codex sk-ant-' + 'a'.repeat(24), 'codex' + String.fromCharCode(0x202e) + 'x', 'codex' + String.fromCharCode(0x200b),
    'codex' + String.fromCharCode(0x2028), 'codex at ' + profile, 'codex on brasslantern7', 'codex for QuillFeather', 'codex\nline',
    'codex 123e4567-e89b-42d3-a456-426614174000'];
  for (const name of screened) {
    await hello({ clientName: name, clientVersion: 'v' + address });
    const now = await heard();
    assert.deepEqual([now.clientName, now.clientVersion], ['unknown', 'unknown'], JSON.stringify(name));
  }
  await hello({ clientName: 'codex' + 'y'.repeat(100), clientVersion: '1.'.repeat(30) });
  assert.deepEqual([(await heard()).clientName.length, (await heard()).clientVersion.length], [LIMITS.helloNameChars, LIMITS.helloVersionChars]);
  // Claude Code using the Codex entry: the name is kept, the mismatch shows, and the engine is told the session's family,
  // also when the screens store the name as unknown.
  const mistaken = await hello({ clientName: 'claude-code', clientVersion: '2.1.332', mismatch: false });
  assert.equal((await heard()).mismatch, true);
  await u.call('status', { token: ticket, session: mistaken.session });
  assert.deepEqual(u.connector.calls.at(-1).args.session, { sha256: sha(mistaken.session), clientName: 'claude-code', clientVersion: '2.1.332', family: 'claude' });
  const hidden = await hello({ clientName: 'claude-code for ' + address });
  await u.call('status', { token: ticket, session: hidden.session });
  assert.deepEqual(u.connector.calls.at(-1).args.session, { sha256: sha(hidden.session), clientName: 'unknown', clientVersion: null, family: 'claude' });
  await u.call('status', { token: ticket, session: plain.session });
  assert.equal(u.connector.calls.at(-1).args.session.family, 'codex');
  for (const body of [{ client: 'claude' }, { client: 'codex', other: 1 }, { client: 'codex', mismatch: 'yes' }, { client: 'codex', clientName: 7 }, {}])
    assert.equal((await u.call('hello', { token: install, body })).payload.error, 'BAD_INPUT', JSON.stringify(body));
  // What a connector sends before its client reported a value: null fields, accepted and kept as nothing reported.
  assert.equal((await u.call('hello', { token: install, body: { client: 'codex', clientName: null, clientVersion: null, protocolVersion: null, mismatch: null } })).status, 200);
  assert.deepEqual([(await heard()).clientName, (await heard()).mismatch], [null, false]);
  assert.equal(u.logs.join('\n').includes('quill'), false);
  assert.deepEqual(secretsIn(u, [install, ticket]), []);
});

// ---------- Connect AIs ----------

test('Connect AIs answers from memory with the setup\'s values for this data folder; the folder button prepares only through the setup', async t => {
  const u = unit(t);
  await u.service.start(ORIGIN);
  const view = await u.service.connectAis();
  assert.deepEqual(Object.keys(view), ['available', 'problem', 'texts', 'codex', 'claude']);
  assert.deepEqual([view.available, view.problem, view.texts], [true, null, u.values.ROUTE_TEXTS]);
  assert.deepEqual(view.codex, { lastHeardAt: null, clientName: null, clientVersion: null, mismatch: false, routes: {
    desktop: { name: 'spiralmesh', type: 'STDIO', command: 'node', argument: 'spiralmesh-codex.mjs', oneLine: '"node" "spiralmesh-codex.mjs"' },
    cli: { line: 'codex mcp add spiralmesh -- "node" "spiralmesh-codex.mjs"' },
    folder: { path: u.values.folderConfig('codex', u.values.connectorPaths({ dataDir: u.dataDir })).folder, prepared: false } } });
  assert.deepEqual([view.claude.routes.desktop, view.claude.routes.cli.line], [null, 'claude mcp add spiralmesh -- "node" "spiralmesh-claude.mjs"']);
  assert.ok(u.values.seen.paths.every(dataDir => dataDir === u.dataDir));
  const prepared = await u.service.prepareFolder('codex');
  assert.deepEqual(prepared, { prepared: true, folder: view.codex.routes.folder.path, next: ['Open the app in ' + view.codex.routes.folder.path + '.'] });
  assert.equal((await u.service.connectAis()).codex.routes.folder.prepared, true);
  const project = u.values.folderConfig('claude', u.values.connectorPaths({ dataDir: u.dataDir }));
  fs.mkdirSync(path.dirname(project.filename), { recursive: true });
  fs.writeFileSync(project.filename, 'the person\'s own settings\n');
  assert.deepEqual(await u.service.prepareFolder('claude'), { __status: 409, payload: { error: 'FOLDER_NOT_PREPARED', detail: 'A different file is already there.' } });
  assert.equal(fs.readFileSync(project.filename, 'utf8'), 'the person\'s own settings\n');
  assert.equal((await u.service.connectAis()).claude.routes.folder.prepared, false);
  await assert.rejects(u.service.prepareFolder('grok'), /Unknown client/);
  // A value the setup cannot give (a package path Command Prompt would change) is a plain reason on the page, not a failure.
  const failing = { ...u.values, commandLine: () => { throw Error('This folder path holds a character that Command Prompt would change.'); } };
  const other = unit(t, { setup: failing });
  await other.service.start(ORIGIN);
  assert.deepEqual((await other.service.connectAis()).codex.routes.cli,
    { line: null, problem: 'This folder path holds a character that Command Prompt would change.' });
});

// ---------- the server: routes, owner-route isolation, Connect AIs and consent ----------

async function workspace(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(scratch, 'app-'));
  const logs = [];
  const app = await createApp({ projectWorkspace: true, dataDir, store: new MemoryStore(), workers: {}, log: line => logs.push(line), ...options });
  const connector = installStandIn(app.engine);
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const origin = new URL(url).origin;
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const owner = async (method, route, body) => {
    const response = await fetch(new URL(route, url), { method, headers: { cookie, origin, 'content-type': 'application/json',
      ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}) }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: response.status, payload: await response.json() };
  };
  const ticket = async (method, route, token, body) => {
    const response = await fetch(new URL(route, url), { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token,
      [SESSION_HEADER]: SESSION }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
    return { status: response.status, payload: await response.json() };
  };
  return { app, engine: app.engine, connector, dataDir, logs, url, cookie, sid: cookie.split('=')[1], owner, ticket };
}
const OPENAI = { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1', label: 'OpenAI gpt-6.2-sol (cloud replacement)',
  capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000 };
const ANTHROPIC = { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', label: 'Anthropic claude-opus-5-5 (cloud reviewer)',
  capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000 };
const madeUpKey = provider => 'review-only-inert-' + provider + '-value-' + hex(6);

test('the connector routes answer before the cookie check and only with a ticket; the pairing routes are gone; the page learns that a Start can run', async t => {
  const w = await workspace(t);
  const { bindingId } = w.connector.bind('job-a', 'K7QM42', 'codex', iso(Date.now() + HOUR));
  const file = JSON.parse(fs.readFileSync(path.join(w.dataDir, 'connector', 'codex.json'), 'utf8'));
  assert.deepEqual([file.version, file.origin, file.client], [2, new URL(w.url).origin, 'codex']);
  const token = file.jobs[0].ticket;
  assert.equal(w.connector.tokens.get(sha(token)), bindingId);
  assert.deepEqual(await w.ticket('POST', '/api/connector/status', token), { status: 200, payload: { format: 'stand-in', method: 'connectorStatus' } });
  assert.deepEqual((await w.ticket('GET', '/api/connector/status', token)).status, 405);
  assert.equal((await w.ticket('POST', '/api/connector/status', hex(32))).payload.error, 'BINDING_UNKNOWN');
  for (const route of ['/api/terminal/task', '/api/terminal/reply', '/api/terminal/checkpoint'])
    assert.deepEqual([(await w.ticket('POST', route, token)).status, (await w.owner('POST', route, {})).status], [401, 404], route);
  assert.deepEqual(await w.owner('POST', '/api/jobs/job-a/attempts/a1/terminal', { client: 'codex' }), { status: 404, payload: { error: 'NOT_FOUND' } });
  assert.equal((await w.owner('GET', '/api/jobs/job-a/attempts/a1/terminal')).status, 404);
  const state = (await w.owner('GET', '/api/state')).payload;
  assert.deepEqual([state.nativeStartAvailable, Object.hasOwn(state, 'terminalAvailable')], [true, false]);
  assert.equal(fs.existsSync(path.join(w.dataDir, 'terminal')), false);
  assert.deepEqual(refused, []);
});

test('a ticket reaches no owner route: each answers NOT_A_PERSON and changes nothing', async t => {
  const w = await workspace(t);
  w.connector.bind('job-a', 'K7QM42', 'codex', iso(Date.now() + HOUR));
  const token = JSON.parse(fs.readFileSync(path.join(w.dataDir, 'connector', 'codex.json'), 'utf8')).jobs[0].ticket;
  const before = JSON.stringify(w.engine.state);
  const posts = ['consent', 'continue', 'stop', 'resume', 'retry', 'decide', 'revise-draft', 'interruption', 'edit', 'paste', 'children',
    'requirement-card', 'native-recovery', 'connector/stop', 'connector/revoke', 'connector/reconnect'].map(action => '/api/jobs/job-a/' + action)
    .concat(['/api/jobs', '/api/connections', '/api/connections/c1/key', '/api/connections/c1/test', '/api/connections/c1/forget-key',
      '/api/connections/c1/remove', '/api/settings/claude-sign-in', '/api/stop-all', '/api/verify', '/api/connect-ais/folder',
      '/api/source-recovery/setup/image', '/api/project-check-preview']);
  const gets = ['/api/state', '/api/jobs/job-a', '/api/jobs/job-a/receipt', '/api/jobs/job-a/checkpoint', '/api/jobs/job-a/attempts/a1/prompt',
    '/api/jobs/job-a/artifacts/1/download', '/api/connect-ais', '/api/source-recovery/readiness'];
  for (const [method, routes] of [['POST', posts], ['GET', gets]]) for (const route of routes) {
    const out = await w.ticket(method, route, token, { client: 'codex', confirmed: true, attemptId: 'a1', then: 'next' });
    assert.deepEqual([out.status, out.payload.error], [401, 'NOT_A_PERSON'], method + ' ' + route);
  }
  assert.equal(JSON.stringify(w.engine.state), before);
  assert.deepEqual(w.connector.calls, []);
});

test('controlled and non-workspace launch profiles have no connector service: no Start, no connector route, no Connect AIs, no connector folder', async t => {
  for (const options of [{ offlineOnly: true }, { projectWorkspace: false }]) {
    const w = await workspace(t, options);
    assert.equal((await w.owner('GET', '/api/state')).payload.nativeStartAvailable, false);
    assert.deepEqual((await w.ticket('POST', '/api/connector/status', hex(32))).payload.error, 'CONNECTOR_UNAVAILABLE');
    assert.deepEqual(await w.owner('GET', '/api/connect-ais'), { status: 403, payload: { error: 'OFFLINE_ONLY' } });
    assert.deepEqual((await w.owner('POST', '/api/connect-ais/folder', { client: 'codex', confirmed: true })).payload.error, 'OFFLINE_ONLY');
    assert.equal(fs.existsSync(path.join(w.dataDir, 'connector')), false, JSON.stringify(options));
    assert.equal(w.connector.rotations, 0);
  }
});

test('Connect AIs runs no external program: ten reads call neither the Claude Code check nor the Docker check, and Recheck runs each once', async t => {
  const w = await workspace(t);
  const key = madeUpKey('anthropic');
  const reviewer = (await w.owner('POST', '/api/connections', { ...ANTHROPIC, key })).payload;
  const [machine, claude] = [globalThis.__bMachine.calls, globalThis.__bClaude.calls];
  let view;
  for (let i = 0; i < 10; i++) view = await w.owner('GET', '/api/connect-ais');
  assert.deepEqual([globalThis.__bMachine.calls - machine, globalThis.__bClaude.calls - claude], [0, 0]);
  assert.equal(view.status, 200);
  assert.deepEqual(view.payload.apiKeys, { openai: { connected: false, rekey: null }, anthropic: { connected: true, rekey: null } });
  assert.deepEqual(Object.keys(view.payload), ['available', 'problem', 'texts', 'codex', 'claude', 'apiKeys']);
  assert.equal(JSON.stringify(view.payload).includes(key), false);
  // A key the memory-only vault no longer holds (as after a restart) is not connected, and its connection takes it again.
  await w.app.vault.remove(w.engine.state.connections[reviewer.id].keyHandle);
  assert.deepEqual((await w.owner('GET', '/api/connect-ais')).payload.apiKeys.anthropic, { connected: false, rekey: reviewer.id });
  await w.owner('POST', '/api/connections/' + reviewer.id + '/forget-key', {});
  assert.deepEqual((await w.owner('GET', '/api/connect-ais')).payload.apiKeys.anthropic, { connected: false, rekey: reviewer.id });
  assert.equal((await w.owner('GET', '/api/source-recovery/readiness?refresh=1')).status, 200);
  assert.deepEqual([globalThis.__bMachine.calls - machine, globalThis.__bClaude.calls - claude], [1, 1]);
  const folder = await w.owner('POST', '/api/connect-ais/folder', { client: 'claude', confirmed: true });
  assert.deepEqual([folder.status, folder.payload.prepared], [200, true]);
  for (const body of [{ client: 'claude' }, { client: 'claude', confirmed: 'yes' }, { client: 'grok', confirmed: true }, { client: 'codex', confirmed: true, extra: 1 }])
    assert.equal((await w.owner('POST', '/api/connect-ais/folder', body)).payload.error, 'SETUP_CONSENT', JSON.stringify(body));
  assert.deepEqual(refused, []);
});

// A Codex first connector card (design 3.1) as the engine stores it: Codex in the person's own app first, the OpenAI API as
// its backup (or none, or an alternate the person's button hands to), the Anthropic reviewer.
function codexFirst(w, { openai, anthropic, backupLane = 'openai_api', apiAlternate = null }) {
  w.engine.state.connections.cx = { id: 'cx', kind: 'manual', label: 'Codex in your own app', capabilities: ['build'], model: 'connector-codex',
    modelKnown: false, connector: { client: 'codex', company: 'openai' } };
  const recoveryTrial = { policy: 'rc-connector-v1', firstLane: 'codex', primary: 'cx', primaryProvider: 'openai_codex_connector', primaryModel: null,
    backupLane, backup: backupLane === 'openai_api' ? openai : null, apiAlternate, codex: 'cx', readers: [], reviewer: anthropic,
    controlledInterruption: false };
  w.engine.state.jobs.j = { id: 'j', rootId: 'j', status: 'draft', revision: 1, grants: [], attempts: [], events: [], recoveryTrial,
    allowedConnections: ['cx', anthropic, ...[openai, apiAlternate].filter(Boolean)] };
  return recoveryTrial;
}

test('a Codex first connector card is not refused as the removed Codex route: revise-draft reaches the engine, Agree records plain consent, and its Start answers RECOVERY_SCOPE; an earlier Codex card stays refused', async t => {
  const w = await workspace(t);
  const openai = (await w.owner('POST', '/api/connections', { ...OPENAI, key: madeUpKey('openai') })).payload.id;
  const anthropic = (await w.owner('POST', '/api/connections', { ...ANTHROPIC, key: madeUpKey('anthropic') })).payload.id;
  codexFirst(w, { openai, anthropic });
  const revisions = [], consents = [];
  w.engine.reviseDraft = async (sid, id) => { revisions.push([sid, id]); return { job: { id }, card: {} }; };
  w.engine.consent = async (sid, id, body) => { consents.push([sid, id, body]); return { id, consented: consents.length }; };
  const revised = await w.owner('POST', '/api/jobs/j/revise-draft', { builder: 'cx', recoveryTrial: 'rc-connector-v1', expectedRevision: 1 });
  assert.deepEqual([revised.status, revisions], [200, [[w.sid, 'j']]]);
  const agreed = await w.owner('POST', '/api/jobs/j/consent', { cardDigest: 'stand-in', expectedRevision: 1 });
  assert.deepEqual([agreed.status, agreed.payload], [200, { id: 'j', consented: 1 }]);
  assert.deepEqual(consents, [[w.sid, 'j', { cardDigest: 'stand-in', expectedRevision: 1 }]]);
  const started = await w.owner('POST', '/api/jobs/j/native-recovery', { attemptId: 'a1', expectedRevision: 1, controlledInterruption: false });
  assert.deepEqual(started, { status: 409, payload: { error: 'RECOVERY_SCOPE', detail: 'This job\'s card names no AI that SPIRALMESH starts.' } });
  // An earlier release's card with Codex first (a ChatGPT plan, or no provider named) is still the removed route everywhere.
  for (const recoveryTrial of [{ policy: 'rc-native-local-v1', primaryProvider: 'openai_chatgpt_plan', primary: 'cx', controlledInterruption: false },
      { policy: 'rc-native-local-v1', primary: 'cx' }, { policy: 'rc-connector-v2', firstLane: 'codex', primary: 'cx' }]) {
    w.engine.state.jobs.j.recoveryTrial = recoveryTrial;
    for (const [route, body] of [['revise-draft', { builder: 'cx', expectedRevision: 1 }], ['consent', { cardDigest: 'stand-in', expectedRevision: 1 }],
        ['native-recovery', { attemptId: 'a1', expectedRevision: 1, controlledInterruption: false }]])
      assert.equal((await w.owner('POST', '/api/jobs/j/' + route, body)).payload.error, 'CODEX_ROUTE_REMOVED', route + ' ' + JSON.stringify(recoveryTrial));
  }
  assert.deepEqual([revisions.length, consents.length], [1, 1]);
});

test('Agree on a Codex first card needs the reviewer\'s Anthropic key, the key of any OpenAI API worker on the card, and Docker ready; it never starts Claude Code', async t => {
  const w = await workspace(t);
  const keys = { openai: madeUpKey('openai'), anthropic: madeUpKey('anthropic') };
  const openai = (await w.owner('POST', '/api/connections', { ...OPENAI, key: keys.openai })).payload.id;
  const anthropic = (await w.owner('POST', '/api/connections', { ...ANTHROPIC, key: keys.anthropic })).payload.id;
  const consents = [];
  w.engine.consent = async (sid, id) => { consents.push(id); return { id, consented: consents.length }; };
  const agree = body => w.owner('POST', '/api/jobs/j/consent', { cardDigest: 'stand-in', expectedRevision: 1, ...body });
  const forget = id => w.owner('POST', '/api/connections/' + id + '/forget-key', {});
  const retype = (id, provider) => w.owner('POST', '/api/connections/' + id + '/key', { key: keys[provider] });
  const notReady = { status: 409, payload: { error: 'RECOVERY_SCOPE', detail: CONNECT_AIS_TEXTS.connectorKeysNotReady } };
  codexFirst(w, { openai, anthropic });
  assert.equal((await agree()).status, 200);
  await forget(openai);
  assert.deepEqual(await agree(), notReady);
  await retype(openai, 'openai');
  await forget(anthropic);
  assert.deepEqual(await agree(), notReady);
  await retype(anthropic, 'anthropic');
  globalThis.__bMachine.docker = false;
  try {
    assert.deepEqual(await agree(), { status: 409, payload: { error: 'PREREQUISITE_MISSING',
      detail: 'The protected checks need Docker Desktop, and it is not ready. Start Docker Desktop and press Recheck setup, then agree again.' } });
  } finally { globalThis.__bMachine.docker = true; }
  for (const body of [{ startNative: true }, { claudeSignIn: 'plan', claudeBilling: 'plan' }, { subscriptionOnlyConfirmed: true }])
    assert.deepEqual(await agree(body), { status: 409, payload: { error: 'RECOVERY_SCOPE', detail: 'This job\'s card names no AI that SPIRALMESH starts.' } });
  assert.equal(consents.length, 1);
  // Codex first with no API worker on the card needs only the reviewer's key; an API alternate on the card needs its key too.
  await forget(openai);
  codexFirst(w, { openai, anthropic, backupLane: 'none' });
  assert.equal((await agree()).status, 200);
  codexFirst(w, { openai, anthropic, backupLane: 'none', apiAlternate: openai });
  assert.deepEqual(await agree(), notReady);
  assert.equal(consents.length, 2);
  // The engine's refusal of a 33rd live binding of one client keeps its code.
  await retype(openai, 'openai');
  w.engine.consent = async () => { throw new JobRefused('CONNECTOR_JOBS_FULL', 'Codex is connected to 32 running jobs. Finish or disconnect one, then approve again.'); };
  assert.deepEqual(await agree(), { status: 409, payload: { error: 'CONNECTOR_JOBS_FULL',
    detail: 'Codex is connected to 32 running jobs. Finish or disconnect one, then approve again.' } });
  for (const value of Object.values(keys)) assert.equal(w.logs.join('\n').includes(value), false);
});

test('the person\'s connector buttons reach the engine with the launch-link session and exactly their fields', async t => {
  const w = await workspace(t);
  const seen = [];
  w.engine.connectorStopByPerson = async (ctx, id, args) => { seen.push(['stop', ctx, id, args]); return { id }; };
  w.engine.connectorRevoke = async (ctx, id, args) => { seen.push(['revoke', ctx, id, args]); return { id }; };
  w.engine.connectorReconnect = async (ctx, id, args) => { seen.push(['reconnect', ctx, id, args]); return { id }; };
  for (const then of protocol.STOP_THEN) assert.equal((await w.owner('POST', '/api/jobs/j/connector/stop', { attemptId: 'att-0007', then })).status, 200);
  assert.equal((await w.owner('POST', '/api/jobs/j/connector/revoke', { client: 'codex' })).status, 200);
  assert.equal((await w.owner('POST', '/api/jobs/j/connector/reconnect', { client: 'claude' })).status, 200);
  assert.deepEqual(seen, [...protocol.STOP_THEN.map(then => ['stop', w.sid, 'j', { attemptId: 'att-0007', then }]),
    ['revoke', w.sid, 'j', { client: 'codex' }], ['reconnect', w.sid, 'j', { client: 'claude' }]]);
  for (const [action, body] of [['stop', { attemptId: 'att-0007' }], ['stop', { attemptId: 'att-0007', then: 'later' }], ['stop', { attemptId: '../x', then: 'next' }],
      ['stop', { attemptId: 'att-0007', then: 'next', revision: 3 }], ['revoke', { client: 'grok' }], ['revoke', {}], ['reconnect', { client: 'codex', scopes: ['build'] }],
      ['reconnect', []]])
    assert.equal((await w.owner('POST', '/api/jobs/j/connector/' + action, body)).payload.error, 'BAD_CONTENT', action + ' ' + JSON.stringify(body));
  assert.equal(seen.length, 5);
  w.engine.connectorStopByPerson = async () => { throw new JobRefused('STALE_STEP', 'That step changed. Open the job again.'); };
  assert.deepEqual(await w.owner('POST', '/api/jobs/j/connector/stop', { attemptId: 'att-0007', then: 'next' }),
    { status: 409, payload: { error: 'STALE_STEP', detail: 'That step changed. Open the job again.' } });
  w.engine.connectorRevoke = async () => { throw Object.assign(Error('NOT_BUILT: connectorRevoke'), { code: 'NOT_BUILT' }); };
  assert.deepEqual(await w.owner('POST', '/api/jobs/j/connector/revoke', { client: 'codex' }), { status: 500, payload: { error: 'INTERNAL' } });
});

test('Agree and start starts Claude Code on a connector card whose first AI is Claude Code, and on no connector card whose first AI is Codex', async () => {
  const claudeFirst = { policy: 'rc-connector-v1', firstLane: 'claude_code', primary: 'claude', primaryProvider: claudeProvider, primaryModel: claudeModel,
    primarySignIn: claudeSignInRule, controlledInterruption: false, backupLane: 'codex', backup: 'cx', codex: 'cx', apiAlternate: null, readers: [], reviewer: 'r' };
  const job = { id: 'rc', status: 'draft', revision: 3, attempts: [], recoveryTrial: claudeFirst };
  const history = [];
  const engine = { state: { jobs: { rc: job }, connections: {} }, view: () => job,
    consent: async () => { history.push('consent'); job.status = 'running'; job.inflight = 'first'; job.attempts.push({ id: 'first', connectionId: 'claude', state: 'sent' }); job.revision++; return job; } };
  const recovery = { start: async (sid, id, scope, claudeKey, payer) => { history.push({ id, ...scope, claudeKey, payer }); return { started: true }; } };
  const body = { startNative: true, claudeSignIn: 'api_key', claudeBilling: 'api_key' };
  assert.equal(await consentAndStart(engine, recovery, 'person', 'rc', body, 'one supplier', 'one binding'), job);
  assert.deepEqual(history, ['consent', { id: 'rc', attemptId: 'first', expectedRevision: 4, controlledInterruption: false, claudeSignIn: 'api_key',
    claudeBilling: 'api_key', claudeKey: 'one supplier', payer: 'one binding' }]);
  history.length = 0;
  job.status = 'draft';
  job.recoveryTrial = { ...claudeFirst, firstLane: 'codex', primaryProvider: 'openai_codex_connector', primaryModel: null, primarySignIn: undefined };
  for (const start of [{ startNative: true }, body])
    assert.deepEqual(await consentAndStart(engine, recovery, 'person', 'rc', start),
      { __status: 409, payload: { error: 'RECOVERY_SCOPE', detail: 'This job\'s card names no AI that SPIRALMESH starts.' } }, JSON.stringify(start));
  assert.deepEqual(history, []);
});

// ---------- the recovery service on a connector card ----------

// A connector card waiting for its Start (or another card), with a stand-in engine and stand-in attempt files, as
// test/b9-launch-refusals.test.js builds them: the reviewer's and the alternate's keys in a stand-in vault, the card's view
// ready or not, an authority whose deadline is four hours away, and a Claude Code stand-in that claims its launch and records
// how long it may run.
function startCard(t, recoveryTrial, { keys = ['reviewer-handle', 'alternate-handle'], ready = true, leaseHeld = false } = {}) {
  const root = fs.mkdtempSync(path.join(scratch, 'start-'));
  const example = rcExample();
  const job = { project: { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request }, revision: 1, inflight: 'a',
    autoContinue: true, allowedConnections: ['c', 'r', 'b'], recoveryTrial, attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
  const held = new Set(keys);
  const seen = { readiness: 0, prepared: 0, lease: 0, authority: 0, claims: [], runtime: [] };
  const engine = { state: { jobs: { j: job }, connections: { r: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', keyHandle: 'reviewer-handle' },
    b: { kind: 'openai_compat', keyHandle: 'alternate-handle' } } },
    vault: { has: async handle => held.has(handle), use: async handle => (held.has(handle) ? 'made-up-' + handle + '-value' : null), holds: handle => held.has(handle) },
    view: () => ({ connectorRoute: { recoveryReady: ready }, cloudRoute: { recoveryReady: ready } }),
    terminalTask: () => { seen.authority++; return { deadline: Date.now() + 4 * HOUR }; }, clock: Date.now,
    async claimNativeTrialStart(id, attemptId, record) { seen.claims.push(record); job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } }); },
    async receiveFilesystemInterruption() {} };
  const signInFor = choice => choice === 'plan' ? claudeSignIn('claude_login', 'firstParty', 'pro') : claudeSignIn('spiralmesh_key', 'firstParty');
  const service = recoveryService({ engine, environment: {}, connectors: { leaseHeld: () => { seen.lease++; return leaseHeld; } },
    attemptFiles: {
      prepare({ files }, validate) {
        seen.prepared++;
        validate?.();
        const directory = fs.mkdtempSync(path.join(root, 'attempt-'));
        for (const [name, text] of Object.entries(files)) {
          const file = path.join(directory, ...name.split('/'));
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, text);
        }
        return { directory, sealLaunch() {} };
      },
      observeSaved: () => ({ status: 'observed' }), async fenceAndCapture({ reconcile }) { await reconcile(); return { status: 'captured' }; } },
    readiness: async (bounded, options) => {
      seen.readiness++;
      const signIn = signInFor(options.claudeSignIn);
      options.payer.admit({ signIn, env: {}, helpers: {}, identity: options.payer.identify({}) });
      return { claude: { available: true, signedIn: true, signIn }, docker: { available: true }, local: { available: false }, review: { available: false } };
    },
    interactiveClaude: options => {
      seen.runtime.push(options.maxRuntimeMs);
      return { started: (async () => { await options.claimLaunch(options.approvedSignIn); })(), stop: async () => {} };
    } });
  t.after(() => service.close());
  return { job, seen, service };
}
const claudeFirstCard = (extra = {}) => ({ policy: 'rc-connector-v1', firstLane: 'claude_code', primary: 'c', primaryProvider: claudeProvider, primaryModel: claudeModel,
  primarySignIn: claudeSignInRule, controlledInterruption: false, backupLane: 'codex', backup: 'cx', codex: 'cx', apiAlternate: 'b', readers: [], reviewer: 'r', ...extra });
const keyStart = { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, claudeSignIn: 'api_key', claudeBilling: 'api_key' };

test('a Start refuses a connector card whose first AI is Codex before anything is checked', async t => {
  for (const firstLane of ['codex', undefined, 'claude']) {
    const card = startCard(t, { policy: 'rc-connector-v1', firstLane, primary: 'cx', primaryProvider: 'openai_codex_connector', primaryModel: null,
      backupLane: 'openai_api', backup: 'b', reviewer: 'r', controlledInterruption: false });
    assert.deepEqual(await card.service.start('owner', 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false }),
      { __status: 409, payload: { error: 'RECOVERY_SCOPE', detail: 'This job\'s card names no AI that SPIRALMESH starts.' } }, String(firstLane));
    assert.deepEqual(card.seen, { readiness: 0, prepared: 0, lease: 0, authority: 0, claims: [], runtime: [] }, String(firstLane));
  }
});

test('a Start takes a Claude Code first connector card as an approved route: the API key choice, the card\'s own keys and recovery check, and one launch of at most 30 minutes', async t => {
  const card = startCard(t, claudeFirstCard());
  assert.deepEqual(await card.service.start('owner', 'j', keyStart), { started: true, attemptId: 'a' });
  assert.deepEqual(card.seen.claims, [{ signIn: claudeSignIn('spiralmesh_key', 'firstParty'), billingAcknowledged: 'api_key' }]);
  assert.deepEqual(card.seen.runtime, [30 * MINUTE]);
  assert.ok(card.seen.lease >= 1);
  // The cloud card keeps its time limit as it was: the authority's deadline, here four hours away.
  const cloud = startCard(t, { policy: 'rc-native-cloud-v1', controlledInterruption: false, primary: 'c', primaryProvider: claudeProvider, primaryModel: claudeModel,
    primarySignIn: claudeSignInRule, backup: 'b', reviewer: 'r' });
  assert.deepEqual(await cloud.service.start('owner', 'j', keyStart), { started: true, attemptId: 'a' });
  assert.ok(cloud.seen.runtime[0] > 3 * HOUR, String(cloud.seen.runtime[0]));
  // The engine is asked about a connector lease on every card's Start, the cloud card's included.
  assert.ok(cloud.seen.lease >= 1);
  // Without an API worker on the card only the reviewer's key is needed.
  const alone = startCard(t, claudeFirstCard({ apiAlternate: null }), { keys: ['reviewer-handle'] });
  assert.deepEqual(await alone.service.start('owner', 'j', keyStart), { started: true, attemptId: 'a' });
});

test('a Start on a Claude Code first connector card refuses with the Connect AIs text when its keys are not held or its recovery is not ready', async t => {
  const notReady = { __status: 409, payload: { error: 'RECOVERY_SCOPE', detail: CONNECT_AIS_TEXTS.connectorKeysNotReady } };
  const unready = startCard(t, claudeFirstCard(), { ready: false });
  assert.deepEqual(await unready.service.start('owner', 'j', keyStart), notReady);
  assert.deepEqual([unready.seen.readiness, unready.seen.claims], [0, []]);
  for (const keys of [['reviewer-handle'], ['alternate-handle'], []]) {
    const card = startCard(t, claudeFirstCard(), { keys });
    assert.deepEqual(await card.service.start('owner', 'j', { ...keyStart, claudeSignIn: 'plan', claudeBilling: 'plan' }), notReady, keys.join());
    assert.deepEqual(card.seen.claims, [], keys.join());
  }
  // The cloud card's keys refusal names Connect AIs too.
  const cloud = startCard(t, { policy: 'rc-native-cloud-v1', controlledInterruption: false, primary: 'c', primaryProvider: claudeProvider, primaryModel: claudeModel,
    primarySignIn: claudeSignInRule, backup: 'b', reviewer: 'r' }, { keys: ['reviewer-handle'] });
  assert.deepEqual(await cloud.service.start('owner', 'j', keyStart), { __status: 409, payload: { error: 'RECOVERY_SCOPE', detail: CONNECT_AIS_TEXTS.cloudKeysNotReady } });
});

test('a Start never takes an attempt that a connector lease holds', async t => {
  const card = startCard(t, claudeFirstCard(), { leaseHeld: true });
  await assert.rejects(card.service.start('owner', 'j', keyStart), /CONNECTOR_HOLDS_ATTEMPT/);
  assert.deepEqual([card.seen.readiness, card.seen.prepared, card.seen.claims], [0, 0, []]);
});

test('the API key choice signs in Claude Code on the cloud card and on a Claude Code first connector card, and on no other card', () => {
  const body = { claudeSignIn: 'api_key', claudeBilling: 'api_key' };
  const choice = { choice: 'api_key', acknowledged: 'api_key' };
  assert.deepEqual(claudeStartTerms({ recoveryTrial: claudeFirstCard() }, body), choice);
  assert.deepEqual(claudeStartTerms({ recoveryTrial: { ...claudeFirstCard(), policy: 'rc-native-cloud-v1' } }, body), choice);
  for (const recoveryTrial of [{ ...claudeFirstCard(), policy: 'rc-native-local-v1' }, { ...claudeFirstCard(), policy: 'rc-connector-v2' },
      { ...claudeFirstCard(), firstLane: 'codex' }])
    assert.equal(claudeStartTerms({ recoveryTrial }, body).refusal?.payload.error, 'CLAUDE_SIGN_IN_CHOICE', JSON.stringify(recoveryTrial).slice(0, 60));
  assert.deepEqual(claudeStartTerms({ recoveryTrial: claudeFirstCard() }, { claudeSignIn: 'plan', claudeBilling: 'plan' }), { choice: 'plan', acknowledged: 'plan' });
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review S5 (missed mutant): each client's install token has its own rate budget, so one client's hellos never use up the
// other's.
test('the two install tokens have a rate budget each: Codex\'s hellos never use up Claude Code\'s', async t => {
  const u = unit(t);
  await u.service.start(ORIGIN);
  const hello = client => u.call('hello', { token: u.connector.install[client], body: { client, clientName: client === 'codex' ? 'codex-mcp-client' : 'claude-code' } });
  for (let i = 0; i < LIMITS.callsPerMinute; i++) assert.equal((await hello('codex')).status, 200, String(i));
  assert.equal((await hello('codex')).payload.error, 'RATE_LIMITED');
  assert.equal((await hello('claude')).status, 200);
});

// Review finding 2: a hello that quotes a ticket or an install token this service holds, in either case, is stored as unknown,
// so Connect AIs never shows one.
test('a hello that quotes a ticket or an install token is stored as unknown, and Connect AIs never shows it', async t => {
  const u = unit(t);
  u.connector.seed('job-a', 'K7QM42', 'codex', iso(u.now() + HOUR));
  await u.service.start(ORIGIN);
  const install = u.connector.install.codex, ticket = u.connector.lastTickets[0].token;
  for (const name of [ticket, ticket.toUpperCase(), install, u.connector.install.claude]) {
    assert.equal((await u.call('hello', { token: install, body: { client: 'codex', clientName: name, clientVersion: '1' } })).status, 200);
    const view = await u.service.connectAis();
    assert.deepEqual([view.codex.clientName, view.codex.clientVersion], ['unknown', '1']);
    assert.equal(JSON.stringify(view).toLowerCase().includes(name.toLowerCase()), false);
  }
  // A plain name is kept as before.
  await u.call('hello', { token: install, body: { client: 'codex', clientName: 'codex-mcp-client', clientVersion: '0.150.0' } });
  assert.equal((await u.service.connectAis()).codex.clientName, 'codex-mcp-client');
});

// Review finding 5: the launcher closes the app, which writes the stopped marker to both connector files, on Ctrl+C, a stop
// request, a closed console window (SIGHUP) and Ctrl+Break (SIGBREAK), so no live ticket stays on disk after such a close.
test('the launcher closes the app on Ctrl+C, a stop request, a closed console window and Ctrl+Break', () => {
  const launcher = fs.readFileSync(new URL('../bin/spiralmesh.mjs', import.meta.url), 'utf8');
  const listed = /const SHUTDOWN_SIGNALS = \[([^\]]*)\];/.exec(launcher);
  assert.ok(listed, 'the launcher names its shutdown signals in one list');
  assert.deepEqual([...listed[1].matchAll(/'([A-Z]+)'/g)].map(m => m[1]), ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']);
  assert.match(launcher, /for \(const signal of SHUTDOWN_SIGNALS\) process\.on\(signal, shutdown\);/);
  assert.equal(/process\.on\('SIG/.test(launcher), false, 'every signal goes through the one list');
  assert.match(launcher, /async function shutdown\(\) \{\r?\n  if \(closing\) return;\r?\n  closing = true;\r?\n  await app\.close\(\);/);
});

test('every process this file let run was the workspace\'s own folder-permission helper', () => {
  assert.deepEqual(refused, []);
});
