// beta.9 source review, findings 3 and 4 at the Start: a refusal that Claude Code's supervisor makes at its launch reaches
// the person with its own code and reason, as a refusal of the Start's own check does, and the reason says whether the
// attempt is still unused. Before the launch claim nothing is claimed and the same attempt starts again; after it the reason
// says the launch was recorded. Through the product's key supplier, the vault, Forget and a new key, and the real
// supervisor, a key withdrawn while the launch claim is saved never reaches the launcher. Every launcher is inert, every
// status output and key is made up, and no Claude Code, network or provider is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeApiKey, rcExample, recoveryService } from '../src/source-recovery-service.js';
import { inspectClaude } from '../src/native-claude-setup.js';
import { superviseClaude } from '../src/native-claude.js';
import { claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } from '../src/native-claude-contract.js';
import { LOCAL_MODEL_DIGEST } from '../src/adapters/local-project.js';
import { PERSON, setup } from './job_helpers.js';

// The reasons the Start gives for each refusal of the supervisor at its launch: the cause, and what to do while the attempt
// is still unused.
const reasons = {
  CLAUDE_SIGN_IN_CHANGED: ['Right before the launch, Claude Code reported another sign-in, another account or organization, or other credential settings or key helper commands, than the check at this Start found.',
    'Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.'],
  CLAUDE_PAYER_UNVERIFIED: ['Right before the launch, Claude Code no longer named the account and organization that the check at this Start found, so SPIRALMESH could not confirm who pays for its use.',
    'Start again to check the sign-in Claude Code reports now and to confirm how its use is billed.'],
  CLAUDE_SIGN_IN_REQUIRED: ['Right before the launch, Claude Code reported no sign-in that fits your choice.', 'Sign in to Claude Code the way you chose, then start again.'],
  CLAUDE_SIGN_IN_UNCONFIRMED: ['Right before the launch, SPIRALMESH could not read how Claude Code signs in: its status did not arrive in time or in the expected form, or its client, its user settings file or a routing setting changed.',
    'Press Recheck setup to see what Claude Code reports now, then start again.'],
  CLAUDE_LOGIN_EXPIRED: ['Claude Code\'s Claude account login has expired.', 'Sign in again in Claude Code, then start again.'],
  CLAUDE_LOGIN_EXPIRES_DURING_RUN: ['Claude Code\'s Claude account login can end before this run could end: Claude Code says such a login can end at any time in the 3 days before its expiry date, and it could then switch to another sign-in that is billed another way.',
    'Sign in again in Claude Code, then start again.'],
  CLAUDE_KEY_WITHDRAWN: ['The Anthropic API key SPIRALMESH holds for this job\'s reviewer was forgotten or replaced after the check at this Start, so Claude Code did not get it.',
    'Type the key again under Connect AIs if it is missing, then start again.'],
  CLAUDE_KEY_DECLINED: ['Right before the launch, Claude Code\'s own settings showed that it was told not to use this Anthropic API key, so it would use another sign-in saved in it, billed another way.',
    'Turn on Use custom API key for this key in Claude Code, as the setup guide says, then start again.'],
};
const unused = code => ({ __status: 409, payload: { error: code, detail: reasons[code][0] + ' Claude Code did not start, and this attempt is still unused. ' + reasons[code][1] } });
const recorded = code => ({ __status: 409, payload: { error: code,
  detail: reasons[code][0] + ' Claude Code did not start, but its launch on this attempt was already recorded. The job page shows what the job allows next.' } });
const plan = claudeSignIn('claude_login', 'firstParty', 'pro');
// A stand-in check reads Claude Code's sign-in through the Start's payer binding, as the product's check does
// (src/native-claude-setup.js inspectClaude): the binding then holds the sign-in the stand-in reports, with no credential
// setting and no account or organization named. A launch claim through a binding that no reading bound takes no sign-in.
const bindPayer = (payer, signIn) => payer.admit({ signIn, env: {}, helpers: {}, identity: payer.identify({}) });
const local = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0', costBound: 'qualified_local',
  pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1', model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST,
    transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
