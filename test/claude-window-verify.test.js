// SPIRALMESH Beta 1, part 3 security slice: Open Claude verifies the Claude Code app before anything runs (Tally's addition
// to Directive 009, after a tampered Claude Code build was served through a third-party marketplace in 2026). Windows checks
// the app's signature, which must be valid and Anthropic's; SPIRALMESH reads its SHA-256 and checks the same bytes are there
// right before the window starts. The PowerShell runner is a stand-in here: nothing real runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyClaudeApp } from '../bin/spiralmesh-claude-work.mjs';

const CLIENT = path.join('C:\\', 'Users', 'someone', '.local', 'bin', 'claude.exe');
const ENV = { SystemRoot: path.join('C:\\', 'Windows'), PATH: 'x' };

test('Open Claude: a valid Anthropic signature gives the app digest; anything else stops before Claude Code runs', () => {
  const calls = [];
  const digest = 'a'.repeat(64);
  const run = (file, args, options) => { calls.push({ file, args, options }); return { status: 0, stdout: digest + '\r\n' }; };
  assert.equal(verifyClaudeApp(CLIENT, { run, env: ENV }), digest);
  const [{ file, args, options }] = calls;
  assert.equal(file, path.join(ENV.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.match(args[4], /Get-AuthenticodeSignature -LiteralPath \$p/);
  assert.match(args[4], /\$s\.Status -ne 'Valid'/);
  assert.match(args[4], /-notmatch '\^CN="Anthropic, PBC",'/);
  assert.match(args[4], /Get-FileHash -Algorithm SHA256/);
  assert.equal(options.env.SPIRALMESH_VENDOR_FILE, CLIENT, 'the file travels in a variable, never inside the command text');
  assert.ok(!args[4].includes(CLIENT));

  const refused = /could not be verified as signed by Anthropic/;
  assert.throws(() => verifyClaudeApp(CLIENT, { run: () => ({ status: 2, stdout: '' }), env: ENV }), refused, 'an invalid or foreign signature');
  assert.throws(() => verifyClaudeApp(CLIENT, { run: () => ({ status: 0, stdout: 'not a digest' }), env: ENV }), refused);
  assert.throws(() => verifyClaudeApp(CLIENT, { run: () => ({ status: null, stdout: digest, error: new Error('timeout') }), env: ENV }), refused);
  assert.throws(() => verifyClaudeApp(CLIENT, { run, env: { PATH: 'x' } }), refused, 'no Windows folder, no check, no start');
});

test('Open Claude: the check runs before Claude Code first runs, and the same bytes are checked again right before the window', () => {
  const source = readFileSync(fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url)), 'utf8');
  const main = source.slice(source.indexOf('function main()'));
  const verified = main.indexOf('const identity = verifyClaudeApp(client);');
  const status = main.indexOf("['--restricted', 'auth', 'status', '--json']");
  const recheck = main.indexOf('if (fileDigest(client) !== identity)');
  const window = main.indexOf('const result = spawnSync(client, launch.args');
  assert.ok(verified > 0 && status > verified, 'verified before the sign-in status call runs the app');
  assert.ok(recheck > status && window > recheck, 'checked again right before the window starts');
});
