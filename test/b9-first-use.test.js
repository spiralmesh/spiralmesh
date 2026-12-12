// beta.9 review, findings 1 and 2 on the page. On a customer's first use nothing is chosen for the person: no way to
// connect, no provider and model, no terminal and no job role; a pick is kept in the browser and shown again. The setup
// page shows the readiness of the Claude Code sign-in the person picked, and what Claude Code reports by itself on this PC
// apart from it, never as the pick or its biller. Claude Code's own question about an API key is stated before any Start,
// and the cloud job page names its sign-in as the one reported before Claude Code opened. The shipped page runs in a VM
// with stand-in elements and a recording API: nothing is sent anywhere, and Claude Code is never run or checked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext, runInNewContext } from 'node:vm';

const uiSource = await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../ui/app.js', import.meta.url), 'utf8');
const library = Object.fromEntries(await Promise.all(['app.js', 'index.html', 'items.js', 'style.css', 'ui.js'].map(async name =>
  [name, await readFile(new URL('../examples/developer-seed-library/' + name, import.meta.url), 'utf8')])));
const settle = () => new Promise(resolve => setImmediate(resolve));
const KEY = 'typed-by-the-person-0123456789';

// What the page keeps in the browser, by key; a clean profile keeps nothing.
function browserStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, getItem: key => values.has(key) ? values.get(key) : null, setItem: (key, value) => { values.set(key, String(value)); } };
}
const standIns = [
  { id: 'b', label: 'Stand-in builder', kind: 'fake', simulated: true, capabilities: ['build', 'review'], model: 'stand-in-builder', principalId: 'model-b' },
  { id: 'c', label: 'Stand-in checker', kind: 'fake', simulated: true, capabilities: ['build', 'review'], model: 'stand-in-checker', principalId: 'model-c' },
];

function page({ state = {}, conns = [], storage = browserStore(), readiness = () => ({}), source = uiSource } = {}) {
  const context = { document: { getElementById: () => null }, navigator: { platform: 'Win32' }, localStorage: storage };
  runInNewContext(source, context);
  const ui = context.DeveloperUI, nodes = new Map(), posts = [], gets = [], toasts = [];
  const keep = items => items.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false);
  const h = (tag, attrs, ...children) => {
    const node = { tag, attrs: attrs ?? {}, children: keep(children),
      append(...items) { this.children.push(...keep(items)); }, replaceChildren(...items) { this.children = keep(items); } };
    if (attrs?.id) nodes.set(attrs.id, node);
    return node;
  };
  let view = null, root = null;
  const w = { h, conns, state: { offlineOnly: false, nativeStartAvailable: true, planAvailable: false, projectWorkspace: true, ...state }, status: {},
    options: { requests: ['Search'], offlineLinkRequest: 'Fix links' }, go() {}, toast(message, error) { toasts.push([message, Boolean(error)]); },
    render() { nodes.clear(); root = view(); }, async refresh() {},
    async api(method, route, body) {
      if (method === 'GET') {
        gets.push(route);
        if (route.startsWith('/api/source-recovery/readiness')) return readiness();
        if (route.startsWith('/api/project-examples/')) return { files: library };
        return {};
      }
      posts.push({ route, body: structuredClone(body) });
      return route === '/api/connections' ? { id: 'new-' + posts.length, ...body } : {};
    } };
  const text = node => typeof node === 'string' ? node : node ? node.children.map(text).join('') : '';
  const find = (node, match) => {
    if (!node || typeof node !== 'object') return null;
    if (match(node)) return node;
    for (const child of node.children) { const found = find(child, match); if (found) return found; }
    return null;
  };
  return { ui, w, nodes, posts, gets, toasts, storage, text,
    show(draw) { view = draw; w.render(); return root; },
    // An element drawn on the page now, as opposed to one only built.
    shown: id => find(root, node => node.attrs?.id === id),
    find: match => find(root, match) };
}
const selectedOptions = select => select.children.filter(option => option.attrs.selected === true);

