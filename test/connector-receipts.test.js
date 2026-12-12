// beta.10 connector build (DESIGN-CONNECTOR-001-r2 3.10 and 7.5, builder D): the receipt verifier's connector rules in
// src/connector-receipts.js. The receipts here are built by hand, event by event, as the engine records a connector card
// (design 3.5 to 3.10 and section 5); every value is made up. A Story records one job: the card, the consent and its
// bindings, each Codex step (take, re-take, saves, check-ins, a reported stop, a finish) and how it ended, the API workers'
// requests from their approved inputs, versions, reviews and notes. Each valid story verifies; each tamper changes one fact
// and must fail with its exact reason. Offline: no engine run, no process, no network, no real client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { canonical } from '../src/canon.js';
import { APPROVED_INPUTS, CLOUD_INPUTS, cloudRequest, requestDigest, screenedCloudInputs } from '../src/adapters/cloud-project.js';
import { developerSource, projectCandidate } from '../src/project-router-v2.js';
import { claudeModel, claudeProvider, claudeSignInRule } from '../src/native-claude-contract.js';
import { CLOUD_ROUTE, promptTokenBound } from '../src/jobs.js';
import { CLIENT_SCOPES, CONNECTOR_CARD, CONNECTOR_EVENTS, jobCode, nativePrimaryOf } from '../src/connector-protocol.js';
import { CODEX_CONNECTOR_PROVIDER, CONNECTOR_NOTE_FIELDS, CONNECTOR_OUTPUT_NOTES, CONNECTOR_POLICY_FIELDS, connectorBindingsValid,
  connectorCardValid, connectorDataIn, connectorFinishesValid, connectorIndependenceValid, connectorNotesValid,
  connectorReceiptChecks, connectorRequestsValid, connectorStepsValid, connectorUsageOf, connectorWritesValid } from '../src/connector-receipts.js';

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const dig = value => sha(canonical(value));
const MINUTE = 60_000;
const T0 = Date.parse('2026-12-08T13:00:00.000Z');
const JOB = 'job-7d41c2';
const CODE = jobCode(JOB);
const [CODEX, API, REVIEWER, CLAUDE, READER] = ['conn-codex', 'conn-api', 'conn-reviewer', 'conn-claude-code', 'conn-reader'];
const [S1, S2] = [sha('session one'), sha('session two')];
const SOL = CLOUD_ROUTE.replacement.model, OPUS = CLOUD_ROUTE.reviewer.model;
const ctx = { routes: CLOUD_ROUTE };

const REQUEST = 'Export the sum of two inputs.';
const EXAMPLES = ['Adding two and three returns five.'];
const manifest = { format: 'spiralmesh.javascript-project.v1', editableFiles: ['index.js', 'lib/sum.js'], commands: [['node', 'test/index.js']],
  changes: [{ request: REQUEST, examples: EXAMPLES }] };
const PROJECT = { files: { 'spiralmesh-project.json': JSON.stringify(manifest), 'index.js': "module.exports=require('./lib/sum.js');\n",
  'lib/sum.js': 'module.exports=(a,b)=>a-b;\n', 'test/index.js': "require('node:assert/strict').equal(require('../index')(2,3),5);" }, request: REQUEST };
const SOURCE = developerSource(PROJECT);
const APPROVED = projectCandidate(PROJECT);
const PASSED = { status: 'passed', results: [{ id: 'node-test-1', label: 'node test/index.js', status: 'passed', expected: 0, actual: 0 }], executions: [{ stdout: '' }] };
const FAILED = { status: 'failed', results: [{ id: 'node-test-1', label: 'node test/index.js', status: 'failed', expected: 0, actual: 1, detail: 'AssertionError: -1 == 5' }],
  executions: [{ stdout: 'AssertionError: -1 == 5' }] };
const FIXED = 'module.exports=(a,b)=>a+b;\n';
const HALF = '// started: the sum of two inputs\nmodule.exports=(a,b)=>a-b;\n';
const editable = files => canonical(Object.fromEntries(SOURCE.editableFiles.map(n => [n, files[n]])));

// One connector card job, recorded event by event. Each method records what the engine records for that step.
class Story {
  constructor({ first = 'codex', backup = 'openai_api', alternate = false, reader = false, codexSteps = 3, apiCalls = 6, usd = 2,
    deadlineMinutes = 240, controlledInterruption = false } = {}) {
    this.now = T0;
    this.events = []; this.attempts = []; this.candidates = []; this.reviews = []; this.checkRuns = []; this.notes = [];
    this.failedApproaches = []; this.handoffs = []; this.grants = []; this.files = { ...PROJECT.files }; this.progress = null;
    this.epoch = 0; this.repairRounds = 0; this.n = 0;
    const claudeFirst = first === 'claude_code';
    const api = backup === 'openai_api' || alternate;
    this.policy = { policy: CONNECTOR_CARD, firstLane: first, primary: claudeFirst ? CLAUDE : CODEX,
      primaryProvider: claudeFirst ? claudeProvider : CODEX_CONNECTOR_PROVIDER, primaryModel: claudeFirst ? claudeModel : null,
      ...(claudeFirst ? { primarySignIn: claudeSignInRule } : {}), controlledInterruption, backupLane: backup,
      backup: backup === 'openai_api' ? API : backup === 'codex' ? CODEX : null, apiAlternate: alternate ? API : null, codex: CODEX,
      readers: reader ? ['claude'] : [], reviewer: REVIEWER, replacementModel: api ? SOL : null, replacementProvider: api ? 'openai_api' : null,
      reviewerModel: OPUS, reviewerProvider: 'anthropic_api', maxNativeAttempts: claudeFirst ? 1 : 0, maxCodexSteps: codexSteps,
      maxApiCalls: apiCalls, maxApiUsd: usd, maxRepairRounds: 1, deadlineMinutes, leaseMinutes: 20, claudeLaunchMinutes: 30,
      sharedInputs: { codex: [...APPROVED_INPUTS.replacement], replacement: [...APPROVED_INPUTS.replacement], reviewer: [...APPROVED_INPUTS.reviewer] } };
    this.connections = [
      { id: CODEX, kind: 'manual', label: 'Codex in your own app', model: 'connector-codex', principalId: 'principal-codex', modelKnown: false,
        connector: { client: 'codex', company: 'openai' } },
      { id: API, kind: 'openai_compat', label: 'OpenAI ' + SOL, origin: 'https://api.openai.com', model: SOL, principalId: 'principal-api', modelKnown: true },
      { id: REVIEWER, kind: 'anthropic', label: 'Anthropic ' + OPUS, origin: 'https://api.anthropic.com', model: OPUS, principalId: 'principal-reviewer', modelKnown: true },
      ...(claudeFirst ? [{ id: CLAUDE, kind: 'manual', label: 'Claude Code \u00b7 ' + claudeModel, model: claudeModel, principalId: 'principal-claude', modelKnown: false }] : []),
    ];
    this.tick(1000);
    this.event('job.created', { goalDigest: sha(REQUEST), by: 'owner', recoveryTrial: structuredClone(this.policy), approvedFilesRule: 'every-attempt' });
  }
  iso(ms = this.now) { return new Date(ms).toISOString(); }
  tick(ms) { this.now += ms; return this; }
  id(prefix) { return prefix + '-' + String(++this.n).padStart(3, '0'); }
  event(type, data) {
    const e = { seq: this.events.length + 1, at: this.iso(), type, runId: JOB, data: structuredClone(data), prev: null, hash: null };
    this.events.push(e);
    return e;
  }
  // The engine clock reading a connector write's tests use, then the event stamped a moment later.
  checked() { const at = this.iso(); this.tick(5); return at; }
  conn(id) { return this.connections.find(c => c.id === id); }
  get deadline() { return this.iso(this.consentAt + this.policy.deadlineMinutes * MINUTE); }

  consent() {
    const p = this.policy;
    this.tick(MINUTE);
    this.consentAt = this.now;
    const grant = { id: 'grant-1', version: 1, status: 'active', by: 'owner', at: this.iso(), cardDigest: sha('card'), scopeDigest: sha('scope'), lines: [],
      allowedConnections: [p.primary, p.codex, p.reviewer, ...[p.backup, p.apiAlternate].filter(Boolean)].filter((v, i, a) => a.indexOf(v) === i),
      effects: ['read', 'draft', 'model_call'], caps: { maxRepairRounds: 1, maxCalls: p.maxNativeAttempts + p.maxCodexSteps + p.maxApiCalls,
        maxMinutes: p.deadlineMinutes, maxCostMicros: Math.round(p.maxApiUsd * 1e6) },
      expiresAt: this.iso(T0 + (Math.ceil(p.deadlineMinutes / 60) + 24) * 60 * MINUTE) };
    this.grants.push(grant);
    this.event('consent.given', { grantId: grant.id, version: 1, cardDigest: grant.cardDigest, by: 'owner', termsDigest: sha('terms') });
    this.bindings = { codex: { bindingId: 'cbind-codex', client: 'codex' } };
    this.event('connector.binding_created', { bindingId: 'cbind-codex', client: 'codex', scopes: [...CLIENT_SCOPES.codex], grantId: grant.id,
      expiresAt: this.deadline, jobCode: CODE });
    if (p.readers.includes('claude')) {
      this.bindings.claude = { bindingId: 'cbind-reader', client: 'claude' };
      this.event('connector.binding_created', { bindingId: 'cbind-reader', client: 'claude', scopes: [...CLIENT_SCOPES.claude], grantId: grant.id,
        expiresAt: this.deadline, jobCode: CODE });
    }
    return this;
  }

  // "Reconnect Codex to this job" (design 2.4): a fresh binding for a client already on the card, under the same grant and
  // with the same job code.
  reconnect(client) {
    this.tick(1000);
    const bindingId = this.bindings[client].bindingId + '-2';
    this.bindings[client] = { bindingId, client };
    this.event('connector.binding_created', { bindingId, client, scopes: [...CLIENT_SCOPES[client]], grantId: 'grant-1', expiresAt: this.deadline, jobCode: CODE });
    return this;
  }

  packet(at, { candidate = null, handoff = null, review = null } = {}) {
    const ctxt = handoff ? { handoffId: handoff.id, priorAttemptId: handoff.prior, grantId: 'grant-1', previousOutcome: 'failed', rejectedArtifacts: [],
      ...(handoff.draft ? { unfinishedDraft: structuredClone(handoff.draft) } : {}), outstanding: [], expiresAt: this.deadline, reason: handoff.reason,
      baselineDigest: SOURCE.baselineDigest, currentHash: candidate?.hash ?? null, remainingCalls: 5, remainingRepairRounds: 1, remainingMicroUsd: 1_000_000 } : null;
    return { format: 'spiralmesh.packet.v1', project: structuredClone(PROJECT), source: structuredClone(SOURCE), requirementRevision: 1,
      baseline: { definitionDigest: sha('checks'), results: FAILED.results }, previousPatch: null,
      ...(review ? { reviewBundle: { binding: review } } : {}), ...(ctxt ? { continuation: ctxt } : {}),
      job: { id: JOB, rootId: JOB, projectId: 'static-project-repair' }, attempt: { id: at.id, role: at.role, action: at.action, epoch: at.epoch },
      goal: REQUEST, criteria: [...EXAMPLES], candidate: candidate ? { version: candidate.version, hash: candidate.hash, author: candidate.authorLabel, content: candidate.content } : null,
      checks: { definitions: [{ id: 'node-test-1', label: 'node test/index.js' }], latest: [] } };
  }

  // A hand-off of the builder role (src/jobs.js #continueLocked): the next packet carries the job's draft.
  handOff(to, reason, prior = this.attempts.findLast(a => a.role === 'builder')) {
    const h = { id: this.id('handoff'), role: 'builder', from: prior.connectionId, to, reason, prior: prior.id, draft: this.progress };
    this.handoffs.push({ id: h.id, role: 'builder', from: h.from, to, reason });
    this.event('handoff.created', { handoffId: h.id, role: 'builder', from: h.from, to, reason, actor: 'system' });
    this.pendingHandoff = h;
    return h;
  }

