// OI-0131 (THE_BRIDGE's repair order of 2026-12-10). CASE's practice run of a real job on a62678a: the Claude Code window
// that SPIRALMESH opened said its channel was ignored and not available, so no ring reached it and every task waited
// until someone typed Continue this project. Claude Code offers channels only while it may fetch its feature flags, and
// four environment switches stop that; the window's environment set two of them. These tests hold the window's
// environment to none of the four, whatever this PC's own environment says, while the switches that do not touch the
// ring stay on. What a real Claude Code window does with this environment is measured, not tested here: see the freeze
// note's list of real runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { CHANNEL_BLOCKERS, plan, steps, workWindowEnvironment } from '../bin/spiralmesh-claude-work.mjs';
import { sessionEnvironment } from '../bin/shared-project-claude.mjs';

const FOUR = ['DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_FEATURE_FLAGS'];
const PC = { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\owner', TEMP: 'C:\\Temp' };

test('the Claude Code work window can hear the ring: it sets none of the four switches that turn channels off', () => {
  assert.deepEqual([...CHANNEL_BLOCKERS], FOUR);
  const env = workWindowEnvironment(PC);
  for (const name of FOUR) assert.equal(Object.hasOwn(env, name), false, name);
});

test('the work window sets none of them even when this PC\'s own environment does, and takes no key or provider from it', () => {
  const env = workWindowEnvironment({ ...PC, DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_FEATURE_FLAGS: '1', ANTHROPIC_API_KEY: 'not-a-real-key', CLAUDE_CODE_USE_BEDROCK: '1' });
  for (const name of FOUR) assert.equal(Object.hasOwn(env, name), false, name);
  assert.equal(Object.hasOwn(env, 'ANTHROPIC_API_KEY'), false);
  assert.equal(Object.hasOwn(env, 'CLAUDE_CODE_USE_BEDROCK'), false);
  assert.equal(env.PATH, PC.PATH);
});

test('the work window still turns off updates, error reports and the feedback command, each by its own switch', () => {
  const env = workWindowEnvironment(PC);
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  assert.equal(env.DISABLE_ERROR_REPORTING, '1');
  assert.equal(env.DISABLE_FEEDBACK_COMMAND, '1');
  assert.equal(env.DISABLE_BUG_COMMAND, '1');
});

test('the work window keeps every other setting of a SPIRALMESH Claude Code window', () => {
  const window = workWindowEnvironment(PC);
  const base = sessionEnvironment(PC);
  for (const [name, value] of Object.entries(base)) if (!FOUR.includes(name)) assert.equal(window[name], value, name);
  assert.deepEqual(Object.keys(window).filter(name => !Object.hasOwn(base, name)).sort(), ['CLAUDE_CODE_DISABLE_TERMINAL_TITLE', 'DISABLE_BUG_COMMAND', 'DISABLE_ERROR_REPORTING', 'DISABLE_FEEDBACK_COMMAND', 'MAX_MCP_OUTPUT_TOKENS']);
  // A long task card is one tool result: the window lets one result be as long as the longest card a plan can make.
  assert.equal(window.MAX_MCP_OUTPUT_TOKENS, '60000');
  assert.equal(window.ENABLE_TOOL_SEARCH, 'false');
  assert.equal(window.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  assert.equal(window.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
});

// F-W4 (CASE's witness run of 2026-12-10): the window fell behind other windows under Claude Code's own title. Claude
// Code is told not to rename it, so it keeps the title cmd start gives it, and the steps say where to find it.
test('F-W4: the work window keeps the title SPIRALMESH Claude and the steps name it on the taskbar', () => {
  assert.equal(workWindowEnvironment(PC).CLAUDE_CODE_DISABLE_TERMINAL_TITLE, '1');
  assert.match(readFileSync(new URL('../src/brain-claude-window.js', import.meta.url), 'utf8'), /start "SPIRALMESH Claude" /);
  assert.match(steps[2], / It stays on your taskbar as SPIRALMESH Claude\.$/);
});

// F-W7 (THE_BRIDGE's run of 2026-12-11): the window came up titled "Select claude", the console's selection mode, which
// pauses it; a first Enter only ends the selection. The steps say what the title shows and what to press first.
test('F-W7: the window steps say that a title starting with Select means the window is paused, and to press Esc once', () => {
  assert.match(steps[1], / If the title of this window starts with Select, the window is paused: press Esc once, then choose\.$/);
});

test('control: the older shared-project window, which has no channel, keeps its environment as it was', () => {
  const env = sessionEnvironment(PC);
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
});

test('the launcher starts Claude Code with the work window\'s environment, asks for the SPIRALMESH channel, and says what to do when no ring arrives', () => {
  const source = readFileSync(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url), 'utf8');
  assert.equal(source.match(/workWindowEnvironment\(process\.env\)/g)?.length, 1);
  assert.equal(/sessionEnvironment\(process\.env\)/.test(source), false, 'the launcher builds no window from the older environment');
  assert.deepEqual(plan(os.tmpdir()).args.slice(-2), ['--dangerously-load-development-channels', 'server:spiralmesh']);
  assert.equal(steps.length, 4);
  assert.match(steps[1], /lists server:spiralmesh\. That is SPIRALMESH itself, on this PC\. Choose "I am using this for local development"/);
  assert.match(steps[3], /^If Claude Code says the channel is not available, .* type: Continue this project$/);
});
