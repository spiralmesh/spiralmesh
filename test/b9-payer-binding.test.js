// beta.9 recheck (Codex, RMSG-b93c3317): one Start reads Claude Code's sign-in through one payer binding
// (src/native-claude-setup.js claudePayerBinding), from its route check (src/server.js) through the Start's own check, the
// supervisor's two launch-time readings and its launch claim, on both Start routes: the job page's Start, which also reopens a
// waiting Start (POST /api/jobs/:id/native-recovery), and Agree and start (POST /api/jobs/:id/consent). Codex found two ways
// one Start could open Claude Code under another payer than its first check found: a key helper the route check found became
// a saved Console login before the Start's own check, and a Pro account became another person's Pro account, on the same
// tier, while the launch claim was saved. Both now launch nothing, and so does an account that is no longer named; a Claude
// plan, the typed key, a key helper and a Console login that stay as they were each launch once. The real server, Start,
// sign-in check, supervisor, vault, key supplier and launch claim run. Claude Code is a made-up status output behind the real
// check and an inert launcher; the folder preparation, the connector service, the machine checks and the consent itself are
// stand-ins. No process starts, no provider is called, and every key, account and organization is made up. None of them
// reaches an answer, a log line, the job, the saved state, the evidence or a file.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const refused = [];
for (const name of ['exec', 'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync', 'fork'])
  cp[name] = () => { refused.push(name); throw Error('This test starts no process.'); };
syncBuiltinESMExports();

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spiralmesh-b9-payer-')));
const KEY = 'review-only-inert-anthropic-value-a';
const BACKUP_KEY = 'review-only-inert-openai-value';
const payerA = { email: 'payer-a@example.invalid', orgId: '0a0a0a0a-0000-4000-8000-00000000000a', orgName: 'Synthetic Payer A',
  storedLoginOrganizationUuid: '0a0a0a0a-0000-4000-8000-0000000000aa' };
const payerB = { email: 'payer-b@example.invalid', orgId: '0b0b0b0b-0000-4000-8000-00000000000b', orgName: 'Synthetic Payer B',
  storedLoginOrganizationUuid: '0b0b0b0b-0000-4000-8000-0000000000bb' };