  attempt(connectionId, action, extra = {}) {
    const handoff = this.pendingHandoff ?? null;
    this.pendingHandoff = null;
    const at = { id: this.id('att'), jobId: JOB, rootId: JOB, role: action === 'review' ? 'checker' : 'builder', action, version: extra.candidate?.version ?? null,
      connectionId, connectionLabel: this.conn(connectionId).label, principalId: this.conn(connectionId).principalId, epoch: this.epoch,
      operationId: JOB + ':' + action, attemptNo: 1, state: connectionId === CODEX || connectionId === CLAUDE ? 'sent' : 'queued',
      company: connectionId === CODEX || connectionId === API ? 'openai' : 'anthropic', output: null, model: null };
    if (connectionId === CODEX || connectionId === CLAUDE) at.terminalGrantId = 'grant-1';
    if (connectionId === CODEX) Object.assign(at, { lane: 'connector', connectorClient: 'codex', connector: null });
    at.packet = this.packet(at, { ...extra, handoff });
    at.packetHash = dig(at.packet);
    at.ackToken = at.packetHash.slice(0, 16);
    this.attempts.push(at);
    return at;
  }

  // ---------- the Codex lane ----------
  codexStep(action = 'build', extra = {}) {
    const at = this.attempt(CODEX, action, extra);
    this.tick(1000);
    this.event('attempt.sent', { attemptId: at.id, role: at.role, action, connectionId: CODEX, epoch: at.epoch, operationId: at.operationId,
      packetHash: at.packetHash, reservedMicros: 0 });
    return at;
  }
  startOf(at) { return at.packet.candidate?.hash ?? at.packet.continuation?.unfinishedDraft?.hash ?? sha(APPROVED); }
  take(at, { session = S1, retake = false, reportedModel = 'gpt-6.2-codex', client = { name: 'codex-mcp-client', version: '0.150.0' } } = {}) {
    this.tick(30_000);
    const checkedAt = this.checked();
    const leaseNo = (at.connector?.leaseNo ?? 0) + 1;
    const expiresAt = this.iso(Math.min(Date.parse(checkedAt) + 20 * MINUTE, Date.parse(this.deadline)));
    const data = { attemptId: at.id, bindingId: this.bindings.codex.bindingId, sessionSha256: session, client, reportedModel, leaseNo, retake,
      epoch: at.epoch, grantId: 'grant-1', startHash: this.startOf(at), inputsDigest: dig({ step: at.id, start: this.startOf(at) }),
      expiresAt, deadline: this.deadline, checkedAt };
    this.event('connector.step_taken', data);
    at.connector = { bindingId: data.bindingId, sessionSha256: session, client, reportedModel, leaseNo, leaseUsed: false, grantId: 'grant-1',
      cardDigest: sha('card'), epoch: at.epoch, takenAt: checkedAt, expiresAt, lastRenewalAt: checkedAt, deadline: this.deadline,
      startHash: data.startHash, inputsDigest: data.inputsDigest, savedHash: null, saves: 0, finishRequestedAt: null, finishHash: null, stop: null };
    this.working = at.packet.candidate ? JSON.parse(at.packet.candidate.content) : at.packet.continuation?.unfinishedDraft
      ? JSON.parse(at.packet.continuation.unfinishedDraft.content) : JSON.parse(APPROVED);
    return this;
  }
  save(at, path, content, wait = 60_000) {
    this.tick(wait);
    const checkedAt = this.checked();
    this.working = { ...this.working, [path]: content };
    const text = canonical(this.working), hash = sha(text);
    const expiresAt = this.iso(Math.min(Date.parse(checkedAt) + 20 * MINUTE, Date.parse(this.deadline)));
    at.connector.saves += 1;
    this.event('connector.file_saved', { attemptId: at.id, saveNo: at.connector.saves, path, fileSha256: sha(content), hash, requirementRevision: 1, expiresAt, checkedAt });
    Object.assign(at.connector, { savedHash: hash, expiresAt, lastRenewalAt: checkedAt, leaseUsed: true });
    this.progress = { attemptId: at.id, requirementRevision: 1, path: '@editable-files', hash, content: text };
    return this;
  }
  checkpoint(at, wait = 3 * MINUTE) {
    this.tick(wait);
    const checkedAt = this.checked();
    const expiresAt = this.iso(Math.min(Date.parse(checkedAt) + 20 * MINUTE, Date.parse(this.deadline)));
    this.event('connector.checkpoint', { attemptId: at.id, hash: at.connector.savedHash ?? at.connector.startHash, expiresAt, checkedAt });
    Object.assign(at.connector, { expiresAt, lastRenewalAt: checkedAt, leaseUsed: true });
    return this;
  }
  note(client, text, attemptId = null) {
    this.tick(1000);
    const note = { id: this.id('cnote'), kind: 'note', bindingId: this.bindings[client].bindingId, client, attemptId, at: this.iso(), chars: text.length, sha256: sha(text) };
    this.notes.push(note);
    this.event('connector.note_added', { noteId: note.id, kind: 'note', bindingId: note.bindingId, client, attemptId, sha256: note.sha256, chars: note.chars });
    return note;
  }
  // The writer is fenced: the builder epoch moves on, and an attempt nothing settles yet ends failed.
  fence(at, kind, by, { retire = false, settle = true } = {}) {
    this.tick(1000);
    this.epoch += 1;
    const saved = at.connector ? at.connector.savedHash ?? at.connector.startHash : null;
    this.event('connector.writer_fenced', { attemptId: at.id, kind, by, epoch: this.epoch, hash: saved,
      retiredSessionSha256: retire && at.connector ? at.connector.sessionSha256 : null });
    if (settle && !at.connector?.finishRequestedAt) Object.assign(at, { state: 'failed', settledAt: this.iso(), error: { kind: 'connector_stopped' } });
    else at.state = 'fenced';
    return this;
  }
  stop(at, reason = 'usage_limit', detail = null) {
    this.tick(MINUTE);
    const checkedAt = this.checked();
    const noteId = detail === null ? null : this.id('cnote');
    this.event('connector.stop_reported', { attemptId: at.id, reason, detailNoteId: noteId, checkedAt });
    if (detail !== null) {
      const note = { id: noteId, kind: 'stop_detail', bindingId: this.bindings.codex.bindingId, client: 'codex', attemptId: at.id, at: this.iso(),
        chars: detail.length, sha256: sha(detail) };
      this.notes.push(note);
      this.event('connector.note_added', { noteId, kind: 'stop_detail', bindingId: note.bindingId, client: 'codex', attemptId: at.id, sha256: note.sha256, chars: note.chars });
    }
    at.connector.stop = { reason, by: 'connector', at: checkedAt, detailNoteId: noteId };
    return this.fence(at, 'stop_reported', 'connector');
  }
  finish(at) {
    this.tick(MINUTE);
    const checkedAt = this.checked();
    const hash = at.connector.savedHash ?? at.connector.startHash;
    this.event('connector.finish_requested', { attemptId: at.id, hash, saves: at.connector.saves, checkedAt });
    Object.assign(at.connector, { finishRequestedAt: checkedAt, finishHash: hash });
    const content = canonical(this.working);
    const ctxt = at.packet.continuation;
    at.output = canonical({ ack: at.ackToken, candidate: content, notes: CONNECTOR_OUTPUT_NOTES, claims: [],
      ...(ctxt ? { contextUse: { priorAttemptId: ctxt.priorAttemptId, baselineDigest: ctxt.baselineDigest, requirementRevision: 1 } } : {}) });
    return content;
  }
  // The settle of a finished step (design 3.6): the engine's own path from #onReply.
  settled(at, ending, run = PASSED) {
    const content = JSON.parse(at.output).candidate;
    this.tick(2000);
    if (ending === 'late') {
      Object.assign(at, { state: 'late', settledAt: this.iso(), lateReason: 'job stopped' });
      this.event('attempt.late', { attemptId: at.id, reason: 'job stopped', costState: 'terminal_usage_unobserved', applied: false });
      return null;
    }
    if (ending === 'invalid') {
      at.state = 'invalid_output';
      this.event('job.paused', { reason: 'project_context_mismatch', detail: 'Saved worker packet differs from its issued digest.' });
      return null;
    }
    Object.assign(at, { state: 'executed', settledAt: this.iso() });
    const prev = this.candidates.at(-1);
    if (content === APPROVED) {
      this.event('candidate.identical_approved', { attemptId: at.id, hash: sha(APPROVED) });
      return null;
    }
    if (prev && prev.content === content) {
      this.failedApproaches.push({ id: this.id('fail'), at: this.iso(), attempted: 'new version from Codex in your own app', failure: 'identical to the current version', label: 'FACT', source: 'attempt ' + at.id });
      const red = this.checkRuns.findLast(x => x.candidateHash === prev.hash)?.status === 'failed';
      if (red) this.event('candidate.identical_red', { version: prev.version, hash: prev.hash, attemptId: at.id });
      return null;
    }
    return this.version(at, content, run);
  }
  version(at, content, run) {
    const c = { version: this.candidates.length + 1, hash: sha(content), content, notes: CONNECTOR_OUTPUT_NOTES, claims: [], authorPrincipal: at.principalId,
      authorModelKnown: at.connectionId !== CODEX, authorWeights: null, authorLabel: at.connectionLabel, connectionId: at.connectionId, attemptId: at.id,
      derivedFrom: null, createdAt: this.iso(), acceptedAt: null };
    this.candidates.push(c);
    const checkRun = { id: this.id('run'), candidateHash: c.hash, version: c.version, definitionDigest: sha('checks'), status: run.status, results: run.results,
      at: this.iso(), by: 'spiralmesh-server', label: 'MEASURED', evidenceDigest: sha('evidence ' + c.version) };
    this.checkRuns.push(checkRun);
    this.event('candidate.added', { version: c.version, hash: c.hash, author: c.authorPrincipal, checkRun: run.status, checkRunId: checkRun.id, evidenceDigest: checkRun.evidenceDigest });
    return c;
  }

  // ---------- the API workers ----------
  apiCall(connectionId, action, { candidate = null, run = null, reply = null } = {}) {
    const review = action === 'review';
    const binding = review ? sha('review binding ' + candidate.version) : null;
    const at = this.attempt(connectionId, action, { candidate, ...(review ? { review: binding } : {}) });
    const draft = at.packet.continuation?.unfinishedDraft;
    const snapshot = candidate ? { content: candidate.content, hash: candidate.hash } : draft ? { content: draft.content, hash: draft.hash } : { content: APPROVED, hash: sha(APPROVED) };
    at.cloudInputs = screenedCloudInputs({ role: review ? 'reviewer' : 'replacement', request: REQUEST, examples: EXAMPLES, requirementRevision: 1, snapshot,
      project: PROJECT, run, findings: [], reviewBinding: binding }).inputs;
    const request = cloudRequest(at.cloudInputs);
    at.cloudRequest = { format: CLOUD_INPUTS, role: at.cloudInputs.role, inputsDigest: dig(at.cloudInputs), requestDigest: requestDigest(request),
      snapshotSha256: snapshot.hash, requirementRevision: 1 };
    at.promptBytes = promptTokenBound(request);
    this.tick(1000);
    this.event('attempt.queued', { attemptId: at.id, role: at.role, action, connectionId, epoch: at.epoch, operationId: at.operationId,
      packetHash: at.packetHash, reservedMicros: 100_000, inputsDigest: at.cloudRequest.inputsDigest, requestDigest: at.cloudRequest.requestDigest });
    this.event('attempt.dispatch_intent', { attemptId: at.id, connectionId, epoch: at.epoch });
    this.event('attempt.sent', { attemptId: at.id, connectionId });
    this.tick(5000);
    const model = review ? OPUS : SOL;
    Object.assign(at, { state: 'executed', settledAt: this.iso(), model, modelAdmission: { approved: model, reported: model, basis: 'exact' },
      output: JSON.stringify(reply ?? { ack: at.ackToken }) });
    return at;
  }
  reviewOf(candidate, { counts = true, verdict = 'pass' } = {}) {
    const run = this.checkRuns.findLast(x => x.candidateHash === candidate.hash);
    const at = this.apiCall(REVIEWER, 'review', { candidate, run: { status: run.status, results: run.results, executions: [{ stdout: '' }] } });
    const review = { id: this.id('review'), version: candidate.version, candidateHash: candidate.hash, attemptId: at.id, verdict, statedVerdict: verdict,
      countsAsIndependent: counts, reviewerPrincipal: at.principalId, authorPrincipal: candidate.authorPrincipal, findingIds: [] };
    this.reviews.push(review);
    this.event('review.recorded', { reviewId: review.id, version: candidate.version, hash: candidate.hash, verdict, reviewer: at.principalId, findings: 0 });
    return review;
  }

