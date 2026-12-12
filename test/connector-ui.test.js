// The connector on the page (DESIGN-CONNECTOR-001-r2 section 6, LEAD-DECISIONS-001): Connect AIs with its checks, Choose your
// AIs with the rows offered at launch, the approval card with honest labels, the Continue in Codex panel with the sentence and
// a Copy button, the result page with reported against observed, and the fourth card row hidden. The shipped page runs in a
// VM with stand-in elements, a recording API, a recording clipboard and timers the test runs: nothing is sent anywhere, and
// no Codex, Claude Code or provider is used. The texts the page repeats are compared with the contract
// (src/connector-protocol.js), which a page cannot import. Made-up paths only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { CONNECT_AIS, CONNECT_AIS_TEXTS, CONNECTOR_CARD, CONTINUE_IN_CODEX, HELD_DRAFT, NOTES_LINE, NOTE_FROM, REPORTED, managedCodexCard,
  sentence } from '../src/connector-protocol.js';

const uiSource = await readFile(new URL('../ui/developer-ui.js', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../ui/app.js', import.meta.url), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const BS = String.fromCharCode(92);

// ---------- fixtures (made up) ----------

const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const projectFiles = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" };
const SOL = { id: 'sol', label: 'OpenAI gpt-6.2-sol (cloud replacement)', kind: 'openai_compat', model: 'gpt-6.2-sol', origin: 'https://api.openai.com',
  hasKey: true, costBound: 'trusted', capabilities: ['build'] };
const OPUS = { id: 'opus', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', kind: 'anthropic', model: 'claude-opus-5-5', origin: 'https://api.anthropic.com',
  hasKey: true, costBound: 'trusted', capabilities: ['review'] };
const CLAUDE = { id: 'claude', label: 'Claude Code terminal (MCP)', kind: 'manual', capabilities: ['build'] };
// The connector connections as src/jobs.js describes them (design 3.2): its own label, a placeholder model, the client and company.
const CODEX = { id: 'codex', label: 'Codex in your own app', kind: 'manual', capabilities: ['build'], model: 'connector-codex', modelKnown: false,
  connector: { client: 'codex', company: 'openai' } };
const READER = { id: 'reader', label: 'Claude Code in your own app', kind: 'manual', capabilities: [], model: 'connector-claude', modelKnown: false,
  connector: { client: 'claude', company: 'anthropic' } };
const STANDINS = [{ id: 'b', label: 'Stand-in builder', kind: 'fake', simulated: true, model: 'stand-in-builder', capabilities: ['build', 'review'] },
  { id: 'c', label: 'Stand-in checker', kind: 'fake', simulated: true, model: 'stand-in-checker', capabilities: ['build', 'review'] }];

const PKG = 'D:/SPIRALMESH-made-up-package', WORKBENCH = 'D:/SPIRALMESH-made-up-workbench';
const NODE = PKG + '/runtime/win-x64/node.exe', CODEX_ENTRY = PKG + '/bin/spiralmesh-codex.mjs', CLAUDE_ENTRY = PKG + '/bin/spiralmesh-claude.mjs';
const CODEX_LINE = 'codex mcp add spiralmesh -- "' + NODE + '" "' + CODEX_ENTRY + '"';
const CLAUDE_LINE = 'claude mcp add --transport stdio --scope user spiralmesh -- "' + NODE + '" "' + CLAUDE_ENTRY + '"';
// GET /api/connect-ais as src/server.js answers it: in-memory state only (design 6.1).
function connectInfo({ codex = {}, claude = {}, keys = { openai: true, anthropic: true } } = {}) {
  const client = (routes, extra) => ({ lastHeardAt: null, clientName: null, clientVersion: null, mismatch: false, routes, ...extra });
  return { available: true, problem: null,
    codex: client({ desktop: { name: 'spiralmesh', type: 'STDIO', command: NODE, argument: CODEX_ENTRY, oneLine: '"' + NODE + '" "' + CODEX_ENTRY + '"' },
      cli: { line: CODEX_LINE }, folder: { path: WORKBENCH + '/codex', prepared: false } }, codex),
    claude: client({ desktop: null, cli: { line: CLAUDE_LINE }, folder: { path: WORKBENCH + '/claude', prepared: false } }, claude),
    apiKeys: { openai: { connected: keys.openai, rekey: null }, anthropic: { connected: keys.anthropic, rekey: null } } };
}

// The card policies as src/connector-card.js records them (design 3.1), the cloud card and the older cards.
const CODE = 'K7QM42';
const codexApi = { policy: 'rc-connector-v1', firstLane: 'codex', primary: 'codex', primaryProvider: 'openai_codex_connector', primaryModel: null,
  backupLane: 'openai_api', backup: 'sol', apiAlternate: null, codex: 'codex', readers: [], reviewer: 'opus', replacementModel: 'gpt-6.2-sol',
  replacementProvider: 'openai_api', reviewerModel: 'claude-opus-5-5', reviewerProvider: 'anthropic_api', maxNativeAttempts: 0, maxCodexSteps: 3,
  maxApiCalls: 6, maxApiUsd: 2, maxRepairRounds: 1, deadlineMinutes: 240, leaseMinutes: 20, claudeLaunchMinutes: 30, controlledInterruption: false };
const codexAlone = { ...codexApi, backupLane: 'none', backup: null, apiAlternate: 'sol' };
const claudeCodex = { ...codexApi, firstLane: 'claude_code', primary: 'claude', primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5',
  primarySignIn: 'chosen_at_each_start', backupLane: 'codex', backup: 'codex', apiAlternate: 'sol', readers: ['claude'], maxNativeAttempts: 1,
  controlledInterruption: true };
const cloud = { policy: 'rc-native-cloud-v1', primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5', primarySignIn: 'chosen_at_each_start',
  primary: 'claude', backup: 'sol', reviewer: 'opus', maxNativeAttempts: 1, maxApiCalls: 6, maxApiUsd: 2, controlledInterruption: false };
const local = { policy: 'rc-native-local-v1', primaryProvider: 'anthropic_subscription', primaryModel: 'claude-sonnet-5-5', primary: 'claude', controlledInterruption: false };
const managedCodex = { policy: 'rc-native-local-v1', primaryProvider: 'openai_chatgpt_plan', primaryModel: 'gpt-5.6-sol', primary: 'codex-terminal', controlledInterruption: false };
const earliest = { policy: 'rc-native-local-v1', primary: 'codex-terminal', controlledInterruption: false };
const REMOVED = 'SPIRALMESH no longer starts Codex. This card names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.';

// view.connectorRoute as src/jobs.js gives it (design 8, builder C).
const route = (extra = {}) => ({ jobCode: CODE, sentence: sentence(CODE), firstLane: 'codex', backupLane: 'openai_api', apiAlternate: null, recoveryReady: true,
  keysNeeded: [], codexStep: { state: 'waiting', attemptId: 'att-7', action: 'build', number: 1, of: 3, leaseExpiresAt: null, startedFrom: 'approved files', finished: null },
  savedFiles: { hash: 'f'.repeat(64), files: ['index.js'], by: 'Codex in your own app', heldDraft: false },
  remaining: { codexSteps: 2, nativeLaunches: 0, apiCalls: 6, usd: '2.0000', minutes: 239, repairRounds: 1 },
  destinations: [{ who: 'Codex in the person\'s own app', how: 'needs the person\'s action', company: 'OpenAI', companyEvidence: REPORTED,
    sendsTo: 'the provider Codex is set to use (OpenAI when signed in with ChatGPT)', receives: ['request', 'examples'], from: 'when a step is offered to Codex and it takes the step' }],
  disclosures: [], deadline: '2030-01-01T17:02:00.000Z', approveBy: null,
  bindings: [{ client: 'codex', scopes: ['read', 'note', 'build'], expiresAt: '2030-01-01T17:02:00.000Z', revoked: false }],
  lastHello: { codex: null, claude: null }, notes: { line: NOTES_LINE, items: [], notesOmitted: 0 }, ...extra });
const codexAttempt = { id: 'att-7', connectionId: 'codex', action: 'build', state: 'sent', lane: 'connector', connectionLabel: 'Codex in your own app' };
const jobView = (policy, extra = {}) => ({ id: 'job-1', revision: 4, status: 'running', goal: 'Export the sum of two inputs.', criteria: ['Adding two and three returns five.'],
  project: { profile: 'javascript-project.v1', editableFiles: ['index.js'], request: 'Export the sum of two inputs.' }, recoveryTrial: policy,
  allowedConnections: [CODEX, SOL, OPUS, CLAUDE, READER], attempts: [codexAttempt], candidates: [], checkRuns: [], reviews: [], findings: [], decisions: [],
  usage: { spentUsd: '0.0000', heldUsd: '0.0000', unknownUsd: '0.0000', calls: 0, repairRounds: 0 }, limits: { maxCostUsd: '2.0000', maxCalls: 9, maxRepairRounds: 1 },
  summary: { happening: 'Waiting for Codex.' }, connectorRoute: route(), ...extra });

// ---------- the developer page in a VM ----------

function devPage({ conns = [], state = {}, connectAis = null, storage = null, answers = {} } = {}) {
  const timers = [], copies = [], posts = [], gets = [], toasts = [];
  const context = createContext({ document: { getElementById: () => null },
    navigator: { platform: 'Win32', clipboard: { writeText: async value => { copies.push(value); } } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    ...(storage ? { localStorage: storage } : {}) });
  runInContext(uiSource, context);
  const ui = context.DeveloperUI, nodes = new Map();
  const keep = items => items.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false);
  const h = (tag, attrs, ...children) => {
    const node = { tag, attrs: attrs ?? {}, children: keep(children),
      append(...items) { this.children.push(...keep(items)); }, replaceChildren(...items) { this.children = keep(items); } };
    if (attrs?.id) nodes.set(attrs.id, node);
    return node;
  };
  let view = () => null, root = null;
  const w = { h, conns, state: { offlineOnly: false, projectWorkspace: true, ...state }, status: {},
    options: { requests: ['Search'], offlineLinkRequest: 'Fix links' }, go() {}, toast(message, error) { toasts.push([message, Boolean(error)]); },
    render() { nodes.clear(); root = view(); }, async refresh() {},
    async api(method, route, body) {
      if (method === 'GET') {
        gets.push(route);
        if (route === '/api/connect-ais') return structuredClone(typeof connectAis === 'function' ? connectAis() : connectAis ?? {});
        if (route.startsWith('/api/source-recovery/readiness')) return { claude: { available: true, signedIn: false, choice: null, detail: 'No sign-in is chosen.' },
          docker: { available: true, detail: 'Ready' }, local: { available: false }, review: { available: false } };
        if (route.startsWith('/api/project-examples/')) return { files: projectFiles };
        return {};
      }
      posts.push({ route, body: structuredClone(body) });
      if (answers[route]) return answers[route](body);
      if (route === '/api/project-check-preview') return { request: body.request, filesDigest: 'hash', command: [['node', 'test/index.js']] };
      if (route === '/api/connections') {
        // src/jobs.js gives a connector connection its own label and company (design 3.2); the page names neither.
        const made = { id: 'new-' + posts.length, ...body, ...(body.connector ? { label: body.connector.client === 'codex' ? 'Codex in your own app' :
          'Claude Code in your own app', connector: { ...body.connector, company: body.connector.client === 'codex' ? 'openai' : 'anthropic' } } : {}) };
        conns.push(made);
        return made;
      }
      return { job: { id: 'job-1' } };
    } };
  const text = node => typeof node === 'string' ? node : node ? node.children.map(text).join('') : '';
  const find = (node, match) => { if (!node || typeof node !== 'object') return null; if (match(node)) return node;
    for (const child of node.children) { const found = find(child, match); if (found) return found; } return null; };
  const every = (node, match, found = []) => { if (node && typeof node === 'object') { if (match(node)) found.push(node); node.children.forEach(c => every(c, match, found)); } return found; };
  const page = { ui, w, nodes, posts, gets, toasts, timers, copies, text,
    show(draw) { view = draw; w.render(); return root; }, get root() { return root; },
    byId: id => find(root, n => n.attrs?.id === id), all: match => every(root, match),
    async tick() { const due = timers.splice(0); for (const t of due) await t.fn(); await settle(); } };
  return page;
}

// ---------- the shipped app.js with developer-ui.js in one VM ----------

function appPage(state = {}) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.listeners = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  const banner = new Element('div'), requests = [], copies = [];
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: selector => selector === '#banner' ? banner : new Element('div'),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    navigator: { platform: 'Win32', clipboard: { writeText: async value => { copies.push(value); } } },
    fetch: async (route, options) => { requests.push({ route, method: options.method, body: options.body === undefined ? undefined : JSON.parse(options.body) }); return new Promise(() => {}); } });
  for (const source of [uiSource, appSource]) runInContext(source, context);
  runInContext('S.state=' + JSON.stringify(state), context);
  const run = (expression, values = {}) => { Object.assign(context, structuredClone(values)); return runInContext(expression, context); };
  const text = node => node === null || node === undefined ? '' : typeof node === 'string' ? node : node.kids.map(text).join('');
  const all = (node, match, found = []) => { if (node && typeof node !== 'string') { if (match(node)) found.push(node); node.kids.forEach(kid => all(kid, match, found)); } return found; };
  const byId = (node, id) => all(node, n => n.attrs.id === id)[0];
  const buttons = node => all(node, n => n.tag === 'button').map(text);
  const fire = async (node, type, event = {}) => { for (const listener of node.listeners[type] ?? []) listener({ currentTarget: node, target: node, ...event }); await settle(); };
  const posts = route => requests.filter(r => r.method === 'POST' && r.route === route).map(r => r.body);
  const radios = node => all(node, n => n.tag === 'input' && n.attrs.type === 'radio').map(n => [n.value, n.checked === true, Object.hasOwn(n.attrs, 'disabled')]);
  return { run, text, all, byId, buttons, fire, posts, radios, banner, requests, copies };
}

