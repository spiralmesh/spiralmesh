// rc-native-cloud-v1 end to end in the engine. Claude Code is simulated through the managed
// native controller's own entry points (launch claim, fenced capture of its private files); OpenAI gpt-6.2-sol and
// Anthropic claude-opus-5-5 are an in-memory transport in place of the network, with dummy keys. Protected checks run
// for real in the pinned Docker image. No provider, account or native client is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AttemptFiles } from '../src/attempt-files.js';
import { IMAGE } from '../src/project-command.js';
import { openaiCompat, anthropic } from '../src/adapters/models.js';
import { MemoryStore } from '../src/store.js';
import { MemoryVault } from '../src/vault.js';
import { developerSource } from '../src/project-router-v2.js';
import { CLOUD_SHARED_PROVIDER, independentSourceReviewer, trialDispatchHold, verifyReceipt } from '../src/jobs.js';
import { canonical, digest, sha256Hex } from '../src/canon.js';
import { cloudRequest, requestDigest } from '../src/adapters/cloud-project.js';
import { superviseClaude } from '../src/native-claude.js';
import { recoveryService } from '../src/source-recovery-service.js';
import { toolKey } from '../src/claude-native-event.js';
import { nativeExchange } from '../src/claude-attempt-channel.js';
import { PERSON, FAKE_KEY, setup, quiet, rev } from './job_helpers.js';

const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const hasImage = spawnSync('docker', ['--host', host, 'image', 'inspect', IMAGE], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
const docker = { skip: !hasImage && 'Pinned project-test image unavailable' };

const OPENAI = 'https://api.openai.com/v1', ANTHROPIC = 'https://api.anthropic.com';
const SOL = 'gpt-6.2-sol', OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';
const OPENAI_KEY = FAKE_KEY + '-openai', ANTHROPIC_KEY = FAKE_KEY + '-anthropic';
// Harmless markers in an unselected file, an unselected note and a command log (Codex's design read).
const MARKER_FILE = 'cloud-marker-unselected-file-7d3f';
const MARKER_NOTE = 'cloud-marker-unselected-note-91ab';
const MARKER_LOG = 'cloud-marker-command-log-c5e2';
const REQUEST = 'Export the sum of two inputs.';

function projectOf({ log = false } = {}) {
  const commands = [['node', 'test/index.js'], ...(log ? [['node', 'test/log.js']] : [])];
  const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js'], commands,
    changes: [{ request: REQUEST, examples: ['Adding two and three returns five.'] }] };
  const files = { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': 'module.exports=(a,b)=>a-b;\n',
    'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);",
    ...(log ? {
      // The log line is assembled at run time, so the protected test file itself never carries the marker.
      'test/log.js': "console.log(['cloud','marker','command','log','c5e2'].join('-'));",
      'docs/notes.md': 'Release notes kept with the project. ' + MARKER_FILE + '\n',
    } : {}) };
  return { files, request: REQUEST };
}

// The Claude plan sign-in the stand-in readiness reports (src/native-claude-contract.js claudeSignIn), and what a Start on a
// card made with the sign-in choice records on its launch and in its evidence: that sign-in beside the acknowledged choice.
const planSignIn = { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' };
const planClaim = { signIn: planSignIn, billingAcknowledged: 'plan' };
// A stand-in check reads Claude Code's sign-in through the Start's payer binding, as the product's check does
// (src/native-claude-setup.js inspectClaude): the binding then holds the sign-in the stand-in reports, with no credential
// setting and no account or organization named. A launch claim through a binding that no reading bound takes no sign-in.
const bindPayer = (payer, signIn) => payer.admit({ signIn, env: {}, helpers: {}, identity: payer.identify({}) });
const evidence = (decidedBy = 'session_end', savedPaths = ['index.js']) => ({ format: 'spiralmesh.native-claude.v1', transport: 'interactive-mcp-hooks',
  model: SONNET, modelProvider: 'anthropic_subscription', sessionId: '2bdebc29-99aa-47ff-9b2c-94667ab65be7', turnId: null, savedPaths,
  explicitCheckpoints: 0, explicitFinals: 0, providerRetries: null, turnUsage: null, providerCharges: 'unobserved', decidedBy, ...planClaim });

// The replacement's default reply: fix the operator in the saved files it was given.
function replacementReply(inputs) {
  const source = inputs.editableFiles['index.js'];
  const wrong = ['a-b', 'a*b'].find(op => source.includes(op));
  return { tool: 'check_edit', edits: wrong ? [{ path: 'index.js', find: wrong, replace: 'a+b' }] : [] };
}
// The decoded text of an outgoing request: what the provider reads.
const readable = s => s.provider === 'openai' ? s.payload.messages.map(m => m.content).join('\n') : s.payload.system + '\n' + s.payload.messages[0].content;
const reviewerInputs = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n')));
const passReview = payload => ({ decision: 'pass', findings: [], reviewBinding: reviewerInputs(payload).reviewBinding });

// The in-memory transport. handlers.replacement and handlers.reviewer return the reply object (or a full response with
// respond: true, an HTTP failure with status: N, or an unreachable provider with refuse: code); gate(n, payload) may hold
// a request. Every outgoing request is captured at the transport boundary.
const failure = reply => {
  if (reply?.refuse) throw new TypeError('fetch failed', { cause: { code: reply.refuse } });
  return reply?.status ? new Response('{"error":{"message":"stand-in failure"}}', { status: reply.status }) : null;
};
function transport(t, handlers = {}) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const payload = JSON.parse(opts.body);
    const openai = String(url) === OPENAI + '/chat/completions';
    assert.ok(openai || String(url) === ANTHROPIC + '/v1/messages', String(url));
    const record = { provider: openai ? 'openai' : 'anthropic', url: String(url), raw: opts.body, payload, headers: opts.headers };
    sent.push(record);
    const n = sent.filter(s => s.provider === record.provider).length;
    if (handlers.gate) await handlers.gate(record, n, opts.signal);
    if (openai) {
      const inputs = JSON.parse(payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
      const reply = (handlers.replacement ?? replacementReply)(inputs, n);
      const failed = failure(reply);
      if (failed) return failed;
      if (reply?.respond) return Response.json(reply.body);
      return Response.json({ model: handlers.replacementModel?.(n) ?? SOL, service_tier: 'default',
        choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400, completion_tokens_details: { reasoning_tokens: 120 } } });
    }
    const reply = (handlers.reviewer ?? passReview)(payload, n);
    const failed = failure(reply);
    if (failed) return failed;
    if (reply?.respond) return Response.json(reply.body);
    return Response.json({ model: handlers.reviewerModel?.(n) ?? OPUS, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(reply) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 300, service_tier: 'standard' } });
  });
  return sent;
}

async function workers(engine) {
  const primary = await engine.addConnection(PERSON, { kind: 'manual', label: 'Claude Code terminal (MCP)', capabilities: ['build'] });
  const replacement = await engine.addConnection(PERSON, { kind: 'openai_compat', label: 'OpenAI gpt-6.2-sol', model: SOL, baseUrl: OPENAI,
    key: OPENAI_KEY, capabilities: ['build'], maxOutputTokens: 4096, timeoutMs: 60_000 });
  const reviewer = await engine.addConnection(PERSON, { kind: 'anthropic', label: 'Anthropic claude-opus-5-5', model: OPUS, baseUrl: ANTHROPIC,
    key: ANTHROPIC_KEY, capabilities: ['review'], maxOutputTokens: 8000, timeoutMs: 60_000 });
  return { primary, replacement, reviewer };
}

function cardSpec(project, w, extra = {}) {
  const source = developerSource(project);
  return { projectId: 'static-project-repair', project, builder: w.primary.id, checker: w.reviewer.id, backups: [w.replacement.id],
    autoContinue: true, recoveryTrial: 'rc-native-cloud-v1', approvedCheck: { request: project.request, command: source.acceptance.command,
      filesDigest: source.baselineDigest }, caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 2 }, ...extra };
}

// A consented cloud job whose Claude Code attempt has been started by the owner. With claim false the attempt waits for its
// Start, which superviseCloud makes through the recovery service.
async function cloudJob(t, { project = projectOf(), handlers, spec = {}, options = {}, claim = true } = {}) {
  const sent = transport(t, handlers);
  const w = setup({ workers: { openai_compat: openaiCompat, anthropic }, ...options });
  const conns = await workers(w.engine);
  const { job, card } = await w.engine.createJob(PERSON, cardSpec(project, conns, spec));
  const work = await mkdtemp(path.join(tmpdir(), 'sm-cloud-route-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const files = new AttemptFiles(work);
  w.engine.attemptFiles = files;
  await w.engine.consent(PERSON, job.id, { cardDigest: card.digest, expectedRevision: job.revision });
  await quiet(w.engine);
  const attemptId = w.engine.view(job.id).attempts[0].id;
  if (claim) await w.engine.claimNativeTrialStart(job.id, attemptId, planClaim);
  return { ...w, ...conns, id: job.id, attemptId, card, files, sent, project };
}

// Claude Code saves `saved` in its private copy, then its supervisor reports the ending; the controller fences the
// writer and captures the files. settled false leaves the capture ambiguous; reconcile gives each flag of the stop.
async function primaryEnds(w, kind, saved, { proof = evidence(), settled = true, source = 'claude_code_interactive',
  reconcile = { writerStopped: settled, writesSettled: settled, commandsSettled: settled } } = {}) {
  const prepared = w.files.prepare({ jobId: w.id, attemptId: w.attemptId, files: w.project.files, writablePaths: ['index.js'] });
  for (const [name, text] of Object.entries(saved)) writeFileSync(path.join(prepared.directory, name), text);
  w.files.observeSaved({ jobId: w.id, attemptId: w.attemptId, writesSettled: true, commandsSettled: true });
  await w.engine.receiveFilesystemInterruption(PERSON, w.id, { attemptId: w.attemptId, expectedRevision: w.engine.view(w.id).revision, kind,
    source, nativeEvidence: proof,
    reconcileAndCapture: () => w.files.fenceAndCapture({ jobId: w.id, attemptId: w.attemptId,
      reconcile: async () => reconcile }) });
  return prepared.directory;
}

async function resealed(receipt, change) {
  const altered = structuredClone(receipt);
  await change(altered);
  let prev = '0'.repeat(64);
  for (const e of altered.events) { e.prev = prev; const { hash, ...body } = e; e.hash = await digest(body); prev = e.hash; }
  altered.anchor = { count: altered.events.length, head: prev };
  delete altered.payloadDigest;
  altered.payloadDigest = await digest(altered);
  return altered;
}

const PARTIAL = '// Sum of two inputs: started by the primary, not finished.\nmodule.exports=(a,b)=>a-b;\n';
// Bounded waits: a regression fails here instead of holding the test file open.
const within = (promise, what, ms = 20_000) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(Error('Timed out waiting for ' + what)), ms).unref())]);
async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + what);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// The cloud card's one Claude Code run, driven by the real recovery service and the real interactive supervisor, as
// superviseRepair in recovery-trial-budget.test.js drives a repair: only the client process is a stand-in that speaks
// through the supervisor's own hook and tool channels. saves are the index.js contents it saves, in order. ending is how
// its hooks report the end of the turn: 'stop' (the final reply ended with end_turn and is on disk at Stop), 'refusal'
// (that reply ended with refusal), 'wrapped_refusal' (Claude Code 2.1.332's own error row for the refused reply, then
// StopFailure with error invalid_request: Codex's beta.7 recheck, ProviderRefusal, as the beta.8 line reads it in
// 4461ec1), or 'refusal_then_unknown' and 'refusal_then_server_error' (the same rows, then a StopFailure with any other
// error: a request that failed for another reason). The Start chooses the Claude plan and acknowledges its billing.
async function superviseCloud(w, saves, ending) {
  const work = await mkdtemp(path.join(tmpdir(), 'sm-cloud-native-'));
  let hookFile, toolFile, sessionId;
  const service = recoveryService({ engine: w.engine, attemptFiles: new AttemptFiles(work), connectors: { leaseHeld: () => false },
    readiness: async (bounded, options) => {
      bindPayer(options.payer, planSignIn);
      return { claude: { available: true, signedIn: true, signIn: planSignIn }, docker: { available: true } };
    },
    interactiveClaude: options => superviseClaude({ ...options, verify: async () => ({ result: { available: true, signedIn: true, signIn: planSignIn }, env: {}, helpers: {} }),
      executable: async () => 'mock.exe',
      launch(o) {
        const value = key => o.args[o.args.indexOf(key) + 1];
        sessionId = value('--session-id');
        hookFile = JSON.parse(readFileSync(value('--settings'), 'utf8')).hooks.Stop[0].hooks[0].args[1];
        toolFile = JSON.parse(readFileSync(value('--mcp-config'), 'utf8')).mcpServers.spiralmesh.args.at(-1);
        return { stop: async () => ({ writerStopped: true, writesSettled: true, commandsSettled: true }) };
      } }) });
  try {
    const started = await service.start(PERSON, w.id, { attemptId: w.attemptId, expectedRevision: w.engine.view(w.id).revision,
      controlledInterruption: false, claudeSignIn: 'plan', claudeBilling: 'plan' });
    assert.equal(started.started, true, JSON.stringify(started));
    const hook = e => nativeExchange(hookFile, 'hook', { sessionId, ...e });
    // A transcript audit as the hook reports it in Claude Code 2.1.332: PreToolUse sees the rows of earlier calls only, and
    // Stop sees every call followed by the final reply.
    const calls = [];
    const audit = (final, last = 'end_turn') => ({ complete: true, rows: calls.length + (final ? 1 : 0), unapproved: 0,
      last: final ? last : calls.length ? 'tool_use' : null, calls: [...calls] });
    const use = async (name, args = {}) => {
      const toolId = 'toolu_' + randomUUID(), key = toolKey(name, args);
      await hook({ event: 'PreToolUse', toolId, name, key, transcript: audit(false) });
      calls.push([toolId, key]);
      return nativeExchange(toolFile, 'tool', { name, args, toolUseId: toolId });
    };
    const sessionOpen = hook({ event: 'SessionStart', startup: true, selectedModel: SONNET });
    await nativeExchange(toolFile, 'tool', { inventory: 'tools/list' });
    await sessionOpen;
    await hook({ event: 'UserPromptSubmit', approvedPrompt: true });
    await use('spiralmesh_read_task');
    for (const content of saves) await use('spiralmesh_save_file', { path: 'index.js', content });
    const failed = { wrapped_refusal: 'invalid_request', refusal_then_unknown: 'unknown', refusal_then_server_error: 'server_error' }[ending];
    if (failed)
      assert.deepEqual(await hook({ event: 'StopFailure', error: failed, transcript: { ...audit(true), last: 'api_error', wrappedStop: 'refusal' } }), {});
    else assert.deepEqual(await hook({ event: 'Stop', stopReason: ending === 'refusal' ? 'refusal' : 'end_turn', transcript: audit(true, ending === 'refusal' ? 'refusal' : 'end_turn') }), {});
    // The service forgets the attempt once the engine has recorded its result and scheduled what follows.
    await until(() => !service.active(w.id, w.attemptId), 'the Claude Code result');
    await quiet(w.engine);
  } finally {
    await service.close();
    await rm(work, { recursive: true, force: true });
  }
}

test('the cloud card states the route, the shared provider and what each provider sees, and refuses every other configuration', docker, async t => {
  const sent = transport(t, { replacement: () => assert.fail('no request before Start') });
  const project = projectOf({ log: true });
  const { engine } = setup({ workers: { openai_compat: openaiCompat, anthropic } });
  const w = await workers(engine);
  const spec = cardSpec(project, w);
  const wrongModel = await engine.addConnection(PERSON, { kind: 'openai_compat', model: 'gpt-5.4-mini-2026-03-17', baseUrl: OPENAI, key: OPENAI_KEY, capabilities: ['build'] });
  const keyless = await engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: OPENAI_KEY, capabilities: ['build'] });
  await engine.forgetKey(PERSON, keyless.id);
  const sonnetReviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: SONNET, baseUrl: ANTHROPIC, key: ANTHROPIC_KEY, capabilities: ['review'] });
  // Review A, problem 2: each API worker holds exactly its own role (a connection added without a list gets both).
  const bothReplacement = await engine.addConnection(PERSON, { kind: 'openai_compat', model: SOL, baseUrl: OPENAI, key: OPENAI_KEY });
  const bothReviewer = await engine.addConnection(PERSON, { kind: 'anthropic', model: OPUS, baseUrl: ANTHROPIC, key: ANTHROPIC_KEY, capabilities: ['review', 'build'] });
  assert.deepEqual([bothReplacement.capabilities, bothReviewer.capabilities], [['build', 'review'], ['review', 'build']]);
  for (const change of [{ backups: [wrongModel.id] }, { backups: [keyless.id] }, { checker: sonnetReviewer.id }, { backups: [] },
    { backups: [bothReplacement.id] }, { checker: bothReviewer.id },
    { autoContinue: false }, { caps: { ...spec.caps, maxCalls: 4 } }, { caps: { ...spec.caps, maxCalls: 14 } }, { caps: { ...spec.caps, maxCostUsd: 0 } },
    { caps: { ...spec.caps, maxCostUsd: 51 } }, { caps: { ...spec.caps, maxRepairRounds: 2 } }, { caps: { ...spec.caps, maxMinutes: 31 } },
    { strictTotalSpend: true }, { controlledInterruption: 'yes' }]) {
    await assert.rejects(engine.createJob(PERSON, { ...spec, ...change }), e => ['BAD_JOB', 'ROUTE_NOT_BOUNDED'].includes(e.code), JSON.stringify(change));
  }
  const { job, card } = await engine.createJob(PERSON, spec);
  const text = card.lines.join('\n');
  assert.ok(card.lines.includes(CLOUD_SHARED_PROVIDER), 'the plain shared-provider sentence');
  assert.match(CLOUD_SHARED_PROVIDER, /both Anthropic models/);
  // beta.9: the sign-in is chosen at each Start and billed to that sign-in; nothing on the card caps Claude Code's own use.
  assert.match(text, /one Claude Code attempt that you start on this PC\. At each Start you choose how Claude Code signs in \(your Claude plan, your Anthropic API key in SPIRALMESH, or another sign-in set up in Claude Code\) and confirm how its use is billed\./);
  assert.match(text, /Claude Code’s own use is billed to that sign-in and never counts under the cap on this card\. SPIRALMESH cannot cap that spending; Stop, or the end of the 30 minutes, ends Claude Code’s session, and a request already sent may still be billed\./);
  assert.match(text, /What each provider sees\. The company behind Claude Code’s sign-in, through Claude Code: the task and the project copy in its own session\. That is Anthropic with a Claude plan or an Anthropic API key, or the company that provides another sign-in, such as Google Cloud, Microsoft for Microsoft Foundry or the organization that runs a Claude apps gateway; the launch record of each Start names the sign-in Claude Code reported right before that launch\./);
  // beta.9 fix review: the card's guarantee about fallbacks covers only the calls SPIRALMESH sends.
  assert.match(text, /The cap is never raised automatically, and SPIRALMESH never moves the calls it sends to another provider or a paid fallback\./);
  assert.doesNotMatch(text, /nothing switches to another provider/);
  assert.doesNotMatch(text, /subscription|usage credits are off|Anthropic meters|interactive Claude Code|Anthropic through Claude Code/i);
  // Every sentence about a cap names the calls SPIRALMESH sends, or says Claude Code's own use is outside it.
  for (const sentence of text.split(/(?<=\.)\s+/).filter(s => /\bcap\b/i.test(s)))
    assert.match(sentence, /calls SPIRALMESH sends|never counts under|cannot cap|not part of this cap|never raised|would pass the cap/, sentence);
  assert.match(text, /OpenAI gpt-6\.2-sol continues from exactly those saved files with your OpenAI API key/);
  assert.match(text, /the one repair round goes to gpt-6\.2-sol/);
  assert.match(text, /If Claude Code ends unfinished with its saved files captured intact \(an interruption, a turn that ends with the files unchanged, an exhausted quota or a lost worker\)/);
  assert.match(text, /If the outcome of its turn is uncertain, or its shutdown cannot be confirmed, the job holds with its last confirmed saved files and nothing is sent to another provider\./);
  assert.match(text, /OpenAI gpt-6\.2-sol through the API: the request and its examples, the editable files \(index\.js\) as last saved, the protected test files \(test\/index\.js, test\/log\.js\)/);
  assert.match(text, /No other project file, note, decision, earlier reply or command log is sent/);
  // Review A, problem 3: how failing output travels, and that findings travel on the continuation as well as a repair.
  assert.match(text, /the protected check results for those files, and the open findings for that version, from its failing checks or a review\. Each failing check is sent as printed, up to 1,200 characters of detail and 2,400 of output; when a test prints text from another project file, any run of 32 or more characters found in that file is withheld, but a shorter fragment can remain\./);
  assert.doesNotMatch(text, /on a repair the open findings/);
  assert.match(text, /at most 6 API calls that SPIRALMESH sends to OpenAI and Anthropic; \$2\.0000 for those calls; 30 minutes from Start; 1 repair round\. The cap covers only the calls SPIRALMESH sends: Claude Code’s own use is billed to its sign-in and never counts under it\./);
  assert.match(text, /gpt-6\.2-sol \$2 input, \$0\.1 cached input and \$10 output per million tokens on the standard tier, for inputs up to 100000 tokens; claude-opus-5-5 \$4 input and \$20 output/);
  assert.match(text, /Your providers bill your keys directly\. Claude Code’s own use is billed separately to its sign-in, even when that sign-in is your Anthropic API key in SPIRALMESH, and is not part of this cap\./);
  assert.match(text, /Who: Claude Code · claude-sonnet-5-5 builds\./);
  assert.doesNotMatch(text, /docs\/notes\.md|\$0 API|local backup|Ollama/);
  assert.deepEqual(job.recoveryTrial, { policy: 'rc-native-cloud-v1', controlledInterruption: false, primaryModel: SONNET,
    primaryProvider: 'anthropic_subscription', primarySignIn: 'chosen_at_each_start', primary: w.primary.id, backup: w.replacement.id, reviewer: w.reviewer.id,
    replacementModel: SOL, replacementProvider: 'openai_api', reviewerModel: OPUS, reviewerProvider: 'anthropic_api',
    maxNativeAttempts: 1, maxApiCalls: 6, maxApiUsd: 2, maxRepairRounds: 1, maxMinutes: 30, sharedInputs: job.recoveryTrial.sharedInputs });
  assert.deepEqual(job.cloudRoute.recoveryReady, true);
  assert.deepEqual(job.cloudRoute.remaining, { nativeLaunches: 1, apiCalls: 6, usd: '2.0000', minutes: 30, repairRounds: 1 });
  // Before any launch the page names the company behind the sign-in chosen at Start, not a company of its own choosing.
  assert.deepEqual(job.cloudRoute.destinations.map(d => [d.provider, d.route, d.model]), [['The company behind Claude Code’s sign-in',
    'Claude Code, signed in as you choose at each Start', SONNET], ['OpenAI', 'API with your key', SOL], ['Anthropic', 'API with your key', OPUS]]);
  // A key forgotten after approval: recovery is no longer ready, and the card says nothing different.
  await engine.forgetKey(PERSON, w.replacement.id);
  assert.equal(engine.view(job.id).cloudRoute.recoveryReady, false);
  assert.equal(sent.length, 0);
});