  // ---------- the receipt ----------
  receipt() {
    // As #makeReceipt lists them: the connections of the roles, the attempts and the hand-offs.
    const used = new Set([this.policy.primary, REVIEWER, ...this.attempts.map(a => a.connectionId), ...this.handoffs.flatMap(h => [h.from, h.to])]);
    const r = { format: 'spiralmesh.receipt.v1', job: { id: JOB, rootId: JOB, parentId: null, projectId: 'static-project-repair' },
      recoveryTrial: structuredClone(this.policy), grants: structuredClone(this.grants), connections: structuredClone(this.connections.filter(c => used.has(c.id))),
      candidates: structuredClone(this.candidates), checkRuns: structuredClone(this.checkRuns), reviews: structuredClone(this.reviews),
      handoffs: structuredClone(this.handoffs), attempts: structuredClone(this.attempts), failedApproaches: structuredClone(this.failedApproaches),
      costs: { spentUsd: '0.0100', heldUsd: '0.0000', unknownUsd: '0.0000', limitUsd: (Math.round(this.policy.maxApiUsd * 1e6) / 1e6).toFixed(4),
        calls: this.attempts.length, repairRounds: this.repairRounds, overruns: [] },
      events: structuredClone(this.events), connectorNotes: structuredClone(this.notes) };
    r.trialUsage = expectedUsage(r);
    return r;
  }
}

// The usage a receipt must carry, counted here the long way (design 3.8), so the rule is not checked against itself.
function expectedUsage(r) {
  const p = r.recoveryTrial;
  const api = p.backupLane === 'openai_api' ? p.backup : p.apiAlternate;
  let apiCalls = 0, reviewerCalls = 0, steps = 0, taken = 0;
  for (const e of r.events) {
    if (e.type !== 'attempt.dispatch_intent') continue;
    if (e.data.connectionId === p.reviewer) { apiCalls += 1; reviewerCalls += 1; } else if (api && e.data.connectionId === api) apiCalls += 1;
  }
  for (const a of r.attempts) {
    if (a.connectionId !== p.codex) continue;
    steps += 1;
    if (r.events.some(e => e.type === 'connector.step_taken' && e.data.attemptId === a.id)) taken += 1;
  }
  return { nativeLaunchIntents: r.events.filter(e => e.type === 'trial.native_launch_intent').length, codexSteps: steps, codexStepsTaken: taken,
    apiCalls, replacementCalls: apiCalls - reviewerCalls, reviewerCalls, remainingApiCalls: p.maxApiCalls - apiCalls, remainingCodexSteps: p.maxCodexSteps - steps };
}

const recordOf = r => r.events.findLast(e => e.type === 'job.created' || e.type === 'job.draft_revised')?.data?.recoveryTrial;
const check = r => connectorReceiptChecks(r, recordOf(r), [], ctx);
const at = id => r => r.attempts.find(a => a.id === id);
const connOf = (r, id) => r.connections.find(c => c.id === id);
const eventOf = (r, type, attemptId, n = 0) => r.events.filter(e => e.type === type && (attemptId === undefined || e.data.attemptId === attemptId))[n];
async function verified(r, what) {
  const result = await check(r);
  assert.deepEqual(result, { ok: true }, what + ': ' + JSON.stringify(result));
}
async function refused(base, reason, change, what) {
  const r = structuredClone(base);
  await change(r);
  const result = await check(r);
  assert.deepEqual(result, { ok: false, reason, trusted: false }, what);
}

// ---------- the stories ----------

// The base fixture (design 7.5, the blocker of review B): Codex first with the OpenAI API backup. Codex takes the step
// (after a lost reply, a re-take by the same session), saves both editable files and checks in, leaves a note, then reports a
// usage limit with a stop detail; the API backup continues from exactly its last save; the version passes its checks and the
// Anthropic reviewer's review counts; the person accepts.
function apiAfterCodex() {
  const s = new Story().consent();
  const step = s.codexStep();
  s.take(step).take(step, { retake: true });
  s.save(step, 'lib/sum.js', HALF).save(step, 'index.js', "module.exports=require('./lib/sum.js'); // sum\n").checkpoint(step);
  s.note('codex', 'The subtraction in lib/sum.js is the bug; the test expects addition.');
  s.stop(step, 'usage_limit', 'My plan reached its usage limit.');
  s.handOff(API, 'automatic after a connector stop', step);
  const api = s.apiCall(API, 'build', { reply: { ack: 'x' } });
  const files = JSON.parse(s.progress.content);
  const v1 = s.version(api, editable({ ...files, 'lib/sum.js': FIXED }), PASSED);
  s.reviewOf(v1);
  return { s, step, api, v1, r: s.receipt() };
}

// Codex first with the API backup: Codex takes, saves and finishes; its version passes and the review counts (ending a).
function codexFinishes({ reportedModel = 'gpt-6.2-codex', client } = {}) {
  const s = new Story().consent();
  const step = s.codexStep();
  s.take(step, { reportedModel, ...(client !== undefined ? { client } : {}) }).save(step, 'lib/sum.js', FIXED);
  s.finish(step);
  const v1 = s.settled(step, 'added');
  s.reviewOf(v1);
  return { s, step, v1, r: s.receipt() };
}

// Codex first alone: one step that saves nothing and finishes on the approved files (ending b).
function approvedReturned() {
  const s = new Story({ backup: 'none', apiCalls: 2 }).consent();
  const step = s.codexStep();
  s.take(step).finish(step);
  s.settled(step, 'restored');
  return { s, step, r: s.receipt() };
}

// Codex first alone: step 1 finishes a version whose checks fail; the repair round goes to Codex again; step 2 takes the fix
// and finishes on the same bytes (ending c, identical red), or, when the version was green and a review failed, the same
// bytes are an identical resubmission (ending d).
function resubmitted(red) {
  const s = new Story({ backup: 'none', apiCalls: 2 }).consent();
  const one = s.codexStep();
  s.take(one).save(one, 'lib/sum.js', red ? HALF : FIXED).finish(one);
  const v1 = s.settled(one, 'added', red ? FAILED : PASSED);
  if (!red) s.reviewOf(v1, { counts: true, verdict: 'fail' });
  s.repairRounds = 1;
  s.event('repair.round', { round: 1, of: 1, rootId: JOB, after: red ? 'protected_checks_failed' : 'review_failed', version: 1 });
  const two = s.codexStep('fix', { candidate: v1 });
  s.take(two, { session: S2 }).finish(two);
  s.settled(two, 'resubmitted');
  return { s, one, two, v1, r: s.receipt() };
}

// Codex finishes, then the person's Stop overtakes the settle: the step is fenced and the settle records it late (ending e);
// or the settle finds the context changed and holds the job (ending f).
function overtaken(kind) {
  const s = new Story().consent();
  const step = s.codexStep();
  s.take(step).save(step, 'lib/sum.js', FIXED).finish(step);
  if (kind === 'late') {
    s.fence(step, 'job_stopped', 'owner', { settle: false });
    s.event('job.stopped', { by: 'owner', reason: 'stopped by the person' });
  }
  s.settled(step, kind);
  return { s, step, r: s.receipt() };
}

// Design 7.1 case 4, the multi-hop draft: Codex first, no backup, the API as the alternate. Step 1 saves one file and reports
// a usage limit; Codex again continues from that save; step 2 is taken by a new session and saves nothing; the person
// presses Let the API backup continue instead; the API continues from step 1's last save.
function multiHop() {
  const s = new Story({ backup: 'none', alternate: true }).consent();
  const one = s.codexStep();
  s.take(one).save(one, 'lib/sum.js', HALF).stop(one, 'usage_limit');
  s.handOff(CODEX, 'Codex again after a connector stop', one);
  const two = s.codexStep();
  s.take(two, { session: S2 });
  s.fence(two, 'api_instead', 'owner');
  s.handOff(API, 'the person chose the API backup', two);
  const api = s.apiCall(API, 'build');
  const v1 = s.version(api, editable({ ...JSON.parse(s.progress.content), 'lib/sum.js': FIXED }), PASSED);
  s.reviewOf(v1);
  return { s, one, two, api, v1, r: s.receipt() };
}

// "I will continue in a new Codex window": the person retires step 1's session; Codex again continues from its saves in a
// new session, finishes, and the review counts.
function newWindow() {
  const s = new Story({ backup: 'none', apiCalls: 2 }).consent();
  const one = s.codexStep();
  s.take(one).save(one, 'lib/sum.js', HALF);
  s.fence(one, 'new_window', 'owner', { retire: true });
  s.handOff(CODEX, 'Codex again in a new window', one);
  const two = s.codexStep();
  s.take(two, { session: S2 }).save(two, 'lib/sum.js', FIXED).finish(two);
  const v1 = s.settled(two, 'added');
  s.reviewOf(v1);
  return { s, one, two, v1, r: s.receipt() };
}

// Claude Code first, Codex as the backup, the API as the alternate and Claude Code in the person's own app as a reader: the
// managed Claude Code launch saves a file and is stopped with its files captured; Codex continues from the capture, saves
// and finishes; the review counts. The reader leaves a note.
function claudeFirst() {
  const s = new Story({ first: 'claude_code', backup: 'codex', alternate: true, reader: true, controlledInterruption: true }).consent();
  const primary = s.attempt(CLAUDE, 'build');
  s.tick(1000);
  s.event('attempt.sent', { attemptId: primary.id, role: 'builder', action: 'build', connectionId: CLAUDE, epoch: 0, operationId: primary.operationId,
    packetHash: primary.packetHash, reservedMicros: 0 });
  s.event('trial.native_launch_intent', { attemptId: primary.id });
  const captured = editable({ ...PROJECT.files, 'lib/sum.js': HALF });
  s.tick(MINUTE);
  s.epoch += 1;
  s.event('terminal.writer_fenced', { attemptId: primary.id, kind: 'worker_lost', source: 'controlled_worker_interruption', by: 'system' });
  s.event('terminal.files_captured', { attemptId: primary.id, status: 'captured', hash: sha(captured), treeDigest: sha('tree') });
  Object.assign(primary, { state: 'failed', settledAt: s.iso() });
  s.progress = { attemptId: primary.id, requirementRevision: 1, path: '@editable-files', hash: sha(captured), content: captured };
  s.note('claude', 'Reader: the capture keeps the subtraction; the examples need addition.');
  s.handOff(CODEX, 'cross-company continuation after a controlled interruption', primary);
  const step = s.codexStep();
  s.take(step).save(step, 'lib/sum.js', FIXED).finish(step);
  const v1 = s.settled(step, 'added');
  s.reviewOf(v1);
  return { s, primary, step, v1, r: s.receipt() };
}

