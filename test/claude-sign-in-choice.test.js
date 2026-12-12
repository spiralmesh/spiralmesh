// beta.9, how Claude Code signs in is the person's choice (decisions 2, 4 and 5). Nothing is chosen the first time, the last
// pick is kept in the app's saved settings, and every Start on a card made with the choice asks for that choice and for the
// acknowledgment of how its use is billed, drawn unticked. A card made before the choice keeps its usage-credits
// confirmation and its Claude plan. Nothing here runs Claude Code, checks its sign-in or calls a provider: the readiness
// check and the client are stand-ins, and the page runs in a VM with stand-in elements.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { AttemptFiles } from '../src/attempt-files.js';
import { IMAGE } from '../src/project-command.js';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { developerSource } from '../src/project-router-v2.js';
import { claudeStartTerms, rcExample, recoveryService } from '../src/source-recovery-service.js';
import { consentAndStart, createApp } from '../src/server.js';
import { claudeModel, claudeProvider, claudeSignInRule } from '../src/native-claude-contract.js';
import { isClaudePayerBinding } from '../src/native-claude-setup.js';
import { verifyReceipt } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { PERSON, NOT_PERSON, FAKE_KEY, setup, quiet } from './job_helpers.js';

const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
const docker = { skip: !hasImage && 'Pinned project-test image unavailable' };