test('Connect AIs on a clean profile chooses no other way to connect and no provider and model, and keeps each pick', async () => {
  const p = page();
  p.show(() => p.ui.providers(p.w));
  // beta.10: Claude Code on this PC, Codex in your own app and the API keys are always on the page and choose nothing; the
  // other ways to connect wait under Advanced, closed, with none picked.
  const ways = ['api', 'local', 'manual'];
  assert.deepEqual(ways.map(way => p.nodes.get('provider-method-' + way).attrs.checked), ways.map(() => false));
  assert.equal(p.shown('connect-advanced').attrs.open, false, 'Advanced stays closed until a way is picked');
  assert.equal(p.text(p.shown('provider-method-none')), 'Choose how you want to connect. SPIRALMESH chooses none for you.');
  for (const id of ['provider-preset', 'connect-provider', 'add-manual-claude', 'connect-local-builder', 'provider-method-cloud', 'provider-method-terminal'])
    assert.equal(p.shown(id), null, id + ' is drawn before a way to connect is picked');
  assert.deepEqual([...p.storage.values.keys()], [], 'nothing is kept before a pick');

  // A way to connect is picked: its panel opens, and the pick is kept in this browser.
  p.nodes.get('provider-method-api').attrs.onchange();
  assert.equal(p.storage.values.get('spiralmesh.connect-method.v1'), 'api');
  assert.equal(p.nodes.get('provider-method-api').attrs.checked, true);
  assert.equal(p.shown('connect-advanced').attrs.open, true, 'a kept pick is shown open');
  const preset = p.shown('provider-preset');
  assert.ok(preset && p.shown('connect-provider'));
  // The provider list starts on a line that cannot be picked again; no provider is selected.
  assert.deepEqual(selectedOptions(preset).map(option => [p.text(option), option.attrs.value, option.attrs.disabled]),
    [['Choose a provider and model', '', true]]);
  // Connect without a provider sends nothing.
  p.nodes.get('provider-key').value = KEY;
  await p.nodes.get('connect-provider').attrs.onclick();
  assert.deepEqual([p.posts, p.toasts.at(-1)], [[], ['Choose a provider and model first.', true]]);
  assert.equal(p.nodes.get('provider-key').value, KEY, 'the key stays in the field until something is connected');
  // The provider the person picks is the one connected, and it is kept.
  preset.value = 'gpt-5.4-mini-2026-03-17';
  preset.attrs.onchange({ target: preset });
  assert.equal(p.storage.values.get('spiralmesh.api-preset.v1'), 'gpt-5.4-mini-2026-03-17');
  await p.nodes.get('connect-provider').attrs.onclick();
  assert.deepEqual(p.posts, [{ route: '/api/connections', body: { label: 'OpenAI · GPT-5.4 mini', model: 'gpt-5.4-mini-2026-03-17', kind: 'openai_compat',
    baseUrl: 'https://api.openai.com/v1', key: KEY, maxOutputTokens: 1024, timeoutMs: 60000 } }]);
  assert.equal(p.nodes.get('provider-key').value, '');

  // The next visit in this browser shows both picks again.
  const again = page({ storage: p.storage });
  again.show(() => again.ui.providers(again.w));
  assert.equal(again.nodes.get('provider-method-api').attrs.checked, true);
  assert.deepEqual(selectedOptions(again.shown('provider-preset')).map(option => option.attrs.value), ['gpt-5.4-mini-2026-03-17']);
});

