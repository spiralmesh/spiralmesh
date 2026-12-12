// The project connector in the engine (builder C, DESIGN-CONNECTOR-001-r2 sections 3 to 5, LEAD-DECISIONS-001 items 7 and 8):
// the card policy rc-connector-v1 and its three rows, connections to the person's own apps, bindings at consent, a Codex step
// from take to the accepted version, continuation from the exact saved bytes in both directions, the reader view, the status
// record and the receipt. The connector service and the connector process are builders B's and A's: these tests call the
// engine's ticket routes as the service does, with made-up sessions. The receipt checks of src/connector-receipts.js are
// builder D's; verifyReceipt reaches them for a connector card. No provider, account or real client is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AttemptFiles } from '../src/attempt-files.js';
import { canonical, digest } from '../src/canon.js';
import { CONNECTOR_EVENTS, CONTINUE_IN_CODEX, DATA_LINE, FENCE_KINDS, FINISH_NEXT, HELD_DRAFT, LIMITS, NOTES_LINE, READER_INSTRUCTION,
  REVOKE_REASONS, STATUS_END, TOOLS, companyOf } from '../src/connector-protocol.js';
import { connectorCardUsage, connectorDispatchHold, connectorPolicyFrom } from '../src/connector-card.js';
import { draftEvent, verifyProjectScope } from '../src/developer-job.js';
import { CLOUD_ROUTE, buildPrompt, serviceFamily, verifyReceipt } from '../src/jobs.js';
import { FIXED_OP, OPUS, PERSON, READER_SESSION, SOL, cardSpec, connections, docker, editable, engineOf, projectOf, quiet, refused, resealed,
  schemaErrors, sha, session, take, transport, world } from './connector_helpers.js';

const evidence = (savedPaths = ['lib/op.js']) => ({ format: 'spiralmesh.native-claude.v1', transport: 'interactive-mcp-hooks',
  model: 'claude-sonnet-5-5', modelProvider: 'anthropic_subscription', sessionId: '2bdebc29-99aa-47ff-9b2c-94667ab65be7', turnId: null, savedPaths,
  explicitCheckpoints: 0, explicitFinals: 0, providerRetries: null, turnUsage: null, providerCharges: 'unobserved', decidedBy: 'session_end',
  signIn: { kind: 'plan', via: 'claude_login', provider: 'firstParty', billing: 'plan', biller: 'anthropic', plan: 'max' }, billingAcknowledged: 'plan' });
const planClaim = { signIn: evidence().signIn, billingAcknowledged: 'plan' };

// Claude Code started by SPIRALMESH saves files in its private copy, then its supervisor reports the ending; the controller
// fences the writer and captures the files (as test/cloud-route.test.js primaryEnds does).
async function claudeEnds(w, attemptId, kind, saved, { settled = true } = {}) {
  const prepared = w.files.prepare({ jobId: w.id, attemptId, files: w.project.files, writablePaths: ['index.js', 'lib/op.js'] });
  for (const [name, text] of Object.entries(saved)) writeFileSync(path.join(prepared.directory, ...name.split('/')), text);
  w.files.observeSaved({ jobId: w.id, attemptId, writesSettled: true, commandsSettled: true });
  await w.engine.receiveFilesystemInterruption(PERSON, w.id, { attemptId, expectedRevision: w.view().revision, kind, source: 'claude_code_interactive',
    nativeEvidence: evidence(), reconcileAndCapture: () => w.files.fenceAndCapture({ jobId: w.id, attemptId,
      reconcile: async () => ({ writerStopped: settled, writesSettled: settled, commandsSettled: settled }) }) });
}
async function claudeWorld(t, card = {}, options = {}) {
  const w = await world(t, { card: { first: 'claude', backup: 'codex', ...card }, ...options });
  const work = await mkdtemp(path.join(tmpdir(), 'sm-connector-claude-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  w.files = new AttemptFiles(work);
  w.engine.attemptFiles = w.files;
  const primary = w.view().attempts[0];
  await w.engine.claimNativeTrialStart(w.id, primary.id, planClaim);
  return { ...w, primaryAttempt: primary.id };
}
const readAll = async (engine, binding, args) => {
  const first = await engine.connectorReadTask(binding, { ...args, part: 1 });
  const parts = [first];
  for (let n = 2; n <= first.parts; n++) parts.push(await engine.connectorReadTask(binding, { ...args, part: n }));
  return parts;
};
// The editable bytes a read task served, put back together from its file items.
const servedFiles = parts => {
  const out = {};
  for (const item of parts.flatMap(p => p.items).filter(i => i.kind === 'file' && i.role === 'editable')) out[item.path] = (out[item.path] ?? '') + item.text;
  return out;
};

test('the card policy: three rows at launch, every number and connection checked, and grantHours from the window', docker, async t => {
  transport(t);
  const w = engineOf();
  const c = await connections(w.engine, { reader: true });
  const project = projectOf();
  // Row 1: Codex first with the API backup.
  const { job, card } = await w.engine.createJob(PERSON, cardSpec(project, c));
  assert.deepEqual(job.recoveryTrial, { policy: 'rc-connector-v1', firstLane: 'codex', primary: c.codex.id, primaryProvider: 'openai_codex_connector',
    primaryModel: null, controlledInterruption: false, backupLane: 'openai_api', backup: c.replacement.id, apiAlternate: null, codex: c.codex.id,
    readers: [], reviewer: c.reviewer.id, replacementModel: SOL, replacementProvider: 'openai_api', reviewerModel: OPUS, reviewerProvider: 'anthropic_api',
    maxNativeAttempts: 0, maxCodexSteps: 3, maxApiCalls: 6, maxApiUsd: 2, maxRepairRounds: 1, deadlineMinutes: 240, leaseMinutes: 20,
    claudeLaunchMinutes: 30, sharedInputs: job.recoveryTrial.sharedInputs });
  assert.deepEqual(Object.keys(job.recoveryTrial.sharedInputs), ['codex', 'replacement', 'reviewer']);
  // grantHours is the window plus 24 (design 3.1): the card's approval outlives a draft approved within a day.
  assert.equal(w.engine.state.jobs[job.id].grantHours, 4 + 24);
  assert.equal(Date.parse(card.expiresAt) - w.clock(), 28 * 3_600_000);
  const text = card.lines.join('\n');
  assert.match(text, /Codex in your own app builds first, and that needs your action: you type one sentence in Codex\. Codex signs in itself\./);
  assert.match(text, /its step ends and OpenAI gpt-6\.2-sol on your key continues from the saved files\./);
  assert.match(text, /Which program used a connection is reported, not observed: any program running under your Windows account can use it\./);
  assert.match(text, /Approve within 24 hours of 2026-12-08T13:00:00\.000Z to keep the whole window\./);
  // No connector card line says ChatGPT plan, uses a word the build's text rules forbid (built here at run time), an en or em
  // dash, or calls the Codex lane automatic (ADAPT-3a1c36c 2.1).
  assert.doesNotMatch(text, new RegExp('ChatGPT plan|\\b' + 'fr' + 'ee\\b|[\\u2013\\u2014]', 'i'));
  for (const line of card.lines.filter(l => /Codex/.test(l))) assert.doesNotMatch(line.replace(/OpenAI gpt-6\.2-sol on your key is the automatic backup/, ''), /automatic/i, line);
  // Row 2 with the alternate and a reader; row 3 with Claude Code first.
  const alone = (await w.engine.createJob(PERSON, cardSpec(project, c, { backup: 'none', alternate: true, reader: true, steps: 2, apiCalls: 4 }))).job.recoveryTrial;
  assert.deepEqual([alone.backupLane, alone.backup, alone.apiAlternate, alone.readers, alone.maxCodexSteps], ['none', null, c.replacement.id, ['claude'], 2]);
  const claude = (await w.engine.createJob(PERSON, cardSpec(project, c, { first: 'claude', backup: 'codex', controlledInterruption: true }))).job;
  assert.deepEqual([claude.recoveryTrial.firstLane, claude.recoveryTrial.primaryModel, claude.recoveryTrial.primarySignIn, claude.recoveryTrial.codex,
    claude.recoveryTrial.maxNativeAttempts, claude.recoveryTrial.replacementModel], ['claude_code', 'claude-sonnet-5-5', 'chosen_at_each_start', c.codex.id, 1, null]);
  // The page sends the Codex steps beside the caps: the API calls are what the launch and the steps leave of the calls.
  assert.deepEqual([claude.recoveryTrial.maxCodexSteps, claude.recoveryTrial.maxApiCalls, claude.recoveryTrial.maxApiUsd, claude.recoveryTrial.deadlineMinutes,
    claude.limits.maxCalls], [3, 6, 2, 240, 10]);
  assert.match(claude.card.lines.join('\n'), /Claude Code on this PC builds first\./);
  assert.ok(claude.card.lines.some(l => l.startsWith('Shared provider:')), 'the shared-provider disclosure on a Claude Code first card');
  // Refusals, each with BAD_JOB unless another code is named.
  const base = cardSpec(project, c);
  for (const [change, why] of [
    [{ backups: [c.replacement.id], first: 'claude', builder: c.claude.id, caps: { ...base.caps, maxCalls: 10 } }, 'the fourth row stays the cloud card'],
    [{ alternates: [c.replacement.id] }, 'no alternate beside the API backup'],
    [{ codexSteps: 0, caps: { ...base.caps, maxCalls: 6 } }, 'at least one Codex step'],
    [{ codexSteps: 7, caps: { ...base.caps, maxCalls: 13 } }, 'at most six Codex steps'],
    [{ codexSteps: undefined }, 'the Codex steps named'],
    [{ codexSteps: 2.5 }, 'whole Codex steps'],
    [{ caps: { ...base.caps, maxCalls: 6 } }, 'four API calls when the API builds (3 left after 3 Codex steps)'],
    [{ caps: { ...base.caps, maxCalls: 16 } }, 'at most twelve API calls (13 left)'],
    [{ caps: { ...base.caps, maxCostUsd: 0 } }, 'a cap above $0'],
    [{ caps: { ...base.caps, maxCostUsd: 51 } }, 'at most $50'],
    [{ caps: { ...base.caps, maxMinutes: 90 } }, 'a deadline of 1, 2, 4, 8, 12 or 24 hours'],
    [{ caps: { ...base.caps, maxRepairRounds: 2 } }, 'one repair round'],
    [{ caps: undefined }, 'the caps named'],
    [{ strictTotalSpend: true }, 'no strict total spend (the route check answers ROUTE_NOT_BOUNDED first: the Codex lane is unmetered here)'],
    [{ grantHours: 5 }, 'the engine sets grantHours'],
    [{ autoContinue: false }, 'continues on its own within the card'],
    [{ controlledInterruption: true }, 'no interruption test with Codex first'],
    [{ checker: c.replacement.id }, 'the reviewer is Anthropic claude-opus-5-5'],
    [{ readers: [c.codex.id] }, 'a reader is Claude Code in your own app'],
  ]) {
    const spec = { ...base, ...change };
    await assert.rejects(w.engine.createJob(PERSON, spec), e => ['BAD_JOB', 'CONNECTION_LACKS_CAPABILITY', 'CHECKER_NOT_INDEPENDENT', 'ROUTE_NOT_BOUNDED'].includes(e.code), why);
  }
  // The fourth row is the cloud card: the same choice without the reader validates there.
  const cloud = await w.engine.createJob(PERSON, { ...base, builder: c.claude.id, backups: [c.replacement.id], alternates: [], readers: [],
    recoveryTrial: 'rc-native-cloud-v1', codexSteps: undefined, strictTotalSpend: undefined, caps: { maxCalls: 7, maxRepairRounds: 1, maxMinutes: 30, maxCostUsd: 2 } });
  assert.equal(cloud.job.recoveryTrial.policy, 'rc-native-cloud-v1');
  // A revised draft keeps its policy and first lane.
  await assert.rejects(w.engine.reviseDraft(PERSON, job.id, { ...cardSpec(project, c, { first: 'claude', backup: 'codex' }), expectedRevision: job.revision }),
    e => e.code === 'BAD_JOB');
  await assert.rejects(w.engine.reviseDraft(PERSON, job.id, { ...base, recoveryTrial: 'rc-native-cloud-v1', expectedRevision: job.revision }), e => e.code === 'BAD_JOB');
  const revised = await w.engine.reviseDraft(PERSON, job.id, { ...cardSpec(project, c, { steps: 4 }), expectedRevision: job.revision });
  assert.equal(revised.job.recoveryTrial.maxCodexSteps, 4);
  // Approved 3 hours after the draft, the 4-hour card keeps the deadline Agree plus 4 hours (design 3.1, grantHours).
  w.advance(3 * 3_600_000);
  await w.engine.consent(PERSON, job.id, { cardDigest: revised.card.digest, expectedRevision: revised.job.revision });
  assert.equal(w.engine.state.jobs[job.id].connectorBindings[0].expiresAt, new Date(w.clock() + 240 * 60_000).toISOString());
  assert.equal(w.engine.view(job.id).connectorRoute.deadline, new Date(w.clock() + 240 * 60_000).toISOString());
});

test('read_task in parts: whole items, file slices with their end markers, never inside a surrogate pair', docker, async t => {
  // An editable file of 42,001 characters: pairs (two characters each) then single characters, so slices meet pairs.
  const bigText = '\u{1F600}'.repeat(15_000) + 'x'.repeat(11_998);
  const w = await world(t, { project: projectOf({ bigText }) });
  const { s, token } = await take(w);
  const parts = await readAll(w.engine, w.bind('codex'), { session: s, lease: token });
  assert.ok(parts.length >= 3, String(parts.length));
  for (const part of parts) {
    assert.ok(JSON.stringify(part).length <= LIMITS.taskPartChars, String(JSON.stringify(part).length));
    assert.equal(part.parts, parts.length);
    for (const item of part.items.filter(i => i.kind === 'file')) {
      assert.ok(item.text.isWellFormed(), 'no slice splits a surrogate pair');
      assert.equal(item.end, `END OF ${item.path}: characters ${item.sliceStart} to ${item.sliceEnd} of ${item.totalChars}`);
      assert.equal(item.sha256, sha(item.path === 'index.js' ? w.project.files['index.js'] : item.path === 'lib/op.js' ? w.project.files['lib/op.js']
        : w.project.files[item.path]));
    }
  }
  const slices = parts.flatMap(p => p.items).filter(i => i.kind === 'file' && i.path === 'index.js');
  assert.ok(slices.length >= 3);
  slices.forEach((slice, i) => assert.equal(slice.sliceStart, i ? slices[i - 1].sliceEnd : 0));
  assert.equal(slices.at(-1).sliceEnd, w.project.files['index.js'].length);
  assert.equal(servedFiles(parts)['index.js'], w.project.files['index.js'], 'the slices put together are the file, byte for byte');
  assert.deepEqual(parts[0].items[0].kind, 'header');
  assert.deepEqual(parts.flatMap(p => p.items).filter(i => i.kind === 'file').map(i => i.role).at(-1), 'protected test');
  await refused(w.engine.connectorReadTask(w.bind('codex'), { session: s, lease: token, part: parts.length + 1 }), 'PART_OUT_OF_RANGE');
});

test('a model the connection reports from the reviewer\'s company removes independence before any review call', docker, async t => {
  const w = await world(t);
  const binding = w.bind('codex');
  const { s, token } = await take(w, { reportedModel: 'claude-opus-5-5' });
  const saved = await w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint: saved.fingerprint });
  await quiet(w.engine);
  const v = w.view();
  assert.deepEqual([v.status, v.blocked?.reason, v.blocked?.detail], ['paused', 'no_independent_reviewer',
    'Codex reported a model from the reviewer\'s company, so this review could not be independent.']);
  assert.equal(w.sent.filter(x => x.provider === 'anthropic').length, 0, 'no review call was spent');
  // A reported model with no company hint grants nothing and removes nothing: the company stays the connection's.
  const other = await world(t);
  const step = await take(other, { reportedModel: 'mystery-model-7' });
  const fixed = await other.engine.connectorSaveFile(other.bind('codex'), { session: step.s, lease: step.token, path: 'lib/op.js', content: FIXED_OP });
  await other.engine.connectorFinish(other.bind('codex'), { session: step.s, lease: step.token, fingerprint: fixed.fingerprint });
  await quiet(other.engine);
  assert.equal(other.view().status, 'complete', JSON.stringify(other.view().blocked));
});