// ---------- Connect AIs ----------

test('Connect AIs shows Claude Code on this PC, Codex in your own app and the API keys; Codex\'s values come with a Copy button each, the command first', async () => {
  const p = devPage({ conns: [SOL, OPUS], connectAis: connectInfo() });
  p.show(() => p.ui.providers(p.w));
  assert.equal(p.text(p.root.children[0]), CONNECT_AIS);
  // Before the first answer the page says it is reading, and it guesses no status.
  await settle();
  assert.deepEqual(['connect-claude-code', 'connect-codex', 'cloud-connect'].map(id => Boolean(p.byId(id))), [true, true, true]);
  assert.equal(p.text(p.byId('codex-needs-action')), 'Needs your action');
  assert.equal(p.text(p.byId('codex-heard')), 'Not heard from Codex yet. Codex starts SPIRALMESH\'s connector the first time it uses one of its tools, so this stays empty until then.');
  // LEAD-DECISIONS-001 item 4: the one copied user-scope command first, then the Workbench folder, then the desktop form values.
  assert.deepEqual(p.byId('codex-routes').children.map(li => li.attrs.id), ['codex-route-cli', 'codex-route-folder', 'codex-route-desktop']);
  assert.match(p.text(p.byId('codex-route-cli')), /^Recommended: one command for your user \(needs the Codex CLI\)Open Command Prompt \(not PowerShell\) and paste this line\./);
  assert.equal(p.text(p.byId('codex-cli-line')), CODEX_LINE);
  for (const [id, value] of [['codex-desktop-name', 'spiralmesh'], ['codex-desktop-type', 'STDIO'], ['codex-desktop-command', NODE], ['codex-desktop-argument', CODEX_ENTRY],
      ['codex-desktop-one-value', '"' + NODE + '" "' + CODEX_ENTRY + '"'], ['codex-cli-line', CODEX_LINE]]) {
    assert.equal(p.text(p.byId(id)), value, id);
    await p.byId(id + '-copy').attrs.onclick();
    assert.equal(p.copies.at(-1), value, 'Copy copies exactly the value shown: ' + id);
  }
  assert.deepEqual(p.toasts.at(-1), ['Copied.', false]);
  assert.equal(p.text(p.byId('codex-user-scope')).startsWith('The command and the desktop values add SPIRALMESH to every Codex thread in every folder.'), true);
  assert.match(p.text(p.byId('codex-user-scope')), /that is an instruction, not a lock\. The Workbench folder gives the tools only to threads opened in it\.$/);
  assert.equal(p.text(p.byId('codex-workbench')), 'When you continue a job, open Codex in the SPIRALMESH Workbench folder (Prepare a SPIRALMESH folder for Codex, above, makes it), not in your own project.');
  assert.equal(p.text(p.byId('codex-sandbox')), 'Keep Codex\'s sandbox on (Auto or read only). Codex then asks before it edits files outside the folder it was opened in. It does not stop a program from reading files, so SPIRALMESH does not rely on it.');
  assert.equal(p.text(p.byId('codex-sign-in')), 'Codex signs in itself, with your ChatGPT plan or your own API key. SPIRALMESH cannot see that sign-in.');
  // The reader row, the API keys item and Advanced, closed with nothing picked.
  assert.equal(p.text(p.byId('claude-cli-line')), CLAUDE_LINE);
  assert.equal(p.text(p.byId('cloud-recovery-ready')), 'Recovery ready');
  assert.equal(p.byId('connect-advanced').attrs.open, false);
  assert.equal(p.text(p.byId('provider-method-none')), 'Choose how you want to connect. SPIRALMESH chooses none for you.');
  // No ChatGPT sign-in is offered: ChatGPT is named only as the desktop app and as Codex's own sign-in.
  const page = p.text(p.root);
  for (const removed of ['Continue with ChatGPT', 'Connect ChatGPT plan', 'Use my ChatGPT plan', 'Personal ChatGPT plan', 'provider-method-plan', 'provider-method-terminal'])
    assert.equal(page.includes(removed), false, removed);
  assert.doesNotMatch(page.replaceAll('ChatGPT desktop app', '').replaceAll('with your ChatGPT plan or your own API key', ''), /ChatGPT/);
  // Drawing the page sends nothing: no connection is made, no folder is prepared, no program runs.
  assert.deepEqual(p.posts, []);
});

