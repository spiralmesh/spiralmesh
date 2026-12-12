// OI-0129 (security review F24, THE_BRIDGE's repair order of 2026-12-10): the owner-only folder check starts Windows
// PowerShell. On a busy PC that start alone outlasted its 10 second limit, which failed four full test runs and can
// close the app as it starts. The limit is now 30 seconds and a run that hit it is tried once more. A folder that is
// not private still fails at the first try: a second run must never turn that failure into a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The stand-in runs below never start a process; on a PC with no SystemRoot they still need a folder name to join.
process.env.SystemRoot ??= 'C:\\Windows';
const { FOLDER_CHECK, privateDirectory, protectOnWindows } = await import('../src/terminal-bridge.js');

const timedOut = () => Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT' });
const notPrivate = () => Object.assign(new Error('Command failed: powershell.exe'), { status: 1 });
// A stand-in for the helper run: each call takes the next outcome; an outcome throws, and no outcome left means it passed.
function standIn(outcomes) {
  const calls = [];
  return { calls, run(file, args, options) { calls.push({ file, args, options }); const next = outcomes.shift(); if (next) throw next(); } };
}
const FOLDER = 'C:\\data\\brain';

test('folder check: one passing run, with a 30 second limit and the folder passed as data', () => {
  assert.deepEqual({ ...FOLDER_CHECK }, { timeoutMs: 30_000, tries: 2 });
  const { calls, run } = standIn([]);
  assert.equal(protectOnWindows(FOLDER, { run }), 1);
  assert.equal(calls.length, 1);
  assert.equal(path.win32.basename(calls[0].file).toLowerCase(), 'powershell.exe');
  assert.equal(calls[0].options.timeout, 30_000);
  assert.deepEqual(Object.keys(calls[0].options.env).sort(), ['SPIRALMESH_TERMINAL_DIRECTORY', 'SystemRoot']);
  assert.equal(calls[0].options.env.SPIRALMESH_TERMINAL_DIRECTORY, FOLDER);
  assert.ok(!calls[0].args.join(' ').includes(FOLDER), 'the folder is never part of the command text');
});

test('folder check: a run that hit its time limit is tried once more, the same way', () => {
  const { calls, run } = standIn([timedOut]);
  assert.equal(protectOnWindows(FOLDER, { run }), 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
});

test('folder check: two runs that hit the limit fail, and there is no third run', () => {
  const { calls, run } = standIn([timedOut, timedOut]);
  assert.throws(() => protectOnWindows(FOLDER, { run }), { code: 'ETIMEDOUT' });
  assert.equal(calls.length, 2);
});

test('folder check: a folder that is not private fails at the first run and is never tried again', () => {
  const { calls, run } = standIn([notPrivate]);
  assert.throws(() => protectOnWindows(FOLDER, { run }), { status: 1 });
  assert.equal(calls.length, 1);
});

test('folder check control: a new folder in a fresh data folder passes for real on Windows', { skip: process.platform !== 'win32' }, t => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'private-directory-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(privateDirectory(dataDir, 'brain'), path.join(realpathSync(dataDir), 'brain'));
  assert.throws(() => privateDirectory(dataDir, 'elsewhere'), /Unknown private directory/);
});
