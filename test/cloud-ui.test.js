// The cloud route on the page: Connect AIs, Open project, Describe change, Review limits, Start,
// Results. The developer page runs in a VM with a stand-in element builder and a recording API; nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const files = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" };
const KEY = 'typed-by-the-person-0123456789';
const configured = [
  { id: 'claude', label: 'Claude Code terminal (MCP)', kind: 'manual', capabilities: ['build'] },
  { id: 'sol', label: 'OpenAI gpt-6.2-sol (cloud replacement)', kind: 'openai_compat', model: 'gpt-6.2-sol', origin: 'https://api.openai.com',
    hasKey: true, costBound: 'trusted', capabilities: ['build'] },
  { id: 'opus', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', kind: 'anthropic', model: 'claude-opus-5-5', origin: 'https://api.anthropic.com',
    hasKey: true, costBound: 'trusted', capabilities: ['review'] },
];

async function load(conns = [], globals = {}) {
  const context = { document: { getElementById: () => null }, navigator: { platform: 'Win32' }, ...globals };
  runInNewContext(await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8'), context);
  const ui = context.DeveloperUI, nodes = new Map(), posts = [], toasts = [];
  const h = (tag, attrs, ...children) => {
    const node = { tag, attrs, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false),
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false); } };
    if (attrs?.id) nodes.set(attrs.id, node);
    return node;
  };
  const w = { h, conns, state: { offlineOnly: false }, status: { paused: 'Paused', complete: 'Done' }, options: { requests: ['Search'], offlineLinkRequest: 'Fix links' },
    go() {}, toast(message, error) { toasts.push([message, Boolean(error)]); }, render() { nodes.clear(); ui.project(w); }, async refresh() {},
    async api(method, route, body) {
      if (route.startsWith('/api/project-examples/')) return { files };
      if (route === '/api/project-check-preview') return { request: body.request, filesDigest: 'hash', command: [['node', 'test/index.js']] };
      if (route.startsWith('/api/source-recovery/readiness')) return { claude: { available: true, signedIn: true, version: '2.1.332',
          signIn: { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' },
          detail: 'Signed in with a Claude plan (Max). Its use counts against that plan; if paid usage credits are on in that Claude account, use past the plan\'s limits is charged to it. SPIRALMESH does not measure or limit Claude Code\'s use.' },
        docker: { available: true, detail: 'Ready' }, local: { available: false }, review: { available: false } };
      if (method === 'POST') { posts.push({ route, body: JSON.parse(JSON.stringify(body)) }); return route === '/api/connections' ? { id: 'new-' + posts.length, ...body } : { job: { id: 'job-1' } }; }
      return {};
    } };
  const text = node => node ? node.children.map(c => typeof c === 'string' ? c : text(c)).join('') : undefined;
  return { ui, w, nodes, posts, toasts, text: id => text(nodes.get(id)), all: text };
}

