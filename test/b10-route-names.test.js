// Plan 2, Phase 1 (items 3 and 4): route titles that name no feature after Claude Code, Anthropic, Codex or ChatGPT; one
// line in the app and the docs that SPIRALMESH is not made or endorsed by Anthropic or OpenAI; and no ChatGPT plan or
// managed Codex route left on a page or in a guide. The page parts are drawn by the shipped ui/developer-ui.js and
// ui/app.js in a VM, with no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const LINE = 'SPIRALMESH is not made or endorsed by Anthropic or OpenAI.';
const REMOVED = 'SPIRALMESH no longer starts Codex. This card names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.';
// The guides in the customer package: the packaging step leaves out docs/PUBLICATION.md and docs/review.
const guides = ['README.md', 'START_HERE.md', ...readdirSync(new URL('../docs/', import.meta.url))
  .filter(name => name.endsWith('.md') && name !== 'PUBLICATION.md').map(name => 'docs/' + name)];

test('the app and the docs say that SPIRALMESH is not made or endorsed by Anthropic or OpenAI', () => {
  assert.ok(read('ui/index.html').includes('<footer class="foot"><span id="foot-build">Local edition: runs on this computer only. Stop is always on screen.' +
    '</span><br><span id="not-endorsed">' + LINE + '</span></footer>'));
  // The page names its build in the footer's first line only, so the second line stays on the live page.
  const app = read('ui/app.js');
  assert.ok(app.includes("const foot = document.querySelector('#foot-build');"));
  assert.equal(app.includes("querySelector('.foot')"), false);
  for (const name of ['README.md', 'START_HERE.md', 'docs/THIRD-PARTY-NOTICES.md']) assert.ok(read(name).includes(LINE), name);
});

test('no page names a route or feature after Claude Code, Codex or ChatGPT, and no guide sends anyone to a removed route', () => {
  for (const name of ['ui/app.js', 'ui/developer-ui.js', 'ui/index.html']) {
    const page = read(name);
    for (const old of ['Start in Claude Code', 'Use Claude Code with', "'Claude Code repair'", 'Start Claude Code repair', 'Managed Codex',
      'Native Codex', 'Optional Codex plan recovery', 'Personal ChatGPT plan', 'Customer ChatGPT plan', 'Use my ChatGPT plan',
      'Continue with ChatGPT', 'Install supported Codex', 'Connect ChatGPT plan', 'Claude chat · manual builder', 'Add manual Claude builder',
      '/api/chatgpt-plan', 'chatgpt.com/settings/usage'])
      assert.equal(page.includes(old), false, name + ': ' + old);
  }
  for (const name of guides) {
    const guide = read(name);
    for (const old of ['**Start in Claude Code', '**Use Claude Code with', 'intended commercial connection', 'Install supported Codex',
      'Continue with ChatGPT', 'codex-0.145.0', 'Optional Codex'])
      assert.equal(guide.includes(old), false, name + ': ' + old);
  }
});

const pageSources = ['ui/developer-ui.js', 'ui/app.js'].map(read);
function draw(expression, values) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener() {}
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: () => new Element('div'),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    fetch: async () => { throw Error('This drawing makes no request.'); } });
  for (const source of pageSources) runInContext(source, context);
  Object.assign(context, structuredClone(values));
  return runInContext(expression, context);
}
const text = node => typeof node === 'string' ? node : node.kids.map(text).join('');
const find = (node, match) => typeof node === 'string' ? null : match(node) ? node : node.kids.map(kid => find(kid, match)).find(Boolean) ?? null;
const sourceJob = recoveryTrial => ({ id: 'job-1', status: 'running', revision: 3, goal: 'Export the sum of two inputs.',
  project: { profile: 'javascript-project.v1', editableFiles: ['index.js'] }, recoveryTrial, allowedConnections: [], attempts: [], current: { version: 1 } });
const claudeCard = { policy: 'rc-native-cloud-v1', primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5',
  primarySignIn: 'chosen_at_each_start', maxNativeAttempts: 2, controlledInterruption: false };