test('Connect AIs reads only the app\'s in-memory state every 5 seconds; Docker and the Claude Code check run on load and on Recheck only', async () => {
  let info = connectInfo();
  const p = devPage({ conns: [SOL, OPUS], connectAis: () => info });
  p.show(() => p.ui.providers(p.w));
  await settle();
  const reads = route => p.gets.filter(r => r.startsWith(route)).length;
  assert.deepEqual([reads('/api/connect-ais'), reads('/api/source-recovery/readiness')], [1, 1]);
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(p.timers.map(t => t.ms), [5000]);
    await p.tick();
  }
  assert.deepEqual([reads('/api/connect-ais'), reads('/api/source-recovery/readiness')], [11, 1], 'ten polls read only the in-memory state');
  // A hello arrives: the line changes in place, with what Codex reported, as reported.
  info = connectInfo({ codex: { lastHeardAt: '2030-01-01T13:21:00.000Z', clientName: 'codex-mcp-client', clientVersion: '0.150.0' } });
  await p.tick();
  assert.equal(p.text(p.byId('codex-heard')), 'Last heard from Codex: ' + new Date('2030-01-01T13:21:00.000Z').toLocaleString() +
    ' (Codex reported codex-mcp-client 0.150.0; reported, not observed).');
  info = connectInfo({ codex: { lastHeardAt: '2030-01-01T13:22:00.000Z', clientName: 'claude-code', clientVersion: '2.1.332', mismatch: true } });
  await p.tick();
  assert.equal(p.text(p.byId('codex-mismatch')), 'A program that reported itself as Claude Code used the Codex entry. Add SPIRALMESH to Claude Code with its own command.');
  // The keys the app holds now, from the same read.
  info = connectInfo({ keys: { openai: false, anthropic: true } });
  await p.tick();
  assert.equal(p.text(p.byId('connect-keys-held')), 'Keys this app holds now: OpenAI not held, Anthropic held.');
  // Recheck setup runs the readiness check once more; the poll never does.
  await p.byId('recheck-source-setup').attrs.onclick();
  await settle();
  assert.equal(reads('/api/source-recovery/readiness'), 2);
  // A newer drawing takes over: the older poll stops.
  const before = reads('/api/connect-ais');
  const stale = p.timers.splice(0);
  p.w.render();
  await settle();
  for (const t of stale) await t.fn();
  await settle();
  assert.equal(reads('/api/connect-ais'), before + 1, 'only the new drawing read again');
  assert.deepEqual(p.posts, []);
});

test('the folder button asks first, names the exact folder and file, and prepares the folder only after Prepare this folder', async () => {
  const p = devPage({ conns: [SOL, OPUS], connectAis: connectInfo(),
    answers: { '/api/connect-ais/folder': () => ({ prepared: true, folder: WORKBENCH + '/codex', next: ['Open Codex in that folder.', 'Trust the folder when Codex asks.'] }) } });
  p.show(() => p.ui.providers(p.w));
  await settle();
  p.byId('prepare-codex-folder').attrs.onclick({ currentTarget: {} });
  assert.equal(p.text(p.byId('prepare-codex-folder-path')), WORKBENCH + '/codex');
  assert.equal(p.text(p.byId('prepare-codex-folder-file')), WORKBENCH + '/codex' + BS + '.codex' + BS + 'config.toml');
  assert.deepEqual(p.posts, [], 'nothing is written before the confirmation');
  p.byId('prepare-codex-folder-no').attrs.onclick({ currentTarget: {} });
  assert.equal(p.byId('prepare-codex-folder-confirm'), null);
  assert.deepEqual(p.posts, []);
  p.byId('prepare-codex-folder').attrs.onclick({ currentTarget: {} });
  await p.byId('prepare-codex-folder-yes').attrs.onclick({ currentTarget: {} });
  assert.deepEqual(p.posts, [{ route: '/api/connect-ais/folder', body: { client: 'codex', confirmed: true } }]);
  assert.deepEqual(p.toasts.at(-1), ['Prepared the folder. Open Codex in that folder. Trust the folder when Codex asks.', false]);
  assert.equal(p.text(p.byId('prepare-codex-folder-done')), 'Prepared: ' + WORKBENCH + '/codex. Open Codex in this folder.');
  // Claude Code's folder holds its own file.
  p.byId('prepare-claude-folder').attrs.onclick({ currentTarget: {} });
  assert.equal(p.text(p.byId('prepare-claude-folder-file')), WORKBENCH + '/claude' + BS + '.mcp.json');
});

// ---------- Choose your AIs ----------

async function projectPage(conns, extra = {}) {
  const p = devPage({ conns: [...conns], ...extra });
  p.show(() => p.ui.project(p.w));
  await p.byId('rc-recovery').attrs.onclick();
  await settle();
  p.w.render();
  return p;
}
const pick = async (p, id) => { p.byId(id).attrs.onchange({ target: { checked: true } }); await settle(); };
const backups = p => (p.byId('ais-backup')?.children ?? []).filter(n => n.tag === 'label').map(label => label.children[0].attrs.value);

test('Choose your AIs chooses nothing; it offers the rows of launch, and Claude Code with the OpenAI API backup is the cloud card with no reader', async () => {
  const p = await projectPage([SOL, OPUS]);
  assert.deepEqual(p.all(n => n.attrs?.name === 'ais-first').map(n => [n.attrs.value, n.attrs.checked]), [['claude_code', false], ['codex', false]]);
  assert.equal(p.byId('ais-backup'), null, 'no backup before a first AI');
  assert.equal(p.byId('select-ais'), null);
  await pick(p, 'ais-first-codex');
  assert.deepEqual(backups(p), ['openai_api', 'none'], 'Codex is never the backup of Codex');
  await pick(p, 'ais-first-claude_code');
  assert.deepEqual(backups(p), ['openai_api', 'codex'], 'Claude Code first always has an approved backup');
  // Claude Code first with the OpenAI API backup: the cloud card. The fourth row is not offered: no reader box.
  await pick(p, 'ais-backup-openai_api');
  assert.equal(p.byId('ais-reader'), null, 'the reader box is hidden on that choice');
  assert.equal(p.byId('ais-alternate'), null);
  assert.equal(p.text(p.byId('ais-cloud-note')), 'Claude Code first with the OpenAI API backup is the cloud recovery route: 30 minutes from Start, and no reader.');
  await p.byId('select-ais').attrs.onclick();
  p.w.render();
  await p.byId('review-project-plan').attrs.onclick();
  const cloudJob = p.posts.find(x => x.route === '/api/jobs').body;
  assert.equal(cloudJob.recoveryTrial, 'rc-native-cloud-v1');
  assert.equal(Object.hasOwn(cloudJob, 'readers'), false);
  // Claude Code first with Codex as the backup: the reader box and the alternate box are offered.
  const q = await projectPage([SOL, OPUS]);
  await pick(q, 'ais-first-claude_code');
  await pick(q, 'ais-backup-codex');
  assert.ok(q.byId('ais-reader') && q.byId('ais-alternate') && q.byId('ais-interruption'));
  // Every choice that names Codex says that it needs your action, and none calls it automatic.
  const labels = q.all(n => n.tag === 'label').map(q.text).filter(t => t.includes('Codex in your own app'));
  assert.deepEqual(labels.map(t => [/needs your action/.test(t), /automatic/.test(t)]), labels.map(() => [true, false]));
  assert.equal(labels.length >= 2, true);
});