test('cross-company continuation: the replacement continues from the captured bytes, a late primary save changes nothing, and only approved inputs leave',
  docker, async t => {
    let release, arrived;
    const held = new Promise(resolve => { release = resolve; });
    const reached = new Promise(resolve => { arrived = resolve; });
    const w = await cloudJob(t, { project: projectOf({ log: true }), handlers: {
      gate: async (record, n) => { if (record.provider === 'openai' && n === 1) { arrived(); await held; } } } });
    // An unselected note kept in the project from an earlier job: never selected for this card.
    w.engine.state.projects['static-project-repair'] = { lessons: [{ id: 'note-earlier', fromJob: 'job-earlier', at: '2026-11-28T00:00:00.000Z',
      criterion: 'Earlier finding', failure: MARKER_NOTE, fix: MARKER_NOTE, fixedInVersion: 1, label: 'INFERRED', checked: 'earlier job', digest: 'd'.repeat(64) }] };
    const directory = await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
    await within(reached, 'the replacement request');
    let v = w.engine.view(w.id);
    const capture = (await w.engine.receipt(w.id)).events.find(e => e.type === 'terminal.files_captured');
    assert.equal(capture.data.status, 'captured');
    assert.equal(capture.data.hash, await sha256Hex(canonical({ 'index.js': PARTIAL })));
    assert.equal(v.cloudRoute.savedFiles.hash, capture.data.hash);
    // The former writer is fenced: its ordinary save is refused, and a later capture returns the recorded bytes.
    const LATE = 'module.exports=(a,b)=>a*b; // a late save after the fence\n';
    writeFileSync(path.join(directory, 'index.js'), LATE);
    assert.throws(() => w.files.observeSaved({ jobId: w.id, attemptId: w.attemptId, writesSettled: true, commandsSettled: true }), e => e.code === 'ATTEMPT_FENCED');
    const again = await w.files.fenceAndCapture({ jobId: w.id, attemptId: w.attemptId, reconcile: async () => assert.fail('no second reconciliation') });
    assert.equal(again.files['index.js'], PARTIAL);
    await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON, w.id, { attemptId: w.attemptId, expectedRevision: w.engine.view(w.id).revision,
      kind: 'completed', source: 'claude_code_interactive', nativeEvidence: evidence('stop'),
      reconcileAndCapture: async () => ({ status: 'captured', jobId: w.id, attemptId: w.attemptId, files: { ...w.project.files, 'index.js': LATE },
        digest: await digest({ ...w.project.files, 'index.js': LATE }) }) }), e => ['NOT_WAITING', 'STALE_REVISION'].includes(e.code));
    release();
    await quiet(w.engine);
    v = w.engine.view(w.id);
    assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
    // The replacement's request matches the primary's saved bytes and the current requirement revision.
    const [rep] = w.sent.filter(s => s.provider === 'openai');
    const repInputs = JSON.parse(rep.payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
    assert.deepEqual(repInputs.editableFiles, { 'index.js': PARTIAL });
    assert.equal(repInputs.snapshotSha256, capture.data.hash);
    assert.equal(repInputs.requirementRevision, v.requirementRevision);
    assert.equal(repInputs.protectedTests['test/index.js'], w.project.files['test/index.js']);
    assert.deepEqual(repInputs.protectedChecks.map(c => [c.command, c.status, Object.hasOwn(c, 'output')]),
      [['node test/index.js', 'failed', true], ['node test/log.js', 'passed', false]]);
    // The marker capture at the transport boundary: no marker in any outgoing body; the approved source is there.
    assert.equal(w.sent.length, 2);
    for (const s of w.sent) {
      for (const marker of [MARKER_FILE, MARKER_NOTE, MARKER_LOG])
        assert.ok(!s.raw.includes(marker) && !readable(s).includes(marker), s.provider + ' carried ' + marker);
      assert.ok(!s.raw.includes(OPENAI_KEY) && !s.raw.includes(ANTHROPIC_KEY), 'keys travel only in headers');
      assert.ok(readable(s).includes(JSON.stringify(w.project.files['test/index.js']).slice(1, -1)), 'the protected test travels');
    }
    assert.ok(readable(rep).includes(JSON.stringify(PARTIAL).slice(1, -1)), 'the saved bytes travel');
    assert.ok(!readable(rep).includes('a*b'), 'the late save never travels');
    const [rev] = w.sent.filter(s => s.provider === 'anthropic');
    const reviewed = reviewerInputs(rev.payload);
    // Review B, W3: exactly the editable files and the protected tests, in the files and in every file the schema allows.
    const approvedFiles = ['index.js', 'test/index.js', 'test/log.js'];
    assert.deepEqual(Object.keys(reviewed.files).sort(), approvedFiles);
    assert.deepEqual(Object.keys(reviewed.currentSource), ['index.js']);
    const enums = [...JSON.stringify(reviewed.responseSchema).matchAll(/"file":\{"type":"string","enum":(\[[^\]]*\])/g)].map(m => JSON.parse(m[1]).sort());
    assert.ok(enums.length >= 3);
    for (const list of enums) assert.deepEqual(list, approvedFiles);
    const [origin, version] = v.candidates;
    assert.equal(origin.attemptId, w.attemptId, 'the captured bytes are version 1, written by Claude Code');
    assert.equal(version.content, canonical({ 'index.js': PARTIAL.replace('a-b', 'a+b') }));
    assert.deepEqual([version.derivedFrom, version.provenance.originalHash, version.provenance.modifierAttemptId],
      [1, capture.data.hash, v.attempts.find(a => a.connectionId === w.replacement.id).id]);
    assert.equal(reviewed.versionSha256, version.hash, 'the review binds to the selected version');
    const reviewAttempt = v.attempts.find(a => a.action === 'review');
    assert.equal(reviewed.reviewBinding, w.engine.state.jobs[w.id].attempts.find(a => a.id === reviewAttempt.id).packet.reviewBundle.binding);
    assert.equal(v.acceptance.candidateHash, version.hash);
    assert.equal(v.acceptance.reviewModel ?? v.acceptance.reviewerModel, OPUS);
    // The approved-input request is bound in the receipt; the full packet held by the engine still carries two of the markers.
    const receipt = await w.engine.receipt(w.id);
    const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
    assert.equal(verified.ok, true, JSON.stringify(verified));
    for (const key of [OPENAI_KEY, ANTHROPIC_KEY]) assert.ok(!JSON.stringify(receipt).includes(key) && !JSON.stringify(v).includes(key), 'no key in the receipt or the job view');
    const apiAttempts = receipt.attempts.filter(a => a.cloudInputs);
    assert.equal(apiAttempts.length, 2);
    for (const a of apiAttempts) {
      const packetText = JSON.stringify(a.packet);
      assert.ok(packetText.includes(MARKER_FILE) && packetText.includes(MARKER_LOG), 'control: the markers were in the job data');
      assert.equal(a.cloudRequest.inputsDigest, await digest(a.cloudInputs));
      assert.equal(receipt.events.find(e => e.type === 'attempt.queued' && e.data.attemptId === a.id).data.requestDigest, a.cloudRequest.requestDigest);
    }
    assert.deepEqual(receipt.trialUsage, { nativeAttempts: 1, nativeLaunchIntents: 1, apiCalls: 2, replacementCalls: 1, reviewerCalls: 1, remainingApiCalls: 4 });
    assert.equal(receipt.costs.repairRounds, 0, 'continuing the saved bytes is not the repair round');
    assert.deepEqual(receipt.events.find(e => e.type === 'continuation.planned').data,
      { version: 1, hash: capture.data.hash, from: w.attemptId, after: 'protected_checks_failed' });
    assert.equal(receipt.attempts[0].costState, 'terminal_usage_unobserved', 'subscription use is not an API charge');
    assert.ok(Number(receipt.costs.spentUsd) > 0);
    for (const [reason, change] of [
      ['CLOUD_REQUEST', r => { r.attempts.find(a => a.cloudInputs?.role === 'replacement').cloudInputs.editableFiles['index.js'] = PARTIAL + '// extra\n'; }],
      ['CLOUD_REQUEST', r => { r.attempts.find(a => a.cloudInputs?.role === 'replacement').cloudInputs.protectedTests['docs/notes.md'] = 'x'; }],
      ['CLOUD_REQUEST', r => { const a = r.attempts.find(x => x.cloudInputs?.role === 'replacement'); a.cloudInputs.note = MARKER_NOTE; }],
      ['CLOUD_REQUEST', r => { r.events.find(e => e.type === 'attempt.queued' && e.data.inputsDigest).data.requestDigest = '0'.repeat(64); }],
      // A consistent forger: other saved bytes with every digest, request bound and queued event recomputed. Only the
      // rule that the snapshot is the captured bytes this attempt continued refuses it.
      ['CLOUD_REQUEST', async r => {
        const a = r.attempts.find(x => x.cloudInputs?.role === 'replacement');
        a.cloudInputs.editableFiles = { 'index.js': LATE };
        a.cloudInputs.snapshotSha256 = a.cloudRequest.snapshotSha256 = await sha256Hex(canonical(a.cloudInputs.editableFiles));
        const request = cloudRequest(a.cloudInputs);
        a.cloudRequest.inputsDigest = await digest(a.cloudInputs);
        a.cloudRequest.requestDigest = requestDigest(request);
        a.promptBytes = Buffer.byteLength(request.system) + Buffer.byteLength(request.user) + 1024;
        Object.assign(r.events.find(e => e.type === 'attempt.queued' && e.data.attemptId === a.id).data,
          { inputsDigest: a.cloudRequest.inputsDigest, requestDigest: a.cloudRequest.requestDigest });
      }],
      ['RECOVERY_TRIAL_USAGE', r => { r.trialUsage.apiCalls = 1; }],
      ['RECOVERY_TRIAL_USAGE', r => { r.recoveryTrial.maxApiUsd = 20; r.events.find(e => e.type === 'job.created').data.recoveryTrial.maxApiUsd = 20; }],
    ]) {
      const result = await verifyReceipt(await resealed(receipt, change));
      assert.deepEqual([result.ok, result.reason], [false, reason]);
    }
  });

test('a verified no-change ends the one Claude Code attempt: the replacement continues from the unchanged files', docker, async t => {
  const w = await cloudJob(t);
  await primaryEnds(w, 'no_change', {}, { proof: evidence('stop', []) });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const [rep] = w.sent.filter(s => s.provider === 'openai');
  const inputs = JSON.parse(rep.payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
  assert.deepEqual(inputs.editableFiles, { 'index.js': w.project.files['index.js'] });
  assert.equal(inputs.checksStatus, 'failed', 'the baseline run is the check evidence of the unchanged files');
  assert.deepEqual(v.candidates.map(c => c.connectionId), [w.replacement.id]);
  assert.ok(v.handoffs.some(h => h.reason === 'cross-company continuation after a verified no-change'));
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

// beta.7 (eeb0423): a Claude Code completion whose capture holds exactly the approved files (an edit saved, then saved back)
// makes no version and goes on as after a verified no-change. On the cloud card that is the replacement, and the handoff
// names which ending it was. The controlled interruption test admits no unchanged ending (Codex's acceptance point R1), so
// there it holds, and nothing goes to another provider.
test('a completion that saved the approved files back makes no version and continues to the replacement; the interruption test holds it', docker, async t => {
  const w = await cloudJob(t);
  const approved = canonical({ 'index.js': w.project.files['index.js'] });
  await primaryEnds(w, 'completed', { 'index.js': w.project.files['index.js'] }, { proof: evidence('stop') });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.events.filter(e => e.type === 'candidate.identical_approved').map(e => e.data), [{ attemptId: w.attemptId, hash: await sha256Hex(approved) }]);
  assert.deepEqual(v.candidates.map(c => c.connectionId), [w.replacement.id], 'no version from Claude Code');
  assert.deepEqual(v.handoffs.map(h => [h.to, h.reason]), [[w.replacement.id, 'cross-company continuation after a completion that left the approved files unchanged']]);
  const [rep] = w.sent.filter(s => s.provider === 'openai');
  assert.deepEqual(JSON.parse(rep.payload.messages[1].content.slice('APPROVED INPUTS:\n'.length)).editableFiles, { 'index.js': w.project.files['index.js'] });
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  t.mock.restoreAll();
  const controlled = await cloudJob(t, { spec: { controlledInterruption: true }, handlers: { replacement: () => assert.fail('nothing goes to another provider') } });
  await primaryEnds(controlled, 'completed', { 'index.js': controlled.project.files['index.js'] }, { proof: evidence('stop') });
  await quiet(controlled.engine);
  const held = controlled.engine.view(controlled.id);
  assert.deepEqual([held.status, held.blocked.reason, held.handoffs.length, held.candidates.length, controlled.sent.length],
    ['paused', 'native_no_change', 0, 0, 0], JSON.stringify(held.blocked));
  const heldReceipt = await controlled.engine.receipt(controlled.id);
  assert.equal(heldReceipt.events.filter(e => e.type === 'candidate.identical_approved').length, 1);
  assert.equal((await verifyReceipt(heldReceipt, controlled.engine.checkpoint(controlled.id))).ok, true);
});

// beta.7 and beta.8 on the cloud card, through the real recovery service and supervisor: a verified no-change and a
// completion that saves the approved files back hand exactly the unchanged files to the replacement, with no version and
// no draft of Claude Code; a provider refusal, also inside Claude Code's own API error, holds with no handoff, no call and
// no retry. Each receipt names the deciding supervisor path on the attempt, its fence and its evidence.
for (const [label, saves, kind, reason] of [
  ['reads the task and saves nothing (a verified no-change)', [], 'no_change', 'cross-company continuation after a verified no-change'],
  ['saves an edit, then saves the approved bytes back', ['module.exports=(a,b)=>a*b;\n', 'module.exports=(a,b)=>a-b;\n'], 'completed',
    'cross-company continuation after a completion that left the approved files unchanged']]) {
  test('through the real supervisor, a Claude Code turn that ' + label + ' continues to the replacement with no version of the unchanged files', docker, async t => {
    const w = await cloudJob(t, { claim: false });
    await superviseCloud(w, saves, 'stop');
    const v = w.engine.view(w.id);
    assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
    const receipt = await w.engine.receipt(w.id);
    const approved = await sha256Hex(canonical({ 'index.js': w.project.files['index.js'] }));
    const primary = receipt.attempts.find(a => a.id === w.attemptId);
    assert.deepEqual([primary.state, primary.nativeInterruption.kind, primary.nativeInterruption.decidedBy, primary.nativeEvidence.decidedBy],
      ['executed', kind, 'stop', 'stop']);
    assert.deepEqual(receipt.events.filter(e => e.type === 'terminal.writer_fenced').map(e => e.data.decidedBy), ['stop']);
    assert.deepEqual(receipt.events.filter(e => e.type === (kind === 'no_change' ? 'terminal.no_change' : 'candidate.identical_approved'))
      .map(e => [e.data.attemptId, e.data.hash]), [[w.attemptId, approved]]);
    assert.deepEqual(receipt.candidates.map(c => c.connectionId), [w.replacement.id], 'no version of Claude Code');
    assert.ok(receipt.candidates.every(c => c.hash !== approved && !c.provenance), 'no version holds or derives from the unchanged files');
    assert.equal(receipt.unfinishedDraft, undefined, 'no draft of Claude Code');
    assert.deepEqual(receipt.handoffs.map(h => [h.to, h.reason]), [[w.replacement.id, reason]]);
    const [rep] = w.sent.filter(s => s.provider === 'openai');
    assert.deepEqual(JSON.parse(rep.payload.messages[1].content.slice('APPROVED INPUTS:\n'.length)).editableFiles, { 'index.js': w.project.files['index.js'] });
    assert.deepEqual([receipt.trialUsage.nativeLaunchIntents, receipt.trialUsage.replacementCalls, receipt.trialUsage.reviewerCalls], [1, 1, 1]);
    const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
    assert.equal(verified.ok, true, JSON.stringify(verified));
  });
}

// beta.9: the launch record and the evidence name the sign-in Claude Code reported at the launch-time check, as optional
// fields (the way decidedBy was added). The receipt binds them to each other; it cannot see the sign-in itself, so two
// consistent records of another valid sign-in still verify. Each altered receipt is resealed, so only the rule under test
// can refuse it.
test('through the real supervisor, the launch record and the evidence name the launch-time sign-in, and the receipt binds them to each other', docker, async t => {
  const w = await cloudJob(t, { claim: false });
  await superviseCloud(w, [], 'stop');
  // After the launch the job page names where Claude Code sent the task: the service of the sign-in its launch record names.
  assert.deepEqual(w.engine.view(w.id).cloudRoute.destinations[0], { provider: 'Anthropic',
    route: 'Claude Code, signed in with a Claude plan (Max), as Claude Code reported right before its launch', model: SONNET, receives: ['the task and the project copy in its own Claude Code session'] });
  const receipt = await w.engine.receipt(w.id);
  const launchOf = r => r.events.find(e => e.type === 'trial.native_launch_intent' && e.data.attemptId === w.attemptId);
  const fenceOf = r => r.events.find(e => e.type === 'terminal.writer_fenced' && e.data.attemptId === w.attemptId);
  const primaryOf = r => r.attempts.find(a => a.id === w.attemptId);
  // beta.9: the launch record and the evidence also name the choice whose billing the person acknowledged at that Start.
  assert.deepEqual([launchOf(receipt).data, primaryOf(receipt).nativeEvidence.signIn, fenceOf(receipt).data.nativeEvidence.signIn,
    primaryOf(receipt).nativeEvidence.billingAcknowledged, fenceOf(receipt).data.nativeEvidence.billingAcknowledged],
    [{ attemptId: w.attemptId, signIn: planSignIn, billingAcknowledged: 'plan' }, planSignIn, planSignIn, 'plan', 'plan']);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  assert.equal((await verifyReceipt(await resealed(receipt, () => {}))).ok, true, 'the resealed control verifies');
  const bedrock = { kind: 'other', via: 'third_party', provider: 'bedrock', billing: 'per_use', biller: 'aws', plan: null };
  // The evidence travels on the attempt and on its fence, which must stay equal, so both copies change together.
  const evidenceField = (key, value) => r => {
    for (const proof of [primaryOf(r).nativeEvidence, fenceOf(r).data.nativeEvidence]) { if (value === undefined) delete proof[key]; else proof[key] = value; }
  };
  const evidenceSignIn = signIn => evidenceField('signIn', signIn);
  const policies = r => [r.recoveryTrial, r.events.find(e => e.type === 'job.created').data.recoveryTrial];
  for (const [label, reason, change] of [
    ['evidence that names another sign-in than its launch record', 'NATIVE_CAPTURE', evidenceSignIn(bedrock)],
    ['evidence that names no sign-in while its launch record names one', 'NATIVE_CAPTURE', evidenceSignIn(undefined)],
    ['a launch record that names no sign-in while the evidence names one', 'RECOVERY_TRIAL_USAGE', r => { delete launchOf(r).data.signIn; }],
    ['a launch record that names a malformed sign-in', 'RECOVERY_TRIAL_USAGE', r => { launchOf(r).data.signIn = { ...planSignIn, billing: 'per_use' }; }],
    ['a launch record that names a sign-in with an extra field', 'RECOVERY_TRIAL_USAGE', r => { launchOf(r).data.signIn = { ...planSignIn, account: 'synthetic' }; }],
    // The acknowledged choice: on every launch of a card made with the sign-in choice, fitting the sign-in, and the same in
    // the evidence; never on a card made before the choice.
    ['evidence that names no acknowledged choice while its launch record names one', 'NATIVE_CAPTURE', evidenceField('billingAcknowledged', undefined)],
    ['evidence that names another acknowledged choice than its launch record', 'NATIVE_CAPTURE', evidenceField('billingAcknowledged', 'other')],
    ['a launch record that names no acknowledged choice', 'RECOVERY_TRIAL_USAGE', r => { delete launchOf(r).data.billingAcknowledged; }],
    ['a launch record whose acknowledged choice the sign-in does not fit', 'RECOVERY_TRIAL_USAGE', r => { launchOf(r).data.billingAcknowledged = 'other'; }],
    ['a launch record that names an unknown choice', 'RECOVERY_TRIAL_USAGE', r => { launchOf(r).data.billingAcknowledged = 'PLAN'; }],
    ['an acknowledged launch on a card made before the sign-in choice', 'RECOVERY_TRIAL_USAGE', r => { for (const p of policies(r)) delete p.primarySignIn; }],
    ['a card that names another sign-in rule', 'RECOVERY_TRIAL_USAGE', r => { for (const p of policies(r)) p.primarySignIn = 'chosen_at_creation'; }],
    // The same with no acknowledgment anywhere, so that only the rule itself can refuse it.
    ['a card that names another sign-in rule, with no acknowledgment anywhere', 'RECOVERY_TRIAL_USAGE', r => {
      for (const p of policies(r)) p.primarySignIn = 'chosen_at_creation';
      delete launchOf(r).data.billingAcknowledged;
      evidenceField('billingAcknowledged', undefined)(r);
    }],
  ]) {
    const result = await verifyReceipt(await resealed(receipt, change));
    assert.deepEqual([result.ok, result.reason], [false, reason], label + ': ' + JSON.stringify(result));
  }
  assert.equal((await verifyReceipt(await resealed(receipt, r => { launchOf(r).data.signIn = bedrock; launchOf(r).data.billingAcknowledged = 'other';
    evidenceSignIn(bedrock)(r); evidenceField('billingAcknowledged', 'other')(r); }))).ok, true, 'another sign-in, acknowledged as another sign-in');
});

test('the engine records a launch sign-in and the acknowledged choice on a card made with the sign-in choice, only as valid records, and admits evidence only with its launch record\'s', docker, async t => {
  const w = await cloudJob(t, { claim: false });
  // A sign-in that is not a valid record, or a launch without both records, or with an acknowledged choice the sign-in does
  // not fit, is refused.
  for (const [signIn, billingAcknowledged] of [[{ ...planSignIn, plan: 'starter' }, 'plan'], [{ ...planSignIn, extra: 1 }, 'plan'], [null, 'plan'], ['plan', 'plan'],
      [planSignIn, undefined], [undefined, 'plan'], [undefined, undefined], [planSignIn, 'api_key'], [planSignIn, 'other'], [planSignIn, 'Plan'], [planSignIn, null]])
    await assert.rejects(w.engine.claimNativeTrialStart(w.id, w.attemptId, { signIn, billingAcknowledged }), { code: 'BAD_CONTENT' },
      JSON.stringify([signIn, billingAcknowledged]));
  assert.equal(w.engine.state.jobs[w.id].events.filter(e => e.type === 'trial.native_launch_intent').length, 0, 'nothing claimed');
  await w.engine.claimNativeTrialStart(w.id, w.attemptId, planClaim);
  assert.deepEqual(w.engine.state.jobs[w.id].events.find(e => e.type === 'trial.native_launch_intent').data, { attemptId: w.attemptId, ...planClaim });
  // Evidence naming another sign-in, another acknowledged choice, or neither, is refused before anything is captured; the
  // attempt stays as it was.
  const without = (...keys) => { const proof = evidence(); for (const key of keys) delete proof[key]; return proof; };
  for (const proof of [{ ...evidence(), signIn: { ...planSignIn, plan: 'pro' } }, without('signIn', 'billingAcknowledged'), without('billingAcknowledged'),
      { ...evidence(), billingAcknowledged: 'other' }])
    await assert.rejects(w.engine.receiveFilesystemInterruption(PERSON, w.id, { attemptId: w.attemptId, expectedRevision: w.engine.view(w.id).revision,
      kind: 'completed', source: 'claude_code_interactive', nativeEvidence: proof, reconcileAndCapture: () => assert.fail('a refused signal captures nothing') }),
    { code: 'BAD_CONTENT' }, JSON.stringify([proof.signIn, proof.billingAcknowledged]));
  assert.equal(w.engine.view(w.id).attempts.find(a => a.id === w.attemptId).state, 'sent');
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence() });
  const admitted = w.engine.view(w.id).attempts.find(a => a.id === w.attemptId).nativeEvidence;
  assert.deepEqual([admitted.signIn, admitted.billingAcknowledged], [planSignIn, 'plan']);
});