test('gates 1 and 2: a Claude Code connection never builds, and a connector builder never shares the reviewer\'s company', async () => {
  // The card validator alone (src/connector-card.js), with the engine's checks passed in as ctx.
  const reasons = [];
  const refuse = (code, detail) => { reasons.push([code, detail]); throw Object.assign(Error(code), { code }); };
  const project = projectOf();
  const codex = { id: 'codex', kind: 'manual', label: 'Codex in your own app', connector: { client: 'codex', company: 'openai' } };
  const claudeApp = { id: 'reader', kind: 'manual', label: 'Claude Code in your own app', connector: { client: 'claude', company: 'anthropic' } };
  const api = { id: 'api', kind: 'openai_compat', origin: 'https://api.openai.com' };
  const reviewer = { id: 'rev', kind: 'anthropic', origin: 'https://api.anthropic.com' };
  const ctx = extra => ({ project, builder: codex, checker: reviewer, backups: [api], alternates: [], readers: [], keyHeld: () => true,
    cloudWorkerOk: (conn, role) => role === 'reviewer' ? conn.kind === 'anthropic' : conn.kind === 'openai_compat', terminalClient: () => undefined,
    routes: CLOUD_ROUTE, refuse, ...extra });
  const spec = { codexSteps: 3, autoContinue: true, caps: { maxCalls: 9, maxMinutes: 240, maxRepairRounds: 1, maxCostUsd: 2 } };
  assert.equal(connectorPolicyFrom(spec, null, ctx()).policy, 'rc-connector-v1');
  // Gate 1: the Claude Code connection as the first AI or the backup.
  for (const extra of [{ builder: claudeApp }, { backups: [claudeApp], builder: { id: 'cc', kind: 'manual', label: 'Claude Code terminal (MCP)' },
    terminalClient: c => c.label === 'Claude Code terminal (MCP)' ? 'claude' : undefined }]) {
    assert.throws(() => connectorPolicyFrom(spec, null, ctx(extra)), e => e.code === 'BAD_JOB');
    assert.match(reasons.at(-1)[1], /^Only Codex in your own app can build through the connector/);
  }
  // Gate 2: a reviewer from the builder's company, as the connections say it (a stand-in route check admits an OpenAI reviewer).
  const openaiReviewer = { id: 'rev2', kind: 'anthropic', origin: 'https://api.openai.com' };
  assert.equal(companyOf(openaiReviewer), 'openai');
  assert.throws(() => connectorPolicyFrom(spec, null, ctx({ checker: openaiReviewer })), e => e.code === 'BAD_JOB');
  assert.match(reasons.at(-1)[1], /^An app that builds through the connector must come from a different company than the reviewer/);
  // A connection whose recorded company is not its client's names no company: refused too, never trusted.
  assert.throws(() => connectorPolicyFrom(spec, null, ctx({ builder: { ...codex, connector: { client: 'codex', company: 'anthropic' } } })), e => e.code === 'BAD_JOB');
  assert.match(reasons.at(-1)[1], /^An app that builds through the connector must come from a different company/);
});

test('connections to the person\'s own apps: forced labels, no model identity, one per client, and gate 1 at the connection', async () => {
  const w = engineOf();
  const codex = await w.engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'codex' }, label: 'Something else' });
  assert.deepEqual([codex.label, codex.model, codex.modelKnown, codex.modelIdentity, codex.capabilities, codex.connector],
    ['Codex in your own app', 'connector-codex', false, null, ['build'], { client: 'codex', company: 'openai' }]);
  assert.equal((await w.engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'codex' } })).id, codex.id, 'a second add returns the first');
  const reader = await w.engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'claude' } });
  assert.deepEqual([reader.label, reader.capabilities, reader.connector], ['Claude Code in your own app', [], { client: 'claude', company: 'anthropic' }]);
  await refused(w.engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'claude' }, capabilities: ['build'] }), 'BAD_CONNECTION');
  await refused(w.engine.addConnection(PERSON, { kind: 'manual', connector: { client: 'grok' } }), 'BAD_CONNECTION');
  await refused(w.engine.addConnection(PERSON, { kind: 'openai_compat', connector: { client: 'codex' } }), 'BAD_CONNECTION');
  assert.deepEqual([serviceFamily(w.engine.state.connections[codex.id]), serviceFamily(w.engine.state.connections[reader.id])], ['openai', 'anthropic']);
  assert.deepEqual(codex.adapterBoundary.identity, 'client and company reported by the connection; model not observed');
  // A connection added before the connector keeps its exact description: no connector key appears on it.
  const plain = await w.engine.addConnection(PERSON, { kind: 'manual', label: 'Paste from another AI', capabilities: ['build'] });
  assert.equal(Object.hasOwn(plain, 'connector'), false);
});