// beta.10 replaced per-step terminal pairing with the connector (design 2.1): Connect AIs adds no app for the person, runs
// no command and prepares no folder by itself, and a way to connect kept from an earlier release that is no longer offered
// (the terminal, a ChatGPT plan, the cloud route's own way) is not used.
test('Connect AIs adds no app, runs nothing and prepares no folder by itself, and a kept way that is no longer offered is not used', async () => {
  for (const kept of ['terminal', 'plan', 'cloud']) {
    const p = page({ storage: browserStore({ 'spiralmesh.connect-method.v1': kept, 'spiralmesh.terminal-client.v1': 'claude' }) });
    p.show(() => p.ui.providers(p.w));
    await settle();
    assert.ok(p.shown('provider-method-none'), kept);
    assert.equal(p.shown('connect-advanced').attrs.open, false, kept);
    for (const id of ['terminal-client', 'add-terminal-builder', 'terminal-none', 'provider-method-' + kept]) assert.equal(p.shown(id), null, kept + ': ' + id);
    // Codex and Claude Code in your own app: the page shows values to copy and offers its folder button behind a
    // confirmation; drawing it sends nothing, so no connection is made for the person and no folder is prepared.
    assert.ok(p.shown('connect-codex') && p.shown('connect-claude-reader'), kept);
    assert.deepEqual(p.posts, [], kept);
    assert.deepEqual(p.gets.filter(route => !route.startsWith('/api/source-recovery/readiness') && route !== '/api/connect-ais'), [], kept);
  }
});

test('a new project in the customer workspace starts with no worker chosen; offline verification keeps its stand-ins', async () => {
  const roles = p => ['builder', 'checker'].map(role => selectedOptions(p.shown('project-' + role)).map(option => [p.text(option), option.attrs.value]));
  const customer = page({ conns: standIns });
  customer.show(() => customer.ui.project(customer.w));
  await customer.nodes.get('developer-seed-library').attrs.onclick();
  await settle();
  assert.deepEqual(roles(customer), [[['Choose a worker', '']], [['Choose a worker', '']]]);
  assert.equal(customer.shown('review-project-plan').attrs.disabled, true, 'nothing goes on to a plan with unchosen workers');
  // The person chooses both: the plan can be reviewed.
  customer.shown('project-builder').attrs.onchange({ target: { value: 'b' } });
  customer.shown('project-checker').attrs.onchange({ target: { value: 'c' } });
  assert.equal(customer.shown('review-project-plan').attrs.disabled, false);
  const offline = page({ conns: standIns, state: { offlineOnly: true } });
  offline.show(() => offline.ui.project(offline.w));
  await offline.nodes.get('developer-seed-library').attrs.onclick();
  await settle();
  assert.deepEqual(roles(offline), [[['Stand-in builder', 'b']], [['Stand-in checker', 'c']]]);
  assert.equal(offline.shown('review-project-plan').attrs.disabled, false);
});

// The readiness the service reports (src/server.js setupReadiness) for the picked sign-in, and Claude Code's own sign-in.
const ready = { available: true, version: '2.1.332', model: 'claude-sonnet-5-5' };
const keyReady = { ...ready, signedIn: true, choice: 'api_key', code: null,
  signIn: { kind: 'api_key', via: 'spiralmesh_key', provider: 'firstParty', billing: 'per_use', biller: 'anthropic', plan: null },
  detail: 'Signed in with your Anthropic API key in SPIRALMESH. Anthropic bills Claude Code\'s use per request to the account behind that sign-in. SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.' };
const ownPlan = { available: true, signedIn: true, label: 'a Claude plan (Max)', code: null, detail: 'Without a key from SPIRALMESH, Claude Code reports a Claude plan (Max).' };
const ownNone = { available: true, signedIn: false, label: null, code: 'CLAUDE_SIGN_IN_REQUIRED', detail: 'Without a key from SPIRALMESH, Claude Code reports no sign-in.' };
const machine = { docker: { available: true, detail: 'Ready' }, local: { available: false }, review: { available: false }, codex: { available: false }, route: { available: false } };
// beta.10: the sign-in choice and the setup check sit on the one Connect AIs page (ui.providers).
async function setupPage(claude, claudeLogin, state = {}) {
  const p = page({ state, readiness: () => ({ ...machine, claude, claudeLogin }) });
  p.show(() => p.ui.providers(p.w));
  await settle();
  const item = p.find(node => node.tag === 'li' && p.text(node.children[0]) === 'Claude Code');
  return { p, item: p.text(item), own: p.text(p.shown('claude-own-sign-in')), link: p.find(node => node.tag === 'a' && p.text(node) === 'Set up Claude Code') };
}