const planSignIn = { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' };
const bedrockSignIn = { kind: 'other', via: 'third_party', provider: 'bedrock', billing: 'per_use', biller: 'aws', plan: null };
// Recorded card policies: the two Claude Code cards made with the sign-in choice, and one made before it.
const choiceLocal = { policy: 'rc-native-local-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider,
  primarySignIn: claudeSignInRule };
const choiceCloud = { ...choiceLocal, policy: 'rc-native-cloud-v1' };
const legacyLocal = { policy: 'rc-native-local-v1', controlledInterruption: false, primaryModel: claudeModel, primaryProvider: claudeProvider };
const legacyCloud = { ...legacyLocal, policy: 'rc-native-cloud-v1' };
const choiceDetail = 'Choose how Claude Code signs in: your Claude plan, your Anthropic API key in SPIRALMESH, or another sign-in set up in Claude Code.';
const legacyChoiceDetail = 'This job\'s card was approved before the sign-in choice, for a Claude plan only. Start it with your Claude plan, or start a new job to choose another sign-in.';
const acknowledgments = {
  plan: 'I understand that Claude Code\'s use on this job counts against my Claude plan and that, if paid usage credits are on in my Claude account, use past the plan\'s limits is charged to that account.',
  api_key: 'I understand that Anthropic bills Claude Code\'s use on this job to my Anthropic API key when I let Claude Code use that key, and that SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.',
  other: 'I understand that the company that provides Claude Code\'s sign-in bills its use on this job, that SPIRALMESH cannot tell who bills a bearer token, and that SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code\'s session, and a request already sent may still be billed.',
};
const noChoiceYet = 'Choose how Claude Code signs in, then confirm here how its use is billed.';

// ---------- the Start's sign-in terms ----------

const terms = (recoveryTrial, body) => claudeStartTerms({ recoveryTrial }, body);

test('a Start on a card made with the sign-in choice needs a choice and its acknowledgment; nothing is chosen for the person', () => {
  // First use, with no choice made yet, and choices that are not one of the three.
  for (const body of [{}, { claudeBilling: 'plan' }, { claudeSignIn: undefined }, { claudeSignIn: null }, { claudeSignIn: '' }, { claudeSignIn: 'PLAN' },
      { claudeSignIn: 'subscription', claudeBilling: 'subscription' }, { claudeSignIn: 1 }])
    assert.deepEqual(terms(choiceCloud, body).refusal, { __status: 409, payload: { error: 'CLAUDE_SIGN_IN_CHOICE', detail: choiceDetail } }, JSON.stringify(body));
  // A choice without the acknowledgment of that same choice, ticked at this Start.
  for (const choice of ['plan', 'api_key', 'other'])
    for (const claudeBilling of [undefined, null, true, false, '', choice.toUpperCase(), ...['plan', 'api_key', 'other'].filter(c => c !== choice)]) {
      const refusal = terms(choiceCloud, { claudeSignIn: choice, ...(claudeBilling === undefined ? {} : { claudeBilling }) }).refusal;
      assert.equal(refusal?.payload.error, 'CLAUDE_BILLING_ACK', choice + ' ' + String(claudeBilling));
      assert.match(refusal.payload.detail, /^Tick the box that confirms how Claude Code's use on this job is billed with the sign-in you chose/);
    }
  // The usage-credits confirmation belongs to cards made before the choice, ticked or not.
  for (const subscriptionOnlyConfirmed of [true, false])
    assert.equal(terms(choiceCloud, { subscriptionOnlyConfirmed, claudeSignIn: 'plan', claudeBilling: 'plan' }).refusal?.payload.error, 'RECOVERY_SCOPE');
  // The API key choice gives Claude Code the cloud reviewer's key; a local card has none and says so.
  const local = terms(choiceLocal, { claudeSignIn: 'api_key', claudeBilling: 'api_key' }).refusal;
  assert.deepEqual([local?.payload.error, /only where SPIRALMESH holds it for the reviewer: on the cloud route, or when Claude Code is first and Codex continues\./.test(local?.payload.detail)], ['CLAUDE_SIGN_IN_CHOICE', true]);
  for (const choice of ['plan', 'api_key', 'other'])
    assert.deepEqual(terms(choiceCloud, { claudeSignIn: choice, claudeBilling: choice }), { choice, acknowledged: choice });
  for (const choice of ['plan', 'other'])
    assert.deepEqual(terms(choiceLocal, { claudeSignIn: choice, claudeBilling: choice }), { choice, acknowledged: choice });
});

test('a card made before the sign-in choice keeps its Claude plan and refuses the billing acknowledgment', () => {
  // The usage-credits confirmation itself is checked first by each caller, with its own words (below). A card whose rule
  // names anything else is held to the same, stricter rule.
  for (const legacy of [legacyLocal, legacyCloud, { ...legacyLocal, primarySignIn: 'chosen_at_creation' }]) {
    for (const body of [{ subscriptionOnlyConfirmed: true }, { subscriptionOnlyConfirmed: true, claudeSignIn: 'plan' }])
      assert.deepEqual(terms(legacy, body), { choice: 'plan' }, JSON.stringify(body));
    for (const claudeSignIn of ['api_key', 'other', null, '', 'PLAN'])
      assert.deepEqual(terms(legacy, { subscriptionOnlyConfirmed: true, claudeSignIn }).refusal?.payload,
        { error: 'CLAUDE_SIGN_IN_CHOICE', detail: legacyChoiceDetail }, String(claudeSignIn));
    for (const claudeBilling of ['plan', true, false])
      assert.deepEqual(terms(legacy, { subscriptionOnlyConfirmed: true, claudeSignIn: 'plan', claudeBilling }).refusal?.payload, { error: 'RECOVERY_SCOPE',
        detail: 'The billing confirmation belongs to Claude Code cards made with the sign-in choice. This card needs the usage-credits confirmation.' });
  }
});

// ---------- the native Start service ----------

// A local card waiting for its Start, built by hand as test/native-integration.test.js builds one, with a stand-in engine
// that records each launch claim on the job as claimNativeTrialStart does.
async function waitingCard(t, recoveryTrial) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-sign-in-choice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const example = rcExample();
  const project = { ...example, request: JSON.parse(example.files['spiralmesh-project.json']).changes[0].request };
  const { LOCAL_MODEL_DIGEST } = await import('../src/adapters/local-project.js');
  const local = { kind: 'ollama', capabilities: ['build'], baseUrl: 'http://127.0.0.1:' + (11433 + 1), model: 'article11:3.0', costBound: 'qualified_local',
    pin: { digest: LOCAL_MODEL_DIGEST }, localQualification: { format: 'spiralmesh.local-ollama.v1', model: 'article11:3.0', digest: LOCAL_MODEL_DIGEST,
      transport: 'docker-network-none', runtimeId: 'a'.repeat(64), tools: true } };
  const job = { project, revision: 1, inflight: 'a', autoContinue: true, allowedConnections: ['l'], recoveryTrial: { ...recoveryTrial, primary: 'c' },
    attempts: [{ id: 'a', connectionId: 'c', action: 'build', state: 'sent' }], events: [] };
  const claims = [];
  const engine = { state: { jobs: { j: job }, connections: { l: local } }, terminalTask() { return { deadline: Date.now() + 10000 }; }, clock: Date.now,
    async claimNativeTrialStart(id, attemptId, record) { claims.push(record); job.events.push({ type: 'trial.native_launch_intent', data: { attemptId, ...record } }); } };
  return { engine, job, claims, attemptFiles: new AttemptFiles(root) };
}
const start = extra => ({ attemptId: 'a', expectedRevision: 1, controlledInterruption: false, ...extra });
const readyWith = signIn => ({ claude: { available: true, signedIn: true, signIn }, local: { available: true }, docker: { available: true }, review: { available: true } });
const connectors = { leaseHeld: () => false };
// A stand-in check reads Claude Code's sign-in through the Start's payer binding, as the product's check does
// (src/native-claude-setup.js inspectClaude): the binding then holds the sign-in the stand-in reports, with no credential
// setting and no account or organization named. A launch claim through a binding that no reading bound takes no sign-in.
const bindPayer = (payer, signIn) => payer.admit({ signIn, env: {}, helpers: {}, identity: payer.identify({}) });
// The service with a readiness stand-in that records what it was asked, and a client stand-in that claims its launch.
function startService(w, signIn, checks, launches) {
  return recoveryService({ engine: w.engine, attemptFiles: w.attemptFiles, connectors,
    readiness: async (bounded, options) => { checks.push(options); bindPayer(options.payer, signIn); return readyWith(signIn); },
    interactiveClaude: options => { launches.push(options); return { started: options.claimLaunch(options.approvedSignIn), stop: async () => {} }; } });
}
const refusingService = w => recoveryService({ engine: w.engine, attemptFiles: { prepare: () => assert.fail('nothing is prepared') }, connectors,
  readiness: () => assert.fail('refused before the readiness check'), interactiveClaude: () => assert.fail('nothing launches') });

test('the Start service checks the chosen sign-in and gives the acknowledged choice to the supervisor and to the launch record', async t => {
  for (const [choice, signIn] of [['plan', planSignIn], ['other', bedrockSignIn]]) {
    const w = await waitingCard(t, choiceLocal);
    const checks = [], launches = [];
    const service = startService(w, signIn, checks, launches);
    assert.deepEqual(await service.start(PERSON, 'j', start({ claudeSignIn: choice, claudeBilling: choice })), { started: true, attemptId: 'a' });
    // The check and the supervisor get the Start's one payer binding (src/native-claude-setup.js claudePayerBinding).
    assert.deepEqual(checks, [{ claudeSignIn: choice, apiKey: null, payer: launches[0].payer }]);
    assert.equal(isClaudePayerBinding(launches[0].payer), true);
    assert.deepEqual([launches[0].signInChoice, launches[0].billingAcknowledged, launches[0].approvedSignIn], [choice, choice, signIn]);
    assert.deepEqual(w.claims, [{ signIn, billingAcknowledged: choice }]);
    await service.close();
  }
});

test('the Start service refuses, before any check or preparation, a Start on a card made with the choice that lacks the choice or its acknowledgment', async t => {
  const w = await waitingCard(t, choiceLocal);
  const service = refusingService(w);
  for (const [extra, code] of [[{}, 'CLAUDE_SIGN_IN_CHOICE'], [{ claudeBilling: 'plan' }, 'CLAUDE_SIGN_IN_CHOICE'], [{ claudeSignIn: 'plan' }, 'CLAUDE_BILLING_ACK'],
      [{ claudeSignIn: 'plan', claudeBilling: 'other' }, 'CLAUDE_BILLING_ACK'], [{ claudeSignIn: 'other', claudeBilling: false }, 'CLAUDE_BILLING_ACK'],
      [{ claudeSignIn: 'api_key', claudeBilling: 'api_key' }, 'CLAUDE_SIGN_IN_CHOICE'], [{ subscriptionOnlyConfirmed: true }, 'RECOVERY_SCOPE'],
      [{ claudeSignIn: 'plan', claudeBilling: 'plan', subscriptionOnlyConfirmed: true }, 'RECOVERY_SCOPE'],
      [{ claudeSignIn: 'plan', claudeBilling: 'plan', billing: 'plan' }, 'RECOVERY_SCOPE']]) {
    const refused = await service.start(PERSON, 'j', start(extra));
    assert.equal(refused.payload.error, code, JSON.stringify(extra));
  }
  // A card made with the choice whose primary is not the approved Claude Code model is out of scope.
  w.job.recoveryTrial.primaryModel = 'claude-opus-5-5';
  assert.deepEqual((await service.start(PERSON, 'j', start({ claudeSignIn: 'plan', claudeBilling: 'plan' }))).payload,
    { error: 'RECOVERY_SCOPE', detail: 'Review the current attempt and its approved execution mode.' });
  assert.deepEqual([w.claims, w.job.events], [[], []]);
  await service.close();
});

test('a card made before the sign-in choice keeps its usage-credits confirmation and its Claude plan, and its launch names no acknowledgment', async t => {
  const w = await waitingCard(t, legacyLocal);
  const service = refusingService(w);
  const unconfirmed = { error: 'SUBSCRIPTION_CHECK', detail: 'Check that usage credits are off on your Claude account before starting this subscription-only attempt.' };
  for (const [extra, payload] of [[{}, unconfirmed], [{ subscriptionOnlyConfirmed: false, claudeSignIn: 'plan' }, unconfirmed],
      [{ claudeSignIn: 'plan', claudeBilling: 'plan' }, unconfirmed],
      [{ subscriptionOnlyConfirmed: true, claudeBilling: 'plan' }, { error: 'RECOVERY_SCOPE',
        detail: 'The billing confirmation belongs to Claude Code cards made with the sign-in choice. This card needs the usage-credits confirmation.' }],
      [{ subscriptionOnlyConfirmed: true, claudeSignIn: 'other' }, { error: 'CLAUDE_SIGN_IN_CHOICE', detail: legacyChoiceDetail }],
      [{ subscriptionOnlyConfirmed: true, claudeSignIn: 'api_key' }, { error: 'CLAUDE_SIGN_IN_CHOICE', detail: legacyChoiceDetail }]])
    assert.deepEqual((await service.start(PERSON, 'j', start(extra))).payload, payload, JSON.stringify(extra));
  await service.close();
  // Started with the confirmation, with or without the plan choice: Claude Code is checked for a Claude plan, and neither the
  // supervisor nor the launch record gets an acknowledgment.
  for (const extra of [{ subscriptionOnlyConfirmed: true }, { subscriptionOnlyConfirmed: true, claudeSignIn: 'plan' }]) {
    const card = await waitingCard(t, legacyLocal);
    const checks = [], launches = [];
    const started = startService(card, planSignIn, checks, launches);
    assert.deepEqual(await started.start(PERSON, 'j', start(extra)), { started: true, attemptId: 'a' });
    assert.deepEqual(checks, [{ claudeSignIn: 'plan', apiKey: null, payer: launches[0].payer }]);
    assert.equal(isClaudePayerBinding(launches[0].payer), true);
    assert.deepEqual([launches[0].signInChoice, Object.hasOwn(launches[0], 'billingAcknowledged')], ['plan', false]);
    assert.deepEqual(card.claims, [{ signIn: planSignIn }]);
    await started.close();
  }
});

test('a Codex Start refuses the Claude Code billing confirmation before anything is checked or prepared', async t => {
  const w = await waitingCard(t, { policy: 'rc-native-local-v1', controlledInterruption: false });
  const service = refusingService(w);
  for (const claudeBilling of ['plan', true, null])
    assert.deepEqual((await service.start(PERSON, 'j', start({ claudeBilling }))).payload,
      { error: 'RECOVERY_SCOPE', detail: 'The Claude Code billing confirmation belongs to a different route.' }, String(claudeBilling));
  await service.close();
});

// ---------- Agree and start ----------

function consentFixture(recoveryTrial) {
  const job = { id: 'rc', status: 'draft', revision: 3, attempts: [], recoveryTrial: { policy: 'rc-native-local-v1', primary: 'claude', controlledInterruption: false, ...recoveryTrial } };
  const history = [];
  const engine = { state: { jobs: { rc: job } }, view: () => job, consent: async () => {
    job.status = 'running'; job.inflight = 'selected'; job.attempts.push({ id: 'selected', connectionId: 'claude', state: 'sent' }); return job; } };
  return { engine, history, service: { start: async (sid, id, body) => { history.push(body); return { started: true }; } } };
}

test('Agree and start passes a card\'s Claude Code fields on exactly as sent; a card made before the choice always passes its confirmation; the earliest card is refused', async () => {
  for (const [policy, sent, forwarded] of [
      [choiceLocal, { claudeSignIn: 'plan', claudeBilling: 'plan' }, { claudeSignIn: 'plan', claudeBilling: 'plan' }],
      [choiceLocal, {}, {}], [choiceLocal, { subscriptionOnlyConfirmed: true }, { subscriptionOnlyConfirmed: true }],
      [legacyLocal, {}, { subscriptionOnlyConfirmed: false }],
      [legacyLocal, { subscriptionOnlyConfirmed: true, claudeSignIn: 'plan' }, { subscriptionOnlyConfirmed: true, claudeSignIn: 'plan' }],
      [legacyLocal, { subscriptionOnlyConfirmed: 'yes', claudeBilling: 'plan' }, { subscriptionOnlyConfirmed: false, claudeBilling: 'plan' }]]) {
    const f = consentFixture(policy);
    await consentAndStart(f.engine, f.service, PERSON, 'rc', { startNative: true, ...sent });
    const { attemptId, expectedRevision, controlledInterruption, ...fields } = f.history[0];
    assert.deepEqual(fields, forwarded, JSON.stringify([policy.primarySignIn ?? null, sent]));
  }
  // A card that names no first AI's provider is a draft from the earliest releases, when Codex was the only first AI: Agree and
  // start refuses it before it records any consent or asks for a Start, whatever the page sends (beta.10 phase 1 review).
  const earliest = consentFixture({});
  assert.deepEqual(await consentAndStart(earliest.engine, earliest.service, PERSON, 'rc', { startNative: true, claudeSignIn: 'plan', claudeBilling: 'plan',
    subscriptionOnlyConfirmed: true }), { __status: 409, payload: { error: 'CODEX_ROUTE_REMOVED', detail: 'SPIRALMESH no longer starts Codex. This job\'s card ' +
    'names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.' } });
  assert.deepEqual([earliest.history, earliest.engine.state.jobs.rc.status, earliest.engine.state.jobs.rc.attempts], [[], 'draft', []]);
});

// ---------- the remembered pick ----------

test('the pick is kept in the app\'s saved settings: none at first, only a known choice, only from the person, and it survives a restart', async () => {
  const w = setup();
  await w.engine.init();
  assert.equal(w.engine.claudeSignInPick(), null, 'nothing is chosen the first time');
  await assert.rejects(w.engine.rememberClaudeSignIn(NOT_PERSON, 'plan'), { code: 'NOT_A_PERSON' });
  for (const choice of ['subscription', 'PLAN', null, undefined, ''])
    await assert.rejects(w.engine.rememberClaudeSignIn(PERSON, choice), { code: 'CLAUDE_SIGN_IN_CHOICE' }, String(choice));
  assert.equal(w.engine.claudeSignInPick(), null);
  assert.deepEqual(await w.engine.rememberClaudeSignIn(PERSON, 'api_key'), { claudeSignIn: 'api_key' });
  const store = new MemoryStore();
  store.data = structuredClone(w.store.data);
  const fresh = setup({ store });
  await fresh.engine.init();
  assert.equal(fresh.engine.claudeSignInPick(), 'api_key');
  assert.deepEqual(store.data.settings, { claudeSignIn: 'api_key' }, 'only the pick is kept: no key, account or other secret');
  // A stored pick that is not one of the three reads as none.
  store.data.settings = { claudeSignIn: 'subscription' };
  const odd = setup({ store });
  await odd.engine.init();
  assert.equal(odd.engine.claudeSignInPick(), null);
});

test('over HTTP the page reads the pick back from the state, keeps only a known choice sent alone, and a repeat runs nothing again', async t => {
  const app = await createApp({ demo: true, log: () => {} });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  let n = 0;
  const call = async (method, route, body, key = 'b9-pick-' + (++n) + '-' + Date.now()) => {
    const response = await fetch(url + route.slice(1), { method, headers: { cookie, ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': key } : {}) },
      body: method === 'POST' ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  const pick = async () => (await call('GET', '/api/state')).body.claudeSignIn;
  assert.equal(await pick(), null, 'nothing is chosen the first time');
  for (const [body, error] of [[{ choice: 'subscription' }, 'CLAUDE_SIGN_IN_CHOICE'], [{ choice: null }, 'CLAUDE_SIGN_IN_CHOICE'], [{ choice: 'PLAN' }, 'CLAUDE_SIGN_IN_CHOICE'],
      [{}, 'BAD_CONTENT'], [{ choice: 'plan', extra: 1 }, 'BAD_CONTENT'], [['plan'], 'BAD_CONTENT'], ['plan', 'BAD_CONTENT']]) {
    const refused = await call('POST', '/api/settings/claude-sign-in', body);
    assert.deepEqual([refused.status, refused.body.error], [400, error], JSON.stringify(body));
  }
  assert.equal(await pick(), null);
  for (const choice of ['other', 'api_key', 'plan']) {
    assert.deepEqual(await call('POST', '/api/settings/claude-sign-in', { choice }), { status: 200, body: { claudeSignIn: choice } });
    assert.equal(await pick(), choice);
  }
  // A repeat of an earlier request answers with the pick as it is now and changes nothing.
  assert.deepEqual((await call('POST', '/api/settings/claude-sign-in', { choice: 'other' }, 'b9-pick-repeat')).body, { claudeSignIn: 'other' });
  assert.deepEqual((await call('POST', '/api/settings/claude-sign-in', { choice: 'plan' })).body, { claudeSignIn: 'plan' });
  const repeat = await call('POST', '/api/settings/claude-sign-in', { choice: 'other' }, 'b9-pick-repeat');
  assert.deepEqual([repeat.status, repeat.body, await pick()], [200, { claudeSignIn: 'plan' }, 'plan']);
  // Without the launch link's session nothing is kept.
  const outsider = await fetch(url + 'api/settings/claude-sign-in', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'b9-outsider-1' },
    body: JSON.stringify({ choice: 'other' }) });
  assert.equal(outsider.status, 401);
  assert.equal(await pick(), 'plan');
});

// ---------- cards stored before the choice ----------

const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const project = { files: { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" }, request: manifest.changes[0].request };
async function cloudDraft(engine, sid = PERSON) {
  const primary = await engine.addConnection(sid, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const replacement = await engine.addConnection(sid, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1', key: FAKE_KEY + '-openai', capabilities: ['build'] });
  const reviewer = await engine.addConnection(sid, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', key: FAKE_KEY + '-anthropic', capabilities: ['review'] });
  const source = developerSource(project);
  const spec = { projectId: 'static-project-repair', project, builder: primary.id, checker: reviewer.id, backups: [replacement.id], autoContinue: true,
    recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request, command: source.acceptance.command, filesDigest: source.baselineDigest },
    caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } };
  return { spec, ...(await engine.createJob(sid, spec)) };
}
// A draft that a release before the choice stored names no sign-in rule; revising it in this release keeps that.
async function storedBeforeTheChoice(engine, sid, draft) {
  delete engine.state.jobs[draft.job.id].recoveryTrial.primarySignIn;
  return engine.reviseDraft(sid, draft.job.id, { ...draft.spec, expectedRevision: draft.job.revision });
}

test('a new Claude Code card records the sign-in rule and keeps it when revised; a draft stored before the choice keeps its Claude plan words', docker, async t => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('no provider request'));
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic } });
  const draft = await cloudDraft(w.engine);
  assert.equal(draft.job.recoveryTrial.primarySignIn, 'chosen_at_each_start');
  const revised = await w.engine.reviseDraft(PERSON, draft.job.id, { ...draft.spec, expectedRevision: draft.job.revision });
  assert.equal(revised.job.recoveryTrial.primarySignIn, 'chosen_at_each_start', 'a revision keeps the rule it was made with');
  const legacy = await storedBeforeTheChoice(w.engine, PERSON, { ...draft, job: revised.job });
  assert.equal(Object.hasOwn(legacy.job.recoveryTrial, 'primarySignIn'), false);
  const text = legacy.card.lines.join('\n');
  assert.match(text, /one owner-started interactive Claude Code attempt on your Claude subscription, with paid usage credits off\. Anthropic meters its internal calls\./);
  assert.match(text, /What each provider sees\. Anthropic through Claude Code: the task and the project copy in its own session\./);
  assert.match(text, /at most 4 API calls across OpenAI and Anthropic; \$1\.0000 in API charges; 30 minutes from Start/);
  assert.match(text, /Who: Claude Code · Claude subscription · claude-sonnet-5-5 builds\./);
  assert.doesNotMatch(text, /At each Start you choose/);
  assert.deepEqual(legacy.job.cloudRoute.destinations[0], { provider: 'Anthropic', route: 'Claude Code on your subscription', model: claudeModel,
    receives: ['the task and the project copy in its own Claude Code session'] });
  // Its launch records the reported sign-in only: an acknowledgment belongs to cards made with the choice.
  await w.engine.consent(PERSON, draft.job.id, { cardDigest: legacy.card.digest, expectedRevision: legacy.job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(draft.job.id).attempts[0].id;
  assert.equal(w.engine.state.jobs[draft.job.id].attempts[0].connectionLabel, 'Claude Code · Claude subscription · claude-sonnet-5-5', 'its attempts keep its label');
  await assert.rejects(w.engine.claimNativeTrialStart(draft.job.id, attemptId, { signIn: planSignIn, billingAcknowledged: 'plan' }), { code: 'BAD_CONTENT' });
  await w.engine.claimNativeTrialStart(draft.job.id, attemptId, { signIn: planSignIn });
  const receipt = await w.engine.receipt(draft.job.id);
  assert.deepEqual(receipt.events.find(e => e.type === 'trial.native_launch_intent').data, { attemptId, signIn: planSignIn });
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(draft.job.id))).ok, true);
});

