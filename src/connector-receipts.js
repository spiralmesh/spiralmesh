// SPIRALMESH project connector: the receipt verifier's connector rules (DESIGN-CONNECTOR-001-r2 3.10, builder D).
//
// verifyReceipt (src/jobs.js) calls connectorReceiptChecks for a receipt whose card is rc-connector-v1, right after the
// trial block's native rules. Every other receipt must carry no connector data (CONNECTOR_SCOPE): verifyReceipt refuses it
// with its own inline rule, which names exactly the fields connectorDataIn below names (a test holds the two equal), so an
// older receipt never loads this module. This module never imports src/jobs.js: src/jobs.js imports it, and an ES module
// cycle fails at any top-level use of an imported constant. What it needs from the engine arrives as ctx.routes (src/jobs.js
// CLOUD_ROUTE); the rules it shares with the engine come from src/connector-card.js, which never imports src/jobs.js either.
//
// Each rule family answers with its own reason, in the design's order: CONNECTOR_CARD, CONNECTOR_BINDING, CONNECTOR_STEP,
// CONNECTOR_WRITE, CONNECTOR_FINISH, then the API requests (CLOUD_REQUEST, and CONNECTOR_DRAFT for where a carried draft
// came from), CONNECTOR_NOTES and CONNECTOR_INDEPENDENCE; after CONNECTOR_WRITE, CONNECTOR_API_AFTER_LIMIT checks the person's
// hand-off to the API alternate at the hold where the Codex steps are used (the lead rule of 2026-12-05). A malformed record
// is refused with the reason of the family that read it, never thrown on.
//
// What a receipt says about a connected app is reported by the connection, not observed: its company is the company of the
// connection the person added, and its client name and model are what it reported. Reported data can only remove
// independence; it never grants it. No rule here reads a note's text: a receipt carries each note's hash and length only.
import { canonical, digest, sha256Hex } from './canon.js';
import { APPROVED_INPUTS, CLOUD_INPUTS, cloudRequest, requestDigest } from './adapters/cloud-project.js';
import { claudeModel, claudeProvider, claudeSignInRule } from './native-claude-contract.js';
import { projectCandidate } from './project-router-v2.js';
import { RETAKES_PER_STEP, repairDraftOf } from './connector-card.js';
import { CARD_LIMITS, CLIENT_SCOPES, COMPANY_OF_CLIENT, CONNECTOR_BUILD_CLIENTS, CONNECTOR_CLIENTS, CONNECTOR_EVENTS,
  CONNECTOR_ROWS, ERRORS, FENCE_KINDS, LIMITS, NOTE_KINDS, REVOKE_REASONS, STOP_REASONS, TOOLS, apiOf, clientFamily,
  companyOf, isConnectorCard, jobCode, personalDataIn, reportedCompanyHint, validNoteText } from './connector-protocol.js';

// The fields of an rc-connector-v1 policy (design 3.1, in its order); a card whose first AI is Claude Code started by
// SPIRALMESH also names primarySignIn. No other field may appear.
export const CONNECTOR_POLICY_FIELDS = Object.freeze(['policy', 'firstLane', 'primary', 'primaryProvider', 'primaryModel',
  'controlledInterruption', 'backupLane', 'backup', 'apiAlternate', 'codex', 'readers', 'reviewer', 'replacementModel',
  'replacementProvider', 'reviewerModel', 'reviewerProvider', 'maxNativeAttempts', 'maxCodexSteps', 'maxApiCalls', 'maxApiUsd',
  'maxRepairRounds', 'deadlineMinutes', 'leaseMinutes', 'claudeLaunchMinutes', 'sharedInputs']);
// The route id of a card whose first AI is Codex in the person's own app (design 3.1).
export const CODEX_CONNECTOR_PROVIDER = 'openai_codex_connector';
// What a receipt keeps of a note (design 3.10 and section 5): never its text.
export const CONNECTOR_NOTE_FIELDS = Object.freeze(['id', 'kind', 'bindingId', 'client', 'attemptId', 'at', 'chars', 'sha256']);
// The fixed note the engine writes into the reply it composes from a finished connector step (design 3.6), as
// runCloudTurn writes fixed notes for an API reply. No text an AI writes reaches a connector attempt's output.
export const CONNECTOR_OUTPUT_NOTES = 'Files saved by Codex in your own app through the SPIRALMESH connector.';
// Fields that never reach a receipt (design 3.10): the binding records, the retired sessions and the job code's store.
const NEVER_IN_RECEIPT = Object.freeze(['connectorBindings', 'connectorRetiredSessions', 'connectorJobCode']);
// The attempt fields a connector card adds (design 3.2); on any other card none of them may appear.
const ATTEMPT_FIELDS = Object.freeze(['lane', 'connectorClient', 'connector', 'company']);
// src/jobs.js OVERHEAD_TOKENS: the reserved input bound of an API request is its UTF-8 bytes plus this (a test holds the two
// equal through promptTokenBound).
const OVERHEAD_TOKENS = 1024;
const MINUTE = 60_000;
const RENEWALS = Object.freeze(['connector.step_taken', 'connector.file_saved', 'connector.checkpoint']);
const WRITES = Object.freeze(['connector.file_saved', 'connector.checkpoint', 'connector.stop_reported', 'connector.finish_requested']);
// The two fence kinds that retire the step's session: the person's "Codex stopped" and "I will continue in a new Codex
// window" (design 3.5 and 3.7).
const RETIRING = Object.freeze(['person_stopped', 'new_window']);
// The writers whose saves can make a draft that another worker continues, and a contributor to the next version
// (src/jobs.js independentSourceReviewer, with connector saves among them).
const DRAFT_EVENTS = Object.freeze(['terminal.files_captured', 'terminal.checkpoint', 'local.checkpoint', 'connector.file_saved']);
// Every event that sets the job's draft (src/developer-job.js draftEvent's list, with connector saves): no other attempt may
// write one between a carried draft's save and the attempt that continues it.
const DRAFT_WRITES = Object.freeze([...DRAFT_EVENTS, 'restart.saved_snapshot_held']);
// The events that end a hold or hand the job on: a Retry, a Resume, a Stop, a decision, a hand-off, a dispatch and a consent
// (src/jobs.js consent sets a paused job running). None of them comes between the hold where the Codex steps are used and the
// person's choice of the API alternate (CONNECTOR_API_AFTER_LIMIT).
const HOLD_ENDS = Object.freeze(['job.retry', 'job.resumed', 'job.stopped', 'decision.opened', 'decision.made', 'handoff.created',
  'attempt.queued', 'attempt.sent', 'consent.given']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const OK = Object.freeze({ ok: true });
const fail = reason => ({ ok: false, reason, trusted: false });
const isHex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const isTime = value => typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value));
const time = value => Date.parse(value);
const usd = micros => (micros / 1e6).toFixed(4);
const utf8 = text => Buffer.byteLength(text, 'utf8');
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => plain(value) && canonical(Object.keys(value).sort()) === canonical([...fields].sort());
const naming = (events, type, attemptId) => events.filter(e => e.type === type && e.data?.attemptId === attemptId);
const intentOf = (events, attemptId) => events.find(e => (e.type === 'attempt.queued' || e.type === 'attempt.sent') && e.data?.attemptId === attemptId);
// Text an AI reported (a model, or a client's name or version): the character screens and the personal-data shapes this
// verifier can see. The PC's user and host names are known only to the app that screened the text at the call.
const reportedText = (value, kind) => typeof value === 'string' && validNoteText(value, kind) === null && !personalDataIn(value);