test('the setup page shows the picked sign-in\'s readiness and Claude Code\'s own sign-in apart, never as the pick or its biller', async () => {
  const keyQuestion = 'The first time Claude Code finds the API key SPIRALMESH gives it, it asks whether to use it. Answer yes. Claude Code keeps your answer for that key and does not ask again';
  // The reviewed case: the key picked, Claude Code signed in to a Claude plan by itself. The item is the key's readiness.
  const plan = await setupPage(keyReady, ownPlan, { claudeSignIn: 'api_key' });
  assert.ok(plan.item.startsWith('Claude Code · Ready with My Anthropic API keySigned in with your Anthropic API key in SPIRALMESH.'), plan.item);
  assert.ok(plan.item.includes(keyQuestion), plan.item);
  assert.equal(plan.own, 'Claude Code\'s own sign-in on this PC · Signed in. Without a key from SPIRALMESH, Claude Code reports a Claude plan (Max). ' +
    'Each Start checks Claude Code again with the sign-in you pick. If you answer no when Claude Code asks whether to use your key, it can use this sign-in instead.');
  assert.doesNotMatch(plan.item, /counts against|usage credits|Signed in with a Claude plan/);
  assert.equal(plan.link, null);
  // A key-only machine: ready for the key route, and Claude Code by itself is not signed in.
  const keyOnly = await setupPage(keyReady, ownNone, { claudeSignIn: 'api_key' });
  assert.ok(keyOnly.item.startsWith('Claude Code · Ready with My Anthropic API key'), keyOnly.item);
  assert.doesNotMatch(keyOnly.item, /Claude Code is not signed in|Sign-in needed/);
  assert.equal(keyOnly.own, 'Claude Code\'s own sign-in on this PC · Not signed in. Without a key from SPIRALMESH, Claude Code reports no sign-in. Each Start checks Claude Code again with the sign-in you pick.');
  // No pick yet: the item asks for one and names no sign-in as the route.
  const unpicked = await setupPage({ ...ready, signedIn: false, choice: null, signIn: null, code: 'CLAUDE_SIGN_IN_CHOICE',
    detail: 'No sign-in is chosen for Claude Code yet, and SPIRALMESH chooses none for you. Choose how Claude Code signs in under Connect AIs or at a Start; this check then shows whether that sign-in is ready.' }, ownPlan);
  assert.ok(unpicked.item.startsWith('Claude Code · Choose a sign-inNo sign-in is chosen for Claude Code yet'), unpicked.item);
  assert.doesNotMatch(unpicked.item, /Ready with|counts against/);
  assert.equal(unpicked.link, null);
  // The plan picked but Claude Code not signed in: not ready, with the setup guide.
  const notReady = await setupPage({ ...ready, signedIn: false, choice: 'plan', signIn: null, code: 'CLAUDE_SIGN_IN_REQUIRED',
    detail: 'Claude Code is not signed in. Sign in to Claude Code the way you choose (see the setup guide), then press Recheck setup.' }, ownNone, { claudeSignIn: 'plan' });
  assert.ok(notReady.item.startsWith('Claude Code · Not ready with My Claude plan'), notReady.item);
  assert.ok(notReady.link);
  assert.ok(!notReady.item.includes(keyQuestion));
  // No client: the setup line only.
  const missing = await setupPage({ available: false, signedIn: false, choice: null, code: 'CLAUDE_CLIENT_REQUIRED', detail: 'Install the released client.' },
    { available: false, signedIn: false, label: null, code: 'CLAUDE_CLIENT_REQUIRED', detail: 'Install the released client.' });
  assert.ok(missing.item.startsWith('Claude Code · Needs setupInstall the released client.'), missing.item);
  assert.equal(missing.own, '');
  assert.ok(missing.link);
});