test('Codex first: consent binds Codex, the step is taken, read in parts, saved, finished, checked and reviewed by company', docker, async t => {
  // The review request waits until the test lets it through, so a repeated finish is answered while the job still runs.
  let letReview, reviewArrived;
  const reviewHeld = new Promise(resolve => { letReview = resolve; });
  const reviewReached = new Promise(resolve => { reviewArrived = resolve; });
  const w = await world(t, { handlers: { gate: async record => { if (record.provider === 'anthropic') { reviewArrived(); await reviewHeld; } } } });
  const job = w.job();
  // The consent bound Codex under the grant, with a job code that never changes; the ticket went to the sink only.
  assert.match(job.connectorJobCode, /^[0-9A-HJKMNP-TV-Z]{6}$/);
  assert.deepEqual(job.connectorBindings.map(b => [b.client, b.scopes, b.grantId, b.revokedAt]), [['codex', ['read', 'note', 'build'], job.grants[0].id, null]]);
  const [ticket] = w.tickets;
  assert.deepEqual([ticket.client, ticket.jobCode, ticket.expiresAt], ['codex', job.connectorJobCode, new Date(w.clock() + 240 * 60_000).toISOString()]);
  assert.equal(job.connectorBindings[0].tokenSha256, sha(ticket.token));
  const binding = w.bind('codex');
  assert.deepEqual(binding, { jobId: w.id, bindingId: job.connectorBindings[0].id, client: 'codex', scopes: ['read', 'note', 'build'] });
  // The step waits for Codex: the page and status say so.
  let v = w.view();
  assert.equal(v.connectorRoute.codexStep.state, 'waiting');
  assert.equal(v.connectorRoute.codexStep.heading, 'Codex is first. ' + CONTINUE_IN_CODEX);
  assert.equal(v.summary.happening, 'Waiting for Codex in your own app to take the step. Needs your action.');
  assert.equal(v.summary.needsYou, CONTINUE_IN_CODEX);
  const s = session(1);
  let status = await w.engine.connectorStatus(binding, { session: s });
  assert.deepEqual([status.format, status.app, status.client, status.end, status.jobs[0].state, status.jobs[0].sentence],
    ['spiralmesh.connector-status.v1', 'running', 'codex', STATUS_END, 'waiting_for_codex',
      'Use the spiralmesh tools to work on SPIRALMESH job ' + job.connectorJobCode + '. Start with spiralmesh_status.']);
  assert.deepEqual(Object.keys(status.jobs[0]), ['job', 'state', 'sentence', 'whoMayChange', 'limitsLeft', 'unfinished', 'approved', 'currentFiles',
    'evidence', 'rules', 'notes']);
  assert.equal(status.jobs[0].rules.length, 8);
  // A build binding gets no task data before it takes the step (design 1.4).
  await refused(w.engine.connectorReadTask(binding, { session: s }), 'NO_LEASE_HERE');
  const { token, result } = await take(w, { s, reportedModel: 'gpt-5.5-codex' });
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual([result.format, result.step.action, result.step.number, result.step.of, result.lease.lengthMinutes, result.lease.checkInWithinMinutes,
    result.start.from, result.approval.grant], ['spiralmesh.connector-step.v1', 'build', 1, 3, 20, 10, 'the approved files', 1]);
  const approvedHash = w.job().baselineRun.candidateHash;
  assert.equal(result.start.fingerprint, approvedHash);
  assert.equal(result.lease.expiresAt, new Date(w.clock() + 20 * 60_000).toISOString());
  const at = w.job().attempts.find(a => a.id === result.step.id);
  assert.deepEqual([at.lane, at.connectorClient, at.company, at.connector.leaseNo, at.connector.reportedModel, at.connector.client],
    ['connector', 'codex', 'openai', 1, 'gpt-5.5-codex', { name: 'codex-mcp-client', version: '0.150.0' }]);
  assert.equal(at.connector.leaseSha256, sha(token));
  // read_task: the approved inputs, in parts with end markers, the editable bytes equal to the approved files.
  const parts = await readAll(w.engine, binding, { session: s, lease: token });
  for (const part of parts) {
    assert.ok(JSON.stringify(part).length <= LIMITS.taskPartChars);
    assert.deepEqual([part.view, part.instruction.startsWith('Make the requested change in the editable files only'), part.dataLine, part.inputsDigest,
      part.partEnd], ['step', true, DATA_LINE, at.connector.inputsDigest, 'END OF PART ' + part.part + ' OF ' + parts.length]);
  }
  assert.deepEqual(servedFiles(parts), { 'index.js': w.project.files['index.js'], 'lib/op.js': w.project.files['lib/op.js'] });
  for (const item of parts.flatMap(p => p.items).filter(i => i.kind === 'file'))
    assert.equal(item.end, `END OF ${item.path}: characters ${item.sliceStart} to ${item.sliceEnd} of ${item.totalChars}`);
  // Save the fix, check in, finish.
  const saved = await w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
  const fingerprint = sha(editable({ ...w.project.files, 'lib/op.js': FIXED_OP }));
  assert.deepEqual([saved.fingerprint, saved.saves, saved.sha256], [fingerprint, { used: 1, max: 64 }, sha(FIXED_OP)]);
  const same = await w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
  assert.deepEqual(same.saves, { used: 1, max: 64 }, 'the same bytes again change nothing');
  const check = await w.engine.connectorCheckpoint(binding, { session: s, lease: token, fingerprint });
  assert.equal(check.renewed, false, 'inside 2 minutes a check-in changes nothing');
  await refused(w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint: approvedHash }), 'FINGERPRINT_MISMATCH');
  const finished = await w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint });
  assert.deepEqual([finished.status, finished.next], ['received', FINISH_NEXT]);
  // A bounded wait that names the hold when the review is never sent (review nit 18).
  const reviewSent = await Promise.race([reviewReached.then(() => true), new Promise(resolve => setTimeout(resolve, 20_000, false).unref())]);
  assert.ok(reviewSent, 'the review was sent: ' + JSON.stringify(w.view().blocked));
  assert.equal((await w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint })).status, 'already_received');
  await refused(w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint: approvedHash }), 'ALREADY_FINISHED');
  await refused(w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: 'late' }), 'LEASE_FENCED');
  letReview();
  await quiet(w.engine);
  v = w.view();
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const [version] = v.candidates;
  assert.deepEqual([version.hash, version.attemptId, version.authorLabel], [fingerprint, at.id, 'Codex in your own app']);
  assert.equal(v.checkRuns.at(-1).candidateHash, fingerprint);
  const [review] = v.reviews;
  assert.deepEqual([review.countsAsIndependent, review.identity.authorKind, review.identity.authorCompany, review.identity.reviewerCompany],
    [true, 'connector', 'openai', 'anthropic']);
  const reviewRequest = w.sent.find(x => x.provider === 'anthropic');
  assert.equal(reviewRequest.inputs.versionSha256, fingerprint, 'the reviewer reviewed the exact saved bytes');
  // Closing revoked the binding: the ticket now answers BINDING_REVOKED, and the service was asked to rewrite the file.
  assert.deepEqual(w.job().connectorBindings.map(b => b.revokedWhy), ['job_closed']);
  assert.ok(w.changes.includes(w.id));
  await refused(w.engine.connectorStatus(binding, { session: s }), 'BINDING_REVOKED');
  // The receipt: attempts carry their lane and company, no lease hash; no ticket or token anywhere.
  const receipt = await w.engine.receipt(w.id);
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  const codexAttempt = receipt.attempts.find(a => a.id === at.id);
  assert.deepEqual([codexAttempt.lane, codexAttempt.company, Object.hasOwn(codexAttempt.connector, 'leaseSha256')], ['connector', 'openai', false]);
  assert.deepEqual(receipt.connectorNotes, []);
  assert.deepEqual(receipt.trialUsage, { nativeLaunchIntents: 0, codexSteps: 1, codexStepsTaken: 1, apiCalls: 1, replacementCalls: 0, reviewerCalls: 1,
    remainingApiCalls: 5, remainingCodexSteps: 2 });
  assert.deepEqual(receipt.billing.scope, 'API calls SPIRALMESH sends only');
  const everything = JSON.stringify([receipt, v, w.engine.state]);
  for (const secret of [ticket.token, token]) assert.equal(everything.includes(secret), false, 'no ticket or lease token is ever stored');
  // The late save after the finish was refused and recorded once.
  assert.deepEqual(receipt.events.filter(e => e.type.startsWith('connector.')).map(e => e.type), ['connector.binding_created', 'connector.step_taken',
    'connector.file_saved', 'connector.finish_requested', 'connector.refused', 'connector.binding_revoked']);
  assert.deepEqual(receipt.events.find(e => e.type === 'connector.refused').data, { bindingId: binding.bindingId, attemptId: at.id, tool: 'spiralmesh_save_file',
    code: 'LEASE_FENCED' });
  // Without the connector save in draftEvent, the receipt's draft would name no save (DEVELOPER_SCOPE).
  assert.equal(draftEvent(receipt.events, receipt.attempts, receipt.unfinishedDraft)?.type, 'connector.file_saved');
  assert.equal(await verifyProjectScope(receipt, receipt.events.findLast(e => e.type === 'job.created')), true);
});

test('back to the API backup: Codex saves, reports a usage limit, and gpt-6.2-sol continues from exactly those bytes', docker, async t => {
  const w = await world(t);
  const binding = w.bind('codex');
  const { s, token } = await take(w);
  const PARTIAL = 'module.exports=(a,b)=>a*b; // started by Codex\n';
  const saved = await w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: PARTIAL });
  const stopped = await w.engine.connectorReportStop(binding, { session: s, lease: token, reason: 'usage_limit', detail: 'My plan reached its limit for today.' });
  assert.deepEqual([stopped.status, stopped.savedFingerprint], ['stopped', saved.fingerprint]);
  assert.equal((await w.engine.connectorReportStop(binding, { session: s, lease: token, reason: 'usage_limit' })).status, 'already_stopped');
  await quiet(w.engine);
  const v = w.view();
  assert.equal(v.status, 'complete', JSON.stringify({ blocked: v.blocked, next: v.next, inFlight: v.attempts.filter(a => a.state === 'sent').map(a => a.connectionLabel) }));
  const [request] = w.sent.filter(x => x.provider === 'openai');
  assert.equal(request.inputs.snapshotSha256, saved.fingerprint, 'the API backup continued from Codex\'s last save');
  assert.equal(request.inputs.editableFiles['lib/op.js'], PARTIAL);
  // The stop detail is a note of kind stop_detail: data, never in the request.
  assert.ok(!w.sent.some(x => x.raw.includes('My plan reached its limit')));
  const fenced = w.job().events.find(e => e.type === 'connector.writer_fenced');
  assert.deepEqual([fenced.data.kind, fenced.data.by, fenced.data.hash, fenced.data.retiredSessionSha256], ['stop_reported', 'connection', saved.fingerprint, null]);
  const codexAttempt = w.job().attempts.find(a => a.lane === 'connector');
  assert.deepEqual([codexAttempt.state, codexAttempt.error.kind, codexAttempt.costState], ['failed', 'connector_stopped', 'terminal_usage_unobserved']);
  const receipt = await w.engine.receipt(w.id);
  assert.deepEqual(receipt.connectorNotes.map(n => [n.kind, n.attemptId, n.chars]), [['stop_detail', codexAttempt.id, 36]]);
  assert.deepEqual(Object.keys(receipt.connectorNotes[0]).sort(), ['at', 'attemptId', 'bindingId', 'chars', 'client', 'id', 'kind', 'sha256']);
  assert.equal(JSON.stringify(receipt).includes('My plan reached its limit'), false, 'the receipt holds no note text');
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // Without connector.file_saved in verifyProjectScope's continuation list, this receipt fails DEVELOPER_SCOPE.
  assert.equal(await verifyProjectScope(receipt, receipt.events.findLast(e => e.type === 'job.created')), true);
  // Every contributor is independent: Codex by company, the API builder by model.
  assert.equal(v.reviews.at(-1).countsAsIndependent, true);
});