for (const [label, ending, decidedBy] of [['ends its final reply with a refusal', 'refusal', 'stop'],
  ['is refused inside Claude Code\'s own API error', 'wrapped_refusal', 'stop_failure']]) {
  test('through the real supervisor, a Claude Code turn that ' + label + ' holds on the cloud card: no handoff, no call and no retry', docker, async t => {
    const w = await cloudJob(t, { claim: false, handlers: { replacement: () => assert.fail('no replacement call'), reviewer: () => assert.fail('no review') } });
    await superviseCloud(w, [], ending);
    const check = async engine => {
      const job = engine.state.jobs[w.id], v = engine.view(w.id), at = job.attempts.find(a => a.id === w.attemptId);
      assert.deepEqual([at.state, at.error?.kind, at.nativeInterruption.kind, at.nativeInterruption.decidedBy, at.nativeEvidence?.decidedBy, at.nativeEvidence?.model],
        ['failed', 'safety_refusal', 'safety_refusal', decidedBy, decidedBy, SONNET]);
      assert.deepEqual([v.status, v.blocked?.reason, job.dispatchRestriction?.kind, v.handoffs.length, v.candidates.length, v.trialUsage.nativeLaunchIntents],
        ['paused', 'safety_refusal', 'safety_refusal', 0, 0, 1], JSON.stringify(v.blocked));
      await assert.rejects(engine.retry(PERSON, w.id, rev(engine, w.id)), { code: 'CONNECTION_NOT_ALLOWED' });
      await assert.rejects(engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: w.replacement.id, ...rev(engine, w.id) }), { code: 'NOT_WAITING' });
      await quiet(engine);
      const receipt = await engine.receipt(w.id);
      assert.deepEqual(receipt.events.filter(e => e.type === 'terminal.writer_fenced').map(e => e.data.decidedBy), [decidedBy]);
      const verified = await verifyReceipt(receipt, engine.checkpoint(w.id));
      assert.equal(verified.ok, true, JSON.stringify(verified));
    };
    await check(w.engine);
    // Reopened, the job keeps the refusal and its restriction, and still sends nothing.
    const store = new MemoryStore();
    store.data = structuredClone(w.store.data);
    const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
    await fresh.engine.init();
    await quiet(fresh.engine);
    await check(fresh.engine);
    assert.equal(w.sent.length, 0);
  });
}

// The integration review, problem 2: only StopFailure invalid_request after the refusal's own error row is a refusal
// (4461ec1). A refused reply followed by any other failed request is an uncertain ending, which the cloud card holds
// (review B, problem 2): no refusal restriction, no handoff to another provider and no API call, and the ordinary Retry
// finds no second Claude Code launch. On 399b184, cut from a6a03f5, the 'unknown' case held as a safety refusal.
for (const [label, ending] of [['an unknown failure', 'refusal_then_unknown'], ['a server error', 'refusal_then_server_error']]) {
  test('through the real supervisor, a refused reply followed by ' + label + ' holds as uncertain on the cloud card: no refusal restriction and no handoff', docker, async t => {
    const w = await cloudJob(t, { claim: false, handlers: { replacement: () => assert.fail('no replacement call'), reviewer: () => assert.fail('no review') } });
    await superviseCloud(w, [], ending);
    const check = async engine => {
      const job = engine.state.jobs[w.id], v = engine.view(w.id), at = job.attempts.find(a => a.id === w.attemptId);
      assert.deepEqual([at.state, at.error?.kind, at.nativeInterruption.kind, at.nativeInterruption.decidedBy],
        ['uncertain', 'uncertain', 'uncertain', 'stop_failure']);
      assert.deepEqual([v.status, v.blocked?.reason, job.dispatchRestriction, v.handoffs.length, v.candidates.length, v.trialUsage.nativeLaunchIntents],
        ['paused', 'uncertain', undefined, 0, 0, 1], JSON.stringify(v.blocked));
      assert.match(v.blocked.detail, /^Claude Code stopped, but the outcome of its last turn is uncertain/);
      await assert.rejects(engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: w.replacement.id, ...rev(engine, w.id) }), { code: 'NOT_WAITING' });
      const receipt = await engine.receipt(w.id);
      assert.deepEqual(receipt.events.filter(e => e.type === 'terminal.writer_fenced').map(e => e.data.decidedBy), ['stop_failure']);
      const verified = await verifyReceipt(receipt, engine.checkpoint(w.id));
      assert.equal(verified.ok, true, JSON.stringify(verified));
    };
    await check(w.engine);
    // Reopened, the job is the same. Retry, which a refusal's restriction refuses, is accepted and finds no second launch.
    const store = new MemoryStore();
    store.data = structuredClone(w.store.data);
    const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
    await fresh.engine.init();
    await quiet(fresh.engine);
    await check(fresh.engine);
    await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
    await quiet(fresh.engine);
    assert.deepEqual([fresh.engine.view(w.id).blocked?.reason, fresh.engine.state.jobs[w.id].dispatchRestriction], ['native_attempt_limit', undefined]);
    assert.equal(w.sent.length, 0);
  });
}

// The release lead's decision for every builder (an attempt that changes nothing never authors an accepted
// version), here for gpt-6.2-sol. A reply whose edits leave exactly the approved files makes no version, no check run and
// no review; its marker names those bytes and the attempt stays executed. With no version the job holds and says so, and
// only the person's next permitted attempt sends another request. On the merge before this rule (2316779) the reply
// became version 1, authored by the replacement.
test('a replacement reply that leaves the approved files unchanged makes no version, check run or review; the job holds until the person starts the next attempt', docker, async t => {
  const w = await cloudJob(t, { handlers: { replacement: (inputs, n) => n === 1 ? { tool: 'check_edit', edits: [] } : replacementReply(inputs) } });
  await primaryEnds(w, 'no_change', {}, { proof: evidence('stop', []) });
  await quiet(w.engine);
  let v = w.engine.view(w.id);
  const approved = await sha256Hex(canonical({ 'index.js': w.project.files['index.js'] }));
  assert.deepEqual([v.status, v.blocked?.reason, v.candidates.length, v.checkRuns.length, v.reviews.length, w.sent.map(s => s.provider)],
    ['paused', 'approved_files_unchanged', 0, 0, 0, ['openai']], JSON.stringify(v.blocked));
  const returned = v.attempts.find(a => a.connectionId === w.replacement.id);
  assert.deepEqual([returned.action, returned.state], ['build', 'executed']);
  let receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.events.filter(e => e.type === 'candidate.identical_approved').map(e => e.data),
    [{ attemptId: returned.id, hash: approved }]);
  assert.equal(receipt.unfinishedDraft, undefined, 'no draft of either builder');
  assert.match(v.summary.happening, /the builder returned the approved files unchanged, so no version exists/);
  let verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(w.sent.map(s => s.provider), ['openai', 'openai', 'anthropic']);
  assert.deepEqual(v.candidates.map(c => [c.connectionId, c.hash === approved]), [[w.replacement.id, false]]);
  receipt = await w.engine.receipt(w.id);
  verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // The record binds the marker to that reply: once, after its dispatch, for the approved bytes, from a build that
  // returned exactly those files; a review attempt never carries one.
  const at = id => r => r.attempts.find(a => a.id === id);
  const marker = r => r.events.find(e => e.type === 'candidate.identical_approved');
  const review = receipt.attempts.find(a => a.action === 'review');
  for (const [label, change] of [
    ['the marker naming other bytes', r => { marker(r).data.hash = '0'.repeat(64); }],
    ['the marker repeated', r => { const i = r.events.indexOf(marker(r)); r.events.splice(i + 1, 0, structuredClone(r.events[i])); }],
    ['the marker before its attempt was issued', r => { const i = r.events.indexOf(marker(r)), e = r.events.splice(i, 1)[0];
      r.events.splice(r.events.findIndex(x => x.type === 'attempt.queued' && x.data.attemptId === returned.id), 0, e); }],
    ['the marker naming the review attempt', r => { marker(r).data.attemptId = review.id; }],
    ['the marker naming a review whose recorded reply holds the approved files', r => { marker(r).data.attemptId = review.id;
      at(review.id)(r).output = JSON.stringify({ candidate: canonical({ 'index.js': w.project.files['index.js'] }) }); }],
    // Mutation run 1, survivor M35: only the action rule refuses this one, a marker after the review that names it.
    ['the marker after a review, naming it, whose recorded reply holds the approved files', r => { const m = marker(r);
      r.events.splice(r.events.indexOf(m), 1); r.events.push(m); m.data.attemptId = review.id;
      at(review.id)(r).output = JSON.stringify({ candidate: canonical({ 'index.js': w.project.files['index.js'] }) }); }],
    ['the reply naming other files', r => { at(returned.id)(r).output = JSON.stringify({ ...JSON.parse(at(returned.id)(r).output), candidate: canonical({ 'index.js': 'module.exports=(a,b)=>a*b;\n' }) }); }],
    ['the attempt recorded as failed', r => { at(returned.id)(r).state = 'failed'; }],
  ]) {
    // Resealed with the events renumbered, so only the marker rule can refuse it.
    const result = await verifyReceipt(await resealed(receipt, async r => { await change(r); r.events.forEach((e, i) => { e.seq = i + 1; }); }));
    assert.deepEqual([result.ok, result.reason], [false, 'APPROVED_FILES_MARKER'], label + ': ' + JSON.stringify(result));
  }
  // A reply too long to store whole is bound by the approved files of its packet alone.
  const truncated = await verifyReceipt(await resealed(receipt, r => { Object.assign(at(returned.id)(r), { output: '{"ack":"', outputTruncated: true }); }));
  assert.equal(truncated.ok, true, JSON.stringify(truncated));
});

// After a grounded review finding the card's repair round is used. A repair that edits the reviewed version back to the
// approved files makes no version, and the owner decides with the review it did not resolve.
test('a replacement repair that returns the approved files after a review finding goes to the owner decision with that review', docker, async t => {
  const finding = { a_entry: { file: 'index.js', line: 2 }, b_divergence: { file: 'index.js', line: 2, end_line: 2 },
    c_destination: { file: 'index.js', line: 2, place: 'at' }, criterion: REQUEST, observed: 'Adding the numeric strings "2" and "3" joins them into "23".',
    required_change: 'Convert both inputs to numbers before adding them.', witness: 'additional counterexample' };
  const back = { tool: 'check_edit', edits: [{ path: 'index.js', find: '// Sum of two inputs: started by the primary, not finished.\n', replace: '' },
    { path: 'index.js', find: 'a+b', replace: 'a-b' }] };
  const w = await cloudJob(t, { handlers: { replacement: (inputs, n) => n === 1 ? replacementReply(inputs) : back,
    reviewer: payload => ({ decision: 'fail', findings: [finding], reviewBinding: reviewerInputs(payload).reviewBinding }) } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id), decision = v.decisions.at(-1), review = v.reviews.at(-1);
  assert.deepEqual([v.status, decision.kind, decision.version, v.usage.repairRounds, review.version, review.verdict], ['needs_decision', 'disagreement', 2, 1, 2, 'fail'], JSON.stringify(v.blocked));
  assert.deepEqual(decision.positions.map(p => p.principalId), [review.reviewerPrincipal, v.candidates[1].authorPrincipal], 'the review it did not resolve');
  assert.deepEqual(v.candidates.map(c => c.version), [1, 2]);
  assert.deepEqual(w.sent.map(s => s.provider), ['openai', 'anthropic', 'openai']);
  const receipt = await w.engine.receipt(w.id);
  assert.equal(receipt.events.filter(e => e.type === 'candidate.identical_approved').length, 1);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
});

// While gpt-6.2-sol continues Claude Code's saved version, a reply that edits it back to the approved files is no version:
// the job takes the card's repair round, as after an identical resubmission, and the replacement repairs that version.
test('a replacement that edits the saved version back to the approved files takes the repair round and repairs that version', docker, async t => {
  const revert = { tool: 'check_edit', edits: [{ path: 'index.js', find: '// Sum of two inputs: started by the primary, not finished.\n', replace: '' }] };
  const w = await cloudJob(t, { handlers: { replacement: (inputs, n) => n === 1 ? revert : replacementReply(inputs) } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const approved = await sha256Hex(canonical({ 'index.js': w.project.files['index.js'] }));
  const [first, second] = v.attempts.filter(a => a.connectionId === w.replacement.id);
  assert.deepEqual([first.action, first.version, second.action, second.version], ['fix', 1, 'fix', 1]);
  assert.deepEqual(v.candidates.map(c => [c.version, c.attemptId]), [[1, w.attemptId], [2, second.id]]);
  assert.ok(v.candidates.every(c => c.hash !== approved));
  const receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.events.filter(e => e.type === 'candidate.identical_approved').map(e => e.data), [{ attemptId: first.id, hash: approved }]);
  assert.deepEqual(receipt.events.filter(e => e.type === 'repair.round').map(e => [e.data.after, e.data.version]), [['identical_approved', 1]]);
  assert.deepEqual([receipt.costs.repairRounds, receipt.trialUsage.replacementCalls, receipt.trialUsage.reviewerCalls], [1, 2, 1]);
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// The card's repair round is used, and the replacement's repair edits the failing version back to the approved files: no
// new version; the owner decides with the failing checks it did not resolve. A failing version the replacement did write
// is still its version, and the record refuses that version restated to the approved bytes.
test('a replacement repair that returns the approved files after the round is used goes to the owner decision with no new version', docker, async t => {
  const w = await cloudJob(t, { handlers: { replacement: () => ({ tool: 'check_edit', edits: [{ path: 'index.js', find: 'a*b', replace: 'a-b' }] }) } });
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a*b;\n' }, { proof: evidence('stop') });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked?.kind, v.decisions.at(-1).kind, v.decisions.at(-1).version, v.usage.repairRounds], ['needs_decision', 'disagreement', 'disagreement', 1, 1]);
  assert.deepEqual(v.candidates.map(c => c.attemptId), [w.attemptId]);
  assert.deepEqual(w.sent.map(s => s.provider), ['openai'], 'nothing reviewed');
  const receipt = await w.engine.receipt(w.id);
  const fix = receipt.attempts.find(a => a.connectionId === w.replacement.id);
  assert.deepEqual(receipt.events.filter(e => e.type === 'candidate.identical_approved').map(e => e.data.attemptId), [fix.id]);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  t.mock.restoreAll();
  const red = await cloudJob(t, { handlers: { replacement: () => ({ tool: 'check_edit', edits: [{ path: 'index.js', find: 'a*b', replace: 'a/b' }] }) } });
  await primaryEnds(red, 'completed', { 'index.js': 'module.exports=(a,b)=>a*b;\n' }, { proof: evidence('stop') });
  await quiet(red.engine);
  const failing = await red.engine.receipt(red.id);
  assert.deepEqual([failing.job.status, failing.candidates.map(c => c.connectionId)], ['needs_decision', [red.primary.id, red.replacement.id]]);
  assert.equal((await verifyReceipt(failing, red.engine.checkpoint(red.id))).ok, true);
  const restated = await resealed(failing, async r => {
    const content = canonical({ 'index.js': red.project.files['index.js'] }), hash = await sha256Hex(content);
    const v2 = r.candidates[1], old = v2.hash;
    Object.assign(v2, { content, hash });
    for (const e of r.events) if (e.data?.hash === old) e.data.hash = hash;
    for (const run of r.checkRuns) if (run.candidateHash === old) run.candidateHash = hash;
  });
  const result = await verifyReceipt(restated);
  assert.deepEqual([result.ok, result.reason], [false, 'APPROVED_FILES_AUTHORED'], JSON.stringify(result));
});

test('a completed, passing Claude Code result goes straight to the Anthropic reviewer and is accepted with no replacement call', docker, async t => {
  const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('no replacement call') } });
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence('stop') });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(w.sent.map(s => s.provider), ['anthropic']);
  assert.deepEqual([v.acceptance.authorModel, v.acceptance.reviewerModel], [SONNET, OPUS]);
  assert.deepEqual(v.trialUsage, { nativeAttempts: 1, nativeLaunchIntents: 1, apiCalls: 1, replacementCalls: 0, reviewerCalls: 1, remainingApiCalls: 5 });
  assert.equal(v.cloudRoute.nextWorker, null);
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

// The integration review, problem 1: every cloud card is created under the rule that no attempt authors the approved files,
// so its receipt names the rule in the hash-chained job.created record, and a cloud receipt
// that names none or another is refused. The restated-version tests in this file show the rule refusing a version.
test('a cloud receipt names the every-attempt rule in its job.created record; one that names none or another is refused', docker, async t => {
  const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('no replacement call') } });
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence('stop') });
  await quiet(w.engine);
  assert.equal(w.engine.view(w.id).status, 'complete');
  const receipt = await w.engine.receipt(w.id);
  const created = r => r.events.find(e => e.type === 'job.created');
  assert.equal(created(receipt).data.approvedFilesRule, 'every-attempt');
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  assert.equal((await verifyReceipt(await resealed(receipt, () => {}))).ok, true, 'the resealed control verifies');
  for (const [label, change] of [['names no rule', r => { delete created(r).data.approvedFilesRule; }],
    ['names another rule', r => { created(r).data.approvedFilesRule = 'claude-primary'; }]]) {
    const result = await verifyReceipt(await resealed(receipt, change));
    assert.deepEqual([result.ok, result.reason], [false, 'APPROVED_FILES_RULE'], label + ': ' + JSON.stringify(result));
  }
});