test('over HTTP, Agree and start on a card stored before the choice keeps its usage-credits confirmation and Claude plan, before Claude Code is checked', docker, async t => {
  const app = await createApp({ demo: true, log: () => {} });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const sid = 'synthetic-session-' + Date.now();
  app.sessions.add(sid);
  const draft = await cloudDraft(app.engine, sid);
  const legacy = await storedBeforeTheChoice(app.engine, sid, draft);
  let n = 0;
  const consent = async extra => {
    const response = await fetch(url + 'api/jobs/' + draft.job.id + '/consent', { method: 'POST', headers: { cookie, 'content-type': 'application/json',
      'idempotency-key': 'b9-legacy-' + (++n) + '-' + Date.now() }, body: JSON.stringify({ cardDigest: legacy.card.digest, expectedRevision: legacy.job.revision,
      startNative: true, ...extra }) });
    return { status: response.status, body: await response.json() };
  };
  const unconfirmed = { error: 'SUBSCRIPTION_CHECK', detail: 'Verify paid usage credits are off in your Claude account before starting.' };
  for (const [extra, payload] of [[{}, unconfirmed], [{ claudeSignIn: 'plan', claudeBilling: 'plan' }, unconfirmed],
      [{ subscriptionOnlyConfirmed: true, claudeBilling: 'plan' }, { error: 'RECOVERY_SCOPE',
        detail: 'The billing confirmation belongs to Claude Code cards made with the sign-in choice. This card needs the usage-credits confirmation.' }],
      [{ subscriptionOnlyConfirmed: true, claudeSignIn: 'other' }, { error: 'CLAUDE_SIGN_IN_CHOICE', detail: legacyChoiceDetail }]]) {
    const refused = await consent(extra);
    assert.deepEqual([refused.status, refused.body], [409, payload], JSON.stringify(extra));
  }
  assert.equal(app.engine.view(draft.job.id).status, 'draft', 'nothing was consented');
});