const STORIES = { apiAfterCodex, codexFinishes, approvedReturned, identicalRed: () => resubmitted(true), identicalGreen: () => resubmitted(false),
  stopOvertakesFinish: () => overtaken('late'), invalidOutput: () => overtaken('invalid'), multiHop, newWindow, claudeFirst };

// ---------- tests ----------

test('every story verifies: the base fixture, each valid ending, the multi-hop draft, a new window and a Claude Code first card', async () => {
  for (const [name, story] of Object.entries(STORIES)) {
    const { r } = story();
    await verified(r, name);
    assert.deepEqual(connectorUsageOf(r), expectedUsage(r), name + ': usage');
    assert.equal(connectorDataIn(r), true, name);
  }
  const { r } = apiAfterCodex();
  assert.deepEqual(r.trialUsage, { nativeLaunchIntents: 0, codexSteps: 1, codexStepsTaken: 1, apiCalls: 2, replacementCalls: 1, reviewerCalls: 1,
    remainingApiCalls: 4, remainingCodexSteps: 2 });
  // The finishes end as the design lists: a version, the approved files, identical red, identical green, late, invalid.
  const endings = {
    codexFinishes: r => r.candidates.length === 1 && r.candidates[0].attemptId === r.attempts[0].id,
    approvedReturned: r => r.events.some(e => e.type === 'candidate.identical_approved') && !r.candidates.length,
    identicalRed: r => r.events.some(e => e.type === 'candidate.identical_red') && r.candidates.length === 1,
    identicalGreen: r => r.failedApproaches.length === 1 && !r.events.some(e => e.type === 'candidate.identical_red'),
    stopOvertakesFinish: r => r.events.some(e => e.type === 'attempt.late') && !r.candidates.length,
    invalidOutput: r => r.attempts[0].state === 'invalid_output' && !r.candidates.length,
  };
  for (const [name, holds] of Object.entries(endings)) assert.ok(holds(STORIES[name]().r), name);
});

test('CONNECTOR_CARD: the policy, rows, constants, ranges, usage, caps, costs, workers in their roles and lanes', async () => {
  const { r, step, api } = apiAfterCodex();
  const policy = (change) => r2 => { change(r2.recoveryTrial); change(r2.events[0].data.recoveryTrial); };
  for (const [what, change] of [
    ['the policy differs from the job.created record', r2 => { r2.events[0].data.recoveryTrial.maxApiUsd = 3; }],
    ['an unknown policy field', policy(p => { p.builderProfileDigest = sha('x'); })],
    ['primarySignIn on a Codex first card', policy(p => { p.primarySignIn = claudeSignInRule; })],
    ['the fourth row: Claude Code first with the API backup', policy(p => Object.assign(p, { firstLane: 'claude_code', primary: CLAUDE,
      primaryProvider: claudeProvider, primaryModel: claudeModel, primarySignIn: claudeSignInRule, maxNativeAttempts: 1 }))],
    ['an alternate beside the API backup', policy(p => { p.apiAlternate = 'conn-other'; })],
    ['a primary model on a Codex first card', policy(p => { p.primaryModel = 'gpt-6.2-codex'; })],
    ['a Codex first card that allows a Claude Code launch', policy(p => { p.maxNativeAttempts = 1; })],
    ['another reviewer model', policy(p => { p.reviewerModel = 'claude-sonnet-5-5'; })],
    ['no replacement model with an API builder', policy(p => { p.replacementModel = null; })],
    // Consistent forgers: the card's numbers changed together with the grant's caps, the usage and the costs they set, so only
    // the card's own range refuses them.
    ['seven Codex steps', r2 => { policy(p => { p.maxCodexSteps = 7; })(r2); r2.grants[0].caps.maxCalls = 13; r2.trialUsage.remainingCodexSteps = 6; }],
    ['zero Codex steps (the fourth row is not offered)', policy(p => { p.maxCodexSteps = 0; })],
    ['three API calls with an API builder', r2 => { policy(p => { p.maxApiCalls = 3; })(r2); r2.grants[0].caps.maxCalls = 6; r2.trialUsage.remainingApiCalls = 1; }],
    ['$51', r2 => { policy(p => { p.maxApiUsd = 51; })(r2); r2.grants[0].caps.maxCostMicros = 51e6; r2.costs.limitUsd = '51.0000'; }],
    ['two repair rounds', policy(p => { p.maxRepairRounds = 2; })],
    ['a 30 minute window', policy(p => { p.deadlineMinutes = 30; })],
    ['a 25 minute lease', policy(p => { p.leaseMinutes = 25; })],
    ['shared inputs that add the notes', policy(p => { p.sharedInputs.codex.push('notes'); })],
    ['a reader other than Claude Code', policy(p => { p.readers = ['codex']; })],
    ['the trial usage changed', r2 => { r2.trialUsage.apiCalls = 1; }],
    ['steps over the cap', r2 => { r2.trialUsage.codexSteps = 4; r2.trialUsage.remainingCodexSteps = -1;
      for (let i = 0; i < 3; i++) r2.attempts.push({ ...structuredClone(r2.attempts[0]), id: 'att-extra-' + i, connector: null, state: 'failed' }); }],
    ['two repair rounds used', r2 => { r2.costs.repairRounds = 2; }],
    ['a dollar cap other than the card', r2 => { r2.costs.limitUsd = '5.0000'; }],
    ['a grant with more calls', r2 => { r2.grants[0].caps.maxCalls = 12; }],
    ['a grant with more minutes', r2 => { r2.grants[0].caps.maxMinutes = 480; }],
    ['a review by the API worker', r2 => { Object.assign(at(r2.attempts.find(a => a.action === 'review').id)(r2), { connectionId: API, company: 'openai' }); }],
    ['a build by the reviewer', r2 => { at(api.id)(r2).connectionId = REVIEWER; }],
    ['an attempt without its company', r2 => { delete at(step.id)(r2).company; }],
    ['a company taken from the reported model', r2 => { at(step.id)(r2).company = 'anthropic'; }],
    ['a Codex connection with another company', r2 => { connOf(r2, CODEX).connector.company = 'anthropic'; }],
    ['a Codex connection whose model counts as known', r2 => { connOf(r2, CODEX).modelKnown = true; }],
    ['a reviewer connection that is no Anthropic API connection', r2 => { connOf(r2, REVIEWER).kind = 'openai_compat'; }],
    ['an extra connection on the card', r2 => { r2.connections.push({ id: 'conn-x', kind: 'manual', label: 'x', model: 'x', principalId: 'x' }); }],
    ['a native launch record on a Codex first card', r2 => { r2.events.push({ ...r2.events.at(-1), seq: r2.events.length + 1, type: 'trial.native_launch_intent',
      data: { attemptId: step.id } }); r2.trialUsage.nativeLaunchIntents = 1; }],
  ]) await refused(r, 'CONNECTOR_CARD', change, what);
  // On a Claude Code first card the one launch belongs to the managed primary, never to a Codex step.
  const claude = claudeFirst();
  await refused(claude.r, 'CONNECTOR_CARD', r2 => { r2.events.find(e => e.type === 'trial.native_launch_intent').data.attemptId = claude.step.id; },
    'a launch record naming a Codex step');
  // The trial block's later attempts of the managed primary are refused here too.
  assert.deepEqual(await connectorReceiptChecks(r, recordOf(r), [r.attempts[0]], ctx), { ok: false, reason: 'CONNECTOR_CARD', trusted: false });
  // nativePrimaryOf names no managed primary on a Codex first card, so the trial block counts none of Codex's attempts.
  assert.equal(nativePrimaryOf(r.recoveryTrial), null);
});

test('the API alternate works only after the person hands the step over', async () => {
  const { r, api } = multiHop();
  await verified(r, 'multi-hop');
  await refused(r, 'CONNECTOR_CARD', r2 => { const fence = r2.events.find(e => e.type === 'connector.writer_fenced' && e.data.kind === 'api_instead');
    fence.data.kind = 'person_stopped'; }, 'an alternate with no hand-off by the person');
  assert.equal(r.attempts.find(a => a.id === api.id).company, 'openai');
});

test('CONNECTOR_BINDING: ids, clients, scopes, grants, expiry, the one job code, revocations, and the binding each step and note names', async () => {
  const { r, step } = apiAfterCodex();
  const created = r2 => r2.events.find(e => e.type === 'connector.binding_created');
  for (const [what, change] of [
    ['an unknown binding on a step', r2 => { eventOf(r2, 'connector.step_taken', step.id).data.bindingId = 'cbind-unknown'; at(step.id)(r2).connector.bindingId = 'cbind-unknown'; }],
    ['an unknown binding on a note', r2 => { r2.events.find(e => e.type === 'connector.note_added').data.bindingId = 'cbind-unknown'; }],
    ['a step under a grant other than its binding\'s', r2 => { eventOf(r2, 'connector.step_taken', step.id).data.grantId = 'grant-2'; }],
    ['a binding record in the receipt', r2 => { r2.connectorBindings = []; }],
    ['retired sessions in the receipt', r2 => { r2.connectorRetiredSessions = []; }],
    ['a Claude Code binding with build scope (gate 1)', r2 => { Object.assign(created(r2).data, { client: 'claude', scopes: ['read', 'note', 'build'] }); }],
    ['a Codex binding without build scope', r2 => { created(r2).data.scopes = ['read', 'note']; }],
    ['a Codex binding with a scope no consent gives', r2 => { created(r2).data.scopes = ['read', 'note', 'build', 'approve']; }],
    ['a reader binding on a card with no reader', r2 => { const e = structuredClone(created(r2)); Object.assign(e.data, { bindingId: 'cbind-r', client: 'claude',
      scopes: ['read', 'note'] }); r2.events.splice(2, 0, e); r2.events.forEach((x, i) => { x.seq = i + 1; }); }],
    ['two bindings with one id', r2 => { const e = structuredClone(created(r2)); r2.events.splice(2, 0, e); r2.events.forEach((x, i) => { x.seq = i + 1; }); }],
    ['a binding under an unknown grant', r2 => { created(r2).data.grantId = 'grant-9'; }],
    ['a binding that outlives the deadline', r2 => { created(r2).data.expiresAt = new Date(Date.parse(created(r2).data.expiresAt) + MINUTE).toISOString(); }],
    ['another job code', r2 => { created(r2).data.jobCode = 'ABCDEF'; }],
    ['a job code of the wrong length', r2 => { created(r2).data.jobCode = jobCode(JOB, c => c.length < 7).slice(0, 7); }],
    ['a token hash in a binding event', r2 => { created(r2).data.tokenSha256 = sha('ticket'); }],
    ['a revocation with no reason', r2 => { r2.events.push({ ...structuredClone(r2.events.at(-1)), seq: r2.events.length + 1, type: 'connector.binding_revoked',
      data: { bindingId: 'cbind-codex', why: 'because' } }); }],
    ['a step after its binding was revoked', r2 => { const e = structuredClone(created(r2)); Object.assign(e, { type: 'connector.binding_revoked',
      data: { bindingId: 'cbind-codex', why: 'person' } }); r2.events.splice(created(r2).seq, 0, e); r2.events.forEach((x, i) => { x.seq = i + 1; }); }],
    ['a refusal naming an unknown tool', r2 => { r2.events.push({ ...structuredClone(r2.events.at(-1)), seq: r2.events.length + 1, type: 'connector.refused',
      data: { bindingId: 'cbind-codex', attemptId: step.id, tool: 'spiralmesh_approve', code: 'LEASE_FENCED' } }); }],
  ]) await refused(r, 'CONNECTOR_BINDING', change, what);
  // A refusal is recorded once per binding, attempt and code.
  const refusal = { bindingId: 'cbind-codex', attemptId: step.id, tool: 'spiralmesh_save_file', code: 'LEASE_FENCED' };
  const once = structuredClone(r);
  once.events.push({ ...structuredClone(once.events.at(-1)), seq: once.events.length + 1, type: 'connector.refused', data: refusal });
  await verified(once, 'one refusal');
  await refused(once, 'CONNECTOR_BINDING', r2 => { r2.events.push({ ...structuredClone(r2.events.at(-1)), seq: r2.events.length + 1, type: 'connector.refused',
    data: { ...refusal, tool: 'spiralmesh_checkpoint' } }); }, 'a second refusal with the same code');
});