test('a completed Claude Code result that fails its checks gets its one repair from the replacement, never a second launch', docker, async t => {
  const w = await cloudJob(t);
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a*b;\n' }, { proof: evidence('stop') });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const fix = v.attempts.find(a => a.connectionId === w.replacement.id);
  assert.equal(fix.action, 'fix');
  assert.deepEqual([v.usage.repairRounds, v.trialUsage.nativeLaunchIntents, v.trialUsage.nativeAttempts], [1, 1, 1]);
  await assert.rejects(w.engine.claimNativeTrialStart(w.id, w.attemptId, planClaim), { code: 'NOT_WAITING' });
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

test('an uncertain ending holds with its saved files and nothing goes to another provider; the hold says whether the stop was confirmed', docker, async t => {
  // Review B, problem 2: src/native-claude.js finish() reconciles every uncertain ending with its commands unsettled and
  // often names no model. Such an ending is not a captured primary on the cloud card either.
  const confirmed = /^Claude Code stopped, but the outcome of its last turn is uncertain, so its last confirmed saved files are kept and nothing was sent to another provider\./;
  const unconfirmed = /^Claude Code’s shutdown could not be confirmed, so its last consistent saved files are kept and nothing was sent to another provider\./;
  for (const [label, kind, reconcile, proof, detail] of [
    ['the supervisor\'s uncertain shape: stopped, commands unsettled, no model', 'uncertain', { writerStopped: true, writesSettled: true, commandsSettled: false }, null, confirmed],
    ['an uncertain decision with every flag settled and a model named', 'uncertain', { writerStopped: true, writesSettled: true, commandsSettled: true }, evidence('stop'), confirmed],
    ['a lost worker whose shutdown was not confirmed', 'worker_lost', { writerStopped: false, writesSettled: false, commandsSettled: false }, evidence(), unconfirmed],
  ]) {
    const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('nothing goes to another provider'), reviewer: () => assert.fail('no review') } });
    await primaryEnds(w, kind, { 'index.js': PARTIAL }, { proof, reconcile });
    await quiet(w.engine);
    const v = w.engine.view(w.id);
    assert.deepEqual([v.status, v.blocked.reason, w.sent.length, v.attempts.length, v.candidates.length], ['paused', 'uncertain', 0, 1, 0], label);
    assert.match(v.blocked.detail, detail, label);
    assert.equal(v.cloudRoute.savedFiles.hash, await sha256Hex(canonical({ 'index.js': PARTIAL })), 'the saved files are kept');
    await assert.rejects(w.engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: w.replacement.id, ...rev(w.engine, w.id) }), { code: 'NOT_WAITING' });
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.sent.length], ['native_attempt_limit', 0], 'no second launch and no other provider');
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true, label);
    t.mock.restoreAll();
  }
});

test('a first reply from another model on the replacement handoff makes no version and keeps its reservation as an uncertain charge', docker, async t => {
  // A second reply would come from the other model again, malformed. Since Codex's review of 3dc77f8 the Retry below sends
  // nothing, so it is never requested.
  const w = await cloudJob(t, { handlers: { replacementModel: () => 'gpt-6.2-sol-2026-11-01',
    replacement: (inputs, n) => n === 1 ? replacementReply(inputs) : { respond: true, body: { model: 'gpt-6.2-sol-2026-11-01', service_tier: 'default',
      choices: [{ message: { content: 'not an edit object' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 40 } } } } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'model_not_admitted');
  const refused = v.attempts.find(a => a.connectionId === w.replacement.id);
  assert.deepEqual([refused.state, refused.costState, refused.reportedModel], ['failed', 'unknown', 'gpt-6.2-sol-2026-11-01']);
  assert.deepEqual(v.candidates.map(c => c.attemptId), [w.attemptId], 'only the captured bytes; nothing from the refused reply');
  assert.equal(v.usage.unknownUsd, (refused.reservedMicros / 1e6).toFixed(4));
  assert.equal(w.sent.filter(s => s.provider === 'anthropic').length, 0);
  assert.equal(v.cloudRoute.remaining.apiCalls, 5);
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  const again = w.engine.view(w.id);
  // Another model's price may exceed the reservation, so the refused reply holds every further paid call: the Retry sends
  // nothing. Until 0.8.8-beta.2 it sent a second replacement request, which was refused for its model as well.
  assert.deepEqual([again.blocked.reason, again.attempts.filter(a => a.connectionId === w.replacement.id).length, w.sent.length],
    ['unpriced_billing_tier', 1, 1]);
  assert.equal(again.usage.unknownUsd, (refused.reservedMicros / 1e6).toFixed(4));
  assert.deepEqual(again.candidates.map(c => c.attemptId), [w.attemptId]);
});

// Codex's review of 3dc77f8, the release-blocking counterexample (ordinary-cases.mjs, mismatch-final): on a $0.40 card the
// reviewer's first reply reports claude-fable-5-2 on the standard tier with 2,000 input and 7,000 output tokens. The app
// refused its output and kept its reservation as an unknown charge, but one ordinary Retry sent a second review, which
// completed: $0.296 + $0.148 = $0.444 at list price on a $0.40 card. Another model's price may exceed the reservation, so a
// refused reply now holds every further paid call under the grant: no second send on Retry, nor on Retry after a restart
// over the state saved at the refusal, and the first charge stays unknown and flagged. The OpenAI replacement variant and a
// reply that names no model hold the same way. Since Codex's review of 73e7548 (his model-mismatch control)
// the record keeps the counts each refused reply reported and the rate used for its charge: the claude-fable-5-2 reply's
// usage at that model's trusted rate, $8 and $40 per million tokens, is $0.296000, more than its $0.182816 reservation, so
// $0.296000 is counted as unknown; a claude-sonnet-5-5 reply prices below its reservation at that model's rate and keeps it;
// a reply naming no model, a model no price here names, or a geography outside the one requested (no rate covers its route)
// keeps its reservation, with no price invented. Nothing held or sent changes.
const FINISHED = { 'index.js': 'module.exports=(a,b)=>a+b;\n' };
const MISMATCH_FINAL = {
  'the reviewer reports claude-fable-5-2 (mismatch-final)': { role: 'reviewer', reported: 'claude-fable-5-2', handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { ...(n === 1 ? { model: 'claude-fable-5-2' } : { model: OPUS }),
      content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }], stop_reason: 'end_turn',
      usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard' } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: { model: 'claude-fable-5-2', inputPerMTok: 8, outputPerMTok: 40 }, estimateMicros: 296000 } },
  'the reviewer reports claude-sonnet-5-5, priced below its reservation': { role: 'reviewer', reported: SONNET, handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { model: n === 1 ? SONNET : OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard' } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: { model: SONNET, inputPerMTok: 2, outputPerMTok: 10 }, estimateMicros: 74000 } },
  // Codex's later review note: a claude-haiku-5-5 reply with a short prompt is priced at that model's short-prompt rates, $0.10 and
  // $0.50 per million tokens, and its record names those rates; the $0.003700 estimate is below the reservation, which stays.
  'the reviewer reports claude-haiku-5-5 with a short prompt, priced at its short-prompt rates': { role: 'reviewer', reported: 'claude-haiku-5-5', handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { model: n === 1 ? 'claude-haiku-5-5' : OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard' } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: { model: 'claude-haiku-5-5', inputPerMTok: 0.1, outputPerMTok: 0.5 }, estimateMicros: 3700 } },
  // Codex's later review note: route evidence that conflicts leaves the price unresolved. A claude-fable-5-2 reply whose usage
  // block names the standard tier and whose usage step names the priority tier has no rate, so its reservation stays counted;
  // the same reply with a step that names the standard tier is priced at $0.296000 as before.
  'the reviewer reports claude-fable-5-2 with a usage step on the priority tier': { role: 'reviewer', reported: 'claude-fable-5-2', handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { model: n === 1 ? 'claude-fable-5-2' : OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard',
        iterations: [{ type: 'message', model: 'claude-fable-5-2', input_tokens: 2000, output_tokens: 7000, service_tier: 'priority' }] } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: null } },
  'the reviewer reports claude-fable-5-2 with a usage step that agrees': { role: 'reviewer', reported: 'claude-fable-5-2', handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { model: n === 1 ? 'claude-fable-5-2' : OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard',
        iterations: [{ type: 'message', model: 'claude-fable-5-2', input_tokens: 2000, output_tokens: 7000, service_tier: 'standard' }] } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: { model: 'claude-fable-5-2', inputPerMTok: 8, outputPerMTok: 40 }, estimateMicros: 296000 } },
  'the reviewer reports claude-fable-5-2 on US inference': { role: 'reviewer', reported: 'claude-fable-5-2', handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { model: n === 1 ? 'claude-fable-5-2' : OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard', inference_geo: 'us' } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: null } },
  'the reviewer names no model': { role: 'reviewer', reported: null, handlers: {
    replacement: () => assert.fail('no replacement call'),
    reviewer: (payload, n) => ({ respond: true, body: { ...(n === 1 ? {} : { model: OPUS }),
      content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }], stop_reason: 'end_turn',
      usage: { input_tokens: 2000, output_tokens: 7000, service_tier: 'standard' } } }) },
    counted: { reported: { input_tokens: 2000, output_tokens: 7000 }, rate: null } },
  'the OpenAI replacement reports another model on the default tier': { role: 'replacement', reported: 'gpt-6.2-sol-2026-11-01',
    handlers: { replacementModel: n => n === 1 ? 'gpt-6.2-sol-2026-11-01' : SOL },
    counted: { reported: { prompt_tokens: 1200, completion_tokens: 200, reasoning_tokens: 120, total_tokens: 1400 }, rate: null } },
};
for (const [label, { role, reported, handlers, counted }] of Object.entries(MISMATCH_FINAL)) {
  test('a refused reply holds every further paid call on a $0.40 card: ' + label + '; Retry and a restart send nothing more', docker, async t => {
    const w = await cloudJob(t, { handlers, spec: { caps: { maxCalls: 5, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 0.40 } } });
    if (role === 'reviewer') await primaryEnds(w, 'completed', FINISHED, { proof: evidence('stop') });
    else await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
    await quiet(w.engine);
    const v = w.engine.view(w.id), provider = role === 'reviewer' ? 'anthropic' : 'openai';
    const refused = v.attempts.find(a => a.connectionId === w[role].id);
    assert.deepEqual([v.status, v.blocked.reason, v.acceptance, w.sent.map(s => s.provider), v.billing.unpricedExposure],
      ['paused', 'model_not_admitted', null, [provider], true], JSON.stringify(v.blocked));
    assert.deepEqual([refused.state, refused.error.kind, refused.costState, refused.actualMicros, refused.model, refused.reportedModel],
      ['failed', 'model_not_admitted', 'unknown', null, null, reported]);
    const liability = Math.max(refused.reservedMicros, counted.estimateMicros ?? 0);
    if (counted.rate?.model === 'claude-fable-5-2') assert.deepEqual([refused.reservedMicros, liability], [182816, 296000], 'Codex\'s control');
    assert.deepEqual(refused.unpricedUsage, { ...counted, liabilityMicros: liability });
    assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd], ['0.000000', (liability / 1e6).toFixed(6)]);
    assert.ok(v.reconciliations.some(r => r.attemptId === refused.id && /a model other than the approved one/.test(r.cost)));
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.deepEqual([receipt.attempts.find(a => a.id === refused.id).unpricedUsage, receipt.events.filter(e => e.type === 'cost.unpriced_usage').map(e => e.data)],
      [refused.unpricedUsage, [{ attemptId: refused.id, ...refused.unpricedUsage }]]);
    const saved = structuredClone(w.store.data);
    // The owner's Retry meets the hold: nothing is sent, the first charge stays unknown.
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    const after = w.engine.view(w.id);
    assert.deepEqual([after.status, after.blocked.reason, after.billing, after.attempts.length, w.sent.length],
      ['paused', 'unpriced_billing_tier', v.billing, v.attempts.length, 1]);
    // The page names every cause of the hold, not a billing tier alone (the runner review of 3d70aa8, problem 4).
    assert.match(after.summary.happening, /^Paused: an earlier reply may cost more than its reservation because no trusted price covers it \(it came from another model or named none,/);
    assert.match(after.blocked.detail, /^Check the provider statement\. An earlier reply may cost more than its reservation because no trusted price covers it \(another model or none named,/);
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    // Reopened over the state saved at the refusal, with the keys typed again: the Retry meets the same hold.
    const store = new MemoryStore();
    store.data = saved;
    const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
    await fresh.engine.init();
    await quiet(fresh.engine);
    const reopened = fresh.engine.view(w.id);
    assert.deepEqual([reopened.status, reopened.blocked.reason, reopened.billing], ['paused', 'model_not_admitted', v.billing]);
    assert.deepEqual(await fresh.engine.receipt(w.id), receipt);
    await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
    await quiet(fresh.engine);
    const retried = fresh.engine.view(w.id);
    assert.deepEqual([retried.status, retried.blocked.reason, retried.billing, retried.attempts.length, w.sent.length],
      ['paused', 'unpriced_billing_tier', v.billing, v.attempts.length, 1], 'nothing is sent after the restart either');
    assert.equal((await verifyReceipt(await fresh.engine.receipt(w.id), fresh.engine.checkpoint(w.id))).ok, true);
  });
}

test('a saved key echoed as the reported model on the cloud handoff stays out of the view, events, state and receipt', docker, async t => {
  // Review A, K1: the OpenAI key comes back in the reply's model field.
  const w = await cloudJob(t, { handlers: { replacementModel: () => OPENAI_KEY } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'stopped');
  const refused = v.attempts.find(a => a.connectionId === w.replacement.id);
  assert.deepEqual([refused.state, refused.error.kind, refused.reportedModel, refused.costState],
    ['refused_output', 'model_not_admitted', '[redacted: a saved credential]', 'unknown']);
  assert.deepEqual(v.candidates.map(c => c.attemptId), [w.attemptId], 'only the captured bytes');
  for (const text of [JSON.stringify(v), JSON.stringify(w.engine.state), JSON.stringify(w.store.data)]) assert.equal(text.includes(OPENAI_KEY), false);
  const receipt = await w.engine.receipt(w.id);
  assert.equal(JSON.stringify(receipt).includes(OPENAI_KEY), false);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  assert.equal(w.sent.filter(s => s.provider === 'anthropic').length, 0, 'nothing goes to the reviewer');
});

test('a reviewer reply that names no billing tier is held unpriced, and the job\'s own receipt still verifies', docker, async t => {
  // Review A, mutant C, and review B, problem 3: the cloud reviewer must report Anthropic's standard tier.
  const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('no replacement call'),
    reviewer: payload => ({ respond: true, body: { model: OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }],
      stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 300 } } }) } });
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence('stop') });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason, v.acceptance, v.billing.unpricedExposure], ['paused', 'unpriced_billing_tier', null, true]);
  const review = v.attempts.find(a => a.action === 'review');
  assert.deepEqual([review.state, review.costState, review.model, review.modelAdmission],
    ['failed', 'unknown', null, { approved: OPUS, reported: OPUS, basis: 'exact' }]);
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  assert.equal(w.sent.length, 1, 'an unpriced reply holds every further call under this grant');
});

test('a reservation that would pass the card\'s cap is refused before anything is sent, and the cap is never raised', docker, async t => {
  const w = await cloudJob(t, { spec: { caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 0.01 } } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(w.sent.length, 0);
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'api_budget');
  assert.equal(v.blocked.limitUsd, '0.0100');
  assert.ok(Number(v.blocked.worstCaseUsd) > 0.01);
  assert.deepEqual([v.attempts.length, v.decisions.length, v.limits.maxCostUsd], [1, 0, '0.0100']);
  assert.equal(v.cloudRoute.savedFiles.hash, await sha256Hex(canonical({ 'index.js': PARTIAL })));
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  assert.equal(w.sent.length, 0, 'a retry meets the same cap');
});

test('an unresolved charge survives a restart and is never resent; Resume saved work makes zero calls until the person acts', docker, async t => {
  let pending;
  const w = await cloudJob(t, { handlers: { gate: (record, n, signal) => record.provider === 'openai' && n === 1 ?
    new Promise((resolve, reject) => { pending = reject; signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }); }) : null } });
  t.after(() => pending?.(new TypeError('closed')));
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await until(() => w.sent.length, 'the replacement request');
  const before = w.engine.view(w.id);
  const out = before.attempts.find(a => a.connectionId === w.replacement.id);
  assert.equal(out.state, 'sent');
  // The process restarts while the call is out: a new engine over a copy of the saved state, with the same keys.
  const reopen = async data => {
    const store = new MemoryStore();
    store.data = structuredClone(data);
    const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
    await fresh.engine.init();
    await quiet(fresh.engine);
    return fresh;
  };
  const first = await reopen(w.store.data);
  let v = first.engine.view(w.id);
  const settled = v.attempts.find(a => a.id === out.id);
  assert.deepEqual([settled.state, settled.costState, v.status, v.blocked.reason], ['uncertain', 'unknown', 'paused', 'restart_uncertain']);
  assert.equal(v.usage.unknownUsd, (out.reservedMicros / 1e6).toFixed(4));
  assert.equal(v.cloudRoute.remaining.apiCalls, 5, 'the unresolved call still counts');
  assert.equal(w.sent.length, 1, 'nothing was sent again');
  // Resume saved work: reopening again shows the same job, version, receipt and allowances, with zero calls.
  const second = await reopen(first.store.data);
  assert.deepEqual(await second.engine.receipt(w.id), await first.engine.receipt(w.id));
  assert.deepEqual(second.engine.checkpoint(w.id), first.engine.checkpoint(w.id));
  assert.deepEqual(second.engine.view(w.id).cloudRoute, first.engine.view(w.id).cloudRoute);
  assert.equal(w.sent.length, 1);
  assert.equal((await verifyReceipt(await second.engine.receipt(w.id), second.engine.checkpoint(w.id))).ok, true);
  // Only the person's explicit action starts the next permitted attempt; the open charge stays counted.
  await second.engine.retry(PERSON, w.id, rev(second.engine, w.id));
  await quiet(second.engine);
  v = second.engine.view(w.id);
  assert.equal(w.sent.filter(s => s.provider === 'openai').length, 2);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.equal(v.usage.unknownUsd, (out.reservedMicros / 1e6).toFixed(4));
  const done = await second.engine.receipt(w.id);
  assert.equal((await verifyReceipt(done, second.engine.checkpoint(w.id))).ok, true);
  const reopenedDone = await reopen(second.store.data);
  assert.deepEqual(await reopenedDone.engine.receipt(w.id), done);
  assert.equal(w.sent.length, 3, 'reopening a finished job makes zero calls');
});