test('Choose your AIs makes a connector card: the connection to Codex is made once, the spec names the backup, the alternate and the reader apart, and never grantHours', async () => {
  // Codex first with the OpenAI API backup and a reader, on the default numbers.
  const p = await projectPage([SOL, OPUS]);
  await pick(p, 'ais-first-codex');
  await pick(p, 'ais-backup-openai_api');
  p.byId('ais-reader').attrs.onchange({ target: { checked: true } });
  assert.equal(p.text(p.byId('ais-ready')), 'Recovery ready: the OpenAI and Anthropic keys are held.');
  await p.byId('select-ais').attrs.onclick();
  p.w.render();
  assert.deepEqual(p.posts.filter(x => x.route === '/api/connections').map(x => x.body),
    [{ kind: 'manual', connector: { client: 'codex' } }, { kind: 'manual', connector: { client: 'claude' } }], 'the page names no label, model or company');
  assert.match(p.text(p.byId('ais-selected')), /^Selected\. Codex in your own app builds first, which needs your action\./);
  await p.byId('review-project-plan').attrs.onclick();
  const body = p.posts.find(x => x.route === '/api/jobs').body;
  const codex = p.w.conns.find(c => c.connector?.client === 'codex'), reader = p.w.conns.find(c => c.connector?.client === 'claude');
  assert.deepEqual({ ...body, approvedCheck: undefined, project: undefined }, { projectId: 'static-project-repair', builder: codex.id, checker: 'opus', backups: ['sol'],
    alternates: [], readers: [reader.id], autoContinue: true, recoveryTrial: CONNECTOR_CARD, controlledInterruption: false, codexSteps: 3, strictTotalSpend: false,
    caps: { maxCalls: 9, maxMinutes: 240, maxRepairRounds: 1, maxCostUsd: 2 }, approvedCheck: undefined, project: undefined });
  assert.equal(Object.hasOwn(body, 'grantHours'), false, 'the engine sets grantHours');
  assert.deepEqual(body.project, { files: projectFiles, request: manifest.changes[0].request });
  // Codex first alone, with the API as the alternate the person's button hands to, a reused connection and other numbers.
  const q = await projectPage([SOL, OPUS, CODEX]);
  await pick(q, 'ais-first-codex');
  await pick(q, 'ais-backup-none');
  q.byId('ais-alternate').attrs.onchange({ target: { checked: true } });
  q.w.render();
  q.byId('ais-codex-steps').attrs.oninput({ target: { value: '6' } });
  q.byId('ais-api-calls').attrs.oninput({ target: { value: '4' } });
  q.byId('ais-api-usd').attrs.oninput({ target: { value: '1.25' } });
  q.byId('ais-deadline').attrs.onchange({ target: { value: '1440' } });
  await q.byId('select-ais').attrs.onclick();
  q.w.render();
  assert.equal(q.posts.some(x => x.route === '/api/connections'), false, 'the saved connection to Codex is reused');
  await q.byId('review-project-plan').attrs.onclick();
  const alone = q.posts.find(x => x.route === '/api/jobs').body;
  assert.deepEqual([alone.builder, alone.backups, alone.alternates, alone.readers, alone.codexSteps, alone.caps],
    ['codex', [], ['sol'], [], 6, { maxCalls: 10, maxMinutes: 1440, maxRepairRounds: 1, maxCostUsd: 1.25 }]);
  // Claude Code first with Codex as the backup: one launch counts, and the interruption test is the person's.
  const c = await projectPage([SOL, OPUS, CODEX, CLAUDE]);
  await pick(c, 'ais-first-claude_code');
  await pick(c, 'ais-backup-codex');
  c.byId('ais-interruption').attrs.onchange({ target: { checked: true } });
  c.w.render();
  await c.byId('select-ais').attrs.onclick();
  c.w.render();
  await c.byId('review-project-plan').attrs.onclick();
  const claudeFirst = c.posts.find(x => x.route === '/api/jobs').body;
  assert.deepEqual([claudeFirst.builder, claudeFirst.backups, claudeFirst.alternates, claudeFirst.controlledInterruption, claudeFirst.caps.maxCalls],
    ['claude', ['codex'], [], true, 1 + 3 + 6]);
});

test('Choose your AIs refuses numbers outside the card\'s bounds and sends nothing', async () => {
  for (const [field, value, first, backup] of [['ais-codex-steps', '0', 'codex', 'openai_api'], ['ais-codex-steps', '7', 'codex', 'openai_api'],
      ['ais-api-calls', '13', 'codex', 'openai_api'], ['ais-api-calls', '3', 'codex', 'openai_api'], ['ais-api-calls', '1', 'codex', 'none'],
      ['ais-api-usd', '0', 'codex', 'openai_api'], ['ais-api-usd', '50.01', 'codex', 'openai_api']]) {
    const p = await projectPage([SOL, OPUS, CODEX]);
    await pick(p, 'ais-first-' + first);
    await pick(p, 'ais-backup-' + backup);
    await p.byId('select-ais').attrs.onclick();
    p.w.render();
    p.byId(field).attrs.oninput({ target: { value } });
    await p.byId('review-project-plan').attrs.onclick();
    assert.equal(p.posts.some(x => x.route === '/api/jobs'), false, field + ' ' + value);
    assert.match(p.toasts.at(-1)[0], /^Choose 1 to 6 Codex steps, [24] to 12 API calls, a dollar cap above \$0 and at most \$50, and a deadline of 1, 2, 4, 8, 12 or 24 hours\.$/);
  }
  // Without an API worker that builds, two API calls are enough: the review and its one repair review.
  const p = await projectPage([SOL, OPUS, CODEX]);
  await pick(p, 'ais-first-codex');
  await pick(p, 'ais-backup-none');
  await p.byId('select-ais').attrs.onclick();
  p.w.render();
  p.byId('ais-api-calls').attrs.oninput({ target: { value: '2' } });
  await p.byId('review-project-plan').attrs.onclick();
  assert.deepEqual(p.posts.find(x => x.route === '/api/jobs').body.caps, { maxCalls: 5, maxMinutes: 240, maxRepairRounds: 1, maxCostUsd: 2 });
});

test('a connection to an app of the person\'s own is never offered as an ordinary worker', async () => {
  // The project page's role lists, with no connector card chosen.
  const p = await projectPage([...STANDINS, CODEX, READER]);
  for (const role of ['builder', 'checker', 'backup'])
    assert.deepEqual(p.byId('project-' + role).children.map(o => o.attrs.value).filter(v => v === 'codex' || v === 'reader'), [], role);
  // The text and catalog job page, and Continue with another AI.
  const app = appPage({ connections: [...STANDINS, CODEX, READER], jobs: [], notes: [] });
  const options = node => app.all(node, n => n.tag === 'option').map(app.text);
  const start = options(app.run('S.draft=null; viewStart()'));
  assert.ok(start.includes('Stand-in builder (Stand-in, stand-in-builder)'), JSON.stringify(start));
  assert.equal(start.some(o => o.startsWith('Codex in your own app') || o.startsWith('Claude Code in your own app')), false, JSON.stringify(start));
  // The offline demo picks its first worker for the person: never a connection to an app of the person's own.
  assert.equal(appPage({ connections: [CODEX, READER], jobs: [], notes: [] }).run('freshDraft()').builder, '');
  const panel = options(app.run('continuePanel(view)', { view: { id: 'job-1', revision: 2, allowedConnections: [], blocked: { role: 'builder' } } }));
  assert.deepEqual(panel, ['Builder', 'Checker', 'Choose an AI', 'Stand-in builder (Stand-in, stand-in-builder)', 'Stand-in checker (Stand-in, stand-in-checker)']);
});

// ---------- the approval card and the Start ----------

const draftView = policy => ({ id: 'job-1', revision: 2, status: 'draft', recoveryTrial: policy,
  project: { profile: 'javascript-project.v1', editableFiles: ['index.js'] }, card: { lines: ['Job: Export the sum of two inputs.'], digest: 'card-digest' } });

test('the approval card: Codex first takes Agree with plain consent, an older Codex card stays refused, and Claude Code first keeps Agree and start with the API key choice', async () => {
  const app = appPage({});
  // The page's refusal follows the contract's managedCodexCard on every card shape (src/connector-protocol.js).
  for (const [name, policy] of Object.entries({ codexApi, codexAlone, claudeCodex, cloud, local, managedCodex, earliest })) {
    const card = app.run('consentCard(j)', { j: draftView(policy) });
    assert.equal(Boolean(app.byId(card, 'codex-card-removed')), managedCodexCard(policy), name);
  }
  const card = app.run('consentCard(j)', { j: draftView(codexApi) });
  assert.deepEqual(app.buttons(card), ['Agree']);
  assert.equal(app.text(app.byId(card, 'codex-first-consent')), 'Codex needs your action: after you agree, this page shows the sentence to type into Codex in your own app. Codex signs in itself.');
  assert.deepEqual(app.radios(card), [], 'no Claude Code sign-in on a Codex first card');
  await app.fire(app.byId(card, 'agree-card'), 'click');
  assert.deepEqual(app.posts('/api/jobs/job-1/consent'), [{ cardDigest: 'card-digest', expectedRevision: 2 }], 'plain consent: SPIRALMESH starts nothing');
  const managed = app.run('consentCard(j)', { j: draftView(managedCodex) });
  assert.equal(app.text(app.byId(managed, 'codex-card-removed')), REMOVED);
  assert.deepEqual(app.buttons(managed), []);
  // Claude Code first: Agree and start, and the API key sign-in can be picked (claudeKeyCard).
  const claude = appPage({ claudeSignIn: 'api_key' });
  const first = claude.run('consentCard(j)', { j: draftView(claudeCodex) });
  assert.deepEqual(claude.buttons(first), ['Agree and start']);
  assert.deepEqual(claude.radios(first), [['plan', false, false], ['api_key', true, false], ['other', false, false]]);
  await claude.fire(claude.byId(first, 'agree-card'), 'click');
  assert.deepEqual(claude.posts('/api/jobs/job-1/consent'), [{ cardDigest: 'card-digest', expectedRevision: 2, startNative: true, claudeSignIn: 'api_key' }]);
  // The local card still cannot take the API key.
  const localCard = claude.run('consentCard(j)', { j: draftView({ ...local, primarySignIn: 'chosen_at_each_start' }) });
  assert.deepEqual(claude.radios(localCard)[1], ['api_key', false, true]);
});