// Runs one rule family: its reason when it refuses or when the record is too malformed to read.
async function family(reason, check) {
  try { return (await check()) === true ? OK : fail(reason); } catch { return fail(reason); }
}

// True when a receipt carries any connector data: a connector event, a connector attempt field, a connection's connector
// record or connector notes. verifyReceipt refuses such a receipt with CONNECTOR_SCOPE unless its card is rc-connector-v1.
export function connectorDataIn(r) {
  if (!r || typeof r !== 'object') return false;
  if (Object.hasOwn(r, 'connectorNotes') || NEVER_IN_RECEIPT.some(name => Object.hasOwn(r, name))) return true;
  if (Array.isArray(r.events) && r.events.some(e => typeof e?.type === 'string' && e.type.startsWith('connector.'))) return true;
  if (Array.isArray(r.attempts) && r.attempts.some(a => plain(a) && ATTEMPT_FIELDS.some(name => Object.hasOwn(a, name)))) return true;
  return Array.isArray(r.connections) && r.connections.some(c => plain(c) && Object.hasOwn(c, 'connector'));
}

// The connector card's usage (design 3.8), recomputed from the record alone: Claude Code launches; Codex steps, where every
// connector attempt counts, taken or not; the Codex steps taken; and the API calls, counted from their durable dispatch
// intents as the cloud card counts them (a call withdrawn before the adapter ran, state not_dispatched, does not count).
// The engine's connectorCardUsage must give exactly this for the job; the receipt's trialUsage is held equal to it.
export function connectorUsageOf(job) {
  const p = job.recoveryTrial, attempts = job.attempts ?? [], events = job.events ?? [];
  const api = apiOf(p);
  const states = new Map(attempts.map(a => [a.id, a.state]));
  const calls = events.filter(e => e.type === 'attempt.dispatch_intent' && [api, p.reviewer].filter(Boolean).includes(e.data?.connectionId) &&
    states.get(e.data.attemptId) !== 'not_dispatched');
  const reviewerCalls = calls.filter(e => e.data.connectionId === p.reviewer).length;
  const steps = attempts.filter(a => a.connectionId === p.codex);
  const taken = steps.filter(a => events.some(e => e.type === 'connector.step_taken' && e.data?.attemptId === a.id));
  return { nativeLaunchIntents: events.filter(e => e.type === 'trial.native_launch_intent').length,
    codexSteps: steps.length, codexStepsTaken: taken.length, apiCalls: calls.length, replacementCalls: calls.length - reviewerCalls,
    reviewerCalls, remainingApiCalls: p.maxApiCalls - calls.length, remainingCodexSteps: p.maxCodexSteps - steps.length };
}

// The latest a job's deadline can be under a grant: the grant's expiry and the first consent plus the card's minutes
// (counters.startedAt is read before the first consent.given event is stamped, so no slack is needed).
function deadlineBound(r, grant) {
  const first = r.events.find(e => e.type === 'consent.given');
  if (!grant || !first || !isTime(grant.expiresAt) || !isTime(first.at) || !Number.isSafeInteger(grant.caps?.maxMinutes)) return -Infinity;
  return Math.min(time(grant.expiresAt), time(first.at) + grant.caps.maxMinutes * MINUTE);
}

// The bytes a step starts from, as its packet carried them (design 3.5): the version being repaired, else the saved draft
// it continues, else the approved files. A repair step whose hand-off carries the saves of an earlier repair step of the
// same version starts from those saves (src/connector-card.js repairDraftOf, the engine's own rule).
async function startHashOf(attempt, attempts) {
  const packet = attempt.packet;
  if (packet?.candidate && !repairDraftOf(attempts, packet)) return packet.candidate.hash;
  return packet?.continuation?.unfinishedDraft?.hash ?? await sha256Hex(projectCandidate(packet.project));
}

// The step's saved fingerprint just before an event: its last save before it, else its start bytes once taken, else null.
function savedBefore(events, attemptId, seq) {
  const save = naming(events, 'connector.file_saved', attemptId).filter(e => e.seq < seq).at(-1);
  if (save) return save.data.hash;
  return naming(events, 'connector.step_taken', attemptId).filter(e => e.seq < seq).at(-1)?.data.startHash ?? null;
}

