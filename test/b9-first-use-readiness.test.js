// beta.9 review, finding 2 at the service: GET /api/source-recovery/readiness gives the readiness of the Claude Code
// sign-in the person picked, checked as a Start checks that pick (with My Anthropic API key, with the key SPIRALMESH holds
// for the cloud reviewer), and Claude Code's own sign-in on this PC apart, named without billing words. A pick, a forgotten
// key and a new key show at the next read. Claude Code is a stand-in: module hooks put a made-up status command behind the
// real readiness rules, the machine checks are stubbed, and no process may start except the workspace's own
// folder-permission helper, so the real client is never run or asked for its sign-in. The keys are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'spiralmesh-b9-readiness-')));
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
let ambient = 'plan';
const reads = [];
// claude auth status as Claude Code 2.1.332 reports it: the key in its environment, else its own login, else none.
const statusCommand = { env: {}, settingsFile: path.join(scratch, 'no-claude-settings.json'), workRoot: scratch,
  executable: async () => 'stand-in-claude',
  run: async (exe, args, { env }) => {
    assert.deepEqual([exe, args], ['stand-in-claude', ['auth', 'status']]);
    const key = env.ANTHROPIC_API_KEY;
    reads.push(key === undefined ? 'no key' : key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : 'another value');
    const status = key ? { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' } :
      ambient === 'plan' ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' } :
      { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' };
    return { code: status.loggedIn ? 0 : 1, stdout: JSON.stringify(status) };
  } };
const src = new URL('../src/', import.meta.url).href;
const setup = await import(new URL('native-claude-setup.js', src).href);
globalThis.__b9ClaudeCheck = options => setup.claudeReadiness({ ...options, ...statusCommand });
globalThis.__b9MachineChecks = async () => ({ codex: { available: false, detail: 'Stand-in.' }, docker: { available: true, detail: 'Stand-in.' },
  local: { available: false, detail: 'Stand-in.' }, review: { available: false, detail: 'Stand-in.' } });
const wrappers = new Map([['native-claude-setup.js', 'export const claudeReadiness=globalThis.__b9ClaudeCheck;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__b9MachineChecks;']].map(([name, body]) => {
  const url = new URL(name, src).href;
  return [url, 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(url) + ';\n' + body)];
}));
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && wrappers.has(found.url) ? { url: wrappers.get(found.url), shortCircuit: true } : found;
} });
const { createApp } = await import(new URL('server.js', src).href);
const { MemoryStore } = await import(new URL('store.js', src).href);