test('CONNECTOR_STEP: after its dispatch, with its epoch, grant and start bytes; re-takes by the same session; no retired session', async () => {
  const { r, step } = apiAfterCodex();
  const take = (r2, n = 0) => eventOf(r2, 'connector.step_taken', step.id, n);
  for (const [what, change] of [
    ['a step_taken with a stale epoch', r2 => { take(r2).data.epoch = 1; take(r2, 1).data.epoch = 1; at(step.id)(r2).connector.epoch = 1; }],
    ['an attempt bound to another grant than its steps', r2 => { at(step.id)(r2).terminalGrantId = 'grant-2'; }],
    ['a start other than the packet\'s', r2 => { take(r2).data.startHash = sha('other'); take(r2, 1).data.startHash = sha('other');
      at(step.id)(r2).connector.startHash = sha('other'); }],
    ['a first take marked as a re-take', r2 => { take(r2).data.retake = true; }],
    ['a re-take by another session', r2 => { take(r2, 1).data.sessionSha256 = S2; at(step.id)(r2).connector.sessionSha256 = S2; }],
    ['a re-take with the same lease number', r2 => { take(r2, 1).data.leaseNo = 1; at(step.id)(r2).connector.leaseNo = 1; }],
    ['a save between two takes', r2 => { const save = eventOf(r2, 'connector.file_saved', step.id); const second = take(r2, 1);
      [save.seq, second.seq] = [second.seq, save.seq]; r2.events.sort((a, b) => a.seq - b.seq); }],
    ['a step before its dispatch', r2 => { const sent = eventOf(r2, 'attempt.sent', step.id); sent.seq = take(r2, 1).seq + 0.5; r2.events.sort((a, b) => a.seq - b.seq); }],
    ['a reported model with a control character', r2 => { take(r2).data.reportedModel = 'gpt\u0007'; }],
    ['a client name with an e-mail address', r2 => { take(r2).data.client.name = ['codex', 'example.test'].join('@'); }],
    ['the lease hash in the attempt', r2 => { at(step.id)(r2).connector.leaseSha256 = sha('lease'); }],
    ['an attempt record that names another session', r2 => { at(step.id)(r2).connector.sessionSha256 = S2; }],
    ['an attempt record with another save count', r2 => { at(step.id)(r2).connector.saves = 1; }],
    ['a connector field on an API attempt', r2 => { r2.attempts.find(a => a.connectionId === API).lane = 'connector'; }],
    ['a Codex attempt not marked as a connector attempt', r2 => { delete at(step.id)(r2).lane; }],
  ]) await refused(r, 'CONNECTOR_STEP', change, what);
  // A step taken by a session the person retired for this job (design 3.7).
  const w = newWindow();
  await verified(w.r, 'new window');
  await refused(w.r, 'CONNECTOR_STEP', r2 => { eventOf(r2, 'connector.step_taken', w.two.id).data.sessionSha256 = S1;
    at(w.two.id)(r2).connector.sessionSha256 = S1; }, 'a step_taken from a retired session');
});

test('CONNECTOR_WRITE: numbered saves of editable paths, every write inside its lease and the deadline, renewals, and no write after the fence', async () => {
  const { r, step } = apiAfterCodex();
  const late = (r2, type, ms) => { const e = eventOf(r2, type, step.id); e.data.checkedAt = new Date(Date.parse(e.data.checkedAt) + ms).toISOString(); e.at = e.data.checkedAt; };
  for (const [what, change] of [
    ['a save after the fence', r2 => { const fence = r2.events.find(e => e.type === 'connector.writer_fenced');
      const save = structuredClone(eventOf(r2, 'connector.file_saved', step.id, 1));
      Object.assign(save, { seq: fence.seq + 0.5 }); save.data.saveNo = 3; r2.events.push(save); r2.events.sort((a, b) => a.seq - b.seq);
      at(step.id)(r2).connector.saves = 3; }],
    ['a save whose checkedAt passes the previous renewal\'s expiry', r2 => { late(r2, 'connector.file_saved', 25 * MINUTE); }],
    ['a renewing checkpoint less than 2 minutes after the previous renewal', r2 => {
      const cp = eventOf(r2, 'connector.checkpoint', step.id), checked = Date.parse(eventOf(r2, 'connector.file_saved', step.id, 1).data.checkedAt) + MINUTE;
      Object.assign(cp.data, { checkedAt: new Date(checked).toISOString(), expiresAt: new Date(checked + 20 * MINUTE).toISOString() }); }],
    ['a step deadline later than the grant\'s expiry', r2 => { const later = new Date(Date.parse(r2.grants[0].expiresAt) + MINUTE).toISOString();
      for (const e of r2.events) if (e.type === 'connector.step_taken') e.data.deadline = later; at(step.id)(r2).connector.deadline = later; }],
    ['a renewal past 20 minutes', r2 => { const e = eventOf(r2, 'connector.file_saved', step.id); e.data.expiresAt = new Date(Date.parse(e.data.checkedAt) + 21 * MINUTE).toISOString(); }],
    ['a checkedAt after the event was stamped', r2 => { const e = eventOf(r2, 'connector.checkpoint', step.id); e.at = new Date(Date.parse(e.data.checkedAt) - 1).toISOString(); }],
    ['saves numbered out of order', r2 => { eventOf(r2, 'connector.file_saved', step.id, 1).data.saveNo = 3; }],
    ['a save of a protected test', r2 => { eventOf(r2, 'connector.file_saved', step.id).data.path = 'test/index.js'; }],
    ['a save under another requirement revision', r2 => { eventOf(r2, 'connector.file_saved', step.id).data.requirementRevision = 2; }],
    ['a fence that names another fingerprint', r2 => { r2.events.find(e => e.type === 'connector.writer_fenced').data.hash = sha('x'); }],
    ['a fence that retires the session on a reported stop', r2 => { r2.events.find(e => e.type === 'connector.writer_fenced').data.retiredSessionSha256 = S1; }],
    ['a fence that does not move the epoch', r2 => { r2.events.find(e => e.type === 'connector.writer_fenced').data.epoch = 0; }],
    ['a reported stop without its fence', r2 => { r2.events.find(e => e.type === 'connector.writer_fenced').data.kind = 'person_stopped'; }],
    ['a failed connector attempt with no fence', r2 => { const i = r2.events.findIndex(e => e.type === 'connector.writer_fenced');
      r2.events.splice(i, 1); r2.events.forEach((x, n) => { x.seq = n + 1; }); }],
    ['a checkpoint that names another fingerprint', r2 => { eventOf(r2, 'connector.checkpoint', step.id).data.hash = sha('x'); }],
  ]) await refused(r, 'CONNECTOR_WRITE', change, what);
  // A step that ended with no stop of its own (the person's new window) still needs its fence.
  const w = newWindow();
  await refused(w.r, 'CONNECTOR_WRITE', r2 => { const i = r2.events.findIndex(e => e.type === 'connector.writer_fenced' && e.data.attemptId === w.one.id);
    r2.events.splice(i, 1); r2.events.forEach((x, n) => { x.seq = n + 1; }); }, 'a failed connector attempt with no fence and no stop');
});

test('CONNECTOR_FINISH: one finish on the saved fingerprint, the reply composed from it, and exactly one ending', async () => {
  const { r, step } = codexFinishes();
  const finish = r2 => eventOf(r2, 'connector.finish_requested', step.id);
  for (const [what, change] of [
    ['a finish hash different from the last save', r2 => { finish(r2).data.hash = sha('other'); at(step.id)(r2).connector.finishHash = sha('other'); }],
    ['a candidate hash different from the finish', r2 => { const c = r2.candidates[0]; c.content = editable({ ...PROJECT.files, 'lib/sum.js': 'x\n' }); c.hash = sha(c.content);
      eventOf(r2, 'candidate.added').data.hash = c.hash; for (const rv of r2.reviews) rv.candidateHash = c.hash; }],
    // The two halves of that rule, each on its own: the version's recorded hash, and its bytes in a file Codex never saved.
    ['a version whose hash is not the finish hash', r2 => { const c = r2.candidates[0]; c.hash = sha('other');
      eventOf(r2, 'candidate.added').data.hash = c.hash; for (const rv of r2.reviews) rv.candidateHash = c.hash; }],
    ['a version whose bytes are not the finished reply\'s', r2 => { const c = r2.candidates[0];
      c.content = editable({ ...JSON.parse(c.content), 'index.js': "module.exports=require('./lib/sum.js'); // changed after the finish\n" }); }],
    ['a reply that carries text an AI wrote', r2 => { const o = JSON.parse(at(step.id)(r2).output); o.notes = 'Done, trust me.'; at(step.id)(r2).output = canonical(o); }],
    ['a reply with claims', r2 => { const o = JSON.parse(at(step.id)(r2).output); o.claims = [{ label: 'FACT', text: 'passes' }]; at(step.id)(r2).output = canonical(o); }],
    ['a reply with another ack', r2 => { const o = JSON.parse(at(step.id)(r2).output); o.ack = '0'.repeat(16); at(step.id)(r2).output = canonical(o); }],
    ['two finishes', r2 => { const f = structuredClone(finish(r2)); f.seq += 0.5; r2.events.push(f); r2.events.sort((a, b) => a.seq - b.seq); }],
    ['a version with no finish', r2 => { const i = r2.events.indexOf(finish(r2)); r2.events.splice(i, 1); r2.events.forEach((x, n) => { x.seq = n + 1; });
      Object.assign(at(step.id)(r2).connector, { finishHash: null, finishRequestedAt: null }); }],
    ['two endings: a version and a late record', r2 => { r2.events.push({ ...structuredClone(r2.events.at(-1)), seq: r2.events.length + 1, type: 'attempt.late',
      data: { attemptId: step.id, reason: 'x', costState: 'terminal_usage_unobserved', applied: false } }); }],
    ['a saved file whose bytes differ in the version', r2 => { eventOf(r2, 'connector.file_saved', step.id).data.fileSha256 = sha('x'); }],
    // A consistent forger: a finish, a reply, a version and its review on bytes Codex never saved (another index.js), with
    // every hash recomputed. Only the rule that a finish names the last save refuses it.
    ['a finish of bytes Codex never saved', r2 => { const a = at(step.id)(r2), c = r2.candidates[0];
      const bytes = editable({ ...JSON.parse(c.content), 'index.js': "module.exports=require('./lib/sum.js'); // never saved\n" });
      const o = JSON.parse(a.output); o.candidate = bytes; a.output = canonical(o);
      Object.assign(c, { content: bytes, hash: sha(bytes) }); finish(r2).data.hash = a.connector.finishHash = c.hash;
      eventOf(r2, 'candidate.added').data.hash = c.hash; for (const rv of r2.reviews) rv.candidateHash = c.hash; }],
    // Two endings at once: the version, and a record of an identical resubmission of an earlier version with those bytes.
    ['a version and an identical resubmission record at once', r2 => { r2.candidates.unshift({ ...structuredClone(r2.candidates[0]), attemptId: 'att-earlier' });
      r2.failedApproaches.push({ id: 'fail-x', at: r2.events.at(-1).at, attempted: 'x', failure: 'identical to the current version', label: 'FACT', source: 'attempt ' + step.id }); }],
  ]) await refused(r, 'CONNECTOR_FINISH', change, what);
  // A settled finish needs its ending; a finish not yet settled has none.
  const pending = codexFinishes().r;
  Object.assign(pending.attempts[0], { state: 'sent', settledAt: null });
  pending.candidates = []; pending.reviews = []; pending.checkRuns = [];
  pending.events = pending.events.filter(e => !['candidate.added', 'review.recorded'].includes(e.type) && e.data.attemptId !== pending.attempts[1]?.id);
  pending.events.forEach((x, n) => { x.seq = n + 1; });
  pending.attempts = pending.attempts.slice(0, 1);
  pending.attempts[0].output = null;
  pending.trialUsage = expectedUsage(pending);
  await verified(pending, 'a finish still settling');
  const ended = structuredClone(pending);
  ended.attempts[0].state = 'executed';
  assert.deepEqual(await check(ended), { ok: false, reason: 'CONNECTOR_FINISH', trusted: false }, 'a settled finish with no ending');
});