// CONNECTOR_CARD: the policy is the one the card created, with this release's constants, one of the rows offered at launch
// and its ranges; the recorded usage is recomputed and within every cap; the costs and every grant's caps are the card's;
// each attempt belongs to a card worker in its own role and records the company of that worker's connection; the
// connections match their lanes; and only a card whose first AI is Claude Code records a Claude Code launch.
export function connectorCardValid(r, record, later = [], ctx = {}) {
  return family('CONNECTOR_CARD', () => {
    const p = r.recoveryTrial, routes = ctx.routes, events = r.events;
    if (!isConnectorCard(p) || !record || canonical(p) !== canonical(record) || !routes?.replacement || !routes?.reviewer) return false;
    const claudeFirst = p.firstLane === 'claude_code';
    if (!hasFields(p, claudeFirst ? [...CONNECTOR_POLICY_FIELDS, 'primarySignIn'] : CONNECTOR_POLICY_FIELDS)) return false;
    const row = CONNECTOR_ROWS.find(x => x.firstLane === p.firstLane && x.backupLane === p.backupLane);
    if (!row || !(p.apiAlternate === null || (row.alternateAllowed && isId(p.apiAlternate)))) return false;
    if (!isId(p.primary) || !isId(p.codex) || !isId(p.reviewer) || !(p.backup === null || isId(p.backup))) return false;
    if (claudeFirst) {
      if (p.primary === p.codex || p.backup !== p.codex || p.primaryProvider !== claudeProvider || p.primaryModel !== claudeModel ||
          p.primarySignIn !== claudeSignInRule || typeof p.controlledInterruption !== 'boolean' ||
          p.maxNativeAttempts !== CARD_LIMITS.claudeLaunchesWhenFirst) return false;
    } else if (p.primary !== p.codex || p.primaryProvider !== CODEX_CONNECTOR_PROVIDER || p.primaryModel !== null ||
        p.controlledInterruption !== false || p.maxNativeAttempts !== 0 ||
        (p.backupLane === 'openai_api' ? !isId(p.backup) : p.backup !== null)) return false;
    const api = apiOf(p);
    const workers = [p.codex, p.reviewer, api, claudeFirst ? p.primary : null].filter(Boolean);
    if (new Set(workers).size !== workers.length) return false;
    if (!Array.isArray(p.readers) || !(p.readers.length === 0 || (p.readers.length === 1 && p.readers[0] === 'claude'))) return false;
    if (p.reviewerModel !== routes.reviewer.model || p.reviewerProvider !== routes.reviewer.provider) return false;
    if (api ? p.replacementModel !== routes.replacement.model || p.replacementProvider !== routes.replacement.provider
      : p.replacementModel !== null || p.replacementProvider !== null) return false;
    const L = CARD_LIMITS, within = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
    if (!within(p.maxCodexSteps, L.codexSteps.min, L.codexSteps.max) ||
        !within(p.maxApiCalls, api ? L.apiCalls.minWithApiBuilder : L.apiCalls.min, L.apiCalls.max) ||
        !Number.isFinite(p.maxApiUsd) || !(p.maxApiUsd > L.apiUsd.above) || p.maxApiUsd > L.apiUsd.max ||
        p.maxRepairRounds !== L.repairRounds || p.leaseMinutes !== L.leaseMinutes || p.claudeLaunchMinutes !== L.claudeLaunchMinutes ||
        !within(p.deadlineMinutes, L.deadlineMinutes.min, L.deadlineMinutes.max)) return false;
    const shared = { codex: [...APPROVED_INPUTS.replacement], replacement: [...APPROVED_INPUTS.replacement], reviewer: [...APPROVED_INPUTS.reviewer] };
    if (canonical(p.sharedInputs) !== canonical(shared) || !Array.isArray(later) || later.length) return false;
    // Usage, costs and caps.
    const usage = r.trialUsage;
    if (!plain(usage) || canonical(connectorUsageOf(r)) !== canonical(usage) || usage.nativeLaunchIntents > p.maxNativeAttempts ||
        usage.apiCalls > p.maxApiCalls || usage.codexSteps > p.maxCodexSteps) return false;
    const limitMicros = Math.round(p.maxApiUsd * 1e6);
    if (!(r.costs?.repairRounds <= L.repairRounds) || r.costs.limitUsd !== usd(limitMicros)) return false;
    for (const grant of r.grants ?? []) {
      const caps = grant?.caps;
      if (!plain(caps) || caps.maxCalls !== p.maxNativeAttempts + p.maxCodexSteps + p.maxApiCalls || caps.maxMinutes !== p.deadlineMinutes ||
          caps.maxRepairRounds !== L.repairRounds || caps.maxCostMicros !== limitMicros) return false;
    }
    // Attempts: each belongs to a card worker in its role; the API alternate builds only after the person's hand-off, on a
    // Codex step (a fence of kind api_instead) or at the hold where the Codex steps are used (connector.api_after_limit, which
    // CONNECTOR_API_AFTER_LIMIT checks); the reader never works; every attempt records its worker's company, which comes from
    // the card, never from an AI.
    const handedToApi = events.filter(e => (e.type === 'connector.writer_fenced' && e.data?.kind === 'api_instead') ||
      e.type === 'connector.api_after_limit');
    const builders = [p.primary, p.codex, p.backup, api].filter(Boolean);
    const companyFor = id => id === p.codex || id === api ? 'openai' : id === p.reviewer || (claudeFirst && id === p.primary) ? 'anthropic' : null;
    for (const a of r.attempts ?? []) {
      if (a.action === 'review' ? a.connectionId !== p.reviewer : !['build', 'fix'].includes(a.action) || !builders.includes(a.connectionId)) return false;
      if (p.apiAlternate !== null && a.connectionId === p.apiAlternate && !handedToApi.some(e => e.seq < intentOf(events, a.id)?.seq)) return false;
      if (a.company !== companyFor(a.connectionId)) return false;
    }
    // Connections match their lanes. A reader is never in a role or an attempt, but if one is listed it is the reader.
    const connector = client => ({ client, company: COMPANY_OF_CLIENT[client] });
    for (const c of r.connections ?? []) {
      const own = Object.hasOwn(c, 'connector');
      if (c.id === p.codex) {
        if (c.kind !== 'manual' || !own || canonical(c.connector) !== canonical(connector('codex')) || c.modelKnown !== false) return false;
      } else if (c.id === p.reviewer) {
        if (own || c.kind !== routes.reviewer.kind || c.model !== routes.reviewer.model) return false;
      } else if (api && c.id === api) {
        if (own || c.kind !== routes.replacement.kind || c.model !== routes.replacement.model) return false;
      } else if (claudeFirst && c.id === p.primary) {
        if (own || c.kind !== 'manual') return false;
      } else if (!(own && c.kind === 'manual' && canonical(c.connector) === canonical(connector('claude')) && c.modelKnown === false &&
          p.readers.includes('claude'))) return false;
    }
    // Claude Code launches: none on a card whose first AI is Codex; on a Claude Code first card only for its managed primary.
    const launches = events.filter(e => e.type === 'trial.native_launch_intent');
    if (claudeFirst ? launches.some(e => !(r.attempts ?? []).some(a => a.id === e.data?.attemptId && a.connectionId === p.primary))
      : launches.length) return false;
    return true;
  });
}