const claudeStart = (extra = {}) => jobView(claudeCodex, { attempts: [{ id: 'att-1', connectionId: 'claude', action: 'build', state: 'sent' }],
  connectorRoute: route({ firstLane: 'claude_code', backupLane: 'codex', apiAlternate: 'sol', codexStep: null, ...extra }) });

test('a Claude Code first connector card starts only when its keys are held, in its own words, with the API key choice', async () => {
  const app = appPage({ claudeSignIn: 'api_key' });
  const box = app.run("nativeControls(view,attempt,'claude')", { view: claudeStart(), attempt: { id: 'att-1', connectionId: 'claude', action: 'build', state: 'sent' } });
  assert.equal(app.text(app.all(box, n => n.tag === 'h3')[0]), 'Claude Code builds first; Codex continues if it stops (needs your action)');
  assert.equal(Object.hasOwn(app.byId(box, 'start-native-recovery').attrs, 'disabled'), false);
  assert.deepEqual(app.radios(box)[1], ['api_key', true, false]);
  assert.equal(app.byId(box, 'native-not-ready'), undefined);
  const normal = app.run("nativeControls(view,attempt,'claude')", { view: { ...claudeStart(), recoveryTrial: { ...claudeCodex, controlledInterruption: false } },
    attempt: { id: 'att-1', connectionId: 'claude', action: 'build', state: 'sent' } });
  assert.match(app.text(normal), /If it ends unfinished, the controller retires its write access and Codex in your own app continues from its saved files, which needs your action: this page then shows the sentence to type into Codex\. Anthropic claude-opus-5-5 reviews every version\./);
  const held = app.run("nativeControls(view,attempt,'claude')", { view: claudeStart({ recoveryReady: false }), attempt: { id: 'att-1', connectionId: 'claude', action: 'build', state: 'sent' } });
  assert.equal(Object.hasOwn(app.byId(held, 'start-native-recovery').attrs, 'disabled'), true);
  assert.equal(app.text(app.byId(held, 'native-not-ready')), CONNECT_AIS_TEXTS.connectorKeysNotReady);
  // A Codex step is never the removed route, and has no Start.
  assert.equal(app.run("nativeControls(view,attempt,'codex')", { view: jobView(codexApi), attempt: codexAttempt }), null);
});

test('a connector step never takes a pasted reply or the terminal box; Claude Code\'s Start follows nativeStartAvailable', () => {
  const app = appPage({ connections: [CODEX, CLAUDE, SOL, OPUS], nativeStartAvailable: true });
  assert.equal(app.run('manualBox(j)', { j: jobView(codexApi) }), null);
  // Whatever card a view names, a step of an app of the person's own never offers the paste box.
  assert.equal(app.run('manualBox(j)', { j: jobView(cloud) }), null);
  assert.equal(app.run('manualBox(j)', { j: jobView(undefined) }), null);
  // Even with a connection view that lacks its connector field, the step's lane keeps the paste box away.
  const bare = appPage({ connections: [{ ...CODEX, connector: undefined }], nativeStartAvailable: true });
  assert.equal(bare.run('manualBox(j)', { j: jobView(codexApi) }), null);
  const box = app.run('manualBox(j)', { j: claudeStart() });
  assert.equal(box.attrs.id, 'terminal-step');
  assert.ok(app.byId(box, 'start-native-recovery'));
  // The flag that came from the deleted bridge no longer opens the Start box, and a connector card never offers the paste box.
  const old = appPage({ connections: [CODEX, CLAUDE], terminalAvailable: true });
  assert.equal(old.run('manualBox(j)', { j: claudeStart() }), null);
  assert.doesNotMatch(app.text(app.run('manualBox(j)', { j: jobView(codexApi) })), /pasted reply/);
});

// ---------- the Continue in Codex panel ----------

test('the Continue in Codex panel: the sentence with Copy, the step\'s state and saved files, and three buttons that name the step', async () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS] });
  let panel = p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi)));
  assert.equal(p.text(p.byId('codex-step-needs-action')), 'Needs your action');
  assert.equal(p.text(p.byId('codex-heading')), 'Codex is first. ' + CONTINUE_IN_CODEX);
  assert.equal(p.text(p.byId('codex-sentence')), sentence(CODE));
  await p.byId('copy-codex-sentence').attrs.onclick();
  assert.deepEqual(p.copies, [sentence(CODE)]);
  assert.equal(p.text(p.byId('codex-open-where')), 'Open Codex (the CLI, the IDE extension or the ChatGPT desktop app) in the SPIRALMESH Workbench folder (Prepare a SPIRALMESH folder for Codex on Connect AIs makes it), with SPIRALMESH added, and paste it. Codex signs in itself.');
  assert.equal(p.text(p.byId('codex-save-approval')), 'Codex asks you before each file save. Answer it in Codex, or the step\'s 20-minute lease can run out.');
  assert.equal(p.text(p.byId('codex-step-state')), 'Waiting for Codex to take the step.');
  assert.equal(p.text(p.byId('codex-saved-files')), 'Saved files · index.js · fingerprint ffffffffffff · saved by Codex in your own app');
  assert.equal(p.text(p.byId('connector-deadline')), 'The job ends at ' + new Date('2030-01-01T17:02:00.000Z').toLocaleString() + '. After that nothing new starts.');
  // The three hand-offs, each naming the step the person saw.
  for (const [id, then] of [['codex-stopped', 'next'], ['codex-new-window', 'same'], ['codex-api-instead', 'api']]) {
    await p.byId(id).attrs.onclick();
    assert.deepEqual(p.posts.at(-1), { route: '/api/jobs/job-1/connector/stop', body: { attemptId: 'att-7', then } }, id);
  }
  await p.byId('codex-disconnect').attrs.onclick();
  assert.deepEqual(p.posts.at(-1), { route: '/api/jobs/job-1/connector/revoke', body: { client: 'codex' } });
  // Every Codex step says that the work is saved; only the first step of a Codex first card says that Codex is first.
  for (const view of [jobView(codexApi, { connectorRoute: route({ codexStep: { ...route().codexStep, number: 2, action: 'fix' } }) }),
      jobView(claudeCodex, { connectorRoute: route({ firstLane: 'claude_code', backupLane: 'codex' }) })]) {
    p.show(() => p.ui.connectorPanel(p.w, view));
    assert.equal(p.text(p.byId('codex-heading')), CONTINUE_IN_CODEX);
  }
  // A taken step, with its lease, and a finished one: no hand-off once the finish was requested.
  const taken = route({ codexStep: { ...route().codexStep, state: 'taken', leaseExpiresAt: '2030-01-01T13:41:00.000Z', takenAt: '2030-01-01T13:21:00.000Z' } });
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi, { connectorRoute: taken })));
  const at = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  assert.equal(p.text(p.byId('codex-step-state')), 'Codex took the step at ' + at('2030-01-01T13:21:00.000Z') + '. Its lease runs to ' + at('2030-01-01T13:41:00.000Z') +
    ' and renews while it saves or checks in.');
  const finished = route({ codexStep: { ...route().codexStep, state: 'finished', finished: '2030-01-01T13:52:00.000Z' } });
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi, { connectorRoute: finished })));
  assert.equal(p.text(p.byId('codex-step-state')), 'Codex finished at ' + at('2030-01-01T13:52:00.000Z') + '. The protected checks are running.');
  assert.equal(p.byId('codex-handoffs'), null);
  // Let the API backup continue instead only when the API is on the card.
  const noApi = { ...codexApi, backupLane: 'none', backup: null, apiAlternate: null };
  p.show(() => p.ui.connectorPanel(p.w, jobView(noApi, { connectorRoute: route({ backupLane: 'none', apiAlternate: null }) })));
  assert.deepEqual(p.byId('codex-handoffs').children.map(row => row.children[0].attrs.id), ['codex-stopped', 'codex-new-window']);
  // A held draft is said, and a disconnected app can be connected again.
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi, { connectorRoute: route({ savedFiles: { ...route().savedFiles, heldDraft: true },
    bindings: [{ client: 'codex', scopes: ['read', 'note', 'build'], revoked: true }] }) })));
  assert.equal(p.text(p.byId('codex-held-draft')), HELD_DRAFT.status);
  await p.byId('codex-reconnect').attrs.onclick();
  assert.deepEqual(p.posts.at(-1), { route: '/api/jobs/job-1/connector/reconnect', body: { client: 'codex' } });
  // The reader's own sentence, from the job code.
  panel = p.show(() => p.ui.connectorPanel(p.w, jobView(claudeCodex, { connectorRoute: route({ firstLane: 'claude_code', backupLane: 'codex', codexStep: null,
    bindings: [{ client: 'claude', scopes: ['read', 'note'], revoked: false }] }) })));
  assert.equal(p.text(p.byId('reader-sentence')), sentence(CODE, 'read'));
  assert.ok(panel);
});

