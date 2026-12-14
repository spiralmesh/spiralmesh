// OI-0131 (THE_BRIDGE's repair order of 2026-12-10). CASE's practice run of a real job on a62678a: the Claude Code window
// that SPIRALMESH opened said its channel was ignored and not available, so no ring reached it and every task waited
// until someone typed Continue this project. Claude Code offers channels only while it may fetch its feature flags, and
// four environment switches stop that; the window's environment set two of them. Beta 1 then set none of the four,
// whatever this PC's own environment said, and so dropped the owner's own switches.
// OI-0138, Beta 1.1 (design 1, R1 to R3): these tests hold the window to the corrected rule. Each of the four that the
// owner set reaches the window with his value, in both modes. By default the window keeps SPIRALMESH's own two privacy
// defaults, asks for no channel and its steps name the typed line. Only the developer option's ring mode, on a PC whose
// owner set none of the four, leaves the own two out and asks for the channel; with any of the four set, that window
// opens plain and says so. What a real Claude Code window does with this environment is measured, not tested here.
// Beta 1.1 (design 1, R6): the window opens for any signed-in Claude Code. The launcher names what Claude Code's status
// answer reports, reading four fields that name no person, and when that is not a Claude plan the owner presses Enter
// before Claude Code starts. The Enter line in a real console is for the owner's run; the wait is tested on a pipe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ANSWER_TOO_SOON_MS, CHECKING, EARLY_KEY, NOT_SIGNED_IN, NO_STATUS_ANSWER, PERSON_SWITCHES, SETTINGS_UNREAD, fileDigest, main, payerNotice, plan, ringKeptOff,
  ringMode, settingsSwitches, signedIn, stepsFor, staysOpen, waitForEnter, windowSignIn, workWindowEnvironment } from '../bin/spiralmesh-claude-work.mjs';
import { WINDOW_SIGN_INS } from '../src/brain-work.js';
import { sessionEnvironment } from '../bin/shared-project-claude.mjs';