// CONNECTOR_BINDING: no binding record or retired session in the receipt; binding ids unique; client and scopes as the
// consent gives them (gate 1: only Codex holds build scope, and a Claude Code binding only as the card's reader); each binding
// made under a grant of the receipt after that grant's consent, expiring no later than the job's deadline, with the one job
// code the person typed; revocations named once with a known reason; every step, note and refusal names a binding of the
// right client and scope that was live then.
export function connectorBindingsValid(r) {
  return family('CONNECTOR_BINDING', () => {
    const p = r.recoveryTrial, events = r.events;
    if (NEVER_IN_RECEIPT.some(name => Object.hasOwn(r, name))) return false;
    const fields = type => CONNECTOR_EVENTS[type];
    for (const e of events) {
      if (['connector.binding_created', 'connector.binding_revoked', 'connector.refused'].includes(e.type) && !hasFields(e.data, fields(e.type))) return false;
    }
    const bindings = new Map();
    const created = events.filter(e => e.type === 'connector.binding_created');
    const code = created[0]?.data.jobCode;
    const rootId = r.job?.rootId ?? r.job?.id;
    for (const e of created) {
      const d = e.data;
      if (!isId(d.bindingId) || bindings.has(d.bindingId) || !CONNECTOR_CLIENTS.includes(d.client) ||
          canonical(d.scopes) !== canonical(CLIENT_SCOPES[d.client]) ||
          (d.scopes.includes('build') && !CONNECTOR_BUILD_CLIENTS.includes(d.client)) ||
          (d.client === 'claude' && !p.readers.includes('claude'))) return false;
      const grant = (r.grants ?? []).find(g => g.id === d.grantId);
      const consent = events.find(x => x.type === 'consent.given' && x.data?.grantId === d.grantId);
      if (!grant || !consent || !(consent.seq < e.seq) || !isTime(d.expiresAt) || time(d.expiresAt) > deadlineBound(r, grant)) return false;
      if (typeof code !== 'string' || d.jobCode !== code || typeof rootId !== 'string' || jobCode(rootId, held => held.length < code.length) !== code) return false;
      bindings.set(d.bindingId, { ...d, seq: e.seq, revokedSeq: null });
    }
    for (const e of events.filter(x => x.type === 'connector.binding_revoked')) {
      const b = bindings.get(e.data.bindingId);
      if (!b || b.revokedSeq !== null || !(b.seq < e.seq) || !REVOKE_REASONS.includes(e.data.why)) return false;
      b.revokedSeq = e.seq;
    }
    const live = (b, seq) => Boolean(b) && b.seq < seq && (b.revokedSeq === null || seq < b.revokedSeq);
    for (const e of events.filter(x => x.type === 'connector.step_taken')) {
      const b = bindings.get(e.data?.bindingId);
      if (!live(b, e.seq) || !CONNECTOR_BUILD_CLIENTS.includes(b.client) || !b.scopes.includes('build') || b.grantId !== e.data.grantId) return false;
    }
    for (const e of events.filter(x => x.type === 'connector.note_added')) {
      const b = bindings.get(e.data?.bindingId);
      if (!live(b, e.seq) || b.client !== e.data.client || !b.scopes.includes('note')) return false;
    }
    const refused = new Set();
    for (const e of events.filter(x => x.type === 'connector.refused')) {
      const d = e.data, key = canonical([d.bindingId, d.attemptId, d.code]);
      if (!bindings.has(d.bindingId) || !TOOLS.some(t => t.name === d.tool) || !Object.hasOwn(ERRORS, d.code) || refused.has(key) ||
          !(d.attemptId === null || (r.attempts ?? []).some(a => a.id === d.attemptId))) return false;
      refused.add(key);
    }
    return true;
  });
}

// CONNECTOR_STEP: only attempts on the card's Codex connection are connector attempts, each recorded as one; per attempt,
// step_taken events only after its attempt.sent, with the attempt's epoch and grant, starting from the packet's start
// bytes; the first is no re-take and every later one is a re-take by the same session with a higher lease number and no
// write in between; no step taken by a session the person retired for this job; what a client reported is screened; and the
// attempt's own connector record matches its events and carries no lease hash.
export function connectorStepsValid(r) {
  return family('CONNECTOR_STEP', async () => {
    const p = r.recoveryTrial, events = r.events;
    for (const e of events) if (e.type === 'connector.step_taken' && !hasFields(e.data, CONNECTOR_EVENTS[e.type])) return false;
    // A session is retired from the fence that retired it on, for every later step of this job.
    const retiredAt = new Map();
    for (const e of events) {
      const session = e.type === 'connector.writer_fenced' ? e.data?.retiredSessionSha256 : null;
      if (session && !retiredAt.has(session)) retiredAt.set(session, e.seq);
    }
    const attempts = r.attempts ?? [];
    for (const e of events.filter(x => x.type === 'connector.step_taken')) {
      const at = attempts.find(a => a.id === e.data.attemptId);
      if (!at || at.connectionId !== p.codex) return false;
    }
    for (const a of attempts) {
      if (a.connectionId !== p.codex) {
        if (['lane', 'connectorClient', 'connector'].some(name => Object.hasOwn(a, name))) return false;
        continue;
      }
      if (a.lane !== 'connector' || a.connectorClient !== 'codex' || !Object.hasOwn(a, 'connector')) return false;
      const sent = naming(events, 'attempt.sent', a.id);
      const takes = naming(events, 'connector.step_taken', a.id);
      if (sent.length !== 1) return false;
      if (!takes.length) {
        if (a.connector !== null) return false;
        continue;
      }
      // A take and at most RETAKES_PER_STEP re-takes, as the engine allows.
      if (takes.length > 1 + RETAKES_PER_STEP) return false;
      const start = await startHashOf(a, attempts);
      for (const [i, t] of takes.entries()) {
        const d = t.data, first = takes[0].data;
        if (!(sent[0].seq < t.seq) || d.epoch !== a.epoch || d.grantId !== a.terminalGrantId || d.startHash !== start ||
            !isHex(d.inputsDigest) || d.inputsDigest !== first.inputsDigest || !isHex(d.sessionSha256) || d.retake !== (i > 0) ||
            !Number.isSafeInteger(d.leaseNo) || d.leaseNo < 1 || (i > 0 && (d.sessionSha256 !== first.sessionSha256 || d.leaseNo <= takes[i - 1].data.leaseNo)) ||
            d.deadline !== first.deadline || !isTime(d.deadline) || !isTime(d.expiresAt) || !isTime(d.checkedAt) ||
            !(d.reportedModel === null || reportedText(d.reportedModel, 'reported_model')) ||
            !(d.client === null || (hasFields(d.client, ['name', 'version']) && reportedText(d.client.name, 'hello_name') &&
              (d.client.version === null || reportedText(d.client.version, 'hello_version'))))) return false;
        if (retiredAt.has(d.sessionSha256) && retiredAt.get(d.sessionSha256) < t.seq) return false;
      }
      if (events.some(e => WRITES.includes(e.type) && e.data?.attemptId === a.id && e.seq < takes.at(-1).seq)) return false;
      const c = a.connector, last = takes.at(-1).data;
      if (!plain(c) || Object.hasOwn(c, 'leaseSha256') || c.bindingId !== last.bindingId || c.sessionSha256 !== last.sessionSha256 ||
          c.leaseNo !== last.leaseNo || c.epoch !== last.epoch || c.grantId !== last.grantId || c.startHash !== last.startHash ||
          c.inputsDigest !== last.inputsDigest || c.deadline !== last.deadline || canonical(c.client ?? null) !== canonical(last.client) ||
          (c.reportedModel ?? null) !== last.reportedModel) return false;
      const saves = naming(events, 'connector.file_saved', a.id);
      if (c.saves !== saves.length || (saves.length && c.savedHash !== saves.at(-1).data.hash)) return false;
      const [finish] = naming(events, 'connector.finish_requested', a.id);
      if (finish ? c.finishHash !== finish.data.hash || c.finishRequestedAt !== finish.data.checkedAt : (c.finishRequestedAt ?? null) !== null) return false;
    }
    return true;
  });
}