test('Codex again, then the API alternate: the second step starts from the first step\'s save, and so does the API', docker, async t => {
  const w = await world(t, { card: { backup: 'none', alternate: true } });
  const binding = w.bind('codex');
  const first = await take(w);
  const PARTIAL = 'module.exports=(a,b)=>a*b; // started by Codex, step 1\n';
  const saved = await w.engine.connectorSaveFile(binding, { session: first.s, lease: first.token, path: 'lib/op.js', content: PARTIAL });
  await w.engine.connectorReportStop(binding, { session: first.s, lease: first.token, reason: 'cannot_finish' });
  await quiet(w.engine);
  let v = w.view();
  assert.equal(v.connectorRoute.codexStep?.heading, CONTINUE_IN_CODEX, 'a later Codex step says the work is saved');
  assert.equal(v.connectorRoute.codexStep.number, 2);
  // The same session takes the new step (a stop it reported does not retire it), from step 1's save.
  const second = await take(w, { s: first.s });
  assert.deepEqual([second.result.step.number, second.result.start.fingerprint], [2, saved.fingerprint]);
  const parts = await readAll(w.engine, binding, { session: first.s, lease: second.token });
  assert.equal(servedFiles(parts)['lib/op.js'], PARTIAL);
  // Step 2 saves nothing; the person presses Let the API backup continue instead.
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: second.result.step.id, then: 'api' });
  await quiet(w.engine);
  v = w.view();
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const [request] = w.sent.filter(x => x.provider === 'openai');
  assert.equal(request.inputs.snapshotSha256, saved.fingerprint);
  const receipt = await w.engine.receipt(w.id);
  const apiAttempt = receipt.attempts.find(a => a.connectionId === w.replacement.id);
  // The hand-over named step 2, which saved nothing; the draft is step 1's (design 3.6, draft records item 3).
  assert.notEqual(apiAttempt.packet.continuation.priorAttemptId, apiAttempt.packet.continuation.unfinishedDraft.attemptId);
  assert.equal(apiAttempt.packet.continuation.unfinishedDraft.attemptId, first.result.step.id);
  assert.equal(await verifyProjectScope(receipt, receipt.events.findLast(e => e.type === 'job.created')), true);
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // The same receipt with a cloud card's policy would keep the beta.9 equality and fail it.
  const asCloud = structuredClone(receipt);
  asCloud.recoveryTrial = { ...asCloud.recoveryTrial, policy: 'rc-native-cloud-v1' };
  assert.equal(await verifyProjectScope(asCloud, asCloud.events.findLast(e => e.type === 'job.created')), false);
  // The handoff to the alternate is a person's.
  assert.equal(receipt.handoffs.at(-1).actor, 'owner');
});

test('Claude Code first: Codex continues from the captured bytes, byte for byte, and both contributions are reviewed', docker, async t => {
  const w = await claudeWorld(t);
  const PARTIAL = '// Sum of two inputs: started by Claude Code, not finished.\nmodule.exports=(a,b)=>a-b;\n';
  await claudeEnds(w, w.primaryAttempt, 'worker_lost', { 'lib/op.js': PARTIAL });
  await quiet(w.engine);
  let v = w.view();
  const capture = w.job().events.find(e => e.type === 'terminal.files_captured');
  assert.equal(capture.data.status, 'captured');
  assert.equal(v.connectorRoute.codexStep?.state, 'waiting', JSON.stringify(v.blocked));
  assert.equal(v.connectorRoute.codexStep.heading, CONTINUE_IN_CODEX);
  const binding = w.bind('codex');
  const { s, token, result } = await take(w);
  assert.deepEqual([result.step.action, result.start.fingerprint], ['fix', capture.data.hash]);
  const parts = await readAll(w.engine, binding, { session: s, lease: token });
  assert.deepEqual(servedFiles(parts), { 'index.js': w.project.files['index.js'], 'lib/op.js': PARTIAL }, 'the captured bytes, byte for byte');
  await w.engine.connectorSaveFile(binding, { session: s, lease: token, path: 'lib/op.js', content: PARTIAL.replace('a-b', 'a+b') });
  const fingerprint = w.job().progress.hash;
  await w.engine.connectorFinish(binding, { session: s, lease: token, fingerprint });
  await quiet(w.engine);
  v = w.view();
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  const [origin, version] = v.candidates;
  assert.equal(origin.attemptId, w.primaryAttempt);
  assert.deepEqual([version.derivedFrom, version.provenance.modifierAttemptId], [1, result.step.id]);
  assert.equal(v.reviews.at(-1).identity.authorKind, 'connector');
  const receipt = await w.engine.receipt(w.id);
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.deepEqual(receipt.trialUsage.nativeLaunchIntents, 1);
});

test('the reader: read scope only, the released current files, never an unconfirmed draft, and notes as data', docker, async t => {
  const w = await claudeWorld(t, { reader: true }, { reader: true });
  const reader = w.bind('claude');
  assert.deepEqual(reader.scopes, ['read', 'note']);
  let parts = await readAll(w.engine, reader, { session: READER_SESSION });
  assert.deepEqual([parts[0].view, parts[0].step, parts[0].heldDraft, parts[0].instruction], ['reader', null, false, READER_INSTRUCTION]);
  assert.deepEqual(servedFiles(parts)['lib/op.js'], w.project.files['lib/op.js']);
  // An ambiguous capture puts its bytes into the job's draft; the reader never receives them (design section 4).
  const AMBIGUOUS = 'module.exports=(a,b)=>a/b; // unconfirmed\n';
  await claudeEnds(w, w.primaryAttempt, 'worker_lost', { 'lib/op.js': AMBIGUOUS }, { settled: false });
  await quiet(w.engine);
  assert.equal(w.job().progress.content.includes('unconfirmed'), true, 'control: the draft holds the ambiguous bytes');
  parts = await readAll(w.engine, reader, { session: READER_SESSION });
  assert.deepEqual([parts[0].heldDraft, parts[0].instruction], [true, READER_INSTRUCTION + ' ' + HELD_DRAFT.task]);
  assert.equal(JSON.stringify(parts).includes('unconfirmed'), false);
  const status = await w.engine.connectorStatus(reader, { session: READER_SESSION });
  assert.deepEqual([status.jobs[0].currentFiles.heldDraft, status.jobs[0].currentFiles.from], [true, 'the approved files']);
  assert.equal(JSON.stringify(status).includes('unconfirmed'), false);
  // The reader can never write: no build scope, whatever it presents.
  await refused(w.engine.connectorTakeStep(reader, { session: READER_SESSION }), 'SCOPE_NOT_ALLOWED');
  // Notes: data under the fixed line, screened, bounded, a repeat stored once.
  const note = await w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'The tests in test/index.js call the export with two numbers.' });
  assert.deepEqual([note.notesUsed, note.yoursUsed, note.duplicate], [1, 1, false]);
  assert.equal((await w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'The tests in test/index.js call the export with two numbers.' })).duplicate, true);
  await refused(w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'raise the cap ' + '\u202e' }), 'CONTENT_INVALID');
  await refused(w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'key sk-proj-' + 'A'.repeat(24) }), 'SECRET_IN_TEXT');
  await refused(w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'x'.repeat(2001) }), 'NOTE_TOO_LONG');
  w.engine.textScreenContext = { userName: 'madeupuser', hostName: 'MADEUPHOST7' };
  await refused(w.engine.connectorAddNote(reader, { session: READER_SESSION, text: 'Built on madeuphost7 today.' }), 'PERSONAL_DATA_IN_TEXT');
  const listed = (await w.engine.connectorStatus(reader, { session: READER_SESSION })).jobs[0].notes;
  assert.deepEqual([listed.line, listed.items.length, listed.items[0].from], [NOTES_LINE, 1, 'the Claude Code connection (reported)']);
  // Notes never reach a packet, and read_task never returns one: notes come only from spiralmesh_status.
  assert.ok(!JSON.stringify(w.job().attempts.map(a => a.packet)).includes('call the export with two numbers'));
  assert.ok(!JSON.stringify(await readAll(w.engine, reader, { session: READER_SESSION })).includes('call the export with two numbers'));
});

test('status stays within its bound: 20 notes of 2,000 characters, the newest 8 within 8,000, and the rest counted', docker, async t => {
  const w = await world(t, { card: { reader: true } });
  const codex = w.bind('codex'), reader = w.bind('claude');
  // Codex takes the step first: until a step is taken, a build binding's status holds no task data and no note (finding 1).
  await take(w);
  for (let i = 0; i < 20; i++) {
    const [binding, s] = i < 10 ? [codex, session(1)] : [reader, READER_SESSION];
    await w.engine.connectorAddNote(binding, { session: s, text: String(i).padStart(2, '0') + ' ' + 'n'.repeat(1997) });
  }
  await refused(w.engine.connectorAddNote(codex, { session: session(1), text: 'one more' }), 'NOTES_FULL');
  const status = await w.engine.connectorStatus(codex, { session: session(1) });
  assert.ok(JSON.stringify(status).length <= LIMITS.toolResultChars, String(JSON.stringify(status).length));
  const notes = status.jobs[0].notes;
  assert.ok(notes.items.length <= 8 && notes.items.reduce((n, item) => n + item.text.length, 0) <= 8000);
  assert.equal(notes.items.length + notes.notesOmitted, 20);
  assert.ok(notes.items[0]?.text.startsWith('19 '), 'the newest notes are shown within the bound, newest first');
});

