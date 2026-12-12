// beta.9 review, finding 5: a Claude Code card made before the sign-in choice (no primarySignIn on the card, as 0.8.8-beta.8
// and earlier made every Claude Code card) keeps exactly the sign-in rule it was approved with, at the Start's check and again
// right before the launch. That rule is beta.8's: a claude.ai login on an individual Claude plan (Pro, Max or Ultra),
// connected directly to Anthropic, with none of the ten sign-in and routing variables beta.8 refused set in the environment
// SPIRALMESH runs in. A setup beta.8 refused stays refused for such a card, with its own code, and the reason tells the person
// to start a new job, whose card offers the sign-in choices. Nothing here runs Claude Code, checks a real sign-in or calls a
// provider: the status output, the client, the settings file and the launch are stand-ins, and every value is synthetic.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as recovery from '../src/source-recovery-service.js';
import { inspectClaude, isClaudePayerBinding } from '../src/native-claude-setup.js';
import { superviseClaude } from '../src/native-claude.js';
import { claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } from '../src/native-claude-contract.js';
import { LOCAL_MODEL_DIGEST } from '../src/adapters/local-project.js';

const CODE = 'CLAUDE_INDIVIDUAL_PLAN_REQUIRED';
// The ten variables 0.8.8-beta.8 refused, in its order, in the environment it checked Claude Code with (its
// src/native-claude-setup.js claudeReadiness).
const beta8Variables = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_GATEWAY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST'];
const rule = 'This job\'s card was approved before the sign-in choice, for Claude Code signed in with a claude.ai login on an individual Claude plan (Pro, Max or Ultra), connected directly to Anthropic, with none of the ten sign-in and routing variables that release refused (docs/SOURCE_RECOVERY.md lists them) set in the Windows environment SPIRALMESH starts with.';
const newCard = 'To use another sign-in, start a new job: its new card lets you choose how Claude Code signs in.';
const reportedDetail = label => rule + ' Claude Code reports ' + label + '. Sign in to Claude Code that way, then start again. ' + newCard;
const variableDetail = name => rule + ' ' + name + ' is set in that environment. Remove it, restart SPIRALMESH and start again. ' + newCard;
const refusal = detail => ({ __status: 409, payload: { error: CODE, detail } });

const login = plan => claudeSignIn('claude_login', 'firstParty', plan);
// The sign-ins beta.8 admitted, and every sign-in a Claude plan check reports that it refused, with the reason's words for it.
const individual = ['pro', 'max', 'ultra'].map(login);
const planKind = [[login('team'), 'a Claude plan (Team)'], [login('enterprise'), 'a Claude plan (Enterprise)'],
  [login(null), 'a Claude plan login that names no plan tier'], [claudeSignIn('setup_token', 'firstParty', 'pro'), 'a Claude plan token from claude setup-token'],
  [claudeSignIn('setup_token', 'firstParty'), 'a Claude plan token from claude setup-token']];
// Sign-ins of another kind, which a Claude plan check refuses as a mismatch and names. beta.10 phase 1: Amazon Bedrock, which no
// real run has gone through, is named so wherever it is named (src/native-claude-contract.js claudeSignInLabel).
const otherKind = [[claudeSignIn('api_key_env', 'firstParty'), 'an Anthropic API key set in ANTHROPIC_API_KEY'],
  [claudeSignIn('spiralmesh_key', 'firstParty'), 'your Anthropic API key in SPIRALMESH'], [claudeSignIn('console_login', 'firstParty'), 'a Claude Console login'],
  [claudeSignIn('key_helper', 'firstParty'), 'an API key helper'], [claudeSignIn('anthropic_profile', 'firstParty'), 'an Anthropic profile'],
  [claudeSignIn('bearer_token', 'firstParty'), 'a bearer token'], [claudeSignIn('third_party', 'bedrock'), 'Amazon Bedrock (not seen in a real run)'],
  [claudeSignIn('third_party', 'mantle'), 'Amazon Bedrock (Mantle, not seen in a real run)'], [claudeSignIn('third_party', 'gateway'), 'a Claude apps gateway']];
const signedIn = signIn => ({ available: true, signedIn: true, signIn });
const mismatch = signIn => ({ available: true, signedIn: false, code: 'CLAUDE_SIGN_IN_MISMATCH', detail: 'synthetic mismatch detail', signIn });

