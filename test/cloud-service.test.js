// Starting the cloud card's Claude Code attempt: the existing native launch service and the
// consent route accept rc-native-cloud-v1, need Claude Code and Docker but no local model, and start only when recovery
// is ready. The interactive Claude Code supervisor is a stand-in that launches nothing; no provider is called.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AttemptFiles } from '../src/attempt-files.js';
import { IMAGE } from '../src/project-command.js';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { developerSource } from '../src/project-router-v2.js';
import { recoveryService } from '../src/source-recovery-service.js';
import { consentAndStart, createApp } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { PERSON, FAKE_KEY, setup, quiet } from './job_helpers.js';

const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
const docker = { skip: !hasImage && 'Pinned project-test image unavailable' };
const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: 'Export the sum of two inputs.', examples: ['Adding two and three returns five.'] }] };
const project = { files: { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
  'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" }, request: manifest.changes[0].request };
// The Claude plan sign-in the stand-in readiness reports (src/native-claude-contract.js claudeSignIn).
const planSignIn = { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' };
const ready = { claude: { available: true, signedIn: true, signIn: planSignIn }, docker: { available: true }, local: { available: false }, review: { available: false } };

async function draft(t) {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('no provider request'));
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic } });
  const primary = await w.engine.addConnection(PERSON, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const replacement = await w.engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: FAKE_KEY + '-openai', capabilities: ['build'] });
  const reviewer = await w.engine.addConnection(PERSON, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    key: FAKE_KEY + '-anthropic', capabilities: ['review'] });
  const source = developerSource(project);
  const { job, card } = await w.engine.createJob(PERSON, { projectId: 'static-project-repair', project, builder: primary.id, checker: reviewer.id,
    backups: [replacement.id], autoContinue: true, recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request,
      command: source.acceptance.command, filesDigest: source.baselineDigest }, caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } });
  const work = await mkdtemp(path.join(tmpdir(), 'sm-cloud-service-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  return { ...w, job, card, primary, replacement, reviewer, work, files: new AttemptFiles(work) };
}

function service(w, { readiness = ready, launches = [] } = {}) {
  return recoveryService({ engine: w.engine, attemptFiles: w.files, connectors: { leaseHeld: () => false },
    readiness: async () => readiness,
    interactiveClaude: options => { launches.push(options); return { started: Promise.resolve(), stop: async () => {} }; } });
}

test('the cloud card starts the owner-started Claude Code attempt with no local model, only when recovery is ready', docker, async t => {
  const w = await draft(t);
  await w.engine.consent(PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(w.job.id).attempts[0].id;
  const body = () => ({ attemptId, expectedRevision: w.engine.view(w.job.id).revision, controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' });
  // Docker Desktop is required for the protected checks.
  const noDocker = await service(w, { readiness: { ...ready, docker: { available: false } } }).start(PERSON, w.job.id, body());
  assert.equal(noDocker.payload.error, 'PREREQUISITE_MISSING');
  assert.match(noDocker.payload.detail, /Docker Desktop/);
  // The billing acknowledgment for the chosen sign-in is required at every Start (beta.9; it replaces the usage-credits
  // confirmation on cards made with the sign-in choice).
  const { claudeBilling, ...unacknowledged } = body();
  assert.equal((await service(w).start(PERSON, w.job.id, unacknowledged)).payload.error, 'CLAUDE_BILLING_ACK');
  // Recovery ready needs the replacement's key.
  const key = w.engine.state.connections[w.replacement.id].keyHandle;
  const handle = w.engine.state.connections[w.replacement.id];
  handle.keyHandle = null;
  const notReady = await service(w).start(PERSON, w.job.id, body());
  assert.deepEqual([notReady.payload.error, /Recovery is not ready/.test(notReady.payload.detail)], ['RECOVERY_SCOPE', true]);
  handle.keyHandle = key;
  const launches = [];
  const started = await service(w, { launches }).start(PERSON, w.job.id, body());
  assert.deepEqual(started, { started: true, attemptId });
  assert.equal(launches.length, 1);
  assert.deepEqual(readdirSync(launches[0].directory, { recursive: true }).map(name => name.replaceAll('\\', '/')).sort(), ['index.js'],
    'Claude Code reads only the editable files');
  assert.equal(launches[0].controlledInterruption, false);
});

test('consent on the cloud card starts the native attempt through the same route', docker, async t => {
  const w = await draft(t);
  const calls = [];
  const recovery = { start: async (sid, id, body) => { calls.push(body); return { started: true, attemptId: body.attemptId }; } };
  const view = await consentAndStart(w.engine, recovery, PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision,
    startNative: true, claudeSignIn: 'plan', claudeBilling: 'plan' });
  assert.equal(view.status, 'running');
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ['attemptId', 'claudeBilling', 'claudeSignIn', 'controlledInterruption', 'expectedRevision']);
  assert.deepEqual([calls[0].claudeSignIn, calls[0].claudeBilling], ['plan', 'plan']);
  assert.equal(calls[0].controlledInterruption, false);
});

// beta.9: the person's Claude Code sign-in choice and its billing acknowledgment travel with the Start exactly as the page
// sent them; the Start itself checks them (src/source-recovery-service.js claudeStartTerms).
test('consent on the cloud card passes the sign-in choice and the acknowledgment to the native Start only as the page sent them', docker, async t => {
  for (const [sent, forwarded] of [[{ claudeSignIn: 'api_key', claudeBilling: 'api_key' }, { claudeSignIn: 'api_key', claudeBilling: 'api_key' }],
      [{ claudeSignIn: 'other' }, { claudeSignIn: 'other' }], [{}, {}], [{ subscriptionOnlyConfirmed: true }, { subscriptionOnlyConfirmed: true }]]) {
    // Each case in its own subtest, so that each draft's stand-in fetch is restored when the case ends.
    await t.test(JSON.stringify(sent), async st => {
      const w = await draft(st);
      const calls = [];
      const recovery = { start: async (sid, id, body) => { calls.push(body); return { started: true, attemptId: body.attemptId }; } };
      await consentAndStart(w.engine, recovery, PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision, startNative: true, ...sent });
      const { attemptId, expectedRevision, controlledInterruption, ...claudeFields } = calls[0];
      assert.deepEqual(claudeFields, forwarded);
    });
  }
});

const keySignIn = { kind: 'api_key', via: 'spiralmesh_key', provider: 'firstParty', billing: 'per_use', biller: 'anthropic', plan: null };
const bedrockSignIn = { kind: 'other', via: 'third_party', provider: 'bedrock', billing: 'per_use', biller: 'aws', plan: null };
// The native Start service with a readiness stand-in that records what it was asked and reports claude, and a supervisor
// stand-in that records what it was given and launches nothing.
function choiceService(w, claude, checks, launches) {
  return recoveryService({ engine: w.engine, attemptFiles: w.files, connectors: { leaseHeld: () => false },
    readiness: async (bounded, options) => { checks.push(options); return { ...ready, claude }; },
    interactiveClaude: options => { launches.push(options); return { started: Promise.resolve(), stop: async () => {} }; } });
}

test('the Start checks Claude Code with the person\'s choice, and only the API key choice reads the reviewer\'s typed Anthropic key', docker, async t => {
  const w = await draft(t);
  await w.engine.consent(PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(w.job.id).attempts[0].id;
  const body = extra => ({ attemptId, expectedRevision: w.engine.view(w.job.id).revision, controlledInterruption: false, ...extra });
  for (const [choice, signIn] of [['plan', ready.claude.signIn], ['other', bedrockSignIn], ['api_key', keySignIn]]) {
    const checks = [], launches = [];
    const started = await choiceService(w, { available: true, signedIn: true, signIn }, checks, launches)
      .start(PERSON, w.job.id, body({ claudeSignIn: choice, claudeBilling: choice }));
    assert.deepEqual(started, { started: true, attemptId }, String(choice));
    // The supervisor gets the acknowledged choice, which its evidence and the launch record name (beta.9).
    const expected = choice;
    assert.deepEqual([checks.length, checks[0].claudeSignIn, launches.length, launches[0].approvedSignIn, launches[0].signInChoice, launches[0].billingAcknowledged],
      [1, expected, 1, signIn, expected, expected], String(choice));
    if (expected === 'api_key') {
      assert.equal(await checks[0].apiKey(), FAKE_KEY + '-anthropic', 'the key typed into SPIRALMESH for the reviewer');
      assert.equal(launches[0].apiKey, checks[0].apiKey, 'the launch-time check reads the same key');
    } else assert.deepEqual([checks[0].apiKey, Object.hasOwn(launches[0], 'apiKey')], [null, false], String(choice));
  }
  // The typed key stays in the vault: never in the engine's state or the job's view.
  for (const text of [JSON.stringify(w.engine.state), JSON.stringify(w.engine.view(w.job.id))]) assert.equal(text.includes(FAKE_KEY + '-anthropic'), false);
});

test('the API key choice reads only the card reviewer\'s key at Anthropic\'s own API, and finds none when that connection has no key', docker, async t => {
  const { claudeApiKey } = await import('../src/source-recovery-service.js');
  const w = await draft(t);
  const job = w.engine.state.jobs[w.job.id];
  assert.equal(await claudeApiKey(w.engine, job)(), FAKE_KEY + '-anthropic');
  const reviewer = w.engine.state.connections[w.reviewer.id];
  for (const change of [{ keyHandle: null }, { baseUrl: 'https://gateway.example.invalid' }, { kind: 'openai_compat' }, { removed: true }]) {
    const saved = { ...reviewer };
    Object.assign(reviewer, change);
    assert.equal(await claudeApiKey(w.engine, job)(), null, JSON.stringify(change));
    for (const key of Object.keys(reviewer)) if (!Object.hasOwn(saved, key)) delete reviewer[key];
    Object.assign(reviewer, saved);
  }
  assert.equal(await claudeApiKey(w.engine, { recoveryTrial: { reviewer: w.replacement.id } })(), null, 'never the OpenAI key');
  assert.equal(await claudeApiKey(w.engine, {})(), null);
});

test('a Start refuses an unknown sign-in choice, keeps a refused check\'s own code, and never launches a sign-in that does not fit the choice', docker, async t => {
  const w = await draft(t);
  await w.engine.consent(PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(w.job.id).attempts[0].id;
  const body = extra => ({ attemptId, expectedRevision: w.engine.view(w.job.id).revision, controlledInterruption: false, ...extra });
  const checks = [], launches = [];
  for (const claudeSignIn of ['', 'API_KEY', null, 1, 'subscription']) {
    const refused = await choiceService(w, ready.claude, checks, launches).start(PERSON, w.job.id, body({ claudeSignIn, claudeBilling: claudeSignIn }));
    assert.equal(refused.payload.error, 'CLAUDE_SIGN_IN_CHOICE', String(claudeSignIn));
  }
  assert.deepEqual([checks.length, launches.length], [0, 0], 'refused before the check');
  // A check that refused names its own cause; one this route does not know is a missing prerequisite.
  const acknowledged = { claudeSignIn: 'plan', claudeBilling: 'plan' };
  const routed = await choiceService(w, { available: true, signedIn: false, code: 'CLAUDE_ROUTING_OVERRIDE', detail: 'synthetic routing detail' }, checks, launches)
    .start(PERSON, w.job.id, body(acknowledged));
  assert.deepEqual(routed.payload, { error: 'CLAUDE_ROUTING_OVERRIDE', detail: 'synthetic routing detail' });
  const unknown = await choiceService(w, { available: true, signedIn: false, code: 'SOMETHING_ELSE', detail: 'x' }, checks, launches).start(PERSON, w.job.id, body(acknowledged));
  assert.equal(unknown.payload.error, 'PREREQUISITE_MISSING');
  // A signed-in check whose sign-in does not fit the choice, or names none, launches nothing.
  for (const [claude, choice] of [[{ available: true, signedIn: true, signIn: keySignIn }, 'plan'], [{ available: true, signedIn: true, signIn: ready.claude.signIn }, 'other'],
      [{ available: true, signedIn: true, signIn: bedrockSignIn }, 'api_key'], [{ available: true, signedIn: true }, 'plan']]) {
    const refused = await choiceService(w, claude, checks, launches).start(PERSON, w.job.id, body({ claudeSignIn: choice, claudeBilling: choice }));
    assert.equal(refused.payload.error, 'PREREQUISITE_MISSING', choice);
  }
  assert.equal(launches.length, 0);
  assert.equal(w.engine.state.jobs[w.job.id].events.filter(e => e.type === 'trial.native_launch_intent').length, 0);
});

test('over HTTP, a Claude Code Start with an unknown sign-in choice is refused before Claude Code is checked or the job consented', docker, async t => {
  const app = await createApp({ demo: true, log: () => {} });
  t.after(() => app.close());
  const { url, launchUrl } = await app.listen(0);
  const cookie = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const sid = 'synthetic-session-' + Date.now();
  app.sessions.add(sid);
  const primary = await app.engine.addConnection(sid, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const replacement = await app.engine.addConnection(sid, { kind: 'openai_compat', model: 'gpt-6.2-sol', baseUrl: 'https://api.openai.com/v1',
    key: FAKE_KEY + '-openai', capabilities: ['build'] });
  const reviewer = await app.engine.addConnection(sid, { kind: 'anthropic', model: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com',
    key: FAKE_KEY + '-anthropic', capabilities: ['review'] });
  const source = developerSource(project);
  const { job, card } = await app.engine.createJob(sid, { projectId: 'static-project-repair', project, builder: primary.id, checker: reviewer.id,
    backups: [replacement.id], autoContinue: true, recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request,
      command: source.acceptance.command, filesDigest: source.baselineDigest }, caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } });
  let n = 0;
  const consent = async extra => {
    const response = await fetch(url + 'api/jobs/' + job.id + '/consent', { method: 'POST', headers: { cookie, 'content-type': 'application/json',
      'idempotency-key': 'b9-choice-' + (++n) + '-' + Date.now() }, body: JSON.stringify({ cardDigest: card.digest, expectedRevision: job.revision,
      startNative: true, ...extra }) });
    return { status: response.status, body: await response.json() };
  };
  for (const claudeSignIn of ['', 'API_KEY', null, 1, 'subscription']) {
    const refused = await consent({ claudeSignIn, claudeBilling: claudeSignIn });
    assert.deepEqual([refused.status, refused.body.error], [409, 'CLAUDE_SIGN_IN_CHOICE'], String(claudeSignIn));
  }
  // beta.9, the card made with the sign-in choice: Agree and start with no choice made (first use) is refused; so is a
  // choice without its billing acknowledgment, an acknowledgment of another choice, and the usage-credits confirmation.
  for (const [extra, code] of [[{}, 'CLAUDE_SIGN_IN_CHOICE'], [{ claudeBilling: 'plan' }, 'CLAUDE_SIGN_IN_CHOICE'], [{ claudeSignIn: 'plan' }, 'CLAUDE_BILLING_ACK'],
      [{ claudeSignIn: 'plan', claudeBilling: 'api_key' }, 'CLAUDE_BILLING_ACK'], [{ claudeSignIn: 'other', claudeBilling: true }, 'CLAUDE_BILLING_ACK'],
      [{ claudeSignIn: 'plan', claudeBilling: 'plan', subscriptionOnlyConfirmed: true }, 'RECOVERY_SCOPE'], [{ subscriptionOnlyConfirmed: true }, 'RECOVERY_SCOPE']]) {
    const refused = await consent(extra);
    assert.deepEqual([refused.status, refused.body.error], [409, code], JSON.stringify(extra));
  }
  assert.equal(app.engine.view(job.id).status, 'draft', 'nothing was consented');
});

test('after a restart with an empty key vault Claude Code cannot start until the same connections take their keys again', docker, async t => {
  // Review B, problem 1: the launcher's vault is memory only, so a restart keeps every saved handle and loses every key.
  const w = await draft(t);
  await w.engine.consent(PERSON, w.job.id, { cardDigest: w.card.digest, expectedRevision: w.job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(w.job.id).attempts[0].id;
  assert.equal(w.engine.view(w.job.id).cloudRoute.recoveryReady, true, 'control: ready before the restart');
  const store = new MemoryStore();
  store.data = structuredClone(w.store.data);
  const fresh = setup({ store, vault: new MemoryVault(), workers: { openai_compat: openaiCompat, anthropic } });
  await fresh.engine.init();
  await quiet(fresh.engine);
  const job = id => fresh.engine.view(id);
  assert.equal(job(w.job.id).cloudRoute.recoveryReady, false);
  assert.deepEqual(job(w.job.id).cloudRoute.keysNeeded.map(k => [k.connectionId, k.provider]), [[w.replacement.id, 'OpenAI'], [w.reviewer.id, 'Anthropic']]);
  const launches = [];
  const body = () => ({ attemptId, expectedRevision: job(w.job.id).revision, controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' });
  const svc = (readiness = async () => ready) => recoveryService({ engine: fresh.engine, attemptFiles: w.files,
    connectors: { leaseHeld: () => false }, readiness,
    interactiveClaude: options => { launches.push(options); return { started: Promise.resolve(), stop: async () => {} }; } });
  const intents = () => fresh.engine.state.jobs[w.job.id].events.filter(e => e.type === 'trial.native_launch_intent').length;
  const refused = await svc().start(PERSON, w.job.id, body());
  assert.deepEqual([refused.payload.error, launches.length, intents()], ['RECOVERY_SCOPE', 0, 0]);
  // The card needs the keys in the vault too: a new cloud job on these connections is refused until they are typed again.
  const source = developerSource(project);
  await assert.rejects(fresh.engine.createJob(PERSON, { projectId: 'static-project-repair', project, builder: w.primary.id, checker: w.reviewer.id,
    backups: [w.replacement.id], autoContinue: true, recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request,
      command: source.acceptance.command, filesDigest: source.baselineDigest }, caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } }),
    { code: 'BAD_JOB' });
  // The person types both keys again. The same connections take them: the consent stands and the model identity is kept.
  const principal = fresh.engine.state.connections[w.replacement.id].principalId;
  const identity = fresh.engine.state.connections[w.replacement.id].connectionIdentity;
  await fresh.engine.replaceKey(PERSON, w.replacement.id, FAKE_KEY + '-openai-again');
  await fresh.engine.replaceKey(PERSON, w.reviewer.id, FAKE_KEY + '-anthropic-again');
  assert.equal(job(w.job.id).cloudRoute.recoveryReady, true);
  assert.deepEqual(job(w.job.id).cloudRoute.keysNeeded, []);
  assert.equal(job(w.job.id).status, 'running', 'the same consent; nothing to approve again');
  assert.equal(fresh.engine.state.connections[w.replacement.id].principalId, principal, 'a new key does not make a second model');
  assert.notEqual(fresh.engine.state.connections[w.replacement.id].connectionIdentity, identity, 'the connection identity follows the key');
  // A key that goes while Start checks readiness is caught right before the launch.
  const raced = await svc(async () => { await fresh.engine.forgetKey(PERSON, w.reviewer.id); return ready; }).start(PERSON, w.job.id, body());
  assert.deepEqual([raced.payload.error, launches.length, intents()], ['RECOVERY_SCOPE', 0, 0]);
  assert.match(raced.payload.detail, /type the OpenAI and Anthropic API keys again/);
  await fresh.engine.replaceKey(PERSON, w.reviewer.id, FAKE_KEY + '-anthropic-third');
  const started = await svc().start(PERSON, w.job.id, body());
  assert.deepEqual(started, { started: true, attemptId });
  assert.equal(launches.length, 1);
  for (const key of [FAKE_KEY + '-openai-again', FAKE_KEY + '-anthropic-third'])
    assert.equal(JSON.stringify(fresh.engine.state).includes(key) || JSON.stringify(job(w.job.id)).includes(key), false);
});

test('the same connection takes a typed key again over HTTP; only the key is accepted and it never comes back', async () => {
  const boot = async opts => {
    const lines = [];
    const app = await createApp({ demo: true, log: line => lines.push(line), ...opts });
    const { url, launchUrl } = await app.listen(0);
    const sid = (await fetch(launchUrl, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    let n = 0;
    const call = async (method, route, body) => {
      const headers = { cookie: sid, ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': 'rekey-test-' + (++n) + '-' + Date.now() } : {}) };
      const r = await fetch(url.replace(/\/$/, '') + route, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = text; }
      return { status: r.status, json, text };
    };
    return { app, call, lines };
  };
  const s = await boot();
  try {
    const add = await s.call('POST', '/api/connections', { kind: 'openai_compat', label: 'Keyed local', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', key: FAKE_KEY });
    assert.equal(add.status, 200);
    const before = s.app.engine.state.connections[add.json.id].keyHandle;
    const again = await s.call('POST', '/api/connections/' + add.json.id + '/key', { key: FAKE_KEY + '-again' });
    assert.equal(again.status, 200);
    assert.deepEqual([again.json.id, again.json.hasKey], [add.json.id, true]);
    assert.notEqual(s.app.engine.state.connections[add.json.id].keyHandle, before, 'the old handle is gone');
    assert.equal(await s.app.vault.has(before), false);
    const state = await s.call('GET', '/api/state');
    assert.equal(state.json.connections.find(c => c.id === add.json.id).hasKey, true);
    for (const text of [again.text, state.text, s.lines.join('\n')]) assert.equal(text.includes(FAKE_KEY), false);
    assert.equal((await s.call('POST', '/api/connections/' + add.json.id + '/key', { key: FAKE_KEY, label: 'x' })).status, 400);
    assert.equal((await s.call('POST', '/api/connections/' + add.json.id + '/key', {})).status, 400);
    const fake = state.json.connections.find(c => c.kind === 'fake');
    assert.equal((await s.call('POST', '/api/connections/' + fake.id + '/key', { key: FAKE_KEY })).json.error, 'BAD_CONNECTION');
  } finally { await s.app.close(); }
  const offline = await boot({ offlineOnly: true });
  try {
    const fake = (await offline.call('GET', '/api/state')).json.connections.find(c => c.kind === 'fake');
    const refused = await offline.call('POST', '/api/connections/' + fake.id + '/key', { key: FAKE_KEY });
    assert.deepEqual([refused.status, refused.json.error], [403, 'OFFLINE_ONLY']);
  } finally { await offline.app.close(); }
});