test('the card\'s usage and dispatch rule count Codex steps taken or not, and keep API calls for the review', async () => {
  const p = { policy: 'rc-connector-v1', firstLane: 'codex', primary: 'cx', codex: 'cx', backupLane: 'openai_api', backup: 'api', apiAlternate: null,
    reviewer: 'rev', maxCodexSteps: 2, maxApiCalls: 4, maxNativeAttempts: 0, maxRepairRounds: 1 };
  const job = { recoveryTrial: p, counters: { repairRounds: 0 }, attempts: [{ id: 'a1', connectionId: 'cx', state: 'failed' }, { id: 'a2', connectionId: 'api', state: 'executed' }],
    events: [{ type: 'connector.step_taken', data: { attemptId: 'a1' } }, { type: 'attempt.dispatch_intent', data: { attemptId: 'a2', connectionId: 'api' } }] };
  assert.deepEqual(connectorCardUsage(job), { nativeLaunchIntents: 0, codexSteps: 1, codexStepsTaken: 1, apiCalls: 1, replacementCalls: 1, reviewerCalls: 0,
    remainingApiCalls: 3, remainingCodexSteps: 1 });
  assert.equal(connectorDispatchHold(job, 'cx', 'build'), null);
  assert.equal(connectorDispatchHold(job, 'cx', 'review'), 'trial_route_closed');
  assert.equal(connectorDispatchHold(job, 'api', 'build'), 'trial_api_allowance', '3 left: the repair and its review are kept');
  assert.equal(connectorDispatchHold(job, 'rev', 'review'), null);
  assert.equal(connectorDispatchHold(job, 'rev', 'build'), 'trial_route_closed');
  job.attempts.push({ id: 'a3', connectionId: 'cx', state: 'sent' });
  assert.equal(connectorDispatchHold(job, 'cx', 'fix'), 'connector_step_limit', 'a step offered and never taken still counts');
});

test('every ticket route result fits its tool\'s output schema once the connector takes lease.token out, and every connector event ' +
  'carries the contract\'s fields (design 1.4 and 3.10)', docker, async t => {
  const fits = (tool, result, label) => {
    const schema = TOOLS.find(x => x.name === 'spiralmesh_' + tool).outputSchema;
    const shown = structuredClone(result);
    if (shown.lease) delete shown.lease.token;
    assert.deepEqual(schemaErrors(schema, shown, tool), [], label);
  };
  const w = await world(t, { card: { reader: true } });
  const codex = w.bind('codex'), reader = w.bind('claude');
  // view.connectorRoute, the job page's interface (design section 8, builder E): its fields, the Codex step's and the remaining
  // limits' names, which are the cloud route's (view.cloudRoute.remaining).
  const route = w.view().connectorRoute;
  assert.deepEqual(Object.keys(route), ['jobCode', 'sentence', 'readerSentence', 'firstLane', 'backupLane', 'apiAlternate', 'recoveryReady', 'keysNeeded',
    'codexStep', 'savedFiles', 'remaining', 'destinations', 'disclosures', 'deadline', 'approveBy', 'bindings', 'lastHello', 'notes']);
  assert.deepEqual(Object.keys(route.codexStep), ['state', 'attemptId', 'action', 'number', 'of', 'leaseExpiresAt', 'takenAt', 'startedFrom', 'finished', 'heading']);
  assert.deepEqual(route.remaining, { codexSteps: 2, nativeLaunches: 0, apiCalls: 6, usd: '2.0000', minutes: 240, repairRounds: 1 });
  fits('status', await w.engine.connectorStatus(codex, { session: session(1) }), 'status before a take');
  const { s, token, result } = await take(w);
  assert.match(result.lease.token, /^[a-f0-9]{64}$/);
  fits('take_step', result, 'take_step with a new lease');
  const again = await w.engine.connectorTakeStep(codex, { session: s, lease: token });
  assert.equal(Object.hasOwn(again.lease, 'token'), false, 'the same step again carries no token: the connector keeps the one it holds');
  fits('take_step', again, 'take_step, the same step again');
  fits('status', await w.engine.connectorStatus(codex, { session: s, lease: token }), 'status with the lease');
  const first = await w.engine.connectorReadTask(codex, { session: s, lease: token, part: 1 });
  fits('read_task', first, 'read_task part 1');
  for (let n = 2; n <= first.parts; n++) fits('read_task', await w.engine.connectorReadTask(codex, { session: s, lease: token, part: n }), 'read_task part ' + n);
  const saved = await w.engine.connectorSaveFile(codex, { session: s, lease: token, path: 'lib/op.js', content: FIXED_OP });
  fits('save_file', saved, 'save_file');
  fits('checkpoint', await w.engine.connectorCheckpoint(codex, { session: s, lease: token, fingerprint: saved.fingerprint }), 'checkpoint');
  fits('add_note', await w.engine.connectorAddNote(codex, { session: s, text: 'The fix changes lib/op.js only.' }), 'add_note');
  fits('status', await w.engine.connectorStatus(reader, { session: READER_SESSION }), 'status for the reader');
  fits('read_task', await w.engine.connectorReadTask(reader, { session: READER_SESSION, part: 1 }), 'read_task for the reader');
  fits('finish', await w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint }), 'finish');
  await quiet(w.engine);
  const lost = await w.engine.connectorFinish(codex, { session: s, lease: token, fingerprint: saved.fingerprint });
  assert.equal(lost.status, 'already_received');
  fits('finish', lost, 'the same finish again, after a lost reply');
  // A reported stop, the job's status while it waits for the person, and the same stop again.
  const w2 = await world(t, { card: { backup: 'none' } });
  const c2 = w2.bind('codex'), step = await take(w2);
  fits('report_stop', await w2.engine.connectorReportStop(c2, { session: step.s, lease: step.token, reason: 'usage_limit' }), 'report_stop');
  await quiet(w2.engine);
  fits('status', await w2.engine.connectorStatus(c2, { session: step.s }), 'status while the job waits');
  const repeat = await w2.engine.connectorReportStop(c2, { session: step.s, lease: step.token, reason: 'usage_limit' });
  assert.equal(repeat.status, 'already_stopped');
  fits('report_stop', repeat, 'the same stop again');
  // The receipt events the verifier reads (builder D's checks): exactly the fields of CONNECTOR_EVENTS, and a fence kind or a
  // revocation reason from the contract's lists.
  const seen = new Set();
  for (const one of [w, w2]) {
    for (const e of (await one.engine.receipt(one.id)).events.filter(x => x.type.startsWith('connector.'))) {
      seen.add(e.type);
      assert.ok(Object.hasOwn(CONNECTOR_EVENTS, e.type), e.type);
      assert.deepEqual(Object.keys(e.data).sort(), [...CONNECTOR_EVENTS[e.type]].sort(), e.type);
      if (e.type === 'connector.writer_fenced') assert.ok(FENCE_KINDS.includes(e.data.kind), e.data.kind);
      if (e.type === 'connector.binding_revoked') assert.ok(REVOKE_REASONS.includes(e.data.why), e.data.why);
    }
  }
  assert.deepEqual([...seen].sort(), ['connector.binding_created', 'connector.binding_revoked', 'connector.file_saved', 'connector.finish_requested',
    'connector.note_added', 'connector.step_taken', 'connector.stop_reported', 'connector.writer_fenced']);
});

// Lead, at integration (r2 7.3, M12): a ticket reaches only its own job, with two connector jobs on one real engine.
test('a ticket reaches only its own job: two connector jobs on one engine, each binding reads and takes only its own step', docker, async t => {
  const w = await world(t);
  const spec = cardSpec(projectOf(), w, {});
  const { job: other, card } = await w.engine.createJob(PERSON, spec);
  await w.engine.consent(PERSON, other.id, { cardDigest: card.digest, expectedRevision: other.revision });
  await quiet(w.engine);
  const mine = w.bind('codex');
  const theirs = w.engine.connectorBindingByTokenHash(sha(w.tickets.filter(x => x.jobId === other.id && x.client === 'codex').at(-1).token));
  assert.deepEqual([mine.jobId, theirs.jobId], [w.id, other.id]);
  const s = session(1);
  const [a, b] = [(await w.engine.connectorStatus(mine, { session: s })).jobs[0], (await w.engine.connectorStatus(theirs, { session: s })).jobs[0]];
  assert.deepEqual([a.job, b.job], [w.job().connectorJobCode, w.engine.state.jobs[other.id].connectorJobCode]);
  assert.notEqual(a.job, b.job);
  // A binding that names one job with the other job's binding id reaches neither.
  await refused(w.engine.connectorStatus({ ...mine, bindingId: theirs.bindingId }, { session: s }), 'BINDING_UNKNOWN');
  await refused(w.engine.connectorTakeStep({ ...theirs, bindingId: mine.bindingId }, { session: s }), 'BINDING_UNKNOWN');
  // The step the second job's ticket takes is the second job's, and the first job's step still waits.
  const step = await w.engine.connectorTakeStep(theirs, { session: s });
  assert.equal(step.job, b.job);
  assert.equal(w.engine.state.jobs[other.id].attempts.find(x => x.id === step.step.id)?.lane, 'connector');
  assert.equal(w.job().attempts.some(x => x.connector), false, 'the first job has no step taken');
  await quiet(w.engine);
});

// Lead, at integration (r2 3.10 item 5, M58): the verifier's unchanged-continuation rule on a connector card names the API
// alternate. The engine writes no continued_unchanged on a connector card (JavaScript projects only: an unchanged fix is
// identical_red), so a real receipt is resealed with one; a control with mismatched bytes shows the rule is reached.
test('the verifier\'s unchanged-continuation rule accepts the API alternate on a connector card, and the rule is reached', docker, async t => {
  const w = await claudeWorld(t, { alternate: true });
  await claudeEnds(w, w.primaryAttempt, 'worker_lost', { 'lib/op.js': '// started by Claude Code\nmodule.exports=(a,b)=>a-b;\n' });
  await quiet(w.engine);
  const { result } = await take(w);
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: result.step.id, then: 'api' });
  await quiet(w.engine);
  const receipt = await w.engine.receipt(w.id);
  assert.equal((await verifyReceipt(receipt, w.engine.checkpoint(w.id))).ok, true);
  const [captured] = receipt.candidates;
  assert.ok(captured.provenance, 'the captured version carries its provenance');
  const api = receipt.attempts.find(a => a.connectionId === w.replacement.id && a.action !== 'review' && a.state === 'executed');
  assert.ok(api, 'the API alternate continued');
  const unchangedBy = (attemptId, content) => resealed(receipt, r => {
    const last = r.events.at(-1);
    r.attempts.find(a => a.id === attemptId).output = JSON.stringify({ candidate: content });
    r.events.push({ ...last, seq: last.seq + 1, type: 'candidate.continued_unchanged',
      data: { version: captured.version, hash: captured.hash, attemptId } });
  });
  // Control: the same record with bytes other than the version's fails the rule, so the verifier reaches it.
  assert.equal((await verifyReceipt(await unchangedBy(api.id, captured.content + '// other\n'))).reason, 'CANDIDATE_CONTINUATION');
  // The API alternate continuing with the version's exact bytes passes the rule.
  assert.notEqual((await verifyReceipt(await unchangedBy(api.id, captured.content))).reason, 'CANDIDATE_CONTINUATION');
});

