// Plan 2, Phase 1: SPIRALMESH no longer installs, signs in or starts Codex, so the setup check answers with no Codex or
// ChatGPT plan item even when a machine check still reports one. Module hooks put stand-ins behind the real service: the
// machine checks report a Codex item, Claude Code is a stand-in that reports no client, and no process may start except the
// workspace's own folder-permission helper, so no real client is run or asked for its sign-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'spiralmesh-b10-readiness-')));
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

const src = new URL('../src/', import.meta.url).href;
// What the machine checks of src/source-recovery-setup.js can still answer, a Codex item included; the ChatGPT plan item
// (route) was the service's own and is gone with the plan route.
globalThis.__b10MachineChecks = async () => ({ codex: { available: true, signedIn: true, version: 'codex-cli 0.145.0', detail: 'Stand-in.' },
  docker: { available: true, detail: 'Stand-in.' }, local: { available: false, detail: 'Stand-in.' }, review: { available: false, detail: 'Stand-in.' } });
globalThis.__b10ClaudeCheck = async () => ({ available: false, signedIn: false, code: 'CLAUDE_CLIENT_REQUIRED', detail: 'Stand-in.' });
const wrappers = new Map([['native-claude-setup.js', 'export const claudeReadiness=globalThis.__b10ClaudeCheck;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__b10MachineChecks;']].map(([name, body]) => {
  const url = new URL(name, src).href;
  return [url, 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(url) + ';\n' + body)];
}));
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && wrappers.has(found.url) ? { url: wrappers.get(found.url), shortCircuit: true } : found;
} });
const { createApp } = await import(new URL('server.js', src).href);
const { MemoryStore } = await import(new URL('store.js', src).href);

test('the setup check names no Codex or ChatGPT plan item, even when a machine check reports one, and starts nothing', async t => {
  const app = await createApp({ projectWorkspace: true, dataDir: scratch, store: new MemoryStore(), workers: {}, log: () => {} });
  t.after(async () => { await app.close(); rmSync(scratch, { recursive: true, force: true }); });
  const { url, launchUrl } = await app.listen(0);
  const origin = new URL(url).origin;
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const response = await fetch(new URL('/api/source-recovery/readiness', url), { headers: { cookie, origin } });
  assert.equal(response.status, 200);
  const readiness = await response.json();
  assert.equal(Object.hasOwn(readiness, 'codex'), false);
  assert.equal(Object.hasOwn(readiness, 'route'), false);
  assert.doesNotMatch(JSON.stringify(readiness), /codex|chatgpt/i);
  assert.deepEqual([readiness.docker.available, readiness.claude.code], [true, 'CLAUDE_CLIENT_REQUIRED']);
  assert.deepEqual(refused, []);
});
