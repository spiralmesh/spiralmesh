// SPIRALMESH Beta 1, part 3 security slice: Open Claude verifies the Claude Code app before anything runs (Tally's addition
// to Directive 009, after a tampered Claude Code build was served through a third-party marketplace in 2026). Windows checks
// the app's signature, which must be valid and Anthropic's; SPIRALMESH reads its SHA-256 and checks the same bytes are there
// right before the window starts. The PowerShell runner is a stand-in here: nothing real runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, verifyClaudeApp } from '../bin/spiralmesh-claude-work.mjs';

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
  // S11: main takes its outside world as arguments, so this is read from main's own calls, with stand-ins for the app
  // check, the second read of the app's bytes and Claude Code itself. Nothing real is checked or started.
  const calls = [];
  const data = path.join(os.tmpdir(), 'claude-window-verify-data');
  const home = path.join(os.tmpdir(), 'claude-window-verify-home');
  const client = path.join(home, '.local', 'bin', 'claude.exe');
  const run = (file, args) => {
    calls.push(args[1] === 'auth' ? 'status' : 'window');
    return args[1] === 'auth' ? { status: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' }) } : { status: 0 };
  };
  const world = { argv: ['--data-dir', data], source: { SystemRoot: 'C:\\Windows', CLAUDE_CONFIG_DIR: path.join(os.tmpdir(), 'claude-window-verify-no-settings') }, home,
    exists: () => true, makeDir: () => {}, say: () => {}, wait: () => { calls.push('wait'); }, run,
    verify: file => { calls.push('check ' + (file === client)); return 'a'.repeat(64); }, digest: file => { calls.push('again ' + (file === client)); return 'a'.repeat(64); } };
  assert.equal(main(world), 0);
  assert.deepEqual(calls, ['check true', 'status', 'again true', 'window'], 'verified before the status call runs the app, and checked again right before the window starts');
  // The app changed between the check and the window: nothing is started.
  calls.length = 0;
  assert.throws(() => main({ ...world, digest: () => 'b'.repeat(64) }), /^Error: The Claude Code app changed while SPIRALMESH checked it\. Press Open Claude Code again\.$/);
  assert.deepEqual(calls, ['check true', 'status']);
  // The check refuses: Claude Code is not run at all, not even for its status.
  calls.length = 0;
  assert.throws(() => main({ ...world, verify: () => { throw Error('The Claude Code app on this PC could not be verified as signed by Anthropic.'); } }), /could not be verified as signed by Anthropic/);
  assert.deepEqual(calls, []);
});