const choiceCloud = { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
  primarySignIn: claudeSignInRule };
const connectors = { leaseHeld: () => false };
const startWith = choice => ({ attemptId: 'a', expectedRevision: 1, controlledInterruption: false, claudeSignIn: choice, claudeBilling: choice });

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b9-launch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function waitingJob(recoveryTrial) {
  const example = rcExample();
  const project = { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request };
  return { project, revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'], recoveryTrial,
    attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
}
// Stand-in attempt files that write the prepared copy into a temporary folder.
function attemptFilesIn(root) {
  return {
    prepare({ files }, validate) {
      validate?.();
      const directory = fs.mkdtempSync(path.join(root, 'attempt-'));
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(directory, ...name.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      return { directory, sealLaunch() {} };
    },
    observeSaved: () => ({ status: 'observed' }),
    async fenceAndCapture({ reconcile }) { await reconcile(); return { status: 'captured' }; } };
}

// A cloud card made with the sign-in choice, waiting for its Start, with a stand-in engine that records each launch claim as
// claimNativeTrialStart does, and a stand-in client whose behaviour each Start sets: it can claim its launch or not, and
// then stop with a code.
function standInCard(t) {
  const root = temp(t);
  const job = waitingJob({ ...choiceCloud, primary: 'c', backup: 'b', reviewer: 'r' });
  const claims = [];
  const engine = { state: { jobs: { j: job }, connections: { l: local, b: { keyHandle: 'backup-handle' }, r: { keyHandle: 'reviewer-handle' } } },
    vault: { has: async () => true }, view: () => ({ cloudRoute: { recoveryReady: true } }),
    terminalTask: () => ({ deadline: Date.now() + 60000 }), clock: Date.now,
    async claimNativeTrialStart(id, attemptId, record) { claims.push(record); job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } }); },
    async receiveFilesystemInterruption() {} };
  const client = { claim: false, stop: null, launches: 0 };
  const service = recoveryService({ engine, attemptFiles: attemptFilesIn(root), connectors, environment: {},
    readiness: async (bounded, options) => {
      bindPayer(options.payer, plan);
      return { claude: { available: true, signedIn: true, signIn: plan }, local: { available: true }, docker: { available: true }, review: { available: true } };
    },
    interactiveClaude: options => ({ started: (async () => {
      if (client.claim) await options.claimLaunch(options.approvedSignIn);
      if (client.stop) throw Error(client.stop);
      client.launches++;
    })(), stop: async () => {} }) });
  t.after(() => service.close());
  return { job, claims, client, service };
}

test('a supervisor refusal before the launch claim reaches the Start with its own code and reason, and the same attempt starts again', async t => {
  for (const code of Object.keys(reasons)) {
    const card = standInCard(t);
    card.client.stop = code;
    assert.deepEqual(await card.service.start(PERSON, 'j', startWith('plan')), unused(code), code);
    assert.deepEqual([card.claims, card.job.events, card.client.launches], [[], [], 0], code);
    // Nothing was claimed, so once the cause is gone the same attempt starts.
    card.client.stop = null;
    card.client.claim = true;
    assert.deepEqual(await card.service.start(PERSON, 'j', startWith('plan')), { started: true, attemptId: 'a' }, code);
    assert.deepEqual([card.claims.length, card.client.launches], [1, 1], code);
  }
});

test('a supervisor refusal after the launch claim keeps its code, and its reason says the launch was recorded', async t => {
  for (const code of Object.keys(reasons)) {
    const card = standInCard(t);
    Object.assign(card.client, { claim: true, stop: code });
    assert.deepEqual(await card.service.start(PERSON, 'j', startWith('plan')), recorded(code), code);
    assert.deepEqual([card.claims, card.client.launches], [[{ signIn: plan, billingAcknowledged: 'plan' }], 0], code);
  }
});