// CONNECTOR_WRITE: saves numbered 1 to n, at most 64, each path one of the packet's editable files under its requirement
// revision; for every write W with P the attempt's previous renewal (take, recorded save or renewing checkpoint),
// W.checkedAt < P.expiresAt, W.checkedAt < the step's deadline and W.checkedAt <= W.at; each renewal's expiry at most
// min(checkedAt + 20 minutes, deadline); a renewing checkpoint at least 2 minutes after the previous renewal; each step's
// deadline within its grant's expiry and the first consent plus the card's minutes; a reported stop is followed by its fence
// and a fence names the saved fingerprint and a retired session only as the design says; no write after the attempt's fence
// (a fenced attempt cannot write); and every connector attempt that ended fenced, failed, uncertain or late has its fence
// event or its late record.
export function connectorWritesValid(r) {
  return family('CONNECTOR_WRITE', () => {
    const p = r.recoveryTrial, events = r.events;
    const own = ['connector.file_saved', 'connector.checkpoint', 'connector.stop_reported', 'connector.writer_fenced'];
    for (const e of events) if (own.includes(e.type) && !hasFields(e.data, CONNECTOR_EVENTS[e.type])) return false;
    const attempts = r.attempts ?? [];
    for (const e of events.filter(x => own.includes(x.type))) {
      if (!attempts.some(a => a.id === e.data.attemptId && a.connectionId === p.codex)) return false;
    }
    for (const a of attempts.filter(x => x.connectionId === p.codex)) {
      const mine = events.filter(e => e.data?.attemptId === a.id && (RENEWALS.includes(e.type) || WRITES.includes(e.type) || e.type === 'connector.writer_fenced'));
      const fences = mine.filter(e => e.type === 'connector.writer_fenced');
      const fence = fences[0];
      if (fences.length > 1 || (fence && mine.some(e => WRITES.includes(e.type) && e.seq > fence.seq))) return false;
      const saves = mine.filter(e => e.type === 'connector.file_saved');
      const editable = a.packet?.source?.editableFiles;
      if (saves.length > LIMITS.savesPerStep || !Array.isArray(editable)) return false;
      for (const [i, s] of saves.entries()) {
        const d = s.data;
        if (d.saveNo !== i + 1 || !editable.includes(d.path) || !isHex(d.fileSha256) || !isHex(d.hash) ||
            d.requirementRevision !== a.packet.requirementRevision) return false;
      }
      for (const t of mine.filter(e => e.type === 'connector.step_taken')) {
        const grant = (r.grants ?? []).find(g => g.id === t.data.grantId);
        if (!isTime(t.data.deadline) || time(t.data.deadline) > deadlineBound(r, grant)) return false;
      }
      let previous = null, step = null;
      for (const e of mine) {
        if (e.type === 'connector.writer_fenced') continue;
        const d = e.data, checked = time(d.checkedAt);
        if (!isTime(d.checkedAt) || !isTime(e.at) || !(checked <= time(e.at))) return false;
        if (e.type === 'connector.step_taken') {
          if (!(checked < time(d.deadline)) || (previous && !(checked < time(previous.data.expiresAt)))) return false;
          step = e;
        } else {
          if (!previous || !step || !(checked < time(previous.data.expiresAt)) || !(checked < time(step.data.deadline))) return false;
        }
        if (e.type === 'connector.checkpoint') {
          if (!(checked >= time(previous.data.checkedAt) + LIMITS.renewAtMostEveryMinutes * MINUTE) ||
              d.hash !== savedBefore(events, a.id, e.seq)) return false;
        }
        if (RENEWALS.includes(e.type)) {
          if (!isTime(d.expiresAt) || time(d.expiresAt) > Math.min(checked + LIMITS.leaseMinutes * MINUTE, time(step.data.deadline))) return false;
          previous = e;
        }
      }
      const stops = mine.filter(e => e.type === 'connector.stop_reported');
      if (stops.length > 1 || stops.some(s => !STOP_REASONS.includes(s.data.reason) || !(s.data.detailNoteId === null || isId(s.data.detailNoteId)) ||
          !fence || fence.data.kind !== 'stop_reported' || !(s.seq < fence.seq))) return false;
      if (fence) {
        const d = fence.data;
        const taken = naming(events, 'connector.step_taken', a.id).filter(t => t.seq < fence.seq);
        const retire = RETIRING.includes(d.kind) && taken.length > 0;
        if (!FENCE_KINDS.includes(d.kind) || !isId(d.by) || !Number.isSafeInteger(d.epoch) || !(d.epoch > a.epoch) ||
            d.hash !== savedBefore(events, a.id, fence.seq) ||
            (d.kind === 'stop_reported' && !stops.length) ||
            d.retiredSessionSha256 !== (retire ? taken.at(-1).data.sessionSha256 : null)) return false;
      }
      const late = events.some(e => e.type === 'attempt.late' && e.data?.attemptId === a.id);
      if (['fenced', 'failed', 'uncertain'].includes(a.state) && !fence) return false;
      if (a.state === 'late' && !fence && !late) return false;
    }
    return true;
  });
}

