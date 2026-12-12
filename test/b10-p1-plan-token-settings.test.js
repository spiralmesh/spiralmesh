// beta.10 phase 1, item 2: SPIRALMESH never uses a Claude plan token's value from Claude Code's user settings file. Claude
// Code's session runs with --restricted, which ignores that file, so beta.9 read a CLAUDE_CODE_OAUTH_TOKEN in its env block and
// put it in the session's environment. Now that one placement is refused with CLAUDE_PLAN_TOKEN_IN_SETTINGS and a plain
// message (set the token in Windows, or sign in with your Claude account in Claude Code), before any status call. A canary
// value in the settings fixture must never appear in any status call or launch environment, result, error, output or file.
// Through the product's own check, supervisor and Start, with a made-up status output, a stand-in client and an inert launch:
// no Claude Code, network or provider is used, and every value is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rcExample, recoveryService } from '../src/source-recovery-service.js';
import { claudeReadinessCodes, inspectClaude, readClaudeSignInSettings } from '../src/native-claude-setup.js';
import { superviseClaude } from '../src/native-claude.js';
import { claudeModel, claudeProvider, claudeSignIn, claudeSignInRule } from '../src/native-claude-contract.js';
import { LOCAL_MODEL_DIGEST } from '../src/adapters/local-project.js';
import { PERSON, setup } from './job_helpers.js';

const CANARY = 'canary-b10p1-plan-token-5d0c71e9a4f2';
const WINDOWS_TOKEN = 'synthetic-windows-plan-token-0123456789';
const CODE = 'CLAUDE_PLAN_TOKEN_IN_SETTINGS';
const DETAIL = 'Claude Code\'s user settings file (settings.json) sets CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env block. SPIRALMESH does ' +
  'not use a Claude plan token from that file, so it does not start Claude Code while the token is there. Remove it from that file. Then set the token ' +
  'in Windows as a user environment variable and restart SPIRALMESH, or sign in with your Claude account in Claude Code. Then press Recheck setup.';
// The reasons the Start gives when a launch-time reading finds the token there (src/source-recovery-service.js launchStops):
// the same code, with a plain message, before or after the launch claim.
const late = 'Right before the launch, Claude Code\'s user settings file (settings.json) set CLAUDE_CODE_OAUTH_TOKEN, a Claude plan token, in its env ' +
  'block. SPIRALMESH does not use a Claude plan token from that file.';
const unused = { __status: 409, payload: { error: CODE, detail: late + ' Claude Code did not start, and this attempt is still unused. Remove it from ' +
  'that file. Then set the token in Windows as a user environment variable and restart SPIRALMESH, or sign in with your Claude account in Claude Code. ' +
  'Then start again.' } };
const recorded = { __status: 409, payload: { error: CODE, detail: late + ' Claude Code did not start, but its launch on this attempt was already ' +
  'recorded. The job page shows what the job allows next.' } };
const tokenStatus = { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' };

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b10p1-token-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// No file under root may hold the canary, except the settings fixture itself: the fixture is the one place it is put.
function filesWithCanary(root, fixture) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full !== fixture && fs.readFileSync(full).includes(CANARY)) found.push(path.relative(root, full));
    }
  };
  walk(root);
  return found;
}
// Everything the process writes to its standard output and error, and every console call, while fn runs.
async function capturedOutput(fn) {
  const text = [];
  const saved = { out: process.stdout.write, err: process.stderr.write, console: { ...console } };
  process.stdout.write = function (chunk, ...rest) { text.push(String(chunk)); return saved.out.call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { text.push(String(chunk)); return saved.err.call(this, chunk, ...rest); };
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
    console[name] = (...args) => { text.push(args.map(String).join(' ')); };
  try { return { value: await fn(), output: text.join('\n') }; }
  finally {
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
    Object.assign(console, saved.console);
  }
}

test('the settings reader refuses a Claude plan token by its name alone, and its error carries no value', t => {
  const dir = temp(t);
  const file = path.join(dir, 'settings.json');
  for (const env of [{ CLAUDE_CODE_OAUTH_TOKEN: CANARY }, { claude_code_oauth_token: CANARY }, { AWS_PROFILE: 'synthetic', Claude_Code_OAuth_Token: CANARY },
      { CLAUDE_CODE_OAUTH_TOKEN: { nested: CANARY } }, { CLAUDE_CODE_OAUTH_TOKEN: '' }]) {
    fs.writeFileSync(file, JSON.stringify({ apiKeyHelper: 'synthetic helper', env }));
    let thrown;
    try { readClaudeSignInSettings(file); } catch (error) { thrown = error; }
    assert.equal(thrown?.message, CODE, JSON.stringify(Object.keys(env)));
    assert.equal(String(thrown.stack).includes(CANARY), false);
  }
  // A name that only contains it is another variable, left to Claude Code.
  fs.writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN_FILE: 'synthetic', X_CLAUDE_CODE_OAUTH_TOKEN: 'synthetic' } }));
  assert.deepEqual(readClaudeSignInSettings(file), { helpers: {}, env: {}, routing: new Map() });
  assert.equal(claudeReadinessCodes.includes(CODE), true);
  assert.equal(claudeReadinessCodes.includes('CLAUDE_PROVIDER_UNVERIFIED'), false);
});