// ---------- the page: Connect AIs ----------

const files = project.files;
async function developerPage(state = {}) {
  const context = { document: { getElementById: () => null }, navigator: { platform: 'Win32' } };
  runInNewContext(fs.readFileSync(new URL('../ui/developer-ui.js', import.meta.url), 'utf8'), context);
  const ui = context.DeveloperUI, nodes = new Map(), posts = [];
  let refreshed = 0;
  const h = (tag, attrs, ...children) => {
    const node = { tag, attrs: attrs ?? {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false),
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false); } };
    if (attrs?.id) nodes.set(attrs.id, node);
    return node;
  };
  const w = { h, conns: [], state: { offlineOnly: false, ...state }, status: {}, options: { requests: ['Search'], offlineLinkRequest: 'Fix links' },
    go() {}, toast() {}, render() { nodes.clear(); ui.project(w); }, async refresh() { refreshed++; },
    async api(method, route, body) {
      if (route.startsWith('/api/project-examples/')) return { files };
      if (route === '/api/project-check-preview') return { request: body.request, filesDigest: 'hash', command: [['node', 'test/index.js']] };
      if (route.startsWith('/api/source-recovery/readiness')) return { claude: { available: false }, docker: { available: true }, local: {}, review: {}, codex: {}, route: {} };
      if (method === 'POST') { posts.push({ route, body: structuredClone(body) }); return { claudeSignIn: body.choice }; }
      return {};
    } };
  const text = node => node ? node.children.map(c => typeof c === 'string' ? c : text(c)).join('') : undefined;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { ui, w, nodes, posts, refreshed: () => refreshed, settle, text: id => text(nodes.get(id)) };
}
const option = (p, prefix, value) => p.nodes.get(prefix + '-' + value);

