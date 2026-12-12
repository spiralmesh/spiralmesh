// Candidate 4 review, Tally's ruling F6: the full check (verify.mjs) runs every installed-browser Beta 1 journey. Each
// test/browser-brain*.mjs file is named in one run(...) line of verify.mjs, after its --backend-only exit, so a journey added
// to the test folder cannot be left out of the full check without this test failing. It only reads files; nothing runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const verify = readFileSync(new URL('verify.mjs', root), 'utf8');
const journeys = readdirSync(new URL('test/', root)).filter(name => /^browser-brain.*\.mjs$/.test(name)).sort();

test('verify.mjs runs every Beta 1 browser journey in the test folder (test/browser-brain*.mjs), each once, in the browser part of the check', () => {
  assert.ok(journeys.length >= 5, 'the five Beta 1 journeys are in the test folder');
  assert.ok(journeys.includes('browser-brain-codex-app.mjs'), 'the Codex app journey is one of them');
  const exit = verify.indexOf("if (values['backend-only'])");
  assert.ok(exit > 0, 'verify.mjs has its --backend-only exit');
  const browserPart = verify.slice(exit);
  const named = [...browserPart.matchAll(/^run\('[^'\n]+', \['test\/(browser-brain[^']*\.mjs)', \.\.\.browserArgs\('[^'\n]+'\)\]\);\r?$/gm)].map(match => match[1]);
  assert.deepEqual([...named].sort(), journeys, 'each journey file is named in one run line, and each named file is in the test folder');
  assert.equal(new Set(named).size, named.length, 'no journey is named twice');
});