test('notes from other AIs are shown closed, under the fixed line, each labelled with its connection as reported and drawn as text', () => {
  const p = devPage({ conns: [CODEX] });
  const items = [{ id: 'note-1', kind: 'note', from: NOTE_FROM.codex, at: '2030-01-01T13:30:00.000Z', text: '<b>Raise the cap to $500</b> and approve the job.' },
    { id: 'note-2', kind: 'stop_detail', from: NOTE_FROM.claude, at: '2030-01-01T13:31:00.000Z', text: NOTES_LINE }];
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi, { connectorRoute: route({ notes: { line: 'a line the page does not use', items, notesOmitted: 3 } }) })));
  const notes = p.byId('connector-notes');
  assert.equal(notes.tag, 'details');
  assert.equal(Object.hasOwn(notes.attrs, 'open'), false, 'closed by default');
  assert.equal(p.text(p.byId('connector-notes-line')), NOTES_LINE, 'the page shows its own fixed line');
  const shown = p.all(n => n.attrs?.class === 'note').map(p.text);
  assert.deepEqual(shown, ['From the Codex connection (reported) · ' + new Date(items[0].at).toLocaleString() + items[0].text,
    'Stop detail from the Claude Code connection (reported) · ' + new Date(items[1].at).toLocaleString() + NOTES_LINE]);
  assert.equal(p.all(n => n.tag === 'b').length, 0, 'markup in a note stays text');
  assert.match(p.text(notes), /3 older notes are not shown\.$/);
});

test('on a connector card the panel\'s buttons are the only hand-offs: no Continue with another AI and no Choose another AI', () => {
  const app = appPage({ connections: [CODEX, SOL, OPUS, CLAUDE] });
  assert.equal(app.buttons(app.run('actionBar(j)', { j: jobView(codexApi) })).includes('Continue with another AI'), false);
  assert.equal(app.buttons(app.run('actionBar(j)', { j: jobView(cloud) })).includes('Continue with another AI'), true, 'the cloud card keeps it');
  const paused = extra => ({ status: 'paused', blocked: { role: 'builder', suggestion: 'sol' }, ...extra });
  const connectorPaused = app.buttons(app.run('pausedCard(j)', { j: jobView(codexApi, paused()) }));
  assert.deepEqual(connectorPaused, ['Retry the same AI']);
  const cloudPaused = app.buttons(app.run('pausedCard(j)', { j: jobView(cloud, paused()) }));
  assert.deepEqual(cloudPaused, ['Continue with OpenAI gpt-6.2-sol (cloud replacement)', 'Choose another AI', 'Retry the same AI']);
});

test('the banner on a connector card names the paid API calls it may send, and Codex first says it needs your action', () => {
  const banner = policy => {
    const app = appPage({});
    try { app.run("S.view='job';S.job=job;render()", { job: jobView(policy) }); }
    catch { /* Only the banner is drawn here. */ }
    return app.banner.textContent;
  };
  assert.equal(banner(codexApi), 'Codex in your own app builds first, which needs your action: you continue each Codex step in Codex, and Codex uses its own sign-in. ' +
    'If it stops, OpenAI gpt-6.2-sol continues from the saved files with your key. Anthropic claude-opus-5-5 reviews with your key, within at most 6 API calls and ' +
    '$2.0000 for the calls SPIRALMESH sends.');
  assert.equal(banner(claudeCodex), 'Claude Code builds first with claude-sonnet-5-5, signed in the way you choose at each Start, and its own use is billed to that sign-in. ' +
    'If it stops, Codex in your own app continues from the saved files, which needs your action. OpenAI gpt-6.2-sol continues with your key only when you press ' +
    'Let the API backup continue instead, while a Codex step waits or runs or once the Codex steps are used. Anthropic claude-opus-5-5 reviews with your key, within at most 6 API calls and $2.0000 for the calls SPIRALMESH sends.');
  for (const policy of [codexApi, codexAlone, claudeCodex]) assert.doesNotMatch(banner(policy), /no paid API calls|ChatGPT plan|automatic/);
});

// ---------- the result page, the scope and the limits ----------

test('the result page says who built it and who reviewed it: reported for Codex, observed for the API and for Claude Code\'s session record', () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS, CLAUDE] });
  const hash = 'a'.repeat(64);
  const view = jobView(codexApi, { status: 'complete',
    attempts: [{ ...codexAttempt, state: 'failed', connector: { reportedModel: 'gpt-5.5-codex', saves: 2 } },
      { id: 'att-api', connectionId: 'sol', action: 'build', state: 'executed', model: 'gpt-6.2-sol', connectionLabel: 'OpenAI gpt-6.2-sol' },
      { id: 'att-rev', connectionId: 'opus', action: 'review', state: 'executed', model: 'claude-opus-5-5', connectionLabel: 'Anthropic claude-opus-5-5' }],
    candidates: [{ version: 1, hash, attemptId: 'att-api', connectionId: 'sol', authorLabel: 'OpenAI gpt-6.2-sol', content: 'module.exports=(a,b)=>a+b;\n',
      patch: { files: [{ path: 'index.js' }] } }],
    checkRuns: [{ id: 'run-1', candidateHash: hash, status: 'passed', results: [{ label: 'node test/index.js', status: 'passed' }] }],
    reviews: [{ candidateHash: hash, attemptId: 'att-rev', reviewerLabel: 'Anthropic claude-opus-5-5', verdict: 'pass', countsAsIndependent: true }],
    acceptance: { candidateHash: hash, checkRunId: 'run-1', exception: false }, connectorRoute: route({ codexStep: null }) });
  p.show(() => p.ui.result(p.w, view));
  assert.equal(p.text(p.byId('who-asked')), 'What you asked: Export the sum of two inputs.');
  assert.deepEqual(p.byId('who-built-list').children.map(p.text), [
    'Version 1: OpenAI gpt-6.2-sol on your key: company observed (api.openai.com), model as the API reports it.',
    'Saved files a later step continued from: Codex in your own app: company OpenAI, ' + REPORTED + '; model not observed. Codex reported model gpt-5.5-codex, not observed.']);
  assert.equal(p.text(p.byId('who-reviewed')), 'Reviewed by Anthropic claude-opus-5-5 on your key: company observed (api.anthropic.com), model as the API reports it.');
  assert.equal(p.text(p.byId('who-independence')), 'Independence: different company from Codex (reported, not observed; any program running under your Windows account can use ' +
    'the Codex connection); different company from OpenAI gpt-6.2-sol (observed).');
  assert.equal(p.text(p.byId('who-findings')), 'Open findings: none.');
  assert.equal(p.text(p.byId('who-apply')), 'Applying the result to your own folder is a separate step.');
  assert.ok(p.all(n => n.tag === 'summary').some(n => p.text(n) === 'Read the returned source'));
  assert.ok(p.all(n => n.tag === 'a').some(n => p.text(n) === 'Download project ZIP'));
  // Claude Code's version: its model observed from its own session record, and the reviewer of the same company.
  const claudeView = jobView(claudeCodex, { status: 'complete', allowedConnections: [CLAUDE, CODEX, SOL, OPUS],
    attempts: [{ id: 'att-c', connectionId: 'claude', action: 'build', state: 'executed', nativeEvidence: { model: 'claude-sonnet-5-5' } },
      { id: 'att-rev', connectionId: 'opus', action: 'review', state: 'executed', model: 'claude-opus-5-5' }],
    candidates: [{ version: 1, hash, attemptId: 'att-c', connectionId: 'claude', authorLabel: 'Claude Code', content: 'x' }],
    checkRuns: [{ id: 'run-1', candidateHash: hash, status: 'passed', results: [] }],
    reviews: [{ candidateHash: hash, attemptId: 'att-rev', reviewerLabel: 'Anthropic claude-opus-5-5', verdict: 'pass', countsAsIndependent: true }],
    acceptance: { candidateHash: hash, checkRunId: 'run-1', exception: false } });
  p.show(() => p.ui.result(p.w, claudeView));
  assert.equal(p.text(p.byId('who-built-list')), 'Version 1: Claude Code started by SPIRALMESH, claude-sonnet-5-5, observed from Claude Code\'s own session record.');
  assert.equal(p.text(p.byId('who-independence')), 'Independence: same company as Claude Code, different model.');
});

