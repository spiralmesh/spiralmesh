// Open Claude Code on this PC for the Beta 1 work loop (src/brain-runner.js). The owner opens this window himself: the
// project screen's Open Claude button runs this script in a new console window (src/brain-claude-window.js). Claude
// Code runs on the owner's own sign-in and plan, and SPIRALMESH reads none of it. The window gets only SPIRALMESH's
// work tools and one channel: when a task is ready for Claude, SPIRALMESH rings this window, and Claude opens and saves
// exactly that task. Nothing is typed into Claude Code by SPIRALMESH.
//
// Usage: node spiralmesh-claude-work.mjs --data-dir <the workspace data folder> [--preview]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { connectorPaths } from '../src/connector-setup.js';
import { sessionEnvironment } from './shared-project-claude.mjs';

// Tally's addition to Directive 009 (a tampered Claude Code build was served through a third-party marketplace in 2026):
// before Claude Code runs at all, Windows checks its digital signature, which must be valid and Anthropic's, and
// SPIRALMESH reads its SHA-256. The same bytes must still be there right before the window starts. This is the pattern
// of Codex's launcher (src/shared-project-codex.js). It reads the file only; it never runs it.
const INSPECT = [
  "$ErrorActionPreference='Stop'",
  '$p=$env:SPIRALMESH_VENDOR_FILE',
  '$s=Get-AuthenticodeSignature -LiteralPath $p',
  `if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '^CN="Anthropic, PBC",') {exit 2}`,
  '(Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLowerInvariant()',
].join(';');
const UNVERIFIED = 'The Claude Code app on this PC could not be verified as signed by Anthropic. Reinstall the official Claude ' +
  'Code Windows app, then press Open Claude Code again.';

export function verifyClaudeApp(client, { run = spawnSync, env = process.env } = {}) {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error(UNVERIFIED);
  const powershell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', INSPECT],
    { env: { ...env, SPIRALMESH_VENDOR_FILE: client }, encoding: 'utf8', windowsHide: true, timeout: 25000 });
  const digest = String(result?.stdout ?? '').trim();
  if (result?.status !== 0 || !/^[a-f0-9]{64}$/.test(digest)) throw Error(UNVERIFIED);
  return digest;
}

export function fileDigest(file) {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null)) hash.update(chunk.subarray(0, n));
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

// F-W7 (THE_BRIDGE's run of 2026-12-11): this window came up titled "Select claude": the console's selection mode, which
// a click inside the window starts (INFERRED). It pauses the window, and a first Enter only ends the selection. Esc
// ends it too, so the second step says what the title shows and what to press.
export const steps = [
  'SPIRALMESH: this opens Claude Code with your own Claude plan. Its usage limits apply; SPIRALMESH sets no dollar cap.',
  'Claude Code then shows a warning about development channels and lists server:spiralmesh. That is SPIRALMESH itself, on this PC. Choose "I am using this for local development" so that SPIRALMESH can ring this window. If the title of this window starts with Select, the window is paused: press Esc once, then choose.',
  'Then leave this window open. When a task is ready for Claude, SPIRALMESH rings this window and Claude does that task. It stays on your taskbar as SPIRALMESH Claude.',
  'If Claude Code says the channel is not available, or the project screen shows a task for Claude Code and nothing happens here, type: Continue this project',
];