test('Connect AIs shows the three ways Claude Code signs in with their cost lines, none chosen the first time, and keeps a pick', async () => {
  const p = await developerPage();
  p.ui.providers(p.w);
  assert.deepEqual(['plan', 'api_key', 'other'].map(value => [option(p, 'claude-sign-in', value).attrs.type, option(p, 'claude-sign-in', value).attrs.checked,
    option(p, 'claude-sign-in', value).attrs.disabled]), [['radio', false, false], ['radio', false, false], ['radio', false, false]]);
  assert.equal(p.text('claude-sign-in-status'), 'No sign-in is chosen yet, and SPIRALMESH chooses none for you. Pick one before you start Claude Code.');
  // Each option's cost line, plainly.
  assert.match(p.text('claude-sign-in-plan-cost'), /a claude\.ai login or a token from claude setup-token, on any plan, Team and Enterprise included\. Its use counts against the plan\. If paid usage credits are on in your Claude account, use past the plan's limits is charged to that account\.$/);
  assert.match(p.text('claude-sign-in-api_key-cost'), /only through ANTHROPIC_API_KEY in Claude Code's own process\. Anthropic bills each use to that key at API prices\. SPIRALMESH cannot cap Claude Code's spending; Stop, or the end of the 30 minutes, ends Claude Code's session, and a request already sent may still be billed\. A job's API spending cap counts only the calls SPIRALMESH sends, never Claude Code's own use of the same key\.$/);
  assert.match(p.text('claude-sign-in-other-cost'), /a Claude Console login, an API key helper, Google Cloud, Microsoft Foundry, a Claude apps gateway or Amazon Bedrock \(not seen in a real run\)\. The company that provides that sign-in bills its use, and SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code's session, and a request already sent may still be billed\. A bearer token whose biller SPIRALMESH cannot tell is shown as billing unknown\.$/);
  assert.equal(p.nodes.has('claude-sign-in-ack'), false, 'Connect AIs keeps the pick; the acknowledgment belongs to each Start');
  // A pick is sent alone to the app's saved settings, and the card is drawn again from the state.
  option(p, 'claude-sign-in', 'other').attrs.onchange();
  await p.settle();
  assert.deepEqual([p.posts, p.refreshed()], [[{ route: '/api/settings/claude-sign-in', body: { choice: 'other' } }], 1]);
  // The remembered pick is shown checked, with the same three options.
  const again = await developerPage({ claudeSignIn: 'api_key' });
  again.ui.providers(again.w);
  assert.deepEqual(['plan', 'api_key', 'other'].map(value => option(again, 'claude-sign-in', value).attrs.checked), [false, true, false]);
  assert.equal(again.text('claude-sign-in-status'), 'Your last pick: My Anthropic API key. You confirm how its use is billed at every Start, and you can change the pick here or at Start.');
});

test('the cloud section names who receives the task through Claude Code by the remembered pick', async () => {
  const expected = {
    none: 'The company behind Claude Code\'s sign-in, through Claude Code: the task and the project copy in its own session. That is Anthropic with your Claude plan or your Anthropic API key, or the company that provides another sign-in set up in Claude Code.',
    plan: 'Anthropic, through Claude Code signed in with your Claude plan: the task and the project copy in its own session.',
    api_key: 'Anthropic, through Claude Code signed in with your Anthropic API key: the task and the project copy in its own session.',
    other: 'The company that provides the other sign-in set up in Claude Code, such as Google Cloud, Microsoft for Microsoft Foundry or the organization that runs a Claude apps gateway, through Claude Code: the task and the project copy in its own session. The launch record of each Start names the sign-in Claude Code reported right before that launch.',
  };
  for (const [pick, line] of Object.entries(expected)) {
    const p = await developerPage(pick === 'none' ? {} : { claudeSignIn: pick });
    p.w.render();
    await p.nodes.get('rc-recovery').attrs.onclick();
    p.w.render();
    assert.equal(p.text('cloud-claude-recipient'), line, pick);
  }
  // The card's two numbers name only the calls SPIRALMESH sends.
  const p = await developerPage();
  p.w.render();
  await p.nodes.get('rc-recovery').attrs.onclick();
  const page = p.ui.project(p.w);
  const labels = [];
  const walk = node => { if (!node || typeof node !== 'object') return; if (node.tag === 'label' && node.children.some(c => ['cloud-api-calls', 'cloud-api-usd'].includes(c?.attrs?.id)))
    labels.push(node.children.filter(c => typeof c === 'string').join('')); node.children.forEach(walk); };
  walk(page);
  assert.deepEqual(labels, ['API calls SPIRALMESH sends (4 to 12)', 'Dollar cap for those calls (USD)']);
});

// ---------- the page: Agree and start, and every Start ----------

const pageSources = ['../ui/developer-ui.js', '../ui/app.js'].map(name => fs.readFileSync(new URL(name, import.meta.url), 'utf8'));
// The shipped page in a VM: stand-in elements that keep their listeners, and a fetch that records each request and never
// answers, so nothing is sent anywhere and nothing is drawn again.
function appPage(state = {}) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.listeners = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  const banner = new Element('div'), requests = [];
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: selector => selector === '#banner' ? banner : new Element('div'),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    fetch: async (route, options) => { requests.push({ route, method: options.method, body: options.body === undefined ? undefined : JSON.parse(options.body) }); return new Promise(() => {}); } });
  for (const source of pageSources) runInContext(source, context);
  runInContext('S.state=' + JSON.stringify(state), context);
  const run = (expression, values = {}) => { Object.assign(context, values); return runInContext(expression, context); };
  const text = node => typeof node === 'string' ? node : node.kids.map(text).join('');
  const all = (node, match, found = []) => { if (typeof node !== 'string') { if (match(node)) found.push(node); node.kids.forEach(kid => all(kid, match, found)); } return found; };
  const byId = (node, id) => all(node, n => n.attrs.id === id)[0];
  const fire = async (node, type, event = {}) => { for (const listener of node.listeners[type] ?? []) listener({ currentTarget: node, target: node, ...event }); await new Promise(resolve => setImmediate(resolve)); };
  const posts = route => requests.filter(r => r.method === 'POST' && r.route === route).map(r => r.body);
  const radios = node => all(node, n => n.tag === 'input' && n.attrs.type === 'radio').map(n => [n.value, n.checked === true, Object.hasOwn(n.attrs, 'disabled')]);
  return { run, text, all, byId, fire, posts, radios, banner };
}
const draftView = policy => ({ id: 'job-1', revision: 2, status: 'draft', recoveryTrial: policy, project: { profile: 'javascript-project.v1', editableFiles: ['index.js'] },
  card: { lines: ['Job: Export the sum of two inputs.'], digest: 'card-digest' } });