// Recorded card policies: two made before the choice (no primarySignIn), and two made with it.
const earlierLocal = { policy: 'rc-native-local-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider };
const earlierCloud = { ...earlierLocal, policy: 'rc-native-cloud-v1' };
const choiceLocal = { ...earlierLocal, primarySignIn: claudeSignInRule };
const choiceCloud = { ...choiceLocal, policy: 'rc-native-cloud-v1' };

// ---------- the rule ----------

test('the rule of a card made before the sign-in choice admits exactly what beta.8 admitted', () => {
  const check = (...args) => recovery.claudeEarlierCardRefusal(...args);
  for (const card of [earlierLocal, earlierCloud, { ...earlierLocal, primarySignIn: 'chosen_at_creation' }]) {
    const job = { recoveryTrial: card };
    for (const signIn of individual) assert.equal(check(job, signedIn(signIn), {}), null, signIn.plan);
    for (const [signIn, label] of [...planKind, ...otherKind]) {
      assert.deepEqual(check(job, signedIn(signIn), {}), refusal(reportedDetail(label)), label);
      assert.deepEqual(check(job, mismatch(signIn), {}), refusal(reportedDetail(label)), 'mismatch: ' + label);
    }
    // A signed-in check that names no valid sign-in is refused too.
    for (const signIn of [undefined, null, { ...login('pro'), plan: 'starter' }, { ...login('pro'), extra: 1 }, { ...login('pro'), provider: 'bedrock' }])
      assert.deepEqual(check(job, signedIn(signIn), {}), refusal(reportedDetail('no sign-in this card allows')), JSON.stringify(signIn));
    // A check that refused for another cause keeps its own code: the caller reports it.
    for (const code of ['CLAUDE_SIGN_IN_REQUIRED', 'CLAUDE_CLIENT_REQUIRED', 'CLAUDE_LOGIN_EXPIRED', 'CLAUDE_ROUTING_OVERRIDE', 'CLAUDE_SIGN_IN_UNKNOWN'])
      assert.equal(check(job, { available: true, signedIn: false, code, detail: 'synthetic', signIn: null }, {}), null, code);
    assert.equal(check(job, undefined, {}), null);
    // Each variable beta.8 refused, at any value that is not empty and in any case, as Windows reads names; the reason names
    // the variable and never its value. An empty value is not set. The variables alone are checked with no readiness (null),
    // before Claude Code is checked.
    assert.equal(check(job, null, { PATH: 'synthetic' }), null);
    for (const name of beta8Variables) {
      assert.deepEqual(check(job, null, { [name]: 'synthetic-value-0805' }), refusal(variableDetail(name)), name + ' before the check');
      for (const variable of [name, name.toLowerCase()]) {
        const refused = check(job, signedIn(login('pro')), { PATH: 'synthetic', [variable]: 'synthetic-value-0805' });
        assert.deepEqual(refused, refusal(variableDetail(name)), variable);
        assert.equal(JSON.stringify(refused).includes('synthetic-value-0805'), false);
      }
      assert.equal(check(job, signedIn(login('pro')), { [name]: '' }), null, name + ' empty');
    }
    // The environment is read first, in beta.8's order.
    assert.deepEqual(check(job, signedIn(login('team')), { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1', ANTHROPIC_API_KEY: 'synthetic' }),
      refusal(variableDetail('ANTHROPIC_API_KEY')));
    // Other variables were not part of beta.8's rule; a provider they select is refused by the sign-in Claude Code reports.
    assert.equal(check(job, signedIn(login('max')), { ANTHROPIC_PROFILE: 'synthetic', CLAUDE_CODE_USE_MANTLE: '1', AWS_PROFILE: 'synthetic' }), null);
  }
  // Every other card is left to its own rule: a card made with the choice, a card whose primary is not Claude Code, and no card.
  for (const card of [choiceLocal, choiceCloud, { policy: 'rc-native-local-v1', controlledInterruption: false }, undefined])
    assert.equal(check({ recoveryTrial: card }, signedIn(login('team')), { ANTHROPIC_API_KEY: 'synthetic' }), null, JSON.stringify(card));
  assert.equal(check(undefined, signedIn(login('team')), {}), null);
});

// ---------- the Start service ----------

// A card waiting for its Start, with a stand-in engine that records each launch claim as claimNativeTrialStart does, and
// stand-in attempt files that record each preparation.
function waitingCard(t, recoveryTrial) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b9-legacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const example = recovery.rcExample();
  const project = { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request };
  const local = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0', costBound: 'qualified_local',
    pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1', model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST,
      transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
  const job = { project, revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'],
    recoveryTrial: { ...recoveryTrial, primary: 'c', backup: 'b', reviewer: 'r' },
    attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
  const claims = [], prepared = [];
  const engine = { state: { jobs: { j: job }, connections: { l: local, b: { keyHandle: 'backup-handle' }, r: { keyHandle: 'reviewer-handle' } } },
    vault: { has: async () => true }, view: () => ({ cloudRoute: { recoveryReady: true } }),
    terminalTask: () => ({ deadline: Date.now() + 60000 }), clock: Date.now,
    async claimNativeTrialStart(id, attemptId, record) { claims.push(record); job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } }); },
    async receiveFilesystemInterruption() {} };
  const attemptFiles = {
    prepare({ files }, validate) {
      validate?.();
      const directory = fs.mkdtempSync(path.join(root, 'attempt-'));
      prepared.push(directory);
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(directory, ...name.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      return { directory, sealLaunch() {} };
    },
    observeSaved: () => ({ status: 'observed' }),
    async fenceAndCapture({ reconcile }) { await reconcile(); return { status: 'captured' }; } };
  return { root, engine, job, claims, prepared, attemptFiles };
}
const connectors = { leaseHeld: () => false };
const earlierStart = { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, subscriptionOnlyConfirmed: true };
// A stand-in reading of Claude Code's sign-in through the Start's payer binding, as the product's check makes one
// (src/native-claude-setup.js inspectClaude): the binding then holds the sign-in that reading reports, with no credential
// setting and no account or organization named. A launch claim through a binding that no reading bound takes no sign-in.
const bindPayer = (payer, signIn) => payer.admit({ signIn, env: {}, helpers: {}, identity: payer.identify({}) });
// The service with a readiness stand-in that records what it was asked and reports claude, and a client stand-in that
// claims its launch with the sign-in its launch-time check reports (the approved one unless reported names another). The
// readiness stand-in does not read through the Start's payer binding, so the client's launch-time check, which stands in for
// the supervisor's first reading, is the first to read through it, and the binding holds the sign-in the client then claims.
function standIn(w, claude, { environment = {}, reported, checks = [], launches = [], beforeClaim = () => {} } = {}) {
  return recovery.recoveryService({ engine: w.engine, attemptFiles: w.attemptFiles, connectors, environment,
    readiness: async (bounded, options) => { checks.push(options); return { claude, local: { available: true }, docker: { available: true }, review: { available: true } }; },
    interactiveClaude: options => {
      launches.push(options);
      beforeClaim();
      const claimed = reported === undefined ? options.approvedSignIn : reported;
      bindPayer(options.payer, claimed);
      return { started: options.claimLaunch(claimed), stop: async () => {} };
    } });
}

test('a card made before the choice starts as before with an individual Claude plan login: one claim naming it, no acknowledgment', async t => {
  for (const card of [earlierLocal, earlierCloud]) for (const signIn of individual) {
    const w = waitingCard(t, card);
    const checks = [], launches = [];
    const service = standIn(w, signedIn(signIn), { checks, launches });
    assert.deepEqual(await service.start('owner', 'j', earlierStart), { started: true, attemptId: 'a' }, card.policy + ' ' + signIn.plan);
    // Through the Start's one payer binding, which the supervisor gets too (src/native-claude-setup.js claudePayerBinding).
    assert.deepEqual(checks, [{ claudeSignIn: 'plan', apiKey: null, payer: launches[0].payer }], 'Claude Code is checked for a Claude plan, as before');
    assert.equal(isClaudePayerBinding(launches[0].payer), true);
    assert.deepEqual([launches.length, launches[0].signInChoice, launches[0].approvedSignIn, Object.hasOwn(launches[0], 'billingAcknowledged'),
      Object.hasOwn(launches[0], 'apiKey')], [1, 'plan', signIn, false, false]);
    assert.deepEqual(w.claims, [{ signIn }]);
    await service.close();
  }
});

test('at the Start\'s check, a card made before the choice refuses every sign-in beta.8 refused, before anything is prepared or claimed', async t => {
  for (const card of [earlierLocal, earlierCloud])
    for (const [claude, label] of [...planKind.map(([signIn, words]) => [signedIn(signIn), words]), ...otherKind.map(([signIn, words]) => [mismatch(signIn), words])]) {
      const w = waitingCard(t, card);
      const checks = [], launches = [];
      const refused = await standIn(w, claude, { checks, launches }).start('owner', 'j', earlierStart);
      assert.deepEqual(refused, refusal(reportedDetail(label)), card.policy + ': ' + label);
      assert.deepEqual([checks, launches.length, w.claims, w.job.events, w.prepared.length],
        [[{ claudeSignIn: 'plan', apiKey: null, payer: checks[0]?.payer }], 0, [], [], 0], label);
      assert.equal(isClaudePayerBinding(checks[0].payer), true, label);
    }
});

test('a card made before the choice refuses a Start while a variable beta.8 refused is set, before Claude Code is checked, and names the variable and never its value', async t => {
  for (const card of [earlierLocal, earlierCloud]) for (const name of beta8Variables) {
    const w = waitingCard(t, card);
    const checks = [], launches = [];
    const refused = await standIn(w, signedIn(login('pro')), { environment: { [name]: 'synthetic-value-0805' }, checks, launches }).start('owner', 'j', earlierStart);
    assert.deepEqual(refused, refusal(variableDetail(name)), card.policy + ' ' + name);
    assert.equal(JSON.stringify(refused).includes('synthetic-value-0805'), false);
    // As beta.8 did, the variables are read before Claude Code's sign-in is checked.
    assert.deepEqual([checks.length, launches.length, w.claims, w.prepared.length], [0, 0, [], 0], name);
  }
  // An empty value is not set, as beta.8 read it.
  const w = waitingCard(t, earlierLocal);
  const service = standIn(w, signedIn(login('pro')), { environment: { ANTHROPIC_API_KEY: '' } });
  assert.deepEqual(await service.start('owner', 'j', earlierStart), { started: true, attemptId: 'a' });
  await service.close();
});

test('given no environment, the rule and the Start read the one SPIRALMESH runs in, as beta.8 did', async t => {
  const name = 'ANTHROPIC_BASE_URL';
  const before = process.env[name];
  t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  process.env[name] = 'https://gateway.example.invalid';
  assert.deepEqual(recovery.claudeEarlierCardRefusal({ recoveryTrial: earlierLocal }, signedIn(login('pro'))), refusal(variableDetail(name)));
  const w = waitingCard(t, earlierLocal);
  const launches = [];
  const service = recovery.recoveryService({ engine: w.engine, attemptFiles: w.attemptFiles, connectors,
    readiness: async () => ({ claude: signedIn(login('pro')), local: { available: true }, docker: { available: true }, review: { available: true } }),
    interactiveClaude: options => { launches.push(options); return { started: options.claimLaunch(options.approvedSignIn), stop: async () => {} }; } });
  assert.deepEqual(await service.start('owner', 'j', earlierStart), refusal(variableDetail(name)));
  assert.deepEqual([launches.length, w.claims], [0, []]);
});

test('right before the launch, a card made before the choice claims nothing when the reported sign-in or the environment left its rule', async t => {
  for (const [reported, label] of [[login('team'), 'a Claude plan (Team)'], [login('enterprise'), 'a Claude plan (Enterprise)'],
      [login(null), 'a Claude plan login that names no plan tier'], [claudeSignIn('setup_token', 'firstParty', 'max'), 'a Claude plan token from claude setup-token']]) {
    const w = waitingCard(t, earlierCloud);
    const launches = [];
    assert.deepEqual(await standIn(w, signedIn(login('pro')), { reported, launches }).start('owner', 'j', earlierStart), refusal(reportedDetail(label)), label);
    assert.deepEqual([launches.length, w.claims, w.job.events], [1, [], []], label);
    // Nothing was claimed, so the same attempt can start once Claude Code signs in with an individual plan again.
    const again = standIn(w, signedIn(login('pro')));
    assert.deepEqual(await again.start('owner', 'j', earlierStart), { started: true, attemptId: 'a' }, label);
    assert.deepEqual(w.claims, [{ signIn: login('pro') }]);
    await again.close();
  }
  // The environment is read again right before the launch.
  const w = waitingCard(t, earlierLocal);
  const environment = {};
  const refused = await standIn(w, signedIn(login('max')), { environment, beforeClaim: () => { environment.ANTHROPIC_AUTH_TOKEN = 'synthetic-value-0805'; } })
    .start('owner', 'j', earlierStart);
  assert.deepEqual(refused, refusal(variableDetail('ANTHROPIC_AUTH_TOKEN')));
  assert.deepEqual(w.claims, []);
  // A client that reports no sign-in at its launch is held to the one this Start approved, which the Start's own check (here
  // a stand-in reading through the Start's payer binding) bound.
  const unnamed = waitingCard(t, earlierLocal);
  const service = recovery.recoveryService({ engine: unnamed.engine, attemptFiles: unnamed.attemptFiles, connectors, environment: {},
    readiness: async (bounded, options) => {
      bindPayer(options.payer, login('ultra'));
      return { claude: signedIn(login('ultra')), local: { available: true }, docker: { available: true }, review: { available: true } };
    },
    interactiveClaude: options => ({ started: options.claimLaunch(), stop: async () => {} }) });
  assert.deepEqual(await service.start('owner', 'j', earlierStart), { started: true, attemptId: 'a' });
  assert.deepEqual(unnamed.claims, [{}], 'a launch record without a reported sign-in names none, as before');
  await service.close();
});

test('a card made with the choice keeps the new choices: its Claude plan option takes a Team login', async t => {
  for (const card of [choiceLocal, choiceCloud]) {
    const w = waitingCard(t, card);
    const service = standIn(w, signedIn(login('team')));
    assert.deepEqual(await service.start('owner', 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' }),
      { started: true, attemptId: 'a' }, card.policy);
    assert.deepEqual(w.claims, [{ signIn: login('team'), billingAcknowledged: 'plan' }]);
    await service.close();
  }
});

// ---------- through the product's sign-in check and supervisor ----------

// The Start through the product's own sign-in check (src/native-claude-setup.js inspectClaude, with a stand-in status output,
// client and settings file) and Claude Code supervisor (src/native-claude.js superviseClaude, with a stand-in channel and an
// inert launch), with the same environment for the check and the card's rule, as both read SPIRALMESH's own in the app.
// first is what claude auth status reports at the Start's check and launchTime at each launch-time check of the supervisor
// (how many it makes is the supervisor's own rule); the two are counted apart.
const status = (authMethod, extra = {}) => ({ loggedIn: true, apiProvider: 'firstParty', authMethod, ...extra });
// The reason the Start gives when the supervisor finds another sign-in before its launch claim (src/source-recovery-service.js).
const signInChanged = 'Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential settings or key helper commands, than the ' +
  'check at this Start found. Claude Code did not start, and this attempt is still unused. Start again to check the sign-in Claude Code reports now ' +
  'and to confirm how its use is billed.';
async function productStart(t, card, { first, launchTime = first, env = {}, settings = null }) {
  const w = waitingCard(t, card);
  const settingsFile = path.join(w.root, 'claude-user-settings.json');
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const seen = { startChecks: 0, launchChecks: 0, dispatches: [] };
  const inspect = (options, reported, counter) => inspectClaude({ ...options, env, settingsFile, workRoot: w.root, now: () => Date.UTC(2030, 0, 1),
    executable: async () => 'inert-test-client', run: async () => { seen[counter]++; return { code: 0, stdout: JSON.stringify(reported) }; } });
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(w.root, 'claude-config');
  const service = recovery.recoveryService({ engine: w.engine, attemptFiles: w.attemptFiles, connectors, environment: env,
    readiness: async (bounded, options) => ({ claude: (await inspect({ choice: options.claudeSignIn, apiKey: options.apiKey }, first, 'startChecks')).result,
      local: { available: true }, docker: { available: true }, review: { available: true } }),
    interactiveClaude: options => superviseClaude({ ...options, executable: async () => 'inert-test-client', verify: args => inspect(args, launchTime, 'launchChecks'),
      openChannel: async () => ({ assignment: () => ({}), close() {} }),
      launch: ({ env: launchEnv }) => {
        seen.dispatches.push({ withKey: Object.hasOwn(launchEnv, 'ANTHROPIC_API_KEY') });
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }) });
  try {
    let outcome;
    try { outcome = await service.start('owner', 'j', earlierStart); }
    catch (error) { outcome = { thrown: error.message }; }
    return { outcome, ...seen, claims: w.claims };
  } finally {
    await service.close();
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
}

// beta.10 phase 1: a Claude plan token in the env block of Claude Code's user settings is refused on every card, with its own
// code, before any status call, and its value is never read (src/native-claude-setup.js readClaudeSignInSettings).
const planTokenInSettings = { __status: 409, payload: { error: 'CLAUDE_PLAN_TOKEN_IN_SETTINGS', detail: 'Claude Code\'s user settings file (settings.json) ' +
  'sets CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env block. SPIRALMESH does not use a Claude plan token from that file, so it does not start ' +
  'Claude Code while the token is there. Remove it from that file. Then set the token in Windows as a user environment variable and restart SPIRALMESH, ' +
  'or sign in with your Claude account in Claude Code. Then press Recheck setup.' } };

test('through the product\'s check and supervisor, the review\'s formerly refused setups on a card made before the choice dispatch nothing', async t => {
  const pro = status('claude.ai', { subscriptionType: 'pro' });
  // A variable in SPIRALMESH's environment is refused before Claude Code is checked (no status call), as beta.8 did.
  for (const [label, card, scenario, expected, startChecks] of [
    ['Team login', earlierLocal, { first: status('claude.ai', { subscriptionType: 'team' }) }, reportedDetail('a Claude plan (Team)'), 1],
    ['Enterprise login', earlierLocal, { first: status('claude.ai', { subscriptionType: 'enterprise' }) }, reportedDetail('a Claude plan (Enterprise)'), 1],
    ['login that names no plan tier', earlierLocal, { first: status('claude.ai') }, reportedDetail('a Claude plan login that names no plan tier'), 1],
    ['plan token in SPIRALMESH\'s environment', earlierLocal, { first: status('oauth_token'), env: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-plan-token' } },
      variableDetail('CLAUDE_CODE_OAUTH_TOKEN'), 0],
    // beta.10 phase 1: refused unread, before any status call (beta.9 read it, and this card's rule then refused the plan token).
    ['plan token in the env block of Claude Code\'s user settings', earlierLocal, { first: status('oauth_token'),
      settings: { env: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-plan-token' } } }, planTokenInSettings, 0],
    ['individual login beside an API key in SPIRALMESH\'s environment', earlierLocal, { first: pro, env: { ANTHROPIC_API_KEY: 'synthetic-ambient-key' } },
      variableDetail('ANTHROPIC_API_KEY'), 0],
    ['Team login on the cloud card', earlierCloud, { first: status('claude.ai', { subscriptionType: 'team' }) }, reportedDetail('a Claude plan (Team)'), 1],
    ['API key reported for the plan', earlierCloud, { first: status('api_key', { apiKeySource: 'ANTHROPIC_API_KEY' }),
      settings: { env: { ANTHROPIC_API_KEY: 'synthetic-settings-key' } } }, reportedDetail('an Anthropic API key set in ANTHROPIC_API_KEY'), 1],
  ]) {
    const run = await productStart(t, card, scenario);
    assert.deepEqual(run.outcome, typeof expected === 'string' ? refusal(expected) : expected, label);
    assert.deepEqual([run.startChecks, run.launchChecks, run.dispatches, run.claims], [startChecks, 0, [], []], label);
    assert.equal(JSON.stringify(run.outcome).includes('synthetic'), false, label);
  }
});

test('through the product\'s check and supervisor, an individual login dispatches once with no key, and a change to Team before the launch dispatches nothing', async t => {
  for (const card of [earlierLocal, earlierCloud]) {
    const started = await productStart(t, card, { first: status('claude.ai', { subscriptionType: 'pro' }) });
    assert.deepEqual([started.outcome, started.startChecks, started.launchChecks > 0, started.dispatches, started.claims],
      [{ started: true, attemptId: 'a' }, 1, true, [{ withKey: false }], [{ signIn: login('pro') }]], card.policy);
    for (const tier of ['team', 'enterprise']) {
      const changed = await productStart(t, card, { first: status('claude.ai', { subscriptionType: 'max' }), launchTime: status('claude.ai', { subscriptionType: tier }) });
      // The launch-time check ran, and the supervisor, which holds the launch to exactly the sign-in approved at the Start,
      // stopped it before the claim; the Start reports that with its own code, and the attempt is still unused. The card's
      // own rule, which refuses another tier at the claim, is pinned with a stand-in client above.
      assert.deepEqual([changed.startChecks, changed.launchChecks > 0], [1, true], tier);
      assert.deepEqual(changed.outcome, { __status: 409, payload: { error: 'CLAUDE_SIGN_IN_CHANGED', detail: signInChanged } }, tier);
      assert.deepEqual([changed.dispatches, changed.claims], [[], []], tier);
    }
  }
});