test('Connect AIs states the required software and each provider\'s charges, and keys are typed into the app', async () => {
  const { ui, w, nodes, posts, text } = await load();
  // beta.10: Connect AIs is one page (ui.providers); cloudPanel is its API keys part, kept under its name.
  ui.providers(w);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text('cloud-software'), /Claude Code 2\.1\.332, the official Windows x64 client, signed in any way Claude Code offers; custom endpoint and header settings are not supported/);
  assert.match(text('cloud-software'), /Docker Desktop/);
  assert.match(text('cloud-software'), /Codex in your own app \(the Codex CLI, the IDE extension or the ChatGPT desktop app\), signed in by itself/);
  // beta.9: Claude Code's own use is billed to the sign-in the person chooses, never under the cap SPIRALMESH keeps.
  assert.match(text('cloud-charges'), /^Claude Code: billed to the sign-in you choose for it on this page, never by SPIRALMESH, and never counted under the API spending cap you set for the calls SPIRALMESH sends\./);
  assert.match(text('cloud-charges'), /Codex in your own app: its use counts against or is billed to Codex's own sign-in, which SPIRALMESH cannot see or cap\./);
  assert.doesNotMatch(text('cloud-charges'), /subscription|not an API charge/);
  assert.match(text('cloud-charges'), /gpt-6\.2-sol.*\$2 input, \$0\.10 cached input and \$10 output per million tokens on the standard tier/);
  assert.match(text('cloud-charges'), /claude-opus-5-5.*\$4 input and \$20 output per million tokens/);
  assert.equal(text('cloud-recovery-ready'), 'Recovery not ready: both API keys are needed.');
  assert.deepEqual(['cloud-flow'].map(id => text(id)), ['Connect AIsOpen projectDescribe changeReview limitsStartResults']);
  for (const id of ['cloud-openai-key', 'cloud-anthropic-key']) assert.equal(nodes.get(id).attrs.type, 'password');
  // Readiness for the cloud route: Claude Code and the protected runner, no local model.
  const setup = JSON.stringify(nodes.get('source-readiness'));
  // The readiness item names the client plainly; no label reads like a feature named after it.
  assert.match(setup, /"Claude Code"/);
  assert.doesNotMatch(setup, /interactive claude code/i);
  assert.match(setup, /Isolated test runner/);
  assert.doesNotMatch(setup, /Local builder|Independent local reviewer|Prepare local workers/);
  const key = nodes.get('cloud-openai-key');
  key.value = '  ' + KEY + '  ';
  await nodes.get('connect-cloud-replacement').attrs.onclick({ currentTarget: { disabled: false } });
  assert.equal(key.value, '', 'the field is cleared once the key is handed to the local service');
  assert.deepEqual(posts.at(-1), { route: '/api/connections', body: { kind: 'openai_compat', label: 'OpenAI gpt-6.2-sol (cloud replacement)', model: 'gpt-6.2-sol',
    baseUrl: 'https://api.openai.com/v1', capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY } });
  const ready = await load(configured);
  ready.ui.cloudPanel(ready.w);
  assert.equal(ready.text('cloud-recovery-ready'), 'Recovery ready');
  assert.equal(ready.nodes.has('cloud-openai-key'), false);
  // The API keys part on its own carries the charges and the keys, and nothing of the other items.
  assert.match(ready.text('cloud-charges'), /gpt-6\.2-sol.*claude-opus-5-5/);
  for (const id of ['cloud-software', 'source-readiness', 'claude-sign-in', 'connect-codex']) assert.equal(ready.nodes.has(id), false, id);
});

test('Recovery ready shows only when both a configured replacement and reviewer exist', async () => {
  for (const [conns, ready] of [[[], false], [configured.slice(0, 2), false], [configured, true],
    [configured.map(c => c.id === 'opus' ? { ...c, hasKey: false } : c), false],
    [configured.map(c => c.id === 'sol' ? { ...c, costBound: 'unknown' } : c), false],
    [configured.map(c => c.id === 'sol' ? { ...c, origin: 'https://proxy.example' } : c), false],
    // Review A, problem 2: a worker that also holds the other role is not a cloud worker.
    [configured.map(c => c.id === 'sol' ? { ...c, capabilities: ['build', 'review'] } : c), false],
    [configured.map(c => c.id === 'opus' ? { ...c, capabilities: ['review', 'build'] } : c), false]]) {
    const { ui, w } = await load(conns);
    assert.equal(ui.cloudWorkers(w).ready, ready, JSON.stringify(conns.map(c => c.id)));
  }
});