const agreeIn = (p, card) => p.all(card, n => n.tag === 'button' && p.text(n) === 'Agree and start')[0];

test('Agree and start on a card made with the choice: nothing chosen at first use, the acknowledgment unticked, and only what the person ticks is sent', async () => {
  const p = appPage({});
  const card = p.run('consentCard(j)', { j: draftView(choiceCloud) });
  assert.deepEqual(p.radios(card), [['plan', false, false], ['api_key', false, false], ['other', false, false]]);
  const ack = p.byId(card, 'consent-sign-in-ack');
  assert.deepEqual([ack.attrs.type, ack.checked === true, Object.hasOwn(ack.attrs, 'disabled')], ['checkbox', false, true]);
  assert.equal(p.text(p.byId(card, 'consent-sign-in-ack-text')), noChoiceYet);
  assert.equal(p.byId(card, 'subscription-only'), undefined, 'no usage-credits box');
  const consent = () => p.posts('/api/jobs/job-1/consent').at(-1);
  // First use: Agree and start sends no choice, which the service refuses (CLAUDE_SIGN_IN_CHOICE).
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(consent(), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true });
  // A pick is kept in the settings, and the box shows that option's words, still unticked: the choice goes without an
  // acknowledgment, which the service refuses (CLAUDE_BILLING_ACK).
  await p.fire(p.byId(card, 'consent-sign-in-other'), 'change');
  assert.deepEqual(p.posts('/api/settings/claude-sign-in'), [{ choice: 'other' }]);
  assert.equal(p.text(p.byId(card, 'consent-sign-in-ack-text')), acknowledgments.other);
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(consent(), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true, claudeSignIn: 'other' });
  await p.fire(ack, 'change', { target: { checked: true } });
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(consent(), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true, claudeSignIn: 'other', claudeBilling: 'other' });
  // Another pick unticks the acknowledgment: it confirms only the option it was ticked for.
  await p.fire(p.byId(card, 'consent-sign-in-plan'), 'change');
  assert.equal(p.text(p.byId(card, 'consent-sign-in-ack-text')), acknowledgments.plan);
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(consent(), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true, claudeSignIn: 'plan' });
});