// CONNECTOR_API_AFTER_LIMIT (the lead rule of 2026-12-05, rows 2 and 3): on a card whose OpenAI API is the alternate, the
// person may hand the job to that alternate from the hold where the card's Codex steps are used. Each connector.api_after_limit
// event holds the contract's fields; names the card's alternate and a Codex attempt; was recorded by the person who approved
// the job (a consent.given before it names that person, so never the system or a connection); comes after the hold it acts
// on, the last job.paused before it, connector_step_limit and naming the same attempt, with no Retry, Resume, Stop, decision,
// hand-off, dispatch or consent between them (HOLD_ENDS); acts on each hold at most once; and no Codex attempt is dispatched
// after it. The hold is one the engine makes (src/jobs.js #connectorHandOn and #prepare): every Codex step the card allows was
// dispatched before it, and it names the last of them.
// The alternate's own attempts come only after such a choice or a fence of kind api_instead (CONNECTOR_CARD).
export function connectorApiAfterLimitValid(r) {
  return family('CONNECTOR_API_AFTER_LIMIT', () => {
    const p = r.recoveryTrial, events = r.events, attempts = r.attempts ?? [];
    const chosen = new Set();
    for (const e of events.filter(x => x.type === 'connector.api_after_limit')) {
      const d = e.data;
      if (!hasFields(d, CONNECTOR_EVENTS[e.type])) return false;
      if (p.apiAlternate === null || d.connectionId !== p.apiAlternate) return false;
      if (attempts.find(a => a.id === d.attemptId)?.connectionId !== p.codex) return false;
      if (!events.some(c => c.type === 'consent.given' && c.data?.by === d.by && c.seq < e.seq)) return false;
      const hold = events.filter(x => x.type === 'job.paused' && x.seq < e.seq).at(-1);
      if (hold?.data?.reason !== 'connector_step_limit' || hold.data.attemptId !== d.attemptId) return false;
      const named = intentOf(events, hold.data.attemptId).seq;
      const used = attempts.filter(a => a.connectionId === p.codex && intentOf(events, a.id)?.seq < hold.seq);
      if (used.length !== p.maxCodexSteps || used.some(a => intentOf(events, a.id).seq > named)) return false;
      if (chosen.has(hold.seq)) return false;
      chosen.add(hold.seq);
      if (events.some(x => HOLD_ENDS.includes(x.type) && x.seq > hold.seq && x.seq < e.seq)) return false;
      if (attempts.some(a => a.connectionId === p.codex && !((intentOf(events, a.id)?.seq ?? Infinity) < e.seq))) return false;
    }
    return true;
  });
}

// The reply the engine composed from a finished connector step (design 3.6): canonical JSON with the attempt's ack token,
// the candidate built from the recorded bytes, the fixed note, no claims, and, when the packet continues a hand-off, the
// context taken from the packet. Null when the output is anything else.
function composedOutput(a) {
  if (typeof a.output !== 'string') return null;
  const v = JSON.parse(a.output);
  const ctx = a.packet?.continuation;
  if (!plain(v) || canonical(v) !== a.output || v.ack !== a.ackToken || typeof v.candidate !== 'string' || v.notes !== CONNECTOR_OUTPUT_NOTES ||
      canonical(v.claims) !== '[]') return null;
  const context = ctx ? { priorAttemptId: ctx.priorAttemptId, baselineDigest: ctx.baselineDigest, requirementRevision: a.packet.requirementRevision } : null;
  if (!hasFields(v, ['ack', 'candidate', 'notes', 'claims', ...(context ? ['contextUse'] : [])]) ||
      (context && canonical(v.contextUse) !== canonical(context))) return null;
  return v;
}

// CONNECTOR_FINISH: a connector attempt without a finish request authors nothing and was never applied; with one, at most
// one, whose hash is the last save's (or the start bytes' with no saves) and whose reply the engine composed from exactly
// those bytes; then, once settled, exactly one ending matches: (a) the version it added, whose bytes and per-file hashes are
// the saved ones; (b) the approved files returned unchanged; (c) an unchanged continuation or an identical red resubmission;
// (d) an identical resubmission of an earlier version; (e) a late record, such as after a Stop that overtook the finish; or
// (f) an invalid output with its context hold. A version is required only in case (a).
export function connectorFinishesValid(r) {
  return family('CONNECTOR_FINISH', async () => {
    const p = r.recoveryTrial, events = r.events, candidates = r.candidates ?? [];
    for (const e of events) if (e.type === 'connector.finish_requested' && !hasFields(e.data, CONNECTOR_EVENTS[e.type])) return false;
    const endings = ['candidate.identical_approved', 'candidate.continued_unchanged', 'candidate.identical_red'];
    for (const a of (r.attempts ?? []).filter(x => x.connectionId === p.codex)) {
      const finishes = naming(events, 'connector.finish_requested', a.id);
      const authored = candidates.filter(c => c.attemptId === a.id);
      const marked = events.filter(e => endings.includes(e.type) && e.data?.attemptId === a.id);
      if (!finishes.length) {
        if (authored.length || marked.length || a.state === 'executed' || (a.output ?? null) !== null) return false;
        continue;
      }
      const [finish] = finishes, d = finish.data;
      const saves = naming(events, 'connector.file_saved', a.id).filter(s => s.seq < finish.seq);
      const taken = naming(events, 'connector.step_taken', a.id).filter(t => t.seq < finish.seq);
      if (finishes.length > 1 || !taken.length || !isHex(d.hash) || d.hash !== savedBefore(events, a.id, finish.seq) ||
          d.saves !== saves.length || !isTime(d.checkedAt)) return false;
      const settled = a.state !== 'sent' && a.state !== 'fenced';
      if (!settled) {
        if (authored.length || marked.length || (a.output ?? null) !== null) return false;
        continue;
      }
      // An output the engine stored cut at its bound (outputTruncated) cannot be read back; the ending rules below still bind
      // the finish hash to the recorded bytes.
      const output = a.outputTruncated === true ? undefined : composedOutput(a);
      if (output === null || (output && await sha256Hex(output.candidate) !== d.hash)) return false;
      const after = type => events.filter(e => e.type === type && e.data?.attemptId === a.id && e.seq > finish.seq);
      const approved = await sha256Hex(projectCandidate(a.packet.project));
      const lastSaved = new Map(saves.map(s => [s.data.path, s.data.fileSha256]));
      let added = false;
      if (authored.length === 1) {
        const [c] = authored;
        const event = events.find(e => e.type === 'candidate.added' && e.data?.version === c.version && e.data?.hash === c.hash);
        let files = null;
        try { files = JSON.parse(c.content); } catch { files = null; }
        added = a.state === 'executed' && Boolean(event) && event.seq > finish.seq && c.hash === d.hash && (!output || output.candidate === c.content) &&
          plain(files) && (await Promise.all([...lastSaved].map(async ([path, sha]) => typeof files[path] === 'string' &&
            await sha256Hex(files[path]) === sha))).every(Boolean);
      }
      const identicalApproved = after('candidate.identical_approved');
      const restored = a.state === 'executed' && identicalApproved.length === 1 && identicalApproved[0].data.hash === approved && d.hash === approved;
      const unchanged = [...after('candidate.continued_unchanged'), ...after('candidate.identical_red')];
      const continued = a.state === 'executed' && unchanged.length === 1 && unchanged[0].data.hash === d.hash &&
        candidates.some(c => c.version === unchanged[0].data.version && c.hash === d.hash);
      const resubmitted = a.state === 'executed' && !unchanged.length && (r.failedApproaches ?? []).some(f => f.source === 'attempt ' + a.id &&
        f.failure === 'identical to the current version') && candidates.some(c => c.attemptId !== a.id && c.hash === d.hash);
      const lateRecords = naming(events, 'attempt.late', a.id);
      const late = a.state === 'late' && lateRecords.length === 1 && lateRecords[0].seq > finish.seq;
      const invalid = a.state === 'invalid_output' && events.some(e => e.type === 'job.paused' && e.seq > finish.seq &&
        ['project_context_mismatch', 'handoff_context_mismatch'].includes(e.data?.reason));
      const matched = [added, restored, continued, resubmitted, late, invalid].filter(Boolean).length;
      // Exactly one ending, and no record of another: a version, a marker or a late record that no matched ending explains
      // is refused.
      if (matched !== 1 || (!added && authored.length) || (!restored && identicalApproved.length) || (!continued && unchanged.length) ||
          (!late && lateRecords.length) || marked.length !== identicalApproved.length + unchanged.length) return false;
    }
    return true;
  });
}