test('text a failing check prints from an unselected fixture is withheld from the request; the job continues and says so', docker, async t => {
  // Review A, D1: the protected test compares against fixtures/expected.json, which is neither editable nor a protected
  // test. Its failure quotes the fixture in the failing detail and in the automatic finding's evidence.
  const FIXTURE = 'review-a-marker-unselected-fixture-4e1b';
  const project = projectOf();
  project.files['test/index.js'] = "const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');\n" +
    "const expected=JSON.parse(fs.readFileSync(path.join(__dirname,'..','fixtures','expected.json'),'utf8'));\n" +
    "assert.deepEqual({sum:require('../index')(2,3),owner:expected.owner},expected);\n";
  project.files['fixtures/expected.json'] = JSON.stringify({ sum: 5, owner: FIXTURE });
  const w = await cloudJob(t, { project });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.ok(JSON.stringify(w.engine.state.jobs[w.id].checkRuns).includes(FIXTURE), 'control: the failing run printed the fixture');
  assert.deepEqual(w.sent.map(s => s.provider), ['openai', 'anthropic']);
  for (const s of w.sent) assert.equal(s.raw.includes(FIXTURE) || readable(s).includes(FIXTURE), false, s.provider + ' carried the fixture');
  const inputs = JSON.parse(w.sent[0].payload.messages[1].content.slice('APPROVED INPUTS:\n'.length));
  assert.equal(inputs.protectedChecks[0].status, 'failed', 'the failing check is still reported');
  assert.match(inputs.protectedChecks[0].detail, /\[text from another project file withheld\]/);
  assert.ok(inputs.findings.length && inputs.findings.every(f => f.evidence.length <= 1200));
  assert.ok(inputs.findings.some(f => f.evidence.includes('[text from another project file withheld]')));
  const flag = v.flags.find(f => f.where === 'cloud request');
  assert.deepEqual(flag.patterns, ['unselected_file_text']);
  assert.match(flag.note, /characters that also appear in fixtures\/expected\.json were withheld/);
  const receipt = await w.engine.receipt(w.id);
  const queued = receipt.events.find(e => e.type === 'attempt.queued' && e.data.withheld);
  assert.deepEqual(queued.data.withheld, receipt.attempts.find(a => a.id === queued.data.attemptId).cloudRequest.withheld);
  assert.deepEqual(queued.data.withheld.files, ['fixtures/expected.json']);
  assert.ok(queued.data.withheld.chars >= FIXTURE.length);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  t.mock.restoreAll();
  // A request that is never prepared (here the cap refuses its reservation) withholds nothing and flags nothing.
  const capped = await cloudJob(t, { project, spec: { caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 0.01 } } });
  await primaryEnds(capped, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(capped.engine);
  await capped.engine.retry(PERSON, capped.id, rev(capped.engine, capped.id));
  await quiet(capped.engine);
  const c = capped.engine.view(capped.id);
  assert.deepEqual([c.blocked.reason, capped.sent.length, c.flags.filter(f => f.where === 'cloud request').length], ['api_budget', 0, 0]);
});

test('a restart between the handoff and the dispatch makes no call; with the vault emptied the same connections take their keys again', docker, async t => {
  const w = await cloudJob(t);
  const history = [];
  const save = w.store.save.bind(w.store);
  w.store.save = async state => { history.push(structuredClone(state)); return save(state); };
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const point = history.findLast(s => { const j = s.jobs[w.id];
    return j.handoffs.some(h => h.to === w.replacement.id) && !j.attempts.some(a => a.connectionId === w.replacement.id); });
  assert.ok(point, 'a saved state between the handoff and the dispatch');
  const before = w.sent.length;
  const reopen = async vault => {
    const store = new MemoryStore();
    store.data = structuredClone(point);
    const fresh = setup({ store, vault, workers: { openai_compat: openaiCompat, anthropic } });
    await fresh.engine.init();
    await quiet(fresh.engine);
    return fresh;
  };
  // Review B, Z1: reopened with its keys, the job waits for the person and nothing is sent.
  const kept = await reopen(w.vault);
  let v = kept.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason, v.cloudRoute.recoveryReady, w.sent.length - before], ['paused', 'restart_ready', true, 0]);
  // Review B, problem 1: a memory-only vault comes back empty. Recovery is not ready, and the next permitted attempt holds.
  const fresh = await reopen(new MemoryVault());
  v = fresh.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason, v.cloudRoute.recoveryReady, w.sent.length - before], ['paused', 'restart_ready', false, 0]);
  assert.deepEqual(v.cloudRoute.keysNeeded.map(k => k.connectionId), [w.replacement.id, w.reviewer.id]);
  await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
  await quiet(fresh.engine);
  v = fresh.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason, w.sent.length - before], ['paused', 'NO_KEY', 0]);
  await fresh.engine.replaceKey(PERSON, w.replacement.id, OPENAI_KEY + '-again');
  await fresh.engine.replaceKey(PERSON, w.reviewer.id, ANTHROPIC_KEY + '-again');
  assert.equal(fresh.engine.view(w.id).cloudRoute.recoveryReady, true);
  await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
  await quiet(fresh.engine);
  v = fresh.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const sentAfter = w.sent.slice(before);
  assert.deepEqual(sentAfter.map(s => s.provider), ['openai', 'anthropic']);
  assert.equal(sentAfter[0].headers.authorization, 'Bearer ' + OPENAI_KEY + '-again');
  assert.equal(sentAfter[1].headers['x-api-key'], ANTHROPIC_KEY + '-again');
  const receipt = await fresh.engine.receipt(w.id);
  assert.equal((await verifyReceipt(receipt, fresh.engine.checkpoint(w.id))).ok, true);
  for (const key of [OPENAI_KEY, ANTHROPIC_KEY]) assert.equal(JSON.stringify(receipt).includes(key), false);
});

// Review A, R1 and R1b: the replacement's provider fails. The job holds with that reason and its saved work; nothing hands
// the role back to Claude Code (no second launch) or to anyone else; the person's next permitted attempt reaches the
// same replacement.
for (const [label, fail, reason] of [['HTTP 500', { status: 500 }, 'provider_error'], ['HTTP 429', { status: 429 }, 'rate_limited'],
  ['unreachable', { refuse: 'ECONNREFUSED' }, 'not_sent']]) {
  test('a replacement failure (' + label + ') after a completed failing result holds with that reason; the next permitted attempt reaches the replacement',
    docker, async t => {
      const w = await cloudJob(t, { handlers: { replacement: (inputs, n) => n === 1 ? fail : replacementReply(inputs) } });
      await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a*b;\n' }, { proof: evidence('stop') });
      await quiet(w.engine);
      let v = w.engine.view(w.id);
      assert.deepEqual([v.status, v.blocked.reason, v.blocked.suggestion], ['paused', reason, null]);
      assert.deepEqual(v.handoffs.map(h => h.to), [w.replacement.id], 'only the card\'s repair handoff');
      assert.equal(w.engine.state.jobs[w.id].roles.builder.connectionId, w.replacement.id);
      await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
      await quiet(w.engine);
      v = w.engine.view(w.id);
      assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
      assert.deepEqual(w.sent.map(s => s.provider), ['openai', 'openai', 'anthropic']);
      assert.deepEqual([v.trialUsage.nativeLaunchIntents, v.handoffs.length], [1, 1]);
      assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    });
}

test('a replacement failure after a verified no-change holds with that reason and never hands back to Claude Code', docker, async t => {
  const w = await cloudJob(t, { handlers: { replacement: (inputs, n) => n === 1 ? { status: 500 } : replacementReply(inputs) } });
  await primaryEnds(w, 'no_change', {}, { proof: evidence('stop', []) });
  await quiet(w.engine);
  let v = w.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason], ['paused', 'provider_error']);
  assert.deepEqual(v.handoffs.map(h => [h.to, h.actor]), [[w.replacement.id, 'system']]);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(w.sent.map(s => s.provider), ['openai', 'openai', 'anthropic']);
});

// Review A, R2: the reviewer's provider fails while the replacement connection also carries the review role (the card
// refuses that at creation; here the role is widened after consent). The checker role is never handed to OpenAI: the
// job holds with the reviewer's own failure, and the next permitted attempt reaches the reviewer.
for (const [label, fail, reason] of [['HTTP 500', { status: 500 }, 'provider_error'], ['HTTP 529', { status: 529 }, 'overloaded'],
  ['unreachable', { refuse: 'ECONNREFUSED' }, 'not_sent']]) {
  test('a reviewer failure (' + label + ') holds with that reason; the checker role never moves to the replacement', docker, async t => {
    const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('no replacement call'),
      reviewer: (payload, n) => n === 1 ? fail : passReview(payload) } });
    w.engine.state.connections[w.replacement.id].capabilities = ['build', 'review'];
    await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence('stop') });
    await quiet(w.engine);
    let v = w.engine.view(w.id);
    assert.deepEqual([v.status, v.blocked.reason, v.blocked.suggestion], ['paused', reason, null]);
    assert.deepEqual(v.handoffs, []);
    assert.equal(w.engine.state.jobs[w.id].roles.checker.connectionId, w.reviewer.id);
    assert.equal(v.cloudRoute.recoveryReady, false, 'a replacement holding both roles is not a configured cloud worker');
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    v = w.engine.view(w.id);
    assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
    assert.deepEqual(w.sent.map(s => s.provider), ['anthropic', 'anthropic']);
    assert.equal(v.acceptance.reviewerModel, OPUS);
  });
}

test('Resume on a stopped cloud job reopens it with zero calls; only the next permitted attempt sends one', docker, async t => {
  // Review B, problem 5: Resume used to send the next paid request at once.
  let release, arrived;
  const held = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { arrived = resolve; });
  const w = await cloudJob(t, { handlers: { replacement: () => assert.fail('no replacement call'),
    gate: async (record, n) => { if (record.provider === 'anthropic' && n === 1) { arrived(); await held; } } } });
  await primaryEnds(w, 'completed', { 'index.js': 'module.exports=(a,b)=>a+b;\n' }, { proof: evidence('stop') });
  await within(reached, 'the review request');
  await w.engine.stop(PERSON, w.id, 'stopped by the person');
  release();
  await quiet(w.engine);
  assert.equal(w.engine.view(w.id).status, 'stopped');
  const before = w.sent.length;
  await w.engine.resume(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  let v = w.engine.view(w.id);
  assert.deepEqual([v.status, v.blocked.reason, w.sent.length - before], ['paused', 'resume_ready', 0]);
  const events = (await w.engine.receipt(w.id)).events.slice(-2).map(e => [e.type, e.data.reason ?? null]);
  assert.deepEqual(events, [['job.resumed', null], ['job.paused', 'resume_ready']]);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  v = w.engine.view(w.id);
  assert.equal(w.sent.length - before, 1, 'the person\'s next permitted attempt sends exactly one request');
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

test('a review finding that cites a wrong line fails; a grounded finding gets the one repair from the replacement', docker, async t => {
  const finding = line => ({ a_entry: { file: 'index.js', line }, b_divergence: { file: 'index.js', line, end_line: line },
    c_destination: { file: 'index.js', line, place: 'at' }, criterion: REQUEST, observed: 'Adding the numeric strings "2" and "3" joins them into "23".',
    required_change: 'Convert both inputs to numbers before adding them.', witness: 'additional counterexample' });
  const w = await cloudJob(t, { handlers: {
    replacement: (inputs, n) => n === 1 ? replacementReply(inputs) : { tool: 'check_edit', edits: [{ path: 'index.js', find: 'a+b', replace: 'Number(a)+Number(b)' }] },
    reviewer: (payload, n) => ({ decision: n === 3 ? 'pass' : 'fail', findings: n === 3 ? [] : [finding(n === 1 ? 40 : 2)], reviewBinding: reviewerInputs(payload).reviewBinding }),
  } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  let v = w.engine.view(w.id);
  assert.equal(v.status, 'paused');
  assert.equal(v.blocked.reason, 'review_rejected');
  const rejected = v.attempts.find(a => a.action === 'review');
  assert.deepEqual([rejected.state, rejected.error.kind, rejected.costState], ['failed', 'review_rejected', 'measured']);
  assert.deepEqual([v.reviews.length, v.acceptance], [0, null]);
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  v = w.engine.view(w.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(v.reviews.map(r => r.verdict), ['fail', 'pass']);
  const fix = v.attempts.filter(a => a.connectionId === w.replacement.id).at(-1);
  assert.equal(fix.action, 'fix');
  assert.equal(v.usage.repairRounds, 1);
  const fixInputs = w.engine.state.jobs[w.id].attempts.find(a => a.id === fix.id).cloudInputs;
  assert.equal(fixInputs.findings.length, 1);
  assert.match(fixInputs.findings[0].requiredChange, /Convert both inputs to numbers/);
  assert.match(fixInputs.findings[0].evidence, /^path index\.js:2 -> index\.js:2 -> index\.js:2/);
  const receipt = await w.engine.receipt(w.id);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  // Review A, mutant N: five API calls were made; a receipt resealed to claim a card of four is refused.
  assert.equal(receipt.trialUsage.apiCalls, 5);
  const fewer = await resealed(receipt, r => {
    for (const p of [r.recoveryTrial, r.events.find(e => e.type === 'job.created').data.recoveryTrial]) p.maxApiCalls = 4;
    r.trialUsage.remainingApiCalls = 4 - 5;
  });
  assert.deepEqual(Object.values(await verifyReceipt(fewer)).slice(0, 2), [false, 'RECOVERY_TRIAL_USAGE']);
});

test('the replacement never builds before the primary\'s files are captured, and a no-change at a spent limit hands nothing over', docker, async t => {
  // Review B, H2: a state in which the replacement holds the builder role before any capture sends nothing.
  const early = await cloudJob(t, { handlers: { replacement: () => assert.fail('nothing before the capture') } });
  await early.engine.stop(PERSON, early.id, 'stopped before Claude Code saved anything');
  early.engine.state.jobs[early.id].roles.builder.connectionId = early.replacement.id;
  await early.engine.resume(PERSON, early.id, rev(early.engine, early.id));
  await early.engine.retry(PERSON, early.id, rev(early.engine, early.id));
  await quiet(early.engine);
  let v = early.engine.view(early.id);
  assert.deepEqual([v.status, v.blocked.reason, early.sent.length, v.attempts.length], ['paused', 'native_capture_required', 0, 1]);
  t.mock.restoreAll();
  // Review B, H8: a verified no-change when the job's authority is already spent holds; it never hands over.
  const spent = await cloudJob(t, { handlers: { replacement: () => assert.fail('no call at a spent limit') } });
  const root = spent.engine.state.jobs[spent.id];
  root.counters.calls = root.caps.maxCalls;
  await primaryEnds(spent, 'no_change', {}, { proof: evidence('stop', []) });
  await quiet(spent.engine);
  v = spent.engine.view(spent.id);
  assert.deepEqual([v.status, v.blocked.reason, v.handoffs.length, spent.sent.length], ['paused', 'native_no_change', 0, 0]);
});

test('an exhausted Claude quota and the controlled interruption test both continue across companies', docker, async t => {
  const quota = await cloudJob(t);
  await primaryEnds(quota, 'quota_exhausted', { 'index.js': PARTIAL });
  await quiet(quota.engine);
  let v = quota.engine.view(quota.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.deepEqual(v.handoffs.map(h => [h.to, h.reason]), [[quota.replacement.id, 'automatic after quota_exhausted']]);
  assert.equal((await verifyReceipt(await quota.engine.receipt(quota.id), quota.engine.checkpoint(quota.id))).ok, true);
  t.mock.restoreAll();
  const controlled = await cloudJob(t, { spec: { controlledInterruption: true } });
  assert.match(controlled.card.lines.join(' '), /Controlled interruption test: the primary is stopped after its first changed file is saved/);
  // The interruption test admits no turn that ends with the files unchanged (Codex's acceptance point R1), so its card names none.
  assert.match(controlled.card.lines.join(' '), /captured intact \(an interruption, an exhausted quota or a lost worker\)/);
  await primaryEnds(controlled, 'worker_lost', { 'index.js': PARTIAL }, { source: 'controlled_worker_interruption' });
  await quiet(controlled.engine);
  v = controlled.engine.view(controlled.id);
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.equal(v.attempts[0].signalSource, 'controlled_worker_interruption');
  assert.equal((await verifyReceipt(await controlled.engine.receipt(controlled.id), controlled.engine.checkpoint(controlled.id))).ok, true);
});

test('the cloud card\'s API calls keep room for the review and the one repair, and close every other route', () => {
  const policy = { policy: 'rc-native-cloud-v1', primary: 'claude', backup: 'sol', reviewer: 'opus', maxApiCalls: 4, maxRepairRounds: 1 };
  const job = (calls, rounds, extra = []) => ({ recoveryTrial: policy, counters: { repairRounds: rounds },
    attempts: [{ id: 'p', connectionId: 'claude', action: 'build' }, ...Array.from({ length: calls }, (_, i) => ({ id: 'a' + i, connectionId: i % 2 ? 'opus' : 'sol', state: 'executed' })), ...extra],
    events: Array.from({ length: calls }, (_, i) => ({ type: 'attempt.dispatch_intent', data: { attemptId: 'a' + i, connectionId: i % 2 ? 'opus' : 'sol' } })) });
  assert.equal(trialDispatchHold(job(0, 0), 'sol', 'build'), null, 'build, review, repair and final review fit in four calls');
  assert.equal(trialDispatchHold(job(1, 0), 'sol', 'build'), 'trial_api_allowance');
  assert.equal(trialDispatchHold(job(1, 0), 'opus', 'review'), null);
  assert.equal(trialDispatchHold(job(2, 0), 'opus', 'review'), 'trial_api_allowance');
  assert.equal(trialDispatchHold(job(2, 1), 'sol', 'fix'), null, 'with the round in use: the repair and its final review');
  assert.equal(trialDispatchHold(job(3, 1), 'sol', 'fix'), 'trial_api_allowance');
  assert.equal(trialDispatchHold(job(3, 1), 'opus', 'review'), null);
  assert.equal(trialDispatchHold(job(4, 1), 'opus', 'review'), 'trial_api_allowance');
  // A call withdrawn before its adapter ran does not count; an unresolved one does.
  const withdrawn = job(1, 0);
  withdrawn.attempts[1].state = 'not_dispatched';
  assert.equal(trialDispatchHold(withdrawn, 'sol', 'build'), null);
  const unresolved = job(1, 0);
  unresolved.attempts[1].state = 'uncertain';
  assert.equal(trialDispatchHold(unresolved, 'sol', 'build'), 'trial_api_allowance');
  for (const [connection, action] of [['opus', 'build'], ['sol', 'review'], ['other', 'fix'], ['claude', 'fix']])
    assert.notEqual(trialDispatchHold(job(0, 0), connection, action), null, connection + ' ' + action);
  assert.equal(trialDispatchHold(job(0, 0), 'claude', 'build'), 'native_attempt_limit', 'the one Claude Code launch is held by its build');
  assert.equal(trialDispatchHold({ ...job(0, 0), attempts: [] }, 'claude', 'build'), null);
});

test('the reviewer is excluded when its own model contributed to the version it would review', () => {
  const reviewer = { id: 'reviewer', kind: 'anthropic', modelKnown: true, modelIdentity: OPUS, principalId: 'principal-opus' };
  const conns = { primary: { id: 'primary', kind: 'manual', principalId: 'principal-claude-code' },
    replacement: { id: 'replacement', kind: 'openai_compat', principalId: 'principal-sol' } };
  const history = (primaryModel, replacementModel) => {
    const cur = { version: 2, attemptId: 'rep', connectionId: 'replacement' };
    return { cur, job: { candidates: [{ version: 1, attemptId: 'prim', connectionId: 'primary' }, cur], attempts: [
      { id: 'prim', connectionId: 'primary', nativeEvidence: primaryModel === null ? null : { model: primaryModel }, model: primaryModel },
      { id: 'rep', connectionId: 'replacement', model: replacementModel }],
      events: [{ seq: 1, type: 'terminal.files_captured', data: { attemptId: 'prim' } }, { seq: 2, type: 'candidate.added', data: { version: 1 } },
        { seq: 3, type: 'candidate.added', data: { version: 2 } }] } };
  };
  const mayReview = (a, b) => { const { job, cur } = history(a, b); return independentSourceReviewer(job, cur, reviewer, id => conns[id], OPUS); };
  assert.equal(mayReview(SONNET, SOL), true);
  assert.equal(mayReview(OPUS, SOL), false, 'the primary ran the reviewer\'s model');
  assert.equal(mayReview(SONNET, OPUS), false, 'the replacement ran the reviewer\'s model');
  assert.equal(mayReview(null, SOL), false, 'an unknown contributor');
  const { job, cur } = history(SONNET, SOL);
  assert.equal(independentSourceReviewer(job, cur, reviewer, id => conns[id], 'claude-opus-5-5-2026-11-01'), true, 'independence compares canonical models');
  assert.equal(independentSourceReviewer(job, cur, reviewer, id => conns[id], SONNET), false, 'a reviewer reply from the builder\'s model');
});

// Codex's billing review of b313812 (BILLING-REVIEW.md and billing-observations.json): the same interrupted primary, then
// one provider reply per sample through the actual adapters, protected checks and receipt verifier. The replacement reports
// the approved model with 1,200 input and 200 output tokens; the samples differ only in its tier, its content and a
// reported cache write, and in the reviewer's reply. On b313812 a malformed reply naming no tier was priced at the standard
// rate and the rest of its reservation released (problem 1), and a reported cache write was left unknown while the reviewer
// was still called and the job completed (problem 2). The seventh sample, a reply with no message text and no tier, takes
// the adapter's own error return.
const BILLING_USAGE = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 };
const SOL_MICROS = 1200 * 2 + 200 * 10, OPUS_MICROS = 2000 * 4 + 300 * 20;
function billingHandlers(sample) {
  const content = inputs => sample === 'missing-tier-no-text' ? null : sample.endsWith('invalid-edit') ? 'not an edit' : JSON.stringify(replacementReply(inputs));
  const replacement = inputs => ({ respond: true, body: { model: SOL, ...(sample.startsWith('missing-tier') ? {} : { service_tier: 'default' }),
    choices: [{ finish_reason: 'stop', message: { content: content(inputs) } }],
    usage: sample === 'standard-cachewrite' ? { ...BILLING_USAGE, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 1024 } } : BILLING_USAGE } });
  const reviewer = payload => sample === 'no-review-tier-invalid-review'
    ? { respond: true, body: { model: OPUS, content: [{ type: 'text', text: 'not a valid review' }], stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 300 } } }
    : passReview(payload);
  return { replacement, reviewer };
}
// After the corrections: the status, the hold reason, the providers called, the replacement's cost state and usage problem,
// the reviewer's cost state (null: never called) and whether the unpriced-exposure hold is on.
const BILLING_SAMPLES = {
  'missing-tier-valid-edit': ['paused', 'unpriced_billing_tier', ['openai'], 'unknown', null, null, true],
  'missing-tier-invalid-edit': ['paused', 'unpriced_billing_tier', ['openai'], 'unknown', null, null, true],
  'standard-invalid-edit': ['paused', 'invalid_reply', ['openai'], 'measured', null, null, false],
  'standard-cachewrite': ['paused', 'unpriced_billing_tier', ['openai'], 'unknown', 'unpriced_category', null, true],
  'standard-no-cachewrite': ['complete', null, ['openai', 'anthropic'], 'measured', null, 'measured', false],
  'no-review-tier-invalid-review': ['paused', 'unpriced_billing_tier', ['openai', 'anthropic'], 'measured', null, 'unknown', true],
  'missing-tier-no-text': ['paused', 'unpriced_billing_tier', ['openai'], 'unknown', null, null, true],
};
const hasKey = (value, key) => Boolean(value && typeof value === 'object' && (Object.hasOwn(value, key) || Object.values(value).some(v => hasKey(v, key))));
// The fields of an API attempt that carry its charge, as the job view and the receipt both record them.
const charge = a => ({ state: a.state, error: a.error?.kind ?? null, model: a.model, costState: a.costState, reservedMicros: a.reservedMicros,
  actualMicros: a.actualMicros, usageProblem: a.usageProblem ?? null, modelAdmission: a.modelAdmission ?? null });

for (const [sample, [status, reason, providers, cost, problem, reviewCost, held]] of Object.entries(BILLING_SAMPLES)) {
  test('Codex billing sample ' + sample + (held ? ': held unpriced with its whole reservation kept, no further call, also after a restart' : ': priced as before'),
    docker, async t => {
      const w = await cloudJob(t, { handlers: billingHandlers(sample), spec: { caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } } });
      await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
      await quiet(w.engine);
      const v = w.engine.view(w.id);
      assert.deepEqual([v.status, v.blocked?.reason ?? null, w.sent.map(s => s.provider)], [status, reason, providers], JSON.stringify(v.blocked));
      // Problem 2: the outgoing replacement request turns OpenAI's implicit cache off and names no breakpoint; the review
      // request names no cache_control at any depth, the only way an Anthropic request writes a cache.
      const [out, review] = ['openai', 'anthropic'].map(p => w.sent.find(s => s.provider === p));
      assert.deepEqual([out.payload.service_tier, out.payload.prompt_cache_options, hasKey(out.payload, 'prompt_cache_breakpoint')], ['default', { mode: 'explicit' }, false]);
      if (review) assert.deepEqual([hasKey(review.payload, 'cache_control'), hasKey(review.payload, 'prompt_cache_options')], [false, false]);
      const replacement = v.attempts.find(a => a.connectionId === w.replacement.id), reviewer = v.attempts.find(a => a.connectionId === w.reviewer.id);
      // Each reservation is the worst case at the configured rates: one token per prompt byte and the output limit.
      assert.equal(replacement.reservedMicros, replacement.promptBytes * 2 + replacement.maxOutputTokens * 10);
      if (reviewer) assert.equal(reviewer.reservedMicros, reviewer.promptBytes * 4 + reviewer.maxOutputTokens * 20);
      assert.deepEqual([replacement.costState, replacement.actualMicros, replacement.usageProblem ?? null], [cost, cost === 'measured' ? SOL_MICROS : null, problem]);
      assert.deepEqual([reviewer?.costState ?? null, reviewer?.actualMicros ?? null], [reviewCost, reviewCost === 'measured' ? OPUS_MICROS : null]);
      if (held) {
        // Held unread: nothing from the reply is used, and its model is recorded only as admitted.
        const heldAttempt = reviewCost === 'unknown' ? reviewer : replacement;
        assert.deepEqual([heldAttempt.state, heldAttempt.error.kind, heldAttempt.model, heldAttempt.modelAdmission.reported], ['failed', 'unpriced_billing_tier', null, heldAttempt === reviewer ? OPUS : SOL]);
        assert.ok(v.candidates.every(c => c.attemptId !== heldAttempt.id) && v.reviews.every(r => r.attemptId !== heldAttempt.id) && v.acceptance === null);
      }
      // Only the measured charges and the kept reservations count; nothing stays reserved once each reply has settled.
      const spent = (cost === 'measured' ? SOL_MICROS : 0) + (reviewCost === 'measured' ? OPUS_MICROS : 0);
      const unknown = (cost === 'unknown' ? replacement.reservedMicros : 0) + (reviewCost === 'unknown' ? reviewer.reservedMicros : 0);
      assert.deepEqual([v.billing.reservedUsd, v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure ?? false],
        ['0.000000', (spent / 1e6).toFixed(6), (unknown / 1e6).toFixed(6), held]);
      assert.equal(v.cloudRoute.remaining.usd, ((1e6 - spent - unknown) / 1e6).toFixed(4));
      // The receipt records the same charges and hold, and verifies against the job's own checkpoint.
      const receipt = await w.engine.receipt(w.id);
      const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
      assert.deepEqual([verified.ok, verified.anchored], [true, true], JSON.stringify(verified));
      assert.deepEqual(receipt.billing, v.billing);
      assert.deepEqual([receipt.costs.spentUsd, receipt.costs.heldUsd, receipt.costs.unknownUsd], [(spent / 1e6).toFixed(4), '0.0000', (unknown / 1e6).toFixed(4)]);
      for (const a of [replacement, reviewer].filter(Boolean)) assert.deepEqual(charge(receipt.attempts.find(x => x.id === a.id)), charge(a));
      assert.deepEqual(receipt.events.filter(e => e.type === 'cost.usage_unreconciled').map(e => e.data), problem ? [{ attemptId: replacement.id, problem }] : []);
      if (!held) return;
      // No further paid call: a Retry meets the hold.
      const sent = w.sent.length;
      await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
      await quiet(w.engine);
      assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, sent]);
      // Restarted over its saved state, the job keeps the same reservations unknown and the hold on, with the same receipt.
      const store = new MemoryStore();
      store.data = structuredClone(w.store.data);
      const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
      await fresh.engine.init();
      await quiet(fresh.engine);
      const reopened = fresh.engine.view(w.id);
      assert.deepEqual([reopened.status, reopened.blocked.reason, reopened.billing], ['paused', 'unpriced_billing_tier', v.billing]);
      for (const a of [replacement, reviewer].filter(Boolean)) assert.deepEqual(charge(reopened.attempts.find(x => x.id === a.id)), charge(a));
      const reopenedReceipt = await fresh.engine.receipt(w.id);
      assert.deepEqual(reopenedReceipt, await w.engine.receipt(w.id));
      assert.equal((await verifyReceipt(reopenedReceipt, fresh.engine.checkpoint(w.id))).ok, true);
      await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
      await quiet(fresh.engine);
      assert.deepEqual([fresh.engine.view(w.id).blocked?.reason, fresh.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, sent],
        'nothing is sent after the restart either');
    });
}

