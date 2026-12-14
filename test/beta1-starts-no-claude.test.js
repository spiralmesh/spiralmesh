// SPIRALMESH Beta 1.1, slice S5 (design 1, ruling R7): in Beta 1 the earlier workbench starts no Claude Code. Its two routes
// that reach the older Start, POST /api/jobs/:id/native-recovery and POST /api/jobs/:id/consent with startNative, answer 409
// BETA1_STARTS_NO_CLAUDE before Claude Code is asked for its status and before any key is read, and the state says
// nativeStartAvailable false, so the page shows no Start box. Outside Beta 1 both routes check and start as before. Claude
// Code is a stand-in, as in test/b9-key-route.test.js: module hooks put a made-up status command behind the real sign-in
// check, the machine checks are stubbed, and the supervisor only records that it was asked. No process may start except the
// workspace's own folder-permission helper, so the real client is never run or asked for its sign-in. The keys are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'spiralmesh-beta1-no-claude-')));
const refused = [];
const permissionHelper = cp.execFileSync;
cp.execFileSync = (file, args, options) => {
  const folder = options?.env?.SPIRALMESH_TERMINAL_DIRECTORY;
  if (path.basename(String(file)).toLowerCase() === 'powershell.exe' && typeof folder === 'string' && path.resolve(folder).startsWith(scratch + path.sep))
    return permissionHelper(file, args, options);
  refused.push(path.basename(String(file)));
  throw Error('This test starts no process.');
};
for (const name of ['exec', 'execFile', 'execSync', 'spawn', 'spawnSync', 'fork'])
  cp[name] = () => { refused.push(name); throw Error('This test starts no process.'); };
syncBuiltinESMExports();

const KEY = 'review-only-inert-anthropic-value-a';
const statusReads = [];
// claude auth status as Claude Code reports a key in its environment. Each call is counted.
const statusCommand = { env: {}, settingsFile: path.join(scratch, 'no-claude-settings.json'), workRoot: scratch,
  executable: async () => 'stand-in-claude',
  run: async (exe, args, { env }) => {
    assert.deepEqual([exe, args], ['stand-in-claude', ['auth', 'status']]);
    statusReads.push(env.ANTHROPIC_API_KEY === KEY ? 'with the key' : 'without the key');
    return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' }) };
  } };
const src = new URL('../src/', import.meta.url).href;
const setup = await import(new URL('native-claude-setup.js', src).href);
const supervised = [];
globalThis.__beta1NoClaudeReadiness = options => setup.claudeReadiness({ ...options, ...statusCommand });
globalThis.__beta1NoClaudeInspect = options => setup.inspectClaude({ ...options, ...statusCommand });
globalThis.__beta1NoClaudeMachine = async () => ({ codex: { available: false, detail: 'Stand-in.' }, docker: { available: true, detail: 'Stand-in.' },
  local: { available: false, detail: 'Stand-in.' }, review: { available: false, detail: 'Stand-in.' } });
// The supervisor stand-in reads the key through the supplier it is handed, as the real one does, and launches nothing.
globalThis.__beta1NoClaudeSupervise = options => {
  supervised.push(options.signInChoice);
  return { started: (async () => { await options.apiKey?.(); })(), stop: async () => {} };
};
const wrappers = new Map([
  ['native-claude-setup.js', 'export const claudeReadiness=globalThis.__beta1NoClaudeReadiness;\nexport const inspectClaude=globalThis.__beta1NoClaudeInspect;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__beta1NoClaudeMachine;'],
  ['native-claude.js', 'export const superviseClaude=globalThis.__beta1NoClaudeSupervise;']].map(([name, body]) => {
  const url = new URL(name, src).href;
  return [url, 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(url) + ';\n' + body)];
}));
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && wrappers.has(found.url) ? { url: wrappers.get(found.url), shortCircuit: true } : found;
} });
const { createApp } = await import(new URL('server.js', src).href);
const { MemoryStore } = await import(new URL('store.js', src).href);
const { rcExample } = await import(new URL('source-recovery-service.js', src).href);
const { claudeModel, claudeProvider, claudeSignInRule } = await import(new URL('native-claude-contract.js', src).href);

test.after(() => rmSync(scratch, { recursive: true, force: true }));

