// Open Claude Code on this PC for the Beta 1 work loop (src/brain-runner.js). The owner opens this window himself: the
// project screen's Open Claude button runs this script in a new console window (src/brain-claude-window.js). Claude
// Code runs on the owner's own sign-in, and SPIRALMESH reads none of it but what Claude Code's own status answer says
// of its kind (windowSignIn below). The window gets only SPIRALMESH's work tools.
// Beta 1.1 (design 1, R2): the window asks for no channel; a task starts when the owner types Continue this
// project in the window, once per task, and Claude opens and saves exactly that task. --ring is the developer option
// (R3): with it, and only when the owner set none of the four switches below, the window also asks Claude Code for one
// channel, so that SPIRALMESH can ring it when a task is ready. Nothing is typed into Claude Code by SPIRALMESH.
//
// Usage: node spiralmesh-claude-work.mjs --data-dir <the workspace data folder> [--ring] [--preview]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { WINDOW_SIGN_INS } from '../src/brain-work.js';
import { connectorPaths } from '../src/connector-setup.js';
import { claudeProviderNames } from '../src/native-claude-contract.js';
import { claudeUserSettingsFile } from '../src/native-claude-setup.js';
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
// ends it too, so the steps say what the title shows and what to press.
// Beta 1.1 (R2, R3): a window that asked for no channel shows no warning and is never rung, so its steps name neither;
// the typed line is the step for each task. The ring steps are Beta 1's own words, typed-line fallback included.
// Beta 1.1 (R6): the window opens for any signed-in Claude Code, so the first step names the sign-in Claude Code reported
// (the label of windowSignIn below) and no longer says a Claude plan pays. With no report yet (--preview) it names none.
export function stepsFor({ ring = false, signIn } = {}) {
  const first = 'SPIRALMESH: this opens Claude Code with your own sign-in' + (signIn ? ', which Claude Code reports as ' + signIn.label : '') +
    '. Its limits and prices apply; SPIRALMESH sets no dollar cap.';
  if (ring !== true) return [first,
    'When the project screen shows a task for Claude Code, come to this window and type the line that screen shows. The line starts with Continue this project and ends with a task code.',
    'Type that line once for each task, and Claude does that task. Leave this window open between tasks. It stays on your taskbar as SPIRALMESH Claude.',
    'If the title of this window starts with Select, the window is paused: press Esc once, then type the line.'];
  return [first,
    'Claude Code then shows a warning about development channels and lists server:spiralmesh. That is SPIRALMESH itself, on this PC. Choose "I am using this for local development" so that SPIRALMESH can ring this window. If the title of this window starts with Select, the window is paused: press Esc once, then choose.',
    'Then leave this window open. When a task is ready for Claude, SPIRALMESH rings this window and Claude does that task. It stays on your taskbar as SPIRALMESH Claude.',
    'If Claude Code says the channel is not available, or the project screen shows a task for Claude Code and nothing happens here, type the line that screen shows.'];
}
// R3: the developer option asked for the ring, and the owner set one of the four switches. The window opens plain and
// says why. S10: the line says what SPIRALMESH does, not what Claude Code would do with the value: a value such as 0 may
// not turn Claude Code's channels off, and the window still asks for none, because no mode removes a switch he set.
export const ringKeptOff = kept => 'You set ' + kept.join(', ') + ' on this PC, so SPIRALMESH asks Claude Code for no channel and does not ' +
  'ring this window. For each task, type the line the project screen shows.';
// S10: Claude Code's settings file could not be read as settings, so it does not say which switches the owner set there.
export const SETTINGS_UNREAD = 'SPIRALMESH could not read Claude Code\'s settings file (settings.json) to see your privacy switches, so this ' +
  'window turns all four on and asks Claude Code for no channel.';