// The engine hands each cloud turn the price rule's own tier predicate, the one settlement applies, so a reply on a tier the
// rule does not cover is returned unread before any parsing, not only held afterwards (the mutation check of the billing
// fix: a turn given a predicate that covers every tier still held each sample above, after parsing it).
test('each cloud turn gets the price rule\'s tier predicate, so an uncovered reply is returned unread before any parsing', docker, async t => {
  const turns = [];
  const spy = worker => ({ ...worker, call: args => { turns.push(args.cloudTurn); return worker.call(args); } });
  const w = await cloudJob(t, { options: { workers: { openai_compat: spy(openaiCompat), anthropic: spy(anthropic) } } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  assert.equal(w.engine.view(w.id).status, 'complete', JSON.stringify(w.engine.view(w.id).blocked));
  assert.deepEqual(turns.map(turn => [turn.inputs.role, ...['default', 'standard', null, undefined, 'priority', 'flex'].map(tier => turn.tierCovered(tier))]),
    [['replacement', true, false, false, false, false, false], ['reviewer', false, true, false, false, false, false]]);
});

// The adversarial review of fada47e: on fada47e each of these replies left the
// unpriced-exposure hold off, so the next paid call went out: a usage category no price covers (an audio count, an unlisted
// category, a cache write reported at the top level, an unlisted Anthropic count, a second billed iteration), a US-only
// inference report, and a reply from another model that names no tier. Each now holds before any further paid call with its
// whole reservation counted, and a Retry sends nothing, also after a restart. A usable reply is used (it was paid for); one
// on an uncovered geography is returned unread, as one on an uncovered tier is; one from another model is refused for its
// model. The reviewer's first review fails with a grounded finding, so on fada47e a repair and a second review followed.
const ADV_SOL = { prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 };
const ADV_OPUS = { input_tokens: 2000, output_tokens: 300, service_tier: 'standard' };
const solBody = (inputs, extra = {}) => ({ respond: true, body: { model: SOL, service_tier: 'default',
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(replacementReply(inputs)) } }], usage: ADV_SOL, ...extra } });
const groundedFinding = { a_entry: { file: 'index.js', line: 2 }, b_divergence: { file: 'index.js', line: 2, end_line: 2 },
  c_destination: { file: 'index.js', line: 2, place: 'at' }, criterion: REQUEST, observed: 'Adding the numeric strings "2" and "3" joins them into "23".',
  required_change: 'Convert both inputs to numbers before adding them.', witness: 'additional counterexample' };
const failingFirstReview = usage => ({
  replacement: (inputs, n) => n === 1 ? replacementReply(inputs) : { tool: 'check_edit', edits: [{ path: 'index.js', find: 'a+b', replace: 'Number(a)+Number(b)' }] },
  reviewer: (payload, n) => n === 1 ? { respond: true, body: { model: OPUS, content: [{ type: 'text', text: JSON.stringify({ decision: 'fail',
    findings: [groundedFinding], reviewBinding: reviewerInputs(payload).reviewBinding }) }], stop_reason: 'end_turn', usage } } : passReview(payload),
});
// sample: [handlers, the held attempt's role, what became of its content ('used', 'unread' or 'refused'), its usage problem]
const ADV_SAMPLES = {
  'sol-audio-prompt-valid-edit': [{ replacement: i => solBody(i, { usage: { ...ADV_SOL, prompt_tokens_details: { cached_tokens: 0, audio_tokens: 64 } } }) },
    'replacement', 'used', 'unpriced_category'],
  'sol-unlisted-prompt-category-valid-edit': [{ replacement: i => solBody(i, { usage: { ...ADV_SOL,
    prompt_tokens_details: { cached_tokens: 0, cache_write_12h_tokens: 1024 } } }) }, 'replacement', 'used', 'unpriced_category'],
  'sol-cachewrite-top-level-valid-edit': [{ replacement: i => solBody(i, { usage: { ...ADV_SOL, cache_write_tokens: 1024 } }) },
    'replacement', 'used', 'unpriced_category'],
  'sol-other-model-missing-tier-valid-edit': [{ replacement: i => solBody(i, { model: 'gpt-6.2-sol-2026-11-01', service_tier: undefined }) },
    'replacement', 'refused', null],
  'opus-unlisted-count-fail-review': [failingFirstReview({ ...ADV_OPUS, unlisted_tokens: 500 }), 'reviewer', 'used', 'unpriced_category'],
  // A second, fallback usage step beside the reply's own is a step that is not the reply's own message: since the adversarial
  // review of e022e21 (problem 2) it holds unread as usage that contradicts itself, before this unpriced-category rule (see
  // UNPRICED_CONTRADICTIONS below), so it is no longer a sample of used content here.
  'opus-geo-us-fail-review': [failingFirstReview({ ...ADV_OPUS, inference_geo: 'us' }), 'reviewer', 'unread', null],
};

for (const [sample, [handlers, role, content, problem]] of Object.entries(ADV_SAMPLES)) {
  test('adversarial billing sample ' + sample + ': held before any further paid call with its reservation kept, also after a Retry and a restart',
    docker, async t => {
      const w = await cloudJob(t, { handlers, spec: { caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } } });
      await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
      await quiet(w.engine);
      const v = w.engine.view(w.id);
      assert.deepEqual([v.status, v.blocked?.reason ?? null, w.sent.map(s => s.provider), v.billing.unpricedExposure ?? false],
        ['paused', content === 'refused' ? 'model_not_admitted' : 'unpriced_billing_tier', role === 'reviewer' ? ['openai', 'anthropic'] : ['openai'], true],
        JSON.stringify(v.blocked));
      const replacement = v.attempts.find(a => a.connectionId === w.replacement.id), reviewer = v.attempts.find(a => a.connectionId === w.reviewer.id);
      const held = role === 'reviewer' ? reviewer : replacement;
      assert.deepEqual([held.costState, held.actualMicros, held.usageProblem ?? null], ['unknown', null, problem]);
      if (content === 'used') {
        // Used: its admission and model are recorded, and its version or review stands; only its charge is held.
        assert.deepEqual([held.error ?? null, held.model, held.modelAdmission.reported], [null, role === 'reviewer' ? OPUS : SOL, role === 'reviewer' ? OPUS : SOL]);
        if (role === 'reviewer') assert.deepEqual(v.reviews.filter(r => r.attemptId === held.id).map(r => r.verdict), ['fail']);
        else assert.equal(v.candidates.filter(c => c.attemptId === held.id).length, 1);
      } else {
        assert.deepEqual([held.state, held.error.kind, held.model], ['failed', content === 'refused' ? 'model_not_admitted' : 'unpriced_billing_tier', null]);
        assert.ok(v.candidates.every(c => c.attemptId !== held.id) && v.reviews.every(r => r.attemptId !== held.id));
      }
      assert.equal(v.acceptance, null);
      // The replacement before a held review was measured as usual; the held attempt's whole reservation stays counted.
      const spent = role === 'reviewer' ? SOL_MICROS : 0;
      if (role === 'reviewer') assert.deepEqual([replacement.costState, replacement.actualMicros], ['measured', SOL_MICROS]);
      assert.deepEqual([v.billing.reservedUsd, v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd],
        ['0.000000', (spent / 1e6).toFixed(6), (held.reservedMicros / 1e6).toFixed(6)]);
      assert.equal(v.cloudRoute.remaining.usd, ((1e6 - spent - held.reservedMicros) / 1e6).toFixed(4));
      const receipt = await w.engine.receipt(w.id);
      assert.deepEqual([(await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, receipt.billing], [true, v.billing]);
      assert.deepEqual(receipt.events.filter(e => e.type === 'cost.usage_unreconciled').map(e => e.data), problem ? [{ attemptId: held.id, problem }] : []);
      // No further paid call: a Retry meets the hold, and so does one after a restart over the saved state.
      const sent = w.sent.length;
      await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
      await quiet(w.engine);
      assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, sent]);
      const store = new MemoryStore();
      store.data = structuredClone(w.store.data);
      const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
      await fresh.engine.init();
      await quiet(fresh.engine);
      const reopened = fresh.engine.view(w.id);
      assert.deepEqual([reopened.status, reopened.blocked?.reason, reopened.billing], ['paused', 'unpriced_billing_tier', v.billing]);
      const reopenedReceipt = await fresh.engine.receipt(w.id);
      assert.deepEqual(reopenedReceipt, await w.engine.receipt(w.id));
      assert.equal((await verifyReceipt(reopenedReceipt, fresh.engine.checkpoint(w.id))).ok, true);
      await fresh.engine.retry(PERSON, w.id, rev(fresh.engine, w.id));
      await quiet(fresh.engine);
      assert.deepEqual([fresh.engine.view(w.id).blocked?.reason, fresh.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, sent],
        'nothing is sent after the restart either');
    });
}

// OpenAI's documented text_tokens breakdown on the replacement, and Anthropic's report of the global inference the request
// names on the reviewer, are priced at the configured rates: the job completes with nothing held (on fada47e the text_tokens
// reply was left unknown with its reservation counted).
test('documented text_tokens on the replacement and global inference on the reviewer are priced as usual; nothing is held', docker, async t => {
  const w = await cloudJob(t, { handlers: {
    replacement: i => solBody(i, { usage: { ...ADV_SOL, prompt_tokens_details: { cached_tokens: 0, text_tokens: 1200 },
      completion_tokens_details: { reasoning_tokens: 0, text_tokens: 200 } } }),
    reviewer: payload => ({ respond: true, body: { model: OPUS, content: [{ type: 'text', text: JSON.stringify(passReview(payload)) }], stop_reason: 'end_turn',
      usage: { ...ADV_OPUS, inference_geo: 'global' } } }),
  }, spec: { caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 1 } } });
  await primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL });
  await quiet(w.engine);
  const v = w.engine.view(w.id);
  assert.deepEqual([v.status, w.sent.map(s => s.provider), v.billing.unpricedExposure ?? false], ['complete', ['openai', 'anthropic'], false], JSON.stringify(v.blocked));
  const replacement = v.attempts.find(a => a.connectionId === w.replacement.id), reviewer = v.attempts.find(a => a.connectionId === w.reviewer.id);
  assert.deepEqual([replacement.costState, replacement.actualMicros, reviewer.costState, reviewer.actualMicros], ['measured', SOL_MICROS, 'measured', OPUS_MICROS]);
  assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd], [((SOL_MICROS + OPUS_MICROS) / 1e6).toFixed(6), '0.000000']);
  assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
});

// Codex's review of 307d56f ("Ordinary customer jobs": customer-usage.test.mjs, customer-usage.json and normal-sequence.json).
// On the normal card a first reviewer reply reported 301 thinking tokens within its 300 output tokens and a grounded finding:
// 307d56f measured it at 300 output tokens, used the review, and sent an OpenAI repair and a second review with no decision
// by the owner. The interrupted-work card did the same, and the receipt kept no thinking subtotal. Every ordinary Anthropic
// reply is now reconciled as the reviewer qualification runner reconciles its frozen replies (src/usage-reconciliation.js):
// usage that contradicts itself or its request is never measured and nothing from the reply is used; its charge stays
// unknown at no less than its reservation or its reported usage at the trusted price; its record names the contradiction
// and the counts reported; and no further paid call goes out under the approval, not on Continue, Retry or Resume, nor
// after a restart. Usage that agrees settles as before.
const NUMBER_FIX = { tool: 'check_edit', edits: [{ path: 'index.js', find: 'a+b', replace: 'Number(a)+Number(b)' }] };
// Codex's usage block, with the thinking subtotal it reports.
const thinkingUsage = thinking => ({ input_tokens: 2000, output_tokens: 300, service_tier: 'standard', inference_geo: 'global',
  output_tokens_details: { thinking_tokens: thinking } });