// OI-0131 (CASE's practice run of 2026-12-09, THE_BRIDGE's repair order of 2026-12-10): the ring is a Claude Code channel,
// and the window SPIRALMESH opened said its channel was ignored and not available, so no ring reached it. Claude Code
// offers channels only while it may fetch its feature flags, and it stops fetching them when any of these four is set
// (Claude Code's environment variable reference). The window's environment set two of them. MEASURED on this PC on
// 2026-12-10 with Claude Code 2.1.335, the launcher's own arguments and nothing typed: with either of the two set, the
// window says "Channels are not currently available"; with neither, and with this function's environment, it shows its
// development channels warning and offers server:spiralmesh to the owner.
// So this window sets none of the four, whatever this PC's own environment says. What it still turns off, each by its
// own switch: updates, error reports and the feedback command. Claude Code's own usage statistics are on in this
// window, as in any other Claude Code window the owner opens.
export const CHANNEL_BLOCKERS = Object.freeze(['DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_DISABLE_FEATURE_FLAGS']);
export function workWindowEnvironment(source) {
  const env = sessionEnvironment(source);
  for (const name of CHANNEL_BLOCKERS) delete env[name];
  // F-W4 (CASE's witness run of 2026-12-10): the window fell behind other windows, and its title was Claude Code's own
  // ("claude"), so the owner could not find it by name. Claude Code's switch CLAUDE_CODE_DISABLE_TERMINAL_TITLE stops it
  // renaming the window (AS READ in Claude Code 2.1.335's own code, which reads the switch wherever it sets the title;
  // not measured in a live window), so the window keeps the title cmd start gave it: SPIRALMESH Claude. The switch is
  // not one of the four that turn channels off.
  // A long task card is one tool result (bin/terminal-mcp.mjs TASK_CARD_MAX_CHARS). Claude Code also limits a tool result to
  // 25,000 tokens unless this is set; 60,000 tokens carries the longest card a plan can make.
  return { ...env, DISABLE_ERROR_REPORTING: '1', DISABLE_FEEDBACK_COMMAND: '1', DISABLE_BUG_COMMAND: '1', MAX_MCP_OUTPUT_TOKENS: '60000',
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' };
}

export function plan(dataDir) {
  const paths = connectorPaths({ dataDir });
  const data = paths.dataDir ?? paths.defaultDataDir;
  const mcp = { mcpServers: { spiralmesh: { type: 'stdio', command: paths.runtime,
    args: [paths.adapter, '--brain-work', '--client', 'claude', '--data-dir', data], alwaysLoad: true } } };
  const tools = ['mcp__spiralmesh__continue_this_project', 'mcp__spiralmesh__save_task_result', 'mcp__spiralmesh__read_project_file',
    'mcp__spiralmesh__report_blocked'];
  const settings = { autoMemoryEnabled: false, promptSuggestionEnabled: false, fastMode: false, fallbackModel: [] };
  return { mcp, tools, data, args: ['--restricted', '--no-chrome', '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    '--allowedTools', tools.join(','), '--permission-mode', 'default', '--settings', JSON.stringify(settings),
    '--dangerously-load-development-channels', 'server:spiralmesh'] };
}

function main() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, preview: { type: 'boolean' } } });
  if (!values['data-dir'] || !path.isAbsolute(values['data-dir'])) throw Error('Open Claude Code from the SPIRALMESH project screen.');
  const launch = plan(values['data-dir']);
  if (values.preview) { console.log(JSON.stringify({ mode: 'interactive', tools: launch.tools, mcp: launch.mcp, args: launch.args, steps }, null, 2)); return; }
  if (!existsSync(path.join(launch.data, 'brain-work', 'claude.json'))) throw Error('Open the SPIRALMESH workspace first, then press Open Claude Code again.');
  const client = path.join(homedir(), '.local', 'bin', 'claude.exe');
  if (!existsSync(client)) throw Error('Install the official Claude Code Windows app and sign in with your Claude plan, then press Open Claude Code again.');
  const identity = verifyClaudeApp(client);
  const env = workWindowEnvironment(process.env);
  const dir = path.join(launch.data, 'brain-work-claude');
  mkdirSync(dir, { recursive: true });
  // The same sign-in check as Codex's shared-project window (bin/shared-project-claude.mjs): a Claude plan sign-in in
  // Claude Code itself. SPIRALMESH reads only this status answer, never a stored sign-in.
  const status = spawnSync(client, ['--restricted', 'auth', 'status', '--json'], { env, cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  let account;
  try { account = JSON.parse(status.stdout); } catch { /* reported below */ }
  if (status.status !== 0 || account?.loggedIn !== true || account.authMethod !== 'claude.ai' || account.apiProvider !== 'firstParty' ||
      !account.subscriptionType) throw Error('Sign in to Claude Code with your Claude plan, then press Open Claude Code again.');
  console.log(steps.join('\n'));
  // The window belongs to the owner. Claude Code waits for him or for SPIRALMESH's ring; nothing is submitted here.
  if (fileDigest(client) !== identity) throw Error('The Claude Code app changed while SPIRALMESH checked it. Press Open Claude Code again.');
  const result = spawnSync(client, launch.args, { env, cwd: dir, stdio: 'inherit' });
  if (result.error) throw Error('Claude Code could not open.');
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    // This runs in its own window: keep the message readable until the owner closes it.
    if (!process.argv.includes('--preview') && process.stdin.isTTY) {
      console.error('Press Enter to close this window.');
      process.stdin.once('data', () => process.exit(1));
    }
  }
}