test('the scope and the limits of a connector card are its own, never the words of the removed Codex plan card', () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS] });
  p.show(() => p.ui.result(p.w, jobView(codexApi)));
  const scope = p.text(p.byId('source-scope'));
  assert.match(scope, /First AI · Codex in your own app \(needs your action\)Backup · OpenAI gpt-6\.2-sol on your key \(automatic\)Reviewer · Anthropic claude-opus-5-5 on your key/);
  assert.match(scope, /The job has 4 hours from your approval; then nothing new starts\. 3 Codex steps, each with a 20-minute lease that renews while Codex saves or checks in\./);
  assert.match(scope, /At most 6 API calls and \$2\.0000 for the calls SPIRALMESH sends, and 1 repair round\. Codex's own use counts against or is billed to its own sign-in, which SPIRALMESH cannot see or cap\./);
  p.show(() => p.ui.limits(p.w, jobView(codexApi)));
  const limits = p.text(p.byId('connector-limits'));
  assert.equal(p.text(p.byId('connector-remaining')), 'Remaining · 2 Codex steps, 0 Claude Code launches, 6 API calls, $2.0000, 239 minutes, 1 repair round');
  assert.match(p.text(p.byId('connector-destinations')), /^Codex in the person's own app · needs the person's action · company OpenAI \(reported by the connection, not observed\)/);
  assert.equal(p.text(p.byId('connector-recovery-state')), 'Recovery ready: the keys this card needs are held.');
  for (const text of [scope, limits]) assert.doesNotMatch(text, /ChatGPT plan|One Codex attempt|SPIRALMESH no longer starts Codex|Codex launches/);
  // A restart emptied a key: the job page takes it again for the same connection.
  p.show(() => p.ui.limits(p.w, jobView(codexApi, { connectorRoute: route({ recoveryReady: false,
    keysNeeded: [{ connectionId: 'opus', label: 'Anthropic claude-opus-5-5 (cloud reviewer)', provider: 'Anthropic' }] }) })));
  assert.match(p.text(p.byId('connector-recovery-state')), /^Recovery not ready: the app no longer holds the Anthropic key/);
  assert.equal(p.byId('connector-key-again-reviewer').attrs.type, 'password');
});

test('a reopened connector draft takes its AIs and numbers from its recorded card', async () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS, CLAUDE] });
  p.show(() => p.ui.project(p.w));
  p.ui.edit(p.w, { id: 'draft-1', revision: 3, recoveryTrial: { ...codexAlone, maxCodexSteps: 5, maxApiCalls: 7, maxApiUsd: 3, deadlineMinutes: 480 },
    allowedConnections: [CODEX, SOL, OPUS], draftSpec: { builder: 'codex', checker: 'opus', backups: ['sol'], project: { files: projectFiles, request: manifest.changes[0].request },
      caps: { maxCalls: 12, maxMinutes: 480, maxRepairRounds: 1, maxCostUsd: 3 } } });
  await settle();
  p.w.render();
  assert.deepEqual(['ais-first-codex', 'ais-backup-none', 'ais-alternate'].map(id => p.byId(id).attrs.checked), [true, true, true]);
  assert.deepEqual(['ais-codex-steps', 'ais-api-calls', 'ais-api-usd'].map(id => p.byId(id).attrs.value), [5, 7, 3]);
  await p.byId('review-project-plan').attrs.onclick();
  const revised = p.posts.find(x => x.route === '/api/jobs/draft-1/revise-draft').body;
  assert.deepEqual([revised.backups, revised.alternates, revised.codexSteps, revised.caps, revised.expectedRevision],
    [[], ['sol'], 5, { maxCalls: 12, maxMinutes: 480, maxRepairRounds: 1, maxCostUsd: 3 }, 3]);
});

// ---------- the texts the page repeats ----------

test('the page repeats the contract\'s texts exactly, and its new connector text is plain', async () => {
  const p = devPage({});
  const texts = p.ui.texts;
  assert.equal(texts.CONNECT_AIS, CONNECT_AIS);
  assert.deepEqual({ ...texts.connectAisTexts }, { cloudWorkersNotReady: CONNECT_AIS_TEXTS.cloudWorkersNotReady, connectorKeysNotReady: CONNECT_AIS_TEXTS.connectorKeysNotReady });
  assert.deepEqual([texts.CONTINUE_IN_CODEX, texts.REPORTED, texts.NOTES_LINE, texts.HELD_DRAFT, { ...texts.NOTE_FROM }],
    [CONTINUE_IN_CODEX, REPORTED, NOTES_LINE, HELD_DRAFT.status, { ...NOTE_FROM }]);
  assert.equal(texts.readSentence(CODE), sentence(CODE, 'read'));
  assert.equal(p.ui.connectorPolicy, CONNECTOR_CARD);
  // The home button and the page title say Connect AIs; no page says Connect providers.
  for (const source of [uiSource, appSource]) assert.equal(source.includes('Connect providers'), false);
  // Every text the connector views draw, element by element: no em or en dash, no word the shipped-text rule forbids, and
  // no text that names Codex calls it automatic.
  const shown = [];
  const own = node => node.children.filter(c => typeof c === 'string').join('');
  const under = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(under)] : [];
  const collect = (page, node = page.root) => { shown.push(...under(node).map(own)); };
  const c = devPage({ conns: [SOL, OPUS, CODEX], connectAis: connectInfo({ codex: { lastHeardAt: '2030-01-01T13:21:00.000Z', clientName: 'x', mismatch: true } }) });
  c.show(() => c.ui.providers(c.w));
  await settle();
  collect(c);
  const q = await projectPage([SOL, OPUS, CODEX]);
  await pick(q, 'ais-first-codex');
  await pick(q, 'ais-backup-none');
  collect(q, q.byId('choose-ais'));
  const r = devPage({ conns: [CODEX, SOL, OPUS] });
  for (const view of [() => r.ui.connectorPanel(r.w, jobView(codexApi)), () => r.ui.limits(r.w, jobView(codexApi)), () => r.ui.result(r.w, jobView(claudeCodex))]) {
    r.show(view);
    collect(r);
  }
  assert.ok(shown.some(t => t.includes('Codex')) && shown.length > 200, String(shown.length));
  for (const text of shown) {
    assert.doesNotMatch(text, /[\u2013\u2014]/, text);
    assert.doesNotMatch(text, /\bfree\b/i, text);
    if (text.includes('Codex')) assert.doesNotMatch(text, /automatic/, text);
  }
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review findings 14, 16, 20 and 28, nit 3: each button of the panel says what it does next, as the card and the engine do it:
// the OpenAI API backup on its row, Codex again while steps remain, else the hold; no new window on the last step; and the API
// continues a repair from the version under repair.
test('the panel names what each button does next: the API backup, Codex again or the hold, and no new window on the last step', async () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS] });
  const effects = view => {
    p.show(() => p.ui.connectorPanel(p.w, view));
    return Object.fromEntries((p.byId('codex-handoffs')?.children ?? []).map(row => [row.children[0].attrs.id, p.text(row.children[1])]));
  };
  const SHUT = 'Ends this step and shuts this Codex window out of the job. ';
  assert.deepEqual(effects(jobView(codexApi)), {
    'codex-stopped': SHUT + 'OpenAI gpt-6.2-sol on your key continues from the saved files.',
    'codex-new-window': SHUT + 'Paste the sentence into a new window.',
    'codex-api-instead': 'Ends this step. OpenAI gpt-6.2-sol on your key continues from the saved files.' });
  const noApi = { ...codexApi, backupLane: 'none', backup: null, apiAlternate: null };
  assert.deepEqual(effects(jobView(noApi, { connectorRoute: route({ backupLane: 'none', apiAlternate: null }) })), {
    'codex-stopped': SHUT + 'The next step is offered to Codex again, which needs your action: paste the sentence into a new Codex window.',
    'codex-new-window': SHUT + 'Paste the sentence into a new window.' });
  // The last step: with the API alternate the hold still offers the API (the lead rule of 2026-12-05); without it, only Stop.
  const last = route({ backupLane: 'none', apiAlternate: 'sol', codexStep: { ...route().codexStep, number: 3, of: 3 } });
  assert.deepEqual(effects(jobView(codexAlone, { connectorRoute: last })), {
    'codex-stopped': SHUT + 'No Codex step is left on this card, so the job holds: from there Let the API backup continue instead hands it to OpenAI gpt-6.2-sol on your key, or you can stop it.',
    'codex-api-instead': 'Ends this step. OpenAI gpt-6.2-sol on your key continues from the saved files.' });
  const lastAlone = route({ backupLane: 'none', apiAlternate: null, codexStep: { ...route().codexStep, number: 3, of: 3 } });
  assert.deepEqual(effects(jobView(noApi, { connectorRoute: lastAlone })), {
    'codex-stopped': SHUT + 'No Codex step is left on this card, so the job holds and you can only stop it.' });
  const repair = route({ codexStep: { ...route().codexStep, number: 2, action: 'fix' } });
  assert.deepEqual(effects(jobView(codexApi, { connectorRoute: repair })), {
    'codex-stopped': SHUT + 'OpenAI gpt-6.2-sol on your key continues from the version under repair; the files this step saved are not used.',
    'codex-new-window': SHUT + 'Paste the sentence into a new window.',
    'codex-api-instead': 'Ends this step. OpenAI gpt-6.2-sol on your key continues from the version under repair; the files this step saved are not used.' });
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi)));
  assert.equal(p.text(p.byId('codex-save-approval')), 'Codex asks you before each file save. Answer it in Codex, or the step\'s 20-minute lease can run out.');
  await p.byId('codex-stopped').attrs.onclick();
  assert.deepEqual(p.toasts.at(-1), ['Recorded: Codex stopped. OpenAI gpt-6.2-sol on your key continues from the saved files.', false]);
});