// A workspace with the earlier workbench's Start (a project workspace with a data folder), signed in as the owner, holding:
// job j, a cloud card waiting for the Start of its Claude Code attempt; draft k, the same card waiting for Agree and start;
// draft m, the same card again; and draft p, a job with no card. The consent itself is a stand-in that schedules the attempt
// as the engine does and records each call. Key reads are counted from here on. state is what the page reads of the
// workspace, read before the made-up jobs are put in.
async function workspace(t, name, extra) {
  statusReads.length = 0;
  supervised.length = 0;
  refused.length = 0;
  const dataDir = path.join(scratch, name);
  mkdirSync(dataDir);
  const app = await createApp({ projectWorkspace: true, dataDir, store: new MemoryStore(), workers: {}, log: () => {},
    openClaudeWindow: async () => {}, ...extra });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const origin = new URL(url).origin;
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  async function call(method, route, body) {
    const response = await fetch(new URL(route, url), { method, headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    assert.ok(!text.includes(KEY), 'a key reached the page');
    return { status: response.status, payload: JSON.parse(text) };
  }
  const backup = (await call('POST', '/api/connections', { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    label: 'OpenAI gpt-6.2-sol (cloud replacement)', capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000, key: 'review-only-inert-openai-value' })).payload;
  const reviewer = (await call('POST', '/api/connections', { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    label: 'Anthropic claude-opus-5-5 (cloud reviewer)', capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY })).payload;
  assert.ok(backup.id && reviewer.id, 'the two connections were made');
  const state = await call('GET', '/api/state');
  const { engine } = app;
  const example = rcExample();
  const project = { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request };
  const card = { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
    primarySignIn: claudeSignInRule, primary: 'c', backup: backup.id, reviewer: reviewer.id };
  const draft = (id, recoveryTrial) => ({ id, project, revision: 1, autoContinue: true, allowedConnections: [], status: 'draft',
    ...(recoveryTrial ? { recoveryTrial } : {}), attempts: [], events: [] });
  engine.state.jobs.j = { ...draft('j', { ...card }), inflight: 'a', status: 'running', attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }] };
  engine.state.jobs.k = draft('k', { ...card });
  engine.state.jobs.m = draft('m', { ...card });
  engine.state.jobs.p = draft('p', null);
  const consents = [];
  engine.consent = async (sid, id) => {
    consents.push(id);
    const job = engine.state.jobs[id];
    job.status = 'running';
    if (job.recoveryTrial) { job.inflight = 'b'; job.attempts.push({ id: 'b', connectionId: 'c', action: 'build', state: 'sent' }); }
    return { consented: id };
  };
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: Date.now() + 30 * 60 * 1000 });
  const keyReads = [];
  const use = engine.vault.use.bind(engine.vault);
  engine.vault.use = async handle => { keyReads.push('read'); return use(handle); };
  const signIn = { claudeSignIn: 'api_key', claudeBilling: 'api_key' };
  return { call, engine, consents, keyReads, state,
    start: () => call('POST', '/api/jobs/j/native-recovery', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, ...signIn }),
    agree: (id, more) => call('POST', '/api/jobs/' + id + '/consent', { cardDigest: 'stand-in', expectedRevision: 1, ...more }), signIn };
}
const NO_CLAUDE = [409, { error: 'BETA1_STARTS_NO_CLAUDE' }];

test('Beta 1.1 S5: in Beta 1 the Start of the earlier workbench (native-recovery) is refused with BETA1_STARTS_NO_CLAUDE before any status call or key read, and nothing starts', async t => {
  const w = await workspace(t, 'start', { beta1: true });
  const refusal = await w.start();
  assert.deepEqual([refusal.status, refusal.payload], NO_CLAUDE);
  assert.deepEqual([statusReads, w.keyReads, supervised], [[], [], []], 'Claude Code was not asked for its status, no key was read, and nothing was supervised');
  // The attempt is as it was: still waiting, with nothing recorded on the job.
  const job = w.engine.state.jobs.j;
  assert.deepEqual([job.status, job.inflight, job.attempts, job.events], ['running', 'a', [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], []]);
  assert.deepEqual(refused, [], 'no process other than the folder-permission helper was started');
});

