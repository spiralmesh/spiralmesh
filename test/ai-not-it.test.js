// F-W3 (THE_BRIDGE's rule, carried in every Article 11 record): an AI is never "it". The Beta 1 screens, the texts the
// workspace writes for them (plan reasons, decisions, the approval receipt) and the Beta 1 guide name the AI or use no
// pronoun. These are the phrasings that called an AI "it" before candidate 3; none may come back. Lines where "it" is a
// window, a task, a file or a decision are not AI pronouns and stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const FILES = ['ui/app.js', 'src/brain-plan.js', 'src/brain-work.js', 'src/brain.js', 'docs/BETA1-GUIDE.md'];
const BANNED = [/checks? its own work/, /says it cannot/, /said it could not/, /in its own app/, /so it can start/, /shows its warning/,
  /warning of its own/, /stalls when its run/, /product it runs on/, /'its run (ended|failed)/, /so it did not start/, /'its own plan'/,
  /named on its task/, /'its task takes/, /or it has no result/, /when it asks, choose/, /If it is not ' [+]/, /task needs it, your project/,
  /stalls, its backup/, /[Ww]aiting its turn/, /[(]it needs a strong graphics/, /Codex itself when a task needs it/,
  // Candidate 4: four more that F-W3 missed.
  /explaining what it found/, /so it turns your words/, /all of that work, on its/, /you see its one line/, /a document it needs/,
  // Candidate 4, route (ii) (Tally's ruling h, critique C4): words on the codex-app route that would call Codex it; and the
  // guide's name line (more_names.md item C2).
  /does not start it\b/, /\bring it\b/, /if it has one/,
  // Tally's ruling F3: a decision is followed from that AI's next step, never from "its" next step.
  /from its next step/];
// The older job screens are hidden in Beta 1 and keep their words until they are reviewed: named here, not skipped silently.
const OLDER = ['A builder never checks its own work, so choose a different checker.',
  'is still the same model, and never checks its own work.'];

test('F-W3: no Beta 1 screen line, workspace text or guide line calls an AI "it"', () => {
  const hits = [];
  for (const name of FILES)
    read(name).split(/\r?\n/).forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return; // a comment is not a screen line
      for (const banned of BANNED) if (banned.test(line) && !OLDER.some(text => line.includes(text))) hits.push(name + ':' + (i + 1) + ' ' + banned);
    });
  assert.deepEqual(hits, []);
  // Ruling F3: that phrase does not come back split by a line break, or by a string joined over two lines, either.
  for (const name of FILES) assert.doesNotMatch(read(name), /from its[\s'+]+next[\s'+]+step/, name);
});

test('F-W3: the new words are where the old ones were', () => {
  const app = read('ui/app.js');
  for (const text of ['so work is never checked by the AI that did it.', 'reports being unable to do task', 'reported being unable to do task',
    'Sign in to Codex in the Codex app', 'A new window named SPIRALMESH Claude opens on your own Claude Code sign-in.', 'When Claude Code shows the warning about development channels',
    'the backup named on that task', 'Codex stalls when a Codex run fails', 'Each AI is listed by product.'])
    assert.ok(app.includes(text), text);
  // Route (ii): the codex-app words name Codex.
  for (const text of ['SPIRALMESH cannot start Codex or ring a Codex chat.', 'SPIRALMESH does not start Codex or sign you in',
    'For each Codex task you type one line in a Codex chat; this screen shows the line.', 'Codex stalls when no Codex chat opens the task within '])
    assert.ok(app.includes(text), text);
  assert.ok(read('src/brain-work.js').includes("'and work is never checked by the AI that did it.'"));
  assert.ok(read('src/brain-plan.js').includes('did, so work is never checked by the AI that did it.`'));
  for (const text of ['Claude Code is the best fit for research and for explaining what the research found.', 'Claude Code is the best fit for planning and writing, and turns your words into the brief everyone works from.'])
    assert.ok(read('src/brain-plan.js').includes(text), text);
  for (const text of ['paid by', 'the account that AI is signed in with, and the first AI checks it.', 'you see the one line that AI wrote', 'if there is one',
    'SPIRALMESH does not start Codex or sign you in', 'SPIRALMESH cannot start Codex or ring a Codex chat.'])
    assert.ok(read('docs/BETA1-GUIDE.md').includes(text), text);
  assert.ok(read('src/brain.js').includes("'that task takes the same task under this approval;"));
  // Ruling F3: the decision card, both of its toasts and the guide say that every AI follows a decision from that AI's next step.
  assert.ok(app.includes("every AI follows it from that AI\\'s ' +"), 'the decision card');
  assert.equal(app.split("Every AI follows it from that AI\\'s next step.").length - 1, 2, 'both toasts');
  assert.ok(read('docs/BETA1-GUIDE.md').includes("every AI follows it from that AI's next\nstep."), 'the guide');
});