test('valid endings each verify, and a version is required only for the first', async () => {
  const { r: restored } = approvedReturned();
  assert.equal(restored.candidates.length, 0);
  await verified(restored, 'the approved files returned');
  await refused(restored, 'CONNECTOR_FINISH', r2 => { eventOf(r2, 'candidate.identical_approved').data.hash = sha('x'); }, 'a marker of other bytes');
  const red = resubmitted(true);
  await verified(red.r, 'identical red');
  await refused(red.r, 'CONNECTOR_FINISH', r2 => { eventOf(r2, 'candidate.identical_red').data.hash = sha('x'); }, 'an identical red marker of other bytes');
  const green = resubmitted(false);
  await verified(green.r, 'identical green');
  await refused(green.r, 'CONNECTOR_FINISH', r2 => { r2.failedApproaches = []; }, 'an identical resubmission with no record');
  const late = overtaken('late');
  await verified(late.r, 'a finish overtaken by Stop');
  await refused(late.r, 'CONNECTOR_FINISH', r2 => { r2.events = r2.events.filter(e => e.type !== 'attempt.late'); r2.events.forEach((x, n) => { x.seq = n + 1; }); },
    'a late attempt with no late record');
  const invalid = overtaken('invalid');
  await verified(invalid.r, 'an invalid output held for its context');
  await refused(invalid.r, 'CONNECTOR_FINISH', r2 => { r2.events.find(e => e.type === 'job.paused').data.reason = 'api_budget'; }, 'an invalid output with no context hold');
});

test('CONNECTOR_DRAFT and the API requests: the API continues the draft writer\'s last save before its fence, bound to its approved inputs', async () => {
  const { r, api, step } = apiAfterCodex();
  const apiAt = r2 => at(api.id)(r2);
  // A consistent forger: the API continues other saved bytes, with every digest recomputed. Only the rule that the snapshot
  // is the draft writer's last save before its fence refuses it.
  await refused(r, 'CONNECTOR_DRAFT', r2 => {
    const save = eventOf(r2, 'connector.file_saved', step.id, 1);
    save.data.hash = sha('another save');
    at(step.id)(r2).connector.savedHash = sha('another save');
    for (const e of r2.events) if ((e.type === 'connector.checkpoint' || e.type === 'connector.writer_fenced') && e.data.attemptId === step.id) e.data.hash = sha('another save');
  }, 'an API draft snapshot that is not the draft writer\'s last save');
  for (const [what, change] of [
    // A consistent forger: an input the card does not name, with its digests recomputed.
    ['inputs beyond the approved list', r2 => { const a = apiAt(r2); a.cloudInputs.notes = 'a note'; a.cloudRequest.inputsDigest = dig(a.cloudInputs);
      r2.events.find(e => e.type === 'attempt.queued' && e.data.attemptId === api.id).data.inputsDigest = a.cloudRequest.inputsDigest; }],
    ['a request digest that differs from the queued one', r2 => { r2.events.find(e => e.type === 'attempt.queued' && e.data.attemptId === api.id).data.requestDigest = sha('x'); }],
    ['a snapshot other than the draft', r2 => { const a = apiAt(r2); a.cloudInputs.editableFiles = JSON.parse(APPROVED); a.cloudInputs.snapshotSha256 = sha(APPROVED);
      a.cloudRequest.snapshotSha256 = sha(APPROVED); a.cloudRequest.inputsDigest = dig(a.cloudInputs); a.cloudRequest.requestDigest = requestDigest(cloudRequest(a.cloudInputs));
      a.promptBytes = promptTokenBound(cloudRequest(a.cloudInputs)); Object.assign(r2.events.find(e => e.type === 'attempt.queued' && e.data.attemptId === api.id).data,
        { inputsDigest: a.cloudRequest.inputsDigest, requestDigest: a.cloudRequest.requestDigest }); }],
    ['a reply admitted from another model', r2 => { apiAt(r2).modelAdmission.approved = 'gpt-6.2-mini'; }],
    ['a cloud request on the Codex attempt', r2 => { at(step.id)(r2).cloudRequest = structuredClone(apiAt(r2).cloudRequest); }],
    ['a reserved bound other than the request\'s bytes', r2 => { apiAt(r2).promptBytes += 1; }],
  ]) await refused(r, 'CLOUD_REQUEST', change, what);
  // The multi-hop draft: the API continues step 1's last save though step 2 is the prior attempt.
  const hop = multiHop();
  assert.equal(hop.r.attempts.find(a => a.id === hop.api.id).packet.continuation.priorAttemptId, hop.two.id);
  assert.equal(hop.r.attempts.find(a => a.id === hop.api.id).packet.continuation.unfinishedDraft.attemptId, hop.one.id);
  await verified(hop.r, 'the multi-hop draft');
  await refused(hop.r, 'CONNECTOR_DRAFT', r2 => { r2.events.push({ ...structuredClone(eventOf(r2, 'connector.file_saved', hop.one.id)),
    seq: eventOf(r2, 'connector.writer_fenced', hop.two.id).seq - 0.5, data: { ...eventOf(r2, 'connector.file_saved', hop.one.id).data, attemptId: hop.two.id, saveNo: 1 } });
  r2.events.sort((a, b) => a.seq - b.seq); at(hop.two.id)(r2).connector.saves = 1; at(hop.two.id)(r2).connector.savedHash = eventOf(r2, 'connector.file_saved', hop.one.id).data.hash;
  }, 'another attempt saved after the draft writer and before the API');
  // Codex continuing from Claude Code's capture: the draft is that complete capture.
  const claude = claudeFirst();
  await verified(claude.r, 'Claude Code first');
  await refused(claude.r, 'CONNECTOR_DRAFT', r2 => { r2.events.find(e => e.type === 'terminal.files_captured').data.status = 'ambiguous'; },
    'Codex continuing an ambiguous capture');
  // Codex again in a new window continues step 1's saves; no API worker follows. A consistent forger of step 1's last save is
  // refused only by the rule that the carried draft is that save.
  const w = newWindow();
  await refused(w.r, 'CONNECTOR_DRAFT', r2 => {
    const save = eventOf(r2, 'connector.file_saved', w.one.id);
    save.data.hash = sha('another save');
    at(w.one.id)(r2).connector.savedHash = sha('another save');
    r2.events.find(e => e.type === 'connector.writer_fenced' && e.data.attemptId === w.one.id).data.hash = sha('another save');
  }, 'a Codex step continuing a draft that is not its writer\'s last save');
});

test('CONNECTOR_NOTES: hashes and lengths only, the budgets, one stop detail, and each note named once', async () => {
  const { r } = apiAfterCodex();
  const note = r2 => r2.connectorNotes.find(n => n.kind === 'note');
  for (const [what, change] of [
    ['a receipt with an edited note hash', r2 => { note(r2).sha256 = sha('edited'); }],
    ['a note\'s text in the receipt', r2 => { note(r2).text = 'The subtraction in lib/sum.js is the bug; the test expects addition.'; }],
    ['a note over 2,000 characters', r2 => { note(r2).chars = 2001; r2.events.find(e => e.type === 'connector.note_added' && e.data.kind === 'note').data.chars = 2001; }],
    ['a stop detail over 300 characters', r2 => { const n = r2.connectorNotes.find(x => x.kind === 'stop_detail'); n.chars = 301;
      r2.events.find(e => e.type === 'connector.note_added' && e.data.kind === 'stop_detail').data.chars = 301; }],
    ['a note named by no event', r2 => { r2.connectorNotes.push({ ...note(r2), id: 'cnote-x', sha256: sha('x') }); }],
    ['an event naming no note', r2 => { r2.connectorNotes = r2.connectorNotes.filter(n => n.kind !== 'note'); }],
    ['a stop that names a note of the wrong kind', r2 => { r2.events.find(e => e.type === 'connector.stop_reported').data.detailNoteId = note(r2).id; }],
    ['notes missing from a connector card receipt', r2 => { delete r2.connectorNotes; }],
  ]) await refused(r, 'CONNECTOR_NOTES', change, what);
  // Twenty notes in all, ten per binding, each text once per binding.
  const full = new Story({ reader: true }).consent();
  for (let i = 0; i < 10; i++) full.note('codex', 'Codex note number ' + i);
  for (let i = 0; i < 10; i++) full.note('claude', 'Reader note number ' + i);
  const twenty = full.receipt();
  await verified(twenty, 'twenty notes');
  const over = (story, client, text) => { story.note(client, text); return story.receipt(); };
  // Note 21 comes through Codex's second binding after a reconnect: the job's limit refuses it, not a binding's.
  const s21 = new Story({ reader: true }).consent();
  for (let i = 0; i < 10; i++) { s21.note('codex', 'c' + i); s21.note('claude', 'r' + i); }
  s21.reconnect('codex');
  assert.deepEqual(await check(over(s21, 'codex', 'one more')), { ok: false, reason: 'CONNECTOR_NOTES', trusted: false }, 'note 21');
  const s20 = new Story({ reader: true }).consent();
  for (let i = 0; i < 9; i++) { s20.note('codex', 'c' + i); s20.note('claude', 'r' + i); }
  s20.reconnect('codex').note('codex', 'after the reconnect');
  await verified(over(s20, 'claude', 'the twentieth'), 'twenty notes through three bindings');
  const s11 = new Story().consent();
  for (let i = 0; i < 10; i++) s11.note('codex', 'c' + i);
  assert.deepEqual(await check(over(s11, 'codex', 'eleventh')), { ok: false, reason: 'CONNECTOR_NOTES', trusted: false }, 'the 11th note from one binding');
  const twice = new Story().consent();
  twice.note('codex', 'same text');
  assert.deepEqual(await check(over(twice, 'codex', 'same text')), { ok: false, reason: 'CONNECTOR_NOTES', trusted: false }, 'one text stored twice');
  assert.deepEqual(Object.keys(r.connectorNotes[0]).sort(), [...CONNECTOR_NOTE_FIELDS].sort());
});