// The API requests on a connector card (design 3.10, CONNECTOR_DRAFT): the cloud card's request rules with apiOf(p) as the
// API worker (CLOUD_REQUEST), and for every attempt that continues a carried draft, where that draft came from: a draft the
// managed Claude Code primary wrote is its complete capture (CLOUD_REQUEST, as on the cloud card), and a draft a connector
// attempt wrote is that writer's last save before its fence and before this attempt (CONNECTOR_DRAFT). Only the card's API
// worker and reviewer may carry a cloud request.
export async function connectorRequestsValid(r) {
  let reason = 'CLOUD_REQUEST';
  try {
    const p = r.recoveryTrial, api = apiOf(p), events = r.events, attempts = r.attempts;
    for (const a of attempts) {
      const packet = a.packet, draft = packet?.continuation?.unfinishedDraft;
      reason = 'CLOUD_REQUEST';
      if (a.connectionId !== api && a.connectionId !== p.reviewer) {
        if (a.cloudInputs || a.cloudRequest) return fail(reason);
      } else {
        const inputs = a.cloudInputs, record = a.cloudRequest, role = a.action === 'review' ? 'reviewer' : 'replacement';
        if (a.connectionId !== (role === 'reviewer' ? p.reviewer : api) || !inputs || !record || !packet?.project ||
            inputs.format !== CLOUD_INPUTS || record.format !== CLOUD_INPUTS || inputs.role !== role || record.role !== role ||
            canonical(Object.keys(inputs).filter(k => !['format', 'role'].includes(k)).sort()) !== canonical([...APPROVED_INPUTS[role]].sort())) return fail(reason);
        const request = cloudRequest(inputs);
        const tests = Object.fromEntries(JSON.parse(packet.project.files['spiralmesh-project.json']).commands.map(([, script]) => [script, packet.project.files[script]]));
        const approved = await sha256Hex(projectCandidate(packet.project));
        const queued = events.find(e => e.type === 'attempt.queued' && e.data?.attemptId === a.id);
        if (await digest(inputs) !== record.inputsDigest || requestDigest(request) !== record.requestDigest ||
            queued?.data?.inputsDigest !== record.inputsDigest || queued.data.requestDigest !== record.requestDigest ||
            a.promptBytes !== utf8(request.system) + utf8(request.user) + OVERHEAD_TOKENS ||
            record.snapshotSha256 !== inputs.snapshotSha256 || record.requirementRevision !== inputs.requirementRevision ||
            inputs.request !== packet.goal || canonical(inputs.examples) !== canonical(packet.criteria) || inputs.requirementRevision !== packet.requirementRevision ||
            canonical(Object.keys(inputs.editableFiles).sort()) !== canonical([...packet.source.editableFiles].sort()) ||
            await sha256Hex(canonical(inputs.editableFiles)) !== inputs.snapshotSha256 || canonical(inputs.protectedTests) !== canonical(tests) ||
            inputs.snapshotSha256 !== (packet.candidate?.hash ?? draft?.hash ?? approved) ||
            (role === 'reviewer' && inputs.reviewBinding !== packet.reviewBundle?.binding) ||
            (['acknowledged', 'executed'].includes(a.state) && a.modelAdmission?.approved !== (role === 'reviewer' ? p.reviewerModel : p.replacementModel))) return fail(reason);
      }
      if (!draft) continue;
      const writer = attempts.find(x => x.id === draft.attemptId);
      const intent = intentOf(events, a.id);
      if (writer && p.firstLane === 'claude_code' && writer.connectionId === p.primary) {
        // The managed primary's draft is its complete capture, as on the cloud card.
        reason = a.connectionId === api ? 'CLOUD_REQUEST' : 'CONNECTOR_DRAFT';
        const capture = events.findLast(e => e.type === 'terminal.files_captured' && e.data?.attemptId === writer.id);
        if (capture?.data?.status !== 'captured' || capture.data.hash !== draft.hash) return fail(reason);
        continue;
      }
      reason = 'CONNECTOR_DRAFT';
      if (!writer || writer.connectionId !== p.codex || !intent) return fail(reason);
      const fence = events.find(e => e.type === 'connector.writer_fenced' && e.data?.attemptId === writer.id);
      const bound = Math.min(intent.seq, fence ? fence.seq : Infinity);
      const save = naming(events, 'connector.file_saved', writer.id).filter(e => e.seq < bound).at(-1);
      if (!save || save.data.hash !== draft.hash || save.data.requirementRevision !== draft.requirementRevision ||
          (!packet.candidate && a.cloudInputs && a.cloudInputs.snapshotSha256 !== save.data.hash) ||
          events.some(e => DRAFT_WRITES.includes(e.type) && e.data?.attemptId !== writer.id && e.seq > save.seq && e.seq < intent.seq)) return fail(reason);
    }
    return OK;
  } catch {
    return fail(reason);
  }
}