const FOUR = ['DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_FEATURE_FLAGS'];
// S10: the launcher reads the env block of Claude Code's settings file in the folder CLAUDE_CONFIG_DIR names. Every run of
// the launcher in this file is pointed at a folder of the test's own, so no test reads this PC's own settings.
const NO_SETTINGS = mkdtempSync(path.join(os.tmpdir(), 'claude-work-window-none-'));
test.after(() => rmSync(NO_SETTINGS, { recursive: true, force: true }));
const OWN_TWO = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY'];
const PC = { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\owner', TEMP: 'C:\\Temp' };
const CHANNEL = ['--dangerously-load-development-channels', 'server:spiralmesh'];
const MODES = [['default', {}], ['ring', { ring: true }]];
// The owner's value, never SPIRALMESH's own '1': a carried switch must hold exactly what he set.
const HIS = { DISABLE_TELEMETRY: '0', DO_NOT_TRACK: 'yes', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 'true', CLAUDE_CODE_DISABLE_FEATURE_FLAGS: '1' };
// What the window holds for each of the four when the owner set only the names in `set`: his value for those, and
// SPIRALMESH's own '1' for the own two he left alone.
const expected = set => Object.fromEntries(FOUR.filter(name => set.includes(name) || OWN_TWO.includes(name))
  .map(name => [name, set.includes(name) ? HIS[name] : '1']));
const ofFour = env => Object.fromEntries(FOUR.filter(name => Object.hasOwn(env, name)).map(name => [name, env[name]]));

test('by default the work window keeps SPIRALMESH\'s own two privacy defaults and sets no other of the four', () => {
  assert.deepEqual([...PERSON_SWITCHES], FOUR);
  assert.deepEqual(ofFour(workWindowEnvironment(PC)), { DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  assert.deepEqual(ofFour(workWindowEnvironment(PC, {})), { DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  assert.deepEqual(ofFour(workWindowEnvironment(PC, { ring: false })), { DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
});

test('R1: each of the four switches the owner set alone reaches the window with his value, in both modes, and no mode removes one', () => {
  for (const [mode, options] of MODES)
    for (const name of FOUR) {
      const env = workWindowEnvironment({ ...PC, [name]: HIS[name] }, options);
      assert.equal(env[name], HIS[name], mode + ': ' + name);
      assert.deepEqual(ofFour(env), expected([name]), mode + ': ' + name + ' alone, beside the own two');
    }
});

test('R1: all four together reach the window with his values, in both modes, and no key or provider comes with them', () => {
  for (const [mode, options] of MODES) {
    const env = workWindowEnvironment({ ...PC, ...HIS, ANTHROPIC_API_KEY: 'not-a-real-key', CLAUDE_CODE_USE_BEDROCK: '1' }, options);
    assert.deepEqual(ofFour(env), HIS, mode);
    assert.equal(Object.hasOwn(env, 'ANTHROPIC_API_KEY'), false, mode);
    assert.equal(Object.hasOwn(env, 'CLAUDE_CODE_USE_BEDROCK'), false, mode);
    assert.equal(env.PATH, PC.PATH, mode);
  }
});

test('R3: in ring mode, with none of the four set by the owner, the window sets none of the four, so the channel can work', () => {
  const env = workWindowEnvironment(PC, { ring: true });
  for (const name of FOUR) assert.equal(Object.hasOwn(env, name), false, name);
  assert.deepEqual(ringMode(PC, true), { ring: true, kept: [] });
  // A switch set to nothing is not set: it is not carried, and it does not keep the ring off.
  const empty = workWindowEnvironment({ ...PC, DO_NOT_TRACK: '' }, { ring: true });
  for (const name of FOUR) assert.equal(Object.hasOwn(empty, name), false, name);
  assert.deepEqual(ofFour(workWindowEnvironment({ ...PC, DO_NOT_TRACK: '' })), expected([]));
});

test('R3: ring mode with any switch of the owner\'s set opens plain: no channel is asked for, the own two stay, and a line says so', () => {
  for (const name of FOUR) {
    const source = { ...PC, [name]: HIS[name] };
    const mode = ringMode(source, true);
    assert.deepEqual(mode, { ring: false, kept: [name] }, name);
    assert.equal(plan(os.tmpdir(), { ring: mode.ring }).args.includes(CHANNEL[0]), false, name);
    assert.deepEqual(ofFour(workWindowEnvironment(source, { ring: true })), expected([name]), name);
  }
  assert.deepEqual(ringMode({ ...PC, ...HIS }, true), { ring: false, kept: FOUR });
  // Without the developer option nothing rings, whatever this PC sets.
  for (const asked of [false, undefined, 'true', 1]) assert.equal(ringMode(PC, asked).ring, false, String(asked));
  // S10: the line says what SPIRALMESH does; it makes no claim about what Claude Code does with the value he set.
  assert.equal(ringKeptOff(['DO_NOT_TRACK', 'DISABLE_TELEMETRY']), 'You set DO_NOT_TRACK, DISABLE_TELEMETRY on this PC, so SPIRALMESH asks Claude Code ' +
    'for no channel and does not ring this window. For each task, type the line the project screen shows.');
});

test('the work window still turns off updates, error reports and the feedback command, each by its own switch', () => {
  for (const [mode, options] of MODES) {
    const env = workWindowEnvironment(PC, options);
    assert.equal(env.DISABLE_AUTOUPDATER, '1', mode);
    assert.equal(env.DISABLE_ERROR_REPORTING, '1', mode);
    assert.equal(env.DISABLE_FEEDBACK_COMMAND, '1', mode);
    assert.equal(env.DISABLE_BUG_COMMAND, '1', mode);
  }
});

test('the work window keeps every other setting of a SPIRALMESH Claude Code window', () => {
  const base = sessionEnvironment(PC);
  for (const [mode, options] of MODES) {
    const window = workWindowEnvironment(PC, options);
    // By default every setting of the older window is kept, the own two included; ring mode leaves out only those two.
    for (const [name, value] of Object.entries(base)) if (mode === 'default' || !OWN_TWO.includes(name)) assert.equal(window[name], value, mode + ': ' + name);
    assert.deepEqual(Object.keys(window).filter(name => !Object.hasOwn(base, name)).sort(), ['CLAUDE_CODE_DISABLE_TERMINAL_TITLE', 'DISABLE_BUG_COMMAND', 'DISABLE_ERROR_REPORTING', 'DISABLE_FEEDBACK_COMMAND', 'MAX_MCP_OUTPUT_TOKENS'], mode);
    // A long task card is one tool result: the window lets one result be as long as the longest card a plan can make.
    assert.equal(window.MAX_MCP_OUTPUT_TOKENS, '60000');
    assert.equal(window.ENABLE_TOOL_SEARCH, 'false');
    assert.equal(window.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.equal(window.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  }
});

// F-W4 (CASE's witness run of 2026-12-10): the window fell behind other windows under Claude Code's own title. Claude
// Code is told not to rename it, so it keeps the title cmd start gives it, and the steps say where to find it.
test('F-W4: the work window keeps the title SPIRALMESH Claude and the steps name it on the taskbar', () => {
  assert.equal(workWindowEnvironment(PC).CLAUDE_CODE_DISABLE_TERMINAL_TITLE, '1');
  assert.equal(workWindowEnvironment(PC, { ring: true }).CLAUDE_CODE_DISABLE_TERMINAL_TITLE, '1');
  assert.match(readFileSync(new URL('../src/brain-claude-window.js', import.meta.url), 'utf8'), /start "SPIRALMESH Claude" /);
  assert.match(stepsFor()[2], / It stays on your taskbar as SPIRALMESH Claude\.$/);
  assert.match(stepsFor({ ring: true })[2], / It stays on your taskbar as SPIRALMESH Claude\.$/);
});

// F-W7 (THE_BRIDGE's run of 2026-12-11): the window came up titled "Select claude", the console's selection mode, which
// pauses it; a first Enter only ends the selection. The steps say what the title shows and what to press first.
test('F-W7: the window steps say that a title starting with Select means the window is paused, and to press Esc once', () => {
  assert.equal(stepsFor()[3], 'If the title of this window starts with Select, the window is paused: press Esc once, then type the line.');
  assert.match(stepsFor({ ring: true })[1], / If the title of this window starts with Select, the window is paused: press Esc once, then choose\.$/);
});

test('control: the older shared-project window, which has no channel, keeps its environment as it was', () => {
  const env = sessionEnvironment(PC);
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
});

test('R2: by default the launcher asks Claude Code for no channel, and its steps have no warning and no ring words: the typed line is the step for each task', () => {
  for (const launch of [plan(os.tmpdir()), plan(os.tmpdir(), {}), plan(os.tmpdir(), { ring: false }), plan(os.tmpdir(), { ring: 'true' })]) {
    assert.equal(launch.args.includes(CHANNEL[0]), false);
    assert.equal(launch.args.includes(CHANNEL[1]), false);
    assert.equal(launch.args.at(-2), '--settings');
  }
  for (const steps of [stepsFor(), stepsFor({}), stepsFor({ ring: false }), stepsFor({ ring: 'true' })]) {
    assert.equal(steps.length, 4);
    assert.doesNotMatch(steps.join('\n'), /channel|local development|server:spiralmesh|warning|\brings?\b/i);
    assert.equal(steps[1], 'When the project screen shows a task for Claude Code, come to this window and type the line that screen shows. ' +
      'The line starts with Continue this project and ends with a task code.');
    assert.match(steps[2], /^Type that line once for each task, and Claude does that task\. Leave this window open between tasks\. /);
  }
});

test('R3: in ring mode the launcher asks for the SPIRALMESH channel, and its steps keep Beta 1\'s words and say what to do when no ring arrives', () => {
  assert.deepEqual(plan(os.tmpdir(), { ring: true }).args.slice(-2), CHANNEL);
  // Beta 1.1 S2 (R3): a window that asks for the channel also starts its bridge in the ring mode, so that only such a
  // window asks the workspace to be rung. That one word and the channel pair are the only differences.
  const asks = plan(os.tmpdir(), { ring: true }), plain = plan(os.tmpdir());
  const plainBridge = JSON.stringify(plain.mcp);
  assert.equal(JSON.stringify(asks.mcp), plainBridge.replace('"--brain-work"', '"--brain-work-ring"'));
  assert.notEqual(JSON.stringify(asks.mcp), plainBridge);
  assert.deepEqual(asks.args.slice(0, -2), plain.args.map(item => (item === plainBridge ? JSON.stringify(asks.mcp) : item)),
    'the channel pair and the bridge\'s ring mode are the only differences');
  const steps = stepsFor({ ring: true });
  assert.equal(steps.length, 4);
  assert.equal(steps[0], stepsFor()[0]);
  assert.match(steps[1], /lists server:spiralmesh\. That is SPIRALMESH itself, on this PC\. Choose "I am using this for local development"/);
  assert.match(steps[2], /^Then leave this window open\. When a task is ready for Claude, SPIRALMESH rings this window and Claude does that task\. /);
  // S22: the ring window's own fallback is the line the project screen shows, which ends with the task code.
  assert.equal(steps[3], 'If Claude Code says the channel is not available, or the project screen shows a task for Claude Code and nothing happens here, ' +
    'type the line that screen shows.');
});

// The launcher itself, as the Open Claude Code button runs it, stopped at --preview: nothing is checked and no Claude
// Code starts. The four switches are cleared from this test's own environment first, so each case sets exactly its own.
test('the launcher takes --ring, builds the window from the work window\'s environment, and with --ring on a PC that sets a switch opens plain and prints why', t => {
  const file = fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url));
  const source = readFileSync(file, 'utf8');
  assert.equal(source.match(/workWindowEnvironment\(source, \{ ring: mode\.ring, settings: fromSettings\.switches \}\)/g)?.length, 1);
  assert.equal(source.match(/workWindowEnvironment\(/g)?.length, 2, 'its definition and that one call');
  assert.equal(/sessionEnvironment\((process\.env|source)\)/.test(source.slice(source.indexOf('export function main('))), false,
    'the launcher builds no window from the older environment');
  assert.equal(source.split("say(stepsWith(signIn).join('\\n'));").length - 1, 1, 'the window prints its steps once');
  // Beta 1.1 (R6): the preview and the window build their steps the same way; the window's first step also names the sign-in.
  assert.equal(source.split('stepsWith(').length - 1, 2, 'one call for the preview and one for the window');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !FOUR.includes(name.toUpperCase())));
  const preview = (flags, set = {}) => {
    const run = spawnSync(process.execPath, [file, '--data-dir', os.tmpdir(), '--preview', ...flags], { env: { ...clean, CLAUDE_CONFIG_DIR: NO_SETTINGS, ...set }, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const plain = preview([]);
  assert.equal(plain.args.includes(CHANNEL[0]), false);
  assert.deepEqual(plain.steps, stepsFor());
  const rung = preview(['--ring']);
  assert.deepEqual(rung.args.slice(-2), CHANNEL);
  assert.deepEqual(rung.steps, stepsFor({ ring: true }));
  const kept = preview(['--ring'], { DO_NOT_TRACK: '1' });
  assert.equal(kept.args.includes(CHANNEL[0]), false, 'the owner\'s switch keeps the channel off: the window opens plain');
  assert.deepEqual(kept.steps, [...stepsFor(), ringKeptOff(['DO_NOT_TRACK'])]);
  assert.deepEqual(preview([], { DO_NOT_TRACK: '1' }).steps, stepsFor(), 'no ring was asked for, so there is nothing to explain');
  // S10: a switch set only in Claude Code's own settings file is the owner's switch too.
  const config = content => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-work-window-config-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(path.join(dir, 'settings.json'), content);
    return { CLAUDE_CONFIG_DIR: dir };
  };
  const inFile = config(JSON.stringify({ env: { do_not_track: '1', ANTHROPIC_API_KEY: 'invented-key-never-shown' } }));
  const keptByFile = preview(['--ring'], inFile);
  assert.equal(keptByFile.args.includes(CHANNEL[0]), false, 'a switch in the settings file keeps the channel off');
  assert.deepEqual(keptByFile.steps, [...stepsFor(), ringKeptOff(['DO_NOT_TRACK'])]);
  assert.equal(JSON.stringify(keptByFile).includes('invented-key-never-shown'), false, 'nothing else of the file is shown');
  assert.deepEqual(preview([], inFile).steps, stepsFor());
  // A settings file that cannot be read as settings: all four count as set, so no channel, and the window says why.
  const broken = config('{ "env": ');
  for (const flags of [[], ['--ring']]) {
    const unreadable = preview(flags, broken);
    assert.equal(unreadable.args.includes(CHANNEL[0]), false, 'no channel, ' + flags.join(' '));
    assert.deepEqual(unreadable.steps, [...stepsFor(), SETTINGS_UNREAD], flags.join(' '));
  }
});

// ---------- Beta 1.1 (design 1, R6): the sign-in report and the payer words ----------

// Status answers as Claude Code gives them, with the private fields a real answer also holds.
const PRIVATE = { email: 'someone@example.com', orgId: 'org-0000', orgName: 'Invented Org', storedLoginOrganizationUuid: 'u-0000', organizationSignInOrgId: 'o-0000' };
const answer = fields => ({ loggedIn: true, ...PRIVATE, ...fields });
const PLAN = answer({ authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' });
const CONSOLE = answer({ authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: '/login managed key' });
const KEY = answer({ authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' });
const HELPER = answer({ authMethod: 'api_key_helper', apiProvider: 'firstParty' });
const VERTEX = answer({ authMethod: 'third_party', apiProvider: 'vertex' });
const BEDROCK = answer({ authMethod: 'third_party', apiProvider: 'bedrock' });
const TOKEN = answer({ authMethod: 'oauth_token', apiProvider: 'firstParty' });

test('R6: the launcher refuses only a Claude Code that is not signed in: the status call failed or gave no JSON object, or the answer says loggedIn false or authMethod none', () => {
  // Beta 1 refused every one of these but the first: they are signed in, and the window now opens for them.
  for (const account of [PLAN, CONSOLE, KEY, HELPER, VERTEX, BEDROCK, TOKEN, answer({ authMethod: 'claude.ai', apiProvider: 'firstParty' })])
    assert.equal(signedIn(0, account), true, account.authMethod + ' ' + account.apiProvider);
  for (const exit of [1, 2, null, undefined, '0']) assert.equal(signedIn(exit, PLAN), false, 'exit ' + exit);
  assert.equal(signedIn(0, { ...PLAN, authMethod: 'none' }), false);
  assert.equal(signedIn(0, { ...PLAN, loggedIn: false }), false, 'the answer says it is not signed in');
  // S8 (Claude Code's own pages, read 2026-12-13): the call's exit code and authMethod are documented, loggedIn is not. An
  // answer without loggedIn, as a later Claude Code may give, refuses nobody; with authMethod none it still does.
  const { loggedIn: omitted, ...withoutLoggedIn } = PLAN;
  assert.equal(omitted, true);
  assert.equal(signedIn(0, withoutLoggedIn), true, 'no loggedIn field');
  assert.equal(signedIn(0, { ...withoutLoggedIn, authMethod: 'none' }), false, 'no loggedIn field and authMethod none');
  assert.equal(signedIn(1, withoutLoggedIn), false, 'no loggedIn field and a failed call');
  assert.equal(signedIn(0, {}), true, 'an empty answer from a call that ended with 0: signed in, and named as a sign-in SPIRALMESH cannot name');
  assert.equal(windowSignIn({}).kind, 'unknown');
  for (const account of [undefined, null, 'signed in', [], 7]) assert.equal(signedIn(0, account), false, JSON.stringify(account));
  // main applies this rule and no other: the S11 tests below run main itself for each of these answers.
});

test('R6: windowSignIn names what Claude Code reported as one of four kinds, with fixed words, and carries nothing that names a person, an account or an organization', () => {
  const cases = [[PLAN, 'plan', 'a Claude plan (Max)'], [{ ...PLAN, subscriptionType: 'team' }, 'plan', 'a Claude plan (Team)'],
    [{ ...PLAN, subscriptionType: 'a tier this build does not know' }, 'plan', 'a Claude plan'],
    [CONSOLE, 'api', 'an Anthropic API account (a Claude Console login)'], [KEY, 'api', 'an Anthropic API account'], [HELPER, 'api', 'an Anthropic API account'],
    [VERTEX, 'provider', 'another provider (Google Cloud Agent Platform)'], [BEDROCK, 'provider', 'another provider (Amazon Bedrock)'],
    [answer({ authMethod: 'third_party', apiProvider: 'gateway' }), 'provider', 'another provider (a Claude apps gateway)'],
    // What fits none of the three is unknown: a token whose kind the answer does not say, a plan login that names no
    // plan, a provider this build does not know, fields that do not fit together, and an answer with no fields.
    [TOKEN, 'unknown'], [answer({ authMethod: 'claude.ai', apiProvider: 'firstParty' }), 'unknown'], [answer({ authMethod: 'third_party', apiProvider: 'someone@example.com' }), 'unknown'],
    [answer({ authMethod: 'third_party', apiProvider: 'firstParty' }), 'unknown'], [answer({ authMethod: 'claude.ai', apiProvider: 'vertex', subscriptionType: 'max' }), 'unknown'],
    [answer({ authMethod: 'api_key', apiProvider: 'bedrock' }), 'unknown'], [answer({ authMethod: 'third_party', apiProvider: 'constructor' }), 'unknown'],
    [answer({}), 'unknown'], [{}, 'unknown'], [undefined, 'unknown'], [null, 'unknown']];
  for (const [account, kind, label = 'a sign-in that SPIRALMESH cannot name'] of cases) {
    const reported = windowSignIn(account);
    assert.deepEqual(reported, { kind, label }, JSON.stringify(account));
    assert.ok(WINDOW_SIGN_INS.includes(reported.kind), 'a word of the closed list');
    assert.doesNotMatch(JSON.stringify(reported), /someone@example\.com|org-0000|Invented Org|u-0000|o-0000|this build does not know/);
  }
  assert.deepEqual([...new Set(cases.map(([account]) => windowSignIn(account).kind))].sort(), [...WINDOW_SIGN_INS].sort(), 'every kind of the list is reached');
  // Only the four fields are read: an answer that throws on any other field is still named.
  const guarded = new Proxy(PLAN, { get(target, key) { if (!['authMethod', 'apiProvider', 'subscriptionType', 'apiKeySource'].includes(key)) throw Error('read ' + String(key)); return target[key]; } });
  assert.deepEqual(windowSignIn(guarded), { kind: 'plan', label: 'a Claude plan (Max)' });
});

test('R6: the first step names the sign-in Claude Code reported and no longer says a Claude plan pays; the other steps are as they were, in both modes', () => {
  const none = 'SPIRALMESH: this opens Claude Code with your own sign-in. Its limits and prices apply; SPIRALMESH sets no dollar cap.';
  assert.equal(stepsFor()[0], none);
  assert.equal(stepsFor({ ring: true })[0], none);
  for (const [account, words] of [[PLAN, 'a Claude plan (Max)'], [CONSOLE, 'an Anthropic API account (a Claude Console login)'], [VERTEX, 'another provider (Google Cloud Agent Platform)'],
    [TOKEN, 'a sign-in that SPIRALMESH cannot name']])
    for (const [mode, options] of MODES) {
      const steps = stepsFor({ ...options, signIn: windowSignIn(account) });
      assert.equal(steps[0], 'SPIRALMESH: this opens Claude Code with your own sign-in, which Claude Code reports as ' + words +
        '. Its limits and prices apply; SPIRALMESH sets no dollar cap.', mode);
      assert.deepEqual(steps.slice(1), stepsFor(options).slice(1), mode);
    }
  assert.doesNotMatch([...stepsFor(), ...stepsFor({ ring: true })].join('\n'), /Claude plan/);
});

test('R6: when the report is not a Claude plan, the launcher says that account pays and waits for Enter before Claude Code starts; for a Claude plan it asks nothing', () => {
  assert.equal(payerNotice(windowSignIn(PLAN)), null);
  const asks = 'for the work Claude does in this window. Press Enter to open Claude Code with that sign-in, or close this window to open nothing.';
  for (const account of [CONSOLE, KEY, HELPER, VERTEX, BEDROCK])
    assert.equal(payerNotice(windowSignIn(account)), 'That account, not a Claude plan, pays ' + asks, account.authMethod + ' ' + account.apiProvider);
  // What SPIRALMESH cannot name may be a Claude plan after all, so the line does not say it is none; it still waits.
  assert.equal(payerNotice(windowSignIn(TOKEN)), 'SPIRALMESH cannot tell whether that sign-in is a Claude plan. The account behind that sign-in pays ' + asks);
  // In the launcher: the status call, then the steps and the wait, then the same bytes checked again, then the window,
  // which is started with the kind that was reported. The S11 tests below run main itself and read that order from its calls.
});

const unread = /^SPIRALMESH could not read an answer in this window, so Claude Code was not opened\.$/;
const notEnter = /^SPIRALMESH read something other than Enter alone, so Claude Code was not opened\.$/;
// A stand-in for the console of the window: each read gives the next line, and the clock has then moved by the time the
// person took to answer it (an item is [text, milliseconds after the question]; null as text is a closed input).
const asked = (...answers) => {
  let clock = 0, reads = 0;
  const said = [];
  const read = buffer => { const [text, after] = answers[reads++] ?? [null, 0]; clock += after; return text === null ? 0 : buffer.write(text, 'latin1'); };
  return { run: () => waitForEnter(read, { now: () => clock, say: line => said.push(line) }), said, reads: () => reads };
};
const READ_AND_PRESSED = 1500;

test('R6: the wait reads one line and takes only Enter alone as yes; a closed or unreadable input is no answer, a line with anything typed is not Enter, and then Claude Code is not opened', () => {
  for (const enter of ['\r\n', '\n', '\r']) {
    const window = asked([enter, READ_AND_PRESSED]);
    assert.equal(window.run(), undefined, 'Enter alone, as ' + JSON.stringify(enter));
    assert.deepEqual([window.said, window.reads()], [[], 1]);
  }
  // S8: before this rule any line was a yes, so n and Enter opened Claude Code under a sign-in the owner meant to refuse.
  for (const line of ['n\r\n', 'no\n', 'y\r\n', 'yes\n', ' \r\n', '\r\n\r\n', 'x'])
    assert.throws(() => asked([line, READ_AND_PRESSED]).run(), { message: notEnter }, JSON.stringify(line));
  assert.throws(() => asked(['y'.repeat(2000), READ_AND_PRESSED]).run(), { message: notEnter }, 'a line longer than the read');
  assert.throws(() => asked([null, READ_AND_PRESSED]).run(), { message: unread }, 'the input is closed');
  assert.throws(() => waitForEnter(() => { throw Error('EOF'); }), { message: unread }, 'the input cannot be read');
  assert.throws(() => waitForEnter(() => undefined), { message: unread });
});

// S10 (the review of S6, finding 1). Measured 2026-12-13 in a console window: an Enter pressed two seconds before the line
// was printed was read 0 ms after it, and Claude Code would have opened under a sign-in nobody had read about.
test('S10: a key pressed before the who-pays line was shown is no answer: it is dropped, the window says so and asks again, and only a line that comes after a person could read the question counts', () => {
  const gaveUp = /^SPIRALMESH kept reading keys that were pressed before the line was shown, so Claude Code was not opened\.$/;
  assert.equal(ANSWER_TOO_SOON_MS, 400);
  assert.equal(EARLY_KEY, 'SPIRALMESH read a key that was pressed before that line was shown, and did not count it. Press Enter now to open Claude Code with that ' +
    'sign-in, or close this window to open nothing.');
  // The measured case: an Enter that waited in the console is read at once. It opens nothing; the next one does.
  let window = asked(['\r\n', 0], ['\r\n', 2000]);
  assert.equal(window.run(), undefined);
  assert.deepEqual([window.said, window.reads()], [[EARLY_KEY], 2]);
  // An early line is dropped, not judged: an early n is no refusal, and an early Enter is no yes.
  window = asked(['n\r\n', 5], ['\r\n', 3000]);
  assert.equal(window.run(), undefined);
  assert.deepEqual(window.said, [EARLY_KEY]);
  window = asked(['\r\n', ANSWER_TOO_SOON_MS - 1], ['no\r\n', 900]);
  assert.throws(() => window.run(), { message: notEnter });
  assert.deepEqual(window.said, [EARLY_KEY]);
  // The edge: a line exactly at the limit is an answer.
  window = asked(['\r\n', ANSWER_TOO_SOON_MS]);
  assert.equal(window.run(), undefined);
  assert.deepEqual(window.said, []);
  // An early key and then a closed input: no answer, and Claude Code is not opened.
  window = asked(['\r\n', 0], [null, 0]);
  assert.throws(() => window.run(), { message: unread });
  // A key held down: after ten early lines the window gives up.
  window = asked(...Array.from({ length: 12 }, () => ['\r\n', 3]));
  assert.throws(() => window.run(), { message: gaveUp });
  assert.deepEqual([window.reads(), window.said.length], [10, 10]);
});

// The real read and the real clock, each case in its own process. The process writes a marker file just before it asks,
// so the test knows when the question is out: a line written before that waits in the pipe as an early key does in a
// console, and a line written 700 ms after it is an answer.
test('S10: the real wait, in its own process: a line that waited before the question is dropped and the next one counts; Enter alone goes on, any other line and a closed input do not', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-work-window-wait-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const launcher = new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url).href;
  const run = (name, early, late) => new Promise((resolve, reject) => {
    const marker = path.join(dir, name + '.asking');
    const script = `import { writeFileSync } from 'node:fs'; const { waitForEnter } = await import(${JSON.stringify(launcher)}); writeFileSync(${JSON.stringify(marker)}, ''); ` +
      `try { waitForEnter(); console.log('went on'); } catch (error) { console.log(error.message); }`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', reject);
    child.on('close', () => resolve(out.trim().split(/\r?\n/)));
    child.stdin.on('error', () => {});
    (async () => {
      if (early !== undefined) child.stdin.write(early);
      for (let i = 0; i < 400 && !existsSync(marker); i++) await sleep(25);
      await sleep(700);
      if (late !== undefined) child.stdin.write(late);
      child.stdin.end();
    })().catch(reject);
  });
  const [enter, lineFeed, yes, no, closed, earlyThenEnter, earlyOnly] = await Promise.all([run('enter', undefined, '\r\n'), run('lf', undefined, '\n'),
    run('yes', undefined, 'yes\n'), run('no', undefined, 'n\r\n'), run('closed'), run('early-then-enter', '\r\n', '\r\n'), run('early-only', '\r\n')]);
  assert.deepEqual(enter, ['went on']);
  assert.deepEqual(lineFeed, ['went on']);
  assert.equal(yes.length, 1);
  assert.match(yes[0], notEnter);
  assert.equal(no.length, 1);
  assert.match(no[0], notEnter);
  assert.equal(closed.length, 1);
  assert.match(closed[0], unread);
  assert.deepEqual(earlyThenEnter, [EARLY_KEY, 'went on'], 'the line that waited is dropped; the one that came after the question opens');
  assert.equal(earlyOnly.length, 2);
  assert.deepEqual(earlyOnly[0], EARLY_KEY);
  assert.match(earlyOnly[1], unread, 'only an early key, then a closed input: nothing opens');
});

// S10 (the review of S1, finding 5): the settings file of Claude Code.
test('S10: the four switches are also read from the env block of Claude Code\'s own settings file, by name in any letter case; nothing else of that file is used, and a file that cannot be read as settings counts as all four set', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-work-window-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const withFile = content => { writeFileSync(file, content); return settingsSwitches(file); };
  const none = { switches: {}, unread: false };
  const all = { switches: Object.fromEntries(FOUR.map(name => [name, '1'])), unread: true };
  assert.deepEqual(settingsSwitches(path.join(dir, 'no-such-file.json')), none, 'no file: no switch there');
  assert.deepEqual(withFile('{}'), none);
  assert.deepEqual(settingsSwitches(path.join(file, 'below-a-file.json')), none, 'no such folder: no switch there');
  assert.deepEqual(withFile(JSON.stringify({ model: 'invented', apiKeyHelper: 'invented.cmd', env: { OTHER_SWITCH: '1', ANTHROPIC_API_KEY: 'invented-key' } })), none,
    'other entries are not looked at');
  assert.deepEqual(withFile(JSON.stringify({ env: { do_not_track: 'yes', Claude_Code_Disable_Feature_Flags: '1', ANTHROPIC_API_KEY: 'invented-key',
    DISABLE_TELEMETRY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: null } })),
  { switches: { DO_NOT_TRACK: 'yes', CLAUDE_CODE_DISABLE_FEATURE_FLAGS: '1' }, unread: false }, 'his value, by name; an empty value or null is not set');
  // Codex's check of S10: a true, false or number value is his value too, and is carried as its text, never turned into 1.
  assert.deepEqual(withFile(JSON.stringify({ env: { DO_NOT_TRACK: 1, DISABLE_TELEMETRY: true, CLAUDE_CODE_DISABLE_FEATURE_FLAGS: false, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 0 } })),
    { switches: { DO_NOT_TRACK: '1', DISABLE_TELEMETRY: 'true', CLAUDE_CODE_DISABLE_FEATURE_FLAGS: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '0' }, unread: false },
    'a true, false or number value is carried as its text');
  assert.deepEqual(withFile(JSON.stringify({ env: { DO_NOT_TRACK: ['1'], DISABLE_TELEMETRY: { on: true } } })),
    { switches: { DO_NOT_TRACK: '1', DISABLE_TELEMETRY: '1' }, unread: false }, 'a list or an object is no value Claude Code could use: the switch counts as set, to 1');
  // The text values he may have written, each as it is: none is read or changed by SPIRALMESH.
  for (const value of ['0', 'false', 'no', 'off', '1', 'true', ' 1 ', 'anything'])
    assert.deepEqual(withFile(JSON.stringify({ env: { DO_NOT_TRACK: value } })).switches, { DO_NOT_TRACK: value }, JSON.stringify(value));
  assert.deepEqual(withFile(String.fromCharCode(0xfeff) + JSON.stringify({ env: { DO_NOT_TRACK: '1' } })), { switches: { DO_NOT_TRACK: '1' }, unread: false }, 'a byte order mark');
  for (const [name, content] of [['not JSON', 'env: DO_NOT_TRACK'], ['a list', '[]'], ['a text', '"settings"'], ['null', 'null'], ['env as a list', '{"env":[]}'],
    ['env as text', '{"env":"DO_NOT_TRACK=1"}'], ['larger than one megabyte', ' '.repeat(1024 * 1024) + '{}']])
    assert.deepEqual(withFile(content), all, name);
  assert.deepEqual(settingsSwitches(dir), all, 'a folder in place of the file');

  // The switches read there are his switches: carried with his value in both modes, and under the developer option they
  // keep the channel off, as a switch in his environment does.
  const fromFile = { DO_NOT_TRACK: 'yes' };
  assert.deepEqual(ringMode(PC, true, fromFile), { ring: false, kept: ['DO_NOT_TRACK'] });
  assert.deepEqual(ringMode(PC, true, {}), { ring: true, kept: [] });
  assert.deepEqual(ringMode({ ...PC, DISABLE_TELEMETRY: '1' }, true, fromFile), { ring: false, kept: ['DISABLE_TELEMETRY', 'DO_NOT_TRACK'] });
  for (const [mode, options] of MODES) {
    assert.deepEqual(ofFour(workWindowEnvironment(PC, { ...options, settings: fromFile })), { ...expected([]), DO_NOT_TRACK: 'yes' }, mode);
    // Where his environment and his settings file both name a switch, the settings file's value is carried.
    assert.equal(workWindowEnvironment({ ...PC, DO_NOT_TRACK: '0' }, { ...options, settings: fromFile }).DO_NOT_TRACK, 'yes', mode);
    assert.equal(workWindowEnvironment({ ...PC, DO_NOT_TRACK: '0' }, { ...options, settings: {} }).DO_NOT_TRACK, '0', mode);
    assert.equal(workWindowEnvironment(PC, { ...options, settings: { DISABLE_TELEMETRY: '0' } }).DISABLE_TELEMETRY, '0', mode + ': his value, also for one of the own two');
  }
  assert.equal(SETTINGS_UNREAD, 'SPIRALMESH could not read Claude Code\'s settings file (settings.json) to see your privacy switches, so this window turns all ' +
    'four on and asks Claude Code for no channel.');
});

// S10 (the review of S1, finding 4) pinned by source text that main gives Claude Code the window's own environment and
// folder. S11 runs main itself with stand-ins instead (the tests at the end of this file), so the source pins are gone.

test('R6: the launcher hands the bridge only the kind, as --reported-sign-in, and the preview, which asks Claude Code nothing, names no sign-in', () => {
  for (const kind of WINDOW_SIGN_INS)
    assert.deepEqual(plan(os.tmpdir(), { signIn: kind }).mcp.mcpServers.spiralmesh.args.slice(-2), ['--reported-sign-in', kind]);
  // The label, or the whole report, is never an argument.
  for (const other of [windowSignIn(PLAN), windowSignIn(PLAN).label, 'Plan', undefined])
    assert.equal(plan(os.tmpdir(), { signIn: other }).mcp.mcpServers.spiralmesh.args.includes('--reported-sign-in'), false, JSON.stringify(other));
  const file = fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [file, '--data-dir', os.tmpdir(), '--preview'], { env: { ...process.env, CLAUDE_CONFIG_DIR: NO_SETTINGS }, encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  const preview = JSON.parse(run.stdout);
  assert.equal(preview.mcp.mcpServers.spiralmesh.args.includes('--reported-sign-in'), false);
  assert.equal(preview.steps[0], 'SPIRALMESH: this opens Claude Code with your own sign-in. Its limits and prices apply; SPIRALMESH sets no dollar cap.');
});
// ---------- S11: main itself, every step, with stand-ins for this PC ----------

// The final review of the launcher (finding 12) broke main in seven places, one at a time, and every test passed: main
// was held by its source text only. Here main runs as it runs in a window, with stand-ins for what touches the PC: the
// files it asks about, the app check, Claude Code's status answer and Claude Code itself, this window's lines and its
// wait. Nothing real is checked or started, and the settings folder is the test's own.
const PLAN_ANSWER = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' };
const API_ANSWER = { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' };
function mainWorld(t, { answer = PLAN_ANSWER, exit = 0, statusError = null, settings, env = {}, flags = [], workspace = true, app = true, changed = false,
  startError = null, waitRefuses = null } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-main-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (settings !== undefined) writeFileSync(path.join(root, 'settings.json'), settings);
  const home = path.join(root, 'home'), data = path.join(root, 'data');
  const client = path.join(home, '.local', 'bin', 'claude.exe');
  const source = { SystemRoot: 'C:\\Windows', CLAUDE_CONFIG_DIR: root, ...env };
  const calls = [];
  const deps = { argv: ['--data-dir', data, ...flags], source, home,
    exists: file => file === client ? app : file === path.join(data, 'brain-work', 'claude.json') ? workspace : false,
    makeDir: (dir, options) => { calls.push(['folder', dir, options]); },
    verify: file => { calls.push(['check', file]); return 'a'.repeat(64); },
    digest: file => { calls.push(['again', file]); return (changed ? 'b' : 'a').repeat(64); },
    run: (file, args, options) => {
      const status = args[1] === 'auth';
      calls.push([status ? 'status' : 'start', file, args, options]);
      // The answer is on the standard output; the other stream says something else, so a launcher that read it would show.
      if (status) return statusError ? { error: statusError, status: null, stdout: '', stderr: '' }
        : { status: exit, stdout: typeof answer === 'string' ? answer : JSON.stringify(answer), stderr: JSON.stringify(PLAN_ANSWER) };
      return startError ? { error: startError, status: null } : { status: 7 };
    },
    say: line => { calls.push(['say', line]); },
    wait: () => { calls.push(['wait']); if (waitRefuses) throw Error(waitRefuses); } };
  const kinds = () => calls.map(call => call[0]);
  const said = () => calls.filter(call => call[0] === 'say').map(call => call[1]);
  return { deps, calls, kinds, said, client, data, source, folder: path.join(data, 'brain-work-claude') };
}
// The arguments of the window's bridge, as the configuration that main hands to Claude Code holds them.
const bridgeArgs = args => JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.spiralmesh.args;

test('S11: main, for a Claude plan: it says that it is checking, checks the app, asks Claude Code for its status and starts it with the window\'s one environment in the window\'s own folder, names what Claude Code reported in its first step, asks nothing, and gives back Claude Code\'s exit status', t => {
  const w = mainWorld(t);
  assert.equal(main(w.deps), 7, 'the exit status of Claude Code');
  assert.deepEqual(w.kinds(), ['say', 'check', 'folder', 'status', 'say', 'again', 'start'], 'in this order, and no wait for a Claude plan');
  assert.equal(CHECKING, 'SPIRALMESH is checking the Claude Code app on this PC before opening it. This can take up to half a minute. Please wait.');
  const [checking, check, folder, status, steps, again, start] = w.calls;
  assert.equal(checking[1], CHECKING, 'the first line of the window');
  assert.deepEqual([check[1], again[1]], [w.client, w.client], 'Claude Code is the app in the profile folder, checked before and again right before it starts');
  assert.deepEqual(folder.slice(1), [w.folder, { recursive: true }]);
  const env = workWindowEnvironment(w.source, { ring: false, settings: {} });
  assert.deepEqual(status.slice(1), [w.client, ['--restricted', 'auth', 'status', '--json'], { env, cwd: w.folder, encoding: 'utf8', windowsHide: true, timeout: 15000 }]);
  assert.equal(steps[1], stepsFor({ ring: false, signIn: windowSignIn(PLAN_ANSWER) }).join('\n'));
  assert.match(steps[1], /^SPIRALMESH: this opens Claude Code with your own sign-in, which Claude Code reports as a Claude plan \(Max\)\. /, 'the first step names what Claude Code reported');
  assert.deepEqual(start.slice(1), [w.client, plan(w.data, { ring: false, signIn: 'plan' }).args, { env, cwd: w.folder, stdio: 'inherit' }]);
  assert.deepEqual(bridgeArgs(start[2]).slice(-2), ['--reported-sign-in', 'plan'], 'the bridge is handed the kind');
  assert.equal(bridgeArgs(start[2])[1], '--brain-work', 'and runs in its plain mode');
  assert.equal(start[2].includes('--dangerously-load-development-channels'), false, 'no channel by default');
  // main reads this PC's environment and profile only through its arguments.
  const text = readFileSync(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url), 'utf8');
  const body = text.slice(text.indexOf('export function main('), text.indexOf('export const staysOpen'));
  assert.deepEqual([body.split('process.env').length - 1, body.split('homedir()').length - 1, body.split('spawnSync').length - 1, body.split('console.').length - 1],
    [1, 1, 1, 1], 'each only as the default of its argument');
  assert.doesNotMatch(body, /with your Claude plan|authMethod !== 'claude\.ai'|subscriptionType/, 'the launcher no longer asks for a Claude plan');
});

test('S11: main, for a sign-in that is not a Claude plan: the who-pays line comes after the steps, the wait comes after it and before the app is checked again and started; a wait that refuses starts nothing', t => {
  const w = mainWorld(t, { answer: API_ANSWER });
  assert.equal(main(w.deps), 7);
  assert.deepEqual(w.kinds(), ['say', 'check', 'folder', 'status', 'say', 'say', 'wait', 'again', 'start']);
  assert.deepEqual(w.said().slice(1), [stepsFor({ ring: false, signIn: windowSignIn(API_ANSWER) }).join('\n'), payerNotice(windowSignIn(API_ANSWER))]);
  assert.match(w.said()[1], /which Claude Code reports as an Anthropic API account\. /);
  assert.deepEqual(bridgeArgs(w.calls.at(-1)[2]).slice(-2), ['--reported-sign-in', 'api'], 'the kind read from the standard output, not from the other stream');
  // The person typed something, or closed the window: nothing is started.
  const refused = mainWorld(t, { answer: API_ANSWER, waitRefuses: 'SPIRALMESH read something other than Enter alone, so Claude Code was not opened.' });
  assert.throws(() => main(refused.deps), /^Error: SPIRALMESH read something other than Enter alone, so Claude Code was not opened\.$/);
  assert.deepEqual(refused.kinds(), ['say', 'check', 'folder', 'status', 'say', 'say', 'wait']);
  // A sign-in SPIRALMESH cannot name waits too.
  const unknown = mainWorld(t, { answer: { loggedIn: true, authMethod: 'oauth_token' } });
  main(unknown.deps);
  assert.deepEqual([unknown.kinds().includes('wait'), unknown.said()[2]], [true, payerNotice({ kind: 'unknown' })]);
});

test('S11: main refuses before it starts anything: no data folder, a workspace that is not open, no Claude Code app, an app that changed after the check, no sign-in, and no answer from Claude Code, which is not called no sign-in', t => {
  const refuses = (options, words, kinds) => {
    const w = mainWorld(t, options);
    assert.throws(() => main(w.deps), error => error.message === words, JSON.stringify(options) + ' -> ' + words);
    assert.deepEqual(w.kinds(), kinds, JSON.stringify(options));
  };
  assert.throws(() => main({ ...mainWorld(t).deps, argv: [] }), /^Error: Open Claude Code from the SPIRALMESH project screen\.$/);
  assert.throws(() => main({ ...mainWorld(t).deps, argv: ['--data-dir', 'relative/folder'] }), /^Error: Open Claude Code from the SPIRALMESH project screen\.$/);
  refuses({ workspace: false }, 'Open the SPIRALMESH workspace first, then press Open Claude Code again.', []);
  refuses({ app: false }, 'Install the official Claude Code Windows app and sign in, then press Open Claude Code again.', []);
  refuses({ changed: true }, 'The Claude Code app changed while SPIRALMESH checked it. Press Open Claude Code again.', ['say', 'check', 'folder', 'status', 'say', 'again']);
  const asked = ['say', 'check', 'folder', 'status'];
  assert.equal(NOT_SIGNED_IN, 'Claude Code reports no stored sign-in in this window. Sign in to Claude Code with your Claude plan or an Anthropic Console account ' +
    '(a key or a provider set only by an environment variable or in the settings file of Claude Code is not used here), then press Open Claude Code again.');
  refuses({ exit: 1, answer: { loggedIn: false, authMethod: 'none' } }, NOT_SIGNED_IN, asked);
  refuses({ answer: { loggedIn: true, authMethod: 'none' } }, NOT_SIGNED_IN, asked);
  refuses({ exit: 1, answer: 'not signed in' }, NOT_SIGNED_IN, asked);
  // No answer: the call timed out or could not start, or it ended well with text that is no JSON.
  assert.equal(NO_STATUS_ANSWER, 'Claude Code did not answer in time when SPIRALMESH asked which kind of sign-in this window has. A first start can be slow. ' +
    'Press Open Claude Code again.');
  refuses({ statusError: Object.assign(Error('spawnSync claude.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }) }, NO_STATUS_ANSWER, asked);
  refuses({ answer: 'Starting up...' }, NO_STATUS_ANSWER, asked);
  refuses({ answer: '' }, NO_STATUS_ANSWER, asked);
  // Claude Code itself could not be started: said plainly, after the one try.
  refuses({ startError: Error('spawn failed') }, 'Claude Code could not open.', ['say', 'check', 'folder', 'status', 'say', 'again', 'start']);
});

test('S11: main in a real window says what the preview says: the line for a settings file that could not be read, and the line for a ring kept off; with the developer option and no switch set the window asks for the channel', t => {
  // A settings file that is no settings: all four switches on, said in the window's own steps (not only in --preview).
  const unread = mainWorld(t, { settings: '{ "env": ' });
  main(unread.deps);
  assert.equal(unread.said()[1], [...stepsFor({ ring: false, signIn: windowSignIn(PLAN_ANSWER) }), SETTINGS_UNREAD].join('\n'));
  const started = unread.calls.at(-1)[3].env;
  assert.deepEqual(PERSON_SWITCHES.map(name => started[name]), ['1', '1', '1', '1']);
  // The developer option with a switch of the person's: the window opens plain and says why.
  const kept = mainWorld(t, { flags: ['--ring'], settings: JSON.stringify({ env: { DO_NOT_TRACK: '0' } }) });
  main(kept.deps);
  assert.equal(kept.said()[1], [...stepsFor({ ring: false, signIn: windowSignIn(PLAN_ANSWER) }), ringKeptOff(['DO_NOT_TRACK'])].join('\n'));
  assert.equal(kept.calls.at(-1)[2].includes('--dangerously-load-development-channels'), false);
  assert.equal(kept.calls.at(-1)[3].env.DO_NOT_TRACK, '0', 'with his value');
  // The developer option with none set: the channel is asked for, with the ring steps, and SPIRALMESH's own two are left out.
  const ring = mainWorld(t, { flags: ['--ring'] });
  main(ring.deps);
  assert.equal(ring.said()[1], stepsFor({ ring: true, signIn: windowSignIn(PLAN_ANSWER) }).join('\n'));
  assert.deepEqual(ring.calls.at(-1)[2].slice(-2), ['--dangerously-load-development-channels', 'server:spiralmesh']);
  assert.deepEqual(PERSON_SWITCHES.filter(name => name in ring.calls.at(-1)[3].env), []);
  assert.deepEqual(ring.calls.at(-1)[3].env, ring.calls.find(call => call[0] === 'status')[3].env, 'the status call and the window share one environment');
  // --preview says one JSON text, names no sign-in and asks Claude Code nothing.
  const preview = mainWorld(t, { flags: ['--preview'], workspace: false, app: false });
  assert.equal(main(preview.deps), undefined);
  assert.deepEqual(preview.kinds(), ['say']);
  assert.deepEqual(JSON.parse(preview.said()[0]).steps, stepsFor());
});

test('S11: the app\'s bytes are read whole for the second check, and a refusal keeps only a real window open', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-digest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // More than one read of the file: one megabyte and a little.
  const bytes = Buffer.alloc((1 << 20) + 7, 'spiralmesh');
  writeFileSync(path.join(dir, 'app.bin'), bytes);
  assert.equal(fileDigest(path.join(dir, 'app.bin')), createHash('sha256').update(bytes).digest('hex'));
  writeFileSync(path.join(dir, 'empty.bin'), '');
  assert.equal(fileDigest(path.join(dir, 'empty.bin')), createHash('sha256').digest('hex'));
  assert.deepEqual([staysOpen(['node', 'launcher'], true), staysOpen(['node', 'launcher', '--preview'], true), staysOpen(['node', 'launcher'], undefined),
    staysOpen(['node', 'launcher'], false)], [true, false, false, false]);
});

test('S11: the settings file once more: env null and a file Windows refuses to open count as all four set; a value with a control character is not carried', t => {
  const withFile = text => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'claude-settings-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(path.join(dir, 'settings.json'), text);
    return settingsSwitches(path.join(dir, 'settings.json'));
  };
  const allFour = { switches: Object.fromEntries(PERSON_SWITCHES.map(name => [name, '1'])), unread: true };
  for (const env of ['null', '7', '"text"', '[]', 'true']) assert.deepEqual(withFile('{"env": ' + env + '}'), allFour, 'env ' + env);
  // The file is there and cannot be opened (EPERM, EACCES, EBUSY): that is not "no file".
  const refused = code => settingsSwitches('settings.json', { stat: () => { throw Object.assign(Error(code), { code }); } });
  for (const code of ['EPERM', 'EACCES', 'EBUSY', 'EISDIR', undefined]) assert.deepEqual(refused(code), allFour, String(code));
  for (const code of ['ENOENT', 'ENOTDIR']) assert.deepEqual(refused(code), { switches: {}, unread: false }, code);
  assert.deepEqual(settingsSwitches('settings.json', { stat: () => ({ size: 10 }), read: () => { throw Object.assign(Error('EPERM'), { code: 'EPERM' }); } }), allFour, 'refused at the read');
  // A value Node would refuse to start a program with, naming it in its message, is not carried.
  for (const bad of ['1\u0000secret-looking-text', 'a\nb', '\u001b[8m', 'x\u007f'])
    assert.deepEqual(withFile(JSON.stringify({ env: { DO_NOT_TRACK: bad, DISABLE_TELEMETRY: 'kept as it is' } })),
      { switches: { DO_NOT_TRACK: '1', DISABLE_TELEMETRY: 'kept as it is' }, unread: false }, JSON.stringify(bad));
});

// S12: the launcher as a real process, with the real defaults of main, up to its first two refusals. The profile folder is
// the test's own, so no Claude Code app is found there and nothing real is checked or started.
test('S12: the launcher itself, started as its window starts it, refuses a workspace that is not open and a PC without the Claude Code app, each in one plain line, and ends', t => {
  const file = fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url));
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-launcher-real-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !FOUR.includes(name.toUpperCase())));
  const start = data => spawnSync(process.execPath, [file, '--data-dir', data], { env: { ...clean, CLAUDE_CONFIG_DIR: NO_SETTINGS, USERPROFILE: root, HOME: root },
    encoding: 'utf8', windowsHide: true, timeout: 20000 });
  const closed = start(path.join(root, 'no-workspace'));
  assert.deepEqual([closed.status, closed.stdout, closed.stderr.trim()], [1, '', 'Open the SPIRALMESH workspace first, then press Open Claude Code again.']);
  // The workspace's own file is there; the profile folder holds no Claude Code app.
  const data = path.join(root, 'data');
  mkdirSync(path.join(data, 'brain-work'), { recursive: true });
  writeFileSync(path.join(data, 'brain-work', 'claude.json'), '{}');
  const noApp = start(data);
  assert.deepEqual([noApp.status, noApp.stdout, noApp.stderr.trim()], [1, '', 'Install the official Claude Code Windows app and sign in, then press Open Claude Code again.']);
});
