// Local SpiralMesh service: the job engine behind a small HTTP API and the web page.
// - Loopback only. The Host header must name this loopback address and port, and a browser Origin must too.
// - The person is whoever opened the launch link printed at start. It sets an HttpOnly, SameSite=Strict
//   session cookie. An AI or another local program without that link cannot consent, decide or stop. In Beta 1 the
//   link signs in once (security review F01): it is printed and handed to the browser as a program argument, so a
//   copy read later must be useless.
// - Owner POSTs need JSON and an Idempotency-Key. The claim is written to disk before the operation runs, scoped
//   to the person. The same key and body never run twice: a repeat returns the current state of what the first
//   request touched, even after a restart. The same key with a different body is refused (409).
// - Keys go in once (POST /api/connections) and are never returned. Log lines pass through the vault's redact.
// - Callbacks authenticate with credentials scoped to a single attempt. The project connector, which the person's own Codex
//   or Claude Code starts, authenticates with a ticket scoped to one approved job (src/connector-service.js); no ticket
//   reaches an owner route, which needs the launch link's cookie.
import http from 'node:http';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { CLOUD_ROUTE, JobEngine, JobRefused, KEY_SHAPE, codexRecoveryRequest, verifyReceipt } from './jobs.js';
import { LOCAL_BASE_URL, LOCAL_ORIGIN } from './local-service.js';
import { MemoryVault } from './vault.js';
import { MemoryStore, FileStore } from './store.js';
import { createFakeWorker } from './adapters/fake.js';
import { openaiCompat, ollama, anthropic } from './adapters/models.js';

import { CATALOG_FILES, legacyCatalogFiles } from './catalog-project.js';
import { prepareCatalogWitness, witnessAllows, witnessJob, witnessCaps } from './catalog-witness.js';
import { siteZip } from './site-zip.js';
import { createPreviewService } from './preview-service.js';
import { createConnectorService } from './connector-service.js';
import { openSharedProject } from './shared-project.js';
import { canonical, openBrain, normalizeSource, sameSource, sourceSummary } from './brain.js';
import { article11Link } from './article11-link.js';
import { openShare } from './brain-share.js';