test('a remembered pick is shown at the next Agree and start with its acknowledgment unticked; a local card cannot take the API key option', async () => {
  const p = appPage({ claudeSignIn: 'api_key' });
  const card = p.run('consentCard(j)', { j: draftView(choiceCloud) });
  assert.deepEqual(p.radios(card), [['plan', false, false], ['api_key', true, false], ['other', false, false]]);
  const ack = p.byId(card, 'consent-sign-in-ack');
  assert.deepEqual([ack.checked === true, Object.hasOwn(ack.attrs, 'disabled')], [false, false]);
  assert.equal(p.text(p.byId(card, 'consent-sign-in-ack-text')), acknowledgments.api_key);
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(p.posts('/api/jobs/job-1/consent').at(-1), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true, claudeSignIn: 'api_key' });
  const local = appPage({ claudeSignIn: 'api_key' });
  const localCard = local.run('consentCard(j)', { j: draftView(choiceLocal) });
  assert.deepEqual(local.radios(localCard), [['plan', false, false], ['api_key', false, true], ['other', false, false]]);
  assert.match(local.text(local.byId(localCard, 'consent-sign-in-api_key-cost')), /^ Not on this route: your Anthropic API key in SPIRALMESH signs in Claude Code only where SPIRALMESH holds it for the reviewer: on the cloud route, or when Claude Code is first and Codex continues\./);
  assert.equal(local.text(local.byId(localCard, 'consent-sign-in-ack-text')), noChoiceYet);
});