test('any other failure of the launch is not turned into a refusal', async t => {
  for (const [claim, error] of [[false, 'NATIVE_LAUNCH_ALREADY_CLAIMED'], [true, 'NATIVE_LAUNCH_ALREADY_CLAIMED'], [false, 'claude_sign_in_changed'],
      [false, 'CLAUDE_SIGN_IN_CHANGED: and more'], [false, 'toString']]) {
    const card = standInCard(t);
    Object.assign(card.client, { claim, stop: error });
    await assert.rejects(card.service.start(PERSON, 'j', startWith('plan')), { message: error }, error);
  }
});

// The product's Start with a real engine, vault, key supplier and supervisor: a cloud card with the API key choice, the
// reviewer's synthetic key in the vault, the product's sign-in check behind a made-up status output, and an inert launch
// that records the key class it was handed. change runs inside the launch claim, while it is saved.
const KEY_A = 'synthetic-reviewer-key-A-0123456789', KEY_B = 'synthetic-reviewer-key-B-0123456789';
async function keyStart(t, change) {
  const root = temp(t);
  const { engine } = setup();
  const backup = await engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: 'synthetic-backup-key-0123456789', capabilities: ['build'] });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', key: KEY_A,
    capabilities: ['review'] });
  engine.state.connections.l = local;
  const job = waitingJob({ ...choiceCloud, primary: 'c', backup: backup.id, reviewer: reviewer.id });
  engine.state.jobs.j = job;
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: engine.clock() + 30 * 60 * 1000 });
  engine.receiveFilesystemInterruption = async () => {};
  const seen = { claims: 0, statusCalls: 0, launches: [] };
  engine.claimNativeTrialStart = async (id, attemptId, record) => {
    seen.claims++;
    job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } });
    await change?.(engine, reviewer.id);
  };
  const check = options => inspectClaude({ ...options, env: {}, settingsFile: path.join(root, 'no-settings.json'), workRoot: root,
    executable: async () => 'inert-client.exe',
    run: async () => { seen.statusCalls++; return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty',
      apiKeySource: 'ANTHROPIC_API_KEY' }) }; } });
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'cfg');
  const service = recoveryService({ engine, attemptFiles: attemptFilesIn(root), connectors, environment: {},
    readiness: async (bounded, options) => ({ claude: (await check({ choice: options.claudeSignIn, apiKey: options.apiKey })).result,
      local: { available: true }, docker: { available: true }, review: { available: true } }),
    interactiveClaude: options => superviseClaude({ ...options, executable: async () => 'inert-client.exe', verify: check,
      openChannel: async () => ({ assignment: type => ({ type }), close() {} }),
      launch: ({ env }) => {
        const key = env.ANTHROPIC_API_KEY;
        seen.launches.push(key === undefined ? 'no key' : key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : 'another value');
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }) });
  try {
    seen.outcome = await service.start(PERSON, 'j', startWith('api_key'));
  } finally {
    await service.close();
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  seen.vaultKey = await engine.vault.use(engine.state.connections[reviewer.id].keyHandle);
  return seen;
}

test('through the product\'s vault, key supplier and supervisor, a key forgotten or replaced while the launch claim is saved never reaches the launcher', async t => {
  const control = await keyStart(t);
  assert.deepEqual([control.outcome, control.claims, control.statusCalls, control.launches], [{ started: true, attemptId: 'a' }, 1, 3, ['key A']]);
  const forgotten = await keyStart(t, (engine, id) => engine.forgetKey(PERSON, id));
  assert.deepEqual([forgotten.outcome, forgotten.claims, forgotten.launches, forgotten.vaultKey], [recorded('CLAUDE_KEY_WITHDRAWN'), 1, [], null]);
  const replaced = await keyStart(t, (engine, id) => engine.replaceKey(PERSON, id, KEY_B));
  assert.deepEqual([replaced.outcome, replaced.claims, replaced.launches, replaced.vaultKey], [recorded('CLAUDE_KEY_WITHDRAWN'), 1, [], KEY_B]);
  for (const run of [control, forgotten, replaced]) assert.equal(JSON.stringify(run.outcome).includes('synthetic'), false);
});

// ---------- the beta.9 fix review, through the product's Start ----------

// The product's Start as the server runs it: a real engine, vault, key supplier, sign-in check (behind a made-up status
// output and, when given, a Claude Code user settings file in the test folder) and supervisor, with an inert launch. The
// readiness passes the Start check's environment and helper commands on, as src/server.js customerReadiness does. hooks
// run at points the person's own actions can reach: onStatus(n) inside the n-th status call (the Start's own check is the
// first, the supervisor's two readings follow), onHas inside the Start's vault check after its own check, onClaim inside
// the launch claim. status(n) answers the n-th status call. claudeKey, when given, makes the supplier the Start is handed
// (src/server.js passes the route check's supplier on); readFirst reads it first, as that check does, and beforeStart runs
// after that and before the Start.
async function productStart(t, { choice = 'api_key', status = () => keyReport, settings, config, onStatus, onHas, onClaim, claudeKey, readFirst = false,
    beforeStart } = {}) {
  const root = temp(t);
  const { engine } = setup();
  const backup = await engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: 'synthetic-backup-key-0123456789', capabilities: ['build'] });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', key: KEY_A,
    capabilities: ['review'] });
  engine.state.connections.l = local;
  const job = waitingJob({ ...choiceCloud, primary: 'c', backup: backup.id, reviewer: reviewer.id });
  engine.state.jobs.j = job;
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: engine.clock() + 30 * 60 * 1000 });
  engine.receiveFilesystemInterruption = async () => {};
  const seen = { claims: 0, statusCalls: 0, launches: [], supervised: 0, records: [] };
  const has = engine.vault.has.bind(engine.vault);
  let checked = false;
  engine.vault.has = async handle => {
    const held = await has(handle);
    if (!checked) { checked = true; await onHas?.(engine, reviewer.id); }
    return held;
  };
  engine.claimNativeTrialStart = async (id, attemptId, record) => {
    seen.claims++;
    seen.records.push(record);
    job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } });
    await onClaim?.(engine, reviewer.id);
  };
  const settingsFile = path.join(root, 'claude-user-settings.json');
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  // Claude Code's global config file, beside the settings file the check names.
  if (config) fs.writeFileSync(path.join(root, '.claude.json'), JSON.stringify(config));
  // SPIRALMESH's environment names this test's own folder as the profile folder, so that a sign-in Amazon Web Services bills is
  // stamped from there and never from the real profile (beta.10 phase 1 review round).
  const check = options => inspectClaude({ ...options, env: { USERPROFILE: root }, settingsFile, workRoot: root, executable: async () => 'inert-client.exe',
    run: async () => {
      const call = ++seen.statusCalls;
      await onStatus?.(call, engine, reviewer.id, settingsFile);
      const answer = status(call);
      return answer instanceof Error ? Promise.reject(answer) : { code: 0, stdout: JSON.stringify(answer) };
    } });
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'cfg');
  const service = recoveryService({ engine, attemptFiles: attemptFilesIn(root), connectors, environment: {},
    readiness: async (bounded, options) => {
      const inspected = await check({ choice: options.claudeSignIn, apiKey: options.apiKey });
      return { claude: inspected.result, claudeLaunch: { env: inspected.env, helpers: inspected.helpers }, local: { available: true },
        docker: { available: true }, review: { available: true } };
    },
    interactiveClaude: options => { seen.supervised++; return superviseClaude({ ...options, executable: async () => 'inert-client.exe', verify: check,
      openChannel: async () => ({ assignment: type => ({ type }), close() {} }),
      launch: ({ env }) => {
        const key = env.ANTHROPIC_API_KEY;
        seen.launches.push(key === undefined ? 'no key' : key === KEY_A ? 'key A' : key === KEY_B ? 'key B' : 'another value');
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }); } });
  const supplier = claudeKey?.(engine, reviewer.id);
  if (readFirst) assert.equal(await supplier(), KEY_A);
  await beforeStart?.(engine, reviewer.id);
  try {
    seen.outcome = await service.start(PERSON, 'j', startWith(choice), supplier);
  } finally {
    await service.close();
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  assert.equal(JSON.stringify(seen.outcome).includes('synthetic'), false, 'no key value in the answer');
  return seen;
}
const keyReport = { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' };
const replaceKey = (engine, id) => engine.replaceKey(PERSON, id, KEY_B);
const forgetKey = (engine, id) => engine.forgetKey(PERSON, id);

test('through the product\'s Start, a key forgotten or replaced after the Start\'s own check never reaches Claude Code, and the attempt stays unused', async t => {
  const control = await productStart(t);
  assert.deepEqual([control.outcome, control.claims, control.statusCalls, control.launches], [{ started: true, attemptId: 'a' }, 1, 3, ['key A']]);
  // Inside the Start's own status call, inside its vault check after that check, and inside the supervisor's first status call.
  for (const [label, hooks] of [
      ['replaced during the Start\'s own status call', { onStatus: (call, engine, id) => call === 1 && replaceKey(engine, id) }],
      ['replaced inside the vault check after the Start\'s own check', { onHas: replaceKey }],
      ['forgotten inside the vault check after the Start\'s own check', { onHas: forgetKey }],
      ['replaced during the first launch-time status call', { onStatus: (call, engine, id) => call === 2 && replaceKey(engine, id) }],
      ['forgotten during the first launch-time status call', { onStatus: (call, engine, id) => call === 2 && forgetKey(engine, id) }]]) {
    const seen = await productStart(t, hooks);
    assert.deepEqual([seen.outcome, seen.claims, seen.launches], [unused('CLAUDE_KEY_WITHDRAWN'), 0, []], label);
  }
});

test('the Start reads the key through the supplier of the check before it, so a key typed after that check is refused as withdrawn', async t => {
  const supplier = (engine, id) => claudeApiKey(engine, { recoveryTrial: { reviewer: id } });
  // The route check read the key; a new key was typed before the Start: nothing is checked with it, claimed or launched.
  const replaced = await productStart(t, { claudeKey: supplier, readFirst: true, beforeStart: replaceKey });
  assert.deepEqual([replaced.outcome, replaced.claims, replaced.statusCalls, replaced.supervised, replaced.launches],
    [unused('CLAUDE_KEY_WITHDRAWN'), 0, 0, 0, []]);
  const forgotten = await productStart(t, { claudeKey: supplier, readFirst: true, beforeStart: forgetKey });
  assert.deepEqual([forgotten.outcome, forgotten.claims, forgotten.launches], [unused('CLAUDE_KEY_WITHDRAWN'), 0, []]);
  // The same supplier with nothing changed starts, with the key the route check read.
  const kept = await productStart(t, { claudeKey: supplier, readFirst: true });
  assert.deepEqual([kept.outcome, kept.claims, kept.launches], [{ started: true, attemptId: 'a' }, 1, ['key A']]);
  // A supplier that found no key before the Start keeps that cause.
  const none = await productStart(t, { claudeKey: supplier, beforeStart: forgetKey });
  assert.equal(none.outcome.payload.error, 'CLAUDE_KEY_REQUIRED');
});

test('through the product\'s Start, a credential setting changed after the Start\'s own check stops the launch before its claim', async t => {
  const rewrite = value => (call, engine, id, settingsFile) => { if (call === 1) fs.writeFileSync(settingsFile, JSON.stringify(value)); };
  for (const [label, status, before, after] of [
      ['an API key in Claude Code\'s user settings replaced by another', () => keyReport,
        { env: { ANTHROPIC_API_KEY: 'synthetic-settings-key-A-0123' } }, { env: { ANTHROPIC_API_KEY: 'synthetic-settings-key-B-0123' } }],
      ['another key helper command', () => ({ loggedIn: true, authMethod: 'api_key_helper', apiProvider: 'firstParty' }),
        { apiKeyHelper: 'synthetic helper a' }, { apiKeyHelper: 'synthetic helper b' }]]) {
    const seen = await productStart(t, { choice: 'other', status, settings: before, onStatus: rewrite(after) });
    assert.deepEqual([seen.outcome, seen.claims, seen.launches], [unused('CLAUDE_SIGN_IN_CHANGED'), 0, []], label);
    const control = await productStart(t, { choice: 'other', status, settings: before });
    assert.deepEqual([control.outcome, control.claims, control.launches.length], [{ started: true, attemptId: 'a' }, 1, 1], label);
  }
});

test('through the product\'s Start, a second status call that fails is read again; one that fails twice stops with its own code', async t => {
  const failing = calls => call => calls.includes(call) ? Error('CLAUDE_STATUS_UNREADABLE') : keyReport;
  const once = await productStart(t, { status: failing([3]) });
  assert.deepEqual([once.outcome, once.claims, once.statusCalls, once.launches], [{ started: true, attemptId: 'a' }, 1, 4, ['key A']]);
  const twice = await productStart(t, { status: failing([3, 4]) });
  assert.deepEqual([twice.outcome, twice.claims, twice.statusCalls, twice.launches], [recorded('CLAUDE_SIGN_IN_UNCONFIRMED'), 1, 4, []]);
  // Before the claim, a failed status leaves the attempt unused with the same code.
  const first = await productStart(t, { status: failing([2]) });
  assert.deepEqual([first.outcome, first.claims, first.launches], [unused('CLAUDE_SIGN_IN_UNCONFIRMED'), 0, []]);
});

test('through the product\'s Start, a sign-in this release does not start Claude Code with is refused at the Start\'s check, and nothing is claimed', async t => {
  const ending = KEY_A.trim().slice(-20);
  // beta.10 phase 1: Amazon Bedrock and Mantle, refused here in beta.9, now start (the next test); a Claude plan token in the env
  // block of Claude Code's user settings is refused before any status call, and its value is never read.
  for (const [label, options, code, statusCalls] of [
      ['a Claude plan token in Claude Code\'s user settings', { choice: 'plan', status: () => ({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }),
        settings: { env: { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-plan-token-0123' } } }, 'CLAUDE_PLAN_TOKEN_IN_SETTINGS', 0],
      ['the typed key, which Claude Code was told not to use', { config: { customApiKeyResponses: { approved: [], rejected: [ending] } } }, 'CLAUDE_KEY_DECLINED', 1]]) {
    const seen = await productStart(t, options);
    assert.deepEqual([seen.outcome.__status, seen.outcome.payload?.error, seen.claims, seen.supervised, seen.launches, seen.statusCalls],
      [409, code, 0, 0, [], statusCalls], label);
  }
  // The same key, approved in Claude Code, starts.
  const approved = await productStart(t, { config: { customApiKeyResponses: { approved: [ending], rejected: [] } } });
  assert.deepEqual([approved.outcome, approved.claims, approved.launches], [{ started: true, attemptId: 'a' }, 1, ['key A']]);
});

// beta.10 phase 1: through the product's Start, Claude Code on Amazon Bedrock or its Mantle endpoint starts once with no API key,
// after the Start's own check and the supervisor's two readings, and its launch record names that sign-in.
test('through the product\'s Start, Claude Code on Amazon Bedrock or its Mantle endpoint starts once, and the launch record names that sign-in', async t => {
  for (const provider of ['bedrock', 'mantle']) {
    const seen = await productStart(t, { choice: 'other', status: () => ({ loggedIn: true, authMethod: 'third_party', apiProvider: provider }) });
    assert.deepEqual([seen.outcome, seen.claims, seen.statusCalls, seen.supervised, seen.launches], [{ started: true, attemptId: 'a' }, 1, 3, 1, ['no key']], provider);
    assert.deepEqual(seen.records, [{ signIn: claudeSignIn('third_party', provider), billingAcknowledged: 'other' }], provider);
  }
});