test('the setup check is read again when the sign-in pick or the cloud reviewer key changes', async () => {
  const reviewer = { id: 'opus', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', kind: 'anthropic', model: 'claude-opus-5-5', origin: 'https://api.anthropic.com',
    costBound: 'trusted', capabilities: ['review'], hasKey: true, connectionIdentity: 'identity-a' };
  const p = page({ conns: [reviewer], state: { claudeSignIn: 'plan' }, readiness: () => ({ ...machine, claude: keyReady, claudeLogin: ownPlan }) });
  const reads = () => p.gets.filter(route => route.startsWith('/api/source-recovery/readiness')).length;
  p.show(() => p.ui.providers(p.w));
  p.w.render();
  assert.equal(reads(), 1, 'an unchanged page reuses the answer it has');
  p.w.state.claudeSignIn = 'api_key';
  p.w.render();
  assert.equal(reads(), 2, 'a new pick is checked');
  p.w.conns = [{ ...reviewer, hasKey: false }];
  p.w.render();
  assert.equal(reads(), 3, 'a forgotten key is checked');
  p.w.conns = [{ ...reviewer, connectionIdentity: 'identity-b' }];
  p.w.render();
  assert.equal(reads(), 4, 'another key is checked');
  p.w.render();
  assert.equal(reads(), 4);
});

test('the sign-in choice states Claude Code\'s own question about an API key before any Start', async () => {
  const general = 'The first time Claude Code finds an Anthropic API key in its environment, it asks whether to use it and keeps your answer for that key; the answer decides which sign-in it uses and who bills it. SPIRALMESH does not start Claude Code with a key it was told not to use.';
  const forKey = 'The first time Claude Code finds the API key SPIRALMESH gives it, it asks whether to use it. Answer yes. Claude Code keeps your answer for that key and does not ask again; after a no it would use another sign-in saved in it, billed another way, so SPIRALMESH does not start it with that key until you turn on Use custom API key in Claude Code\'s /config.';
  const checked = ' SPIRALMESH checks the sign-in only before Claude Code opens, and each job records what Claude Code reported then.';
  const spending = ' SPIRALMESH cannot cap Claude Code\'s spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.';
  const after = checked + ' SPIRALMESH cannot see an answer you give in the session.' + spending;
  // With the Claude plan the session gets no API key: there is nothing to ask about (beta.9 fix review).
  const forPlan = 'When Claude Code signs in with your Claude plan, SPIRALMESH gives it no Anthropic API key, so Claude Code has no key to ask about.' + checked + spending;
  // Connect providers: the cloud route's sign-in group.
  const p = page();
  p.show(() => p.ui.providers(p.w));
  assert.equal(p.text(p.shown('claude-sign-in-key-question')), general + after);
  p.nodes.get('claude-sign-in-api_key').attrs.onchange();
  assert.equal(p.text(p.nodes.get('claude-sign-in-key-question')), forKey + after);
  // Every Start, drawn by the shipped app with the remembered pick: the question is stated above the acknowledgment.
  const app = appPage({ claudeSignIn: 'api_key' });
  const choiceCloud = { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: 'claude-sonnet-5-5', primaryProvider: 'anthropic_subscription',
    primarySignIn: 'chosen_at_each_start', primary: 'c', maxNativeAttempts: 1 };
  const box = app.run("nativeControls(view,attempt,'claude')", { view: { id: 'job-1', revision: 4, status: 'running', project: { profile: 'javascript-project.v1' },
    recoveryTrial: choiceCloud, allowedConnections: [], cloudRoute: { recoveryReady: true } }, attempt: { id: 'a', connectionId: 'c', action: 'build', state: 'sent' } });
  const order = app.all(box, n => ['start-sign-in-key-question', 'start-sign-in-ack'].includes(n.attrs.id)).map(n => n.attrs.id);
  assert.deepEqual(order, ['start-sign-in-key-question', 'start-sign-in-ack']);
  assert.equal(app.text(app.all(box, n => n.attrs.id === 'start-sign-in-key-question')[0]), forKey + after);
  // What the person ticks for the key holds only when Claude Code uses that key.
  assert.equal(app.text(app.all(box, n => n.attrs.id === 'start-sign-in-ack-text')[0]), 'I understand that Anthropic bills Claude Code\'s use on this job ' +
    'to my Anthropic API key when I let Claude Code use that key, and that SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.');
  await app.fire(app.all(box, n => n.attrs.id === 'start-sign-in-plan')[0], 'change');
  assert.equal(app.text(app.all(box, n => n.attrs.id === 'start-sign-in-key-question')[0]), forPlan);
  await app.fire(app.all(box, n => n.attrs.id === 'start-sign-in-other')[0], 'change');
  assert.equal(app.text(app.all(box, n => n.attrs.id === 'start-sign-in-key-question')[0]), general + after);
  const card = app.run('consentCard(j)', { j: { id: 'job-1', revision: 2, status: 'draft', recoveryTrial: choiceCloud,
    project: { profile: 'javascript-project.v1', editableFiles: ['index.js'] }, card: { lines: ['Job: Export the sum of two inputs.'], digest: 'card-digest' } } });
  assert.equal(app.text(app.all(card, n => n.attrs.id === 'consent-sign-in-key-question')[0]), forKey + after);
});