// The input bound of a request as its reservation used it: one token per byte of the system and user text plus 1,024.
const inputBound = payload => Buffer.byteLength(payload.system) + Buffer.byteLength(payload.messages[0].content) + 1024;
const wrongLine = { ...groundedFinding, a_entry: { file: 'index.js', line: 40 }, b_divergence: { file: 'index.js', line: 40, end_line: 40 },
  c_destination: { file: 'index.js', line: 40, place: 'at' } };
// The two customer cards Codex ran. On the normal card Claude Code completes the change, the first review fails with a
// finding grounded on line 2 of its files and the replacement repairs; on the interrupted-work card Claude Code stops
// unfinished, the replacement continues, then the same review and repair follow. providers is the route a first review that
// agrees takes.
const COMPLETED = { 'index.js': '// Sum of two inputs, completed by the primary.\nmodule.exports=(a,b)=>a+b;\n' };
const CUSTOMER_CARDS = {
  normal: { maxCostUsd: 0.7, ends: w => primaryEnds(w, 'completed', COMPLETED, { proof: evidence('stop') }),
    replacement: () => NUMBER_FIX, providers: ['anthropic', 'openai', 'anthropic'] },
  interrupted: { maxCostUsd: 0.8, ends: w => primaryEnds(w, 'worker_lost', { 'index.js': PARTIAL }),
    replacement: (inputs, n) => n === 1 ? replacementReply(inputs) : NUMBER_FIX, providers: ['openai', 'anthropic', 'openai', 'anthropic'] },
};
// A card whose first review reports `first` as its usage (a block, or a function of the request) with a grounded finding, or
// with the decision `review` gives; every later review passes with 280 thinking tokens within 300.
async function customerJob(t, card, first, { review = null } = {}) {
  const { maxCostUsd, ends, replacement } = CUSTOMER_CARDS[card];
  const decision = payload => review?.(payload) ?? { decision: 'fail', findings: [groundedFinding], reviewBinding: reviewerInputs(payload).reviewBinding };
  const w = await cloudJob(t, { spec: { caps: { maxCalls: 6, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd } }, handlers: { replacement,
    reviewer: (payload, n) => ({ respond: true, body: { model: OPUS, stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(n > 1 ? passReview(payload) : decision(payload)) }],
      usage: n > 1 ? thinkingUsage(280) : typeof first === 'function' ? first(payload) : first } }) } });
  await ends(w);
  await quiet(w.engine);
  return w;
}
// The engine restarted over a copy of the state saved at the hold, with the same keys and the same stand-in transport.
async function restartedAt(w, data) {
  const store = new MemoryStore();
  store.data = structuredClone(data);
  const fresh = setup({ store, vault: w.vault, workers: { openai_compat: openaiCompat, anthropic } });
  await fresh.engine.init();
  await quiet(fresh.engine);
  return fresh.engine;
}
// The owner's next steps under the same approval: Continue with the approved reviewer, Retry, and Stop, Resume and Retry.
// Each meets the hold with the charge unchanged, and none sends anything.
async function ownerStepsSendNothing(w, engine) {
  const sent = w.sent.length, { billing } = engine.view(w.id);
  const held = step => assert.deepEqual([engine.view(w.id).status, engine.view(w.id).blocked?.reason, engine.view(w.id).billing, w.sent.length],
    ['paused', 'unpriced_billing_tier', billing, sent], step);
  await engine.continueWith(PERSON, w.id, { role: 'checker', connectionId: w.reviewer.id, ...rev(engine, w.id) });
  await quiet(engine);
  held('Continue');
  assert.match(engine.view(w.id).blocked.detail, /, or usage that contradicts itself or its request or cannot be read\), so no further paid call is sent under this grant\.$/);
  assert.match(engine.view(w.id).summary.happening, /, or reported usage that contradicts itself or its request or cannot be read\), so no further paid call is sent/);
  await engine.retry(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  held('Retry');
  await engine.stop(PERSON, w.id, 'stopped by the person');
  await engine.resume(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  assert.deepEqual([engine.view(w.id).blocked?.reason, w.sent.length], ['resume_ready', sent]);
  await engine.retry(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  held('Resume, then Retry');
  assert.equal((await verifyReceipt(await engine.receipt(w.id), engine.checkpoint(w.id))).ok, true);
}

for (const card of Object.keys(CUSTOMER_CARDS)) {
  test('customer usage, ' + card + ' card: a first review reporting 301 thinking tokens within 300 holds before any repair or second review, ' +
    'also after Continue, Retry, Resume and a restart', docker, async t => {
    const w = await customerJob(t, card, thinkingUsage(301));
    const v = w.engine.view(w.id), route = CUSTOMER_CARDS[card].providers;
    const providers = route.slice(0, route.indexOf('anthropic') + 1);
    assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.acceptance, v.decisions, v.reviews],
      ['paused', 'usage_contradiction', providers, null, [], []], JSON.stringify(v.blocked));
    assert.match(v.summary.happening, /^Paused: the provider reported usage that contradicts itself or the request \(thinking tokens above the output/);
    const held = v.attempts.find(a => a.action === 'review');
    // Nothing from the reply is used: no review, finding, model or measured charge.
    assert.deepEqual([held.state, held.error.kind, held.costState, held.actualMicros, held.usage, held.model, held.modelAdmission],
      ['failed', 'usage_contradiction', 'unknown', null, null, null, { approved: OPUS, reported: OPUS, basis: 'exact' }]);
    assert.deepEqual(v.findings.filter(f => f.by === w.reviewer.principalId), [], 'no finding from the held reply');
    // The liability counted: the larger of the reservation and the largest reported usage (the 301 thinking tokens as
    // output) at the trusted price ($4 and $20). The record names those largest counts, as they differ from the top level.
    const priced = 2000 * 4 + 301 * 20;
    assert.ok(held.reservedMicros > priced);
    assert.deepEqual(held.usageContradiction, { problem: 'thinking_exceeds_output', reported: { input_tokens: 2000, output_tokens: 300, thinking_tokens: 301 },
      largest: { input_tokens: 2000, output_tokens: 301 }, liabilityMicros: held.reservedMicros });
    const spent = card === 'interrupted' ? SOL_MICROS : 0;
    assert.deepEqual([v.billing.reservedUsd, v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure],
      ['0.000000', (spent / 1e6).toFixed(6), (held.reservedMicros / 1e6).toFixed(6), true]);
    assert.ok(v.reconciliations.some(r => r.attemptId === held.id && /contradicts itself or its request, or cannot be read \(thinking exceeds output\)/.test(r.next)));
    // The receipt keeps the code and the reported thinking subtotal, and verifies.
    const receipt = await w.engine.receipt(w.id);
    assert.deepEqual([(await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, receipt.billing], [true, v.billing]);
    const recorded = receipt.attempts.find(a => a.id === held.id);
    assert.deepEqual([recorded.usageContradiction, recorded.error.kind], [held.usageContradiction, 'usage_contradiction']);
    assert.deepEqual(receipt.events.filter(e => e.type === 'cost.usage_contradiction').map(e => e.data), [{ attemptId: held.id, ...held.usageContradiction }]);
    const saved = structuredClone(w.store.data);
    await ownerStepsSendNothing(w, w.engine);
    // Restarted over the state saved at the hold: the same hold, charge and receipt, and still nothing is sent.
    const fresh = await restartedAt(w, saved);
    const reopened = fresh.view(w.id);
    assert.deepEqual([reopened.status, reopened.blocked?.reason, reopened.billing, reopened.attempts.find(a => a.id === held.id).usageContradiction],
      ['paused', 'usage_contradiction', v.billing, held.usageContradiction]);
    assert.deepEqual(await fresh.receipt(w.id), receipt);
    await ownerStepsSendNothing(w, fresh);
    assert.deepEqual(w.sent.map(s => s.provider), providers, 'no repair and no second review, whatever the owner pressed');
  });

  test('customer usage, ' + card + ' card: the control, 280 thinking tokens within 300, is measured and finishes as before', docker, async t => {
    const w = await customerJob(t, card, thinkingUsage(280));
    const v = w.engine.view(w.id);
    assert.deepEqual([v.status, w.sent.map(s => s.provider), v.decisions, v.billing.unpricedExposure ?? false],
      ['complete', CUSTOMER_CARDS[card].providers, [], false], JSON.stringify(v.blocked));
    const reviews = v.attempts.filter(a => a.action === 'review');
    assert.deepEqual(reviews.map(a => [a.state, a.costState, a.usage, a.actualMicros, a.usageContradiction ?? null]),
      reviews.map(() => ['executed', 'measured', { inputTokens: 2000, outputTokens: 300 }, OPUS_MICROS, null]));
    assert.deepEqual(v.reviews.map(r => r.verdict), ['fail', 'pass']);
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.equal(JSON.stringify(receipt).includes('thinking_tokens'), false, 'a reply that agrees keeps the record it kept before');
    assert.equal(receipt.events.some(e => e.type === 'cost.usage_contradiction'), false);
  });
}

// Each shape the runner holds, on the first review of the normal card: [the code, the first review's usage (a block, or a
// function of its request), the reported usage at the trusted price (a function of the held attempt), the counts the record
// keeps, and the largest counts it keeps where they differ from those (the adversarial review of e022e21, minor 4: a usage
// step's output, or the thinking subtotal, which the liability is priced from)]. A liability is never counted below the
// reservation or that price.
const CONTRADICTING_USAGE = {
  '50,000 thinking tokens within 300, priced past the reservation': ['thinking_exceeds_output', thinkingUsage(50000), () => 2000 * 4 + 50000 * 20,
    { input_tokens: 2000, output_tokens: 300, thinking_tokens: 50000 }, { input_tokens: 2000, output_tokens: 50000 }],
  'output above max_tokens': ['output_exceeds_limit', { ...ADV_OPUS, output_tokens: 8001 }, () => 2000 * 4 + 8001 * 20,
    { input_tokens: 2000, output_tokens: 8001 }, null],
  'input above the input bound of its request': ['input_exceeds_bound', p => ({ ...ADV_OPUS, input_tokens: inputBound(p) + 1 }), a => (a.promptBytes + 1) * 4 + 300 * 20,
    a => ({ input_tokens: a.promptBytes + 1, output_tokens: 300 }), null],
  'an output breakdown that is text': ['output_details_malformed', { ...ADV_OPUS, output_tokens_details: 'thinking 280' }, () => OPUS_MICROS,
    { input_tokens: 2000, output_tokens: 300 }, null],
  'a thinking count written as text': ['thinking_exceeds_output', { ...ADV_OPUS, output_tokens_details: { thinking_tokens: '280' } }, () => OPUS_MICROS,
    { input_tokens: 2000, output_tokens: 300 }, null],
  'a fractional thinking count': ['thinking_exceeds_output', { ...ADV_OPUS, output_tokens_details: { thinking_tokens: 280.5 } }, () => OPUS_MICROS,
    { input_tokens: 2000, output_tokens: 300, thinking_tokens: 280.5 }, null],
  'a usage step with 9,000 output tokens beside 300': ['iteration_contradicts_usage', { ...ADV_OPUS, iterations: [{ type: 'message', input_tokens: 2000, output_tokens: 9000 }] },
    () => 2000 * 4 + 9000 * 20, { input_tokens: 2000, output_tokens: 300 }, { input_tokens: 2000, output_tokens: 9000 }],
  'a fallback step from another model': ['iteration_contradicts_usage', { ...ADV_OPUS, iterations: [{ type: 'fallback_message', model: 'claude-fable-5-2',
    input_tokens: 2000, output_tokens: 300 }] }, () => OPUS_MICROS, { input_tokens: 2000, output_tokens: 300 }, null],
};
for (const [label, [problem, first, priced, reported, largest]] of Object.entries(CONTRADICTING_USAGE)) {
  test('customer usage, normal card: a first review reporting ' + label + ' holds with ' + problem + ' and no further paid call', docker, async t => {
    const w = await customerJob(t, 'normal', first);
    const v = w.engine.view(w.id), held = v.attempts.find(a => a.action === 'review');
    assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.reviews, v.acceptance], ['paused', 'usage_contradiction', ['anthropic'], [], null],
      JSON.stringify(v.blocked));
    const liability = Math.max(held.reservedMicros, priced(held));
    assert.deepEqual([held.state, held.costState, held.usage, held.usageContradiction], ['failed', 'unknown', null,
      { problem, reported: typeof reported === 'function' ? reported(held) : reported, ...(largest ? { largest } : {}), liabilityMicros: liability }]);
    assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure], ['0.000000', (liability / 1e6).toFixed(6), true]);
    assert.equal(v.cloudRoute.remaining.usd, (Math.max(0, 700_000 - liability) / 1e6).toFixed(4));
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
    await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
    await quiet(w.engine);
    assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, 1]);
  });
}

// The adversarial review of e022e21. Problem 1: usage whose input or output count the adapter could not decode skipped the
// reconciliation, so its review was used and a repair and a second review followed, or a passing review was accepted, with
// only the reservation counted. The runner holds every such shape (its LARGE_HOLDS), and every ordinary Anthropic reply now
// holds it too, as usage_unreadable. Problem 2: usage the adapter flags for a category no price here covers had its review
// used whatever else it reported; a contradiction beside such a category now holds the reply unread too. Each shape runs on
// both customer cards, with a failing review and with a passing one: the job holds before any repair or second review,
// nothing from the reply is used, its charge stays unknown at no less than its reservation or its largest reported usage at
// the trusted price, its record names the numbers the provider reported (and the largest counts where they differ), and a
// Retry sends nothing. [the code, the first review's usage, the counts the record keeps, the largest counts where they
// differ, and the largest reported usage at the trusted price ($4 and $20 per million tokens)]
const SAFE = Number.MAX_SAFE_INTEGER;
const atOpus = (input, output) => Math.ceil(input * 4) + Math.ceil(output * 20);
const withoutOutput = (({ output_tokens, ...rest }) => rest)(ADV_OPUS);
const twoSteps = second => ({ ...ADV_OPUS, iterations: [{ type: 'message', input_tokens: 2000, output_tokens: 300 }, { input_tokens: 2000, output_tokens: 300, ...second }] });
const UNREADABLE_USAGE = {
  'an output count that is a fraction above max_tokens': [{ ...ADV_OPUS, output_tokens: 8000.5 }, { input_tokens: 2000, output_tokens: 8000.5 }, null,
    atOpus(2000, 8000.5)],
  'an output count past the safe integers': [{ ...ADV_OPUS, output_tokens: 1e20 }, { input_tokens: 2000, output_tokens: 1e20 },
    { input_tokens: 2000, output_tokens: SAFE }, SAFE],
  'an output count written as text above max_tokens': [{ ...ADV_OPUS, output_tokens: '9000' }, { input_tokens: 2000 }, { input_tokens: 2000, output_tokens: 0 },
    atOpus(2000, 0)],
  'a negative output count beside 301 thinking tokens': [{ ...ADV_OPUS, output_tokens: -1, output_tokens_details: { thinking_tokens: 301 } },
    { input_tokens: 2000, output_tokens: -1, thinking_tokens: 301 }, { input_tokens: 2000, output_tokens: 301 }, atOpus(2000, 301)],
  'a null output count beside 301 thinking tokens': [{ ...ADV_OPUS, output_tokens: null, output_tokens_details: { thinking_tokens: 301 } },
    { input_tokens: 2000, thinking_tokens: 301 }, { input_tokens: 2000, output_tokens: 301 }, atOpus(2000, 301)],
  'no output count beside 50,000 thinking tokens, priced past the cap': [{ ...withoutOutput, output_tokens_details: { thinking_tokens: 50000 } },
    { input_tokens: 2000, thinking_tokens: 50000 }, { input_tokens: 2000, output_tokens: 50000 }, atOpus(2000, 50000)],
  'an input count past the safe integers': [{ ...ADV_OPUS, input_tokens: 1e20 }, { input_tokens: 1e20, output_tokens: 300 },
    { input_tokens: SAFE, output_tokens: 300 }, SAFE],
  'an input count written as text beside 301 thinking tokens': [{ ...ADV_OPUS, input_tokens: '2000', output_tokens_details: { thinking_tokens: 301 } },
    { output_tokens: 300, thinking_tokens: 301 }, { input_tokens: 0, output_tokens: 301 }, atOpus(0, 301)],
  // A reply with no usage block names no billing tier either, so on this card the tier rule already holds it unread with its
  // reservation (Codex's billing review of b313812, problem 1); the generic route holds it as usage_unreadable
  // (cloud-price.test.js).
};
const UNPRICED_CONTRADICTIONS = {
  'an output breakdown that is a number': ['output_details_malformed', { ...ADV_OPUS, output_tokens_details: 5 }, { input_tokens: 2000, output_tokens: 300 }, null,
    OPUS_MICROS],
  '301 thinking tokens within 300 beside an unlisted count': ['thinking_exceeds_output', { ...thinkingUsage(301), unlisted_tokens: 1 },
    { input_tokens: 2000, output_tokens: 300, thinking_tokens: 301 }, { input_tokens: 2000, output_tokens: 301 }, atOpus(2000, 301)],
  '50,000 thinking tokens within 300 beside an unlisted count': ['thinking_exceeds_output', { ...thinkingUsage(50000), unlisted_tokens: 1 },
    { input_tokens: 2000, output_tokens: 300, thinking_tokens: 50000 }, { input_tokens: 2000, output_tokens: 50000 }, atOpus(2000, 50000)],
  'two usage steps equal to the reply': ['iteration_contradicts_usage', twoSteps({ type: 'message' }), { input_tokens: 2000, output_tokens: 300 }, null, OPUS_MICROS],
  'a second, fallback usage step': ['iteration_contradicts_usage', twoSteps({ type: 'fallback_message' }), { input_tokens: 2000, output_tokens: 300 }, null,
    OPUS_MICROS],
  'usage steps given as null': ['iteration_contradicts_usage', { ...ADV_OPUS, iterations: null }, { input_tokens: 2000, output_tokens: 300 }, null, OPUS_MICROS],
  'usage steps given as one object': ['iteration_contradicts_usage', { ...ADV_OPUS, iterations: { type: 'message', input_tokens: 2000, output_tokens: 300 } },
    { input_tokens: 2000, output_tokens: 300 }, null, OPUS_MICROS],
  'an unlisted count beside 25,000 input and 8,000 output tokens': ['input_exceeds_bound', { ...ADV_OPUS, input_tokens: 25000, output_tokens: 8000, unlisted_tokens: 25 },
    { input_tokens: 25000, output_tokens: 8000 }, null, atOpus(25000, 8000)],
};
const HELD_USAGE = { ...Object.fromEntries(Object.entries(UNREADABLE_USAGE).map(([label, row]) => [label, ['usage_unreadable', ...row]])), ...UNPRICED_CONTRADICTIONS };
for (const [label, [problem, first, reported, largest, priced]] of Object.entries(HELD_USAGE)) {
  for (const card of Object.keys(CUSTOMER_CARDS)) {
    test('customer usage, ' + card + ' card: a first review reporting ' + label + ' holds with ' + problem + ' before any repair or second review, ' +
      'whether it fails or passes', docker, async t => {
      const { maxCostUsd, providers: route } = CUSTOMER_CARDS[card];
      const providers = route.slice(0, route.indexOf('anthropic') + 1), spent = card === 'interrupted' ? SOL_MICROS : 0;
      for (const review of [null, passReview]) {
        t.mock.restoreAll();
        const w = await customerJob(t, card, first, { review });
        const v = w.engine.view(w.id), held = v.attempts.find(a => a.action === 'review'), verdict = review ? 'pass' : 'fail';
        assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.reviews, v.acceptance, v.decisions],
          ['paused', 'usage_contradiction', providers, [], null, []], verdict + ' ' + JSON.stringify(v.blocked));
        const liability = Math.max(held.reservedMicros, priced);
        const record = { problem, reported, ...(largest ? { largest } : {}), liabilityMicros: liability };
        assert.deepEqual([held.state, held.error.kind, held.costState, held.actualMicros, held.usage, held.model, held.usageProblem ?? null, held.usageContradiction],
          ['failed', 'usage_contradiction', 'unknown', null, null, null, null, record], verdict);
        assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure], [(spent / 1e6).toFixed(6), (liability / 1e6).toFixed(6), true],
          verdict);
        assert.equal(v.cloudRoute.remaining.usd, (Math.max(0, Math.round(maxCostUsd * 1e6) - spent - liability) / 1e6).toFixed(4), verdict);
        const receipt = await w.engine.receipt(w.id);
        assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true, verdict);
        assert.deepEqual([receipt.attempts.find(a => a.id === held.id).usageContradiction, receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.type)],
          [record, ['cost.usage_contradiction']], verdict);
        await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
        await quiet(w.engine);
        assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.engine.view(w.id).billing, w.sent.length], ['unpriced_billing_tier', v.billing, providers.length], verdict);
      }
    });
  }
}