test('the readiness check refuses the placement before any status call, and the canary reaches no result or environment', async t => {
  const root = temp(t);
  const fixture = path.join(root, 'fixture', 'settings.json');
  fs.mkdirSync(path.dirname(fixture));
  fs.writeFileSync(fixture, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: CANARY } }));
  for (const choice of [null, 'plan', 'other', 'api_key']) for (const env of [{}, { CLAUDE_CODE_OAUTH_TOKEN: WINDOWS_TOKEN }]) {
    const runs = [];
    const { value: inspected, output } = await capturedOutput(() => inspectClaude({ choice, env, settingsFile: fixture, workRoot: root,
      apiKey: async () => 'synthetic-typed-key-0123456789', executable: async () => 'inert-client.exe',
      run: async (exe, args, options) => { runs.push(options); return { code: 0, stdout: JSON.stringify(tokenStatus) }; } }));
    assert.deepEqual([inspected.result.code, inspected.result.detail, inspected.result.signedIn, inspected.result.signIn, runs.length, inspected.env],
      [CODE, DETAIL, false, null, 0, undefined], String(choice));
    assert.equal(JSON.stringify(inspected).includes(CANARY), false);
    assert.equal(output.includes(CANARY), false);
  }
  assert.deepEqual(filesWithCanary(root, fixture), []);
});

// The product's Start as the server runs it: a real engine and vault, the product's sign-in check (behind a made-up status
// output and the settings fixture), the real supervisor and an inert launch that records the environment it is handed. env is
// SPIRALMESH's own environment. onStatus(n) runs inside the n-th status call and onClaim inside the launch claim.
async function productStart(t, { env = {}, settings, onStatus, onClaim } = {}) {
  const root = temp(t);
  const fixture = path.join(root, 'fixture', 'settings.json');
  fs.mkdirSync(path.dirname(fixture));
  if (settings) fs.writeFileSync(fixture, JSON.stringify(settings));
  const { engine } = setup();
  const backup = await engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: 'synthetic-backup-key-0123456789', capabilities: ['build'] });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    key: 'synthetic-reviewer-key-0123456789', capabilities: ['review'] });
  engine.state.connections.l = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0',
    costBound: 'qualified_local', pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1',
      model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST, transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
  const example = rcExample();
  const job = { project: { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request }, revision: 1, inflight: 'a',
    autoContinue: true, allowedConnections: ['l'], attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [],
    recoveryTrial: { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
      primarySignIn: claudeSignInRule, primary: 'c', backup: backup.id, reviewer: reviewer.id } };
  engine.state.jobs.j = job;
  engine.view = () => ({ cloudRoute: { recoveryReady: true } });
  engine.terminalTask = () => ({ deadline: engine.clock() + 30 * 60 * 1000 });
  engine.receiveFilesystemInterruption = async () => {};
  const seen = { statusCalls: 0, statusEnvs: [], records: [], launches: [] };
  engine.claimNativeTrialStart = async (id, attemptId, record) => {
    seen.records.push(record);
    job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } });
    await onClaim?.(fixture);
  };
  const check = options => inspectClaude({ ...options, env, settingsFile: fixture, workRoot: root, executable: async () => 'inert-client.exe',
    run: async (exe, args, runOptions) => {
      const call = ++seen.statusCalls;
      seen.statusEnvs.push({ ...runOptions.env });
      await onStatus?.(call, fixture);
      return { code: 0, stdout: JSON.stringify(tokenStatus) };
    } });
  const attemptFiles = {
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
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'cfg');
  const service = recoveryService({ engine, attemptFiles, connectors: { leaseHeld: () => false }, environment: env,
    readiness: async (bounded, options) => {
      const inspected = await check({ choice: options.claudeSignIn, apiKey: options.apiKey, payer: options.payer });
      return { claude: inspected.result, claudeLaunch: { env: inspected.env, helpers: inspected.helpers }, local: { available: true },
        docker: { available: true }, review: { available: true } };
    },
    interactiveClaude: options => superviseClaude({ ...options, executable: async () => 'inert-client.exe', verify: check,
      openChannel: async () => ({ assignment: type => ({ type }), close() {} }),
      launch: ({ env: launchEnv }) => {
        seen.launches.push({ ...launchEnv });
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }) });
  try {
    const { value, output } = await capturedOutput(() => service.start(PERSON, 'j', { attemptId: 'a', expectedRevision: 1, controlledInterruption: false,
      claudeSignIn: 'plan', claudeBilling: 'plan' }));
    seen.outcome = value;
    seen.output = output;
  } finally {
    await service.close();
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configDir;
  }
  // The canary is in no answer, status call or launch environment, launch record, output or file but the fixture.
  for (const [where, value] of [['the answer', seen.outcome], ['a status call environment', seen.statusEnvs], ['a launch environment', seen.launches],
      ['a launch record', seen.records], ['the job', job], ['the output', seen.output]])
    assert.equal(JSON.stringify(value).includes(CANARY), false, where);
  assert.deepEqual(filesWithCanary(root, fixture), [], 'files');
  return seen;
}
const withCanary = { env: { AWS_PROFILE: 'synthetic', CLAUDE_CODE_OAUTH_TOKEN: CANARY } };
const addCanary = fixture => fs.writeFileSync(fixture, JSON.stringify(withCanary));