test('CONNECTOR_INDEPENDENCE: a counted review needs another company and principal than every connector contributor, as reported', async () => {
  // A contributor's reported model that names the reviewer's company removes independence (design 3.4).
  for (const reportedModel of ['claude-opus-5-5', 'Anthropic model', 'sonnet']) {
    const { r } = codexFinishes({ reportedModel });
    assert.deepEqual(await check(r), { ok: false, reason: 'CONNECTOR_INDEPENDENCE', trusted: false }, reportedModel);
  }
  // So does a client name of the reviewer's company's family.
  const named = codexFinishes({ client: { name: 'claude-code', version: '2.1.332' } });
  assert.deepEqual(await check(named.r), { ok: false, reason: 'CONNECTOR_INDEPENDENCE', trusted: false }, 'a Claude client on the Codex binding');
  // Reported data never grants independence: a model that names OpenAI changes nothing, and neither does none.
  for (const reportedModel of ['gpt-6.2-codex', null]) await verified(codexFinishes({ reportedModel }).r, String(reportedModel));
  // The same review not counted: nothing to refuse.
  const uncounted = codexFinishes({ reportedModel: 'claude-opus-5-5' }).r;
  uncounted.reviews[0].countsAsIndependent = false;
  await verified(uncounted, 'an uncounted review');
  // The company and principal rules themselves, on records the card rule would refuse first. Codex reported nothing here, so
  // no reported hint can refuse the review in their place.
  const { r, step } = codexFinishes({ reportedModel: null, client: null });
  const independent = change => { const r2 = structuredClone(r); change(r2); return connectorIndependenceValid(r2); };
  const refusedHere = { ok: false, reason: 'CONNECTOR_INDEPENDENCE', trusted: false };
  assert.deepEqual(await independent(r2 => { Object.assign(connOf(r2, REVIEWER), { kind: 'openai_compat', origin: 'https://api.openai.com' }); }),
    refusedHere, 'a counted review whose reviewer company equals the connector company');
  assert.deepEqual(await independent(r2 => { connOf(r2, REVIEWER).principalId = 'principal-codex'; }), refusedHere, 'a reviewer with the contributor\'s principal');
  assert.deepEqual(await independent(r2 => { at(step.id)(r2).company = 'anthropic'; }), refusedHere, 'a company taken from the reported model');
  assert.deepEqual(await independent(r2 => { connOf(r2, CODEX).connector.company = 'anthropic'; }), refusedHere, 'a connection whose company is not its client\'s');
  assert.deepEqual(await independent(() => {}), { ok: true });
  // The API's own continuation of Codex's saves still makes Codex a contributor to that version.
  const base = apiAfterCodex();
  await refused(base.r, 'CONNECTOR_INDEPENDENCE', r2 => { for (const e of r2.events) if (e.type === 'connector.step_taken') e.data.reportedModel = 'claude-opus-5-5';
    at(base.step.id)(r2).connector.reportedModel = 'claude-opus-5-5'; }, 'a Codex save before an API version');
});

test('CONNECTOR_SCOPE: connector data on any other card, and unknown connector events on this one', async () => {
  const { r } = apiAfterCodex();
  await refused(r, 'CONNECTOR_SCOPE', r2 => { r2.events.push({ ...structuredClone(r2.events.at(-1)), seq: r2.events.length + 1, type: 'connector.lease_extended', data: {} }); },
    'an unknown connector event');
  // Old receipts carry no connector data: the in-tree legacy fixtures and bundled evidence receipts.
  const root = new URL('../', import.meta.url);
  const olds = [...readdirSync(new URL('test/fixtures/', root)).filter(n => /^legacy-.*-receipt\.json$/.test(n)).map(n => 'test/fixtures/' + n),
    'evidence/demo/receipt.json', 'evidence/developer-witness/seed/receipt.json',
    'evidence/developer-witness/tool/receipt.json', 'evidence/history-0.7.0/demo/receipt.json', 'evidence/project-replay/developer-seed-library/receipt.json',
    'evidence/project-replay/developer-tool-library/receipt.json'];
  assert.equal(olds.length, 11);
  for (const name of olds) {
    const parsed = JSON.parse(readFileSync(new URL(name, root), 'utf8'));
    const receipt = parsed.receipt ?? parsed;
    assert.equal(connectorDataIn(receipt), false, name);
    for (const [what, change] of [['a connector event', x => x.events.push({ type: 'connector.step_taken', data: {} })],
      ['an attempt with a lane', x => { (x.attempts ??= []).push({ id: 'att-x', lane: 'connector' }); }],
      ['an attempt with a company', x => { (x.attempts ??= []).push({ id: 'att-x', company: 'openai' }); }],
      ['a connection with a connector', x => { (x.connections ??= []).push({ id: 'conn-x', connector: { client: 'codex', company: 'openai' } }); }],
      ['connector notes', x => { x.connectorNotes = []; }]]) {
      const altered = structuredClone(receipt);
      change(altered);
      assert.equal(connectorDataIn(altered), true, name + ': ' + what);
    }
  }
});

test('the record the rules read: event fields as the contract fixes them, no ticket or lease token, and the engine constants they repeat', async () => {
  for (const story of Object.values(STORIES)) {
    const { r } = story();
    for (const e of r.events.filter(x => x.type.startsWith('connector.'))) assert.deepEqual(Object.keys(e.data).sort(), [...CONNECTOR_EVENTS[e.type]].sort(), e.type);
    const text = JSON.stringify(r);
    assert.doesNotMatch(text, /leaseSha256|tokenSha256|"ticket"|"lease"/);
  }
  assert.equal(promptTokenBound({ system: '', user: '' }), 1024, 'src/jobs.js OVERHEAD_TOKENS');
  assert.deepEqual(CONNECTOR_POLICY_FIELDS.length, 25);
  // Each family refuses a record too malformed to read with its own reason, never by throwing.
  for (const [fn, reason] of [[connectorCardValid, 'CONNECTOR_CARD'], [connectorBindingsValid, 'CONNECTOR_BINDING'], [connectorStepsValid, 'CONNECTOR_STEP'],
    [connectorWritesValid, 'CONNECTOR_WRITE'], [connectorFinishesValid, 'CONNECTOR_FINISH'], [connectorRequestsValid, 'CLOUD_REQUEST'],
    [connectorNotesValid, 'CONNECTOR_NOTES'], [connectorIndependenceValid, 'CONNECTOR_INDEPENDENCE']]) {
    assert.deepEqual(await fn({ recoveryTrial: { policy: CONNECTOR_CARD }, events: null, attempts: null, reviews: [{ countsAsIndependent: true }] }),
      { ok: false, reason, trusted: false }, reason);
  }
  assert.deepEqual(await connectorReceiptChecks({ recoveryTrial: { policy: 'rc-native-cloud-v1' }, events: [], attempts: [] }, null, [], ctx),
    { ok: false, reason: 'CONNECTOR_CARD', trusted: false });
  assert.deepEqual(await connectorReceiptChecks(null, null, [], ctx), { ok: false, reason: 'CONNECTOR_CARD', trusted: false });
});

