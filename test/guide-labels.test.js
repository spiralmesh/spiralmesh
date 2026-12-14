// Step C (Codex, RMSG-a64a4e40): the Beta 1 guide names every owner action by its exact current button label. Each label
// the guide writes as [Its label] must appear as that exact text in the screens of this build, so the guide and the
// build cannot drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guide = readFileSync(new URL('../docs/BETA1-GUIDE.md', import.meta.url), 'utf8');
const app = readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');

test('every button the Beta 1 guide names is in this build, by its exact label', () => {
  const labels = [...new Set([...guide.matchAll(/\[([^\]\n]+)\]/g)].map(match => match[1]))];
  assert.ok(labels.length >= 15, 'the guide names its buttons');
  const missing = labels.filter(label => !app.includes("'" + label + "'") && !page.includes('>' + label + '<'));
  assert.deepEqual(missing, [], 'labels the guide names that the screens do not show');
});

test('the guide covers the owner path Codex asked for: a fresh project, the one approval, a worker app that approves nothing, resume and the receipt', () => {
  for (const label of ['Start another project', 'Propose a plan', 'Approve plan', 'Open Claude Code', 'Start again', 'Download the receipt'])
    assert.ok(guide.includes('[' + label + ']'), label);
  assert.match(guide, /Opening the window is not an approval: it records no decision and approves nothing\./);
  assert.match(guide, /This is your one approval\./);
  assert.match(guide, /a stall there waits for you instead of switching AIs/);
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(guide), 'the guide is plain ASCII');
});

// Candidate 4 (Tally's rulings B3 and B4): the guide names On hold among the status words, calls the two downloads links (they
// are links on the screen, not buttons), opens SPIRALMESH from its desktop shortcut and lists the Coming features that Team and
// setup shows; and every line a person reads names the Open Claude Code button by its label: the guide, the screens' toast, the
// messages of the Open Claude Code window (bin/spiralmesh-claude-work.mjs) and the Guardian doc. Code comments are not read here.
test('candidate 4 words: the guide names On hold, calls the downloads links, opens SPIRALMESH from its shortcut and lists the Coming features; every line names the Open Claude Code button by its label', () => {
  const flat = guide.replace(/\s+/g, ' ');
  for (const words of ['the top line of The work says what happens now, with a word on its color: Working, Needs you, On hold, Stopped or Finished.',
    'Open it to read it, and use the [Download] link to save it.', '- Use the [Download the receipt] link to keep the record of who did what',
    'Open SPIRALMESH from its desktop shortcut. START_HERE.md in the download says how to make the shortcut once. The screen opens on [Home]',
    'Coming features, not in this beta yet: Local AI, your own API key, Gemini and Grok through the Article 11 AI Connector, names and roles ' +
      "for your AIs, and a page for each AI in that AI's own words. None of them is needed for this beta. [Team and setup] shows them as Coming."])
    assert.ok(flat.includes(words), words);
  assert.doesNotMatch(flat, /press \[Download|Step C build|launch location|Coming later|through Ollama/i);
  const launcher = readFileSync(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url), 'utf8');
  const guardian = readFileSync(new URL('../docs/BRAIN-GUARDIAN.md', import.meta.url), 'utf8');
  assert.ok(app.includes("CLAUDE_WINDOW_WINDOWS_ONLY: 'Open Claude Code works on Windows only in this build.',"), 'the toast');
  assert.ok(launcher.includes("throw Error('Open Claude Code from the SPIRALMESH project screen.');"), 'the window started by hand');
  // S11: six, with the message for a Claude Code that did not answer the status question in time.
  assert.equal(launcher.split(/press Open Claude Code again\./i).length - 1, 6, 'each window message that asks for another press');
  assert.ok(guardian.includes('- **Open Claude Code verifies the Claude Code app.**'), 'the Guardian doc');
  const short = [];
  for (const [name, text] of [['ui/app.js', app], ['bin/spiralmesh-claude-work.mjs', launcher], ['docs/BRAIN-GUARDIAN.md', guardian], ['docs/BETA1-GUIDE.md', guide]])
    text.split(/\r?\n/).forEach((line, i) => { if (!/^\s*\/\//.test(line) && /Open Claude(?! Code)/.test(line)) short.push(name + ':' + (i + 1)); });
  assert.deepEqual(short, [], 'lines that name the button Open Claude');
});