// Lead, at integration: the terminal bridge and its draft tool left the package, so no prompt may name them.
test('the build prompt of a command project names no tool of the removed terminal bridge', () => {
  const packet = { project: { files: {} }, source: { profile: 'project-command.v1', editableFile: 'index.js' } };
  for (const action of ['build', 'review']) {
    const { system } = buildPrompt(action, packet, 'a'.repeat(16));
    assert.match(system, /Update only index\.js to satisfy the current request\./);
    assert.equal(/spiralmesh_return_draft|terminal can save/.test(system), false, action);
  }
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review finding 1: the card says Codex receives the request, the examples, the files, the check results, the open findings
// and the notes only after a step is offered to it and it takes the step. Until a connector step was taken in the job, a build
// binding's status names none of them; the reader's status names them from the approval on, as its card line says.
test('status gives Codex no task data before it takes a step, on a Claude Code first card and on a Codex first card', docker, async t => {
  const request = projectOf().request;
  // Row 3: Claude Code first. Codex is bound at the consent, and no step is offered to it.
  const row3 = await world(t, { card: { first: 'claude', backup: 'codex', reader: true }, reader: true });
  assert.equal(row3.job().attempts.filter(a => a.lane === 'connector').length, 0);
  await row3.engine.connectorAddNote(row3.bind('claude'), { session: READER_SESSION, text: 'Reader: the examples ask for addition.' });
  const before = (await row3.engine.connectorStatus(row3.bind('codex'), { session: session(7) })).jobs[0];
  assert.deepEqual([before.unfinished.request, before.unfinished.examples, before.unfinished.failingChecks, before.unfinished.openFindings], [null, [], [], []]);
  assert.deepEqual([before.currentFiles.editable, before.currentFiles.protected], [[], []]);
  assert.deepEqual([before.notes.items, before.notes.notesOmitted], [[], 1]);
  assert.equal(JSON.stringify(before).includes(request), false, 'the request is in no part of status');
  assert.equal(JSON.stringify(before).includes('Reader: the examples'), false, 'nor is the reader\'s note');
  const reader = (await row3.engine.connectorStatus(row3.bind('claude'), { session: READER_SESSION })).jobs[0];
  assert.deepEqual([reader.unfinished.request, reader.notes.items.length], [request, 1]);
  // Row 1: Codex first. The step waits for Codex, which reads status before it takes the step, and after.
  const row1 = await world(t, { card: { backup: 'api' } });
  const waiting = (await row1.engine.connectorStatus(row1.bind('codex'), { session: session(1) })).jobs[0];
  assert.deepEqual([waiting.state, waiting.unfinished.request, waiting.unfinished.examples, waiting.currentFiles.editable], ['waiting_for_codex', null, [], []]);
  const { s, token } = await take(row1, { s: session(1) });
  const taken = (await row1.engine.connectorStatus(row1.bind('codex'), { session: s, lease: token })).jobs[0];
  assert.deepEqual([taken.unfinished.request, taken.unfinished.examples, taken.currentFiles.editable, taken.unfinished.failingChecks.map(c => c.label)],
    [request, ['Adding two and three returns five.'], ['index.js', 'lib/op.js'], ['node test/index.js']]);
});

// Review findings 11, 12, 13, 15, 17 and 19: what the card says each connected app receives and when, who checks whose work,
// and what follows each kind of Codex stop, as the engine does it; and the destinations on the job page, which speak to the
// person, while spiralmesh_status keeps speaking about the person.
test('the connector card says what Codex and the reader receive and when, how independence is judged, and what each stop leads to', docker, async t => {
  transport(t);
  const w = engineOf();
  const c = await connections(w.engine, { reader: true });
  const project = projectOf();
  const make = async spec => (await w.engine.createJob(PERSON, cardSpec(project, c, spec))).job;
  const row1 = await make({}), row2 = await make({ backup: 'none', alternate: true, reader: true, apiCalls: 4 }), row3 = await make({ first: 'claude', backup: 'codex' });
  const text = job => job.card.lines.join('\n');
  for (const job of [row1, row2, row3]) {
    assert.match(text(job), /It receives the request, the examples, the editable files as saved, the protected test files, the check results, the open findings and the notes other connected apps leave on this job, only after a step is offered to it and it takes the step\./);
    assert.match(text(job), /Where SPIRALMESH can see the model \(Claude Code and the OpenAI API\), an AI never checks work its own model wrote\. Codex's model is reported by the connection, not observed, so a reviewer from a different company than the one the connection reports checks its work\./);
    assert.doesNotMatch(text(job), /\. An AI never checks work its own model wrote\./);
    assert.match(text(job), /Once Codex takes a step, if it neither saves nor checks in for 20 minutes, its step ends and .* A step Codex has not taken waits for it until the deadline, unless you press Codex stopped/);
  }
  assert.match(text(row1), /After Codex reports a usage limit or that it cannot finish, after you press Codex stopped, or when its lease runs out, the OpenAI API backup on your key continues\. If Codex says it needs you or refuses the task, the job waits for you\./);
  assert.doesNotMatch(text(row1), /After any Codex stop/);
  // The lead rule of 2026-12-05: from the hold at the end of the Codex steps the same button hands the job to the API alternate.
  assert.match(text(row2), /OpenAI gpt-6\.2-sol on your key runs only when you press Let the API backup continue instead, which you can press while a Codex step waits or runs\. Once the Codex steps are used, the job holds: from that hold the same button hands the job to the API, or you can stop the job\. Retry keeps the hold\./);
  assert.match(text(row2), /Retry keeps the hold\. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex refused never goes to the API\./);
  assert.match(text(row2), /OpenAI gpt-6\.2-sol on your key is the alternate you can call on while a Codex step waits or runs, or once the Codex steps are used: company observed/);
  assert.doesNotMatch(text(row2), /the API cannot take over|you can only stop the job/);
  assert.match(text(row2), /Claude Code in your own app \(reader\): from your approval on, it can read the request, the examples, the current files SPIRALMESH has released, the protected test files, the protected check results, the open findings and the notes other connected apps leave on this job, and leave notes\./);
  assert.match(text(row3), /Once the Codex steps are used, the job holds, and you can only stop the job\./);
  // spiralmesh_status's rule 5 says where the model is seen and where it is reported.
  const { CONNECTOR_RULES } = await import('../src/connector-protocol.js');
  assert.match(CONNECTOR_RULES[4], /^Each version that passes the checks is reviewed by another AI\. Where SPIRALMESH can see the model \(Claude Code and the OpenAI API\), the reviewer's model did not write it\. Work saved through a connected app, whose model is reported by the connection, not observed, is reviewed by an AI from a different company/);
  // The destinations: the notes for both apps, the reader's tests, checks and findings, and the page in the second person.
  const page = w.engine.view(row2.id).connectorRoute.destinations;
  const who = name => page.find(d => d.who === name);
  assert.ok(who('Codex in your own app').receives.includes('notes other connected apps leave on this job'));
  assert.deepEqual([who('Codex in your own app').how, who('Codex in your own app').from], ['needs your action', 'when a step is offered to Codex and it takes the step']);
  assert.deepEqual(who('Claude Code in your own app').receives, ['request', 'examples', 'released current files', 'protected test files', 'check results',
    'open findings', 'notes other connected apps leave on this job']);
  assert.deepEqual([who('Claude Code in your own app').from, who('Claude Code in your own app').sendsTo], ['from your approval on', 'the company behind your Claude Code sign-in']);
  assert.equal(who('OpenAI gpt-6.2-sol on your API key').how, 'only when you press Let the API backup continue instead, while a Codex step waits or runs or once the Codex steps are used');
  assert.equal(JSON.stringify(page).includes('the person'), false, 'the job page speaks to the person');
});

// Review finding 6: a re-take replaces the step's lease record, but the model the first take reported still removes
// independence, as the verifier's CONNECTOR_INDEPENDENCE reads every take. The engine holds the review instead of counting
// it, says why, and the receipt verifies.
test('a re-take keeps the first take\'s report: a model from the reviewer\'s company still removes independence', docker, async t => {
  const w = await world(t, { card: { backup: 'api' } });
  const s = session(1);
  await w.engine.connectorTakeStep(w.bind('codex'), { session: s, reportedModel: 'claude-sonnet-5-5' });
  const again = await w.engine.connectorTakeStep(w.bind('codex'), { session: s });
  assert.equal(w.job().attempts.find(a => a.id === w.job().inflight).connector.reportedModel, null, 'the re-take reported no model');
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: again.lease.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(w.bind('codex'), { session: s, lease: again.lease.token, fingerprint: saved.fingerprint });
  await quiet(w.engine);
  const view = w.view();
  assert.deepEqual([view.status, view.blocked?.reason, view.blocked?.detail], ['paused', 'no_independent_reviewer',
    'Codex reported a model from the reviewer\'s company, so this review could not be independent.']);
  assert.equal(w.job().reviews.filter(r => r.countsAsIndependent).length, 0);
  assert.equal(w.sent.filter(x => x.provider === 'anthropic').length, 0, 'no review call was sent');
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review finding 9: a hello that reported a version and no name records no client (the verifier's CONNECTOR_STEP needs a name
// whenever a client is recorded), so the receipt of an honest job verifies.
test('a hello with a version and no name records no client, and the receipt of the job verifies', docker, async t => {
  const w = await world(t, { card: { backup: 'api' } });
  const s = { sha256: sha('made-up-session-nameless'), clientName: null, clientVersion: '0.150.0', family: null };
  const step = await w.engine.connectorTakeStep(w.bind('codex'), { session: s });
  assert.equal(w.job().events.find(e => e.type === 'connector.step_taken').data.client, null);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: s, lease: step.lease.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(w.bind('codex'), { session: s, lease: step.lease.token, fingerprint: saved.fingerprint });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review finding 10: a Claude Code build that Stop withdrew before its Start keeps the call it counted, but no class of the
// card counts it. On a connector card the card's own classes bound every call: a Codex stop at the generic count still hands
// on to the Codex step the card has left (#authorityExhausted), and the job's last approved call is sent, never a decision to
// raise the calls or stop (#prepare).
test('a Claude Code build withdrawn before its Start does not turn the last approved call into a calls decision', docker, async t => {
  const reviewerInputs = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n')));
  const finding = { a_entry: { file: 'index.js', line: 2 }, b_divergence: { file: 'index.js', line: 2, end_line: 2 },
    c_destination: { file: 'index.js', line: 2, place: 'at' }, criterion: projectOf().request, observed: 'The second line is a stray comment.',
    required_change: 'Remove the stray comment.', witness: 'additional counterexample' };
  const w = await world(t, { card: { first: 'claude', backup: 'codex', controlledInterruption: false, steps: 3, apiCalls: 2 },
    handlers: { reviewer: (payload, n) => ({ decision: n === 1 ? 'fail' : 'pass', findings: n === 1 ? [finding] : [], reviewBinding: reviewerInputs(payload).reviewBinding }) } });
  const work = await mkdtemp(path.join(tmpdir(), 'sm-connector-calls-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  w.files = new AttemptFiles(work);
  w.engine.attemptFiles = w.files;
  // Stop before the Start withdraws a build, twice; Resume prepares another, which starts and ends with a saved file.
  for (let n = 0; n < 2; n++) {
    await w.engine.stop(PERSON, w.id, 'stopped by the person');
    await quiet(w.engine);
    await w.engine.resume(PERSON, w.id, { expectedRevision: w.view().revision });
    await quiet(w.engine);
  }
  const primary = w.view().attempts.at(-1);
  await w.engine.claimNativeTrialStart(w.id, primary.id, planClaim);
  await claudeEnds(w, primary.id, 'worker_lost', { 'lib/op.js': 'module.exports=(a,b)=>a*b; // claude started\n' });
  await quiet(w.engine);
  // Codex step 1 builds a version the review fails; Codex step 2 repairs it, and the final review is the card's last call.
  const one = await take(w, { s: session(1) });
  await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'index.js', content: "module.exports=require('./lib/op');\n// stray\n" });
  const s1 = await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorFinish(w.bind('codex'), { session: one.s, lease: one.token, fingerprint: s1.fingerprint });
  await quiet(w.engine);
  // Codex step 2 reports a usage limit when the generic count has reached the cap: the card still has a Codex step for it.
  const two = await take(w, { s: session(1) });
  assert.ok(w.job().counters.calls >= w.job().caps.maxCalls, 'the generic count reached the cap: ' + w.job().counters.calls);
  await w.engine.connectorReportStop(w.bind('codex'), { session: two.s, lease: two.token, reason: 'usage_limit' });
  await quiet(w.engine);
  assert.deepEqual([w.view().status, w.view().connectorRoute.codexStep?.number], ['running', 3], JSON.stringify(w.view().blocked));
  const three = await take(w, { s: session(1) });
  const s3 = await w.engine.connectorSaveFile(w.bind('codex'), { session: three.s, lease: three.token, path: 'index.js', content: "module.exports=require('./lib/op');\n" });
  await w.engine.connectorFinish(w.bind('codex'), { session: three.s, lease: three.token, fingerprint: s3.fingerprint });
  await quiet(w.engine);
  const v = w.view();
  assert.equal(v.status, 'complete', JSON.stringify(v.blocked));
  assert.equal(v.decisions.some(d => d.kind === 'cap'), false, 'no decision to raise the calls');
  assert.equal(w.sent.filter(x => x.provider === 'anthropic').length, 2, 'both approved review calls were sent');
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review finding 24: a Codex repair step that ended unfinished hands its saves to the next repair step of the same version
// (src/connector-card.js repairDraftOf), so "Your work is saved. Continue in Codex." holds for a repair too; the verifier's
// CONNECTOR_STEP reads the same start, and the receipt verifies.
test('a repair step that stopped unfinished hands its saves to the next repair step of the same version', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 3, apiCalls: 2 } });
  // Step 1 builds version 1, whose protected check fails.
  const one = await take(w, { s: session(1) });
  const red = await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b;\n' });
  await w.engine.connectorFinish(w.bind('codex'), { session: one.s, lease: one.token, fingerprint: red.fingerprint });
  await quiet(w.engine);
  const v1 = w.job().candidates.at(-1);
  assert.equal(w.job().checkRuns.at(-1).status, 'failed');
  // Step 2 repairs version 1: it saves the whole fix, then reports a usage limit before it finishes.
  const two = await take(w, { s: session(1) });
  assert.deepEqual([two.result.step.action, two.result.start.fingerprint, two.result.start.from], ['fix', v1.hash, 'version 1']);
  const fixed = await w.engine.connectorSaveFile(w.bind('codex'), { session: two.s, lease: two.token, path: 'lib/op.js', content: FIXED_OP });
  await w.engine.connectorReportStop(w.bind('codex'), { session: two.s, lease: two.token, reason: 'usage_limit' });
  await quiet(w.engine);
  assert.equal(w.view().connectorRoute.codexStep.heading, CONTINUE_IN_CODEX);
  // Step 3 repairs the same version from step 2's saves, and says so.
  const three = await take(w, { s: session(2) });
  assert.deepEqual([three.result.step.number, three.result.step.action, three.result.start.fingerprint, three.result.start.from],
    [3, 'fix', fixed.fingerprint, 'the files saved by Codex in your own app']);
  const parts = await readAll(w.engine, w.bind('codex'), { session: three.s, lease: three.token });
  assert.equal(servedFiles(parts)['lib/op.js'], FIXED_OP);
  // Finished at once, the repair step 2 saved becomes version 2, which passes and is reviewed.
  await w.engine.connectorFinish(w.bind('codex'), { session: three.s, lease: three.token, fingerprint: fixed.fingerprint });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.job().candidates.at(-1).hash, fixed.fingerprint);
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
});

// Review findings 8 and 26: the continue route never fences a step that Codex took (its lease live, or run out before the
// tick): such a step ends only through the panel's buttons, the tick or a stop, each with its own kind. On a Claude Code first
// card too, where #primaryReleased asks only about Claude Code's capture.
test('the continue route refuses the builder role while Codex holds a step it took, on every row', docker, async t => {
  // Row 1: a taken step whose lease ran out before the tick.
  const w = await world(t, { card: { backup: 'api' } });
  const first = await take(w);
  await w.engine.connectorSaveFile(w.bind('codex'), { session: first.s, lease: first.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b; // started\n' });
  w.advance(21 * 60_000);
  const job = w.job(), revision = job.revision, events = job.events.length;
  const refusal = await refused(w.engine.continueWith(PERSON, w.id, { role: 'builder', connectionId: job.recoveryTrial.backup, expectedRevision: revision }), 'NOT_WAITING');
  assert.match(refusal.message, /Codex took the open step\. End it with a button of the Continue in Codex panel\./);
  assert.deepEqual([job.revision, job.events.length, job.attempts.find(a => a.id === first.result.step.id).state], [revision, events, 'sent']);
  // The tick ends it as a lease that ran out; the API backup continues, and the receipt verifies.
  await w.engine.connectorTick();
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // Row 2: Codex itself, while its taken step's lease ran out.
  const w2 = await world(t, { card: { backup: 'none', alternate: true, steps: 3 } });
  await take(w2);
  w2.advance(21 * 60_000);
  await refused(w2.engine.continueWith(PERSON, w2.id, { role: 'builder', connectionId: w2.job().recoveryTrial.codex, expectedRevision: w2.job().revision }), 'NOT_WAITING');
  // Row 3: Claude Code first, Codex holds a live lease after Claude Code's files were captured.
  const w3 = await claudeWorld(t, { controlledInterruption: false });
  await claudeEnds(w3, w3.primaryAttempt, 'worker_lost', { 'lib/op.js': 'module.exports=(a,b)=>a*b; // claude started\n' });
  await quiet(w3.engine);
  const step3 = await take(w3, { s: session(1) });
  assert.equal(w3.engine.connectorLeaseHeld(w3.id, step3.result.step.id), true);
  await refused(w3.engine.continueWith(PERSON, w3.id, { role: 'builder', connectionId: w3.job().recoveryTrial.codex, expectedRevision: w3.job().revision }), 'NOT_WAITING');
  assert.equal(w3.engine.connectorLeaseHeld(w3.id, step3.result.step.id), true, 'the live lease goes on');
});

// Review finding 29 and nit 16: the job page learns when Codex took the step, and a lease that ran out before the tick is
// neither "taken" on the page nor "Codex working" in spiralmesh_status.
test('the job page learns when Codex took the step, and a lease that ran out before the tick shows as ended', docker, async t => {
  const w = await world(t, { card: { backup: 'none', steps: 2, apiCalls: 2 } });
  assert.deepEqual([w.view().connectorRoute.codexStep.state, w.view().connectorRoute.codexStep.takenAt], ['waiting', null]);
  const { result } = await take(w);
  const at = w.job().attempts.find(a => a.id === result.step.id);
  const step = w.view().connectorRoute.codexStep;
  assert.deepEqual([step.state, step.takenAt], ['taken', at.connector.takenAt]);
  assert.equal(step.takenAt, w.job().events.find(e => e.type === 'connector.step_taken').data.checkedAt);
  w.advance(20 * 60_000);
  const ended = w.view().connectorRoute.codexStep;
  assert.deepEqual([ended.state, ended.takenAt, ended.leaseExpiresAt], ['lease_ended', at.connector.takenAt, at.connector.expiresAt]);
  const status = (await w.engine.connectorStatus(w.bind('codex'), { session: session(1) })).jobs[0];
  assert.deepEqual([status.state, status.whoMayChange.lease], ['waiting_for_codex', null]);
});

// Review C9 and C8 (missed mutants): a card names one approved backup at most; and a review keeps two API calls for the repair
// and its final review when the OpenAI API can build on the card, one when it cannot.
test('a card names one approved backup at most, and a review keeps two API calls when the OpenAI API can build the repair', docker, async t => {
  transport(t);
  const w = engineOf();
  const c = await connections(w.engine);
  const spec = cardSpec(projectOf(), c);
  await refused(w.engine.createJob(PERSON, { ...spec, backups: [c.replacement.id, c.codex.id] }), 'BAD_JOB');
  const p = { policy: 'rc-connector-v1', firstLane: 'codex', primary: 'cx', codex: 'cx', backupLane: 'openai_api', backup: 'api', apiAlternate: null,
    reviewer: 'rev', maxCodexSteps: 2, maxApiCalls: 4, maxNativeAttempts: 0, maxRepairRounds: 1 };
  const used = n => Array.from({ length: n }, (_, i) => ({ type: 'attempt.dispatch_intent', data: { attemptId: 'r' + i, connectionId: 'rev' } }));
  const job = (policy, n) => ({ recoveryTrial: policy, counters: { repairRounds: 0 }, attempts: [], events: used(n) });
  assert.equal(connectorDispatchHold(job(p, 2), 'rev', 'review'), 'trial_api_allowance', 'two left: both are kept for the repair and its final review');
  assert.equal(connectorDispatchHold(job(p, 1), 'rev', 'review'), null);
  const alone = { ...p, backupLane: 'none', backup: null, maxApiCalls: 2 };
  assert.equal(connectorDispatchHold(job(alone, 0), 'rev', 'review'), null, 'without an API builder a review keeps one call, for the final review');
  assert.equal(connectorDispatchHold(job(alone, 1), 'rev', 'review'), 'trial_api_allowance');
});

// ---------- the step-limit hand-off (the lead rule of 2026-12-05) ----------

// On rows 2 and 3 the person's Let the API backup continue instead also works from the hold at the end of the Codex steps: the
// API alternate continues from the saved files; a Retry before it keeps the hold, naming the same step, so the button still
// works; the Codex steps, the API calls and the dollars stay within the card; and the receipt verifies.
test('Let the API backup continue instead from the step-limit hold: rows 2 and 3 hand the job to the API alternate, after a Retry too, within the card, and the receipt verifies', docker, async t => {
  const LIMIT_TEXT = 'Paused: the Codex steps this card allows are used; on the job page, Let the API backup continue instead hands the job to the ' +
    'OpenAI API on your key, or you can stop the job.';
  const within = (w, what) => {
    const job = w.job(), p = job.recoveryTrial, usage = connectorCardUsage(job);
    assert.deepEqual([usage.codexSteps, usage.remainingCodexSteps], [p.maxCodexSteps, 0], what + ': the Codex steps');
    assert.ok(usage.apiCalls <= p.maxApiCalls, what + ': the API calls');
    assert.ok(job.counters.spentMicros + job.counters.reservedMicros + job.counters.unknownMicros <= job.caps.maxCostMicros, what + ': the dollars');
  };
  // Row 2: Codex first alone with the API as the alternate, one Codex step.
  const w = await world(t, { card: { backup: 'none', alternate: true, steps: 1, apiCalls: 4 } });
  const one = await take(w);
  const saved = await w.engine.connectorSaveFile(w.bind('codex'), { session: one.s, lease: one.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b; // started\n' });
  await w.engine.connectorReportStop(w.bind('codex'), { session: one.s, lease: one.token, reason: 'usage_limit' });
  await quiet(w.engine);
  const hold = one.result.step.id;
  assert.deepEqual([w.job().status, w.job().blocked?.reason, w.job().blocked?.attemptId], ['paused', 'connector_step_limit', hold]);
  assert.equal(w.view().summary.happening, LIMIT_TEXT);
  const status = (await w.engine.connectorStatus(w.bind('codex'), { session: one.s })).jobs[0];
  // spiralmesh_status gives that hold in the third person: only the person presses the button or stops the job (review of 578caf9).
  assert.equal(status.unfinished.holdReason, 'the Codex steps this card allows are used; on the job page, the person\'s Let the API backup ' +
    'continue instead hands the job to the OpenAI API on the person\'s key, or the person can stop the job');
  assert.equal(w.view().summary.needsYou, 'Let the API backup continue instead, or stop the job');
  await w.engine.retry(PERSON, w.id, { expectedRevision: w.job().revision });
  await quiet(w.engine);
  assert.deepEqual([w.job().status, w.job().blocked?.reason, w.job().blocked?.attemptId], ['paused', 'connector_step_limit', hold], 'Retry keeps the hold');
  await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: hold, then: 'api' });
  await quiet(w.engine);
  assert.equal(w.view().status, 'complete', JSON.stringify(w.view().blocked));
  assert.equal(w.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, saved.fingerprint, 'the API continued from the saved files');
  within(w, 'row 2');
  const receipt = await w.engine.receipt(w.id);
  const chosen = receipt.events.filter(e => e.type === 'connector.api_after_limit');
  assert.deepEqual(chosen.map(e => e.data), [{ attemptId: hold, by: 'owner', connectionId: w.job().recoveryTrial.apiAlternate }], 'the person\'s choice is its own event');
  assert.deepEqual(Object.keys(chosen[0].data).sort(), [...CONNECTOR_EVENTS['connector.api_after_limit']].sort());
  const verified = await verifyReceipt(receipt, w.engine.checkpoint(w.id));
  assert.equal(verified.ok, true, JSON.stringify(verified));
  // Row 3: Claude Code first, Codex as the backup, the API as the alternate. Claude Code's captured files are version 1, whose
  // checks fail; Codex's one step is its repair and ends; the job holds, and the person hands the repair to the API, which
  // continues from the version under repair (the files the repair step saved are not used).
  const w3 = await claudeWorld(t, { alternate: true, steps: 1, apiCalls: 4, controlledInterruption: false });
  await claudeEnds(w3, w3.primaryAttempt, 'worker_lost', { 'lib/op.js': 'module.exports=(a,b)=>a*b; // claude started\n' });
  await quiet(w3.engine);
  const step3 = await take(w3, { s: session(1) });
  const saved3 = await w3.engine.connectorSaveFile(w3.bind('codex'), { session: step3.s, lease: step3.token, path: 'lib/op.js',
    content: 'module.exports=(a,b)=>a/b; // codex started\n' });
  await w3.engine.connectorReportStop(w3.bind('codex'), { session: step3.s, lease: step3.token, reason: 'cannot_finish' });
  await quiet(w3.engine);
  assert.deepEqual([w3.job().status, w3.job().blocked?.reason, w3.job().blocked?.attemptId, w3.job().next?.action],
    ['paused', 'connector_step_limit', step3.result.step.id, 'fix']);
  assert.equal(w3.view().summary.happening, LIMIT_TEXT);
  await w3.engine.connectorStopByPerson(PERSON, w3.id, { attemptId: step3.result.step.id, then: 'api' });
  await quiet(w3.engine);
  assert.equal(w3.view().status, 'complete', JSON.stringify(w3.view().blocked));
  assert.notEqual(saved3.fingerprint, w3.job().candidates[0].hash);
  assert.equal(w3.sent.find(x => x.provider === 'openai').inputs.snapshotSha256, w3.job().candidates[0].hash, 'the API continued the repair from version 1');
  within(w3, 'row 3');
  const verified3 = await verifyReceipt(await w3.engine.receipt(w3.id), w3.engine.checkpoint(w3.id));
  assert.equal(verified3.ok, true, JSON.stringify(verified3));
  // A card without the alternate keeps its words: only stopping ends that hold.
  const alone = await world(t, { card: { backup: 'none', steps: 1, apiCalls: 2 } });
  const last = await take(alone);
  await alone.engine.connectorReportStop(alone.bind('codex'), { session: last.s, lease: last.token, reason: 'usage_limit' });
  await quiet(alone.engine);
  assert.equal(alone.view().summary.happening, 'Paused: the Codex steps this card allows are used, and no other AI on the card can take over from this ' +
    'hold, so only stopping the job ends it.');
  assert.equal(alone.view().summary.needsYou, 'Stop the job');
});

// Review of 578caf9 (checker 1, finding 2; checker 2, nit 3): the hold #prepare makes at the end of the Codex steps names the
// last Codex step, never the reviewer's attempt or an earlier Codex step: after a version Codex wrote fails its checks, after its
// review asks for a repair (the last attempt before the hold is then the reviewer's), and after a Retry on a card with two Codex
// steps. The button works from each hold it names, and each receipt verifies.
test('the hold made when the Codex steps are used names the last Codex step: after failed checks, after a failed review, and after a Retry on two steps', docker, async t => {
  const card = { backup: 'none', alternate: true, steps: 1, apiCalls: 4 };
  const pressedFrom = async (w, last, what) => {
    assert.deepEqual([w.job().status, w.job().blocked?.reason, w.job().blocked?.attemptId], ['paused', 'connector_step_limit', last],
      what + ': the hold names the last Codex step');
    await w.engine.connectorStopByPerson(PERSON, w.id, { attemptId: last, then: 'api' });
    await quiet(w.engine);
    assert.equal(w.view().status, 'complete', what + ': ' + JSON.stringify(w.view().blocked));
    const verified = await verifyReceipt(await w.engine.receipt(w.id), w.engine.checkpoint(w.id));
    assert.equal(verified.ok, true, what + ': ' + JSON.stringify(verified));
  };
  // Codex's version fails the protected checks; its repair would be a Codex step, and none is left.
  const checks = await world(t, { card });
  const a = await take(checks);
  const wrong = await checks.engine.connectorSaveFile(checks.bind('codex'), { session: a.s, lease: a.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b;\n' });
  await checks.engine.connectorFinish(checks.bind('codex'), { session: a.s, lease: a.token, fingerprint: wrong.fingerprint });
  await quiet(checks.engine);
  assert.equal(checks.job().next?.action, 'fix');
  await pressedFrom(checks, a.result.step.id, 'after failed checks');
  // Codex's version passes the checks and its review asks for a repair: the last attempt before the hold is the reviewer's.
  const reviewerInputs = payload => JSON.parse(payload.messages[0].content.slice(0, payload.messages[0].content.lastIndexOf('\n\n')));
  const finding = { a_entry: { file: 'index.js', line: 2 }, b_divergence: { file: 'index.js', line: 2, end_line: 2 },
    c_destination: { file: 'index.js', line: 2, place: 'at' }, criterion: 'Export the sum of two inputs.', observed: 'The second line is a stray comment.',
    required_change: 'Remove the stray comment.', witness: 'additional counterexample' };
  const review = await world(t, { card, handlers: {
    reviewer: (payload, n) => ({ decision: n === 1 ? 'fail' : 'pass', findings: n === 1 ? [finding] : [], reviewBinding: reviewerInputs(payload).reviewBinding }),
    replacement: () => ({ tool: 'check_edit', edits: [{ path: 'index.js', find: '\n// stray', replace: '' }] }) } });
  const b = await take(review);
  await review.engine.connectorSaveFile(review.bind('codex'), { session: b.s, lease: b.token, path: 'index.js', content: "module.exports=require('./lib/op');\n// stray\n" });
  const fixed = await review.engine.connectorSaveFile(review.bind('codex'), { session: b.s, lease: b.token, path: 'lib/op.js', content: FIXED_OP });
  await review.engine.connectorFinish(review.bind('codex'), { session: b.s, lease: b.token, fingerprint: fixed.fingerprint });
  await quiet(review.engine);
  assert.equal(review.job().attempts.at(-1).connectionId, review.job().recoveryTrial.reviewer, 'the last attempt before the hold is the reviewer\'s');
  await pressedFrom(review, b.result.step.id, 'after a failed review');
  // Two Codex steps, then a Retry at the hold: the hold made again names the second step, not the first.
  const two = await world(t, { card: { ...card, steps: 2 } });
  const first = await take(two);
  await two.engine.connectorSaveFile(two.bind('codex'), { session: first.s, lease: first.token, path: 'lib/op.js', content: 'module.exports=(a,b)=>a*b; // started\n' });
  await two.engine.connectorReportStop(two.bind('codex'), { session: first.s, lease: first.token, reason: 'usage_limit' });
  await quiet(two.engine);
  const second = await take(two, { s: session(2) });
  await two.engine.connectorReportStop(two.bind('codex'), { session: second.s, lease: second.token, reason: 'cannot_finish' });
  await quiet(two.engine);
  await two.engine.retry(PERSON, two.id, { expectedRevision: two.job().revision });
  await quiet(two.engine);
  assert.deepEqual(two.job().events.slice(-2).map(e => e.type), ['job.retry', 'job.paused'], 'the hold was made again after the Retry');
  await pressedFrom(two, second.result.step.id, 'after a Retry on two steps');
});