test('through the product\'s Start, a Claude plan token in Claude Code\'s user settings is refused before any status call, claim or launch', async t => {
  for (const env of [{}, { CLAUDE_CODE_OAUTH_TOKEN: WINDOWS_TOKEN }]) {
    const seen = await productStart(t, { env, settings: withCanary });
    assert.deepEqual([seen.outcome, seen.statusCalls, seen.records, seen.launches], [{ __status: 409, payload: { error: CODE, detail: DETAIL } }, 0, [], []],
      JSON.stringify(Object.keys(env)));
  }
});

test('through the product\'s Start, a plan token put in the settings after the Start\'s own check stops the launch with its own code, unread, before or after its claim', async t => {
  // Put there during the Start's own status call: the first launch-time reading stops before its status call.
  const before = await productStart(t, { env: { CLAUDE_CODE_OAUTH_TOKEN: WINDOWS_TOKEN }, settings: { env: { AWS_PROFILE: 'synthetic' } },
    onStatus: (call, fixture) => { if (call === 1) addCanary(fixture); } });
  assert.deepEqual([before.outcome, before.statusCalls, before.records, before.launches], [unused, 1, [], []]);
  // Put there while the launch claim is saved: the reading right before the launch stops before its status call.
  const after = await productStart(t, { env: { CLAUDE_CODE_OAUTH_TOKEN: WINDOWS_TOKEN }, settings: { env: { AWS_PROFILE: 'synthetic' } }, onClaim: addCanary });
  assert.deepEqual([after.outcome, after.statusCalls, after.records.length, after.launches], [recorded, 2, 1, []]);
});

test('through the product\'s Start, the same token set in Windows starts Claude Code once, and the session gets that token alone', async t => {
  const seen = await productStart(t, { env: { CLAUDE_CODE_OAUTH_TOKEN: WINDOWS_TOKEN }, settings: { env: { AWS_PROFILE: 'synthetic' } } });
  assert.deepEqual([seen.outcome, seen.statusCalls, seen.records], [{ started: true, attemptId: 'a' }, 3,
    [{ signIn: claudeSignIn('setup_token', 'firstParty'), billingAcknowledged: 'plan' }]]);
  assert.deepEqual(seen.launches.map(env => [env.CLAUDE_CODE_OAUTH_TOKEN, env.AWS_PROFILE]), [[WINDOWS_TOKEN, 'synthetic']]);
});