test('after a recorded Start the cloud job page names Claude Code\'s sign-in as the one reported before it opened', async () => {
  const p = page();
  const choice = { policy: 'rc-native-cloud-v1', primaryProvider: 'anthropic_subscription', primarySignIn: 'chosen_at_each_start' };
  const view = (recoveryTrial, launchedAttemptIds) => ({ id: 'job-1', status: 'running', recoveryTrial, launchedAttemptIds, trialUsage: {},
    usage: { spentUsd: '0.0000', heldUsd: '0.0000', unknownUsd: '0.0000' }, limits: { maxCostUsd: '2.0000' },
    cloudRoute: { recoveryReady: true, keysNeeded: [], savedFiles: null, currentVersion: null, nextWorker: null,
      remaining: { nativeLaunches: 0, apiCalls: 6, usd: '2.0000', minutes: 25, repairRounds: 1 },
      destinations: [{ provider: 'Anthropic', route: 'Claude Code, signed in with your Anthropic API key in SPIRALMESH', model: 'claude-sonnet-5-5',
        receives: ['the task and the project copy in its own Claude Code session'] }] } });
  p.show(() => p.ui.limits(p.w, view(choice, ['a'])));
  assert.equal(p.text(p.shown('cloud-claude-sign-in-reported')), 'Claude Code\'s sign-in named here is the one Claude Code reported before it opened. If Claude Code then asked whether to use an API key, SPIRALMESH did not see your answer, and Claude Code keeps it for that key.');
  p.show(() => p.ui.limits(p.w, view(choice, [])));
  assert.equal(p.shown('cloud-claude-sign-in-reported'), null, 'nothing was reported before a Start');
  const { primarySignIn, ...legacy } = choice;
  p.show(() => p.ui.limits(p.w, view(legacy, ['a'])));
  assert.equal(p.shown('cloud-claude-sign-in-reported'), null, 'a card made before the choice keeps its words');
});

// The shipped app.js with developer-ui.js in one VM, as test/claude-sign-in-choice.test.js draws it: stand-in elements that
// keep their listeners, and a fetch that records each request and never answers.
function appPage(state) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.listeners = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  const requests = [];
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: () => new Element('div'),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    fetch: async (route, options) => { requests.push({ route, method: options.method }); return new Promise(() => {}); } });
  for (const source of [uiSource, appSource]) runInContext(source, context);
  runInContext('S.state=' + JSON.stringify(state), context);
  const run = (expression, values = {}) => { Object.assign(context, values); return runInContext(expression, context); };
  const text = node => typeof node === 'string' ? node : node.kids.map(text).join('');
  const all = (node, match, found = []) => { if (typeof node !== 'string') { if (match(node)) found.push(node); node.kids.forEach(kid => all(kid, match, found)); } return found; };
  const fire = async (node, type, event = {}) => { for (const listener of node.listeners[type] ?? []) listener({ currentTarget: node, target: node, ...event }); await settle(); };
  return { run, text, all, fire, requests };
}