test('Open project, Describe change, Review limits: the cloud card is chosen with its calls and cap, and Start sends that card', async () => {
  const { w, nodes, posts, text } = await load(configured);
  w.render();
  await nodes.get('rc-recovery').attrs.onclick();
  w.render();
  assert.match(text('cloud-recovery-limits'), /^One Claude Code attempt that you start, signed in the way you choose at that Start and billed to that sign-in\. If it ends unfinished, OpenAI gpt-6\.2-sol continues/);
  assert.match(text('cloud-recovery-limits'), /At most 6 API calls and \$2\.00 for the calls SPIRALMESH sends, 30 minutes and one repair round, which goes to gpt-6\.2-sol\. Claude Code's own use never counts under that cap\.$/);
  // With no sign-in chosen yet, the page names the company behind Claude Code's sign-in, not one of its own choosing.
  assert.match(text('cloud-claude-recipient'), /^The company behind Claude Code's sign-in, through Claude Code: the task and the project copy in its own session\. That is Anthropic with your Claude plan or your Anthropic API key, or the company that provides another sign-in set up in Claude Code\.$/);
  assert.match(text('cloud-shared-provider'), /both Anthropic models/);
  assert.match(text('cloud-provider-inputs'), /editable files \(index\.js\).*protected test files \(test\/index\.js\), the protected check results and the open findings for that version/);
  assert.match(text('cloud-failing-output'), /^Each failing check is sent as printed, up to 1,200 characters of detail and 2,400 of output\. When a test prints text from another project file, any run of 32 or more characters found in that file is withheld, but a shorter fragment can remain\.$/);
  assert.match(text('cloud-ready'), /^Recovery ready/);
  nodes.get('cloud-api-calls').attrs.oninput({ target: { value: '8' } });
  nodes.get('cloud-api-usd').attrs.oninput({ target: { value: '1.5' } });
  await nodes.get('select-cloud-recovery').attrs.onclick();
  w.render();
  assert.equal(text('cloud-flow').length > 0, true);
  await nodes.get('review-project-plan').attrs.onclick();
  const job = posts.find(p => p.route === '/api/jobs');
  assert.deepEqual([job.body.recoveryTrial, job.body.builder, job.body.checker, job.body.backups, job.body.autoContinue, job.body.controlledInterruption],
    ['rc-native-cloud-v1', 'claude', 'opus', ['sol'], true, false]);
  assert.deepEqual(job.body.caps, { maxCalls: 9, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1.5 });
  const missing = await load(configured.slice(0, 2));
  missing.w.render();
  await missing.nodes.get('rc-recovery').attrs.onclick();
  missing.w.render();
  assert.match(missing.text('cloud-ready'), /^Recovery is not ready/);
  assert.equal(missing.nodes.get('select-cloud-recovery').attrs.disabled, true);
});

// beta.9 recheck (Codex): with the cloud card selected, the page said in the local Claude Code section that both local
// workers were selected, although that card names Claude Code, the OpenAI replacement and the Anthropic reviewer. Only the
// local card says it now.
test('only the local card says that Claude Code and both local workers are selected', async () => {
  const cloud = await load(configured);
  cloud.w.render();
  await cloud.nodes.get('rc-recovery').attrs.onclick();
  cloud.w.render();
  await cloud.nodes.get('select-cloud-recovery').attrs.onclick();
  cloud.w.render();
  assert.equal(cloud.text('cloud-recovery').endsWith('Claude Code, the OpenAI replacement and the Anthropic reviewer are selected.'), true);
  assert.doesNotMatch(cloud.all(cloud.ui.project(cloud.w)), /both local workers/);
  assert.equal(cloud.nodes.has('select-claude-recovery'), true, 'the local card is still offered as another choice');
  // The local card: its two local workers are tested and qualified, and the local section says so.
  const localCard = await load(configured);
  const made = [], answer = localCard.w.api;
  localCard.w.api = async (method, route, body) => {
    if (method === 'POST' && /^\/api\/connections\/[^/]+\/test$/.test(route)) return { ok: true, pinned: true, changed: false };
    if (method === 'GET' && route === '/api/state') return { connections: made.map(c => ({ ...c, qualifiedProjectBuilder: c.capabilities.includes('build'),
      qualifiedProjectReviewer: c.capabilities.includes('review') })) };
    const reply = await answer(method, route, body);
    if (method === 'POST' && route === '/api/connections') made.push(reply);
    return reply;
  };
  localCard.w.render();
  await localCard.nodes.get('rc-recovery').attrs.onclick();
  localCard.w.render();
  await localCard.nodes.get('select-claude-recovery').attrs.onclick();
  localCard.w.render();
  assert.deepEqual(localCard.toasts.at(-1), ['Three workers selected. Review the exact scope before starting.', false]);
  assert.equal(localCard.text('claude-recovery').endsWith('Claude Code and both local workers selected.'), true);
  assert.equal(localCard.nodes.has('select-cloud-recovery'), true, 'the cloud card is still offered as another choice');
});

test('Results: the job page shows the goal, saved files, next worker, remaining limits and where data goes; Resume saved work is offered', async () => {
  const { ui, w, nodes, text, all } = await load(configured);
  const view = { id: 'job-1', goal: 'Export the sum of two inputs.', status: 'paused', usage: { spentUsd: '0.0123', heldUsd: '0.0000', unknownUsd: '0.0410' },
    limits: { maxCostUsd: '2.0000' }, recoveryTrial: { policy: 'rc-native-cloud-v1' }, trialUsage: {},
    cloudRoute: { recoveryReady: true, savedFiles: { attemptId: 'att-1', hash: 'e843f403ca6219cbf4b06a82', files: ['index.js'] }, currentVersion: null,
      nextWorker: { role: 'builder', action: 'build', label: 'OpenAI gpt-6.2-sol (cloud replacement)' },
      remaining: { nativeLaunches: 0, apiCalls: 5, usd: '1.9590', minutes: 22, repairRounds: 1 },
      destinations: [{ provider: 'Anthropic', route: 'Claude Code on your subscription', model: 'claude-sonnet-5-5', receives: ['the task and the project copy in its own Claude Code session'] },
        { provider: 'OpenAI', route: 'API with your key', model: 'gpt-6.2-sol', receives: ['request', 'examples', 'editableFiles', 'protectedChecks'] },
        { provider: 'Anthropic', route: 'API with your key', model: 'claude-opus-5-5', receives: ['request', 'reviewBinding'] }] } };
  ui.limits(w, view);
  assert.match(text('cloud-recovery-state'), /^Recovery ready/);
  assert.equal(text('cloud-saved-files'), 'Saved files · index.js · fingerprint e843f403ca62');
  assert.equal(text('cloud-next-worker'), 'Next worker · OpenAI gpt-6.2-sol (cloud replacement) (build)');
  assert.equal(text('cloud-remaining'), 'Remaining · 0 Claude Code launch, 5 API calls, $1.9590, 22 minutes, 1 repair round');
  assert.match(text('cloud-data-destinations'), /OpenAI · API with your key · gpt-6\.2-sol: the request, its examples, the editable files as saved, the protected check results, failing output as printed \(runs from other project files withheld\)/);
  assert.match(text('cloud-data-destinations'), /Anthropic · API with your key · claude-opus-5-5: the request, the review binding/);
  const home = ui.home({ ...w, go() {} }, [{ id: 'job-1', status: 'paused', goal: view.goal }, { id: 'job-2', status: 'complete', goal: 'Done job' }]);
  const page = all(home);
  assert.match(page, /Resume saved work · Export the sum of two inputs\./);
  assert.match(page, /Done · Done job/);
  assert.match(page, /Connect AIsOpen projectDescribe changeReview limitsStartResults/);
  assert.ok(nodes.has('cloud-flow'));
});

test('a connection whose key the app no longer holds takes the key again, on Connect AIs and on the job page', async () => {
  // Review B, problem 1: after a restart the same connections take their keys, so an approved card keeps working.
  const keyless = configured.map(c => c.id === 'sol' ? { ...c, hasKey: false } : c);
  const { ui, w, nodes, posts, text } = await load(keyless);
  ui.cloudPanel(w);
  assert.match(text('cloud-keys-again'), /Type that key again: the same connection takes it/);
  assert.equal(text('connect-cloud-replacement'), 'Enter the key again for OpenAI');
  assert.equal(text('cloud-recovery-ready'), 'Recovery not ready: both API keys are needed.');
  const key = nodes.get('cloud-openai-key');
  key.value = ' ' + KEY + ' ';
  await nodes.get('connect-cloud-replacement').attrs.onclick({ currentTarget: { disabled: false } });
  assert.equal(key.value, '');
  assert.deepEqual(posts.at(-1), { route: '/api/connections/sol/key', body: { key: KEY } });
  const page = await load(keyless);
  const view = { id: 'job-1', goal: 'Export the sum of two inputs.', status: 'paused', usage: { spentUsd: '0.0000', heldUsd: '0.0000', unknownUsd: '0.0000' },
    limits: { maxCostUsd: '2.0000' }, recoveryTrial: { policy: 'rc-native-cloud-v1' }, trialUsage: {},
    cloudRoute: { recoveryReady: false, keysNeeded: [{ connectionId: 'sol', label: 'OpenAI gpt-6.2-sol (cloud replacement)', provider: 'OpenAI' }],
      savedFiles: null, currentVersion: null, nextWorker: null, remaining: { nativeLaunches: 1, apiCalls: 6, usd: '2.0000', minutes: 30, repairRounds: 1 },
      destinations: [] } };
  page.ui.limits(page.w, view);
  assert.match(page.text('cloud-recovery-state'), /^Recovery not ready: the app no longer holds the OpenAI key, for example after it restarted\. Type it again here; this job keeps its card and saved work\.$/);
  const field = page.nodes.get('cloud-key-again-replacement');
  assert.equal(field.attrs.type, 'password');
  field.value = KEY;
  await page.nodes.get('cloud-rekey-replacement').attrs.onclick({ currentTarget: { disabled: false } });
  assert.deepEqual(page.posts.at(-1), { route: '/api/connections/sol/key', body: { key: KEY } });
  assert.equal(field.value, '');
});

test('the generic API billing list does not offer the cloud models; they are connected only through the cloud panel', async () => {
  // Review A, problem 7: the generic list posts two roles, a 1,024-token output limit and a 60-second timeout.
  const { ui, w, nodes, all } = await load();
  ui.providers(w);
  // beta.9: the list is drawn once Use an API key is picked; nothing is picked the first time.
  nodes.get('provider-method-api').attrs.onchange();
  ui.providers(w);
  const options = nodes.get('provider-preset').children.map(option => all(option));
  assert.ok(options.length >= 3);
  assert.equal(options.some(option => /gpt-6\.2-sol|GPT-6\.2 Sol|Opus 5\.5|claude-opus-5-5/.test(option)), false, options.join(' | '));
});

test('the API calls and the dollar cap changed after the cloud card is selected are the numbers the job is created with', async () => {
  // Review B, problem 4: the fields stayed editable after selection, but the job kept the numbers from selection time.
  const { w, nodes, posts, toasts, text } = await load(configured);
  w.render();
  await nodes.get('rc-recovery').attrs.onclick();
  w.render();
  await nodes.get('select-cloud-recovery').attrs.onclick();
  w.render();
  nodes.get('cloud-api-calls').attrs.oninput({ target: { value: '10' } });
  nodes.get('cloud-api-usd').attrs.oninput({ target: { value: '5' } });
  w.render();
  assert.match(text('cloud-recovery-limits'), /At most 10 API calls and \$5\.00 for the calls SPIRALMESH sends/);
  await nodes.get('review-project-plan').attrs.onclick();
  assert.deepEqual(posts.find(p => p.route === '/api/jobs').body.caps, { maxCalls: 11, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 5 });
  // Numbers outside the card's bounds are refused on the page and nothing is created.
  const out = await load(configured);
  out.w.render();
  await out.nodes.get('rc-recovery').attrs.onclick();
  out.w.render();
  await out.nodes.get('select-cloud-recovery').attrs.onclick();
  out.w.render();
  out.nodes.get('cloud-api-calls').attrs.oninput({ target: { value: '13' } });
  await out.nodes.get('review-project-plan').attrs.onclick();
  assert.equal(out.posts.some(p => p.route === '/api/jobs'), false);
  assert.deepEqual(out.toasts.at(-1), ['Choose 4 to 12 API calls and a dollar cap above $0 and at most $50.', true]);
});

test('once a version exists the job page shows it as the current result and labels Claude Code\'s saved files apart', async () => {
  // Review B, problem 7: the capture fingerprint stayed on the page after newer versions and acceptance.
  const { ui, w, text } = await load(configured);
  const view = { id: 'job-1', goal: 'Export the sum of two inputs.', status: 'complete', usage: { spentUsd: '0.0123', heldUsd: '0.0000', unknownUsd: '0.0000' },
    limits: { maxCostUsd: '2.0000' }, recoveryTrial: { policy: 'rc-native-cloud-v1' }, trialUsage: {},
    cloudRoute: { recoveryReady: true, keysNeeded: [], savedFiles: { attemptId: 'att-1', hash: 'e843f403ca6219cbf4b06a82', files: ['index.js'] },
      currentVersion: { version: 2, hash: '7f1c0ab2d93e4c5b6a7d8e9f', author: 'OpenAI gpt-6.2-sol (cloud replacement)' }, nextWorker: null,
      remaining: { nativeLaunches: 0, apiCalls: 4, usd: '1.9000', minutes: 20, repairRounds: 1 }, destinations: [] } };
  ui.limits(w, view);
  assert.equal(text('cloud-saved-files'), 'Current version · 2 by OpenAI gpt-6.2-sol (cloud replacement) · fingerprint 7f1c0ab2d93e');
  assert.equal(text('cloud-claude-saved'), 'Claude Code saved files · index.js · fingerprint e843f403ca62');
});

// beta.9 fix review: the job's own dollar limit names the calls SPIRALMESH sends, and on the cloud card, whose cap is set
// with its calls in the cloud section, no second dollar field can show another number.
test('the job dollar limit names the calls SPIRALMESH sends, and the cloud card shows its one cap only', async () => {
  const { ui, w, nodes, text, all } = await load(configured);
  w.render();
  await nodes.get('rc-recovery').attrs.onclick();
  w.render();
  const labelOf = (node, id) => typeof node === 'string' ? null : node.tag === 'label' && node.children.some(c => c?.attrs?.id === id) ? node :
    node.children.map(child => labelOf(child, id)).find(Boolean) ?? null;
  const label = labelOf(ui.project(w), 'project-maxCostUsd');
  assert.equal(all(label), 'API spending limit for the calls SPIRALMESH sends (USD)');
  assert.equal(nodes.has('cloud-cap-elsewhere'), false);
  await nodes.get('select-cloud-recovery').attrs.onclick();
  w.render();
  assert.equal(text('cloud-cap-elsewhere'), 'Dollar cap for the calls SPIRALMESH sends: set under Cloud recovery route.');
  assert.equal(nodes.has('project-maxCostUsd'), false, 'no second dollar field on the cloud card');
});

// beta.9 fix review: a reopened cloud draft whose recorded card was made before the sign-in choice keeps that card's words,
// as the local section does.
test('a reopened cloud draft whose card was made before the sign-in choice keeps that card\'s limits and recipient', async () => {
  const { ui, w, text } = await load(configured);
  const earlier = { policy: 'rc-native-cloud-v1', primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5', controlledInterruption: false,
    maxNativeAttempts: 1, primary: 'claude', backup: 'sol', reviewer: 'opus' };
  const reopen = async recoveryTrial => {
    ui.edit(w, { id: 'draft', revision: 1, recoveryTrial, draftSpec: { builder: 'claude', checker: 'opus', backups: ['sol'],
      project: { files, request: manifest.changes[0].request }, caps: { maxCalls: 7, maxMinutes: 30, maxRepairRounds: 1, maxCostUsd: 2 } } });
    await new Promise(resolve => setImmediate(resolve));
    w.render();
  };
  await reopen(earlier);
  assert.equal(text('cloud-recovery-limits'), 'One owner-started Claude Code attempt on your subscription. If it ends unfinished, OpenAI gpt-6.2-sol continues ' +
    'from its saved files, and Anthropic claude-opus-5-5 reviews every version. At most 6 API calls and $2.00 in API charges, 30 minutes and one repair round, which goes to gpt-6.2-sol.');
  assert.equal(text('cloud-claude-recipient'), 'Anthropic through Claude Code: the task and the project copy in its own session.');
  await reopen({ ...earlier, primarySignIn: 'chosen_at_each_start' });
  assert.match(text('cloud-recovery-limits'), /^One Claude Code attempt that you start, signed in the way you choose at that Start and billed to that sign-in\./);
  assert.match(text('cloud-claude-recipient'), /^The company behind Claude Code's sign-in, through Claude Code/);
});

// beta.9 fix review: the Connect AIs panel says where the Anthropic key goes when it signs in Claude Code.
test('Connect AIs says the Anthropic key also goes to Claude Code with the API key pick, in its process environment only', async () => {
  const { ui, w, text } = await load();
  ui.cloudPanel(w);
  assert.equal(text('cloud-key-handling'), 'You type each key here. It goes straight from this app to its provider, stays in the service\'s memory until you ' +
    'close the app or forget it, and never appears in a receipt, a log or a message. If you pick My Anthropic API key, SPIRALMESH also gives the Anthropic ' +
    'key to Claude Code on this PC, only in its process environment, when it checks Claude Code\'s sign-in and at each Claude Code Start that uses it; it does ' +
    'not control what Claude Code saves.');
});

// Plan 2, Phase 1: neutral route titles and buttons, with a plain sentence that SPIRALMESH starts Claude Code. No managed
// Codex or ChatGPT plan route, setup item or way to connect is offered, even when a saved state says a plan is available,
// and a plan connection an earlier release saved is never offered as a worker. Phase 2 adds only Codex in the person's own
// app, which SPIRALMESH never starts.
test('the route titles and buttons are neutral, plain sentences say SPIRALMESH starts Claude Code, and no managed Codex or ChatGPT plan route is offered', async () => {
  const planConnection = { id: 'plan', label: 'ChatGPT · fixture-plan-model', kind: 'chatgpt_plan', model: 'fixture-plan-model', planReady: true,
    capabilities: ['build', 'review'] };
  const { ui, w, nodes, text, all } = await load([...configured, planConnection]);
  w.render();
  await nodes.get('rc-recovery').attrs.onclick();
  w.render();
  await new Promise(resolve => setImmediate(resolve));
  const heading = id => all(nodes.get(id).children.find(c => c?.tag === 'h2'));
  assert.deepEqual([heading('local-run'), heading('claude-recovery'), heading('cloud-recovery')],
    ['Local builder and reviewer', 'Local recovery route', 'Cloud recovery route']);
  assert.deepEqual([text('select-claude-recovery'), text('select-cloud-recovery')], ['Use the local recovery route', 'Use the cloud recovery route']);
  assert.equal(text('claude-recovery-intro'), 'SPIRALMESH starts Claude Code on this PC to build first. If it stops after a saved edit, the approved local builder can continue that work.');
  assert.equal(text('cloud-recovery-intro'), 'SPIRALMESH starts Claude Code on this PC to build first. If it stops unfinished, an OpenAI API worker on your ' +
    'key continues from the files it saved. An Anthropic API worker on your key reviews each version that passes the checks.');
  const setup = all(nodes.get('source-readiness'));
  assert.match(setup, /Claude Code/);
  assert.doesNotMatch(setup, /Codex|ChatGPT/);
  const page = all(ui.project(w));
  for (const name of [/Start in Claude Code/, /Use Claude Code with/, /ChatGPT/, /Managed Codex|Native Codex|Codex on a ChatGPT plan/]) assert.doesNotMatch(page, name);
  // beta.10: the only Codex on the project page is the first-AI choice of Choose your AIs, Codex in the person's own app,
  // which always needs the person's action; no other Codex route is offered.
  assert.doesNotMatch(page.replaceAll('Codex in your own app (needs your action: Continue in Codex)', ''), /Codex/);
  for (const id of ['choose-recovery', 'apply-trial-workers', 'controlled-interruption', 'setup-client', 'setup-signin']) assert.equal(nodes.has(id), false, id);
  // A chosen route can be cleared before the job exists, as the removed Codex card's section used to allow.
  await nodes.get('select-cloud-recovery').attrs.onclick();
  w.render();
  assert.equal(text('choose-different-route'), 'Choose different workers');
  nodes.get('choose-different-route').attrs.onclick();
  assert.equal(nodes.has('choose-different-route'), false);
  assert.equal(nodes.get('select-cloud-recovery').attrs.disabled, false);
  const fresh = await load();
  fresh.w.state.planAvailable = true;
  const providers = fresh.all(fresh.ui.providers(fresh.w));
  // beta.10, Connect AIs: Claude Code on this PC, Codex in your own app and the API keys, always shown; no ChatGPT plan way.
  assert.match(providers, /Claude Code on this PC.*Codex in your own app.*API keys/);
  for (const removed of ['Continue with ChatGPT', 'Connect ChatGPT plan', 'Use my ChatGPT plan', 'Personal ChatGPT plan', 'Use the cloud route', 'Use my AI terminal'])
    assert.equal(providers.includes(removed), false, removed);
  // ChatGPT is named only as the desktop app and as Codex's own sign-in, which SPIRALMESH never offers or sees.
  assert.doesNotMatch(providers.replaceAll('ChatGPT desktop app', '').replaceAll('with your ChatGPT plan or your own API key', ''), /ChatGPT/);
  for (const id of ['provider-method-plan', 'provider-method-cloud', 'provider-method-terminal']) assert.equal(fresh.nodes.has(id), false, id);
});

// The project page restores the last plan saved in this browser. A plan saved for a Codex recovery card by an earlier
// release is not restored, since SPIRALMESH no longer starts Codex; a saved Claude Code plan still is.
test('a saved plan for a Codex recovery card is not restored, and a saved Claude Code plan still is', async () => {
  const saved = client => JSON.stringify({ builder: 'claude', checker: 'opus', backup: 'sol', recoveryTrial: 'rc-native-local-v1', primaryClient: client,
    localRun: undefined, strictTotalSpend: false, caps: { maxCalls: 8, maxMinutes: 30, maxRepairRounds: 1, maxCostUsd: 0 } });
  const storage = value => ({ localStorage: { getItem: () => value, setItem() {} } });
  for (const [client, restored] of [['codex', false], [undefined, false], ['claude', true]]) {
    const { w, nodes, text } = await load(configured, storage(saved(client)));
    w.render();
    await nodes.get('rc-recovery').attrs.onclick();
    w.render();
    assert.equal(nodes.has('choose-different-route'), restored, String(client));
    assert.equal(text('claude-recovery').endsWith('Claude Code and both local workers selected.'), restored, String(client));
  }
});