// CONNECTOR_NOTES: the receipt keeps each note's id, kind, binding, client, attempt, time, length and SHA-256, and never its
// text; at most 20 notes of kind note, at most 10 from one binding, each text once per binding; at most one stop detail per
// attempt; lengths within 2,000 (note) and 300 (stop detail); ids unique; each note named by exactly one connector.note_added
// event that records the same values; and each reported stop's detail is a stop-detail note of that attempt.
export function connectorNotesValid(r) {
  const reason = 'CONNECTOR_NOTES';
  try {
    const notes = r.connectorNotes, events = r.events, attempts = r.attempts ?? [];
    if (!Array.isArray(notes)) return fail(reason);
    const added = events.filter(e => e.type === 'connector.note_added');
    if (added.some(e => !hasFields(e.data, CONNECTOR_EVENTS['connector.note_added'])) || added.length !== notes.length) return fail(reason);
    const ids = new Set(), perBinding = new Map(), texts = new Set(), stopDetails = new Set();
    let count = 0;
    for (const n of notes) {
      if (!hasFields(n, CONNECTOR_NOTE_FIELDS) || !isId(n.id) || ids.has(n.id) || !NOTE_KINDS.includes(n.kind) || !CONNECTOR_CLIENTS.includes(n.client) ||
          !isId(n.bindingId) || !isTime(n.at) || !isHex(n.sha256) || !Number.isSafeInteger(n.chars) || n.chars < 1) return fail(reason);
      ids.add(n.id);
      if (n.kind === 'note') {
        const same = canonical([n.bindingId, n.sha256]);
        if (n.chars > LIMITS.noteChars || texts.has(same) || !(n.attemptId === null || attempts.some(a => a.id === n.attemptId))) return fail(reason);
        texts.add(same);
        count += 1;
        perBinding.set(n.bindingId, (perBinding.get(n.bindingId) ?? 0) + 1);
      } else {
        if (n.chars > LIMITS.stopDetailChars || !attempts.some(a => a.id === n.attemptId) || stopDetails.has(n.attemptId)) return fail(reason);
        stopDetails.add(n.attemptId);
      }
      const named = added.filter(e => e.data.noteId === n.id);
      if (named.length !== 1 || canonical(named[0].data) !== canonical({ noteId: n.id, kind: n.kind, bindingId: n.bindingId, client: n.client,
        attemptId: n.attemptId, sha256: n.sha256, chars: n.chars })) return fail(reason);
    }
    if (count > LIMITS.notesPerJob || [...perBinding.values()].some(n => n > LIMITS.notesPerBinding)) return fail(reason);
    const stops = events.filter(e => e.type === 'connector.stop_reported');
    for (const e of stops) {
      const id = e.data?.detailNoteId;
      if (id !== null && !notes.some(n => n.id === id && n.kind === 'stop_detail' && n.attemptId === e.data.attemptId)) return fail(reason);
    }
    for (const n of notes) if (n.kind === 'stop_detail' && stops.filter(e => e.data?.detailNoteId === n.id).length !== 1) return fail(reason);
    return OK;
  } catch {
    return fail(reason);
  }
}

// The attempts that contributed to a version: its authors up to that version (a person's own edit excepted), every attempt
// whose saves or captures came before it, and those that continued it unchanged or resubmitted it (src/jobs.js
// independentSourceReviewer, with connector saves among the saves).
function contributorsOf(r, version) {
  const ids = new Set((r.candidates ?? []).filter(c => c.version <= version.version &&
    !(c.attemptId === null && !c.connectionId && c.authorPrincipal?.startsWith('person:'))).map(c => c.attemptId));
  const latest = r.events.find(e => e.type === 'candidate.added' && e.data?.version === version.version);
  for (const e of r.events) {
    if ((!latest || e.seq < latest.seq) && DRAFT_EVENTS.includes(e.type)) ids.add(e.data?.attemptId);
    if (['candidate.continued_unchanged', 'candidate.identical_red'].includes(e.type) && e.data?.version <= version.version) ids.add(e.data.attemptId);
  }
  return ids;
}

// CONNECTOR_INDEPENDENCE: every counted review of a version with a connector contributor has a reviewer whose company, taken
// from the receipt's connection and never from any AI input, differs from each connector contributor's company (recorded on
// its attempt, and the company of its connection), a different connection and principal, and no connector contributor whose
// recorded reported model, or whose recorded client name's family, points to the reviewer's company.
export function connectorIndependenceValid(r) {
  return family('CONNECTOR_INDEPENDENCE', () => {
    const conns = new Map((r.connections ?? []).map(c => [c.id, c]));
    const attempts = r.attempts ?? [];
    for (const review of (r.reviews ?? []).filter(v => v.countsAsIndependent === true)) {
      const version = (r.candidates ?? []).find(c => c.version === review.version && c.hash === review.candidateHash);
      const reviewing = attempts.find(a => a.id === review.attemptId && a.action === 'review');
      if (!version || !reviewing) return false;
      const contributors = [...contributorsOf(r, version)].map(id => attempts.find(a => a.id === id));
      if (contributors.some(a => !a)) return false;
      const connectorContributors = contributors.filter(a => a.lane === 'connector');
      if (!connectorContributors.length) continue;
      const reviewer = conns.get(reviewing.connectionId);
      const reviewerCompany = companyOf(reviewer);
      if (!reviewerCompany) return false;
      for (const a of connectorContributors) {
        const contributor = conns.get(a.connectionId);
        const company = companyOf(contributor);
        if (!company || a.company !== company || company === reviewerCompany || contributor.id === reviewer.id ||
            contributor.principalId === reviewer.principalId) return false;
        const takes = naming(r.events, 'connector.step_taken', a.id).map(e => e.data);
        const reported = [a.connector?.reportedModel, ...takes.map(t => t.reportedModel)];
        const names = [a.connector?.client?.name, ...takes.map(t => t.client?.name)];
        if (reported.some(model => reportedCompanyHint(model) === reviewerCompany) ||
            names.some(name => typeof name === 'string' && COMPANY_OF_CLIENT[clientFamily(name)] === reviewerCompany)) return false;
      }
    }
    return true;
  });
}

// The verifier entry point (design 3.10): src/jobs.js verifyReceipt calls it for an rc-connector-v1 card with the trial
// record (the job.created or job.draft_revised policy), the primary's attempts after its counted build (the trial block's
// later) and {routes: CLOUD_ROUTE}. Returns {ok: true}, or {ok: false, reason, trusted: false} with the first family that
// refuses.
export async function connectorReceiptChecks(r, record, later, ctx) {
  try {
    if (!r || !isConnectorCard(r.recoveryTrial) || !Array.isArray(r.events) || !Array.isArray(r.attempts)) return fail('CONNECTOR_CARD');
    if (r.events.some(e => typeof e?.type === 'string' && e.type.startsWith('connector.') && !Object.hasOwn(CONNECTOR_EVENTS, e.type))) return fail('CONNECTOR_SCOPE');
  } catch {
    return fail('CONNECTOR_CARD');
  }
  for (const check of [() => connectorCardValid(r, record, later, ctx), () => connectorBindingsValid(r), () => connectorStepsValid(r),
    () => connectorWritesValid(r), () => connectorApiAfterLimitValid(r), () => connectorFinishesValid(r), () => connectorRequestsValid(r),
    () => connectorNotesValid(r), () => connectorIndependenceValid(r)]) {
    const result = await check();
    if (!result.ok) return result;
  }
  return OK;
}