test('Beta 1.1 S5: in Beta 1 Agree and start (consent with startNative) is refused with BETA1_STARTS_NO_CLAUDE before any status call or key read and records no consent, with a card or without one; a plain consent without startNative is unaffected', async t => {
  const w = await workspace(t, 'agree', { beta1: true });
  // Agree and start on a card that starts Claude Code, as the page sends it.
  const refusal = await w.agree('k', { startNative: true, ...w.signIn });
  assert.deepEqual([refusal.status, refusal.payload], NO_CLAUDE);
  // startNative on a job with no card.
  const bare = await w.agree('p', { startNative: true });
  assert.deepEqual([bare.status, bare.payload], NO_CLAUDE);
  // The same card without startNative: its consent could only ever be refused, once Claude Code had been asked for its
  // status (the control below). In Beta 1 it is refused here too, and Claude Code is not asked.
  const card = await w.agree('m', w.signIn);
  assert.deepEqual([card.status, card.payload], NO_CLAUDE);
  assert.deepEqual([statusReads, w.keyReads, supervised, w.consents], [[], [], [], []],
    'Claude Code was not asked for its status, no key was read, nothing was supervised and no consent was recorded');
  assert.deepEqual(['k', 'm', 'p'].map(id => w.engine.state.jobs[id].status), ['draft', 'draft', 'draft']);
  // Plain consent of a job with no card, without startNative: the engine's consent, as before.
  const plain = await w.agree('p');
  assert.deepEqual([plain.status, plain.payload, w.consents], [200, { consented: 'p' }, ['p']]);
  assert.deepEqual([statusReads, w.keyReads, supervised], [[], [], []]);
  assert.deepEqual(refused, [], 'no process other than the folder-permission helper was started');
});

test('Beta 1.1 S5: in Beta 1 the state says SPIRALMESH has no Start for Claude Code (nativeStartAvailable false), so the page shows no Start box', async t => {
  const w = await workspace(t, 'state', { beta1: true });
  const { status, payload } = w.state;
  assert.deepEqual([status, payload.beta1, payload.projectWorkspace, payload.nativeStartAvailable], [200, true, true, false]);
  assert.deepEqual([statusReads, w.keyReads], [[], []]);
});

test('Beta 1.1 S5 control: outside Beta 1 the same workspace says nativeStartAvailable true, and both routes check Claude Code and start it as before', async t => {
  const w = await workspace(t, 'outside', {});
  const { status, payload } = w.state;
  assert.deepEqual([status, Object.hasOwn(payload, 'beta1'), payload.projectWorkspace, payload.nativeStartAvailable], [200, false, true, true]);
  // Start: the route check and the Start each ask Claude Code for its status with the key, and Claude Code is supervised.
  const started = await w.start();
  assert.deepEqual([started.status, started.payload, statusReads, supervised], [200, { started: true, attemptId: 'a' }, ['with the key', 'with the key'], ['api_key']]);
  assert.ok(w.keyReads.length >= 1, 'the key was read');
  // Agree and start: the consent is recorded, then the same Start.
  statusReads.length = 0;
  w.keyReads.length = 0;
  const agreed = await w.agree('k', { startNative: true, ...w.signIn });
  assert.deepEqual([agreed.status, agreed.payload, w.consents, statusReads, supervised],
    [200, { cloudRoute: { recoveryReady: true } }, ['k'], ['with the key', 'with the key'], ['api_key', 'api_key']]);
  assert.ok(w.keyReads.length >= 1, 'the key was read');
  // The same card without startNative: refused with its own code, after Claude Code was asked for its status.
  statusReads.length = 0;
  const card = await w.agree('m', w.signIn);
  assert.deepEqual([card.status, card.payload, statusReads, w.consents], [409, { error: 'MANAGED_NATIVE_ONLY' }, ['with the key'], ['k']]);
  // startNative on a job with no card: refused with its own code, and no consent is recorded.
  const bare = await w.agree('p', { startNative: true });
  assert.deepEqual([bare.status, bare.payload.error, w.consents], [409, 'RECOVERY_SCOPE', ['k']]);
  // Plain consent of a job with no card.
  const plain = await w.agree('p');
  assert.deepEqual([plain.status, plain.payload, w.consents], [200, { consented: 'p' }, ['k', 'p']]);
  assert.deepEqual(refused, [], 'no process other than the folder-permission helper was started');
});
