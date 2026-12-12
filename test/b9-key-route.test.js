// beta.9 fix review, finding 4 at the server: one Start request reads the Anthropic key typed into SPIRALMESH through one
// key supplier (src/source-recovery-service.js claudeApiKey). The route check reads it first and pins its vault handle, and
// the Start reads it through the same supplier, so a key typed after the route check, before the Start's own check, never
// reaches Claude Code: the Start refuses it as withdrawn and the attempt stays unused. Claude Code is a stand-in: module
// hooks put a made-up status command behind the real sign-in check, the machine checks are stubbed, and the supervisor only
// records the key it would hand on. No process may start except the workspace's own folder-permission helper, so the real
// client is never run or asked for its sign-in. The keys are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'spiralmesh-b9-key-route-')));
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

const KEY_A = 'review-only-inert-anthropic-value-a';
const KEY_B = 'review-only-inert-anthropic-value-b';
const statusReads = [];
let afterStatus = null;
// claude auth status as Claude Code reports a key in its environment; afterStatus(n) runs inside the n-th status call.
const statusCommand = { env: {}, settingsFile: path.join(scratch, 'no-claude-settings.json'), workRoot: scratch,
  executable: async () => 'stand-in-claude',
  run: async (exe, args, { env }) => {
    assert.deepEqual([exe, args], ['stand-in-claude', ['auth', 'status']]);
    const key = env.ANTHROPIC_API_KEY;
    statusReads.push(key === undefined ? 'no key' : key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : 'another value');
    await afterStatus?.(statusReads.length);
    return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' }) };
  } };
const src = new URL('../src/', import.meta.url).href;
const setup = await import(new URL('native-claude-setup.js', src).href);
const supervised = [];
globalThis.__b9KeyRouteReadiness = options => setup.claudeReadiness({ ...options, ...statusCommand });
globalThis.__b9KeyRouteInspect = options => setup.inspectClaude({ ...options, ...statusCommand });
globalThis.__b9KeyRouteMachine = async () => ({ codex: { available: false, detail: 'Stand-in.' }, docker: { available: true, detail: 'Stand-in.' },
  local: { available: false, detail: 'Stand-in.' }, review: { available: false, detail: 'Stand-in.' } });
// The supervisor stand-in reads the key through the supplier it is handed, as the real one does, and launches nothing.
globalThis.__b9KeyRouteSupervise = options => {
  const key = options.startCheck?.env?.ANTHROPIC_API_KEY;
  const record = { choice: options.signInChoice, startCheckKey: key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : key === undefined ? 'none' : 'another value' };
  supervised.push(record);
  return { started: (async () => {
    const key = await options.apiKey?.();
    record.key = key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : key === null ? 'no key' : 'another value';
  })(), stop: async () => {} };
};
const wrappers = new Map([
  ['native-claude-setup.js', 'export const claudeReadiness=globalThis.__b9KeyRouteReadiness;\nexport const inspectClaude=globalThis.__b9KeyRouteInspect;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__b9KeyRouteMachine;'],
  ['native-claude.js', 'export const superviseClaude=globalThis.__b9KeyRouteSupervise;']].map(([name, body]) => {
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

test('over HTTP, a key typed after the route check of a Start never reaches Claude Code, and the attempt stays unused', async t => {
  const app = await createApp({ projectWorkspace: true, dataDir: scratch, store: new MemoryStore(), workers: {}, log: () => {} });
  t.after(async () => { await app.close(); rmSync(scratch, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const origin = new URL(url).origin;
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  async function call(method, route, body) {
    const response = await fetch(new URL(route, url), { method, headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    assert.ok(![KEY_A, KEY_B].some(key => text.includes(key)), 'a key reached the page');
    return { status: response.status, payload: JSON.parse(text) };
  }
  const backup = (await call('POST', '/api/connections', { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    label: 'OpenAI gpt-6.2-sol (cloud replacement)', capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000, key: 'review-only-inert-openai-value' })).payload;
  const reviewer = (await call('POST', '/api/connections', { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    label: 'Anthropic claude-opus-5-5 (cloud reviewer)', capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY_A })).payload;
  // A cloud card made with the sign-in choice, waiting for the Start of its Claude Code attempt.
  const { engine } = app;
  const example = rcExample();
  engine.state.jobs.j = { id: 'j', project: { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request },
    revision: 1, inflight: 'a', autoContinue: true, allowedConnections: [], status: 'running',
    recoveryTrial: { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
      primarySignIn: claudeSignInRule, primary: 'c', backup: backup.id, reviewer: reviewer.id },
    attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: Date.now() + 30 * 60 * 1000 });
  const start = () => call('POST', '/api/jobs/j/native-recovery', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false,
    claudeSignIn: 'api_key', claudeBilling: 'api_key' });

  // A new key typed while the route check's status call runs, after that check read the key: the Start's own check gets no
  // key through the request's supplier, so nothing is checked with the new key, supervised or launched.
  afterStatus = async n => { if (n === 1) assert.equal((await call('POST', '/api/connections/' + reviewer.id + '/key', { key: KEY_B })).status, 200); };
  statusReads.length = 0;
  const replaced = await start();
  assert.deepEqual([replaced.status, replaced.payload.error, statusReads, supervised.length], [409, 'CLAUDE_KEY_WITHDRAWN', ['key A'], 0]);
  assert.match(replaced.payload.detail, /forgotten or replaced after the check at this Start, so Claude Code did not get it\. Claude Code did not start, and this attempt is still unused\./);
  // The same Start pressed again reads the new key from its first check on, and starts with it.
  afterStatus = null;
  statusReads.length = 0;
  const again = await start();
  assert.deepEqual([again.status, again.payload, statusReads, supervised.map(s => s.key)], [200, { started: true, attemptId: 'a' }, ['key B', 'key B'], ['key B']]);
  // The Start hands its own check's environment on, so the supervisor's first reading is held to it (startCheck).
  assert.deepEqual(supervised.map(s => s.startCheckKey), ['key B'], 'the Start passed its check\'s environment on');

  // Agree and start does the same: its route check and the Start it makes read the key through one supplier. The consent
  // itself is a stand-in that schedules the attempt as the engine does.
  const example2 = rcExample();
  const draft = { id: 'k', project: { ...example2, request: JSON.parse(example2.files['spiralmesh-project.json']).changes[0].request },
    revision: 1, autoContinue: true, allowedConnections: [], status: 'draft', recoveryTrial: { ...engine.state.jobs.j.recoveryTrial }, attempts: [], events: [] };
  engine.state.jobs.k = draft;
  engine.consent = async () => { draft.status = 'running'; draft.inflight = 'b'; draft.attempts.push({ id: 'b', connectionId: 'c', action: 'build', state: 'sent' }); };
  afterStatus = async n => { if (n === 1) assert.equal((await call('POST', '/api/connections/' + reviewer.id + '/key', { key: KEY_A })).status, 200); };
  statusReads.length = 0;
  supervised.length = 0;
  const agreed = await call('POST', '/api/jobs/k/consent', { cardDigest: 'stand-in', expectedRevision: 1, startNative: true, claudeSignIn: 'api_key', claudeBilling: 'api_key' });
  assert.deepEqual([agreed.status, agreed.payload.error, statusReads, supervised.length], [409, 'CLAUDE_KEY_WITHDRAWN', ['key B'], 0]);
  assert.deepEqual(refused, [], 'no process other than the folder-permission helper was started');
});