test('the text and catalog jobs of the customer workspace start with no worker chosen; the offline demo keeps its stand-ins', async () => {
  const connections = [...standIns, { id: 'backup', label: 'Stand-in backup', kind: 'fake', simulated: true, model: 'stand-in-backup', principalId: 'model-backup' }];
  const customer = appPage({ projectWorkspace: true, offlineOnly: false, demo: true, connections, notes: [], jobs: [] });
  assert.deepEqual(['builder', 'checker', 'backup'].map(role => customer.run('freshDraft()')[role]), ['', '', '']);
  const form = customer.run('S.draft=null; viewStart()');
  const review = customer.all(form, n => n.tag === 'button' && customer.text(n) === 'Review the consent')[0];
  assert.equal(Object.hasOwn(review.attrs, 'disabled'), true);
  const lists = customer.all(form, n => n.tag === 'select');
  assert.deepEqual(lists.slice(0, 2).map(list => list.kids.filter(option => option.selected).map(option => [customer.text(option), option.value])),
    [[['Choose an AI', '']], [['Choose an AI', '']]]);
  // A job whose workers are not chosen is not sent. (A sent one would wait forever on this page's stand-in fetch, so the
  // test reads the requests after one turn instead of waiting for the job.)
  customer.run('createJob()');
  await settle();
  assert.deepEqual(customer.requests.filter(request => request.method === 'POST'), []);
  customer.run("S.draft.builder='b'; S.draft.checker='c'");
  const chosen = customer.run('viewStart()');
  assert.equal(Object.hasOwn(customer.all(chosen, n => n.tag === 'button' && customer.text(n) === 'Review the consent')[0].attrs, 'disabled'), false);
  const demo = appPage({ demo: true, offlineOnly: true, connections, notes: [], jobs: [] });
  assert.deepEqual(['builder', 'backup'].map(role => demo.run('freshDraft()')[role]), ['b', 'backup']);
});

// ---------- the beta.9 fix review ----------

// Recheck setup reads every kept answer again, not only the current pick's, so a pick switched to within the minute after a
// Recheck never shows an answer older than that Recheck.
test('after Recheck setup, a pick switched to within the minute is read again, never shown from an older answer', async () => {
  const reviewer = { id: 'opus', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', kind: 'anthropic', model: 'claude-opus-5-5', origin: 'https://api.anthropic.com',
    costBound: 'trusted', capabilities: ['review'], hasKey: true, connectionIdentity: 'identity-a' };
  let ownNow = ownNone;
  const p = page({ conns: [reviewer], state: { claudeSignIn: 'api_key' }, readiness: () => ({ ...machine, claude: keyReady, claudeLogin: ownNow }) });
  const reads = () => p.gets.filter(route => route.startsWith('/api/source-recovery/readiness')).length;
  p.show(() => p.ui.providers(p.w));
  await settle();
  p.w.state.claudeSignIn = 'plan';
  p.w.render();
  await settle();
  assert.equal(reads(), 2);
  // The PC's own Claude plan login comes back, and the person presses Recheck setup on the plan pick.
  ownNow = ownPlan;
  await p.nodes.get('recheck-source-setup').attrs.onclick();
  await settle();
  assert.equal(reads(), 3);
  p.w.state.claudeSignIn = 'api_key';
  p.w.render();
  await settle();
  assert.equal(reads(), 4, 'the key pick is read again after the Recheck');
  assert.equal(p.text(p.shown('claude-own-sign-in')), 'Claude Code\'s own sign-in on this PC · Signed in. Without a key from SPIRALMESH, Claude Code reports ' +
    'a Claude plan (Max). Each Start checks Claude Code again with the sign-in you pick. If you answer no when Claude Code asks whether to use your key, it ' +
    'can use this sign-in instead.');
  // Without a Recheck an unchanged pick reuses its answer.
  p.w.render();
  await settle();
  assert.equal(reads(), 4);
});