// OI-0131 (CASE's practice run of 2026-12-09, THE_BRIDGE's repair order of 2026-12-10): the ring is a Claude Code channel,
// and the window SPIRALMESH opened said its channel was ignored and not available, so no ring reached it. Claude Code
// offers channels only while it may fetch its feature flags, and it stops fetching them when any of these four is set
// (Claude Code's environment variable reference). The window's environment set two of them. MEASURED on this PC on
// 2026-12-10 with Claude Code 2.1.335, the launcher's own arguments and nothing typed: with either of the two set, the
// window says "Channels are not currently available"; with neither, and with this function's environment, it shows its
// development channels warning and offers server:spiralmesh to the owner.
// Beta 1 therefore set none of the four, whatever this PC's own environment said, and so dropped the owner's own
// switches without a word. Beta 1.1 (design 1, R1 to R3) corrects that. The four are the owner's switches: each one he
// set is carried into the window by name, with his value, and no mode removes it. SPIRALMESH's own two privacy defaults
// (bin/shared-project-claude.mjs) stay on; only a window that asks for the ring, on a PC whose owner set none of the
// four, leaves those two out, because the channel cannot work with them. Nothing else of his environment is added.
// What the window also turns off, each by its own switch: updates, error reports and the feedback command.
export const PERSON_SWITCHES = Object.freeze(['DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_DISABLE_FEATURE_FLAGS']);
const OWN_TWO = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY'];
const isSet = value => typeof value === 'string' && value !== '';
// S10 (the review of S1, finding 5): Claude Code's own settings file can set the same four switches in its env block, and
// this window runs with --restricted, which ignores that file (src/native-claude-setup.js). A switch the owner set there
// would be dropped without a word, as Beta 1 dropped the ones in his environment. So the launcher reads that one block
// for these four names, in any letter case, and treats each as his switch. Nothing else of the file is used, nothing of
// it is printed or kept, and the file is never written. No file means no switch there. A file that cannot be read as
// settings does not say what he set: then all four count as set, to 1, and the window says so (unread). A text value is
// carried as it is, and a true, false or number value as its text, so that what he wrote is what the window gets (Codex's
// check of S10: false and 0 had been turned into 1). A list or an object is no value Claude Code could use: it counts as
// the switch being set, to 1. null and an empty text are not set.
// S11: a text value that holds a control character (a NUL, a line break) is no value a variable can carry: Node refuses to
// start a program with it and names the value in its message. It counts as the switch being set, to 1, like a list. The
// two file calls are arguments so that a test can stand in for a file Windows refuses to open.
const CONTROL = /[\u0000-\u001f\u007f]/;
export function settingsSwitches(file, { stat = statSync, read = readFileSync } = {}) {
  const all = () => ({ switches: Object.fromEntries(PERSON_SWITCHES.map(name => [name, '1'])), unread: true });
  let text;
  try {
    if (stat(file).size > 1024 * 1024) return all();
    text = read(file, 'utf8');
  } catch (error) { return ['ENOENT', 'ENOTDIR'].includes(error?.code) ? { switches: {}, unread: false } : all(); }
  let settings;
  try { settings = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { return all(); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return all();
  if (!Object.hasOwn(settings, 'env')) return { switches: {}, unread: false };
  const block = settings.env;
  if (!block || typeof block !== 'object' || Array.isArray(block)) return all();
  const switches = {};
  for (const [name, value] of Object.entries(block)) {
    const upper = name.toUpperCase();
    if (!PERSON_SWITCHES.includes(upper) || value === null || value === '') continue;
    switches[upper] = typeof value === 'string' ? (CONTROL.test(value) ? '1' : value) : ['boolean', 'number'].includes(typeof value) ? String(value) : '1';
  }
  return { switches, unread: false };
}
// kept: the switches this PC's owner set, in his environment or in that settings block, an empty value counting as not
// set. ring: whether this window asks for the channel.
export function ringMode(source, asked, settings = {}) {
  const kept = PERSON_SWITCHES.filter(name => isSet(settings[name]) || isSet(source[name]));
  return { ring: asked === true && kept.length === 0, kept };
}
export function workWindowEnvironment(source, { ring = false, settings = {} } = {}) {
  const env = sessionEnvironment(source);
  const mode = ringMode(source, ring, settings);
  if (mode.ring) for (const name of OWN_TWO) delete env[name];
  // Where his environment and his settings file both name a switch, the settings file's value is the one carried.
  for (const name of mode.kept) env[name] = isSet(settings[name]) ? settings[name] : source[name];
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

// Beta 1.1 (design 1, R6): the window opens for any signed-in Claude Code. Beta 1 refused every sign-in but a Claude
// plan. Now only a Claude Code that is not signed in is refused: the status call failed, or its answer says so.
// Claude Code's own pages give the rule: the call ends with 0 when signed in, and authMethod none means no sign-in.
// A real answer also says loggedIn, which those pages do not list, so a missing loggedIn refuses nobody; a false one
// does. An answer that is no JSON object is a failed call.
export const signedIn = (exit, account) => exit === 0 && account !== null && typeof account === 'object' && !Array.isArray(account) &&
  account.loggedIn !== false && account.authMethod !== 'none';
// S10 (the review of S6, finding 3): the status call and the window run with --restricted and without the owner's key and
// provider variables, so Claude Code answers here only for a sign-in it has stored itself. The refusal says so: a person
// who signs in by a variable or a settings entry would otherwise be told to sign in while signed in.
export const NOT_SIGNED_IN = 'Claude Code reports no stored sign-in in this window. Sign in to Claude Code with your Claude plan or an ' +
  'Anthropic Console account (a key or a provider set only by an environment variable or in the settings file of Claude Code is not used ' +
  'here), then press Open Claude Code again.';
// S11 (the final review of the launcher, findings 8 and 9). The app check and Claude Code's own answer can take half a
// minute, and the window showed nothing meanwhile, which invites key presses. And no answer is not "no sign-in": a call
// that timed out or could not start, or an answer SPIRALMESH cannot read from a call that ended well, says so, so that a
// signed-in person on a slow first start is not told to sign in.
export const CHECKING = 'SPIRALMESH is checking the Claude Code app on this PC before opening it. This can take up to half a minute. Please wait.';
export const NO_STATUS_ANSWER = 'Claude Code did not answer in time when SPIRALMESH asked which kind of sign-in this window has. A first start can be ' +
  'slow. Press Open Claude Code again.';
// What Claude Code's status answer says the window is signed in with. Only these four fields are read, and none of
// them names a person, an account or an organization; the answer's other fields (the e-mail address, the organization)
// are never read here. kind is one word of the closed list, the only part that leaves this window, as a report
// (src/brain-work.js WINDOW_SIGN_INS). label is fixed words for this window's first step: a value of the answer is
// never printed, only compared. A Claude plan is what Beta 1 took for one: a claude.ai login with Anthropic that names
// a plan. An answer that fits none of the three known kinds is unknown.
const PLAN_TIERS = Object.freeze({ pro: 'Pro', max: 'Max', ultra: 'Ultra', team: 'Team', enterprise: 'Enterprise' });
export function windowSignIn(account) {
  const { authMethod, apiProvider, subscriptionType, apiKeySource } = account ?? {};
  if (authMethod === 'claude.ai' && apiProvider === 'firstParty' && subscriptionType)
    return { kind: 'plan', label: 'a Claude plan' + (Object.hasOwn(PLAN_TIERS, subscriptionType) ? ' (' + PLAN_TIERS[subscriptionType] + ')' : '') };
  if (apiProvider === 'firstParty' && (authMethod === 'api_key' || authMethod === 'api_key_helper'))
    return { kind: 'api', label: 'an Anthropic API account' + (apiKeySource === '/login managed key' ? ' (a Claude Console login)' : '') };
  if (authMethod === 'third_party' && apiProvider !== 'firstParty' && Object.hasOwn(claudeProviderNames, apiProvider ?? ''))
    return { kind: 'provider', label: 'another provider (' + claudeProviderNames[apiProvider] + ')' };
  return { kind: 'unknown', label: 'a sign-in that SPIRALMESH cannot name' };
}
// R6: when the report is not a Claude plan, the owner reads who pays and presses Enter before Claude Code starts. For
// a sign-in SPIRALMESH cannot name, the line does not say that no Claude plan pays: that is not known.
export function payerNotice(signIn) {
  if (signIn.kind === 'plan') return null;
  return (signIn.kind === 'unknown' ? 'SPIRALMESH cannot tell whether that sign-in is a Claude plan. The account behind that sign-in pays'
    : 'That account, not a Claude plan, pays') + ' for the work Claude does in this window. Press Enter to open Claude Code with that sign-in, ' +
    'or close this window to open nothing.';
}
// The wait itself, kept apart from the words above. It is one plain read of a line from this window, so nothing of
// SPIRALMESH still reads the keyboard once Claude Code has the window. No line (the input is closed or cannot be read)
// is no answer, and Claude Code is not opened. Only Enter alone is the owner's yes: a line with anything typed on it,
// a no or a yes, is not Enter, and Claude Code is not opened either (measured in a console window on 2026-12-13:
// before this rule, n and Enter opened it).
const ENTER_ALONE = ['\r\n', '\n', '\r'];
// S10 (the review of S6, finding 1; measured 2026-12-13 in a console window): a key pressed while this window was still
// checking the Claude Code app waits in the console, and a read returns it at once: an Enter pressed two seconds before
// the line was printed was read 0 ms after it. A line that comes back sooner than a person can read the question and
// press a key was typed before the question, so it is no answer. It is dropped, the window says so, and the wait starts
// again, at most ten times.
export const ANSWER_TOO_SOON_MS = 400;
export const EARLY_KEY = 'SPIRALMESH read a key that was pressed before that line was shown, and did not count it. Press Enter now to open ' +
  'Claude Code with that sign-in, or close this window to open nothing.';
export function waitForEnter(read = buffer => readSync(0, buffer, 0, buffer.length, null), { now = Date.now, say = console.log } = {}) {
  for (let asked = 0; asked < 10; asked++) {
    const buffer = Buffer.alloc(1024);
    const from = now();
    let got = 0;
    try { got = read(buffer); } catch { /* no answer */ }
    if (!(got > 0)) throw Error('SPIRALMESH could not read an answer in this window, so Claude Code was not opened.');
    if (now() - from < ANSWER_TOO_SOON_MS) { say(EARLY_KEY); continue; }
    if (!ENTER_ALONE.includes(buffer.subarray(0, got).toString('latin1')))
      throw Error('SPIRALMESH read something other than Enter alone, so Claude Code was not opened.');
    return;
  }
  throw Error('SPIRALMESH kept reading keys that were pressed before the line was shown, so Claude Code was not opened.');
}

// The development channel is asked for only in ring mode (R2, R3): by default Claude Code gets no channel argument, and
// the window's bridge runs in its plain mode. Only a window that asks for the channel starts the bridge in its ring mode.
// R6: signIn is the kind Claude Code reported for this window. The bridge sends that one word with each call.
export function plan(dataDir, { ring = false, signIn } = {}) {
  const paths = connectorPaths({ dataDir });
  const data = paths.dataDir ?? paths.defaultDataDir;
  const mcp = { mcpServers: { spiralmesh: { type: 'stdio', command: paths.runtime,
    args: [paths.adapter, ring === true ? '--brain-work-ring' : '--brain-work', '--client', 'claude', '--data-dir', data,
      ...(WINDOW_SIGN_INS.includes(signIn) ? ['--reported-sign-in', signIn] : [])], alwaysLoad: true } } };
  const tools = ['mcp__spiralmesh__continue_this_project', 'mcp__spiralmesh__save_task_result', 'mcp__spiralmesh__read_project_file',
    'mcp__spiralmesh__report_blocked'];
  const settings = { autoMemoryEnabled: false, promptSuggestionEnabled: false, fastMode: false, fallbackModel: [] };
  return { mcp, tools, data, args: ['--restricted', '--no-chrome', '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    '--allowedTools', tools.join(','), '--permission-mode', 'default', '--settings', JSON.stringify(settings),
    ...(ring === true ? ['--dangerously-load-development-channels', 'server:spiralmesh'] : [])] };
}

// S11 (the final review of the launcher, finding 12): main takes its outside world as arguments, so that a test runs every
// step of it with stand-ins: the arguments, this PC's environment and profile folder, and each call that touches the PC
// (files, the app check, Claude Code itself, this window's own lines and its wait). The defaults are the real ones; a
// test and a real window differ in nothing else. Before, main was held by its source text only, and a copy that named no
// sign-in in the window, read the status answer from the wrong stream or looked for Claude Code in the wrong folder
// passed every test. It gives back Claude Code's exit status, and nothing for --preview.
export function main({ argv = process.argv.slice(2), source = process.env, home = homedir(), exists = existsSync, makeDir = mkdirSync,
  verify = verifyClaudeApp, digest = fileDigest, run = spawnSync, say = console.log, wait = waitForEnter } = {}) {
  const { values } = parseArgs({ args: argv, options: { 'data-dir': { type: 'string' }, preview: { type: 'boolean' }, ring: { type: 'boolean' } } });
  if (!values['data-dir'] || !path.isAbsolute(values['data-dir'])) throw Error('Open Claude Code from the SPIRALMESH project screen.');
  // S10: the owner's switches are read from his environment and from the env block of Claude Code's own settings file.
  const fromSettings = settingsSwitches(claudeUserSettingsFile(source));
  const mode = ringMode(source, values.ring, fromSettings.switches);
  let launch = plan(values['data-dir'], { ring: mode.ring });
  const stepsWith = signIn => [...stepsFor({ ring: mode.ring, signIn }),
    ...(fromSettings.unread ? [SETTINGS_UNREAD] : values.ring === true && !mode.ring ? [ringKeptOff(mode.kept)] : [])];
  if (values.preview) { say(JSON.stringify({ mode: 'interactive', tools: launch.tools, mcp: launch.mcp, args: launch.args, steps: stepsWith() }, null, 2)); return undefined; }
  if (!exists(path.join(launch.data, 'brain-work', 'claude.json'))) throw Error('Open the SPIRALMESH workspace first, then press Open Claude Code again.');
  const client = path.join(home, '.local', 'bin', 'claude.exe');
  if (!exists(client)) throw Error('Install the official Claude Code Windows app and sign in, then press Open Claude Code again.');
  say(CHECKING);
  const identity = verify(client);
  const env = workWindowEnvironment(source, { ring: mode.ring, settings: fromSettings.switches });
  const dir = path.join(launch.data, 'brain-work-claude');
  makeDir(dir, { recursive: true });
  // The sign-in is Claude Code's own. SPIRALMESH reads only this status answer, never a stored sign-in, and of the
  // answer only what windowSignIn names.
  const status = run(client, ['--restricted', 'auth', 'status', '--json'], { env, cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  let account;
  try { account = JSON.parse(status.stdout); } catch { /* reported below */ }
  if (status.error || status.status === null || (status.status === 0 && account === undefined)) throw Error(NO_STATUS_ANSWER);
  if (!signedIn(status.status, account)) throw Error(NOT_SIGNED_IN);
  const signIn = windowSignIn(account);
  launch = plan(values['data-dir'], { ring: mode.ring, signIn: signIn.kind });
  say(stepsWith(signIn).join('\n'));
  const notice = payerNotice(signIn);
  if (notice) { say(notice); wait(); }
  // The window belongs to the owner. Claude Code waits for him, or in ring mode for SPIRALMESH's ring; nothing is submitted here.
  if (digest(client) !== identity) throw Error('The Claude Code app changed while SPIRALMESH checked it. Press Open Claude Code again.');
  const result = run(client, launch.args, { env, cwd: dir, stdio: 'inherit' });
  if (result.error) throw Error('Claude Code could not open.');
  return result.status ?? 1;
}

// A refusal is shown in this window, which then stays open until the owner closes it. Only a real window (a console) is
// kept open, and never for --preview, whose reader is a program.
export const staysOpen = (argv, tty) => !argv.includes('--preview') && tty === true;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = main() ?? 0; } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    // This runs in its own window: keep the message readable until the owner closes it.
    if (staysOpen(process.argv, process.stdin.isTTY)) {
      console.error('Press Enter to close this window.');
      process.stdin.once('data', () => process.exit(1));
    }
  }
}