test('a card made before the choice keeps its usage-credits box at Agree and start and sends no sign-in choice', async () => {
  const p = appPage({ claudeSignIn: 'other' });
  const card = p.run('consentCard(j)', { j: draftView(legacyLocal) });
  assert.deepEqual(p.radios(card), []);
  const box = p.byId(card, 'subscription-only');
  assert.match(p.text(p.all(card, n => n.tag === 'label')[0]), /^ I verified that paid usage credits are off in my Claude account\.$/);
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(p.posts('/api/jobs/job-1/consent').at(-1), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true });
  box.checked = true;
  await p.fire(agreeIn(p, card), 'click');
  assert.deepEqual(p.posts('/api/jobs/job-1/consent').at(-1), { cardDigest: 'card-digest', expectedRevision: 2, startNative: true, subscriptionOnlyConfirmed: true });
});

const runningView = policy => ({ id: 'job-1', revision: 4, status: 'running', project: { profile: 'javascript-project.v1' },
  recoveryTrial: { ...policy, primary: 'c', maxNativeAttempts: 1 }, allowedConnections: [{ id: 'l', kind: 'ollama', qualifiedProjectBuilder: true }],
  ...(policy.policy === 'rc-native-cloud-v1' ? { cloudRoute: { recoveryReady: true } } : {}) });
const waiting = { id: 'a', connectionId: 'c', action: 'build', state: 'sent' };

test('every Start on a card made with the choice asks again for the choice and an unticked acknowledgment, in plain words', async () => {
  // First use: nothing chosen, and the Start sends no choice.
  const first = appPage({});
  const box = first.run("nativeControls(view,attempt,'claude')", { view: runningView(choiceCloud), attempt: waiting });
  assert.equal(first.text(first.all(box, n => n.tag === 'h3')[0]), 'Claude Code builds first; cloud recovery continues if it stops');
  assert.deepEqual(first.radios(box), [['plan', false, false], ['api_key', false, false], ['other', false, false]]);
  assert.deepEqual(first.byId(box, 'start-sign-in-ack').checked === true, false);
  assert.doesNotMatch(first.text(box), /usage credits are off|interactive claude code/i);
  await first.fire(first.byId(box, 'start-native-recovery'), 'click');
  assert.deepEqual(first.posts('/api/jobs/job-1/native-recovery'), [{ controlledInterruption: false, expectedRevision: 4, attemptId: 'a' }]);
  // The remembered pick, acknowledged at this Start.
  const picked = appPage({ claudeSignIn: 'api_key' });
  const again = picked.run("nativeControls(view,attempt,'claude')", { view: runningView(choiceCloud), attempt: waiting });
  assert.deepEqual(picked.radios(again), [['plan', false, false], ['api_key', true, false], ['other', false, false]]);
  assert.equal(picked.byId(again, 'start-sign-in-ack').checked === true, false, 'unticked at every Start');
  await picked.fire(picked.byId(again, 'start-sign-in-ack'), 'change', { target: { checked: true } });
  await picked.fire(picked.byId(again, 'start-native-recovery'), 'click');
  assert.deepEqual(picked.posts('/api/jobs/job-1/native-recovery'), [{ controlledInterruption: false, expectedRevision: 4, attemptId: 'a', claudeSignIn: 'api_key', claudeBilling: 'api_key' }]);
  // A local card made with the choice: the same box, without the API key option.
  const local = appPage({});
  const localBox = local.run("nativeControls(view,attempt,'claude')", { view: runningView(choiceLocal), attempt: waiting });
  assert.equal(local.text(local.all(localBox, n => n.tag === 'h3')[0]), 'Claude Code builds first; the local backup continues if it stops');
  assert.deepEqual(local.radios(localBox), [['plan', false, false], ['api_key', false, true], ['other', false, false]]);
});

test('a card made before the choice keeps its usage-credits box at every Start', async () => {
  const p = appPage({ claudeSignIn: 'other' });
  const box = p.run("nativeControls(view,attempt,'claude')", { view: runningView(legacyCloud), attempt: waiting });
  assert.deepEqual(p.radios(box), []);
  assert.equal(p.text(p.all(box, n => n.tag === 'label')[0]), ' Paid usage credits are off in my Claude account.');
  await p.fire(p.byId(box, 'start-native-recovery'), 'click');
  assert.deepEqual(p.posts('/api/jobs/job-1/native-recovery'), [{ controlledInterruption: false, expectedRevision: 4, attemptId: 'a' }]);
});

test('the job banner is a plain sentence that names the sign-in rule and only the calls SPIRALMESH sends', () => {
  const banner = (policy, extra = {}) => {
    const p = appPage({});
    try { p.run("S.view='job';S.job=job;render()", { job: { recoveryTrial: { ...policy, maxApiCalls: 6 }, limits: { maxCostUsd: '2.0000' }, allowedConnections: [], ...extra } }); }
    catch { /* Only the banner is drawn here; the rest of the job view needs a full job. */ }
    return p.banner.textContent;
  };
  assert.equal(banner(choiceCloud), 'Claude Code builds first with claude-sonnet-5-5, signed in the way you choose at each Start, and its own use is billed to that sign-in. If it stops unfinished, OpenAI and Anthropic continue and review with your keys, within at most 6 API calls and $2.0000 for the calls SPIRALMESH sends.');
  assert.equal(banner(legacyCloud), 'Claude Code builds first with claude-sonnet-5-5 on your Claude subscription. If it stops unfinished, OpenAI and Anthropic continue and review with your keys, within at most 6 API calls and $2.0000 for the calls SPIRALMESH sends.');
  assert.equal(banner(choiceLocal), 'Claude Code builds first with claude-sonnet-5-5, signed in the way you choose at each Start, and its own use is billed to that sign-in. SPIRALMESH sends no paid API calls in this job.');
  assert.equal(banner(legacyLocal), 'Claude Code builds first with claude-sonnet-5-5 on your Claude subscription. SPIRALMESH sends no paid API calls in this job.');
  assert.equal(banner({ policy: 'rc-native-local-v1', primaryModel: 'gpt-5.6-sol', primaryProvider: 'openai_chatgpt_plan' }), 'This card names Codex on a ChatGPT plan as its first AI. SPIRALMESH no longer starts Codex, so this job cannot start.');
});