// On the local Claude Code route the API key pick cannot sign Claude Code in (a local card refuses it at Start), so the
// setup panel asks for another pick there and never reports the key route as ready.
const exposedSource = uiSource.replace('return {home,project,', 'return {readiness,home,project,');
test('on the local Claude Code route a remembered API key pick asks for another sign-in, and never says Ready with the key', async () => {
  assert.notEqual(exposedSource, uiSource, 'the probe reaches the setup panel');
  const drawn = async (route, claude, claudeLogin, state) => {
    const p = page({ state, source: exposedSource, readiness: () => ({ ...machine, claude, claudeLogin }) });
    p.show(() => p.ui.readiness(p.w, route));
    await settle();
    const item = p.find(node => node.tag === 'li' && p.text(node.children[0]) === 'Claude Code');
    return { item: p.text(item), question: p.shown('claude-key-question-setup'), link: p.find(node => node.tag === 'a' && p.text(node) === 'Set up Claude Code') };
  };
  const localNote = 'Not on this route: your Anthropic API key in SPIRALMESH signs in Claude Code only where SPIRALMESH holds it for the reviewer: on the cloud route, or when Claude Code is first and Codex continues.';
  const noKey = { ...keyReady, signedIn: false, signIn: null, code: 'CLAUDE_KEY_REQUIRED',
    detail: 'You chose your Anthropic API key, but SPIRALMESH holds no Anthropic API key to give Claude Code. Type your Anthropic key under Connect AIs, then try again.' };
  for (const [claude, own] of [[keyReady, ownNone], [noKey, ownNone], [keyReady, ownPlan]]) {
    const local = await drawn('claude', claude, own, { claudeSignIn: 'api_key' });
    assert.deepEqual([local.question === null ? 'no key question' : 'a key question', local.link === null ? 'no setup link' : 'a setup link'],
      ['no key question', 'no setup link']);
    const head = 'Claude Code · Choose a sign-in' + localNote + 'Claude Code\'s own sign-in on this PC';
    assert.equal(local.item.slice(0, head.length), head);
    assert.doesNotMatch(local.item, /Ready with|Type your Anthropic key|If you answer no when Claude Code asks/);
  }
  // The cloud route with the same answer is ready with the key, and the local route with the plan picked reads as before.
  const cloud = await drawn('cloud', keyReady, ownNone, { claudeSignIn: 'api_key' });
  assert.ok(cloud.item.startsWith('Claude Code · Ready with My Anthropic API key'), cloud.item);
  assert.notEqual(cloud.question, null);
  const planReady = { ...ready, signedIn: true, choice: 'plan', code: null,
    signIn: { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' }, detail: 'Signed in with a Claude plan (Max).' };
  assert.ok((await drawn('claude', planReady, ownPlan, { claudeSignIn: 'plan' })).item.startsWith('Claude Code · Ready with My Claude planSigned in with a Claude plan (Max).'));
});

// A native client's own use, Claude Code's or native Codex's, is billed to its sign-in and never measured: the work history
// says so and never shows it as $0.
test('the work history shows a native client\'s own use as billed to its sign-in and not measured, never as $0', async () => {
  const app = appPage({});
  const card = app.run('timelineCard(j)', { j: { handoffs: [], candidates: [], reviews: [], attempts: [
    { id: 'a', action: 'build', connectionLabel: 'Claude Code · claude-sonnet-5-5', sentAt: '2030-01-01T00:00:00Z', state: 'executed',
      costState: 'terminal_usage_unobserved', actualMicros: 0 },
    { id: 'b', action: 'review', connectionLabel: 'Anthropic claude-opus-5-5', sentAt: '2030-01-01T00:01:00Z', state: 'executed',
      costState: 'measured', actualMicros: 182816 }] } });
  const steps = app.all(card, n => n.tag === 'li').map(li => app.text(li));
  assert.match(steps[0], /^Build by Claude Code · claude-sonnet-5-5 · .* · billed to its own sign-in, not measured/);
  assert.doesNotMatch(steps[0], /\$0\.0000/);
  assert.match(steps[1], /^Check by Anthropic claude-opus-5-5 · .* · \$0\.1828/);
});