const PRIVATE = [...Object.values(payerA), ...Object.values(payerB), KEY, BACKUP_KEY];
// claude auth status as Claude Code reports each sign-in (src/native-claude-setup.js payerFields).
const proLogin = names => ({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro', loginExpiresAt: null, ...names });
const consoleLogin = names => ({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: '/login managed key', ...names });
const keyHelper = { loggedIn: true, authMethod: 'api_key_helper', apiProvider: 'firstParty' };
const typedKey = { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' };
const helperSettings = { apiKeyHelper: 'inert-helper-label' };

// The Start under way: its made-up Claude Code and what the test observes. Starts run one at a time.
let current = null;
function change() {
  current.changed = true;
  if (current.laterSettings === undefined) return;
  if (current.laterSettings === null) fs.rmSync(current.settingsFile, { force: true });
  else fs.writeFileSync(current.settingsFile, JSON.stringify(current.laterSettings));
}
// Every status call goes through the real check (src/native-claude-setup.js inspectClaude). stage names the caller: the
// route check, the Start's own check, or one of the supervisor's launch-time readings.
const src = new URL('../src/', import.meta.url).href;
const setup = await import(new URL('native-claude-setup.js', src).href);
const native = await import(new URL('native-claude.js', src).href);
globalThis.__b9PayerRead = (stage, options) => {
  const s = current;
  return setup.inspectClaude({ ...options, env: {}, settingsFile: s.settingsFile, workRoot: s.root, executable: async () => 'inert-claude',
    run: async (exe, args, { env }) => {
      assert.deepEqual([exe, args], ['inert-claude', ['auth', 'status']]);
      s.stages.push(stage);
      const status = s.changed ? s.later : s.first;
      if (stage === 'route' && s.changeAt === 'route') change();
      s.keys.push(env.ANTHROPIC_API_KEY === undefined ? 'no key' : env.ANTHROPIC_API_KEY === KEY ? 'key' : 'another value');
      return { code: 0, stdout: JSON.stringify(status) };
    } });
};
globalThis.__b9PayerSupervise = options => native.superviseClaude({ ...options, verify: reading => globalThis.__b9PayerRead('launch', reading),
  executable: async () => 'inert-claude', openChannel: async () => ({ assignment: type => ({ type }), close() {} }),
  launch: ({ env }) => {
    current.launches.push(env.ANTHROPIC_API_KEY === undefined ? 'no key' : env.ANTHROPIC_API_KEY === KEY ? 'key' : 'another value');
    return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
  } });
globalThis.__b9PayerMachine = async () => ({ codex: { available: false, detail: 'Stand-in.' }, docker: { available: true, detail: 'Stand-in.' },
  local: { available: true, detail: 'Stand-in.' }, review: { available: true, detail: 'Stand-in.' } });
// The project connector service: no connector holds the attempt, and it writes no file (its owner-only folder would run
// the PowerShell helper this test refuses).
globalThis.__b9PayerConnectors = () => ({ async start() {}, async close() {}, leaseHeld: () => false,
  async handle() { return { status: 404, payload: { error: 'NOT_FOUND' } }; } });
// The prepared copy of each attempt, written into the Start's own folder; nothing else is fenced or captured.
globalThis.__b9PayerAttemptFiles = class {
  constructor(root) { this.root = root; }
  prepare({ files }, validate) {
    validate?.();
    const directory = fs.mkdtempSync(path.join(this.root, 'attempt-'));
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(directory, ...name.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    return { directory, sealLaunch() {} };
  }
  observeSaved() { return { status: 'observed' }; }
  async fenceAndCapture({ reconcile }) { await reconcile(); return { status: 'captured' }; }
};
const wrappers = new Map([
  ['native-claude-setup.js', 'export const claudeReadiness=async options=>(await globalThis.__b9PayerRead("route",options)).result;\n' +
    'export const inspectClaude=options=>globalThis.__b9PayerRead("start",options);'],
  ['native-claude.js', 'export const superviseClaude=globalThis.__b9PayerSupervise;'],
  ['source-recovery-setup.js', 'export const recoveryReadiness=globalThis.__b9PayerMachine;'],
  ['connector-service.js', 'export const createConnectorService=globalThis.__b9PayerConnectors;'],
  ['attempt-files.js', 'export const AttemptFiles=globalThis.__b9PayerAttemptFiles;']].map(([name, body]) => {
  const url = new URL(name, src).href;
  return [url, 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(url) + ';\n' + body)];
}));
registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL?.startsWith(src) && wrappers.has(found.url) ? { url: wrappers.get(found.url), shortCircuit: true } : found;
} });
const { createApp } = await import(new URL('server.js', src).href);
const { MemoryStore } = await import(new URL('store.js', src).href);
const { rcExample, recoveryService } = await import(new URL('source-recovery-service.js', src).href);
const { claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } = await import(new URL('native-claude-contract.js', src).href);
const { LOCAL_MODEL_DIGEST } = await import(new URL('adapters/local-project.js', src).href);

const local = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0', costBound: 'qualified_local',
  pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1', model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST,
    transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
const project = () => { const example = rcExample(); return { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request }; };
const filesHolding = (root, values) => {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (values.some(value => fs.readFileSync(file, 'utf8').includes(value))) found.push(path.relative(root, file));
    }
  };
  walk(root);
  return found;
};