import { brainRunner, homeWithUnheld } from './brain-runner.js';
import { openClaudeWindow } from './brain-claude-window.js';
import { codexWorkFolderState, connectorPaths, makeCodexWorkFolder } from './connector-setup.js';
import { CONNECTOR_CLIENTS, CONNECT_AIS_TEXTS, STOP_THEN, apiOf, isConnectorCard, managedCodexCard } from './connector-protocol.js';
import { AttemptFiles } from './attempt-files.js';
import { recoveryService, rcExample, claudeApiKey, claudeEarlierCardRefusal, claudeStartTerms } from './source-recovery-service.js';
import { recoveryReadiness } from './source-recovery-setup.js';
import { claudePayerBinding, claudeReadiness, inspectClaude } from './native-claude-setup.js';
import { claudeChoiceCard, claudeProvider, claudeSignInLabel } from './native-claude-contract.js';
import { createRecoverySetupActions } from './recovery-setup-actions.js';
import { openReviewerQualification } from './reviewer-qualification.js';

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const STATIC = { '/participants.js':['participants.js','text/javascript; charset=utf-8'], '/cortex.js':['cortex.js','text/javascript; charset=utf-8'], '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/developer-ui.js': ['developer-ui.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 600_000;
// release: the public release this build belongs to, which the Beta 1 footer names before the package version (Beta 1.1, design 1, R8).
export const PRODUCT = { name: 'SpiralMesh', edition: 'local', version: '1.2.0-rc.2', release: 'Beta 1.2 RC2' };

const STATUS_FOR = {
  IDEMPOTENCY_CONFLICT: 409, CONNECTOR_JOBS_FULL: 409, STALE_STEP: 409,
  NOT_A_PERSON: 403, NO_SUCH_JOB: 404, NO_SUCH_CONNECTION: 404, NO_SUCH_ATTEMPT: 404, NO_SUCH_DECISION: 404, NO_SUCH_NOTE: 404,
  REVISION_REQUIRED: 428, MODEL_NOT_PINNED: 409,
  FUNDING_MODE_MISMATCH: 409,
  DRAFT_ALREADY_STARTED: 409, STALE_REVISION: 409, CONSENT_MISMATCH: 409, CONSENT_USED: 409, JOB_STOPPED: 409, JOB_CLOSED: 409, JOB_NOT_STOPPED: 409,
  JOB_NOT_PAUSED: 409, CONNECTION_IN_USE: 409, STALE_RESULT: 409, NOT_WAITING: 409, BAD_TOKEN: 403,
};

// SPIRALMESH no longer connects a ChatGPT plan or starts Codex (src/customer-native-route.js). A plan connection is refused,
// and so is the Start of a card from an earlier release whose first AI is Codex on a ChatGPT plan, before anything is
// checked, prepared, consented or launched. A request that would make such a card, or revise a draft into one
// (src/jobs.js codexRecoveryRequest), is refused before any draft is made or changed, and so is a revision of such a card.
const chatgptPlanRemoved = () => ({ __status: 403, payload: { error: 'CHATGPT_PLAN_REMOVED',
  detail: 'SPIRALMESH no longer connects a ChatGPT plan. Connect an API key, a local model, or Codex or Claude Code in your own app under Connect AIs instead.' } });
const codexRouteRemoved = () => ({ __status: 409, payload: { error: 'CODEX_ROUTE_REMOVED',
  detail: 'SPIRALMESH no longer starts Codex. This job\'s card names Codex on a ChatGPT plan as its first AI, so it cannot start. Start a new job and choose another route.' } });
const codexCardRefused = () => ({ __status: 409, payload: { error: 'CODEX_ROUTE_REMOVED',
  detail: 'SPIRALMESH no longer starts Codex, so it makes no job card whose first AI is Codex on a ChatGPT plan. Choose another first AI.' } });
// A card from an earlier release whose first AI is Codex on a ChatGPT plan: every recovery card whose first AI is not Claude
// Code. Before cards named their first AI's provider (primaryProvider), Codex was the only first AI, so a card that names no
// provider is one too (beta.10 phase 1 review: Agree and start once recorded consent for such a draft). A connector card
// (rc-connector-v1) is never one, whatever its first AI: its Codex is the person's own app, which SPIRALMESH never starts,
// and it follows its own policy (src/connector-protocol.js managedCodexCard, which answers as Phase 1's rule on every other
// value).
const codexCard = managedCodexCard;
// A connector card whose first AI is Codex in the person's own app: SPIRALMESH starts no AI on it. Its Agree is plain consent
// after verifyConnectorConsent, and its Start is refused (RECOVERY_SCOPE).
const codexFirstCard = policy => isConnectorCard(policy) && policy.firstLane !== 'claude_code';
// The cards on which Agree and start starts Claude Code: the local and cloud cards, and a connector card whose first AI is
// Claude Code started by SPIRALMESH.
const startsClaudeCode = policy => ['rc-native-local-v1', 'rc-native-cloud-v1'].includes(policy?.policy) ||
  (isConnectorCard(policy) && policy.firstLane === 'claude_code');
const noAiStarted = () => ({ __status: 409, payload: { error: 'RECOVERY_SCOPE', detail: 'This job\'s card names no AI that SPIRALMESH starts.' } });
// Critique G7 (THE_BRIDGE's rule for item 4: in Beta 1, SPIRALMESH starts no Codex process): the launcher of the older
// shared-project hand-off in Beta 1. It refuses before any Codex check or start, so neither the owner's Start nor an
// automatic hand-off approved earlier, outside Beta 1, starts Codex; approving a new automatic hand-off in Beta 1 is refused
// up front (the approve-automatic route below). Outside Beta 1 the hand-off keeps its own.
const beta1StartsNoCodex = async () => { throw Object.assign(new Error('BETA1_STARTS_NO_CODEX'), { code: 'BETA1_STARTS_NO_CODEX', status: 409 }); };
// Beta 1.1 (design 1, R7): in Beta 1 the earlier workbench starts no Claude Code. Its two routes that reach the Start
// (native-recovery, and consent with startNative or on a recovery card) answer this in place of their route check, so
// Claude Code is not asked for its status and no key is read. Outside Beta 1 both routes keep their check.
const beta1StartsNoClaude = () => ({ __status: 409, payload: { error: 'BETA1_STARTS_NO_CLAUDE' } });

export const DEMO_STAND_INS = [
  { label: 'Stand-in builder', persona: 'stand-in-builder', fakeScript: {} },
  { label: 'Stand-in checker', persona: 'stand-in-checker', fakeScript: {} },
  { label: 'Stand-in backup', persona: 'stand-in-backup', fakeScript: {} },
  { label: 'Stand-in checker that goes offline', persona: 'stand-in-offline', fakeScript: { unavailable: true } },
  { label: 'Stand-in strict builder (never agrees)', persona: 'stand-in-strict-builder', fakeScript: { alwaysFail: true } },
  { label: 'Stand-in strict checker (never agrees)', persona: 'stand-in-strict-checker', fakeScript: { alwaysFail: true } },
];

// JobEngine restores saved work at startup. The practice app uses its request history
// for replay, but must not recover an ordinary job, sign-in, saved note or connection.
class PracticeStore extends FileStore {
  async load() {
    const state = await super.load();
    if (state && (state.settings || Object.keys(state.projects).length || Object.keys(state.jobs).length ||
        Object.values(state.connections).some(c => c.kind !== 'fake' || c.keyHandle ||
          !DEMO_STAND_INS.some(sample => sample.label === c.label))))
      throw Error('ISOLATED_REHEARSAL_ONLY');
    return state;
  }
}

// A custom --data-dir must not switch a saved exercise into an ordinary workspace.
// Check both the requested path and its destination, including a renamed practice folder.
export function checkOrdinaryProfile(dataDir) {
  if (!dataDir) return;
  const folder = path.resolve(dataDir);
  const reserved = dir => dir.split(path.sep).some(part => part.toLowerCase() === '.spiralmesh-practice');
  if (reserved(folder) || (lstatSync(folder, { throwIfNoEntry:false }) &&
      (reserved(realpathSync.native(folder)) || lstatSync(path.join(folder, 'connector-rehearsal'), { throwIfNoEntry:false }))))
    throw Error('ISOLATED_REHEARSAL_ONLY');
}

export async function createApp(opts = {}) {
  // Refuse a mixed profile before loading a job, looking for a shared project or opening a Brain.
  const rehearsal = opts.rehearsal;
  const practiceAction = rehearsal ? (await import('./practice-actions.js')).practiceAction : null;
  if (rehearsal) {
    if (opts.offlineOnly !== true || opts.beta1 !== true || !opts.dataDir || opts.recordView || opts.witnessKey ||
        opts.reviewerQualification || opts.store || opts.vault || opts.launchOnce === false ||
        opts.shareTransport || opts.shareSeats || opts.shareKey ||
        !(await import('./connector-rehearsal.js')).isRehearsalFor(rehearsal, opts.dataDir))
      throw Error('ISOLATED_REHEARSAL_ONLY');
  } else checkOrdinaryProfile(opts.dataDir);
  if (opts.recordView && (!opts.offlineOnly || !opts.store || opts.dataDir || opts.demo || opts.witnessKey))
    throw Error('A recorded job requires an isolated offline store.');
  if (opts.reviewerQualification && (!opts.projectWorkspace || !opts.dataDir || opts.offlineOnly || opts.witnessKey || opts.recordView))
    throw Error('The reviewer qualification runs only in the project workspace.');
  const vault = opts.vault ?? new MemoryVault();
  const store = rehearsal ? new PracticeStore(opts.dataDir) :
    opts.store ?? (opts.dataDir ? new FileStore(opts.dataDir) : new MemoryStore());
  const fake = createFakeWorker();
  const preview = createPreviewService();
  const authChecks = new Map();
  // No ChatGPT plan worker: SPIRALMESH no longer connects a ChatGPT plan, and an injected plan session is not used.
  const workers = opts.offlineOnly ? { fake } : {
    ...(opts.workers ?? { fake, openai_compat: openaiCompat, ollama, anthropic }),
  };
  const sessions = new Set();
  const launchToken = opts.launchToken ?? randomBytes(24).toString('hex');
  // Security review F01 (THE_BRIDGE's hardening directive, 2026-12-08): in Beta 1 the launch link signs in once. Any
  // program under the owner's Windows account can read it from the console or a process argument; a second sign-in
  // from it would be a silent second owner. A restart prints a new link.
  const launchOnce = opts.launchOnce ?? Boolean(opts.beta1);
  let launchUsed = false;
  const log = opts.log ?? ((line) => process.stdout.write(line + '\n'));
  const say = (line) => log(vault.redact(line));
  const attemptFiles = opts.projectWorkspace && opts.dataDir && !opts.offlineOnly && !opts.witnessKey ? new AttemptFiles(opts.dataDir) : null;
  const engine = new JobEngine({
    personVerifier: async (ctx) => (typeof ctx === 'string' && sessions.has(ctx) ? { ok: true, personId: 'owner' } : { ok: false }),
    workers, vault, store, attemptFiles, clock: opts.clock, newId: opts.newId, defaults: opts.defaults,
  });
  if (opts.witnessKey && (opts.offlineOnly || opts.demo || await store.load())) {
    throw Error('The attended run requires an empty store and dedicated mode.');
  }
  await engine.init();
  // The older shared-project reader can load a token and contact a different local service.
  const sharedProject = !rehearsal && opts.projectWorkspace && opts.dataDir && !opts.recordView && !opts.witnessKey
    ? openSharedProject(opts.dataDir, opts.readProjectContext, opts.beta1 ? beta1StartsNoCodex : opts.prepareCodexHandoff, access => readCompletedWork(access),
      (taskId, from, to) => (brain ? brain.revisionCarried(taskId, from, to) : from === to)) : null;
  // The Beta 1 Shared Brain (src/brain.js): the owner's goal, projects, plans and decisions. Only a Beta 1 launch opens it
  // (bin/spiralmesh.mjs --beta1); without a data folder it lives in memory. Its routes sit behind the person's session.
  const hosted = Boolean(opts.beta1 && opts.dataDir && opts.projectWorkspace && !opts.witnessKey && !opts.recordView &&
    !opts.reviewerQualification && !opts.offlineOnly && !opts.provisioned && !rehearsal && !opts.shareTransport);
  let share=null;
  const mayExecute = id => {
    if (!hosted) return true;
    try { return share?.canExecute(id)===true; } catch { return false; }
  };
  const checkOnline = async id => {
    if (!hosted) return true;
    try { return await share.readyForWork(id) && mayExecute(id); } catch { return false; }
  };
  const heldWork = () => ({__status:409,payload:{error:'SHARE_PAUSED',detail:'Check Article 11 and renew sharing before starting work.'}});
  const brain = opts.beta1 && !opts.recordView && !opts.witnessKey ? openBrain(opts.dataDir ?? null, {mayExecute,rehearsal:Boolean(opts.rehearsal),participants:!!opts.dataDir && !opts.offlineOnly && !opts.rehearsal}) : null;
  // OI-0146 item 6: sharing starts off for every project. Only practice has a bundled simulated Connector.
  // S2: it reads the brain's own history, never writes it, to mirror saved, checked and finished to a task's holder.
  // It asks the brain whether the project's records still match their history and which tasks SPIRALMESH holds (7a,
  // the work view's held): no step goes from records that do not match, and a held task's steps wait. With C1, every
  // hold and its lift (brain.work.holds) feed the hold mirror: a held task this PC handed out is held on the Connector too.
  share = brain && opts.dataDir ? openShare(opts.dataDir, { hosted, transport: rehearsal?.transport ?? opts.shareTransport ?? null,
    key: rehearsal?.key ?? opts.shareKey ?? null,
    local: { requireApproval: Boolean(hosted || rehearsal || opts.provisioned), rehearsal:Boolean(rehearsal), approval(id) {
      const v = brain.project(id);
      if (v.plan.state !== 'approved') return null;
      const e = v.decisions.findLast(d => d.kind === 'plan-approved');
      const receipt = e && brain.receipt(id,e.id);
      if (!receipt || !v.integrity.ok || !v.plan.goalCurrent || receipt.plan.revision !== v.plan.revision ||
          receipt.plan.sha256 !== v.plan.sha256 || receipt.project.id !== id || receipt.approvedBy !== 'owner')
        throw Object.assign(Error('SHARE_APPROVAL_STALE'), { code:'SHARE_APPROVAL_STALE',status:409 });
      return { receipt, tasks:v.plan.tasks.map(t=>t.id), decisions:v.decisions.map(d=>[d.id,d.replacedBy??null,d.event]) };
    }, mark: () => brain.work.lastEvent(), events: id => brain.work.milestoneEvents(id), intact: id => brain.integrity(id).ok === true,
      held: id => (brain.work.view(id)?.tasks ?? []).filter(task => task.held).map(task => task.id), holds: id => brain.work.holds(id) },
    seats: rehearsal?.seats ?? opts.shareSeats ?? null }) : null;
  // S2: after a result is saved on this PC (a save is where saved, checked and finished arise), each shared project with
  // a step due on a handed-off task tells its holder (src/brain-share.js mirror). 7a with C1: after an AI's report and
  // after the owner lifts a hold, so a hold and its lift reach the Connector at once. It never holds up the work and never
  // runs at startup; with the Connector away the step waits here, and any later sync sends what is due. close() lets
  // the ones under way end first.
  const mirroring = new Set();
  function mirrorShared() {
    if (!share) return;
    try {
      for (const id of share.projects()) {
        const run = share.mirror(id).catch(error => log('Sharing: a milestone waits (' + (error?.code ?? 'fault') + ').'))
          .finally(() => mirroring.delete(run));
        mirroring.add(run);
      }
    } catch (error) { log('Sharing: a milestone waits (' + (error?.code ?? 'fault') + ').'); }
  }
  // Slice 2 (Work): the runner that hands an approved plan's tasks to Codex and rings the owner's own Claude window
  // (src/brain-runner.js). It needs a data folder for the two seats' local tickets.
  // A review window (--offline-only) runs no AI work, so it has no runner and no seat tickets.
  // Route (ii) (THE_BRIDGE's item 4): Beta 1 gives the runner no Codex launcher, so Codex works in a chat in the person's own
  // Codex app (the codex-app route) and SPIRALMESH starts no Codex process. A test or journey that passes a stand-in
  // launcher (prepareCodexWork) stays on the codex-exec route.
  const workRunner = brain && opts.dataDir && !opts.offlineOnly ? brainRunner(brain, { dataDir: opts.dataDir, mayExecute, checkOnline,
    prepareCodex: opts.prepareCodexWork ?? null,
    openClaude: opts.openClaudeWindow ?? openClaudeWindow, checkSource: id => sourceVerdict(id),
    // Beta 1.1 (design 1, R3): the developer option (bin/spiralmesh.mjs --claude-ring). No request and no screen sets it.
    claudeRing: opts.claudeRing === true,
    ...(opts.workWaitMs ? { waitMs: opts.workWaitMs } : {}), ...(opts.workStall ? { stall: opts.workStall } : {}),
    // A test's own clock for the runner (which window counts as gone); the product never sets it.
    ...(opts.workNow ? { now: opts.workNow } : {}) }) : null;
  // Lease loss is an interruption, never a fabricated decision by the owner.
  // Synchronous guards protect saves and handoffs between ticks, including wake from sleep.
  const guardRunning = () => { if (hosted) workRunner?.guardRunning(); };
  // The installed launcher always chooses the pinned provider. The engineering
  // fixture factory exists only for in-process tests with ephemeral keys.
  const login = (!opts.distribution && opts.fixtureLogin) || article11Link;
  const link = hosted ? login(session=>{ share.setSession(session); guardRunning(); }) : null;
  const leaseWatch = hosted ? setInterval(guardRunning,500).unref() : null;
  const withLive = view => (view && !view.__status && view.project ? { ...view, live: workRunner ? workRunner.live() : null } : view);
  // Route (ii) (Tally's ruling 2): where the SPIRALMESH Codex folder goes, in the person's profile folder (opts.profileDir
  // stands for it in tests, which pass a temporary folder), and what the owner's screen shows before he presses the button:
  // the folder's path, whether it exists, and whether it holds this build's file. The path holds the Windows account name,
  // so it is worked out again whenever it is needed and never stored.
  const codexPaths = () => connectorPaths({ dataDir: opts.dataDir, ...(opts.profileDir ? { home: opts.profileDir } : {}) });
  const codexFolderView = () => { try { return codexWorkFolderState(codexPaths()); } catch { return null; } };
  // The finished Beta 1 work an owner's completedRead permit names (src/shared-project.js readCompleted): only work
  // that continued this very project, with the receipt and result the permit names. Read-only.
  function readCompletedWork(access) {
    const refuse = () => Object.assign(new Error('PROJECT_READ_NOT_GRANTED'), { code: 'PROJECT_READ_NOT_GRANTED', status: 403 });
    if (!brain) throw refuse();
    const read = brain.work.finishedRead(access.project);
    const result = read.results.find(item => item.sha256 === access.resultSha256);
    // Only the owner-selected finished project, receipt and result, and only work that continued this project at the
    // revision the permit names (which the reader has already matched to the live project).
    if (read.receiptId !== access.receiptId || !result || read.currentProject?.taskId !== access.taskId ||
        read.currentProject?.revision !== access.revision) throw refuse();
    return { project: read.project, result, receipt: read.receipt, receiptId: read.receiptId,
      receiptDownloadSha256: read.receiptDownloadSha256, workDecisions: read.decisions, continued: read.currentProject };
  }

  // The owner's current project, read through the existing shared-project reader (src/shared-project.js ownerView): its
  // decisions in their own words, and the saved file its owner selected for the next AI (the continuation's input
  // draft). Codex's check of the first Slice 2 build (Relay RMSG-7f29406a): a Beta 1 plan can continue from these.
  async function readCurrentProject() {
    if (!sharedProject) return { available: false, code: 'CURRENT_PROJECT_NOT_CONNECTED' };
    let view;
    try { view = await sharedProject.ownerView(); }
    catch (error) { return { available: false, code: error?.code === 'PROJECT_STOPPED' ? 'CURRENT_PROJECT_STOPPED' : 'CURRENT_PROJECT_UNAVAILABLE' }; }
    // The owner's reader answers a stopped or inactive project without an error (src/shared-project.js view: stopped and
    // project.status). It stays readable to him, but no plan starts or continues from it (Codex, Relay RMSG-29f6fd3f).
    if (view.stopped || view.context.project.status !== 'active') return { available: false, code: 'CURRENT_PROJECT_STOPPED' };
    const project = view.context.project;
    const grant = view.continuation;
    let draft = grant ? view.drafts.find(item => item.path === grant.path && item.sha256 === grant.sourceSha256) : null;
    let savedBy = grant?.from, selectedUnder = project.revision;
    if (!draft) {
      // The owner's selection survives a decision that moved the revision on: the same exact bytes, named with the
      // revision they were selected under (Codex, Relay RMSG-1e538d63), and only while the file is still the project's.
      const selected = sharedProject.selectedDraft();
      if (selected && view.context.work.artifacts.some(item => item.path === selected.path)) {
        draft = selected; savedBy = selected.from; selectedUnder = selected.selectedUnder;
      }
    }
    try {
      return { available: true, project: normalizeSource({ kind: 'connector-project', taskId: project.task_id, title: project.title,
        revision: project.revision, decisions: (project.decisions ?? []).map(({ id, text, check }) => ({ id, text, ...(check ? { check } : {}) })),
        file: draft ? { path: draft.path, sha256: draft.sha256, bytes: Buffer.byteLength(draft.text), text: draft.text, savedBy, selectedUnder } : null }) };
    } catch { return { available: false, code: 'CURRENT_PROJECT_UNREADABLE' }; }
  }
  // What a carry card showed the owner, as one digest (Codex, RMSG-3243e4bb).
  const carryReview = (project, permits) => createHash('sha256').update(canonical({ source: sourceSummary(project), permits })).digest('hex');
  // Before an approval or a hand-off: the bound project must still be exactly what the owner started from.
  async function sourceVerdict(projectId) {
    const bound = brain.sourceOf(projectId);
    if (!bound) return { ok: true };
    const now = await readCurrentProject();
    if (!now.available) return { ok: false, code: now.code === 'CURRENT_PROJECT_STOPPED' ? 'CURRENT_PROJECT_STOPPED' : 'CURRENT_PROJECT_UNAVAILABLE' };
    return sameSource(bound, now.project) ? { ok: true } : { ok: false, code: 'CURRENT_PROJECT_CHANGED' };
  }
  // The bounded reviewer qualification runner exists only when the app was launched with its two settings (bin/spiralmesh.mjs).
  // It has no page; its two routes below answer 404 without it.
  const qualification = opts.reviewerQualification ? await openReviewerQualification({ ...opts.reviewerQualification, dataDir: opts.dataDir,
    engine, vault, workers, clock: opts.clock }) : null;
  // The project connector's side of the app (src/connector-service.js): its loopback routes, the owner-only ticket files, the
  // hello map and Connect AIs. It starts when the server listens and writes the stopped marker at a clean close. The key
  // screen it gives the hello fields is the engine's: the vault's saved keys and the key shapes.
  const connectors = opts.projectWorkspace && opts.dataDir && !opts.offlineOnly && !opts.witnessKey
    ? createConnectorService({ dataDir: opts.dataDir, engine, clock: () => engine.clock(), log: say,
      secretIn: text => vault.containsSecret(text) || KEY_SHAPE.test(text) }) : null;
  let witnessRoles = null;
  // A Start checks Claude Code with the person's sign-in choice (claudeSignIn and apiKey), through the Start's payer binding
  // (payer, src/native-claude-setup.js claudePayerBinding); the setup page reads setupReadiness below. claudeLaunch holds
  // this check's credential environment and helper commands for the Start's launch alone (src/native-claude.js
  // superviseClaude startCheck): the Start passes it on in memory, and it never reaches the page, a log or a receipt.
  // SPIRALMESH no longer starts Codex, so neither readiness passes on a Codex or ChatGPT plan item.
  async function customerReadiness(refresh, {claudeSignIn = null, apiKey = null, payer = null} = {}) {
    const [{codex, ...readiness}, claude] = await Promise.all([recoveryReadiness(refresh),inspectClaude({choice:claudeSignIn,apiKey,payer})]);
    return {...readiness, claude:claude.result, claudeLaunch:{env:claude.env, helpers:claude.helpers}};
  }
  // The setup page's check (GET /api/source-recovery/readiness; beta.9 review, finding 2). claude is the readiness of the
  // sign-in the person picked (engine.claudeSignInPick), checked as a Start checks that pick: with My Anthropic API key,
  // Claude Code is asked with the Anthropic key SPIRALMESH holds for the cloud reviewer. With no pick it checks no route and
  // says so. claudeLogin is apart: Claude Code's own sign-in on this PC, checked with no choice and no key from SPIRALMESH
  // and named without billing words, so a sign-in Claude Code reports by itself is never shown as the pick or as who bills
  // a job. Nothing here is cached, so a new pick or a new or forgotten key shows at the next read.
  async function setupReadiness(refresh) {
    const pick = engine.claudeSignInPick();
    const claudeChecks = async () => {
      const own = await claudeReadiness({});
      return {own, picked:pick ? await claudeReadiness({choice:pick, apiKey:pick === 'api_key' ? heldReviewerKey : null}) : null};
    };
    const [{codex, ...readiness}, {own, picked}] = await Promise.all([recoveryReadiness(refresh), claudeChecks()]);
    return {...readiness, claude:picked ?? unpickedClaude(own), claudeLogin:ownClaudeLogin(own)};
  }
  // The key a Start with My Anthropic API key gives Claude Code is the cloud card's reviewer key
  // (src/source-recovery-service.js claudeApiKey). Before any card, the page checks with the key the vault holds for a
  // configured cloud reviewer connection, the one a cloud card names: the cloud route's Anthropic model at its billing
  // endpoint, with a trusted price, for review only. The key goes only to Claude Code's status check, in memory.
  async function heldReviewerKey() {
    const spec = CLOUD_ROUTE.reviewer;
    for (const conn of Object.values(engine.state.connections)) {
      if (conn.removed || conn.kind !== spec.kind || conn.model !== spec.model || conn.baseUrl !== spec.baseUrl || conn.costBound !== 'trusted' ||
          conn.capabilities?.length !== 1 || conn.capabilities[0] !== 'review' || !conn.keyHandle) continue;
      try { if (await vault.has(conn.keyHandle)) return await vault.use(conn.keyHandle); }
      catch { /* That key is gone; another configured reviewer may hold one. */ }
    }
    return null;
  }
  // With no pick yet the page's Claude Code item asks for one; a missing client still says so first.
  const unpickedClaude = own => own.available ? {available:true, signedIn:false, version:own.version, digest:own.digest, model:own.model,
    subscriptionType:null, signIn:null, choice:null, code:'CLAUDE_SIGN_IN_CHOICE', detail:CONNECT_AIS_TEXTS.claudeSignInChoice} : own;
  // What Claude Code reports by itself, apart from the pick, without billing words. A reason it cannot be used (a routing
  // override, an expired or unknown login) keeps its own words.
  function ownClaudeLogin(own) {
    const label = own.signedIn ? claudeSignInLabel(own.signIn) : null;
    return {available:own.available, signedIn:own.signedIn, label, code:own.code,
      detail:label ? 'Without a key from SPIRALMESH, Claude Code reports '+label+'.' :
        own.code === 'CLAUDE_SIGN_IN_REQUIRED' ? 'Without a key from SPIRALMESH, Claude Code reports no sign-in.' : own.detail};
  }
  // A Claude Code card made before the sign-in choice keeps its usage-credits confirmation, checked first with its own
  // words; then the Start's sign-in terms (src/source-recovery-service.js claudeStartTerms) and Claude Code itself. Such a
  // card is also held to the exact sign-in rule it was approved with (claudeEarlierCardRefusal, null on every other card),
  // as the Start holds it: the variables in SPIRALMESH's environment before Claude Code is checked, and the sign-in Claude
  // Code reports once it is checked, so Agree and start records no consent that the Start would then refuse.
  // claudeKey is the request's one key supplier (src/source-recovery-service.js claudeApiKey), which the route passes on to
  // the Start: the key this check reads is the only key the launch can get. payer is the request's one payer binding
  // (src/native-claude-setup.js claudePayerBinding): this check is the first to read Claude Code's sign-in through it, so it
  // binds who pays, and the route passes it on to the Start, whose checks, launch-time readings and launch claim are all
  // held to it (beta.9 recheck: the Start once took a later reading as its first).
  async function verifyCustomerRoute(id, body, claudeKey, payer) {
    const job = engine.state.jobs[id];
    const policy = job?.recoveryTrial;
    if (codexCard(policy)) return codexRouteRemoved();
    if (policy?.primaryProvider === claudeProvider) {
      if (!claudeChoiceCard(policy) && body.subscriptionOnlyConfirmed !== true)
        return {__status:409,payload:{error:'SUBSCRIPTION_CHECK',detail:'Verify paid usage credits are off in your Claude account before starting.'}};
      const terms = claudeStartTerms(job, body);
      if (terms.refusal) return terms.refusal;
      const earlierVariables = claudeEarlierCardRefusal(job, null);
      if (earlierVariables) return earlierVariables;
      const claude = await claudeReadiness({choice:terms.choice, apiKey:terms.choice === 'api_key' ? claudeKey ?? claudeApiKey(engine, job) : null, payer});
      const earlier = claudeEarlierCardRefusal(job, claude);
      if (earlier) return earlier;
      return claude.signedIn ? null : {__status:409,payload:{error:claude.code ?? 'CLAUDE_SIGN_IN_REQUIRED',detail:claude.detail}};
    }
    return null;
  }
  // The Claude Code Start exists under the same conditions as before: a project workspace with a data folder, not offline and
  // not the attended witness run. A Start never takes an attempt that a connector lease holds.
  const recovery = connectors && recoveryService({engine,attemptFiles,connectors,readiness:customerReadiness});
  const setupAction = recovery && createRecoverySetupActions();
  // Connect AIs (design 6.1): whether each of the two API keys a card can need is held now, from the vault in memory. connected:
  // a connection made for that role holds its key; rekey: else the connection for that role that takes the key again (after a
  // restart or a Forget), or null when there is none.
  async function apiKeyState() {
    const state = async (spec, capability) => {
      const made = Object.values(engine.state.connections).filter(conn => !conn.removed && conn.kind === spec.kind &&
        conn.model === spec.model && conn.baseUrl === spec.baseUrl && conn.costBound === 'trusted' &&
        conn.capabilities?.length === 1 && conn.capabilities[0] === capability);
      for (const conn of made) if (conn.keyHandle && await vault.has(conn.keyHandle)) return { connected: true, rekey: null };
      return { connected: false, rekey: made[0]?.id ?? null };
    };
    return { openai: await state(CLOUD_ROUTE.replacement, 'build'), anthropic: await state(CLOUD_ROUTE.reviewer, 'review') };
  }
  let creatingWitness = false;
  if (opts.witnessKey) {
    const sid = randomBytes(24).toString('hex');
    sessions.add(sid);
    try { witnessRoles = await prepareCatalogWitness(engine, sid, opts.witnessKey); }
    finally { sessions.delete(sid); }
  }
  if (opts.demo) {
    const sid = randomBytes(16).toString('hex');
    sessions.add(sid);
    try {
      const have = new Set(engine.listConnections().map((c) => c.label));
      for (const s of DEMO_STAND_INS) if (!have.has(s.label)) await engine.addConnection(sid, { kind: 'fake', ...s, prices: { inputPerMTok: 0, outputPerMTok: 0 } });
    } finally { sessions.delete(sid); }
  }
  const files = {};
  for (const [route, [file, type]] of Object.entries(STATIC)) {
    try { files[route] = { body: readFileSync(path.join(UI_DIR, file)), type }; } catch { files[route] = null; }
  }
  let port = null;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      say(`error ${req.method} ${pathOnly(req.url)} ${String(e?.code ?? e?.message ?? e).slice(0, 120)}`);
      if (!res.headersSent) send(res, 500, { error: 'INTERNAL' });
    });
  });

  async function handle(req, res) {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host)) return send(res, 421, { error: 'WRONG_HOST' });
    const origin = req.headers.origin;
    if (origin && !hosts.map((h) => 'http://' + h).includes(origin)) return send(res, 403, { error: 'ORIGIN_REJECTED' });
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const p = url.pathname;
    // The page and the launch link may be opened from another app or page (a terminal, a chat window), which
    // browsers mark cross-site. The API may only be called from this page itself.
    const site = req.headers['sec-fetch-site'];
    if (p.startsWith('/api/') && site && !['same-origin', 'none'].includes(site)) return send(res, 403, { error: 'CROSS_SITE_REJECTED' });
    if (req.method === 'GET' && files[p] !== undefined) {
      if (!files[p]) return send(res, 404, { error: 'NOT_FOUND' });
      res.writeHead(200, { ...securityHeaders(), 'content-type': files[p].type, 'cache-control': 'no-store' });
      return res.end(files[p].body);
    }
    if (req.method === 'GET' && p === '/launch') {
      const t = Buffer.from(String(url.searchParams.get('t') ?? ''), 'utf8');
      const want = Buffer.from(launchToken, 'utf8');
      if (t.length !== want.length || !timingSafeEqual(t, want)) return send(res, 403, { error: 'BAD_LAUNCH_LINK', detail: 'use the link printed when the service started' });
      if (launchOnce && launchUsed) {
        // A browser that already holds this run's session goes to the page. No one else gets a session from a used link.
        const held = cookie(req.headers.cookie, 'sm_session_' + port);
        if (held && sessions.has(held)) {
          res.writeHead(303, { ...securityHeaders(), location: '/', 'cache-control': 'no-store' });
          return res.end();
        }
        return send(res, 403, { error: 'LAUNCH_LINK_USED', detail: rehearsal
          ? 'This link was already used. Close the practice window and double-click Practice.cmd in the same practice folder. Your work is saved.'
          : 'This link was already used to sign in. If that was not you, or your ' +
            'browser was closed, close the SPIRALMESH window and start SPIRALMESH again from its shortcut. Your work is saved.' });
      }
      launchUsed = true;
      const sid = randomBytes(24).toString('hex');
      sessions.add(sid);
      res.writeHead(303, { ...securityHeaders(), location: '/', 'set-cookie': `sm_session_${port}=${sid}; HttpOnly; SameSite=Strict; Path=/`, 'cache-control': 'no-store' });
      return res.end();
    }
    if (req.method === 'GET' && p === '/api/health') {
      return send(res, 200, { ok: true, product: PRODUCT, loopbackOnly: true, demo: Boolean(opts.demo), offlineOnly: Boolean(opts.offlineOnly), note: opts.offlineOnly ? 'Controlled review. Real provider access is disabled.' : 'Stand-in AIs make no model calls. Real AIs run on the jobs and handoffs you approve.' });
    }
    // Practice has only the project screen. Keep the old job, sign-in, setup and ticket APIs closed
    // even to a signed-in owner. The current-project status reports unavailable without opening a reader.
    if (rehearsal && p.startsWith('/api/') && !['/api/state','/api/project-options','/api/stop-all','/api/brain','/api/brain/goal',
        '/api/brain/current-project','/api/brain/projects'].includes(p) && !p.startsWith('/api/brain/projects/'))
      return send(res, 403, { error:'OFFLINE_ONLY' });
    if (opts.recordView && req.method !== 'GET')
      return send(res, 405, {error:'READ_ONLY_RECORD',detail:'This is a saved copy of a run.'});
    let body = null;
    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'JSON_ONLY' });
      try { body = await readJson(req); } catch (e) { return send(res, e.status ?? 400, { error: e.code ?? 'BAD_JSON' }); }
    }
    if (witnessRoles && req.method === 'POST' && !witnessAllows(p,body)) {
      return send(res,403,{error:'WITNESS_LIMIT',detail:'This one-job run allows consent, stop and closure within its original limits.'});
    }
    if (req.method === 'POST' && p === '/api/callback') return answer(res, () => engine.callback(body ?? {}));
    // The project connector's loopback routes (design 1.8): before the cookie check, after the Host, Origin and
    // Sec-Fetch-Site checks. A ticket or an install token authenticates them, never the launch link's cookie, and they reach
    // only the connector methods of the engine.
    if (p.startsWith('/api/connector/shared-project/')) {
      if (!sharedProject || req.method !== 'POST') return send(res,404,{error:'PROJECT_NOT_CONNECTED'});
      try {
        const out = await sharedProject.handle(p.slice('/api/connector/shared-project/'.length), req.headers, body);
        return send(res,200,out);
      } catch (e) { return send(res,e.status ?? 503,{error:e.status ? e.code : 'PROJECT_CONNECTION_UNAVAILABLE'}); }
    }
    // The Beta 1 work seats (src/brain-runner.js): a Claude window's or a Codex run's local ticket, never the cookie.
    if (p.startsWith('/api/connector/brain-work/')) {
      if (!workRunner || req.method !== 'POST') return send(res, 404, { error: 'WORK_NOT_OPEN' });
      try {
        const action = p.slice('/api/connector/brain-work/'.length);
        const out = await workRunner.handle(action, req.headers, body);
        if (action === 'save' || action === 'blocked') mirrorShared();
        return send(res, 200, out);
      }
      catch (e) { return send(res, e.status ?? 503, { error: e.status ? e.code : 'WORK_CONNECTION_UNAVAILABLE' }); }
    }
    if (p.startsWith('/api/connector/')) {
      if (!connectors) return send(res, 403, { error: 'CONNECTOR_UNAVAILABLE', detail: 'This SPIRALMESH window has no project connector.' });
      if (req.method !== 'POST') return send(res, 405, { error: 'METHOD' });
      const out = await connectors.handle(p, req.headers, body);
      return send(res, out.status, out.payload);
    }
    const sid = cookie(req.headers.cookie, 'sm_session_' + port);
    if (!sid || !sessions.has(sid)) return send(res, 401, { error: 'NOT_A_PERSON', detail: 'open the launch link printed when the service started' });
    if (req.method === 'POST' && (['/api/shared-project/start-handoff','/api/shared-project/assign','/api/shared-project/approve-automatic'].includes(p) ||
        (p.startsWith('/api/brain/') || p.startsWith('/api/article11/'))) && origin !== 'http://' + req.headers.host)
      return send(res,403,{error:'ORIGIN_REJECTED'});
    // Sign-in never enters the persistent idempotency log. An outstanding flow
    // is single-use and bound to this launch cookie plus its own browser nonce.
    if (req.method==='GET' && p==='/api/article11')
      return send(res,200,link?.status() ?? {state:'disabled',seats:[],available:false});
    if (req.method==='GET' && p==='/article11/signin') {
      if (req.headers.host==='127.0.0.1:'+port && (!site || site==='same-origin') &&
          link?.redirect(sid,url.searchParams.get('attempt'),res)) return;
      return send(res,403,{error:'SIGN_IN_EXPIRED'});
    }
    if (req.method==='POST' && p.startsWith('/api/article11/')) {
      if (!link || req.headers.host!=='127.0.0.1:'+port || !body || Array.isArray(body) || Object.keys(body).length ||
          !/^[A-Za-z0-9_.:-]{8,128}$/.test(req.headers['idempotency-key']??'')) return send(res,403,{error:'SIGN_IN_UNAVAILABLE'});
      if (p==='/api/article11/disconnect') return send(res,200,link.disconnect());
      if (p==='/api/article11/connect') {
        try { return send(res,200,await link.connect(sid)); }
        catch { return send(res,409,{error:'SIGN_IN_UNAVAILABLE'}); }
      }
      return send(res,404,{error:'BAD_ROUTE'});
    }
    if (req.method === 'GET' && p.startsWith('/api/shared-project/results/')) return downloadChecked(p, res);
    if (req.method === 'GET' && /^\/api\/brain\/projects\/P-[a-f0-9]{8}\/files\//.test(p)) return downloadWorkFile(p, res);
    if (req.method === 'GET' && p.includes('/artifacts/')) return artifact(p, res);
    if (opts.offlineOnly && req.method === 'POST' && (/^\/api\/connections\/[\w-]+\/key$/.test(p) ||
        (p === '/api/connections' && (body?.key || !['fake','manual'].includes(body?.kind))))) {
      return send(res, 403, { error: 'OFFLINE_ONLY', detail: 'This review build uses stand-ins. Real credentials and providers are disabled.' });
    }
    if (req.method === 'POST') {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || key.length < 8 || key.length > 128) return send(res, 400, { error: 'IDEMPOTENCY_KEY_REQUIRED' });
      if (/^\/api\/brain\/projects\/P-[a-f0-9]{8}\/(?:share\/cortex|work\/preview-card)$/.test(p) || p === '/api/verify' || p === '/api/project-check-preview' || /^\/api\/jobs\/[\w-]+\/requirement-check-preview$/.test(p)) {
        const out = await run(() => post(p, body, sid)); // reads only; nothing to claim
        return send(res, out.status, out.payload);
      }
      // The claim is on disk before the operation runs. A repeat never runs it again.
      const bodyHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      const claim = await engine.claimRequest(sid, { key, route: p, bodyHash });
      if (claim.state === 'conflict') return send(res, 409, { error: 'IDEMPOTENCY_CONFLICT' });
      if (claim.state === 'replay') {
        const out = await run(() => replay(p, claim.claim));
        return send(res, out.status, out.payload, { 'idempotent-replay': 'true' });
      }
      const out = await run(() => post(p, body, sid));
      await engine.finishRequest(sid, key, out.status >= 400 ? { status: out.status, error: out.payload?.error ?? 'ERROR' } : { status: out.status, ref: refOf(p, out.payload) });
      say(`${req.method} ${p} ${out.status}`);
      return send(res, out.status, out.payload);
    }
    if (req.method === 'GET') {
      const out = await run(() => get(p, url, sid));
      if (out.download) {
        res.writeHead(out.status, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${out.download}"`, 'cache-control': 'no-store' });
        return res.end(JSON.stringify(out.payload, null, 2));
      }
      return send(res, out.status, out.payload);
    }
    return send(res, 405, { error: 'METHOD' });
  }

  async function run(fn) {
    try {
      const r = await fn();
      if (r && r.__status) return { status: r.__status, payload: r.payload, download: r.download };
      return { status: 200, payload: r };
    } catch (e) {
      if (e instanceof JobRefused) return { status: STATUS_FOR[e.code] ?? 400, payload: { error: e.code, detail: e.detail } };
      if (e && e.code === 'BAD_CHECKS') return { status: 400, payload: { error: 'BAD_JOB', detail: e.message } };
      throw e;
    }
  }

  async function answer(res, fn) {
    const out = await run(fn);
    return send(res, out.status, out.payload);
  }

  // Sharing answers with its own refusal codes (SHARE_...); anything without one is a fault.
  async function shareCall(fn) {
    try { return await fn(); }
    catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('SHARE_') && error.status) return { __status: error.status, payload: { error: error.code } };
      throw error;
    }
  }
  // A project's sharing as this PC knows it; a project the Shared Brain does not hold has none.
  function shareRead(id) {
    const known = brainCall(() => brain.project(id));
    if (known.__status) return known;
    return share ? share.state(id) : { project: id, sharing: 'off', connector: false };
  }
  // Stop pauses work and sharing (OI-0146). Sharing stops on this PC inside share.stop's own call, even offline; the
  // Connector hears of it when it answers, and no Stop waits for that. Without always, only sharing that is on is stopped.
  function stopSharing(id, always = false) {
    const now = share?.state(id).sharing;
    if (!now || now === 'off' || now === 'ended' || (!always && now !== 'on')) return false;
    share.stop(id, 'owner').catch(error => log('Sharing: a Stop reaches the Connector later (' + (error?.code ?? 'fault') + ').'));
    return true;
  }

  // The Beta 1 Shared Brain answers with its own refusal codes; anything without one is a fault.
  function brainCall(fn) {
    if (!brain) return { __status: 404, payload: { error: 'BRAIN_NOT_OPEN' } };
    try { return fn(); }
    catch (error) {
      // A refusal about one of the owner's picked files names that file (OI-0132); no other refusal carries a detail.
      if (error?.status && typeof error.code === 'string') return { __status: error.status,
        payload: { error: error.code, ...(typeof error.detail === 'string' ? { detail: error.detail } : {}) } };
      throw error;
    }
  }

  // What a repeated request returns: the current state of what the first one touched, never a second run.
  async function replay(p, claim) {
    if (!claim.done) return { __status: 409, payload: { error: 'OUTCOME_UNKNOWN', detail: 'the first request with this key has not finished; read the job to see where it stands' } };
    // Route (ii): a repeat of the folder request gives the first answer again and never makes the folder a second time. The
    // record keeps only whether the first request made the folder (ruling 2), so the folder's path is worked out again.
    if (p === '/api/brain/codex-folder' && claim.result?.status < 400) return { folder: codexPaths().codexWork, made: claim.result.ref?.made === true };
    const shareAgain = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/share\//.exec(p);
    if (shareAgain && claim.result?.status < 400) return shareRead(shareAgain[1]);
    if (p.startsWith('/api/brain/') && claim.result?.status < 400) {
      const id = claim.result?.ref?.projectId;
      // S10: Home also lists a project whose Claude Code task lost its window (src/brain-runner.js homeWithUnheld).
      return brainCall(() => (id ? withLive(brain.project(id)) : homeWithUnheld(brain.view(), workRunner?.live().claudeUnheld ?? [])));
    }
    const r = claim.result ?? {};
    if (r.status >= 400) return { __status: r.status, payload: { error: r.error, detail: 'replay of a refused request' } };
    if (p === '/api/shared-project/assign' || p === '/api/shared-project/approve-automatic') return r.ref;
    if (p === '/api/shared-project/start-handoff') {
      const current = await sharedOwnerView();
      if (current.__status) return current;
      if (!current.launch || current.launch.assignmentId !== r.ref?.assignmentId ||
          current.launch.sourceSha256 !== r.ref?.sourceSha256)
        return {__status:409,payload:{error:'PROJECT_CHANGED_REOPEN'}};
      return current.launch;
    }
    if (p === '/api/shared-project/accept') {
      const accepted = await ownerResult(r.ref?.receiptId);
      return accepted ?? {__status:409,payload:{error:'PROJECT_CHANGED_REOPEN'}};
    }
    if (p.startsWith('/api/source-recovery/setup/')) return {state:'replayed',detail:'The original setup request was already handled. Choose Recheck setup for its current status.'};
    if (p === '/api/reviewer-qualification/send') return qualification ? qualification.status() : { __status: 404, payload: { error: 'NOT_FOUND' } };
    if (p === '/api/settings/claude-sign-in') return { claudeSignIn: engine.claudeSignInPick() };
    if (p === '/api/connect-ais/folder') return {state:'replayed',detail:'The original folder request was already handled. Open Connect AIs to see whether the folder is prepared.'};
    if (/^\/api\/jobs\/[\w-]+\/children$/.test(p)) {
      if (r.ref?.childId) return engine.view(r.ref.childId);
      return { __status: 409, payload: { error: 'OUTCOME_UNKNOWN', detail: 'The historical record does not identify the child job.' } };
    }
    if (p.endsWith('/revise-draft') && r.ref?.jobId) {
      const job = engine.view(r.ref.jobId);
      return { job, card: job.card };
    }
    let m = p.match(/^\/api\/jobs\/([\w-]+)\//);
    if (m) return engine.view(m[1]);
    if (p === '/api/jobs' && r.ref?.jobId) { const v = engine.view(r.ref.jobId); return { job: v, card: v.card }; }
    m = p.match(/^\/api\/connections\/([\w-]+)\//);
    const cid = m ? m[1] : r.ref?.connectionId;
    if (cid) return engine.listConnections().find((c) => c.id === cid) ?? { removed: cid };
    if (p === '/api/stop-all') return { stopped: r.ref?.stopped ?? [], projects: r.ref?.projects ?? [] };
    return { replayed: true };
  }

  function refOf(p, payload) {
    if (p === '/api/brain/goal') return { goalVersion: payload?.goal?.version ?? null };
    // Route (ii) (ruling 2): only whether the folder was made, never its path, which holds the Windows account name.
    if (p === '/api/brain/codex-folder') return { made: payload?.made === true };
    if (p === '/api/brain/projects' ||
        /^\/api\/brain\/projects\/P-[a-f0-9]{8}\/(plan|approve|reconcile|upgrade|carry|work\/(start|retry|stop|confirm-goal|ring|resume|answer|decide|hold-basis|lift-hold))$/.test(p))
      return { projectId: payload?.project?.id ?? null };
    if (p === '/api/shared-project/assign') return {assignmentId:payload.assignmentId};
    if (p === '/api/shared-project/approve-automatic') return {assignmentId:payload.assignmentId,approvalId:payload.approvalId};
    if (p === '/api/shared-project/start-handoff') return {assignmentId:payload.assignmentId,sourceSha256:payload.sourceSha256};
    if (p === '/api/shared-project/accept') return {receiptId:payload.receipt.receiptId};
    if (p === '/api/jobs' || p.endsWith('/revise-draft')) return { jobId: payload?.job?.id ?? null };
    if (p === '/api/connections') return { connectionId: payload?.id ?? null };
    if (p === '/api/stop-all') return { stopped: payload?.stopped ?? [], projects: payload?.projects ?? [] };
    if (/^\/api\/jobs\/[\w-]+\/children$/.test(p)) return { childId: payload?.id ?? null };
    return null;
  }

  const receiptBytes = receipt => Buffer.from(JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  function sharedFailure(error) {
    return {__status:error.status ?? 503,payload:{error:error.status ? error.code : 'PROJECT_CONNECTION_UNAVAILABLE'}};
  }
  async function sharedOwnerView() {
    if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
    try {
      const view = await sharedProject.ownerView();
      if (opts.offlineOnly && view.launch?.state === 'ready')
        view.launch = {...view.launch, state:'unavailable', available:false, reason:'This workspace is in offline verification mode.'};
      return view;
    } catch (error) { return sharedFailure(error); }
  }
  async function ownerResult(receiptId) {
    if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
    try { return await sharedProject.resultByReceipt(receiptId); }
    catch (error) { return sharedFailure(error); }
  }
  async function downloadChecked(route, res) {
    const match = /^\/api\/shared-project\/results\/([0-9a-f]{64})\/(file|receipt)$/.exec(route);
    if (!match) return send(res,404,{error:'ARTIFACT_NOT_FOUND'});
    const result = await ownerResult(match[1]);
    if (result?.__status) return send(res,result.__status,result.payload);
    if (!result) return send(res,404,{error:'ARTIFACT_NOT_FOUND'});
    const isFile = match[2] === 'file';
    const filename = isFile ? path.posix.basename(result.path).replace(/[^a-zA-Z0-9._-]/g,'_') : 'shared-project-receipt.json';
    const bytes = isFile ? Buffer.from(result.text,'utf8') : receiptBytes(result.receipt);
    if (isFile && createHash('sha256').update(bytes).digest('hex') !== result.sha256)
      return send(res,409,{error:'PROJECT_FILE_UNVERIFIED'});
    res.writeHead(200,{...securityHeaders(),'cache-control':'no-store','content-type':isFile ? 'application/octet-stream' : 'application/json; charset=utf-8',
      'content-disposition':'attachment; filename="' + filename + '"'});
    res.end(bytes);
  }
  // A saved work file, byte for byte, as the owner's download (Slice 2).
  function downloadWorkFile(p, res) {
    const match = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/files\/(T[0-9a-z]{1,10})\/([1-9][0-9]?)$/.exec(p);
    if (!brain || !match) return send(res, 404, { error: 'WORK_FILE_NOT_FOUND' });
    let file;
    try { file = brain.workFile(match[1], match[2], Number(match[3])); }
    catch (error) { return send(res, error.status ?? 500, { error: error.status ? error.code : 'WORK_FILE_NOT_FOUND' }); }
    const name = match[1] + '-' + match[2] + '-attempt-' + match[3] + '.md';
    res.writeHead(200, { ...securityHeaders(), 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="' + name + '"', 'x-spiralmesh-sha256': file.sha256 });
    res.end(Buffer.from(file.text, 'utf8'));
  }

  async function get(p, url, sid) {
    // Route (ii): the Shared Brain view carries the runner's live state, whose codexRoute says how Codex works in this run,
    // and on the codex-app route the SPIRALMESH Codex folder: its path, whether it exists and whether it holds this build's
    // file, so the owner sees the path before he presses the button (ruling 2).
    if (p === '/api/brain') return brainCall(() => {
      const live = workRunner?.live() ?? null;
      // S11: this is the read Home makes. It lists a project whose Claude Code task lost its window, as the project's own
      // read does (live.claudeUnheld). S10 had this on the answer to a repeated request only (above).
      return { ...homeWithUnheld(brain.view(), live?.claudeUnheld ?? []), live, codexFolder: live?.codexRoute === 'codex-app' ? codexFolderView() : null };
    });
    const shareView = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/share$/.exec(p);
    if (shareView) return shareRead(shareView[1]);
    // OI-0146 item 6a: the project's memory for the owner's Project Memory card, each record's latest version with its
    // status (src/project-memory.js current). Behind the owner's session like every route here; no seat reaches it.
    const memoryView = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/memory$/.exec(p);
    if (memoryView) return brainCall(() => brain.memoryView(memoryView[1], 'owner'));
    if (p === '/api/brain/current-project') {
      if (!brain) return { __status: 404, payload: { error: 'BRAIN_NOT_OPEN' } };
      const current = await readCurrentProject();
      return current.available ? { available: true, project: current.project } : { available: false, reason: current.code };
    }
    // Directive 010, part 3: what changed in the owner's current project since a plan started from it, for the carry card.
    const carryView = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/carry$/.exec(p);
    if (carryView) {
      if (!brain) return { __status: 404, payload: { error: 'BRAIN_NOT_OPEN' } };
      let bound;
      try { bound = brain.sourceOf(carryView[1]); } catch (error) { return { __status: error.status ?? 500, payload: { error: error.code ?? 'ERROR' } }; }
      if (!bound) return { continuing: false };
      const now = await readCurrentProject();
      if (!now.available) return { continuing: true, available: false, reason: now.code };
      if (now.project.taskId !== bound.taskId) return { continuing: true, available: true, changed: false, otherProject: true };
      if (sameSource(bound, now.project)) return { continuing: true, available: true, changed: false };
      const permits = sharedProject?.permitsFor(bound.taskId, bound.revision) ?? { carried: [], ending: [] };
      return { continuing: true, available: true, changed: true, current: now.project, from: { revision: bound.revision }, permits,
        review: carryReview(now.project, permits) };
    }
    let brainRoute = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})$/.exec(p);
    if (brainRoute) return brainCall(() => withLive(brain.project(brainRoute[1])));
    brainRoute = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/work-receipt$/.exec(p);
    if (brainRoute) return brainCall(() => ({ __status: 200, payload: brain.workReceipt(brainRoute[1]),
      download: 'spiralmesh-work-receipt-' + brainRoute[1] + '.json' }));
    brainRoute = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/receipts\/(D-[a-f0-9]{8})$/.exec(p);
    if (brainRoute) return brainCall(() => ({ __status: 200, payload: brain.receipt(brainRoute[1], brainRoute[2]),
      download: 'spiralmesh-receipt-' + brainRoute[2] + '.json' }));
    if (p === '/api/shared-project') return sharedOwnerView();
    if (p === '/api/reviewer-qualification') return qualification ? qualification.status() : { __status: 404, payload: { error: 'NOT_FOUND' } };
    if (opts.distribution && p.startsWith('/api/project-examples/')) return {__status:404,payload:{error:'NOT_FOUND'}};
    if (opts.projectWorkspace && p === '/api/project-examples/rc-recovery') return rcExample();
    if (opts.projectWorkspace && p === '/api/source-recovery/readiness') return recovery ? setupReadiness(url.searchParams.get('refresh')==='1') :
      {docker:{available:false},local:{available:false,detail:'Offline review mode.'},review:{detail:'Offline review mode.'}};
    // Connect AIs (design 6.1): in-memory state only, so the page can read it every few seconds without running Claude Code,
    // Docker or any other program. Docker and Claude Code come from the readiness route on load and on Recheck.
    if (p === '/api/connect-ais') {
      if (!connectors) return {__status:403,payload:{error:'OFFLINE_ONLY'}};
      return { ...await connectors.connectAis(), apiKeys: await apiKeyState() };
    }
    if (p === '/api/state') {
      const connections = await Promise.all(engine.listConnections().map(async connection => {
        const stored = engine.state.connections[connection.id];
        const hasKey = Boolean(stored.keyHandle && await vault.has(stored.keyHandle));
        const attempts = Object.values(engine.state.jobs).flatMap(job => job.attempts.filter(attempt =>
          attempt.connectionId === connection.id && !attempt.simulated && attempt.settledAt))
          .sort((a,b) => b.settledAt.localeCompare(a.settledAt));
        const observed = attempts[0];
        const access = hasKey ? authChecks.get(connection.id) : null;
        return { ...connection, hasKey,
          authentication: hasKey ? (access?.status ?? 'untested') : 'no_key',
          authenticationAt:access?.at ?? null,
          functionalTest:observed ? (observed.state==='executed' && observed.model ? 'recorded_model_reply' : 'last_attempt_'+observed.state) : 'not_run',
          functionalAt:observed?.settledAt ?? null };
      }));
      return {
        product: PRODUCT, demo: Boolean(opts.demo), offlineOnly: Boolean(opts.offlineOnly),
        ...(rehearsal ? { rehearsal:true, rehearsalCalls:rehearsal.counts() } : {}),
        // Beta 1.1 (design 1, R7): no Start by SPIRALMESH in Beta 1, so the page shows no Start box that would be refused.
        projectWorkspace: Boolean(opts.projectWorkspace), nativeStartAvailable: Boolean(recovery) && !opts.beta1,
        ...(sharedProject ? {sharedProject:true} : {}),
        ...(brain ? {beta1:true} : {}),
        localService: { baseUrl: LOCAL_BASE_URL, origin: LOCAL_ORIGIN },
        ...(opts.recordView ? {recordView:opts.recordView} : {}),
        ...(witnessRoles ? {catalogWitness:{...witnessRoles,caps:witnessCaps}} : {}),
        ...(opts.offlineOnly ? { standInCallsThisProcess: fake.calls.length } : {}),
        notes: engine.listNotes('default'), trustedPrices: engine.trustedPrices(),
        // How the person last chose that Claude Code signs in, or null before any pick (a preference, never a consent).
        claudeSignIn: engine.claudeSignInPick(),
        connections,
        jobs: Object.values(engine.state.jobs).map((j) => ({ id: j.id, parentId: j.parentId, goal: j.goal.slice(0, 200), status: j.status, updatedAt: j.updatedAt, revision: j.revision })).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)),
      };
    }
    if (opts.projectWorkspace && p === '/api/project-options') {
      const { DEVELOPER_REQUESTS } = await import('./developer-project.js');
      const { LINK_REQUEST } = await import('./offline-links.js');
      return { requests: DEVELOPER_REQUESTS, offlineLinkRequest:LINK_REQUEST, examples: opts.distribution?[]:['developer-seed-library','developer-tool-library'] };
    }
    if (opts.projectWorkspace && /^\/api\/project-examples\/(developer-seed-library|developer-tool-library|workshop-recovery)$/.test(p)) {
      const dir = path.join(UI_DIR, '..', 'examples', p.split('/').pop());
      const names = p.endsWith('/workshop-recovery') ? ['spiralmesh-project.json','first-guide.json','check-project.mjs'] :
        ['index.html','style.css','items.js','app.js','ui.js'];
      return { files: Object.fromEntries(names.map(name => [name,readFileSync(path.join(dir, name),'utf8')])) };
    }
    let m = p.match(/^\/api\/jobs\/([\w-]+)$/);
    if (m) {
      const job = engine.view(m[1]);
      if (job.status === 'draft') {
        const draft = engine.state.jobs[job.id];
        const builder = draft.roles.builder.connectionId;
        const checker = draft.roles.checker.connectionId;
        job.draftSpec = {
          goal: draft.goal, projectId: draft.projectId, criteria: draft.criteria, checks: draft.checks,
          ...(draft.catalog ? { catalog: structuredClone(draft.catalog) } : {}),
          ...(draft.projectId === 'static-project-repair' && draft.project ? { project: {files: draft.project.files, request:draft.project.request} } : {}),
          builder, checker, backups: draft.allowedConnections.filter(id => id !== builder && id !== checker),
          autoContinue: draft.autoContinue, saveLessons: draft.saveLessons,
          ...(draft.strictTotalSpend?{strictTotalSpend:true}:{}),
          carryForward: (draft.carryForward ?? []).map(note => note.id),
          caps: { maxCalls: draft.caps.maxCalls, maxMinutes: draft.caps.maxMinutes, maxRepairRounds: draft.caps.maxRepairRounds,
            maxCostUsd: draft.caps.maxCostMicros / 1e6 },
        };
      }
      return job;
    }
    m = p.match(/^\/api\/jobs\/([\w-]+)\/receipt$/);
    if (m) return { __status: 200, payload: await engine.receipt(m[1]), download: `spiralmesh-receipt-${m[1]}.json` };
    m = p.match(/^\/api\/jobs\/([\w-]+)\/checkpoint$/);
    if (m) return engine.checkpoint(m[1]);
    m = p.match(/^\/api\/jobs\/([\w-]+)\/attempts\/([\w-]+)\/prompt$/);
    if (m) return engine.manualPrompt(sid, m[1], m[2]);
    return { __status: 404, payload: { error: 'NOT_FOUND' } };
  }

  async function post(p, b, sid) {
    b = b ?? {};
    // Beta 1 Shared Brain writes. These routes are reached only through the person's own session (the cookie check above),
    // so the actor is the owner by construction; no request body can name another actor.
    if (p === '/api/brain/goal') {
      const out = brainCall(() => brain.setGoal(b, 'owner'));
      // Work under the earlier goal pauses: a Codex run on it is stopped and a Claude window holding it is told to wait.
      if (!out.__status) workRunner?.pauseCheck();
      return out;
    }
    // Directive 010 item 3: the names the owner's AIs chose, shown beside each product. Labels only.
    if (p === '/api/brain/names') return brainCall(() => brain.setNames(b, 'owner'));
    if (p === '/api/brain/projects') {
      if (rehearsal && (b.files !== undefined || b.from !== undefined))
        return { __status:403, payload:{ error:'OFFLINE_ONLY' } };
      // A continuation names the current project the owner's screen showed; the server reads it again and binds what
      // it reads, never text from the request.
      if (b && typeof b === 'object' && !Array.isArray(b) && b.from !== undefined) {
        const { from, ...ask } = b;
        if (!brain) return { __status: 404, payload: { error: 'BRAIN_NOT_OPEN' } };
        if (!from || typeof from !== 'object' || Object.keys(from).sort().join(',') !== 'revision,sha256,taskId')
          return { __status: 400, payload: { error: 'SOURCE_INVALID' } };
        const current = await readCurrentProject();
        if (!current.available) return { __status: 503, payload: { error: current.code } };
        const shown = current.project;
        if (from.taskId !== shown.taskId || from.revision !== shown.revision || from.sha256 !== (shown.file?.sha256 ?? null))
          return { __status: 409, payload: { error: 'CURRENT_PROJECT_CHANGED_REOPEN' } };
        return brainCall(() => brain.createProject(ask, 'owner', shown));
      }
      return brainCall(() => brain.createProject(b, 'owner'));
    }
    // Directive 010, part 3: the owner carries the change his screen showed. The server reads the current project again and
    // carries what it reads, never text from the request.
    const carryWrite = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/carry$/.exec(p);
    if (carryWrite) {
      if (!brain) return { __status: 404, payload: { error: 'BRAIN_NOT_OPEN' } };
      // Codex, RMSG-3243e4bb: the carry binds everything the screen showed (the project, its decisions with their checks, the
      // file's path, digest, author and selected-under, and the read permits) by one review digest; any difference returns
      // the owner to the preview.
      if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).join(',') !== 'review' || typeof b.review !== 'string' ||
          !/^[a-f0-9]{64}$/.test(b.review)) return { __status: 400, payload: { error: 'CARRY_INVALID' } };
      const now = await readCurrentProject();
      if (!now.available) return { __status: 503, payload: { error: now.code } };
      const shown = now.project;
      let permits;
      let bound = null;
      try { bound = brain.sourceOf(carryWrite[1]); permits = bound && sharedProject ? sharedProject.permitsFor(bound.taskId, bound.revision) : null; }
      catch { permits = null; }
      if (bound && bound.taskId === shown.taskId && sameSource(bound, shown)) return { __status: 409, payload: { error: 'CARRY_NOTHING_CHANGED' } };
      if (carryReview(shown, permits ?? { carried: [], ending: [] }) !== b.review) return { __status: 409, payload: { error: 'CURRENT_PROJECT_CHANGED_REOPEN' } };
      const out = brainCall(() => brain.carrySource(carryWrite[1], shown, 'owner', permits));
      if (!out.__status) workRunner?.schedule();
      return withLive(out);
    }
    const brainWrite = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/(plan|approve|reconcile|upgrade)$/.exec(p);
    if (brainWrite && brainWrite[2] === 'approve' && brain) {
      // A plan that continues the owner's current project is approved only while that project is as he started from.
      let verdict;
      try { verdict = brain.sourceOf(brainWrite[1]) ? await sourceVerdict(brainWrite[1]) : { ok: true }; }
      catch (error) { return { __status: error.status ?? 500, payload: { error: error.code ?? 'ERROR' } }; }
      if (!verdict.ok) return { __status: verdict.code === 'CURRENT_PROJECT_CHANGED' ? 409 : 503, payload: { error: verdict.code } };
    }
    if (brainWrite) {
      const out = brainCall(() => ({ plan: brain.revisePlan, approve: brain.approvePlan, reconcile: brain.reconcilePlan,
        upgrade: brain.upgradePlan })[brainWrite[2]]
        .call(brain, brainWrite[1], b, 'owner'));
      // Slice 2: the one approval starts the plan's tasks; the runner hands out the first one.
      if (brainWrite[2] === 'approve' && !out.__status) workRunner?.schedule();
      return withLive(out);
    }
    const shareWrite = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/share\/(preview|confirm|stop|sync|again|practice|cortex)$/.exec(p);
    if (shareWrite) {
      const [, id, action] = shareWrite;
      const known = brainCall(() => brain.project(id));
      if (known.__status) return known;
      if (action === 'cortex' && share) return shareCall(() => share.cortex(id,b,'owner'));
      if (action === 'practice') return rehearsal
        ? shareCall(() => practiceAction({brain,share,rehearsal,id,b,mirrorShared}))
        : {__status:404,payload:{error:'SHARE_OFF'}};
      const field = { preview: 'ask', confirm: 'preview', again: 'operation' }[action];
      if (Array.isArray(b) || Object.keys(b).join(',') !== (field ?? '')) return { __status: 400, payload: { error: 'SHARE_ASK_INVALID' } };
      if (!share) return { __status: 503, payload: { error: 'SHARE_NO_CONNECTOR' } };
      if (action === 'stop') {
        // Stop pauses work and sharing, both on this PC at once, even offline: sharing stops here, the work under way
        // stops next, and the Connector hears of it when it answers; this answer never waits for that. workStopped says
        // whether work was under way and stopped; a refusal to stop it comes back as it is, never as a Stop of both.
        if (!stopSharing(id, true)) return { __status: 409, payload: { error: 'SHARE_OFF' } };
        const working = brain.view().projects.some(item => item.id === id && item.status === 'working');
        const halted = working ? brainCall(() => (workRunner ? workRunner.stopProject(id, {}) : brain.stopWork(id, {}, 'owner'))) : null;
        if (halted?.__status) return halted;
        return { ...share.state(id), workStopped: working };
      }
      return shareCall(() => ({ preview: () => share.preview(id, b.ask, 'owner'), confirm: () => share.confirm(id, { preview: b.preview }, 'owner'),
        sync: () => share.sync(id), again: () => share.again(id, b.operation, 'owner') })[action]());
    }
    const pick = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/work\/(preview-card|select-card|transfer)$/.exec(p);
    if (pick && workRunner) {
      if (pick[2]!=='preview-card' && !await checkOnline(pick[1])) return heldWork();
      const out = brainCall(() => pick[2] === 'transfer' ? workRunner.transfer(pick[1],b) :
        brain.participantCard(pick[1],pick[2],b,'owner'));
      if (pick[2] !== 'preview-card' && !out.__status) workRunner.schedule();
      return withLive(out);
    }
    const workWrite = /^\/api\/brain\/projects\/(P-[a-f0-9]{8})\/work\/(start|retry|stop|confirm-goal|ring|resume|answer|decide|move-group|hold-basis|lift-hold)$/.exec(p);
    if (workWrite) {
      const [, id, action] = workWrite;
      if (['start','retry','confirm-goal','ring','resume','answer','move-group'].includes(action) && !await checkOnline(id))
        return heldWork();
      // Beta 1.1 (S10): without the developer option nothing is rung, so there is nothing to ring again. The screens show no
      // such button then; a request made by hand is refused here, before it changes a hand-off or the history.
      // S11: and only while an open window asked to be rung. With the option on and plain windows only (the person's own
      // switches keep the ring off), a request made by hand wrote a decision that spoke of a ring and rang no window.
      if (action === 'ring' && !(workRunner?.live().claudeRing === true && workRunner.live().claudeRingWindows > 0))
        return { __status: 409, payload: { error: 'CLAUDE_RING_OFF' } };
      const out = brainCall(() => (action === 'stop' && workRunner ? workRunner.stopProject(id, b)
        : ({ start: brain.startWork, retry: brain.retryWork, stop: brain.stopWork, 'confirm-goal': brain.confirmWorkGoal,
          ring: brain.ringClaudeAgain, resume: brain.resumeWork, answer: brain.answerWorkAsk, decide: brain.decideWork,
          'move-group': brain.moveWorkGroup, 'hold-basis': brain.workHoldBasis, 'lift-hold': brain.liftWorkHold })[action].call(brain, id, b, 'owner')));
      // Goalpost step 5: a Codex run under way on the old decision ends; its task starts again under the new one.
      if (action === 'decide' && !out.__status) workRunner?.decisionChanged(out.ended ?? []);
      if (action === 'stop' && !out.__status) stopSharing(id, hosted);
      // 7a with C1: the owner's lift goes to the Connector as the resolve of its concern.
      if (action === 'lift-hold' && !out.__status) mirrorShared();
      if (!out.__status) workRunner?.schedule();
      return withLive(out);
    }
    if (p === '/api/brain/work/open-claude') {
      if (!workRunner) return { __status: 404, payload: { error: 'WORK_NOT_OPEN' } };
      if (Array.isArray(b) || Object.keys(b).length) return { __status: 400, payload: { error: 'WORK_REQUEST_INVALID' } };
      try { return await workRunner.openClaude(); }
      catch (error) { return { __status: error.status ?? 503, payload: { error: error.code ?? 'CLAUDE_WINDOW_FAILED' } }; }
    }
    // Route (ii) (THE_BRIDGE's item 4): the owner's button that makes the SPIRALMESH Codex folder, after he confirmed it
    // (src/connector-setup.js makeCodexWorkFolder): one new folder in his profile folder with one file, from which his own
    // Codex app starts SPIRALMESH's work tools. It changes no existing file and writes no Codex setting. profileDir stands
    // for the profile folder in tests, which pass a temporary folder.
    if (p === '/api/brain/codex-folder') {
      if (!workRunner) return { __status: 404, payload: { error: 'WORK_NOT_OPEN' } };
      if (Array.isArray(b) || Object.keys(b).length !== 1 || b.confirmed !== true) return { __status: 400, payload: { error: 'SETUP_CONSENT' } };
      try { return await makeCodexWorkFolder(codexPaths()); }
      catch (error) { return { __status: 409, payload: { error: error.code ?? 'CODEX_FOLDER_NOT_MADE', detail: String(error.message).slice(0, 400) } }; }
    }
    if (p === '/api/shared-project/assign') {
      if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
      try { return await sharedProject.assignWork(b); }
      catch (error) { return sharedFailure(error); }
    }
    if (p === '/api/shared-project/approve-automatic') {
      if (opts.offlineOnly) return {__status:403,payload:{error:'OFFLINE_ONLY'}};
      if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
      // Route (ii) (Tally's ruling 3 on critique G7): in Beta 1 an automatic hand-off could only end blocked, since SPIRALMESH
      // starts no Codex there. So approving one is refused here, before any assignment or approval is recorded.
      if (opts.beta1) return {__status:409,payload:{error:'BETA1_STARTS_NO_CODEX'}};
      try { return await sharedProject.approveAutomatic(b); }
      catch (error) { return sharedFailure(error); }
    }
    if (p === '/api/shared-project/start-handoff') {
      if (opts.offlineOnly) return {__status:403,payload:{error:'OFFLINE_ONLY'}};
      if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
      try { return await sharedProject.startHandoff(b); }
      catch (error) { return sharedFailure(error); }
    }
    if (p === '/api/shared-project/accept') {
      if (!sharedProject) return {__status:404,payload:{error:'PROJECT_NOT_CONNECTED'}};
      try { return await sharedProject.acceptChecked(b); }
      catch (error) { return sharedFailure(error); }
    }
    // One case per request: the owner names the next unused case. The claim above is on disk first, so a repeat of the same
    // request only reads the status, and the runner itself never sends a case twice.
    if (p === '/api/reviewer-qualification/send') {
      if (!qualification) return { __status: 404, payload: { error: 'NOT_FOUND' } };
      if (Array.isArray(b) || Object.keys(b).length !== 1 || typeof b.caseId !== 'string')
        return { __status: 400, payload: { error: 'BAD_CONTENT', detail: 'Send only the caseId of the next case.' } };
      return qualification.send(b.caseId);
    }
    // The person's pick of how Claude Code signs in, kept in the app's saved settings so that the page shows it again.
    // Only the choice is sent; every Start still asks for its choice and billing acknowledgment.
    if (p === '/api/settings/claude-sign-in') {
      if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== 1 || !Object.hasOwn(b, 'choice'))
        return { __status: 400, payload: { error: 'BAD_CONTENT', detail: 'Send only the choice.' } };
      return engine.rememberClaudeSignIn(sid, b.choice);
    }
    // The setup page's three actions (src/recovery-setup-actions.js). SPIRALMESH no longer installs Codex or opens a sign-in
    // for it, so a request for either finds no route.
    const setup = p.match(/^\/api\/source-recovery\/setup\/(image|desktop|models)$/);
    if(setup) return setupAction ? setupAction(setup[1],b) : {__status:403,payload:{error:'OFFLINE_ONLY'}};
    const native = p.match(/^\/api\/jobs\/([\w-]+)\/native-recovery$/);
    if (native) {
      if (!recovery) return {__status:403,payload:{error:'OFFLINE_ONLY'}};
      // One key supplier and one payer binding for this Start: its route check and the Start read the Anthropic key and
      // Claude Code's sign-in through them.
      const claudeKey = claudeApiKey(engine, engine.state.jobs[native[1]]);
      const payer = claudePayerBinding();
      const blocked = opts.beta1 ? beta1StartsNoClaude() : await verifyCustomerRoute(native[1],b,claudeKey,payer);
      if (blocked) return blocked;
      if (engine.state.jobs[native[1]]?.recoveryTrial?.primaryProvider !== claudeProvider) return noAiStarted();
      return recovery.start(sid,native[1],b,claudeKey,payer);
    }
    // Read the copy and bind the preview to its exact bytes. No project code runs here.
    const checkJob=p.match(/^\/api\/jobs\/([\w-]+)\/requirement-check-preview$/);
    if (opts.projectWorkspace && (p === '/api/project-check-preview' || checkJob)) {
      const {normalizeDeveloperProject,developerSource} = await import('./project-router-v2.js');
      let project;
      const input=checkJob ? {files:engine.state.jobs[checkJob[1]]?.project?.files,request:b.request} : b;
      try { project = normalizeDeveloperProject(input); }
      catch (err) { return {__status:400,payload:{error:'UNSUPPORTED_PROJECT',detail:vault.redact(String(err.message)).slice(0,260)}}; }
      const source = developerSource(project);
      if (!source.acceptance) return {__status:400,payload:{error:'NO_PROJECT_COMMAND'}};
      return {request:project.request,command:source.acceptance.command,filesDigest:source.baselineDigest};
    }
    // The folder button of Connect AIs (design 2.6 and 2.7), after the person confirmed the exact folder: a new SPIRALMESH
    // Workbench folder for one app. It never writes the person's Codex or Claude Code configuration.
    if (p === '/api/connect-ais/folder') {
      if (!connectors) return {__status:403,payload:{error:'OFFLINE_ONLY'}};
      if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== 2 || !CONNECTOR_CLIENTS.includes(b.client) || b.confirmed !== true)
        return {__status:400,payload:{error:'SETUP_CONSENT',detail:'Choose the app and confirm its folder in the workspace.'}};
      return connectors.prepareFolder(b.client);
    }
    // The person's connector buttons on the job page (design 2.4 and 3.7): Codex stopped, I will continue in a new Codex
    // window and Let the API backup continue instead (stop, with then next, same or api, and the step the person saw);
    // Disconnect and Reconnect an app (revoke, reconnect). Only the launch link's cookie reaches them; the engine decides.
    const connectorOwner = p.match(/^\/api\/jobs\/([\w-]+)\/connector\/(stop|revoke|reconnect)$/);
    if (connectorOwner) {
      const [, id, action] = connectorOwner;
      const keys = b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b).sort().join(',') : null;
      if (action === 'stop') {
        if (keys !== 'attemptId,then' || typeof b.attemptId !== 'string' || !/^[\w-]{1,120}$/.test(b.attemptId) || !STOP_THEN.includes(b.then))
          return {__status:400,payload:{error:'BAD_CONTENT',detail:'Send the step you saw and what happens next.'}};
        return engine.connectorStopByPerson(sid, id, { attemptId: b.attemptId, then: b.then });
      }
      if (keys !== 'client' || !CONNECTOR_CLIENTS.includes(b.client))
        return {__status:400,payload:{error:'BAD_CONTENT',detail:'Send only the app: codex or claude.'}};
      return action === 'revoke' ? engine.connectorRevoke(sid, id, { client: b.client }) : engine.connectorReconnect(sid, id, { client: b.client });
    }
    if (p === '/api/connections') {
      if (b.kind === 'chatgpt_plan') return chatgptPlanRemoved();
      return engine.addConnection(sid, b);
    }
    if (witnessRoles && (p === '/api/jobs' || p.endsWith('/revise-draft'))) {
      try { b = witnessJob(b,witnessRoles); }
      catch (err) { return {__status:400,payload:{error:'WITNESS_LIMIT',detail:err.message}}; }
    }
    if (p === '/api/jobs') {
      if (codexRecoveryRequest(b, engine.state.connections[b?.builder])) return codexCardRefused();
      if (!witnessRoles) return engine.createJob(sid,b);
      if (creatingWitness || Object.keys(engine.state.jobs).length) return {__status:409,payload:{error:'WITNESS_USED'}};
      creatingWitness = true;
      try { return await engine.createJob(sid,b); }
      finally { creatingWitness = false; }
    }
    if (p === '/api/stop-all') {
      sharedProject?.stop();
      const projects = workRunner?.stopAll() ?? [];
      // Practice has no native work runner. Stop the local script even when sharing was never enabled.
      for (const { id, title, status } of brain?.view().projects ?? []) {
        const sharingStopped=stopSharing(id, Boolean(hosted || rehearsal || opts.provisioned));
        if (hosted && sharingStopped && !projects.some(x=>x.id===id)) projects.push({id,title});
        if (rehearsal && status === 'working') {
          brain.stopWork(id, {}, 'owner');
          projects.push({ id, title });
        }
      }
      return { ...(await engine.stopAll(sid, b.reason)), projects };
    }
    if (p === '/api/verify') return verifyReceipt(b.receipt, b.checkpoint);
    // The person types a connection's key again (after a restart, for example); the same connection takes it.
    const rekey = p.match(/^\/api\/connections\/([\w-]+)\/key$/);
    if (rekey) {
      if (Array.isArray(b) || Object.keys(b).length !== 1 || typeof b.key !== 'string')
        return { __status: 400, payload: { error: 'BAD_CONNECTION', detail: 'Send only the key.' } };
      return engine.replaceKey(sid, rekey[1], b.key);
    }
    let m = p.match(/^\/api\/connections\/([\w-]+)\/(test|forget-key|remove)$/);
    if (m) {
      if (m[2] === 'test') {
        const result = await engine.testConnection(sid, m[1]);
        const configured=engine.state.connections[m[1]].model;
        authChecks.set(m[1], {at:new Date().toISOString(), status:result.ok ?
          (result.models?.includes(configured)?'listed_models':'model_not_listed'):'failed'});
        return result;
      }
      if (m[2] === 'forget-key') return engine.forgetKey(sid, m[1]);
      return engine.removeConnection(sid, m[1]);
    }
    m = p.match(/^\/api\/jobs\/([\w-]+)\/(revise-draft|requirement-card|consent|continue|interruption|retry|stop|resume|decide|edit|paste|children)$/);
    if (!m) return { __status: 404, payload: { error: 'NOT_FOUND' } };
    const [, id, action] = m;
    if (['paste','continue','retry','interruption','edit'].includes(action) && recovery?.active(id,engine.state.jobs[id]?.inflight))
      return {__status:409,payload:{error:'NATIVE_WORKER_OWNS_ATTEMPT',detail:'Use Stop to halt the supervised job.'}};
    switch (action) {
      case 'revise-draft':
        if (codexCard(engine.state.jobs[id]?.recoveryTrial)) return codexRouteRemoved();
        if (codexRecoveryRequest(b, engine.state.connections[b?.builder], engine.state.jobs[id])) return codexCardRefused();
        return engine.reviseDraft(sid, id, b);
      case 'requirement-card': return engine.previewRequirement(sid,id,b);
      case 'consent': {
        // A connector card whose first AI is Codex in the person's own app: plain consent after verifyConnectorConsent. No
        // Claude Code check runs there, so no key supplier or payer binding is made.
        if (codexFirstCard(engine.state.jobs[id]?.recoveryTrial)) return consentAndStart(engine, recovery, sid, id, b);
        // One key supplier and one payer binding for Agree and start: its route check and the Start read the Anthropic key and
        // Claude Code's sign-in through them.
        const claudeKey = claudeApiKey(engine, engine.state.jobs[id]);
        const payer = claudePayerBinding();
        if (engine.state.jobs[id]?.recoveryTrial || b.startNative) {
          const blocked = opts.beta1 ? beta1StartsNoClaude() : await verifyCustomerRoute(id,b,claudeKey,payer);
          if (blocked) return blocked;
          if (b.startNative!==true) return {__status:409,payload:{error:'MANAGED_NATIVE_ONLY'}};
        }
        return consentAndStart(engine, recovery, sid, id, b, claudeKey, payer);
      }
      case 'continue': return engine.continueWith(sid, id, b);
      case 'interruption': return engine.reportInterruption(sid, id, b);
      case 'retry': return engine.retry(sid, id, b);
      case 'stop': return engine.stop(sid, id, b.reason ?? 'stopped by the person');
      case 'resume': return engine.resume(sid, id, b);
      case 'decide': return engine.decide(sid, id, b);
      case 'edit': return engine.editCandidate(sid, id, b);
      case 'paste': return engine.paste(sid, id, b);
      case 'children': return engine.spawnChild(sid, id, b);
      default: return { __status: 404, payload: { error: 'NOT_FOUND' } };
    }
  }

  async function artifact(route, res) {
    const match = route.match(/^\/api\/jobs\/([\w-]+)\/artifacts\/([1-9][0-9]*)\/([a-z0-9.-]+)$/);
    const missing = () => send(res, 404, { error: 'ARTIFACT_NOT_FOUND' });
    if (!match) return missing();
    const [, id, version, file] = match;
    const job = engine.state.jobs[id];
    if (job?.projectId === 'static-project-repair') {
      const candidate = job.candidates.find(entry => entry.version === Number(version));
      const accepted = job.acceptance;
      const reviewCopy=file==='checked-copy' && Boolean(job.project?.files?.['spiralmesh-project.json']);
      if (!candidate || (reviewCopy && candidate!==job.candidates.at(-1))) return missing();
      const run = reviewCopy ? job.checkRuns.findLast(entry=>entry.version===candidate.version && entry.candidateHash===candidate.hash) :
        accepted && job.checkRuns.find(entry => entry.id === accepted.checkRunId);
      if (!run || run.status !== 'passed' || run.candidateHash !== candidate.hash || run.definitionDigest !== job.checksDigest) return missing();
      if (!reviewCopy && (accepted.exception || job.status !== 'complete' ||
          accepted.version !== candidate.version || accepted.candidateHash !== candidate.hash)) return missing();
      const files = job.artifactSnapshots?.[version];
      const names = Object.keys(job.project?.files ?? {});
      if (!files || !names.length || names.length !== Object.keys(files).length || names.some(name =>
          typeof files[name] !== 'string' || createHash('sha256').update(files[name]).digest('hex') !== run.execution?.fileHashes?.[name])) {
        return send(res,409,{error:'ARTIFACT_BYTES_CHANGED'});
      }
      if (file === 'download' || reviewCopy) {
        res.writeHead(200,{...securityHeaders(), 'cache-control':'no-store','content-type':'application/zip',
          'content-disposition':'attachment; filename="spiralmesh-'+(reviewCopy?'review-copy':'project')+'-v' + version + '.zip"'});
        return res.end(siteZip(files));
      }
      if (file === 'preview') {
        const { developerPreviewDocument } = await import('./project-router-v2.js');
        const location = await preview.open(id + ':' + candidate.hash, await developerPreviewDocument(files));
        res.writeHead(303,{...securityHeaders(),'cache-control':'no-store',location});
        return res.end();
      }
      return missing();
    }
    if (!job || job.projectRunner !== 'club-catalog.v1') return missing();
    const candidate = job.candidates.find(entry => entry.version === Number(version));
    const run = candidate && job.checkRuns.find(entry => entry.version === candidate.version && entry.candidateHash === candidate.hash);
    if (!run || !['failed', 'passed'].includes(run.status)) return missing();
    // New jobs retain the exact public files checked. Old jobs use the archived original templates.
    const files = job.catalog ? job.artifactSnapshots?.[version] : await legacyCatalogFiles(candidate.content);
    const names = job.catalog ? CATALOG_FILES : CATALOG_FILES.filter(name => name !== 'catalog-items.json');
    const hashes = run.execution?.fileHashes;
    if (!files || !hashes || Object.keys(files).length !== names.length || names.some(name => typeof files[name] !== 'string' || createHash('sha256').update(files[name]).digest('hex') !== hashes[name])) {
      return send(res, 409, { error: 'ARTIFACT_BYTES_CHANGED', detail: 'This installation cannot reconstruct the exact checked files.' });
    }
    const headers = { ...securityHeaders(), 'cache-control': 'no-store' };
    if (file === 'preview') {
      // The catalog accepts data only. Embed its copied assets on the same isolated
      // preview service as imported projects, with no runtime fetch or controller cookie.
      const literal = name => JSON.stringify(JSON.parse(files[name])).replaceAll('<', '\\u003c');
      const call = 'mountCatalog(document,' + literal('catalog-settings.json') +
        (job.catalog ? ',' + literal('catalog-items.json') : '') + ');';
      const html = files['index.html']
        .replace('<link rel="stylesheet" href="./catalog.css">', () => '<style>' + files['catalog.css'] + '</style>')
        .replace('<script type="module" src="./catalog-page.mjs"></script>', () => '<script type="module">' + files['catalog.mjs'] + '\n' + call + '</script>');
      const location = await preview.open(id + ':' + candidate.hash, html);
      res.writeHead(303, { ...headers, location });
      return res.end();
    }
    if (file === 'download') {
      res.writeHead(200, { ...headers, 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="catalog-v' + version + '.zip"' });
      return res.end(siteZip(files));
    }
    const types = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', json: 'application/json' };
    if (!Object.hasOwn(files, file)) return missing();
    res.writeHead(200, { ...headers, 'content-type': types[file.split('.').pop()] + '; charset=utf-8',
      'content-disposition':'attachment; filename="' + file + '"', 'content-security-policy':"sandbox; default-src 'none'" });
    return res.end(files[file]);
  }

  async function listen(wantPort = 0) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(wantPort, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    port = server.address().port;
    // Every start rotates every connector ticket and writes the files with this port (design 2.3). A connector that cannot
    // start stays unavailable and the rest of the app runs on.
    await connectors?.start('http://127.0.0.1:' + port);
    sharedProject?.start('http://127.0.0.1:' + port, {automaticEnabled:!opts.offlineOnly});
    workRunner?.start('http://127.0.0.1:' + port, { enabled: !opts.offlineOnly });
    return { url: `http://127.0.0.1:${port}/`, launchUrl: `http://127.0.0.1:${port}/launch?t=${launchToken}`, port };
  }

  async function close() {
    clearInterval(leaseWatch);
    link?.disconnect();
    sharedProject?.beginClose();
    workRunner?.close();
    await recovery?.close();
    await connectors?.close();
    await preview.close();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
    sharedProject?.close();
    // A milestone under way ends before the store closes, for at most two seconds; one cut short is looked up by its
    // operation at the next start.
    if (mirroring.size) await Promise.race([Promise.allSettled([...mirroring]), new Promise(resolve => setTimeout(resolve, 2000).unref())]);
    share?.close();
    brain?.close();
    await engine.idle();
  }

  return { server, engine, vault, fake, listen, close, sessions };
}

// claudeKey is the key supplier the route check of this request read the Anthropic key through; the Start reads it through
// the same supplier (src/source-recovery-service.js claudeApiKey). payer is the payer binding that route check read Claude
// Code's sign-in through (src/native-claude-setup.js claudePayerBinding); the Start holds its own checks to it.
export async function consentAndStart(engine, recovery, sid, id, body, claudeKey, payer) {
  // A card whose first AI is Codex on a ChatGPT plan (codexCard, the earliest drafts included) records no consent here either,
  // whoever calls.
  if (codexCard(engine.state.jobs[id]?.recoveryTrial)) return codexRouteRemoved();
  // A connector card whose first AI is Codex in the person's own app records consent only after its own checks, whoever
  // calls; nothing is started.
  if (codexFirstCard(engine.state.jobs[id]?.recoveryTrial)) return await verifyConnectorConsent(engine, id, body) ?? engine.consent(sid, id, body);
  if (!body.startNative) return engine.consent(sid, id, body);
  const job = engine.state.jobs[id];
  if (!recovery || body.startNative !== true || !startsClaudeCode(job?.recoveryTrial))
    return {__status:409,payload:{error:'RECOVERY_SCOPE',detail:'Select and qualify the recovery workers before starting.'}};
  await engine.consent(sid, id, body);
  // Consent schedules the first attempt. A Stop during that transition must win.
  const until = Date.now() + 15000;
  let attempt;
  while (job.status === 'running' && Date.now() < until) {
    attempt = job.attempts.find(a => a.id === job.inflight && a.connectionId === job.recoveryTrial.primary);
    if (attempt?.state === 'sent') break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  if (job.status !== 'running' || attempt?.state !== 'sent')
    return {__status:409,payload:{error:'NATIVE_NOT_STARTED',detail:'Your approval was recorded. Open the job to see its current status.'}};
  // Historical cards predate the field and authorized a deliberate interruption. Every new card records its mode.
  const controlledInterruption = job.recoveryTrial.controlledInterruption ?? true;
  const result = await recovery.start(sid, id, {attemptId:attempt.id, expectedRevision:job.revision, controlledInterruption,
    ...(job.recoveryTrial.primaryProvider===claudeProvider ? claudeStartFields(job.recoveryTrial, body) : {})}, claudeKey, payer);
  return result.__status ? result : engine.view(id);
}

// Agree on a connector card whose first AI is Codex in the person's own app (design 3.3): SPIRALMESH starts no AI on that
// card, so the Claude Code route check is skipped and the consent is plain, once the card's own workers can run. Keys live
// in memory only, so the reviewer's Anthropic key and the key of any OpenAI API worker on the card (apiOf: the backup, or the
// alternate the person's button hands to) must be in the vault now, and Docker must be ready for the protected checks. A
// body that asks to start Claude Code, or carries its sign-in fields, is refused. Returns the refusal, or null.
async function verifyConnectorConsent(engine, id, body) {
  const card = engine.state.jobs[id]?.recoveryTrial;
  if (body.startNative === true || ['claudeSignIn', 'claudeBilling', 'subscriptionOnlyConfirmed'].some(key => Object.hasOwn(body, key)))
    return noAiStarted();
  const keyed = [card.reviewer, ...(apiOf(card) === null ? [] : [apiOf(card)])];
  const held = await Promise.all(keyed.map(async cid => {
    const conn = engine.state.connections?.[cid];
    return Boolean(conn && !conn.removed && conn.keyHandle && engine.vault && await engine.vault.has(conn.keyHandle));
  }));
  if (!held.every(Boolean)) return {__status:409,payload:{error:'RECOVERY_SCOPE',detail:CONNECT_AIS_TEXTS.connectorKeysNotReady}};
  let docker = null;
  try { docker = (await recoveryReadiness(false))?.docker ?? null; } catch { docker = null; }
  if (docker?.available !== true)
    return {__status:409,payload:{error:'PREREQUISITE_MISSING',detail:'The protected checks need Docker Desktop, and it is not ready. Start Docker Desktop and press Recheck setup, then agree again.'}};
  return null;
}

// The Claude Code fields Agree and start passes on to the native Start, exactly as the page sent them. A card made before the
// sign-in choice always passes its usage-credits confirmation, as it did; the Start then checks every field.
function claudeStartFields(policy, body) {
  const sent = Object.fromEntries(['claudeSignIn','claudeBilling','subscriptionOnlyConfirmed'].filter(k => Object.hasOwn(body, k)).map(k => [k, body[k]]));
  return claudeChoiceCard(policy) ? sent : {...sent, subscriptionOnlyConfirmed:body.subscriptionOnlyConfirmed===true};
}

function securityHeaders() {
  return { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY' };
}

function send(res, status, payload, extra = {}) {
  res.writeHead(status, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(payload));
}

function cookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413, code: 'BODY_TOO_LARGE' })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(n ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { status: 400, code: 'BAD_JSON' })); }
    });
    req.on('error', reject);
  });
}


function pathOnly(u) { return String(u ?? '').split('?')[0]; }