test('the setup check reads the picked sign-in as a Start checks it, and Claude Code\'s own sign-in apart', async t => {
  const app = await createApp({ projectWorkspace: true, dataDir: scratch, store: new MemoryStore(), workers: {}, log: () => {} });
  t.after(async () => { await app.close(); rmSync(scratch, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const origin = new URL(url).origin;
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  async function call(method, route, body) {
    const response = await fetch(new URL(route, url), { method, headers: { cookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, 200, route + ' ' + text);
    assert.ok(![KEY_A, KEY_B].some(key => text.includes(key)), 'a key reached the page');
    return JSON.parse(text);
  }
  async function check(state) {
    ambient = state;
    reads.length = 0;
    const { claude, claudeLogin } = await call('GET', '/api/source-recovery/readiness');
    return { claude: { choice: claude.choice, signedIn: claude.signedIn, kind: claude.signIn?.kind ?? null, via: claude.signIn?.via ?? null,
      billing: claude.signIn?.billing ?? null, code: claude.code }, detail: claude.detail, own: claudeLogin, reads: [...reads] };
  }
  const own = { plan: { available: true, signedIn: true, label: 'a Claude plan (Max)', code: null, detail: 'Without a key from SPIRALMESH, Claude Code reports a Claude plan (Max).' },
    none: { available: true, signedIn: false, label: null, code: 'CLAUDE_SIGN_IN_REQUIRED', detail: 'Without a key from SPIRALMESH, Claude Code reports no sign-in.' } };
  const keyRoute = { choice: 'api_key', signedIn: true, kind: 'api_key', via: 'spiralmesh_key', billing: 'per_use', code: null };

  // Nothing picked yet: no route is checked or named, and Claude Code's own sign-in is reported apart.
  let seen = await check('plan');
  assert.deepEqual([seen.claude, seen.own, seen.reads], [{ choice: null, signedIn: false, kind: null, via: null, billing: null, code: 'CLAUDE_SIGN_IN_CHOICE' }, own.plan, ['no key']]);
  assert.match(seen.detail, /^No sign-in is chosen for Claude Code yet, and SPIRALMESH chooses none for you\./);
  // The person's cloud reviewer key, and the API key pick.
  const reviewer = await call('POST', '/api/connections', { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    label: 'Anthropic claude-opus-5-5 (cloud reviewer)', capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY_A });
  await call('POST', '/api/settings/claude-sign-in', { choice: 'api_key' });
  // The reviewed case: with the key picked and Claude Code signed in to a Claude plan by itself, the check is the key's.
  seen = await check('plan');
  assert.deepEqual([seen.claude, seen.own, seen.reads], [keyRoute, own.plan, ['no key', 'key A']]);
  assert.match(seen.detail, /^Signed in with your Anthropic API key in SPIRALMESH\. Anthropic bills Claude Code's use per request/);
  assert.doesNotMatch(JSON.stringify(seen.own), /counts against|charged|bills|billed/);
  // A key-only machine: ready for the key route, and not signed in by itself.
  seen = await check('none');
  assert.deepEqual([seen.claude, seen.own, seen.reads], [keyRoute, own.none, ['no key', 'key A']]);
  // The key forgotten: the next read says so, and Claude Code is not asked with any key.
  await call('POST', '/api/connections/' + reviewer.id + '/forget-key', {});
  seen = await check('none');
  assert.deepEqual([seen.claude.code, seen.claude.signedIn, seen.reads], ['CLAUDE_KEY_REQUIRED', false, ['no key']]);
  // The same connection takes a new key: the next read checks with that key.
  await call('POST', '/api/connections/' + reviewer.id + '/key', { key: KEY_B });
  seen = await check('none');
  assert.deepEqual([seen.claude, seen.reads], [keyRoute, ['no key', 'key B']]);
  // An Anthropic connection a cloud card would not name (here it also builds) never lends its key to the check.
  await call('POST', '/api/connections/' + reviewer.id + '/forget-key', {});
  await call('POST', '/api/connections', { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', label: 'Two roles',
    capabilities: ['build', 'review'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY_A });
  seen = await check('plan');
  assert.deepEqual([seen.claude.code, seen.reads], ['CLAUDE_KEY_REQUIRED', ['no key']]);
  // The plan picked: the check is the plan's, with or without a Claude plan login on this PC.
  await call('POST', '/api/settings/claude-sign-in', { choice: 'plan' });
  seen = await check('none');
  assert.deepEqual([seen.claude.choice, seen.claude.code, seen.own, seen.reads], ['plan', 'CLAUDE_SIGN_IN_REQUIRED', own.none, ['no key', 'no key']]);
  seen = await check('plan');
  assert.deepEqual([seen.claude.choice, seen.claude.kind, seen.claude.billing, seen.own], ['plan', 'plan', 'plan', own.plan]);
  // Another sign-in picked while Claude Code reports a Claude plan: not ready, and the plan is still reported apart.
  await call('POST', '/api/settings/claude-sign-in', { choice: 'other' });
  seen = await check('plan');
  assert.deepEqual([seen.claude.choice, seen.claude.code, seen.own], ['other', 'CLAUDE_SIGN_IN_MISMATCH', own.plan]);
  assert.deepEqual(refused, [], 'no process other than the folder-permission helper was started');
});