// One Start of a Claude Code card made with the sign-in choice, through route, on card (the cloud or the local card). first
// is what Claude Code reports at first, with settings in its user settings file; at changeAt (right after the route check's
// status call, or inside the launch claim once it is saved) it reports later instead, with laterSettings (null removes the
// file). Returns the answer, the status calls by stage, the claims, the launches and what the job recorded.
async function startOnce(t, { route, card = 'cloud', choice, first, later = first, settings, laterSettings, changeAt = null }) {
  const root = fs.mkdtempSync(path.join(scratch, 'start-'));
  const s = current = { root, settingsFile: path.join(root, 'claude-user-settings.json'), first, later, changeAt, laterSettings, changed: false,
    stages: [], keys: [], claims: 0, launches: [], evidence: [] };
  if (settings) fs.writeFileSync(s.settingsFile, JSON.stringify(settings));
  const logs = [], store = new MemoryStore(), answers = [];
  const app = await createApp({ projectWorkspace: true, dataDir: root, store, workers: {}, log: line => logs.push(line) });
  let job;
  try {
    const { url, launchUrl } = await app.listen(0);
    const origin = new URL(url).origin;
    const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    const call = async (method, route, body) => {
      const response = await fetch(new URL(route, url), { method, headers: { cookie, origin, 'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(body) });
      const text = await response.text();
      answers.push(text);
      return { status: response.status, payload: JSON.parse(text) };
    };
    const backup = (await call('POST', '/api/connections', { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
      label: 'OpenAI gpt-6.2-sol (cloud replacement)', capabilities: ['build'], maxOutputTokens: 16000, timeoutMs: 600000, key: BACKUP_KEY })).payload;
    const reviewer = (await call('POST', '/api/connections', { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
      label: 'Anthropic claude-opus-5-5 (cloud reviewer)', capabilities: ['review'], maxOutputTokens: 16000, timeoutMs: 600000, key: KEY })).payload;
    const { engine } = app;
    engine.state.connections.local = local;
    const recoveryTrial = { policy: card === 'cloud' ? 'rc-native-cloud-v1' : 'rc-native-local-v1', controlledInterruption: false, primary: 'c',
      primaryProvider: claudeProvider, primaryModel: claudeModel, primarySignIn: claudeSignInRule,
      ...(card === 'cloud' ? { backup: backup.id, reviewer: reviewer.id } : {}) };
    const waiting = route === 'native-recovery';
    job = engine.state.jobs.j = { id: 'j', rootId: 'j', project: project(), revision: 1, status: waiting ? 'running' : 'draft', autoContinue: true,
      allowedConnections: card === 'cloud' ? [] : ['local'], recoveryTrial, events: [], ...(waiting ? { inflight: 'a' } : {}),
      attempts: waiting ? [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }] : [] };
    // The consent schedules the Claude Code attempt, as the engine does.
    engine.consent = async () => { job.status = 'running'; job.inflight = 'a'; job.attempts.push({ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }); };
    engine.view = () => ({ id: 'j', cloudRoute: { recoveryReady: true } });
    engine.terminalTask = () => ({ deadline: Date.now() + 30 * 60 * 1000 });
    engine.receiveFilesystemInterruption = async (sid, id, report) => { s.evidence.push(structuredClone({ ...report, reconcileAndCapture: undefined })); };
    // The real launch claim, then whatever changes while it is saved.
    const claim = engine.claimNativeTrialStart.bind(engine);
    engine.claimNativeTrialStart = async (...args) => {
      await claim(...args);
      s.claims++;
      if (changeAt === 'claim') change();
    };
    const acknowledged = { claudeSignIn: choice, claudeBilling: choice };
    s.answer = waiting ? await call('POST', '/api/jobs/j/native-recovery', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, ...acknowledged })
      : await call('POST', '/api/jobs/j/consent', { cardDigest: 'stand-in', expectedRevision: 1, startNative: true, ...acknowledged });
    s.records = job.events.filter(event => event.type === 'trial.native_launch_intent').map(event => event.data);
  } finally {
    await app.close();
    current = null;
  }
  // No account, organization or key reaches an answer, a log line, the job, the saved state, the evidence or a file.
  for (const [where, text] of [['answers', answers.join('\n')], ['log', logs.join('\n')], ['job', JSON.stringify(job)],
      ['saved state', JSON.stringify(store.data)], ['evidence', JSON.stringify(s.evidence)]])
    assert.deepEqual(PRIVATE.filter(value => text.includes(value)), [], where);
  assert.deepEqual(filesHolding(root, PRIVATE), [], 'files');
  assert.deepEqual(refused, [], 'no process was started');
  return s;
}

const routes = ['native-recovery', 'consent'];
const started = route => route === 'native-recovery' ? { status: 200, payload: { started: true, attemptId: 'a' } }
  : { status: 200, payload: { id: 'j', cloudRoute: { recoveryReady: true } } };
// The reasons of src/native-claude-setup.js (the Start's own check) and src/source-recovery-service.js (after the claim).
const changedAtCheck = 'Since the first check at this Start, Claude Code reports another sign-in, another account or organization, or other ' +
  'credential settings or key helper commands, so someone else could pay for its use. Start again to check the sign-in Claude Code reports now and ' +
  'to confirm how its use is billed.';
const unverifiedAtCheck = 'The first check at this Start read which account and organization Claude Code signs in with, and a later check no ' +
  'longer names them, so SPIRALMESH cannot confirm who pays for Claude Code\'s use. Start again to check the sign-in Claude Code reports now and to ' +
  'confirm how its use is billed.';
const recordedTail = ' Claude Code did not start, but its launch on this attempt was already recorded. The job page shows what the job allows next.';
const changedAfterClaim = 'Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential ' +
  'settings or key helper commands, than the check at this Start found.' + recordedTail;
const unverifiedAfterClaim = 'Right before the launch, Claude Code no longer named the account and organization that the check at this Start found, ' +
  'so SPIRALMESH could not confirm who pays for its use.' + recordedTail;
const refusal = (error, detail) => ({ status: 409, payload: { error, detail } });
const allStages = ['route', 'start', 'launch', 'launch'];

test('Codex\'s first case on both routes: a key helper the route check found that turns into a saved Console login before the Start\'s own check launches nothing', async t => {
  for (const route of routes) for (const card of ['local', 'cloud']) {
    const label = route + ' on the ' + card + ' card';
    const s = await startOnce(t, { route, card, choice: 'other', first: keyHelper, settings: helperSettings, later: consoleLogin(payerA),
      laterSettings: null, changeAt: 'route' });
    assert.deepEqual(s.answer, refusal('CLAUDE_SIGN_IN_CHANGED', changedAtCheck), label);
    assert.deepEqual([s.stages, s.claims, s.launches, s.records], [['route', 'start'], 0, [], []], label);
    // The control: the same helper throughout launches once, and its launch record names it.
    const kept = await startOnce(t, { route, card, choice: 'other', first: keyHelper, settings: helperSettings });
    assert.deepEqual([kept.answer, kept.stages, kept.claims, kept.launches], [started(route), allStages, 1, ['no key']], label);
    assert.deepEqual(kept.records, [{ attemptId: 'a', signIn: claudeSignIn('key_helper', 'firstParty'), billingAcknowledged: 'other' }], label);
  }
});

test('Codex\'s second case on both routes: another person\'s Pro account, on the same tier, while the launch claim is saved launches nothing', async t => {
  for (const route of routes) for (const card of ['local', 'cloud']) {
    const label = route + ' on the ' + card + ' card';
    const s = await startOnce(t, { route, card, choice: 'plan', first: proLogin(payerA), later: proLogin(payerB), changeAt: 'claim' });
    assert.deepEqual(s.answer, refusal('CLAUDE_SIGN_IN_CHANGED', changedAfterClaim), label);
    // The claim was saved with the sign-in the first readings reported; the reading after it stopped the launch.
    assert.deepEqual([s.stages, s.claims, s.launches], [allStages, 1, []], label);
    assert.deepEqual(s.records, [{ attemptId: 'a', signIn: claudeSignIn('claude_login', 'firstParty', 'pro'), billingAcknowledged: 'plan' }], label);
    // The control: the same account throughout launches once, with no key.
    const kept = await startOnce(t, { route, card, choice: 'plan', first: proLogin(payerA) });
    assert.deepEqual([kept.answer, kept.stages, kept.claims, kept.launches], [started(route), allStages, 1, ['no key']], label);
  }
});

test('on both routes, another account after the route check, or an account no longer named before or after the claim, launches nothing', async t => {
  for (const route of routes) {
    for (const [label, scenario, answer, stages, claims] of [
        ['another Pro account right after the route check', { choice: 'plan', first: proLogin(payerA), later: proLogin(payerB), changeAt: 'route' },
          refusal('CLAUDE_SIGN_IN_CHANGED', changedAtCheck), ['route', 'start'], 0],
        ['another account behind a saved Console login while the claim is saved', { choice: 'other', first: consoleLogin(payerA), later: consoleLogin(payerB),
          changeAt: 'claim' }, refusal('CLAUDE_SIGN_IN_CHANGED', changedAfterClaim), allStages, 1],
        ['a Pro login that no longer names its account right after the route check', { choice: 'plan', first: proLogin(payerA), later: proLogin({}),
          changeAt: 'route' }, refusal('CLAUDE_PAYER_UNVERIFIED', unverifiedAtCheck), ['route', 'start'], 0],
        ['a Pro login that no longer names its account while the claim is saved', { choice: 'plan', first: proLogin(payerA),
          later: proLogin({ email: null, orgId: null, orgName: null }), changeAt: 'claim' }, refusal('CLAUDE_PAYER_UNVERIFIED', unverifiedAfterClaim), allStages, 1]]) {
      const s = await startOnce(t, { route, ...scenario });
      assert.deepEqual([s.answer, s.stages, s.claims, s.launches], [answer, stages, claims, []], route + ': ' + label);
    }
  }
});

test('on both routes, a Claude plan, the typed key, a key helper and a Console login that stay as they were each launch once', async t => {
  for (const route of routes) {
    for (const [label, scenario, signIn, key, cards] of [
        ['a Claude plan', { choice: 'plan', first: proLogin(payerA) }, claudeSignIn('claude_login', 'firstParty', 'pro'), 'no key', ['local', 'cloud']],
        ['the Anthropic key typed into SPIRALMESH', { choice: 'api_key', first: typedKey }, claudeSignIn('spiralmesh_key', 'firstParty'), 'key', ['cloud']],
        ['a key helper', { choice: 'other', first: keyHelper, settings: helperSettings }, claudeSignIn('key_helper', 'firstParty'), 'no key', ['local', 'cloud']],
        ['a saved Console login', { choice: 'other', first: consoleLogin(payerA) }, claudeSignIn('console_login', 'firstParty'), 'no key', ['local', 'cloud']]]) {
      for (const card of cards) {
        const s = await startOnce(t, { route, card, ...scenario });
        const where = route + ' on the ' + card + ' card: ' + label;
        assert.deepEqual([s.answer, s.stages, s.claims, s.launches], [started(route), allStages, 1, [key]], where);
        assert.deepEqual(s.records, [{ attemptId: 'a', signIn, billingAcknowledged: scenario.choice }], where);
        // Every check of the Start read the typed key, and only for that choice.
        assert.deepEqual(s.keys, allStages.map(() => key), where);
      }
    }
  }
});

// The launch claim takes only the sign-in record the Start's payer binding holds. The product's supervisor claims what its
// first reading reported, through the same binding; a client that claimed anything else is stopped before the claim.
test('the launch claim takes only the sign-in the Start\'s payer binding holds', async () => {
  const root = fs.mkdtempSync(path.join(scratch, 'claim-'));
  const job = { project: project(), revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'], events: [],
    recoveryTrial: { policy: 'rc-native-local-v1', controlledInterruption: false, primary: 'c', primaryProvider: claudeProvider, primaryModel: claudeModel,
      primarySignIn: claudeSignInRule }, attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }] };
  const claims = [], launches = [];
  const engine = { state: { jobs: { j: job }, connections: { l: local } }, view: () => ({}), terminalTask: () => ({ deadline: Date.now() + 60000 }),
    clock: Date.now, async claimNativeTrialStart(id, attemptId, record) { claims.push(record); }, async receiveFilesystemInterruption() {} };
  // The Start's own check, through the real check and the binding the Start hands it: a Pro login.
  const readiness = async (bounded, options) => {
    const inspected = await setup.inspectClaude({ choice: options.claudeSignIn, apiKey: options.apiKey, payer: options.payer, env: {}, workRoot: root,
      settingsFile: path.join(root, 'no-settings.json'), executable: async () => 'inert-claude',
      run: async () => ({ code: 0, stdout: JSON.stringify(proLogin(payerA)) }) });
    return { claude: inspected.result, local: { available: true }, docker: { available: true }, review: { available: true } };
  };
  const unusedChanged = 'Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential settings ' +
    'or key helper commands, than the check at this Start found. Claude Code did not start, and this attempt is still unused. Start again to check the ' +
    'sign-in Claude Code reports now and to confirm how its use is billed.';
  for (const [label, claimed, outcome] of [
      ['another plan tier than the check found', claudeSignIn('claude_login', 'firstParty', 'max'), { __status: 409, payload: { error: 'CLAUDE_SIGN_IN_CHANGED', detail: unusedChanged } }],
      ['a plan token in place of the login', claudeSignIn('setup_token', 'firstParty', 'pro'), { __status: 409, payload: { error: 'CLAUDE_SIGN_IN_CHANGED', detail: unusedChanged } }],
      ['the sign-in the check found', claudeSignIn('claude_login', 'firstParty', 'pro'), { started: true, attemptId: 'a' }]]) {
    const service = recoveryService({ engine, attemptFiles: new globalThis.__b9PayerAttemptFiles(root), connectors: { leaseHeld: () => false },
      environment: {}, readiness, interactiveClaude: options => ({ started: (async () => { await options.claimLaunch(claimed); launches.push(label); })(),
        stop: async () => {} }) });
    assert.deepEqual(await service.start('owner', 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' }),
      outcome, label);
    await service.close();
  }
  assert.deepEqual([claims, launches], [[{ signIn: claudeSignIn('claude_login', 'firstParty', 'pro'), billingAcknowledged: 'plan' }], ['the sign-in the check found']]);
});