// Usage that agrees with itself and its request is measured and the card goes on as before: an output breakdown within the
// output or given as null, an empty list of usage steps (Codex's scoped decision 2), a step equal to the reply, and input
// and output exactly at the request's limits.
const AGREEING_USAGE = {
  'thinking tokens equal to the output': [thinkingUsage(300), () => OPUS_MICROS],
  'an output breakdown given as null': [{ ...ADV_OPUS, output_tokens_details: null }, () => OPUS_MICROS],
  'an empty list of usage steps': [{ ...ADV_OPUS, iterations: [] }, () => OPUS_MICROS],
  'a usage step equal to the reply': [{ ...ADV_OPUS, iterations: [{ type: 'message', model: OPUS, input_tokens: 2000, output_tokens: 300,
    service_tier: 'standard', speed: 'standard', inference_geo: 'global', output_tokens_details: { thinking_tokens: 280 } }] }, () => OPUS_MICROS],
  'input at the input bound of its request and output at max_tokens': [p => ({ ...ADV_OPUS, input_tokens: inputBound(p), output_tokens: 8000 }),
    a => a.reservedMicros],
};
for (const [label, [first, measured]] of Object.entries(AGREEING_USAGE)) {
  test('customer usage, normal card: a first review reporting ' + label + ' is measured and the card finishes as before', docker, async t => {
    const w = await customerJob(t, 'normal', first);
    const v = w.engine.view(w.id), [review] = v.attempts.filter(a => a.action === 'review');
    assert.deepEqual([v.status, w.sent.map(s => s.provider), v.reviews.map(r => r.verdict), v.billing.unpricedExposure ?? false],
      ['complete', CUSTOMER_CARDS.normal.providers, ['fail', 'pass'], false], JSON.stringify(v.blocked));
    assert.deepEqual([review.state, review.costState, review.actualMicros, review.usageContradiction ?? null], ['executed', 'measured', measured(review), null]);
    assert.equal((await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id))).ok, true);
  });
}

// A review the cloud turn rejects (a finding that cites a line the file does not have) carries its usage in the error, so
// the same reconciliation applies: with 301 thinking tokens within 300 it holds for its usage and a Retry sends nothing;
// with 280 it is measured and held for the rejected review, as before, and the owner's Retry sends the next review.
test('customer usage, normal card: a rejected review is reconciled as a usable one before its charge settles', docker, async t => {
  const rejected = payload => ({ decision: 'fail', findings: [wrongLine], reviewBinding: reviewerInputs(payload).reviewBinding });
  const w = await customerJob(t, 'normal', thinkingUsage(301), { review: rejected });
  let v = w.engine.view(w.id), held = v.attempts.find(a => a.action === 'review');
  assert.deepEqual([v.blocked?.reason, held.error.kind, held.costState, held.usageContradiction?.reported.thinking_tokens, w.sent.length],
    ['usage_contradiction', 'usage_contradiction', 'unknown', 301, 1], JSON.stringify(v.blocked));
  await w.engine.retry(PERSON, w.id, rev(w.engine, w.id));
  await quiet(w.engine);
  assert.deepEqual([w.engine.view(w.id).blocked?.reason, w.sent.length], ['unpriced_billing_tier', 1]);
  t.mock.restoreAll();
  const control = await customerJob(t, 'normal', thinkingUsage(280), { review: rejected });
  v = control.engine.view(control.id);
  held = v.attempts.find(a => a.action === 'review');
  assert.deepEqual([v.blocked?.reason, held.error.kind, held.costState, held.actualMicros, held.usageContradiction ?? null, v.billing.unpricedExposure ?? false],
    ['review_rejected', 'review_rejected', 'measured', OPUS_MICROS, null, false]);
  await control.engine.retry(PERSON, control.id, rev(control.engine, control.id));
  await quiet(control.engine);
  assert.equal(control.sent.length, 2, 'the owner\'s Retry sends the next review, as before');
});

// Codex's review of 73e7548 (his openai-cap.test.mjs and openai-cap-summary.json): on both customer cards an
// OpenAI gpt-6.2-sol request sent with max_completion_tokens 4096 got a reply reporting 4,097 completion tokens (3,947 of them
// reasoning), 1,200 input tokens and a consistent total of 5,297. 73e7548 measured it at $0.043370, within its reservation,
// used its edit and sent the next paid calls: on the interrupted-work card a review, an OpenAI repair and a second review; on
// the normal card, where the Sol call is the repair, the second review. Every paid OpenAI reply is now reconciled as an
// Anthropic reply is (chatUsageReport, src/usage-reconciliation.js): usage that contradicts itself or its request, or cannot
// be read, is never measured and nothing from the reply is used; its charge stays unknown at no less than its reservation or
// its largest reported usage at the trusted price ($2 input and $10 output per million tokens); its record names the code
// and the counts reported; and no further paid call goes out under the approval, not on Continue, Retry or Resume, nor after
// a restart. 4,096 of 4,096 is measured and the card finishes as before.
const solUsage = completion => ({ prompt_tokens: 1200, completion_tokens: completion, total_tokens: 1200 + completion,
  completion_tokens_details: { reasoning_tokens: completion - 150 } });
const atSol = (input, output) => Math.ceil(input * 2) + Math.ceil(output * 10);
// A customer card whose nth Sol reply (the first by default: the continuation on the interrupted-work card, the repair on the
// normal card) reports `usage`: a block, a function of the input bound of its request, or undefined for none. Every first
// review fails with a grounded finding and every later one passes, each with 280 thinking tokens within 300.
async function solCardJob(t, card, usage, nth = 1) {
  const { maxCostUsd, ends, replacement } = CUSTOMER_CARDS[card];
  let bound = null;
  const w = await cloudJob(t, { spec: { caps: { maxCalls: 6, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd } }, handlers: {
    gate: record => { if (record.provider === 'openai') bound = inputBound({ system: record.payload.messages[0].content, messages: [record.payload.messages[1]] }); },
    replacement: (inputs, n) => n !== nth ? replacement(inputs, n) : { respond: true, body: { model: SOL, service_tier: 'default',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(replacement(inputs, n)) } }],
      ...(usage === undefined ? {} : { usage: typeof usage === 'function' ? usage(bound) : usage }) } },
    reviewer: (payload, n) => ({ respond: true, body: { model: OPUS, stop_reason: 'end_turn', usage: thinkingUsage(280), content: [{ type: 'text',
      text: JSON.stringify(n > 1 ? passReview(payload) : { decision: 'fail', findings: [groundedFinding], reviewBinding: reviewerInputs(payload).reviewBinding }) }] } }),
  } });
  await ends(w);
  await quiet(w.engine);
  return w;
}
// The owner's steps after an OpenAI hold, under the same approval: Continue with the replacement as builder and with the
// reviewer as checker (in the order given), Retry, and Stop, Resume and Retry. The first Continue meets the saved grant hold;
// once the job shows that hold, which authorizes no change of provider, the other Continue is refused before anything is
// prepared. None sends anything and the charge stays as it was.
async function solOwnerSteps(w, engine, first = 'builder') {
  const sent = w.sent.length, { billing } = engine.view(w.id);
  const held = step => assert.deepEqual([engine.view(w.id).status, engine.view(w.id).billing, w.sent.length], ['paused', billing, sent], step);
  for (const role of first === 'builder' ? ['builder', 'checker'] : ['checker', 'builder']) {
    const refusal = await engine.continueWith(PERSON, w.id, { role, connectionId: role === 'builder' ? w.replacement.id : w.reviewer.id, ...rev(engine, w.id) })
      .then(() => null, e => e.code);
    await quiet(engine);
    held('Continue as ' + role);
    assert.ok(refusal === null || refusal === 'CONNECTION_NOT_ALLOWED', 'Continue as ' + role + ': ' + refusal);
  }
  assert.equal(engine.view(w.id).blocked?.reason, 'unpriced_billing_tier');
  assert.match(engine.view(w.id).blocked.detail, /, or usage that contradicts itself or its request or cannot be read\), so no further paid call is sent under this grant\.$/);
  await engine.retry(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  held('Retry');
  await engine.stop(PERSON, w.id, 'stopped by the person');
  await engine.resume(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  assert.deepEqual([engine.view(w.id).blocked?.reason, w.sent.length], ['resume_ready', sent]);
  await engine.retry(PERSON, w.id, rev(engine, w.id));
  await quiet(engine);
  held('Resume, then Retry');
  assert.equal(engine.view(w.id).blocked?.reason, 'unpriced_billing_tier');
  assert.equal((await verifyReceipt(await engine.receipt(w.id), engine.checkpoint(w.id))).ok, true);
}

for (const card of Object.keys(CUSTOMER_CARDS)) {
  const route = CUSTOMER_CARDS[card].providers, call = card === 'interrupted' ? 'continuation' : 'repair';
  const providers = route.slice(0, route.indexOf('openai') + 1);
  test('customer usage, ' + card + ' card: a Sol ' + call + ' reporting 4,097 completion tokens against the 4,096 it was sent holds after that one call, ' +
    'also after Continue, Retry, Resume and a restart', docker, async t => {
    const w = await solCardJob(t, card, solUsage(4097));
    const v = w.engine.view(w.id);
    assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.acceptance, v.decisions], ['paused', 'usage_contradiction', providers, null, []],
      JSON.stringify(v.blocked));
    assert.equal(w.sent.find(s => s.provider === 'openai').payload.max_completion_tokens, 4096);
    assert.match(v.summary.happening, /^Paused: the provider reported usage that contradicts itself or the request \(/);
    const sol = v.attempts.find(a => a.connectionId === w.replacement.id);
    // Nothing from the reply is used: no edit, version, model or measured charge.
    assert.deepEqual([sol.state, sol.error.kind, sol.costState, sol.actualMicros, sol.usage, sol.model, sol.maxOutputTokens, sol.modelAdmission],
      ['failed', 'usage_contradiction', 'unknown', null, null, null, 4096, { approved: SOL, reported: SOL, basis: 'exact' }]);
    assert.ok(v.candidates.every(c => c.attemptId !== sol.id), 'no version from the held reply');
    // Its liability: the larger of the reservation and the reported usage at the trusted price ($0.043370, below it).
    assert.ok(sol.reservedMicros > atSol(1200, 4097));
    const record = { problem: 'output_exceeds_limit', reported: { prompt_tokens: 1200, completion_tokens: 4097, reasoning_tokens: 3947, total_tokens: 5297 },
      liabilityMicros: sol.reservedMicros };
    assert.deepEqual(sol.usageContradiction, record);
    const spent = card === 'normal' ? OPUS_MICROS : 0;
    assert.deepEqual([v.billing.reservedUsd, v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure],
      ['0.000000', (spent / 1e6).toFixed(6), (sol.reservedMicros / 1e6).toFixed(6), true]);
    assert.ok(v.reconciliations.some(r => r.attemptId === sol.id && /contradicts itself or its request, or cannot be read \(output exceeds limit\)/.test(r.next)));
    // The receipt keeps the code and the counts reported, the chained event carries the same record, and it verifies.
    const receipt = await w.engine.receipt(w.id);
    assert.deepEqual([(await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, receipt.billing], [true, v.billing]);
    assert.deepEqual([receipt.attempts.find(a => a.id === sol.id).usageContradiction, receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.data)],
      [record, [{ attemptId: sol.id, ...record }]]);
    const saved = structuredClone(w.store.data);
    await solOwnerSteps(w, w.engine, 'builder');
    // Restarted over the state saved at the hold: the same hold, charge and receipt, and still nothing is sent.
    const fresh = await restartedAt(w, saved);
    const reopened = fresh.view(w.id);
    assert.deepEqual([reopened.status, reopened.blocked?.reason, reopened.billing, reopened.attempts.find(a => a.id === sol.id).usageContradiction],
      ['paused', 'usage_contradiction', v.billing, record]);
    assert.deepEqual(await fresh.receipt(w.id), receipt);
    await solOwnerSteps(w, fresh, 'checker');
    assert.deepEqual(w.sent.map(s => s.provider), providers, 'nothing more was sent, whatever the owner pressed');
  });

  test('customer usage, ' + card + ' card: the control, a Sol ' + call + ' reporting 4,096 completion tokens of 4,096, is measured and finishes as before',
    docker, async t => {
    const w = await solCardJob(t, card, solUsage(4096));
    const v = w.engine.view(w.id);
    assert.deepEqual([v.status, w.sent.map(s => s.provider), v.decisions, v.billing.unpricedExposure ?? false], ['complete', route, [], false], JSON.stringify(v.blocked));
    const [sol] = v.attempts.filter(a => a.connectionId === w.replacement.id);
    assert.deepEqual([sol.state, sol.costState, sol.usage, sol.actualMicros, sol.usageContradiction ?? null],
      ['executed', 'measured', { inputTokens: 1200, outputTokens: 4096, reasoningTokens: 3946 }, atSol(1200, 4096), null]);
    assert.ok(v.candidates.some(c => c.attemptId === sol.id));
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.equal(receipt.events.some(e => e.type.startsWith('cost.usage')), false, 'a reply that agrees keeps the record it kept before');
  });
}

// The interrupted-work card's second Sol call, the repair after the first review's finding, is reconciled the same way:
// 4,097 completion tokens hold after it, with no second review.
test('customer usage, interrupted card: a Sol repair reporting 4,097 completion tokens holds before the second review', docker, async t => {
  const w = await solCardJob(t, 'interrupted', solUsage(4097), 2);
  const v = w.engine.view(w.id), repair = v.attempts.filter(a => a.connectionId === w.replacement.id)[1];
  assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.acceptance, repair.costState, repair.usageContradiction?.problem],
    ['paused', 'usage_contradiction', ['openai', 'anthropic', 'openai'], null, 'unknown', 'output_exceeds_limit'], JSON.stringify(v.blocked));
  assert.ok(v.candidates.every(c => c.attemptId !== repair.id));
  assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd], [((atSol(1200, 200) + OPUS_MICROS) / 1e6).toFixed(6), (repair.reservedMicros / 1e6).toFixed(6)]);
  await solOwnerSteps(w, w.engine);
  assert.equal(w.sent.length, 3);
});

// Each kind of contradiction Codex's correction lists, on the interrupted-work card's Sol continuation: [the code, the reply's
// usage (a block, a function of the input bound of its request, or undefined for none), the counts the record keeps, the
// largest counts where they differ, and the largest reported usage at the trusted price (each a function of that bound)].
// Each holds after that one call with nothing from the reply used and its charge unknown at no less than its reservation or
// that price, and nothing more is sent on Continue, Retry or Resume, nor after a restart over the state saved at the hold.
const SOL_HELD_USAGE = {
  'input one token above the input bound of its request': ['input_exceeds_bound', b => ({ ...solUsage(200), prompt_tokens: b + 1, total_tokens: b + 201 }),
    b => ({ prompt_tokens: b + 1, completion_tokens: 200, reasoning_tokens: 50, total_tokens: b + 201 }), null, b => atSol(b + 1, 200)],
  '201 reasoning tokens within 200': ['reasoning_exceeds_output', { ...solUsage(200), completion_tokens_details: { reasoning_tokens: 201 } },
    () => ({ prompt_tokens: 1200, completion_tokens: 200, reasoning_tokens: 201, total_tokens: 1400 }), { prompt_tokens: 1200, completion_tokens: 201 }, () => atSol(1200, 201)],
  '50,000 reasoning tokens within 200, priced past the reservation': ['reasoning_exceeds_output', { ...solUsage(200), completion_tokens_details: { reasoning_tokens: 50000 } },
    () => ({ prompt_tokens: 1200, completion_tokens: 200, reasoning_tokens: 50000, total_tokens: 1400 }), { prompt_tokens: 1200, completion_tokens: 50000 },
    () => atSol(1200, 50000)],
  'a completion breakdown that is a number': ['output_details_malformed', { ...solUsage(200), completion_tokens_details: 50 },
    () => ({ prompt_tokens: 1200, completion_tokens: 200, total_tokens: 1400 }), null, () => atSol(1200, 200)],
  'a total that is not its counts added': ['total_mismatch', { ...solUsage(200), total_tokens: 1401 },
    () => ({ prompt_tokens: 1200, completion_tokens: 200, reasoning_tokens: 50, total_tokens: 1401 }), null, () => atSol(1200, 200)],
  'a completion count written as text': ['usage_unreadable', { ...solUsage(200), completion_tokens: '200', completion_tokens_details: undefined },
    () => ({ prompt_tokens: 1200, total_tokens: 1400 }), { prompt_tokens: 1200, completion_tokens: 0 }, () => atSol(1200, 0)],
  'no usage block': ['usage_unreadable', undefined, () => ({}), { prompt_tokens: 0, completion_tokens: 0 }, () => 0],
  '4,097 completion tokens beside an audio count no price here covers': ['output_exceeds_limit', { ...solUsage(4097), prompt_tokens_details: { audio_tokens: 64 } },
    () => ({ prompt_tokens: 1200, completion_tokens: 4097, reasoning_tokens: 3947, total_tokens: 5297 }), null, () => atSol(1200, 4097)],
  // The adversarial review of e225994: an audio count past the completion it is part of, and a second name for the completion
  // count that names another value (one past the limit, beside a completion count at it), hold the same way. The second
  // name's count is the largest completion; the audio count is not priced.
  '4,097 audio tokens inside a 100-token completion': ['audio_exceeds_output', { ...solUsage(100), completion_tokens_details: { reasoning_tokens: 50, audio_tokens: 4097 } },
    () => ({ prompt_tokens: 1200, completion_tokens: 100, reasoning_tokens: 50, total_tokens: 1300 }), null, () => atSol(1200, 100)],
  'output_tokens 4,097 beside completion_tokens 4,096': ['output_count_mismatch', { ...solUsage(4096), output_tokens: 4097 },
    () => ({ prompt_tokens: 1200, completion_tokens: 4096, reasoning_tokens: 3946, total_tokens: 5296 }), { prompt_tokens: 1200, completion_tokens: 4097 },
    () => atSol(1200, 4097)],
};
for (const [label, [problem, usage, reported, largest, priced]] of Object.entries(SOL_HELD_USAGE)) {
  test('customer usage, interrupted card: a Sol continuation reporting ' + label + ' holds with ' + problem + ' after that one call, ' +
    'also after Continue, Retry, Resume and a restart', docker, async t => {
    const w = await solCardJob(t, 'interrupted', usage);
    const v = w.engine.view(w.id), sol = v.attempts.find(a => a.connectionId === w.replacement.id), b = sol.promptBytes;
    assert.deepEqual([v.status, v.blocked?.reason, w.sent.map(s => s.provider), v.acceptance, v.decisions], ['paused', 'usage_contradiction', ['openai'], null, []],
      JSON.stringify(v.blocked));
    const liability = Math.max(sol.reservedMicros, priced(b));
    const record = { problem, reported: reported(b), ...(largest ? { largest } : {}), liabilityMicros: liability };
    assert.deepEqual([sol.state, sol.error.kind, sol.costState, sol.actualMicros, sol.usage, sol.model, sol.usageProblem ?? null, sol.usageContradiction],
      ['failed', 'usage_contradiction', 'unknown', null, null, null, null, record]);
    assert.ok(v.candidates.every(c => c.attemptId !== sol.id), 'no version from the held reply');
    assert.deepEqual([v.billing.usageEstimateUsd, v.billing.unknownLiabilityUsd, v.billing.unpricedExposure], ['0.000000', (liability / 1e6).toFixed(6), true]);
    assert.equal(v.cloudRoute.remaining.usd, (Math.max(0, 800_000 - liability) / 1e6).toFixed(4));
    const receipt = await w.engine.receipt(w.id);
    assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
    assert.deepEqual([receipt.attempts.find(a => a.id === sol.id).usageContradiction, receipt.events.filter(e => e.type.startsWith('cost.usage')).map(e => e.data)],
      [record, [{ attemptId: sol.id, ...record }]]);
    const saved = structuredClone(w.store.data);
    await solOwnerSteps(w, w.engine, 'builder');
    const fresh = await restartedAt(w, saved);
    assert.deepEqual([fresh.view(w.id).blocked?.reason, fresh.view(w.id).billing, fresh.view(w.id).attempts.find(a => a.id === sol.id).usageContradiction],
      ['usage_contradiction', v.billing, record]);
    await solOwnerSteps(w, fresh, 'checker');
    assert.deepEqual(w.sent.map(s => s.provider), ['openai'], 'nothing more was sent, whatever the owner pressed');
  });
}