const codexCard = { policy: 'rc-native-local-v1', primaryProvider: 'openai_chatgpt_plan', primaryModel: 'gpt-5.6-sol', maxNativeAttempts: 1,
  controlledInterruption: false };
// A card from the earliest releases names no first AI's provider or model: Codex was the only first AI then.
const earliestCard = { policy: 'rc-native-local-v1', primary: 'c1', controlledInterruption: false };

test('the repair box has a neutral title and button, and its plain sentence says that Claude Code makes the repair', () => {
  const box = draw("nativeControls(view,attempt,'claude')", { view: sourceJob(claudeCard), attempt: { id: 'a2', action: 'fix', state: 'sent' } });
  assert.equal(text(find(box, node => node.tag === 'h3')), 'Repair attempt');
  assert.equal(text(find(box, node => node.attrs.id === 'start-native-recovery')), 'Start the repair');
  assert.match(text(box), /Claude Code gets its current version with the failing check output/);
});

test('a card from an earlier release that names Codex offers no Start or Agree and start, and says why', () => {
  const box = draw("nativeControls(view,attempt,'codex')", { view: sourceJob(codexCard), attempt: { id: 'a1', action: 'build', state: 'sent' } });
  assert.equal(find(box, node => node.attrs.id === 'start-native-recovery'), null);
  assert.equal(text(box), REMOVED);
  const card = { lines: ['Goal: Export the sum of two inputs.'], digest: 'd'.repeat(64) };
  const consent = draw('consentCard(view)', { view: { ...sourceJob(codexCard), status: 'draft', card } });
  assert.equal(text(find(consent, node => node.attrs.id === 'codex-card-removed')), REMOVED);
  assert.equal(text(consent).includes('Agree and start'), false);
  // beta.10 phase 1 review: the earliest card too.
  const earliest = draw('consentCard(view)', { view: { ...sourceJob(earliestCard), status: 'draft', card } });
  assert.equal(text(find(earliest, node => node.attrs.id === 'codex-card-removed')), REMOVED);
  assert.equal(text(earliest).includes('Agree and start'), false);
  const claude = draw('consentCard(view)', { view: { ...sourceJob(claudeCard), status: 'draft', card } });
  assert.equal(find(claude, node => node.attrs.id === 'codex-card-removed'), null);
  assert.equal(text(claude).includes('Agree and start'), true);
});

// SPIRALMESH no longer connects a ChatGPT plan: a plan connection from an earlier release is never offered as a worker, on
// the new-job page or when a job continues with another AI, even on a job that an earlier release funded with that plan.
const planConnection = { id: 'plan', kind: 'chatgpt_plan', label: 'ChatGPT · fixture-plan-model', model: 'fixture-plan-model', planReady: true,
  capabilities: ['build', 'review'] };
const standIns = [{ id: 'b', kind: 'fake', simulated: true, label: 'Stand-in builder', model: 'stand-in-builder', capabilities: ['build'] },
  { id: 'c', kind: 'fake', simulated: true, label: 'Stand-in checker', model: 'stand-in-checker', capabilities: ['review'] }];
const optionTexts = node => typeof node === 'string' ? [] : [...(node.tag === 'option' ? [text(node)] : []), ...node.kids.flatMap(optionTexts)];

test('a ChatGPT plan connection from an earlier release is never offered as a worker', () => {
  const state = { connections: [planConnection, ...standIns], jobs: [], notes: [] };
  const start = optionTexts(draw('S.state=state;S.draft=null;viewStart()', { state }));
  assert.ok(start.includes('Stand-in builder (Stand-in, stand-in-builder)'), JSON.stringify(start));
  assert.equal(start.some(option => option.includes('ChatGPT')), false, JSON.stringify(start));
  const job = { id: 'job-1', revision: 2, fundingMode: 'chatgpt_plan', allowedConnections: [], blocked: { role: 'builder' } };
  assert.deepEqual(optionTexts(draw('S.state=state;continuePanel(view)', { state, view: job })),
    ['Builder', 'Checker', 'Choose an AI', 'Stand-in builder (Stand-in, stand-in-builder)', 'Stand-in checker (Stand-in, stand-in-checker)']);
});