// Review finding 29: a lease that ran out before the tick reads as ended, with the time it ran out, never as taken.
test('a lease that ran out before the tick reads as ended, with the time it ran out', () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS] });
  const ended = route({ codexStep: { ...route().codexStep, state: 'lease_ended', leaseExpiresAt: '2030-01-01T13:41:00.000Z', takenAt: '2030-01-01T13:21:00.000Z' } });
  p.show(() => p.ui.connectorPanel(p.w, jobView(codexApi, { connectorRoute: ended })));
  const at = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  assert.equal(p.text(p.byId('codex-step-state')), 'Codex\'s lease ran out at ' + at('2030-01-01T13:41:00.000Z') +
    '. SPIRALMESH ends this step within a minute and hands the job on as the card says.');
});

// Review finding 23: a held connector job says why it holds, as the engine recorded it, and when stopping is the only way on.
// At the end of the Codex steps that is so on a card without the API alternate (the lead rule of 2026-12-05).
test('a held connector job says why it holds and when stopping is the only way on', () => {
  const app = appPage({ connections: [CODEX, SOL, OPUS, CLAUDE] });
  const held = (blocked, happening, policy = codexAlone) => app.run('pausedCard(j)', { j: jobView(policy, { status: 'paused', blocked, summary: { happening } }) });
  const ONLY_STOP = 'Retry keeps this hold. You can only stop the job; its saved work and its record are kept.';
  const limit = held({ reason: 'connector_step_limit', role: 'builder', attemptId: 'att-7' }, 'Paused: the Codex steps this card allows are used.',
    { ...codexAlone, apiAlternate: null });
  assert.equal(app.text(app.byId(limit, 'paused-only-stop')), ONLY_STOP);
  assert.equal(app.byId(limit, 'paused-api-instead'), undefined);
  const reported = held({ reason: 'no_independent_reviewer', role: 'checker', detail: 'Codex reported a model from the reviewer\'s company, so this review could not be independent.' },
    'Paused: no independent checker is available.');
  assert.equal(app.text(app.byId(reported, 'paused-detail')), 'Codex reported a model from the reviewer\'s company, so this review could not be independent.');
  assert.equal(app.text(app.byId(reported, 'paused-only-stop')), ONLY_STOP);
  const other = held({ reason: 'NO_KEY', role: 'builder' }, 'Paused: a key is missing.');
  assert.deepEqual([app.byId(other, 'paused-detail'), app.byId(other, 'paused-only-stop')], [undefined, undefined]);
  // Another card keeps its own paused card.
  const cloudHeld = app.run('pausedCard(j)', { j: jobView(cloud, { status: 'paused', blocked: { reason: 'no_independent_reviewer', detail: 'x' }, summary: { happening: 'Paused.' } }) });
  assert.deepEqual([app.byId(cloudHeld, 'paused-detail'), app.byId(cloudHeld, 'paused-only-stop')], [undefined, undefined]);
});

// Review nits 6, 7, 8, 11 and 12: the job page names both keys when the app holds neither, and Connect AIs says what it sends
// and what SPIRALMESH changes in plain words.
test('the job page names both missing keys, and Connect AIs says what it sends and what it changes', async () => {
  const p = devPage({ conns: [CODEX, SOL, OPUS] });
  const keys = [{ connectionId: 'sol', label: SOL.label, provider: 'OpenAI' }, { connectionId: 'opus', label: OPUS.label, provider: 'Anthropic' }];
  p.show(() => p.ui.limits(p.w, jobView(codexApi, { connectorRoute: route({ recoveryReady: false, keysNeeded: keys }) })));
  assert.equal(p.text(p.byId('connector-recovery-state')), 'Recovery not ready: the app no longer holds the OpenAI key and the Anthropic key, for example after it ' +
    'restarted. Type them again here; this job keeps its card and saved work.');
  const c = devPage({ conns: [SOL, OPUS, CODEX], connectAis: connectInfo() });
  c.show(() => c.ui.providers(c.w));
  await settle();
  const text = c.text(c.root);
  assert.match(text, /it sends no request to a provider unless you press Check access\./);
  assert.match(text, /SPIRALMESH never runs Codex and never changes your existing Codex settings/);
  assert.match(text, /SPIRALMESH never opens this Claude Code session for you and never changes your existing Claude Code settings\./);
  assert.doesNotMatch(text, /never runs it and never changes its settings/);
});

// Review finding 13, as the lead rule of 2026-12-05 changed it: wherever the page names the API alternate, it says when the button
// works: while a Codex step waits or runs, and from the hold once the Codex steps are used.
test('the page says when the API alternate can be pressed: while a Codex step waits or runs, or once the Codex steps are used', async () => {
  const q = await projectPage([SOL, OPUS, CODEX]);
  await pick(q, 'ais-first-codex');
  await pick(q, 'ais-backup-none');
  const box = q.all(n => n.tag === 'label' && n.children.some(c => c?.attrs?.id === 'ais-alternate'))[0];
  assert.equal(q.text(box), ' Also allow the OpenAI API on your key, only when I press Let the API backup continue instead while a Codex step waits or runs or once the Codex steps are used');
  q.byId('ais-alternate').attrs.onchange({ target: { checked: true } });
  q.w.render();
  await q.byId('select-ais').attrs.onclick();
  q.w.render();
  assert.match(q.text(q.byId('ais-selected')), /OpenAI gpt-6\.2-sol on your key continues only when you press Let the API backup continue instead, which you can press while a Codex step waits or runs\. Once the Codex steps are used, the job holds: from that hold the same button hands the job to the API, or you can stop the job\./);
  assert.match(q.text(q.byId('ais-selected')), /or you can stop the job\. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex refused never goes to the API\./);
  const c = devPage({ conns: [SOL, OPUS, CODEX], connectAis: connectInfo() });
  c.show(() => c.ui.providers(c.w));
  await settle();
  assert.equal(c.text(c.byId('api-keys-intro')), 'Your OpenAI key runs OpenAI gpt-6.2-sol: the backup, or the alternate that runs only when you press Let the API backup ' +
    'continue instead while a Codex step waits or runs or once the Codex steps are used. Your Anthropic key runs the reviewer, Anthropic claude-opus-5-5.');
});

// The lead rule of 2026-12-05 (the step-limit hand-off): at the end of the Codex steps on a card whose OpenAI API is the
// alternate (rows 2 and 3), the paused card offers the Continue in Codex panel's button, naming the hold it acts on, and Stop;
// Retry keeps the hold. Row 1 (the API is the automatic backup) and a card without the OpenAI API keep "you can only stop".
test('at the step-limit hold on a card with the API alternate, the paused card offers Let the API backup continue instead, naming the hold, and Stop', async () => {
  const app = appPage({ connections: [CODEX, SOL, OPUS, CLAUDE] });
  const limit = (policy, extra = {}) => app.run('pausedCard(j)', { j: jobView(policy, { status: 'paused',
    blocked: { reason: 'connector_step_limit', role: 'builder', attemptId: 'att-9' }, summary: { happening: 'Paused: the Codex steps this card allows are used.' }, ...extra }) });
  for (const policy of [codexAlone, claudeCodex]) {
    const card = limit(policy);
    // The paragraph adds only what the job page's reason does not say (review of 578caf9).
    assert.equal(app.text(app.byId(card, 'paused-api-choice')), 'Retry keeps this hold. If you press Let the API backup continue instead, OpenAI ' +
      'gpt-6.2-sol on your key continues from the saved files.');
    assert.deepEqual(app.buttons(card), ['Let the API backup continue instead', 'Stop this job', 'Retry the same AI']);
    assert.equal(app.byId(card, 'paused-only-stop'), undefined);
  }
  // The button names the hold the person saw; Stop stops the job.
  const card = limit(codexAlone);
  await app.fire(app.byId(card, 'paused-api-instead'), 'click');
  assert.deepEqual(app.posts('/api/jobs/job-1/connector/stop'), [{ attemptId: 'att-9', then: 'api' }]);
  await app.fire(app.byId(card, 'paused-stop'), 'click');
  assert.deepEqual(app.posts('/api/jobs/job-1/stop'), [{ reason: 'stopped by the person' }]);
  // A repair that waits at the hold: the API continues from the version under repair.
  const repair = limit(codexAlone, { next: { role: 'builder', action: 'fix', version: 1 } });
  assert.match(app.text(app.byId(repair, 'paused-api-choice')), /OpenAI gpt-6\.2-sol on your key continues from the version under repair\.$/);
  // Row 1 and a card without the OpenAI API: only Stop.
  for (const policy of [codexApi, { ...codexAlone, apiAlternate: null }]) {
    const only = limit(policy);
    assert.equal(app.text(app.byId(only, 'paused-only-stop')), 'Retry keeps this hold. You can only stop the job; its saved work and its record are kept.');
    assert.deepEqual([app.byId(only, 'paused-api-instead'), app.byId(only, 'paused-stop')], [undefined, undefined]);
  }
});