// The binding fails closed. One that no reading has bound holds no sign-in at all, whatever the claim names; once a reading
// binds it, it holds that reading's sign-in record and no other.
test('a payer binding that no reading has bound holds no sign-in, and a bound one holds only the sign-in it bound', () => {
  const pro = claudeSignIn('claude_login', 'firstParty', 'pro');
  const others = [claudeSignIn('claude_login', 'firstParty', 'max'), claudeSignIn('setup_token', 'firstParty', 'pro'), claudeSignIn('key_helper', 'firstParty'),
    claudeSignIn('console_login', 'firstParty'), undefined, null];
  const payer = setup.claudePayerBinding();
  for (const signIn of [pro, ...others]) assert.equal(payer.holds(signIn), false, 'unbound: ' + JSON.stringify(signIn));
  assert.equal(payer.admit({ signIn: pro, env: {}, helpers: {}, identity: payer.identify({}) }), null, 'the first reading binds');
  assert.equal(payer.holds(pro), true);
  for (const signIn of others) assert.equal(payer.holds(signIn), false, 'bound: ' + JSON.stringify(signIn));
});

// So the launch claim fails closed: a Start whose checks never read Claude Code's sign-in through its payer binding has no
// payer bound, and its launch claim takes no sign-in, not even the one its own check approved. Here the Start's own check is
// a stand-in that reports a Pro login and skips the binding the Start hands it; the control reads the same login through
// that binding and launches once.
test('a launch claim through a payer binding that no reading bound claims and launches nothing, and the attempt stays unused', async () => {
  const pro = claudeSignIn('claude_login', 'firstParty', 'pro');
  const unusedChanged = 'Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential settings ' +
    'or key helper commands, than the check at this Start found. Claude Code did not start, and this attempt is still unused. Start again to check the ' +
    'sign-in Claude Code reports now and to confirm how its use is billed.';
  for (const [label, binds, outcome, claimed] of [
      ['a check that skips the binding', false, { __status: 409, payload: { error: 'CLAUDE_SIGN_IN_CHANGED', detail: unusedChanged } }, []],
      ['the control: the same check through the binding', true, { started: true, attemptId: 'a' }, [{ signIn: pro, billingAcknowledged: 'plan' }]]]) {
    const root = fs.mkdtempSync(path.join(scratch, 'unbound-'));
    const job = { project: project(), revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'], events: [],
      recoveryTrial: { policy: 'rc-native-local-v1', controlledInterruption: false, primary: 'c', primaryProvider: claudeProvider, primaryModel: claudeModel,
        primarySignIn: claudeSignInRule }, attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }] };
    const claims = [], launches = [], handed = [];
    const engine = { state: { jobs: { j: job }, connections: { l: local } }, view: () => ({}), terminalTask: () => ({ deadline: Date.now() + 60000 }),
      clock: Date.now, async claimNativeTrialStart(id, attemptId, record) { claims.push(record); }, async receiveFilesystemInterruption() {} };
    const readiness = async (bounded, options) => {
      handed.push(setup.isClaudePayerBinding(options.payer));
      if (binds) assert.equal(options.payer.admit({ signIn: pro, env: {}, helpers: {}, identity: options.payer.identify({}) }), null);
      return { claude: { available: true, signedIn: true, signIn: pro }, local: { available: true }, docker: { available: true }, review: { available: true } };
    };
    const service = recoveryService({ engine, attemptFiles: new globalThis.__b9PayerAttemptFiles(root), connectors: { leaseHeld: () => false },
      environment: {}, readiness, interactiveClaude: options => ({ started: (async () => { await options.claimLaunch(options.approvedSignIn); launches.push(label); })(),
        stop: async () => {} }) });
    assert.deepEqual(await service.start('owner', 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' }),
      outcome, label);
    await service.close();
    assert.deepEqual([handed, claims, launches], [[true], claimed, binds ? [label] : []], label);
  }
});

test('the supervisor takes only a payer binding that claudePayerBinding made', () => {
  const options = { directory: scratch, saveDirectory: scratch, project: project(), editableFiles: [], maxRuntimeMs: 1000,
    approvedSignIn: claudeSignIn('claude_login', 'firstParty', 'pro'), signInChoice: 'plan', assertAuthority() { throw Error('AUTHORITY_CHECKED'); } };
  for (const forged of [{}, { identify() { return []; }, admit() { return null; }, holds() { return true; } }, 'payer'])
    assert.throws(() => native.superviseClaude({ ...options, payer: forged }), { message: 'NATIVE_SCOPE' }, JSON.stringify(forged));
  // A real binding passes, and the supervisor goes on to check the owner's authority.
  assert.throws(() => native.superviseClaude({ ...options, payer: setup.claudePayerBinding() }), { message: 'AUTHORITY_CHECKED' });
});

after(() => fs.rmSync(scratch, { recursive: true, force: true }));