test('the receipt module imports no engine: never src/jobs.js, directly or through another module', () => {
  const seen = new Set(), queue = ['src/connector-receipts.js'];
  const root = new URL('../', import.meta.url);
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(new URL(file, root), 'utf8');
    for (const [, spec] of text.matchAll(/^(?:import\s[^'"]*?from\s*|import\s*|export\s[^'"]*?from\s*)['"]([^'"]+)['"]/gm)) {
      if (!spec.startsWith('.')) { assert.ok(spec.startsWith('node:'), file + ' imports ' + spec); continue; }
      const target = new URL(spec, new URL(file, root)).href.slice(root.href.length);
      assert.notEqual(target, 'src/jobs.js', file + ' imports src/jobs.js');
      queue.push(target);
    }
  }
  assert.ok(seen.has('src/connector-protocol.js') && seen.has('src/adapters/cloud-project.js'));
});

// ---------- the review findings of the Phase 2 connector build (lead, fix round) ----------

// Review finding 24: a repair step whose hand-off carries the saves of an earlier repair step of the same version starts from
// those saves. The story's start is the engine's rule written out here, so the verifier is not checked against its own code.
class RepairStory extends Story {
  startOf(at) {
    const draft = at.packet.continuation?.unfinishedDraft, writer = this.attempts.find(a => a.id === draft?.attemptId);
    return at.packet.candidate && draft && draft.hash !== at.packet.candidate.hash && writer?.lane === 'connector' &&
      writer.packet.candidate?.version === at.packet.candidate.version ? draft.hash : super.startOf(at);
  }
  take(at, options) {
    super.take(at, options);
    const draft = at.packet.continuation?.unfinishedDraft;
    if (draft && this.startOf(at) === draft.hash) this.working = JSON.parse(draft.content);
    return this;
  }
}

// Codex first alone: step 1 finishes a version whose checks fail; step 2 repairs it, saves the fix and reports a usage limit;
// Codex again repairs the same version from step 2's saves and finishes at once; that version passes and is reviewed.
function repairContinued() {
  const s = new RepairStory({ backup: 'none', apiCalls: 2 }).consent();
  const one = s.codexStep();
  s.take(one).save(one, 'lib/sum.js', HALF).finish(one);
  const v1 = s.settled(one, 'added', FAILED);
  s.repairRounds = 1;
  s.event('repair.round', { round: 1, of: 1, rootId: JOB, after: 'protected_checks_failed', version: 1 });
  const two = s.codexStep('fix', { candidate: v1 });
  s.take(two).save(two, 'lib/sum.js', FIXED).stop(two, 'usage_limit');
  s.handOff(CODEX, 'Codex again after a connector stop', two);
  const three = s.codexStep('fix', { candidate: v1 });
  s.take(three, { session: S2 }).finish(three);
  const v2 = s.settled(three, 'added');
  s.reviewOf(v2);
  return { s, one, two, three, v1, v2, r: s.receipt() };
}

test('CONNECTOR_STEP: a repair step continues the saves of an earlier repair step of the same version', async () => {
  const { r, two, three, v1, v2 } = repairContinued();
  assert.equal(eventOf(r, 'connector.step_taken', three.id).data.startHash, eventOf(r, 'connector.file_saved', two.id).data.hash);
  assert.notEqual(v2.hash, v1.hash);
  await verified(r, 'a repair continued from the saves of the repair step before it');
  await refused(r, 'CONNECTOR_STEP', r2 => {
    eventOf(r2, 'connector.step_taken', three.id).data.startHash = v1.hash;
    at(three.id)(r2).connector.startHash = v1.hash;
  }, 'the repair started from the version again and dropped the saves it carried');
});

// Review finding 3: a take and at most three re-takes of one step, as the engine allows.
test('CONNECTOR_STEP: a take and three re-takes verify; a fourth re-take is refused', async () => {
  const story = retakes => {
    const s = new Story().consent();
    const step = s.codexStep();
    s.take(step);
    for (let i = 0; i < retakes; i++) s.take(step, { retake: true });
    s.save(step, 'lib/sum.js', FIXED);
    s.finish(step);
    s.reviewOf(s.settled(step, 'added'));
    return s.receipt();
  };
  await verified(story(3), 'a take and three re-takes');
  assert.deepEqual(await check(story(4)), { ok: false, reason: 'CONNECTOR_STEP', trusted: false }, 'a fourth re-take');
});

// Review V13 and V8 (missed mutants), each with a consistent forger: one connection in two worker roles (the API alternate named
// as the reviewer's connection, with the card's other numbers made to fit) is CONNECTOR_CARD, and a finish that names another
// save count is CONNECTOR_FINISH.
test('CONNECTOR_CARD: one connection never holds two worker roles; CONNECTOR_FINISH: a finish names its own save count', async () => {
  const returned = approvedReturned();
  await verified(returned.r, 'Codex first alone, the approved files returned');
  await refused(returned.r, 'CONNECTOR_CARD', r2 => {
    for (const p of [r2.recoveryTrial, recordOf(r2)]) Object.assign(p, { apiAlternate: REVIEWER, replacementModel: SOL, replacementProvider: 'openai_api', maxApiCalls: 4 });
    r2.grants[0].caps.maxCalls = r2.recoveryTrial.maxCodexSteps + 4;
    r2.trialUsage = expectedUsage(r2);
  }, 'the API alternate is the reviewer\'s connection');
  const finishing = codexFinishes();
  await refused(finishing.r, 'CONNECTOR_FINISH', r2 => { eventOf(r2, 'connector.finish_requested', finishing.step.id).data.saves = 2; },
    'a finish that names two saves after one');
});

// ---------- the step-limit hand-off (the lead rule of 2026-12-05) ----------

const CODEX_HALF = '// codex started: the sum of two inputs\nmodule.exports=(a,b)=>a-b;\n';
// What the engine records when a Codex step ends at the card's last Codex step with no backup to take over (src/jobs.js
// #connectorHandOn): the failure, then the hold at connector_step_limit naming the step.
function heldAtLimit(s, step) {
  s.failedApproaches.push({ id: s.id('fail'), at: s.iso(), attempted: 'build with Codex in your own app', failure: 'connector_stopped', label: 'FACT',
    source: 'attempt ' + step.id });
  s.event('attempt.failed', { attemptId: step.id, kind: 'connector_stopped', status: null });
  s.tick(1000);
  return s.event('job.paused', { reason: 'connector_step_limit', attemptId: step.id });
}
// The person's Let the API backup continue instead at that hold, then the hand-off it makes (src/jobs.js #apiAfterLimit).
function apiAfterLimit(s, step, { by = 'owner', connectionId = API } = {}) {
  s.tick(30_000);
  const chosen = s.event('connector.api_after_limit', { attemptId: step.id, by, connectionId });
  s.handOff(API, 'the person chose the API backup after the Codex steps were used', step);
  return chosen;
}
// Claude Code started by SPIRALMESH saves a file and is stopped with its files captured; Codex continues (row 3).
function claudeCaptured(s) {
  const primary = s.attempt(CLAUDE, 'build');
  s.tick(1000);
  s.event('attempt.sent', { attemptId: primary.id, role: 'builder', action: 'build', connectionId: CLAUDE, epoch: 0, operationId: primary.operationId,
    packetHash: primary.packetHash, reservedMicros: 0 });
  s.event('trial.native_launch_intent', { attemptId: primary.id });
  const captured = editable({ ...PROJECT.files, 'lib/sum.js': HALF });
  s.tick(MINUTE);
  s.epoch += 1;
  s.event('terminal.writer_fenced', { attemptId: primary.id, kind: 'worker_lost', source: 'controlled_worker_interruption', by: 'system' });
  s.event('terminal.files_captured', { attemptId: primary.id, status: 'captured', hash: sha(captured), treeDigest: sha('tree') });
  Object.assign(primary, { state: 'failed', settledAt: s.iso() });
  s.progress = { attemptId: primary.id, requirementRevision: 1, path: '@editable-files', hash: sha(captured), content: captured };
  s.handOff(CODEX, 'cross-company continuation after a controlled interruption', primary);
}
// Row 2 (Codex first alone, the API as the alternate) or row 3 (Claude Code first, Codex as the backup, the API as the
// alternate): Codex saves a file and reports a usage limit (with two Codex steps, Codex again takes a second step and says it
// cannot finish); the job holds at connector_step_limit (after a Retry it holds again at the same step); the person hands the
// job to the API alternate, which continues from Codex's last save; its version passes and the review counts.
function limitHandOff({ row = 2, retry = false, codexSteps = 1 } = {}) {
  const s = new Story(row === 2 ? { backup: 'none', alternate: true, codexSteps, apiCalls: 4 }
    : { first: 'claude_code', backup: 'codex', alternate: true, codexSteps, apiCalls: 4, controlledInterruption: true }).consent();
  if (row === 3) claudeCaptured(s);
  const one = s.codexStep();
  s.take(one).save(one, 'lib/sum.js', CODEX_HALF).stop(one, 'usage_limit');
  let step = one;
  if (codexSteps === 2) {
    s.handOff(CODEX, 'Codex again after a connector stop', one);
    step = s.codexStep();
    s.take(step, { session: S2 }).stop(step, 'cannot_finish');
  }
  heldAtLimit(s, step);
  if (retry) {
    s.tick(MINUTE);
    s.event('job.retry', {});
    s.event('job.paused', { reason: 'connector_step_limit', attemptId: step.id });
  }
  apiAfterLimit(s, step);
  const api = s.apiCall(API, 'build');
  const v1 = s.version(api, editable({ ...JSON.parse(s.progress.content), 'lib/sum.js': FIXED }), PASSED);
  s.reviewOf(v1);
  return { s, one, step, api, v1, r: s.receipt() };
}

test('CONNECTOR_API_AFTER_LIMIT: the person\'s hand-off at the step-limit hold verifies on rows 2 and 3, after a Retry too, and the API alternate builds only after a hand-off', async () => {
  const { connectorApiAfterLimitValid } = await import('../src/connector-receipts.js');
  for (const [what, story] of [['row 2', () => limitHandOff()], ['row 2 after a Retry', () => limitHandOff({ retry: true })],
    ['row 2 with two Codex steps', () => limitHandOff({ codexSteps: 2 })], ['row 3', () => limitHandOff({ row: 3 })]]) {
    const { r } = story();
    await verified(r, what);
    assert.deepEqual(connectorUsageOf(r), expectedUsage(r), what + ': usage');
    for (const e of r.events.filter(x => x.type.startsWith('connector.'))) assert.deepEqual(Object.keys(e.data).sort(), [...CONNECTOR_EVENTS[e.type]].sort(), e.type);
  }
  // CONNECTOR_CARD: without the person's choice the API alternate never builds.
  const { r } = limitHandOff();
  await refused(r, 'CONNECTOR_CARD', r2 => { r2.events = r2.events.filter(e => e.type !== 'connector.api_after_limit'); },
    'the API alternate with no hand-off by the person');
  // The family reads a record too malformed to read with its own reason, never by throwing.
  assert.deepEqual(await connectorApiAfterLimitValid({ recoveryTrial: { policy: CONNECTOR_CARD }, events: null, attempts: null }),
    { ok: false, reason: 'CONNECTOR_API_AFTER_LIMIT', trusted: false });
});

test('CONNECTOR_API_AFTER_LIMIT: each clause of the rule refuses a tampered receipt with its reason', async () => {
  const REASON = 'CONNECTOR_API_AFTER_LIMIT';
  const { r } = limitHandOff();
  const choice = r2 => r2.events.find(e => e.type === 'connector.api_after_limit');
  const holdOf = r2 => r2.events.filter(e => e.type === 'job.paused' && e.seq < choice(r2).seq).at(-1);
  // An event a forger places just before the choice, the sequence numbered again.
  const insertBefore = (r2, type, data) => {
    r2.events.splice(r2.events.indexOf(choice(r2)), 0, { ...structuredClone(choice(r2)), type, data });
    r2.events.forEach((e, i) => { e.seq = i + 1; });
  };
  // The contract's fields.
  await refused(r, REASON, r2 => { choice(r2).data.note = 'x'; }, 'an extra field');
  // Only to the card's own API alternate, and only on a card with one: row 1's API is its automatic backup.
  await refused(r, REASON, r2 => { choice(r2).data.connectionId = REVIEWER; }, 'another worker');
  for (const connectionId of [null, API]) {
    const s = new Story({ codexSteps: 1, apiCalls: 4 }).consent();
    const step = s.codexStep();
    s.take(step).save(step, 'lib/sum.js', CODEX_HALF).stop(step, 'usage_limit');
    heldAtLimit(s, step);
    apiAfterLimit(s, step, { connectionId });
    const api = s.apiCall(API, 'build');
    s.reviewOf(s.version(api, editable({ ...JSON.parse(s.progress.content), 'lib/sum.js': FIXED }), PASSED));
    assert.deepEqual(await check(s.receipt()), { ok: false, reason: REASON, trusted: false }, 'row 1, the choice naming ' + connectionId);
  }
  // A Codex attempt: the hold and the choice both naming the API's own attempt.
  await refused(r, REASON, r2 => { const id = r2.attempts.find(a => a.connectionId === API).id; choice(r2).data.attemptId = id; holdOf(r2).data.attemptId = id; },
    'not a Codex attempt');
  // The person who approved the job, never the system or a connection.
  for (const by of ['system', 'connection', 'connector', 'someone-else']) await refused(r, REASON, r2 => { choice(r2).data.by = by; }, 'by ' + by);
  // After the step-limit hold, naming the same Codex attempt.
  for (const reason of ['trial_limit', 'connector_needs_person', 'safety_refusal'])
    await refused(r, REASON, r2 => { holdOf(r2).data.reason = reason; }, 'after the ' + reason + ' hold');
  await refused(r, REASON, r2 => { r2.events.splice(r2.events.indexOf(holdOf(r2)), 1); r2.events.forEach((e, i) => { e.seq = i + 1; }); }, 'no hold before it');
  const two = limitHandOff({ codexSteps: 2 });
  await verified(two.r, 'two Codex steps');
  await refused(two.r, REASON, r2 => { choice(r2).data.attemptId = two.one.id; }, 'an earlier Codex step than the one the hold names');
  // Nothing between the hold and the choice that ended the hold or handed the job on; a consent sets a paused job running too.
  for (const type of ['job.retry', 'job.resumed', 'job.stopped', 'decision.opened', 'decision.made', 'handoff.created', 'attempt.queued', 'attempt.sent',
    'consent.given'])
    await refused(r, REASON, r2 => insertBefore(r2, type, { attemptId: 'att-ghost' }), type + ' between the hold and the choice');
  // At most once per hold.
  await refused(r, REASON, r2 => insertBefore(r2, 'connector.api_after_limit', structuredClone(choice(r2).data)), 'two choices at one hold');
  // The hold is one the engine makes (review of 578caf9): every Codex step the card allows was used before it, here not ...
  const left = new Story({ backup: 'none', alternate: true, codexSteps: 2, apiCalls: 4 }).consent();
  const only = left.codexStep();
  left.take(only).save(only, 'lib/sum.js', CODEX_HALF).stop(only, 'usage_limit');
  heldAtLimit(left, only);
  apiAfterLimit(left, only);
  left.reviewOf(left.version(left.apiCall(API, 'build'), editable({ ...JSON.parse(left.progress.content), 'lib/sum.js': FIXED }), PASSED));
  assert.deepEqual(await check(left.receipt()), { ok: false, reason: REASON, trusted: false }, 'a step-limit hold with a Codex step left');
  // ... and it names the last of them, here not: the hold and the choice both name the first of two Codex steps.
  await refused(two.r, REASON, r2 => { choice(r2).data.attemptId = two.one.id; holdOf(r2).data.attemptId = two.one.id; },
    'the hold and the choice name an earlier Codex step than the last');
  // No Codex attempt follows the choice. On a card whose Codex steps were all used such a step is one past the card's Codex steps,
  // which CONNECTOR_CARD refuses first, so the family is read on its own here: rows 2 and 3, and a step with no dispatch record,
  // which counts as after the choice.
  const { connectorApiAfterLimitValid } = await import('../src/connector-receipts.js');
  const codexAfter = (row, { intent = true } = {}) => {
    const s = row === 2 ? new Story({ backup: 'none', alternate: true, codexSteps: 1, apiCalls: 4 }).consent()
      : new Story({ first: 'claude_code', backup: 'codex', alternate: true, codexSteps: 1, apiCalls: 4, controlledInterruption: true }).consent();
    if (row === 3) claudeCaptured(s);
    const step = s.codexStep();
    s.take(step).save(step, 'lib/sum.js', CODEX_HALF).stop(step, 'usage_limit');
    heldAtLimit(s, step);
    apiAfterLimit(s, step);
    const api = s.apiCall(API, 'build');
    s.reviewOf(s.version(api, editable({ ...JSON.parse(s.progress.content), 'lib/sum.js': FIXED }), PASSED));
    s.handOff(CODEX, 'Codex again after the API', api);
    const again = s.codexStep();
    const r2 = s.receipt();
    if (!intent) {
      r2.events = r2.events.filter(e => !(e.type === 'attempt.sent' && e.data.attemptId === again.id));
      r2.events.forEach((e, i) => { e.seq = i + 1; });
    }
    return r2;
  };
  for (const [what, r2] of [['a Codex step after the choice', codexAfter(2)], ['a Codex step after the choice (row 3)', codexAfter(3)],
    ['a Codex step after the choice with no dispatch record', codexAfter(2, { intent: false })]])
    assert.deepEqual(await connectorApiAfterLimitValid(r2), { ok: false, reason: REASON, trusted: false }, what);
});
