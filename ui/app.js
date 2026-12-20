// SpiralMesh local page. It talks only to the SpiralMesh service on this computer. A key typed here is sent
// to the service once and is never kept in the page, in browser storage or in any record the page shows.
// Everything an AI wrote is shown as plain text, never as page markup.

const S = { view: 'jobs', jobId: null, state: null, job: null, timer: null, sig: '', draft: null, health: null, pasteText: '', editOpen: false, editText: '', continueOpen: false, verifyOut: null };
let refreshNumber = 0;
// A redraw the person's own action asked for (a forced refresh) is still owed when a timed refresh overtakes it: the
// overtaken refresh stops, and the timed one redraws only when the work has moved. The owed redraw is then done by
// whichever refresh finishes next. Without this, a decision he had just recorded could stay off the screen.
let redrawOwed = false;
const $ = (sel) => document.querySelector(sel);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else if (k === 'selected') el.selected = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const FRIENDLY = {
  // OI-0146 item 6: Share with my AI partners.
  SHARE_NO_CONNECTOR: 'No Connector session. Approved AI apps can still send selected files to their providers.',
  SHARE_OFF: 'Sharing is off for this project.',
  SHARE_ON_ALREADY: 'Sharing is already on for this project.',
  SHARE_PAUSED: 'Sharing is stopped or its window closed. Resume it first. Nothing is sent meanwhile.',
  SHARE_PREVIEW_STALE: 'The project changed after that preview. Nothing was sent. Look at a fresh preview.',
  SHARE_PREVIEW_UNKNOWN: 'That preview was already used. Nothing more was sent. Ask for a fresh preview.',
  SHARE_APPROVAL_REQUIRED: 'Approve the current plan on this PC before sharing its summary.',
  SHARE_APPROVAL_STALE: 'The approved plan changed. Review the current plan and share its new summary first.',
  SHARE_RELEASE_INVALID: 'Those words are no longer available to send. Ask the author to make a new choice.',
  SHARE_SOURCE_STALE: 'The source changed or could not be verified. Choose Check now before reviewing another selection.',
  SHARE_PRACTICE_STALE: 'The practice project changed. Check now and review the latest assignment.',
  SHARE_PRACTICE_OFFLINE: 'The practice Connector is disconnected. Reconnect it and choose Check now.',
  SHARE_TEXT_REFUSED: 'Write it as plain words, 3 to 240 characters, without file names, task codes or log lines.',
  SHARE_ASK_INVALID: 'That request was not complete. Choose again.',
  SHARE_SEAT_KNOWN: 'That partner is already in this project.',
  SHARE_SEAT_NOT_KNOWN: 'This PC does not know that partner seat, so nothing new goes there. Choose a partner this PC knows, or remove that partner from this project first.',
  SHARE_TASK_HELD: 'This task is on hold on this PC, so no partner gets it now. Hand it out once the hold ends.',
  SHARE_SEAT_NOT_ACTIVE: 'That partner has not accepted, or is being removed.',
  SHARE_DECISION_FIRST: 'Share the plan before you hand a task to a partner.',
  SHARE_NOT_ACCEPTED: 'The partner holding that task has not accepted it.',
  SHARE_TASK_FINISHED: 'That task is already finished.',
  SHARE_OFFLINE: 'The Connector did not answer. Reconnect and choose Check now before trying again.',
  SHARE_STATUS_INVALID: 'The current Connector status or 30-second authorization could not be verified. Keep work stopped.',
  SIGN_IN_UNAVAILABLE: 'Article 11 sign-in could not start. Check the connection and account access, then try again.',
  SIGN_IN_EXPIRED: 'That sign-in attempt ended. Return to SPIRALMESH and choose Connect Article 11 again.',
  SHARE_NOT_HOST: 'The Connector did not name this SPIRALMESH as the host of the project, so sharing was not turned on.',
  SHARE_ITEM_UNKNOWN: 'That item no longer waits for you. The card shows where sharing stands now.',
  NOT_A_PERSON: 'This page needs a fresh launch link. For offline practice, close the practice window and reopen Practice.cmd in the same practice folder. Keep the everyday shortcut for your regular projects.',
  STALE_REVISION: 'The job moved on while you were looking. The page has the latest now.',
  CHECKER_NOT_INDEPENDENT: 'That would let an AI check the work that AI did, or make one AI both builder and checker.',
  NO_KEY: 'That AI needs your own key.',
  CONSENT_MISMATCH: 'The card changed. Read it again before you agree.',
  CONSENT_USED: 'You already agreed to this card.',
  SECRET_IN_TEXT: 'A saved key appears in that text. Take it out first.',
  JOB_STOPPED: 'The job is stopped. Resume it first.',
  JOB_CLOSED: 'This job is closed.',
  CONNECTION_IN_USE: 'An active job uses that AI. Stop or finish the job first.',
  IDEMPOTENCY_CONFLICT: 'That action was already sent with different details.',
  NOT_WAITING: 'That step is not waiting for a reply.',
  PROJECT_CHANGED_REOPEN: 'The project has changed. Review the current decision and saved file again.',
  PROJECT_REVISED_TASK_REQUIRED: 'Change the task or its checks before authorizing the revised work.',
  CODEX_CHATGPT_SIGN_IN_REQUIRED: 'Open Codex on this PC, sign in with your ChatGPT plan, then start the handoff again.',
  CODEX_WINDOWS_INSTALL_REQUIRED: 'This handoff needs the official Codex app on Windows.',
  CODEX_INSTALL_UNVERIFIED: 'The official Codex installation could not be verified on this PC. Check the installation and try again.',
  CODEX_CHECK_TIMED_OUT: 'The check of the Codex app on this PC took too long, twice. This can happen while the PC is busy. Try again.',
  CODEX_LOCAL_WORKSPACE_REQUIRED: 'Open the project from a local workspace on this PC.',
  PROJECT_START_UNCONFIRMED: 'Start was recorded, but launch could not be confirmed. Refresh the project to check for saved work.',
  ASK_INVALID: 'Describe the project in plain words, between 3 and 4,000 characters.',
  GOAL_INVALID: 'Write the goal in 10 to 600 characters.',
  GOAL_UNCHANGED: 'That is already your goal.',
  GOAL_CHANGED_REOPEN: 'Your goal changed in another window. The page shows the current one now.',
  PLAN_CHANGED_REOPEN: 'The plan changed since you opened it. Read the current plan, then approve or change it.',
  PLAN_UNCHANGED: 'Nothing in the plan changed.',
  PLAN_ALREADY_APPROVED: 'You already approved this plan.',
  WORK_ALREADY_STARTED: 'The work on this plan has already started.',
  WORK_NOT_STOPPED: 'This work is not stopped.',
  WORK_ASK_NOT_OPEN: 'That proposal was already answered.',
  WORK_NOTHING_TO_MOVE: 'That task is no longer waiting after a stall. The page shows where the work stands now.',
  WORK_GROUP_MOVE_REFUSED: 'Those tasks can no longer be moved together. The page shows where the work stands now.',
  WORK_ASK_CLOSED: 'A review has already seen that work, so its checks can no longer change. Choose Keep.',
  WORK_DECISION_INVALID: 'Write your decision as one line of 3 to 300 characters. Characters that do not show on screen are not accepted; ' +
    'some emoji carry them.',
  WORK_DECISION_REPLACES_REQUIRED: 'Choose whether this replaces one of your earlier decisions, or adds to them.',
  WORK_DECISION_NOT_REPLACEABLE: 'Only a decision you recorded here with Change a decision can be replaced. Refresh the page and choose again.',
  WORK_DECISION_ALREADY_REPLACED: 'That decision was already replaced. Refresh the page and choose your current one.',
  WORK_DECISION_DUPLICATE: 'That is already one of your decisions in force. It was not recorded again.',
  WORK_FINISH_UNREVIEWED: 'SPIRALMESH will not finish this work: a check in force has no review of the current result.',
  WORK_ANSWER_INVALID: 'Refresh the page, then answer again.',
  WORK_ALREADY_RUNNING: 'This work is already running.',
  WORK_RESUME_INVALID: 'Refresh the page, then start the work again.',
  BRAIN_INTEGRITY_HOLD: "On hold: the Central Neural Brain's records do not match their own history. Nothing was approved or started. " +
    'Stop and your saved files still work.',
  CURRENT_PROJECT_UNAVAILABLE: 'Your current project could not be read: the Article 11 AI Connector on this PC is not answering. Nothing was approved or started.',
  CURRENT_PROJECT_CHANGED: 'Your current project changed after you started this plan. Nothing was approved. Look at the change on this screen and carry it into the plan, or start a new plan from it.',
  CARRY_INVALID: 'Refresh the page, then carry the change again.',
  CARRY_NOTHING_CHANGED: 'Your current project has not changed since this plan started.',
  CARRY_OTHER_PROJECT: 'Your current project is now a different project. Start a new plan from it instead.',
  CARRY_NOT_CONTINUING: 'This plan does not continue a current project.',
  CARRY_PROJECT_FINISHED: 'This work is finished. Start a new plan from your current project instead.',
  CURRENT_PROJECT_CHANGED_REOPEN: 'Your current project changed while you were looking. The page has the latest now.',
  CURRENT_PROJECT_STOPPED: 'Your current project is stopped in the Article 11 AI Connector.',
  CURRENT_PROJECT_NOT_CONNECTED: 'This workspace is not connected to a current project.',
  CURRENT_PROJECT_UNREADABLE: 'Your current project could not be read in full. Nothing was started.',
  SOURCE_INVALID: 'Your current project could not be used as it is.',
  WORK_START_INVALID: 'Refresh the page, then start the work again.',
  WORK_RING_INVALID: 'Refresh the page, then try again.',
  WORK_NOT_RUNNING: 'This work is not running.',
  WORK_STOPPED: 'You stopped this work.',
  WORK_CHANGED_REOPEN: 'The work moved on while you were looking. The page has the latest now.',
  WORK_NOTHING_TO_RETRY: 'There is nothing to start again right now.',
  WORK_TOO_MANY_ATTEMPTS: 'This task has been tried five times. Start a new project with a changed plan instead.',
  // OI-0146 item 7a: a held task, and lifting its hold.
  WORK_ACTION_HELD: 'This task is held: an AI reported it as missing an authorization or as unsafe. Lift the hold first, then start it again.',
  WORK_NOT_HELD: 'That task is not held now. The page has the latest.',
  WORK_HOLD_INVALID: 'Refresh the page, then try again.',
  WORK_HOLD_CHANGED: 'The hold on that task changed while you were looking. The page has the latest now.',
  WORK_HOLD_BASIS_INVALID: 'The hold was not lifted. Press Lift the hold again.',
  WORK_HOLD_BASIS_USED: 'The hold was not lifted: that press was already used. Press Lift the hold again.',
  WORK_HOLD_BASIS_EXPIRED: 'The hold was not lifted: that press waited too long. Press Lift the hold again.',
  WORK_HOLD_BASIS_STALE: 'The hold was not lifted: a decision of yours came in between. Press Lift the hold again.',
  WORK_GOAL_UNCHANGED: 'The work already follows your current goal.',
  WORK_NOT_OPEN: 'This window cannot run work. Return to the window that opened with your project. For practice, reopen Practice.cmd in the same practice folder.',
  CLAUDE_WINDOW_PATH_UNSUPPORTED: 'Claude could not be opened from this data folder: its path has a character that Windows commands treat specially.',
  CLAUDE_WINDOW_FAILED: 'Claude Code could not be opened. Check that it is installed, then try again.',
  CLAUDE_WINDOW_WINDOWS_ONLY: 'Open Claude Code works on Windows only in this build.',
  PLAN_APPROVED_CHANGE_LATER: 'This plan is approved. Changing an approved plan is not built yet.',
  PLAN_TASKS_1_TO_12: 'A plan has 1 to 12 tasks.',
  PLAN_TASK_TITLE: 'Each task needs a title of 3 to 200 characters.',
  PLAN_TASK_CHECKS: 'Each task needs 1 to 8 checks, one per line, 3 to 200 characters each.',
  PLAN_TASK_AI_UNAVAILABLE: 'Choose one of the AIs that can take work.',
  BRAIN_NOT_OPEN: 'This window was not started as Beta 1. For offline practice, use Practice.cmd in the same practice folder. For regular projects, use your usual shortcut.',
  GOAL_CHANGED_RECONCILE: 'Your goal changed after this plan was made. Confirm the plan under your current goal first.',
  PLAN_HAS_PROBLEMS: 'Resolve each item under "Before you can approve" first.',
  PLAN_TASK_ROLE: 'A task must be the brief, work or a check.',
  PLAN_TASK_REVIEWS: 'A check must name the work it checks.',
  PLAN_TASK_COVERS: 'A task can cover only lines that are in your ask.',
  PLAN_LEFT_OUT: 'Only lines that are in your ask can be left out.',
  PLAN_UNCHECKED: 'Only a task that does work can be marked as needing no check.',
  PLAN_NEEDS_UPGRADE: 'This plan was made by an earlier build. Convert it first; your wording is kept.',
  PLAN_NOT_LEGACY: 'This plan is already in the current format.',
  // Route (ii) (THE_BRIDGE's item 4, Tally's ruling f): Beta 1 starts no Codex, and Team and setup makes the SPIRALMESH Codex
  // folder. SETUP_CONSENT is shared with two older setup routes, so its line names no route.
  BETA1_STARTS_NO_CODEX: 'In this beta, SPIRALMESH does not start Codex. Codex works in your own Codex app: Team and setup says how.',
  // Beta 1.1 (design 1, R7): the earlier job screens start no Claude Code in Beta 1; Claude Code works in the project's window.
  // Beta 1.1 (S10): Ring Claude Code again without the developer option. No screen asks for it; a request made by hand gets this.
  CLAUDE_RING_OFF: 'SPIRALMESH rings no Claude Code window in this workspace. Click into the Claude Code window and type the line your project page shows.',
  BETA1_STARTS_NO_CLAUDE: 'In this beta, SPIRALMESH does not start Claude Code for a job. Claude Code works in the window you open from ' +
    'your project: Team and setup says how.',
  CODEX_FOLDER_FILE_DIFFERENT: 'A different SPIRALMESH Codex settings file is already in that folder, maybe from an earlier SPIRALMESH. ' +
    'SPIRALMESH changes no existing file. Rename the folder SPIRALMESH Codex in your user folder, then press the button again.',
  CODEX_FOLDER_NOT_MADE: 'SPIRALMESH could not make the SPIRALMESH Codex folder in your user folder, and no existing file was changed. ' +
    'If a folder named SPIRALMESH Codex is already there, rename that folder, then press the button again.',
  SETUP_CONSENT: 'This setup step needs your confirmation on this page. Refresh the page, then press its button again.',
};

function explain(data) {
  if (!data) return 'The service did not answer.';
  if (FILE_REFUSALS[data.error]) return FILE_REFUSALS[data.error](typeof data.detail === 'string' ? data.detail : 'One file');
  return FRIENDLY[data.error] ?? `${String(data.error ?? 'Error').replace(/_/g, ' ').toLowerCase()}${data.detail ? ': ' + data.detail : ''}`;
}

// A request whose answer never arrived keeps its key: pressing the same button again with the same details
// repeats the same request, so the service can answer it once instead of doing it twice.
const PENDING = new Map();
const CATALOG = 'club-catalog';
const unsentDrafts = new Map();
const starterLabels = { emptyMessage: 'No kits found', resetLabel: 'Show all kits' };

async function importCatalog(draft, file) {
  const attempt = (draft.importSequence ?? 0) + 1;
  draft.importSequence = attempt;
  draft.importPending = true;
  draft.importError = '';
  delete draft.catalog.items;
  draft.catalogName = '';
  render();
  try {
    if (!file || file.size > 65536) throw Error('Choose a catalog JSON file up to 64 KB.');
    const items = JSON.parse(await file.text());
    if (!Array.isArray(items) || items.length < 1 || items.length > 40 ||
        items.some(row => !row || Object.keys(row).length !== 2 ||
          typeof row.title !== 'string' || !row.title.trim() || row.title.length > 100 ||
          typeof row.description !== 'string' || !row.description.trim() || row.description.length > 240)) {
      throw Error('Use a JSON array of 1–40 entries. Each needs just a title (1–100 characters) and description (1–240).');
    }
    if (new TextEncoder().encode(JSON.stringify(items)).length > 16384) throw Error('The catalog entries must fit within 16 KB.');
    if (draft.importSequence !== attempt) return;
    draft.catalog.items = items;
    draft.catalogName = file.name;
  } catch (err) {
    if (draft.importSequence !== attempt) return;
    draft.importError = err instanceof SyntaxError ? 'The file is not valid JSON.' : err.message;
  } finally {
    if (draft.importSequence === attempt) {
      draft.importPending = false;
      if (S.draft === draft && S.view === 'start') render();
    }
  }
}

function catalogFields(draft) {
  const cat = draft.catalog;
  const file = h('input', { type: 'file', id: 'catalog-file', accept: '.json,application/json',
    onchange: e => { if (e.target.files.length) importCatalog(draft, e.target.files[0]); } });
  const labelField = (id, key, title) => h('label', { for: id }, title, h('input', {
    id, type: 'text', required: true, maxlength: 120, value: cat[key], oninput: e => { cat[key] = e.target.value; },
  }));
  return [
    h('fieldset', {}, h('legend', {}, 'Catalog entries'),
      h('p', { class: 'muted small' }, 'Choose a JSON file with 1–40 entries, or use the sample catalog.'),
      h('label', { for: 'catalog-file' }, 'Import your catalog', file),
      h('details', {}, h('summary', {}, 'JSON format'), h('pre', { class:'text' }, '[{"title":"Seed swap","description":"Exchange vegetable seeds."}]')),
      h('p', { id: 'catalog-source', role: 'status' }, draft.importPending ? 'Reading file…' :
        draft.importError ? draft.importError : cat.items ? (draft.catalogName || 'Imported catalog') + ' · ' + cat.items.length + ' entries' : 'Using the sample reading-kit catalog.'),
      (cat.items || draft.importError || draft.importPending) ? h('button', { class: 'btn small', type: 'button', onclick: () => {
        draft.importSequence = (draft.importSequence ?? 0) + 1;
        draft.importPending = false; draft.importError = ''; draft.catalogName = ''; delete cat.items; render();
      } }, 'Use sample catalog') : null),
    h('fieldset', {}, h('legend', {}, 'Choose the wording to change'),
      labelField('catalog-empty', 'emptyMessage', 'Message when a search finds nothing'),
      labelField('catalog-reset', 'resetLabel', 'Button that clears the search'),
      h('p', { class: 'muted small' }, 'The checks compare both labels with your exact words and verify that clearing the search restores your entries.')),
  ];
}

async function api(method, path, body) {
  const headers = {};
  let payload;
  let sig = null;
  if (method === 'POST') {
    payload = JSON.stringify(body ?? {});
    sig = path + '\n' + payload;
    if (!PENDING.has(sig)) PENDING.set(sig, crypto.randomUUID());
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = PENDING.get(sig);
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new Error('No answer from SpiralMesh. Pressing the same button again repeats the same request; it will not run twice.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* An interrupted body may follow a committed action. */ }
  if (!data || typeof data !== 'object') throw new Error('The full response did not arrive. Retry the same action to recover its result.');
  if (sig && (res.ok || (res.status < 500 && data.error !== 'OUTCOME_UNKNOWN'))) PENDING.delete(sig);
  if (!res.ok) {
    const err = new Error(explain(data));
    err.code = data?.error;
    throw err;
  }
  return data;
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, 4200);
}

async function act(fn, ok) {
  try {
    const r = await fn();
    if (ok) toast(ok);
    await refresh(true);
    return r;
  } catch (e) {
    toast(e.message, true);
    await refresh(true);
    return null;
  }
}

const STATUS = { draft: 'Needs your OK', running: 'Working', paused: 'Paused', needs_decision: 'Needs you', stopped: 'Stopped', complete: 'Done and checked', accepted_with_exception: 'Accepted as an exception', unresolved: 'Closed unresolved' };
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '');
const money = (s) => '$' + Number(s ?? 0).toFixed(4);
const short = (hash) => (hash ? String(hash).slice(0, 12) : '');
const conns = () => (S.state?.connections ?? []).filter((c) => !c.removed);
const connById = (id) => (S.state?.connections ?? []).find((c) => c.id === id);
const manualClaude = c => c?.kind === 'manual' && (c.label === 'My Claude chat (manual)' || DeveloperUI.terminalClient(c));
const kindWord = (c) => (c.simulated ? 'Stand-in' : DeveloperUI.connectorClientOf(c) ? 'Your own app' : DeveloperUI.terminalClient(c) ? 'Local MCP' : c.kind === 'manual' ? 'Copy and paste' : c.addressClass === 'network' ? 'Home network' : c.local ? 'This computer' : 'Cloud');
// The cards on which Claude Code may sign in with the Anthropic API key SPIRALMESH holds for the card's reviewer
// (src/connector-protocol.js claudeKeyCard): the cloud card, and a connector card whose first AI is Claude Code.
const claudeKeyCard = (p) => p?.policy === 'rc-native-cloud-v1' || (p?.policy === 'rc-connector-v1' && p.firstLane === 'claude_code');
// A connection to Codex or Claude Code in the person's own app works only on the connector card that names it; every other
// card refuses it (src/jobs.js, CONNECTION_NOT_ALLOWED), so no other job's list offers it.
const ordinaryWorker = (c) => c.kind !== 'chatgpt_plan' && !DeveloperUI.connectorClientOf(c);

function go(view, jobId) {
  if (view !== 'shared') {
    S.sharedProject = null;
    S.sharedOpen = false;
  }
  S.view = view;
  if (jobId !== undefined) S.jobId = jobId;
  S.sig = '';
  S.editOpen = false;
  S.continueOpen = false;
  for (const b of document.querySelectorAll('nav [data-view]')) b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false');
  refresh(true).then(() => $('#main').focus());
}

function startNewJob() {
  if (S.state?.projectWorkspace) return go('project');
  if (S.draft?.id) S.draft = null;
  go('start');
}

function switchStarter() {
  const d = S.draft;
  if (!d || d.id) return;
  unsentDrafts.set(d.projectId, d);
  const next = d.projectId === CATALOG ? 'default' : CATALOG;
  S.draft = unsentDrafts.get(next) ?? freshDraft(next === CATALOG);
  unsentDrafts.delete(next);
  render();
}

async function refresh(force = false) {
  // Only a running automatic assignment needs live updates. Refreshes read status and never start work.
  const watchAutomatic = !force && S.view === 'shared' && !document.hidden &&
    ['queued','starting','dispatched'].includes(S.sharedProject?.automatic?.state);
  if (!force && S.view === 'shared' && !watchAutomatic) return;
  if (force) redrawOwed = true;
  const request = ++refreshNumber;
  try {
    const state = await api('GET', '/api/state');
    if (request !== refreshNumber) return;
    const firstLoad = !S.state;
    S.state = state;
    const shared = state.sharedProject === true && !state.recordView;
    const sharedNav = document.querySelector('nav [data-view="shared"]');
    if (sharedNav) sharedNav.hidden = !shared;
    if (firstLoad && shared) S.view = 'shared';
    // Beta 1: the project screen is the home page, ahead of the older views.
    const beta1 = state.beta1 === true && !state.recordView;
    const homeNav = document.querySelector('nav [data-view="home"]');
    if (homeNav) homeNav.hidden = !beta1;
    // Step C: Team and setup sits beside Home in Beta 1.
    const setupNav = document.querySelector('nav [data-view="setup"]');
    if (setupNav) { setupNav.hidden = !beta1; setupNav.setAttribute('aria-current', S.view === 'setup' ? 'page' : 'false'); }
    // beta.10's job views stay in the code, off the Beta 1 path (Step 0 teach-back, point 3).
    for (const name of ['jobs', 'start', 'ais', 'verify']) {
      const button = document.querySelector('nav [data-view="' + name + '"]');
      if (button) button.hidden = beta1;
    }
    if (firstLoad && beta1) S.view = 'home';
    if (!beta1 && ['home', 'setup', 'stopped'].includes(S.view)) S.view = 'jobs';
    if (!shared && S.view === 'shared') {
      // Beta 1.1 (design 1, R7): in Beta 1 a shared project that is gone lands on Home, never on the earlier workbench.
      S.view = beta1 ? 'home' : 'jobs';
      S.sharedProject = null;
      S.sharedOpen = false;
    }
    // After the view is settled above, so that Home is marked as the open page on this same read.
    if (homeNav) homeNav.setAttribute('aria-current', S.view === 'home' ? 'page' : 'false');
    if (sharedNav) sharedNav.setAttribute('aria-current', S.view === 'shared' ? 'page' : 'false');
    const tagline = document.querySelector('.tagline');
    if (tagline) tagline.textContent = shared || beta1 ? 'Central Neural Brain' : 'Your AIs. One finished job.';
    // The page names the running build so a person can confirm it before starting a job. Only the footer's build line
    // changes: its second line, that SPIRALMESH is not made or endorsed by Anthropic or OpenAI, stays.
    if (S.state.product?.version) { const foot = document.querySelector('#foot-build'); if (foot) foot.textContent = 'SpiralMesh ' + S.state.product.version +
      (shared ? ' · Project context from the Article 11 AI Connector.' : beta1 && !state.offlineOnly && !state.rehearsal ?
        ' · Local workspace with optional Article 11 sharing.' : ' · Local edition: runs on this computer only. Stop is always on screen.'); }
    // KIPP's critique a9a81792: the AI services a person approves receive what their tasks need, so Beta 1 does not say local only.
    // Beta 1.1 (design 1, R8): the Beta 1 line names the release first, then the package version.
    if (beta1 && S.state.product?.version) { const foot = document.querySelector('#foot-build'); if (foot) foot.textContent = 'SPIRALMESH ' +
      S.state.product.release + ' \u00b7 package ' + S.state.product.version + (S.state.rehearsal
        ? ' · Private practice on this PC. Simulated roles only.'
        : ' · Project records are saved on this PC. The AI services you approve receive what their tasks need.'); }
    if (S.state.recordView) {
      S.view = 'job';
      S.jobId = S.state.recordView.jobId;
      document.querySelector('nav').hidden = true;
      $('#stop-all').hidden = true;
    }
    if (S.view === 'shared') {
      if (!watchAutomatic) S.sharedProject = null;
      S.sharedError = false;
      if (!watchAutomatic) render();
      const snapshot = await api('GET', '/api/shared-project');
      if (request !== refreshNumber || S.view !== 'shared') return;
      if (!snapshot.context?.project?.goal || !snapshot.context.work || !snapshot.context.memory ||
          !snapshot.context.limits || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.drafts)) {
        throw new Error('Incomplete shared project.');
      }
      S.sharedProject = snapshot;
    }
    if (['home', 'setup', 'stopped'].includes(S.view) && beta1) {
      // Tally's look ruling O3: the open project first, then the project list, so the list's row for that project is never
      // older than the screen above it (a hand-off between the two reads once left the row at Working under Needs you).
      let project = null;
      if (S.brainProjectId) {
        try { project = await api('GET', '/api/brain/projects/' + encodeURIComponent(S.brainProjectId)); }
        catch (e) { if (e.code !== 'PROJECT_NOT_FOUND') throw e; S.brainProjectId = null; }
      }
      const brain = await api('GET', '/api/brain');
      // This is the desktop's local session state. Opening a window never signs in,
      // reads a remote project, drains the outbox or extends a grant.
      const article11 = !state.rehearsal && !state.offlineOnly
        ? await api('GET','/api/article11').catch(() => null) : null;
      const current = project ? S.currentProject : await api('GET', '/api/brain/current-project').catch(() => null);
      // Directive 010, part 3: a plan that continues the current project shows what changed there since it started.
      const carry = project?.source ? await api('GET', '/api/brain/projects/' + encodeURIComponent(project.project.id) + '/carry').catch(() => null) : null;
      // OI-0146 item 6: the open project's sharing, as this PC knows it.
      const shared = project ? await api('GET', '/api/brain/projects/' + encodeURIComponent(project.project.id) + '/share').catch(() => null) : null;
      // OI-0146 item 6a: the open project's memory, for its Project Memory card.
      const remembered = project ? await api('GET', '/api/brain/projects/' + encodeURIComponent(project.project.id) + '/memory').catch(() => null) : null;
      // Step C: the Stopped screen reads each stopped project as its records now stand.
      // Read local state only. A Stop screen never refreshes a remote project or drains a queue.
      const stoppedViews = S.view === 'stopped' ? await Promise.all((S.stopped?.projects ?? []).map(async item => {
        const base = '/api/brain/projects/' + encodeURIComponent(item.id);
        const view = await api('GET', base).catch(() => null);
        if (!view || !(S.state?.rehearsal || article11)) return view;
        return { ...view, sharing: await api('GET', base + '/share').catch(() => null) };
      })) : null;
      if (request !== refreshNumber) return;
      if (S.article11?.state === 'connected' && article11?.state !== 'connected') resetSharingControls();
      if (article11?.state !== 'pending') S.loginLink = null;
      S.article11 = article11;
      S.brain = brain;
      if (brain?.labels) LABELS = brain.labels;
      S.brainProject = project;
      S.currentProject = current;
      S.carry = carry;
      if (shared?.hosted && S.share?.mode === 'active' && shared.mode === 'expired' && S.shareForm) redrawOwed = true;
      S.share = shared;
      S.memory = remembered;
      if (stoppedViews) S.stoppedViews = stoppedViews;
    }
    if (S.view !== 'shared' && S.state.projectWorkspace && !S.projectOptions) S.projectOptions = await api('GET', '/api/project-options');
    if (S.view === 'job' && S.jobId) S.job = await api('GET', '/api/jobs/' + encodeURIComponent(S.jobId));
  } catch (e) {
    if (request !== refreshNumber) return;
    if (S.view === 'shared') {
      S.sharedProject = null;
      S.sharedError = true;
    }
    if (e.code === 'NOT_A_PERSON') return renderSignedOut();
    if (S.view === 'shared') return render();
    toast(e.message, true);
  }
  const sig = JSON.stringify([S.view, S.jobId, S.job?.revision, S.job?.status, (S.state?.jobs ?? []).map((j) => j.id + ':' + j.revision), conns().map((c) => c.id + (c.hasKey ? 'k' : '') + (c.pin ? 'p' : ''))]);
  const formView = ['start','project','ais','verify','home','setup','stopped'].includes(S.view);
  // The project screen redraws when its work moves on, never while the owner is editing the goal or the plan.
  const workSig = S.view === 'home' ? JSON.stringify([S.brainProject?.project?.status, S.brainProject?.work ?? null, S.brainProject?.live ?? null,
    S.article11?.state, S.article11?.seats, S.share ? [S.share.sharing, S.share.mode, S.share.revision, S.share.disconnected,
      S.share.stopConfirmed, S.share.workAuthorized, (S.share.members ?? []).map(m=>m.state), (S.share.outbox ?? []).map(item => item.state)] : null])
    : S.view === 'stopped' ? JSON.stringify((S.stoppedViews ?? []).map(view => [view?.work?.state, view?.live ?? null,
      view?.sharing?.sharing, view?.sharing?.mode, view?.sharing?.disconnected, view?.sharing?.stopConfirmed])) : '';
  const workMoved = ['home', 'stopped'].includes(S.view) && workSig !== S.workSig && !S.goalEdit && !S.planEdit && !S.decideFocus && !S.shareForm;
  S.workSig = workSig;
  // S11 (the final review of the screens, finding 4): Home with no project open. Its rows are what moves there: a project
  // starts to need the person, with the line to type (R5). A timed read took the new rows and drew nothing, so Home went
  // on saying Working until the person pressed something. Now a change in what a row asks of the person draws Home again.
  // While the person types in a box, the drawing waits until the box is left: it would take the box from under the keys.
  const homeRows = S.view === 'home' && !S.brainProject
    ? JSON.stringify((S.brain?.projects ?? []).map(row => [row.id, row.status, row.held === true, row.needsYou === true, row.codexChat ?? null, row.codexCode ?? null, row.claudeLine ?? null, row.claudeCode ?? null])) : null;
  const typing = ['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName);
  const homeMoved = homeRows !== null && ((typeof S.homeRows === 'string' && homeRows !== S.homeRows) || S.homeOwed === true);
  S.homeOwed = homeMoved && typing;
  S.homeRows = homeRows;
  if (force || redrawOwed || watchAutomatic || workMoved || (homeMoved && !typing) || (sig !== S.sig && !formView)) {
    redrawOwed = false;
    S.sig = sig;
    render();
  }
}

function loop() {
  clearTimeout(S.timer);
  // Slice 2: while the owner's project is working, its screen follows the work closely.
  const fast = S.article11?.state === 'pending' || (S.view === 'job' && S.job && S.job.status === 'running') ||
    (S.view === 'home' && S.brainProject?.work?.state === 'working' && !document.hidden);
  S.timer = setTimeout(async () => { await refresh(false); loop(); }, fast ? 1000 : 3500);
}

function renderSignedOut() {
  // On a fresh tab there may be no authenticated state to identify the launcher.
  $('#main').replaceChildren(h('section', { class: 'pad narrow' },
    h('h1', {}, 'Reopen your project'),
    h('p', {}, 'This tab needs a fresh launch link. A used link or an old bookmark cannot sign you in.'),
    h('h2', {}, 'Open the saved copy'),
    h('p', {}, 'Close the old tab. If your SPIRALMESH window is still open, close it after stopping active work.'),
    h('h2', {}, 'Start again'),
    h('p', {}, 'Double-click spiralmesh.cmd in the folder you used last time. Choose Continue this project on Home to reopen saved work.')));
}

function render() {
  const banner = $('#banner');
  const job = S.view === 'job' ? S.job : null;
  if (S.state?.recordView) {
    banner.hidden = false;
    banner.textContent = 'Saved run · Read-only';
  } else if (['shared', 'home', 'setup', 'stopped'].includes(S.view)) {
    banner.hidden = true;
  } else if (job?.recoveryTrial?.policy==='rc-native-cloud-v1') {
    // Plain sentences: SPIRALMESH runs Claude Code; no label names a SPIRALMESH feature after it.
    banner.hidden=false;banner.className='banner live';
    banner.textContent='Claude Code builds first with '+job.recoveryTrial.primaryModel+(DeveloperUI.claudeChoiceCard(job.recoveryTrial)?
      ', signed in the way you choose at each Start, and its own use is billed to that sign-in.':' on your Claude subscription.')+
      ' If it stops unfinished, OpenAI and Anthropic continue and review with your keys, within at most '+job.recoveryTrial.maxApiCalls+' API calls and $'+job.limits.maxCostUsd+' for the calls SPIRALMESH sends.';
  } else if (job?.recoveryTrial?.policy==='rc-connector-v1') {
    // The connector card: Codex in the person's own app always needs the person's action, and the reviewer, with any OpenAI
    // API worker on the card, sends paid API calls within the card's caps.
    const p=job.recoveryTrial;
    banner.hidden=false;banner.className='banner live';
    banner.textContent=(p.firstLane==='codex'?'Codex in your own app builds first, which needs your action: you continue each Codex step in Codex, and Codex uses its own sign-in.':
      'Claude Code builds first with '+p.primaryModel+', signed in the way you choose at each Start, and its own use is billed to that sign-in.')+
      (p.backupLane==='codex'?' If it stops, Codex in your own app continues from the saved files, which needs your action.':
        p.backupLane==='openai_api'?' If it stops, OpenAI gpt-6.2-sol continues from the saved files with your key.':'')+
      (p.apiAlternate?' OpenAI gpt-6.2-sol continues with your key only when you press Let the API backup continue instead, while a Codex step waits or runs or once the Codex steps are used.':'')+
      ' Anthropic claude-opus-5-5 reviews with your key, within at most '+p.maxApiCalls+' API calls and $'+job.limits.maxCostUsd+' for the calls SPIRALMESH sends.';
  } else if (job?.recoveryTrial?.primaryModel) {
    banner.hidden=false;banner.className='banner';
    banner.textContent=job.recoveryTrial.primaryProvider!=='anthropic_subscription'?'This card names Codex on a ChatGPT plan as its first AI. SPIRALMESH no longer starts Codex, so this job cannot start.':
      'Claude Code builds first with '+job.recoveryTrial.primaryModel+(DeveloperUI.claudeChoiceCard(job.recoveryTrial)?
      ', signed in the way you choose at each Start, and its own use is billed to that sign-in.':' on your Claude subscription.')+' SPIRALMESH sends no paid API calls in this job.';
  } else if (job?.allowedConnections.some(c=>DeveloperUI.terminalClient(c))) {
    banner.hidden = false;
    banner.className = 'banner';
    banner.textContent = S.state?.offlineOnly ? 'Offline view of a terminal job. Provider dispatch is disabled in this workspace.' :
      'Terminal job. Your terminal tracks plan usage. Local project checks use no model credits.';
  } else if (job && job.allowedConnections.some((c) => !c.simulated && !c.local)) {
    banner.hidden = false;
    banner.className = 'banner live';
    banner.textContent = 'This job uses a cloud AI with your key. Each dispatch must fit the remaining job budget. Other activity on your provider account is billed separately.';
  } else if (job ? job.allowedConnections.every((c) => c.simulated) : S.state?.offlineOnly) {
    banner.hidden = false;
    banner.className = 'banner';
    banner.textContent = job?.projectId === CATALOG ? 'Simulated AI workers · Real catalog checks on this computer · $0 in model charges' : 'Demo workers are stand-ins. They make no model calls.';
  } else banner.hidden = true;
  const main = $('#main');
  const view = { home: viewHome, setup: viewSetup, stopped: viewStopped, shared: viewSharedProject, jobs: viewJobs, project: () => DeveloperUI.project(workspace()), start: viewStart, job: viewJob, ais: viewAis, verify: viewVerify }[S.view] ??
    // Beta 1.1 (design 1, R7): a view this build does not know falls back to Home in Beta 1, as a vanished shared project does.
    (S.state?.beta1 === true && !S.state.recordView ? viewHome : viewJobs);
  main.replaceChildren(view());
}

// Beta 1, Slice 1 (Open, Ask, Plan): the goal on top, one box for the ask, the plan with the AI and checks for
// each task, and one approval. Every text here is shown as plain text.
// Product names with chosen names beside them, as the Central Neural Brain gives them (Directive 010 item 3).
let LABELS = { claude: 'Claude Code', codex: 'Codex', ember: 'Ollama (Ember)' };
const aiName = ai => (LABELS[ai] ?? ai) + (S.state?.rehearsal && ['claude', 'codex'].includes(ai) ? ' (simulated)' : '');
// Candidate 4, the v1.6 look (THE_BRIDGE's item 2, look.md H1): each AI's badge, before that AI's name on a plan or work task
// line, on a progress stop and on an AI heading of Team and setup. CSS draws the letters (ui/styles.css), so the words a
// screen shows stay as they are; screen readers skip the badge and read the name beside it.
const badge = ai => h('span', { class: 'ai-badge', 'data-ai': ai, 'aria-hidden': 'true' });
const PROJECT_STATUS = { plan_draft: 'Plan waiting for your OK', approved: 'Plan approved', working: 'Working', finished: 'Finished',
  stopped: 'Stopped' };
// Codex's security review, priority 1 (src/brain-integrity.js): what the owner sees when records no longer match their history.
const HELD_TEXT = "The Central Neural Brain's records on this computer do not match their own history, so SPIRALMESH will not approve, " +
  'hand over or accept any work until they do. Your saved files still open and Stop still works. Restore the brain folder from a ' +
  'good copy, or keep this one so someone can look at it.';
const HELD_PROJECT_TEXT = 'This project is on hold: its records do not match their own history. Nothing new runs here until they ' +
  'do. Stop and your saved files still work.';

// OI-0132 (THE_BRIDGE's repair order of 2026-12-10): the files the owner picks for his AI team. The page reads each
// picked file here and sends its bytes with the ask; SPIRALMESH opens no folder by itself. The limits are the Shared
// Brain's own (src/brain.js OWNER_FILES), checked here first so that a file that cannot be used is named at once.
const FILE_LIMITS = { max: 12, fileBytes: 32 * 1024, totalBytes: 64 * 1024, nameChars: 120 };
const FILE_ACCEPT = '.txt,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.log,.yaml,.yml,text/plain';
const FILE_REFUSALS = {
  FILE_NOT_TEXT: name => name + ' is not plain text. Your AI team can read text files only, such as .txt or .md. A PDF or Word file has to be saved as text first.',
  FILE_TOO_BIG: name => name + ' is larger than 32 KB, the most one file can be.',
  FILE_EMPTY: name => name + ' has no text in it.',
  FILE_NAME_INVALID: name => name + ' has a name SPIRALMESH cannot show safely. Rename it and pick it again.',
  FILE_NAME_TWICE: name => 'Two files are named ' + name + '. Rename one and pick it again.',
  FILES_TOO_MANY: () => 'A project takes at most 12 files.',
  FILES_TOO_BIG: () => 'Together the files are larger than 64 KB, the most one project carries. Remove one, or shorten one.',
  FILES_INVALID: () => 'Those files did not arrive whole. Pick them again.',
};
const sizeText = bytes => (bytes < 1024 ? bytes + ' bytes' : (bytes / 1024).toFixed(1) + ' KB');
const FILE_NOT_TEXT = /[\x00-\x08\x0b\x0e-\x1f\x7f]/;
const FILE_NAME_OK = /^[^\x00-\x1f\x7f<>:"/\\|?*]+$/;
const FILE_NAME_UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

// Reads the files the owner just picked and adds the usable ones to the list on the ask card. Each refusal names its file
// and stays on the card until the next pick.
async function addAskFiles(list) {
  const picked = S.askFiles ?? (S.askFiles = []);
  const refused = [];
  for (const item of list) {
    const name = item.name;
    const no = code => refused.push(FILE_REFUSALS[code](name));
    if (picked.length >= FILE_LIMITS.max) { refused.push(FILE_REFUSALS.FILES_TOO_MANY()); break; }
    if (!name || name !== name.trim() || name.length > FILE_LIMITS.nameChars || !FILE_NAME_OK.test(name) || FILE_NAME_UNSEEN.test(name) ||
        /^\.+$/.test(name) || name.endsWith('.')) { no('FILE_NAME_INVALID'); continue; }
    if (picked.some(have => have.name.toLowerCase() === name.toLowerCase())) { no('FILE_NAME_TWICE'); continue; }
    if (item.size > FILE_LIMITS.fileBytes) { no('FILE_TOO_BIG'); continue; }
    if (!item.size) { no('FILE_EMPTY'); continue; }
    if (picked.reduce((n, have) => n + have.bytes, 0) + item.size > FILE_LIMITS.totalBytes) { refused.push(FILE_REFUSALS.FILES_TOO_BIG()); continue; }
    const bytes = new Uint8Array(await item.arrayBuffer());
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { no('FILE_NOT_TEXT'); continue; }
    if (FILE_NOT_TEXT.test(text)) { no('FILE_NOT_TEXT'); continue; }
    if (!text.trim()) { no('FILE_EMPTY'); continue; }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    picked.push({ name, bytes: bytes.length, base64: btoa(binary) });
  }
  S.askFilesRefused = refused;
}

function askFilesBox() {
  const picked = S.askFiles ?? (S.askFiles = []);
  const chooser = h('input', { type: 'file', multiple: true, hidden: true, accept: FILE_ACCEPT, 'aria-label': 'Files your AI team may read' });
  chooser.addEventListener('change', async () => { await addAskFiles([...chooser.files]); render(); });
  return h('div', { class: 'brain-files' },
    h('p', { class: 'brain-label' }, 'Files your AI team may read (optional)'),
    // S14: what SPIRALMESH gives, not what an AI can read. The Codex app keeps its own tools (src/connector-setup.js).
    h('p', { class: 'muted' }, 'Pick the text files this project needs, such as .txt or .md. SPIRALMESH gives each AI in your plan these exact files, ' +
      'and nothing else from this PC; your Codex app keeps its own tool permissions. Up to 12 files, 32 KB each, 64 KB together. ' +
      // F-W1 (CASE's witness run of 2026-12-10): a second folder stalled the owner; the second pick adds to the list.
      'One pick takes files from one folder. For files in another folder, pick again with Add more files; each pick adds to the list.'),
    picked.length ? h('ul', { class: 'brain-file-list' }, picked.map((item, i) => h('li', {}, item.name + ' · ' + sizeText(item.bytes) + ' ',
      h('button', { class: 'btn link', type: 'button', 'aria-label': 'Remove ' + item.name, onclick: () => { picked.splice(i, 1); render(); } }, 'Remove')))) : null,
    (S.askFilesRefused ?? []).length ? h('ul', { class: 'brain-file-refused', role: 'alert' }, S.askFilesRefused.map(text => h('li', {}, text))) : null,
    h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => chooser.click() }, picked.length ? 'Add more files' : 'Choose files'), chooser));
}

function article11Card(account) {
  const connected = account.state === 'connected';
  const pending = account.state === 'pending';
  const roster = connected && Array.isArray(account.seats) ? account.seats : [];
  const card = h('section', { class:'card article11-session', 'aria-label':'Article 11 connection' });
  const heading = connected ? 'Article 11 connected' : pending ? 'Complete sign-in' : 'Work with your AI partners';
  const controls = h('div', {class:'row'});
  const help = connected ? (roster.length ? 'Available to invite · ' + roster.map(k=>k.name).join(', ') :
    'No partner seats are authorized for invitation on this account.') :
    pending ? 'Finish in the sign-in tab, then return here. This window checks automatically.' :
    account.state === 'failed' ? 'Sign-in was unsuccessful. Check that your account has project access and try again.' :
    account.state === 'expired' ? 'The session expired. Sign in again to check your shared projects.' :
    account.available === false ? 'Article 11 sign-in is unavailable in this build. Your local projects remain available.' :
    'Sign in securely in your browser. Each project stays private until you choose what to share.';
  const details = h('div', {role:'status'}, h('h2',{},heading), h('p',{},help));
  if (connected) details.append(h('p',{class:'muted'}, (S.brainProject ?
    'Open My AI Partners to review sharing and invite one partner at a time.' :
    'Open or create a project, then choose My AI Partners.') +
    ' Sign-out ends this desktop session. Use Stop first to request a remote pause.'));
  if (pending && S.loginLink) controls.append(h('a', {class:'btn primary', href:S.loginLink,
    target:'_blank', rel:'noopener noreferrer'},'Open sign-in tab'));
  if (pending || connected) controls.append(h('button',{class:'btn',type:'button',onclick:event=>act(async()=>{
    event.currentTarget.disabled = true;
    await api('POST','/api/article11/disconnect',{});
    S.loginLink = null;
    resetSharingControls();
  })}, connected ? 'Sign out' : 'Cancel sign-in'));
  else controls.append(h('button',{class:'btn primary',type:'button',disabled:account.available === false,onclick:event=>act(async()=>{
    if (S.connecting) return;
    S.connecting = true;
    event.currentTarget.disabled = true;
    try {
      const {url} = await api('POST','/api/article11/connect',{});
      if (typeof url !== 'string' || !/^\/article11\/signin\?attempt=[a-f0-9]{64}$/.test(url))
        throw Error('Sign-in could not open securely. Cancel the attempt and try again.');
      S.loginLink = url;
      h('a',{href:url,target:'_blank',rel:'noopener noreferrer'}).click();
    } finally { S.connecting = false; }
  })},'Connect Article 11'));
  card.append(details, controls);
  return card;
}

// Read the open project's existing local state only. No remote read, grant or dispatch on render.
function neuralHome(brain, view, saved, openProject) {
  const card=h('section',{class:'neural', 'aria-label':'Central Neural Brain'});
  const practice=S.state?.rehearsal===true;
  const held=brain.integrity && !brain.integrity.ok;
  const data=view && saved?.project===view.project.id ? saved : null;
  const share=held || data?.wrongAccount ? null : data;
  const off=share && ['off','ended'].includes(share.sharing);
  const stopped=share?.mode==='stop'||share?.sharing==='stopping';
  const here=share && share.connector && !share.disconnected;
  const status=held ? 'On hold' : !view ? 'Home' : data?.wrongAccount ? 'Account mismatch' : !share ? 'Status unavailable' :
    stopped ? (share.stopConfirmed ? 'Stop confirmed' : 'Local Stop · confirmation pending') :
    off ? 'Sharing off' : !here ? 'Last saved status' :
    share.mode==='expired' ? 'Work window closed' :
    share.mode==='active' && share.workAuthorized && share.until*1000>Date.now() ? 'Sharing window · until '+new Date(share.until*1000).toLocaleTimeString() : 'Work paused';
  const label=text=>h('p',{class:'neural-label'},text);
  const hero=h('div',{class:'neural-lead'},
    h('div',{class:'neural-top'},label(practice?'Offline practice · simulated':'SPIRALMESH  /  Beta 1.2 RC2 · P1'),h('span',{class:'neural-state'},status)),
    h('h1',{},'Central Neural Brain'));
  card.append(hero);
  const actions=h('div',{class:'row'});
  if (!view) {
    const next=brain.projects.find(p=>p.held||p.needsYou)??brain.projects.find(p=>p.status==='working')??brain.projects[0];
    hero.append(h('p',{class:'neural-intro'},'One place for your decisions, tasks and receipts. Each partner keeps its own private notes.'));
    if (next) {
      hero.append(h('p',{class:'neural-current'},next.title));
      actions.append(h('button',{type:'button',class:'btn primary',onclick:()=>openProject(next)},'Continue this project'));
    }
    if (!held) actions.append(practiceJump('New project','.brain-ask textarea',!next));
    if (brain.projects.length>1) actions.append(practiceJump('All projects','.brain-projects button'));
    if (actions.childElementCount) hero.append(actions);
    return card;
  }
  hero.append(h('p',{class:'neural-current'},view.project.title));
  const safeJump=(text,selector)=>h('button',{class:'btn small',type:'button',onclick:()=>{
    if (S.brainProjectId!==view.project.id) return;
    const target=$(selector);
    if (!target) return;
    if (target.tagName==='DETAILS') target.open=true;
    target.scrollIntoView({block:'center'});
    (target.querySelector('summary')??target).focus({preventScroll:true});
  }},text);
  actions.append(practiceJump('Project memory','.brain-memory'),practiceJump('Sharing controls','.brain-share'));
  if (share?.receipts?.length && !S.sharePreview && !(off&&!share.connector)) actions.append(safeJump('Receipts ('+share.receipts.length+')','.brain-receipts'));
  if (share?.mode==='active' && here && !off && !stopped && !S.sharePreview && globalThis.Cortex) actions.append(safeJump('Check discussion','.cortex'));
  hero.append(actions);
  if (held || !share || off) {
    card.append(h('p',{class:'neural-note'},held?'Work is on hold. Review the integrity warning below.':data?.wrongAccount?
      'Use the original account to read this project’s shared records. Local Stop is still available.':
      !share?'The sharing record is unavailable. Check the project before continuing.':
      'Project sharing is off. Approving a local plan does not invite anyone. You choose what to send.'));
    return card;
  }
  const people=share.members??[], receipts=share.receipts??[];
  const fact=(heading,body,detail)=>h('div',{},label(heading),h('strong',{},body),h('p',{},detail));
  const recorded=receipts.filter(r=>!r.own && r.op==='verify');
  const returned=receipts.filter(r=>!r.own && r.op==='report' && share.said?.some(s=>s.revision===r.revision && s.kind==='result' && s.seat===r.seat));
  const most=returned.at(-1);
  const who=r=>people.find(m=>m.seat===r.seat)?.name??'Partner';
  const activity=r=>who(r)+' · #'+r.revision;
  const review=recorded.at(-1);
  const states={active:'Joined',invited:'Invited',revoked:'Removed',declined:'Declined',expired:'Expired'};
  const roster=h('ul',{class:'neural-roster'},people.map(m=>h('li',{},h('strong',{},m.name??'Partner'),
    h('span',{},m.role+' · '+(m.removalPending?'Removal pending':states[m.state]??'Check status')))));
  card.append(h('div',{class:'neural-grid'},
    fact(share.decision?'Last shared decision · '+share.decision.revision:'Shared decision',
      share.decision?.summary??'No decision shared',share.decision?'Check any local changes before a handoff.':'You choose the words your partners can read.'),
    h('div',{},label('Partner record'),people.length?roster:h('strong',{},'No invitations recorded')),
    fact('Receipt history',most?'Result · '+activity(most):'No result recorded',
      review?'Review · '+activity(review):'No review recorded')));
  const pending=share.outbox?.some(item=>item.state!=='committed');
  card.append(h('p',{class:'neural-note'},(pending?'Some changes still need confirmation. ':'')+
    (stopped?'Work is stopped. ':!here?'Offline. These are saved records. ':share.mode==='expired'?'The work window closed. ':'')+
    'A review applies only to the contribution it names. It never approves a plan.'));
  return card;
}


function viewHome() {
  const page = h('section', { class: 'pad brain' });
  const brain = S.brain;
  if (!brain) {
    page.append(h('h1', {}, 'Home'), h('p', { role: 'status' }, 'Opening the Central Neural Brain…'));
    return page;
  }
  const goal = brain.goal;
  const openProject = item => { resetSharingControls(); S.brainProjectId = item.id; S.planEdit = null; refresh(true); };
  page.append(neuralHome(brain, S.brainProject, S.share, openProject));
  if (S.article11 && !S.state?.rehearsal) page.append(article11Card(S.article11));
  if (S.state?.rehearsal === true || S.share?.rehearsal === true) page.append(h('p', { class: 'share-practice-label' },
    'Offline practice · You are the owner. Stay in this tab and use invented information only. All AI roles are simulated on this PC.'));
  // The goal this screen shows. Every write that binds a plan to the goal carries it (Codex's recheck of 3cdd962).
  const shown = { goalVersion: goal.version, goalSha256: goal.sha256 };
  if (brain.integrity && !brain.integrity.ok) page.append(h('section', { class: 'card brain-held', role: 'alert' },
    h('h2', {}, 'New work is on hold'), h('p', {}, HELD_TEXT)));
  const goalCard = h('section', { class: 'card brain-goal' }, h('h2', {}, 'Your goal'));
  if (S.goalEdit) {
    const box = h('textarea', { rows: 3, maxlength: 600, 'aria-label': 'Your goal' });
    box.value = S.goalDraft ?? goal.text;
    box.addEventListener('input', () => { S.goalDraft = box.value; });
    goalCard.append(box, h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => {
        await api('POST', '/api/brain/goal', { text: box.value, baseVersion: goal.version });
        S.goalEdit = false;
        S.goalDraft = null;
      }, 'Goal saved. The earlier version is kept.') }, 'Save goal'),
      h('button', { class: 'btn', type: 'button', onclick: () => { S.goalEdit = false; S.goalDraft = null; render(); } }, 'Cancel')));
  } else {
    goalCard.append(h('p', { class: 'goal' }, goal.text),
      h('p', { class: 'muted' }, (/only you can change/i.test(goal.text) ? '' : 'Only you can change it. ') +
        'Version ' + goal.version + ', set ' + when(goal.at) + (goal.version > 1 ? '. Earlier versions are kept.' : '.')),
      h('button', { class: 'btn small', type: 'button', onclick: () => { S.goalEdit = true; render(); } }, 'Change goal'));
  }
  page.append(goalCard);

  if (S.brainProject) {
    page.append(h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => {
      S.brainProjectId = null;
      S.brainProject = null;
      S.planEdit = null;
      S.share = null;
      resetSharingControls();
      S.memory = null;
      render();
    } }, 'Start another project'),
      practiceJump('My AI Partners','.partner-hub'),
      practiceJump('Shared Project Memory','.brain-memory'),
      S.brainProject.decisions.length>0 && practiceJump('Decisions and Receipts','.decision-log'),
      S.brainProject.work?.state==='finished' && practiceJump('View Results','.brain-work')),
      brainProjectCard(S.brainProject, shown), shareCard(S.brainProject, S.share),
      memoryCard(S.brainProject, S.share, S.memory));
  } else {
    // CASE's design v3: the main action follows the state. With a project in progress, picking it up comes first.
    const open = brain.projects.find(item => item.held || item.needsYou) ?? brain.projects.find(item => item.status === 'working');
    if (open) page.append(h('section', { class: 'card brain-continue' }, h('p', { class: 'brain-label' }, 'Pick up where you left off'),
      h('h2', {}, open.title), h('p', {}, statusChip(open)),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => openProject(open) }, 'Continue project'))));
    const ask = h('textarea', { rows: 5, maxlength: 4000, 'aria-label': 'What do you want done?',
      placeholder: S.state?.rehearsal ? 'Write a short guide to brewing green tea.' : 'Describe one real project in plain words.' });
    ask.value = S.askDraft ?? '';
    const example = S.state?.rehearsal ? h('button', { type: 'button', class: 'btn small', onclick: () => {
      if (ask.value.trim()) return;
      ask.value = S.askDraft = 'Write a short guide to brewing green tea.';
      example.disabled = true;
      ask.focus();
    } }, 'Use the tea example') : null;
    if (example) example.disabled = !!ask.value.trim();
    ask.addEventListener('input', () => { S.askDraft = ask.value; if (example) example.disabled = !!ask.value.trim(); });
    if (!S.state?.rehearsal) page.append(currentProjectCard() ?? '');
    page.append(h('section', { class: 'card brain-ask' }, h('p',{class:'brain-label'},'New Project'), h('h1', {}, 'What do you want done?'),
      h('p', { class: 'muted' }, 'Say it the way you would tell a person. SPIRALMESH proposes a plan, and nothing starts until you approve it.'), ask,
      example ?? askFilesBox(),
      h('p', { class: 'muted' }, S.state?.rehearsal
        ? 'Use the tea example, then choose Propose a plan. This exercise always makes a scripted tea guide. No accounts or files needed.'
        : 'The AIs in your plan get only what their tasks need.'),
      h('div', { class: 'row' }, h('button', { class: open ? 'btn' : 'btn primary', type: 'button', onclick: () => act(async () => {
        const cp = !S.state?.rehearsal && S.currentProject?.available && S.useCurrent !== false ? S.currentProject.project : null;
        const files = S.state?.rehearsal ? [] : (S.askFiles ?? []).map(({ name, base64 }) => ({ name, base64 }));
        const opened = await api('POST', '/api/brain/projects', { ask: ask.value, ...(files.length ? { files } : {}),
          ...(cp ? { from: { taskId: cp.taskId, revision: cp.revision, sha256: cp.file?.sha256 ?? null } } : {}) });
        S.askDraft = '';
        S.askFiles = [];
        S.askFilesRefused = [];
        S.brainProjectId = opened.project.id;
      }, 'Plan proposed. Nothing runs until you approve it.') }, 'Propose a plan'))));
    const waiting = brain.projects.filter(item => item.held || item.needsYou);
    // Route (ii) (Tally's ruling F2): a Codex task that waits for the line the person types in a Codex chat is named here, with
    // the line and Copy, as the project screen shows it (codexChat is that task's number, src/brain.js). Beta 1.1 (design 1, R5):
    // the same for a Claude Code task that no window has opened (claudeLine is that task's number).
    // Candidate 4, the v1.6 look: the card is amber while something waits for the person.
    page.append(h('section', { class: 'card brain-needs' + (waiting.length ? ' needs' : '') }, h('h2', {}, 'Needs you'), waiting.length
      ? h('ul', {}, waiting.map(item => h('li', {}, h('button', { class: 'btn link', type: 'button', onclick: () => openProject(item) }, item.title), ' ', statusChip(item),
        item.codexChat ? h('p', { class: 'brain-codex-wait' }, codexWaitLine(item.codexChat, item.codexCode)) : null,
        item.claudeLine ? h('p', { class: 'brain-claude-wait' }, claudeWaitLine(item.claudeLine, item.claudeCode)) : null)))
      : h('p', { class: 'muted' }, 'Nothing right now. When work waits for you, it shows up here.')));
  }

  if (brain.projects.length) {
    page.append(h('section', { class: 'card' }, h('h2', {}, 'Your projects'), h('ul', { class: 'brain-projects' },
      brain.projects.map(item => h('li', {}, h('button', { class: 'btn small', type: 'button',
        'aria-current': item.id === S.brainProjectId ? 'true' : 'false',
        onclick: () => openProject(item) }, item.title),
      ' ', statusChip(item), ' ', when(item.createdAt))))));
  }
  return page;
}

// A project's state in words, with its color (KIPP's research: words always say a state too).
function statusChip(item) {
  if (item.held) return h('span', { class: 'chip stopped' }, 'On hold');
  if (item.needsYou) return h('span', { class: 'chip needs' }, 'Needs you');
  const cls = { working: 'working', finished: 'done', stopped: 'stopped' }[item.status] ?? 'neutral';
  return h('span', { class: 'chip ' + cls }, PROJECT_STATUS[item.status] ?? item.status);
}

// Step C (CASE's design v3 Setup, worded to what this beta does): the AIs that can do tasks, the steps only the owner can
// take, the names the AIs chose, and the ways that are coming. Nothing here checks a sign-in or connects anything.
const SETUP_STEPS = {
  local: 'Optional invitation to Ember on this PC. Requires signed Windows Ollama, cloud disabled and the exact article11:3.0 model. The model may decline. No personal memory is loaded.',
  // Beta 1.1 (design 1, R2): a Claude Code task starts with the line the person types in that window; no channel is asked for.
  claude: 'When a task is for Claude Code and no Claude Code window is open, your project shows Open Claude Code. Press it: a Claude Code ' +
    'window opens on your own Claude Code sign-in. Then type the line the project screen shows in that window; the line has Copy. ' +
    'Opening it approves nothing.',
  codex: 'SPIRALMESH starts Codex through the Codex app on this PC, on your ChatGPT plan. Sign in to Codex in the Codex app once. If Codex is not ' +
    'signed in when a task needs Codex, your project says so and shows Try Codex again on task N, with that task\'s number.',
  // Route (ii) (Tally's ruling f): Codex in the person's own Codex app. The words above are for the codex-exec route, which
  // only a stand-in launcher in the tests and journeys runs now.
  codexApp: 'Codex works in your own Codex app, on your own ChatGPT plan. SPIRALMESH does not start Codex or sign you in, and cannot see ' +
    'your sign-in or model. The tools of the Codex app follow your Codex settings.',
};
// Route (ii): the SPIRALMESH Codex folder, from which the person's own Codex app starts SPIRALMESH's task tools. The Shared
// Brain view gives its path before the press (ruling 2); the button makes the folder with its one file (src/connector-setup.js)
// and changes no existing file. Once the folder holds this build's file, the card says what to do in the Codex app.
function codexFolderCard(brain) {
  const folder = brain.codexFolder;
  if (!folder) return null;
  return h('div', { class: 'brain-codex-folder' },
    h('p', {}, 'The SPIRALMESH Codex folder: ', h('code', {}, folder.folder)),
    h('p', { class: 'muted' }, 'The button makes this one folder, with one file in it that lets the Codex app open your SPIRALMESH ' +
      'tasks. SPIRALMESH changes no file that is already there.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST', '/api/brain/codex-folder',
      { confirmed: true }), 'The SPIRALMESH Codex folder is ready.') }, 'Make the SPIRALMESH Codex folder')),
    folder.ready && h('p', { class: 'brain-codex-ready' }, CODEX_FOLDER_STEPS),
    folder.ready && h('p', {}, codexLine()));
}
// THE_BRIDGE's item 5 and his choice of 2026-12-12 (Tally's ruling B3): the features that come after this beta, title and text in
// this order, in the words of the beta page on article11.ai. Words only: nothing to press or focus, and no date.
const COMING_FEATURES = [
  ['Local AI', 'Use an AI model that runs on your own computer.'],
  ['Use your own API key', 'Connect with a key from your AI provider.'],
  ['Names and roles', 'Make your AIs an executive team: a name and a role title for each, or keep the stock names.'],
  ['A page for each AI', 'Written in that AI\'s own words. Each AI reads the project rules and says yes or no before joining.'],
];
function viewSetup() {
  const page = h('section', { class: 'pad brain' }, h('h1', {}, 'Team and setup'));
  if (S.state?.rehearsal) {
    page.append(h('section', { class: 'card' }, h('h2', {}, 'Practice on this PC'),
      h('p', {}, 'Stay in this window. This private exercise uses simulated partners and a local Connector. No keys, sign-ins or AI apps are needed.'),
      h('ol', {}, h('li', {}, 'On Home, try a tea guide. Choose Propose a plan, then Approve plan.'),
        h('li', {}, 'Under Share with my AI partners choose Turn on sharing, then Confirm and send.'),
        h('li', {}, 'Invite a partner. Use Partner choices below to play each role. A partner may decline.'),
        h('li', {}, 'Share the plan, then hand out a task. Accept it as the simulated author. Pick one recipient and preview the words.'),
        h('li', {}, 'As owner, choose Review selected words. Confirm only if the project, words and recipient are right.'),
        h('li', {}, 'Switch to the recipient and choose See what I received. Run next sample step advances the local script.')),
      h('p', {}, 'Stop pauses the work and sharing. If disconnected, reconnect and choose Check now to confirm.'),
      h('button', { class: 'btn', type: 'button', onclick: () => go('home') }, 'Back to Home')));
    return page;
  }
  const brain = S.brain;
  if (!brain) { page.append(h('p', { role: 'status' }, 'Opening the Central Neural Brain…')); return page; }
  const codexApp = codexAppRoute(brain.live);
  page.append(h('p', {}, 'Local tasks run through AI apps on this PC. Choose a second AI for independent review when available.'));
  if (S.article11) page.append(h('section',{class:'card'},h('h2',{},'Article 11 partners'),
    h('p',{},'Choose Connect Article 11 on Home to see authorized seats. The Claude and ChatGPT pilot requires an invitation. Gemini and Grok are experimental. You can work locally without joining. Each partner decides whether to participate.'),
    h('button',{class:'btn',type:'button',onclick:()=>go('home')},'Go to Home')));
  page.append(h('section', { class: 'card' }, h('h2', {}, 'An app on this PC'), h('p', {}, h('span', { class: 'chip done' }, 'Works in this beta')),
    ...(brain.roster ?? []).filter(item => item.available).map(item => h('div', { class: 'brain-task' }, h('h3', {}, badge(item.id), aiName(item.id)),
      h('p', {}, h('span', { class: 'chip working' }, item.invitationOnly ? 'Invitation only' : 'Can do tasks')), h('p', {}, SETUP_STEPS[item.id === 'codex' && codexApp ? 'codexApp' : item.id] ?? ''),
      item.id === 'codex' && codexApp ? codexFolderCard(brain) : null))));
  page.append(aiNamesCard(brain));
  // One section: its heading and line, then one card per Coming feature, each marked Coming.
  page.append(h('section', { class: 'card' }, h('h2', {}, 'Coming features'), h('p', { class: 'muted' }, 'Not in this beta yet.'),
    h('div', { class: 'brain-coming-grid' }, COMING_FEATURES.map(([title, text]) => h('section', { class: 'card brain-coming' },
      h('p', {}, h('span', { class: 'chip neutral' }, 'Coming')), h('h3', {}, title), h('p', {}, text))))));
  return page;
}

const NOTHING_WAS_WORKING = 'No project was working when you pressed Stop everything, so nothing was stopped and there is nothing to start again. ' +
  'Nothing you saved is lost: your finished work and your receipts are where they were.';
// Step C (CASE's design v3 Stopped, worded to what the records show): which projects the stop reached, what happened to
// each AI's hand-off, and starting again. A stop is shown as recorded, never as a confirmed shutdown of an AI's app.
function viewStopped() {
  const page = h('section', { class: 'pad brain' }, h('h1', {}, 'You stopped everything'));
  const views = (S.stoppedViews ?? []).filter(Boolean);
  // S17 (THE_BRIDGE's second walk): with nothing stopped there is no Start again button, so the page does not speak of one.
  if (S.state?.rehearsal || views.some(view=>view.sharing?.hosted && !['off','ended'].includes(view.sharing.sharing))) {
    page.append(h('p', { class: 'share-practice-label', role: 'status' },
      (S.state?.rehearsal ? 'Offline practice · You are the owner. ' : '') + 'Review each project below. Opening it will not restart work.'));
    if (!views.length) page.append(h('p', {}, S.stopped?.projects?.length
      ? 'The latest project state is unavailable. Open your project from Home to check it.'
      : 'No running sample work was listed. Open any shared project from Home to check its sharing status.'));
    for (const view of views) {
      const share = view.sharing;
      page.append(h('section', { class: 'card' }, h('h2', {}, view.project.title),
        h('p', { role: 'status' }, view.work?.state === 'stopped' ? 'Work stopped on this PC. Saved drafts are kept.' : 'Check current work status in this project.'),
        h('p', {}, share?.mode === 'stop' ? stopMessage(share) : ['off', 'ended'].includes(share?.sharing)
          ? 'Sharing is off.' : 'Connector confirmation unavailable. Check sharing in this project.'),
        h('button', { type: 'button', class: 'btn', onclick: () => {
          resetSharingControls(); S.brainProjectId = view.project.id; go('home');
        } }, 'Open project')));
    }
    page.append(h('button', { type: 'button', class: 'btn link', onclick: () => go('home') }, 'Back to Home'));
    return page;
  }
  const anyStopped = views.some(view => view.work?.state === 'stopped');
  if (!anyStopped) {
    page.append(h('p', {}, NOTHING_WAS_WORKING),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => go('home') }, 'Back to Home')));
    return page;
  }
  page.append(h('p', {}, 'No new work starts. Nothing you saved is lost.'));
  for (const view of views) {
    const card = h('section', { class: 'card' }, h('h2', {}, view.project.title),
      h('p', {}, h('span', { class: 'chip ' + (view.work?.state === 'stopped' ? 'stopped' : 'neutral') }, view.work?.state === 'stopped' ? 'Stopped' : 'Not stopped')));
    for (const task of (view.work?.tasks ?? []).filter(item => item.state === 'stopped' && item.dispatch)) {
      // Codex, RMSG-17867bad: the records show the hand-off ended, never that a window or an app received the stop.
      card.append(h('p', {}, aiName(task.ai) + ' had task ' + task.position + '. SPIRALMESH stopped accepting results for this task.'));
    }
    if (view.work?.state === 'stopped' && view.live) card.append(h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button',
      onclick: () => act(async () => {
        const goal = S.brain.goal;
        await api('POST', '/api/brain/projects/' + encodeURIComponent(view.project.id) + '/work/resume', { goalVersion: goal.version, goalSha256: goal.sha256 });
        S.brainProjectId = view.project.id;
        go('home');
      }, 'Started again under your current goal and decisions.') }, 'Start again')));
    page.append(card);
  }
  page.append(h('p', {}, 'Start again starts the stopped tasks under your goal and decisions as they are now. Finished work is kept, not redone.'),
    h('div', { class: 'row' }, h('button', { class: 'btn link', type: 'button', onclick: () => go('home') }, 'Leave it stopped')));
  return page;
}

// After Codex's review of 711638e: the plan names each task's role (the brief, the work and the lines of the ask it
// covers, or the tasks a check looks at), lists what still blocks an approval with a one-click fix for each, and asks
// the owner to confirm a plan once when the goal changed after it was made.
const AI_OTHER = { claude: 'codex', codex: 'claude' };
const newTaskId = tasks => {
  let id;
  do { id = 'T' + Math.random().toString(36).slice(2, 8); } while (tasks.some(task => task.id === id));
  return id;
};
const copyTasks = tasks => tasks.map(task => ({ ...task, checks: [...task.checks],
  ...(task.reviews ? { reviews: [...task.reviews] } : {}), ...(task.covers ? { covers: [...task.covers] } : {}) }));

function removeTask(draft, id) {
  draft.tasks = draft.tasks.filter(task => task.id !== id);
  for (const task of draft.tasks) if (task.reviews) task.reviews = task.reviews.filter(other => other !== id);
  draft.unchecked = (draft.unchecked ?? []).filter(other => other !== id);
}

function savePlan(project, plan, change, ok, shown) {
  const draft = { tasks: copyTasks(plan.tasks), leftOut: [...plan.leftOut], unchecked: [...plan.unchecked] };
  change(draft);
  return act(() => api('POST', '/api/brain/projects/' + encodeURIComponent(project.id) + '/plan',
    { baseRevision: plan.revision, tasks: draft.tasks, leftOut: draft.leftOut, unchecked: draft.unchecked, ...shown }), ok);
}

function roleLine(plan, task) {
  const number = id => plan.tasks.findIndex(other => other.id === id) + 1;
  if (task.role === 'brief') return 'The brief';
  if (task.role === 'check') return task.reviews.length
    ? 'Checks ' + (task.reviews.length > 1 ? 'tasks ' : 'task ') + task.reviews.map(number).join(', ') : 'Checks nothing yet';
  return task.covers?.length ? 'Covers ' + (task.covers.length > 1 ? 'lines ' : 'line ') + task.covers.join(', ') + ' of your ask' : 'Work';
}

function problemFixes(project, plan, problem, shown) {
  const number = id => plan.tasks.findIndex(task => task.id === id) + 1;
  const button = (label, change, ok) => h('button', { class: 'btn small', type: 'button', onclick: () => savePlan(project, plan, change, ok, shown) }, label);
  if (problem.code === 'SELF_CHECK') {
    const done = plan.tasks.find(task => task.id === problem.of);
    const to = AI_OTHER[done.ai];
    return [button('Give task ' + number(problem.task) + "'s check to " + aiName(to), draft => {
      const check = draft.tasks.find(task => task.id === problem.task);
      check.ai = to;
      if (backupOf(to)) check.backup = backupOf(to); else delete check.backup;
      check.reason = 'You chose ' + aiName(to) + ' to check this, so work is never checked by the AI that did it.';
    }, 'Check reassigned.')];
  }
  if (problem.code === 'UNCHECKED_WORK') {
    const done = plan.tasks.find(task => task.id === problem.task);
    const to = AI_OTHER[done.ai];
    return [button('Add a check by ' + aiName(to), draft => {
      draft.tasks.push({ id: newTaskId(draft.tasks), role: 'check', ai: to, ...(backupOf(to) ? { backup: backupOf(to) } : {}), reviews: [done.id],
        title: 'Check task ' + number(done.id) + ' against the brief, one check at a time',
        reason: aiName(to) + ' checks the work ' + aiName(done.ai) + ' did, so work is never checked by the AI that did it.',
        checks: ['Every check for that work is marked pass or fail, with what was tried', 'Each problem found names a fix'] });
    }, 'Check added.'), ' ', button('No check needed', draft => { draft.unchecked.push(done.id); }, 'Saved: no check for that task.')];
  }
  if (problem.code === 'ASK_LINE_MISSING') {
    return [button('Add a task for it', draft => {
      draft.tasks.push({ id: newTaskId(draft.tasks), role: 'work', ai: problem.ai, ...(backupOf(problem.ai) ? { backup: backupOf(problem.ai) } : {}), covers: [problem.line],
        title: ('Line ' + problem.line + ' of your ask: ' + problem.item).slice(0, 200),
        reason: 'You added this line of your ask to the plan.',
        checks: [('It does what line ' + problem.line + ' of your ask says: ' + problem.item).slice(0, 200)] });
    }, 'Task added. Give it a check next.'), ' ', button('Leave it out', draft => { draft.leftOut.push(problem.line); },
      'Saved: that line is left out on purpose.')];
  }
  if (problem.code === 'CHECK_EMPTY') return [button('Remove task ' + number(problem.task), draft => { removeTask(draft, problem.task); }, 'Task removed.')];
  return [];
}

// Directive 010, part 3: the owner's current project changed after this plan started. He sees the change and carries it
// into the plan in one approval; every AI from then on works from it.
function carryCard(view) {
  const c = S.carry;
  if (!c?.changed || !view.source) return null;
  const cp = c.current;
  const base = '/api/brain/projects/' + encodeURIComponent(view.project.id);
  const names = items => items.map(item => aiName(item.client) + (item.identity?.seat ? ', seat ' + item.identity.seat : '') +
    ' (' + item.kind + (item.while ? ', while ' + item.while : '') + ')').join(', ');
  return h('div', { class: 'card brain-carry', role: 'alert' }, h('h3', {}, 'Your current project changed'),
    h('p', {}, 'Your current project changed after this plan started: revision ' + cp.revision.slice(0, 8) + ' replaces ' +
      c.from.revision.slice(0, 8) + '. Its decisions now, in their own words:'),
    h('ul', {}, cp.decisions.map(item => h('li', {}, item.text, item.check ? h('p', { class: 'muted' }, 'Its check: ' + item.check) : null))),
    cp.file ? h('p', { class: 'muted' }, 'Saved file: ' + cp.file.path + ', ' + cp.file.bytes + ' bytes, saved by ' +
      aiName(cp.file.savedBy) + (cp.file.selectedUnder ? ', selected under revision ' + cp.file.selectedUnder.slice(0, 8) : '') + '.')
      : h('p', { class: 'muted' }, 'No saved file is selected for the next AI.'),
    c.permits?.carried?.length ? h('p', { class: 'muted' }, 'Who can still read this project after the change: ' + names(c.permits.carried) + '.') : null,
    c.permits?.ending?.length ? h('p', { class: 'muted' }, 'Access that ends with this change (give it again in the Connector if still needed): ' +
      names(c.permits.ending) + '.') : null,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', base + '/carry',
      { review: c.review }), 'Carried. Every AI from here on works from this.') },
      'Apply this change')));
}

// OI-0146 item 6: Share with my AI partners. It starts off. Every send is previewed first: exactly what travels, who sees
// it and until when, confirmed once. The Connector's confirmation (a receipt this PC checked) and each partner's last
// confirmed answer are shown apart, and no partner is shown as reached without them. A partner's words are information:
// they change nothing here.
const SHARE_OPS = { verify:'Review a contribution', contribute:'Share a project statement',correct:'Replace a project statement',quarantine:'Remove from ordinary project reading', create: 'Turn on sharing', invite: 'Invite a partner', decision: 'Share the plan', assign: 'Hand a task to a partner',
  control: 'Change sharing', revoke: 'Remove a partner', renew: 'Keep sharing open', milestone: 'Tell the task holder',
  respond: 'Answered the invitation', report: 'Reported', concern: 'Hold a task on your partners\' copy too',
  resolve: 'Lift that hold on your partners\' copy', withdraw_summary: 'Withdraw selected words' };
const SHARE_STATES = { queued: 'Waiting to send', unknown: 'Sent, not yet confirmed by the Connector', invalidated: 'Not sent',
  refused: 'Refused by the Connector', stale: 'Waits for you to look again', unverified: 'Held: its confirmation did not check out' };
const SHARE_WHY = { STOPPED: 'Stop ended it.', OFF: 'Sharing was turned off.', REVOKED: 'That partner was removed.', DECISION: 'The plan changed.',
  INTERRUPTED:'The connection or project changed, so review the request again before sending.',
  UNCONFIRMED: 'The Connector has not confirmed this change.',
  DISCLOSURE_CHANGED: 'The approved information or its recipient changed.',
  SOURCE_CHANGED: 'The author’s selection changed or could not be verified.',
  NOT_KNOWN: 'That partner seat is no longer known here.',
  ASSIGNMENT: 'The task moved on.', AUDIENCE: 'Who would see it changed.', FINISHED: 'The task was already finished.',
  EPOCH: 'Sharing was stopped and resumed meanwhile.', PARTNER_UPDATES: 'A partner wrote meanwhile.',
  CONNECTOR_STALE: 'The Connector kept saying the project had moved on.', LOOKED_AGAIN: 'You looked at a fresh preview instead.',
  NEVER_CREATED: 'Sharing ended before it started.', STALE: 'The Connector said the project had moved on.',
  ORDER: 'The step before it did not go.', REPEAT: 'That step had already gone.',
  RESTRICTED: 'A concern on the project holds it.', CONFLICT: 'It did not fit the project as it stands.',
  NOT_FOUND: 'The Connector could not find what it names.', INVALID: 'The Connector did not accept its form.',
  UNAVAILABLE: 'The Connector could not take it then.', LIMIT: 'A Connector limit was reached.',
  RECORDS: 'The records of this project do not match their history.', LIFTED: 'You lifted the hold before it went.',
  NOT_LIFTED: 'The hold still stands.' };
// 7a with C1: this PC's own hold on a task it handed out, as the Connector shows it, never as a partner's concern. Held
// here is the project's own record; the rest is the Connector's view and how the owner's lift fared on its way there.
const heldHere = (tasks, c) => (tasks ?? []).some(task => task.id === c.local && task.held);
const heldThere = (c, tasks) => (c.local ?? 'A task') + (c.resolved ? ': you lifted the hold here, and your partners\' copy no longer holds that task.'
  : heldHere(tasks, c) ? ': held here, and held on your partners\' copy too. No progress or result is taken there until you lift the hold.'
    : c.lift === 'refused' ? ': you lifted the hold here, but the Connector refused that lift, so your partners\' copy still holds that task.'
      : ': you lifted the hold here. Your partners\' copy holds that task until the Connector takes your lift.');
const SHARE_MEMBER = { active: 'accepted', invited: 'invited, no answer yet', expired:'invitation expired', declined: 'declined', revoked: 'removed' };
const shareBase = id => '/api/brain/projects/' + encodeURIComponent(id) + '/share';
const shareCode = seat => String(seat ?? '').slice(0, 10);
const shareTime = until => new Date(until * 1000).toLocaleTimeString();

function shareTrouble(s) {
  if (s?.offline) toast('The Connector did not answer. Check the pending items before trying again.');
  else if (s?.problem) toast('Sharing is held: ' + explain({ error: s.problem }), true);
}
function resetSharingControls() {
  S.sharePreview = null;
  S.shareForm = null;
  S.shareDraft = null;
  S.practice = null;
}
function sharingFocus(selector) {
  setTimeout(() => {
    const target = $('.brain-share ' + selector);
    target?.scrollIntoView?.({ block: 'nearest' });
    target?.focus?.({ preventScroll: true });
  }, 0);
}
// Stop works on this PC at once, even offline; the card shows when the Connector confirms it.
async function shareStop(id) {
  resetSharingControls();
  const s = await api('POST', shareBase(id) + '/stop', {});
  toast((s?.workStopped ? 'Stopped on this PC: sharing and the work on this project.' : 'Sharing stopped on this PC.') +
    ' Check the sharing status for confirmation.');
}
async function sharePreview(id, ask) {
  const shown = await api('POST', shareBase(id) + '/preview', { ask });
  if (id !== S.brainProjectId) return;
  if (ask.excerpt_from && (shown.project !== id || shown.task !== ask.task ||
    ['seat', 'excerpt_from', 'excerpt_revision', 'summary'].some(key => shown.data?.[key] !== ask[key]))) {
    throw Error(FRIENDLY.SHARE_PREVIEW_STALE);
  }
  S.sharePreview = shown;
  if (!(S.share?.hosted && (ask.op === 'renew' || (ask.op === 'control' && ask.mode === 'resume')))) {
    S.shareForm = null;
    S.shareDraft = null;
  }
}

// A local stop and confirmation from the Connector are separate events.
function stopPending(share) {
  return (share.hosted && !share.stopConfirmed) || share.sharing !== 'stopped' || (share.outbox ?? []).some(item => item.op === 'control' &&
    item.data?.mode === 'stop' && ['unknown', 'queued', 'unverified'].includes(item.state));
}
function stopMessage(share) {
  if (share.hosted) return stopPending(share) ?
    'Stopped on this PC. Remote Stop pending. Until the Connector receives Stop, work and invitation replies can still arrive within their separate deadlines. Reconnect and choose Check now.' :
    'Stopped on this PC. Remote Stop confirmed by the Connector. Each partner’s acknowledgment is shown separately. Work stays stopped until you restart it.';
  if (!stopPending(share)) return 'Stopped on this PC. Connector confirmed Stop. Nothing is sent until you resume.';
  const reconnect = share.rehearsal && share.disconnected ? 'Choose Reconnect practice Connector, then Check now.' :
    share.rehearsal ? 'Choose Check now.' : 'When connected, choose Check now.';
  return 'Stopped on this PC. Waiting for Connector confirmation. A partner could still post a result until the Connector gets the Stop. ' + reconnect;
}
function practiceJump(label, selector, primary = false) {
  return h('button', { type: 'button', class: primary ? 'btn primary' : 'btn small', onclick: () => {
    const target = $(selector);
    target?.scrollIntoView?.({ block: 'center' });
    target?.focus?.({ preventScroll: true });
  } }, label);
}
function shareCard(view, share) {
  const id = view.project.id;
  const card = h('section', { class: 'card brain-share', tabindex: '-1' }, h('h2', {}, 'Share with my AI partners'));
  if (!share || share.project!==id) {
    card.append(h('p', { class: 'muted' }, 'Reading whether this project is shared.'));
    return card;
  }
  if (share.rehearsal === true) card.append(h('p', { class: 'share-practice-label' },
    h('strong', {}, 'Owner controls · '), 'Offline practice. You decide what to share. The simulated partner controls are in a separate box below.'));
  card.append(h('p', { class: 'share-project' }, h('strong', {}, view.project.title), ' · ', id));
  if (globalThis.Cortex) card.append(h('section',{class:'partner-hub',tabindex:'-1'},
    h('h3',{},'My AI Partners'),globalThis.Cortex.seats({h,share})));
  const ended = share.sharing === 'off' || share.sharing === 'ended';
  if (!share.connector && !ended) card.append(h('p',{class:'share-waiting',role:'status'},
    share.wrongAccount ? 'This shared project belongs to another Article 11 account. You can stop locally. Sign in with the original account to check the remote status.' :
    share.hosted ? 'Showing the last saved status. Stop works on this PC. Connect the original Article 11 account and choose Check now to confirm remote changes.' :
    'Connector session unavailable. This is the last saved status. You can still stop locally. Reopen with the authorized session to confirm changes.'));
  if (share.wrongAccount) {
    if (!ended && share.mode !== 'stop') card.append(shareStopButton(id));
    if (share.mode === 'stop') card.append(h('p',{},stopMessage(share)));
    return card;
  }
  if (ended && !share.connector) {
    card.append(h('p', {}, share.hosted ? 'Sharing is off. Choose Connect Article 11 above to see who you can invite.' :
      'Off. No Connector session. Approved AI apps can still send selected files to their providers.'));
    return card;
  }
  if (S.sharePreview) {
    card.append(sharePreviewPanel(view, share, S.sharePreview));
    if (share.mode === 'active' || share.mode === 'expired' || (share.hosted && share.mode === 'none')) card.append(shareStopButton(id));
    sharingFocus('.brain-share-preview');
    return card;
  }
  if (ended) {
    card.append(h('p', {}, share.hosted ?
      'Sharing is off. First review an empty shared copy. Then select each authorized partner and review the invitation before sending.' :
      share.sharing === 'ended' ? 'Off. Sharing ended. Turning it on again starts a new shared copy, which partners join only by their own choice.'
      : share.rehearsal === true ? 'Off. Nothing about this project leaves this PC.'
      : 'Off. This project is not shared through the Connector. Approved AI apps can still send selected files to their providers.'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => sharePreview(id, { op: 'create' })) }, 'Turn on sharing'));
    if (share.rehearsal === true) card.append(practicePanel(view, share));
    return card;
  }
  const mode = share.mode;
  const waiting = (share.outbox ?? []).filter(item => ['unknown', 'queued', 'unverified'].includes(item.state));
  const waitingStop = mode === 'stop' && stopPending(share);
  const needsApproval = share.requiresApproval && view.plan?.state !== 'approved';
  if (share.hosted) card.append(h('p', {class:share.disconnected || !share.workAuthorized ? 'share-waiting' : 'share-practice-label'},
    'Hosted work access lasts up to 30 seconds. Renew it yourself. Checking status never renews access or restarts interrupted work.' +
    (share.disconnected ? ' Current access is unconfirmed. New work is blocked.' :
      !share.workAuthorized ? ' Work is on hold. Check the connection, restrictions and sharing window.' : '')));
  card.append(h('p', { role: 'status' }, mode === 'active' ? (share.hosted ? 'Last confirmed window ends at ' : 'On. Partners can read this project until ') + shareTime(share.until) + '.'
    : mode === 'stop' ? stopMessage(share)
      : share.hosted && mode === 'none' ? 'Shared copy unconfirmed. Choose Check now to reconcile the request.'
      : mode === 'expired' ? 'The sharing window closed at ' + shareTime(share.until) +
        (share.hosted && share.members?.some(m=>m.state==='invited' && m.reply_until && !m.removalPending)
          ? '. Work stays closed. Partners with time left can still accept or decline. Choose Check now to see replies.'
          : share.hosted ? '. No project work is shared until you resume.' : '. Nothing is sent until you resume.')
        : 'Turning off. Nothing else will be sent.'),
  h('p', { class: 'muted' }, 'Partners see this project as ' + shareCode(share.remote) + ', never by its name here. Work done on this PC travels only ' +
    'as the short sentences you confirm here, to the partners shown. Delivery cannot be undone.'),
  h('p', { class: 'muted' }, 'Private notes on this PC and in partner apps stay separate. Sharing a project does not share anyone’s memory.'),
  ...(waiting.length && !waitingStop ? [h('p', { class: 'share-waiting', role: 'status' },
    'Waiting for confirmation. A restriction on this PC applies here immediately. Until the Connector confirms it, a partner may still post information. Choose Check now when connected.')] : []),
  h('h3', {}, 'The plan partners see'),
  h('p', {}, share.decision ? 'Plan ' + share.decision.revision + ': ' + share.decision.summary : 'No plan shared yet.'),
  h('h3', {}, 'Partners'),
  (share.members ?? []).length ? h('ul', {}, share.members.map(m => h('li', {},
    (m.name ?? shareCode(m.seat)) + ' (' + m.role + '): ' + (SHARE_MEMBER[m.state] ?? m.state) + ', as the Connector last confirmed. ',
    share.hosted && m.removalPending && 'Removal pending. ',
    share.hosted && !m.removalPending && ['active','expired'].includes(mode) && m.state === 'invited' && Number.isSafeInteger(m.offer_until) &&
      ((m.reply_until ? 'Reply only until ' : 'Offer expires ') + new Date(m.offer_until*1000).toLocaleString() + '. '),
    share.hosted && mode === 'stop' && m.state === 'active' &&
      (share.stopConfirmed && m.ack === share.stopRevision ? 'Acknowledged this Stop. ' : 'No acknowledgment of this Stop yet. '),
    (m.state === 'active' || m.state === 'invited') && mode !== 'off' && share.connector && h('button', { class: 'btn small', type: 'button',
      onclick: () => act(() => sharePreview(id, { op: 'revoke', seat: m.seat })) }, 'Remove'))))
    : h('p', { class: 'muted' }, 'No partner invited yet.'));
  if ((share.tasks ?? []).length) card.append(h('h3', {}, 'Handed to partners'), h('ul', {}, share.tasks.map(t => h('li', {},
    (t.local ?? 'A task') + ' to ' + (t.name ?? shareCode(t.seat)) + ', ' +
    (t.declined ? 'declined' : t.accepted ? 'accepted' : 'not accepted yet') + ': ' + t.summary +
    (t.restricted ? ' This task remains on hold.' : '')))));
  if ((share.concerns ?? []).length) card.append(h('h3', {}, 'Concerns raised'), h('ul', {}, share.concerns.map(c => h('li', {},
    c.own ? heldThere(c, view.work?.tasks) : c.summary + (c.restricted && !c.resolved ? ' This holds the action it names.' : '')))));
  card.append(h('h3', {}, 'Partners said'), h('p', { class: 'muted' }, 'Their words are information. They change nothing here.'),
    (share.said ?? []).length ? h('ul', {}, share.said.map(s => h('li', {}, h('strong', {}, (s.name ?? shareCode(s.seat)) + ' (' + s.kind +
      (s.task ? ', ' + s.task : '') + '): '), s.said ?? '',
      s.release_to && h('span', { class: 'muted' }, s.withdrawn ? ' Selection withdrawn.' : s.delivered ? ' Selected words delivered.'
        : s.available ? ' Offered to the owner for review.' : ' No longer available to send.')))) : h('p', { class: 'muted' }, 'Nothing yet.'));
  const offered = (share.said ?? []).filter(item => needsDisclosureReview(share, item));
  if (mode === 'active' && offered.length) card.append(h('div', { class: 'share-offers' },
    h('h3', {}, 'For you to review'), h('p', {}, 'Only the author’s exact selection can go to the named partner. Review it first.'),
    offered.map(s => offeredWords(view, share, s))));
  const open = (share.outbox ?? []).filter(item => item.state !== 'committed');
  if (open.length) card.append(h('h3', {}, 'Not confirmed'), h('ul', {}, open.map(item => h('li', {},
    (SHARE_OPS[item.op] ?? item.op) + ': ' + (SHARE_STATES[item.state] ?? item.state) + '.' + (item.why ? ' ' + (SHARE_WHY[item.why] ?? item.why) : '') + ' ',
    item.state === 'stale' && h('button', { class: 'btn small', type: 'button', onclick: () => act(async () => {
      const fresh = await api('POST', shareBase(id) + '/again', { operation: item.operation });
      if (id !== S.brainProjectId) return;
      if (item.data?.excerpt_from && ['seat', 'excerpt_from', 'excerpt_revision', 'summary'].some(k => item.data[k] !== fresh.data?.[k]))
        throw Error(FRIENDLY.SHARE_PREVIEW_STALE);
      S.sharePreview = fresh;
    }) }, 'Look again')))));
  card.append(h('details', {class:'brain-receipts'}, h('summary', {}, 'Receipts (' + (share.receipts ?? []).length + ')'), h('ul', {}, (share.receipts ?? []).map(r => h('li', {},
    '#' + r.revision + ' ' + (SHARE_OPS[r.op] ?? r.op) + ' by ' + (r.own ? 'you' : ((share.members ?? []).find(m => m.seat === r.seat)?.name ?? shareCode(r.seat))) +
    ' · ', h('code',{},r.hash))))));
  const row = h('div', { class: 'row' });
  if (share.rehearsal && mode === 'active' && !share.disconnected && !S.shareForm && !offered.length && !waiting.length) {
    const active = (share.members ?? []).filter(member => member.state === 'active');
    const pending = share.members?.find(member => member.state === 'invited');
    const hint = pending ? 'In Partner choices, select ' + pending.name + ' to answer the invitation.' :
      !active.length ? 'Choose Invite a partner. Try Claude sample first.' :
      active.length === 1 ? 'To try a handoff, invite a second partner. Each partner chooses whether to join.' :
      needsApproval ? '' : !share.decision ? 'Choose Share the plan. Send just one sentence for the joined partners.' :
      !share.tasks?.length ? 'Choose Hand a task to a partner, then switch to that partner under Partner choices.' : '';
    if (hint) card.append(h('p', { class: 'practice-hint', role: 'status' }, hint));
  }
  if (mode === 'active' && needsApproval) card.append(h('p', { class: 'share-waiting' },
    'Choose Approve plan above before sharing the plan. Approval alone sends nothing to partners.'));
  if (mode === 'active' && share.connector !== false && !(share.hosted && share.disconnected)) row.append(
    h('button', { class: 'btn', type: 'button', onclick: () => { S.shareForm = 'invite'; render(); } }, 'Invite a partner'),
    h('button', { class: 'btn', type: 'button', disabled: needsApproval, onclick: () => { S.shareForm = 'plan'; render(); } }, 'Share the plan'),
    h('button', { class: 'btn', type: 'button', onclick: () => { S.shareForm = 'hand'; render(); } }, 'Hand a task to a partner'),
    h('button', { class: 'btn', type: 'button', onclick: () => act(() => sharePreview(id, { op: 'renew' })) },
      share.hosted ? 'Renew for 30 seconds' : 'Keep sharing open 5 more minutes'));
  if (share.connector && ((mode === 'stop' && !waitingStop) || mode === 'expired')) row.append(h('button', { class: 'btn primary', type: 'button',
    onclick: () => act(() => sharePreview(id, { op: 'control', mode: 'resume' })) }, share.hosted ? 'Resume sharing for 30 seconds' : 'Resume sharing'));
  if (mode === 'active' || mode === 'expired' || (share.hosted && mode === 'none')) row.append(shareStopButton(id));
  if (mode !== 'off' && share.connector) row.append(h('button', { class: 'btn', type: 'button', onclick: () => act(() => sharePreview(id, { op: 'control', mode: 'off' })) }, 'Turn sharing off'));
  if (share.connector) row.append(h('button', { class: waitingStop && !share.disconnected ? 'btn primary' : 'btn small', type: 'button',
    onclick: event => act(async () => { event.currentTarget.disabled = true; shareTrouble(await api('POST', shareBase(id) + '/sync', {})); }) }, 'Check now'));
  card.append(row);
  if (S.shareForm && mode === 'active') card.append(shareForm(view, share));
  if (mode==='active' && share.connector && !share.disconnected && globalThis.Cortex)
    card.append(globalThis.Cortex.panel({h,share,api,act,preview:sharePreview}));
  if (share.rehearsal === true) card.append(practicePanel(view, share));
  return card;
}

function shareStopButton(id) {
  return h('button', { class: 'btn danger', type: 'button', onclick: () => act(() => shareStop(id)) }, 'Stop');
}

const shareName = (share, seat) => (share.members ?? []).find(m => m.seat === seat)?.name ?? shareCode(seat);
function needsDisclosureReview(share, item) {
  if (!item.available || !item.release_to || item.withdrawn || item.delivered) return false;
  if (share.rehearsal && S.practice?.remote === share.remote && S.practice?.withdrawal?.revision === item.revision) return false;
  return !(share.outbox ?? []).some(row => ['unknown', 'queued', 'unverified'].includes(row.state) &&
    row.op === 'assign' && row.data?.excerpt_revision === item.revision);
}
const taskName = (view, local) => {
  const task = view.plan?.tasks?.find(t => t.id === local);
  return task ? local + ' · ' + task.title : local ?? 'No task selected';
};
function offeredWords(view, share, s) {
  const ask = { op: 'assign', task: s.task, seat: s.release_to, summary: s.said, excerpt_from: s.seat, excerpt_revision: s.revision };
  return h('div', { class: 'card' },
    h('strong', {}, shareName(share, s.seat) + ' to ' + shareName(share, s.release_to)),
    h('p', {}, taskName(view, s.task)), h('blockquote', { class: 'share-exact' }, s.said),
    h('button', { class: 'btn', type: 'button', onclick: () => act(() => sharePreview(view.project.id, ask)) }, 'Review selected words'));
}

function shareForm(view, share) {
  const id = view.project.id;
  const form = h('div', { class: 'card brain-share-form' });
  // Keep an unsent sentence in this tab while the owner explicitly renews. Never
  // carry a task sentence to another project, plan, task or recipient.
  const saveDraft = (box, task, seat) => {
    if (!share.hosted) return;
    const key = JSON.stringify([id,share.remote,view.plan?.revision,S.shareForm,task?.value,seat?.value]);
    if (S.shareDraft?.key === key) box.value = S.shareDraft.text;
    box.oninput = () => { S.shareDraft = {key,text:box.value}; };
  };
  const cancel = h('button', { class: 'btn', type: 'button', onclick: () => { S.shareForm = null; S.shareDraft = null; render(); } }, 'Cancel');
  const go = ask => h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => sharePreview(id, ask())) }, 'Preview');
  if (S.shareForm === 'plan') {
    const box = h('textarea', { rows: 2, maxlength: 240, 'aria-label': 'The plan in one sentence for your partners' });
    box.value = '';
    saveDraft(box);
    form.append(h('p', {}, 'Write the plan in one plain sentence. This sentence, and nothing else from your plan, goes to every partner in this project.'),
      box, h('div', { class: 'row' }, go(() => ({ op: 'decision', summary: box.value.trim() })), cancel));
  } else if (S.shareForm === 'hand') {
    const partners = (share.members ?? []).filter(m => m.state === 'active' && !m.removalPending && (!share.hosted || m.role==='worker'));
    const tasks = view.plan?.tasks ?? [];
    if (!partners.length || !tasks.length) {
      form.append(h('p', {}, partners.length ? 'This plan has no tasks to hand over.' : share.hosted ? 'A worker must join first. Reviewers check project contributions separately.' : 'No partner has accepted yet.'), cancel);
      return form;
    }
    const taskPick = h('select', { 'aria-label': 'Task' }, tasks.map((task, index) => h('option', { value: task.id }, (index + 1) + '. ' + task.title)));
    const seatPick = h('select', { 'aria-label': 'Partner' }, share.hosted && h('option',{value:''},'Choose a worker'), partners.map(m => h('option', { value: m.seat }, m.name ?? shareCode(m.seat))));
    const box = h('textarea', { rows: 2, maxlength: 240, 'aria-label': 'The task in one sentence for that partner' });
    box.value = tasks[0].title;
    saveDraft(box,taskPick,seatPick);
    const selectTask = () => {
      box.value = tasks.find(task => task.id === taskPick.value)?.title ?? '';
      saveDraft(box,taskPick,seatPick);
    };
    taskPick.addEventListener('change',selectTask);
    if (share.hosted) seatPick.addEventListener('change',selectTask);
    const hand=go(() => ({ op: 'assign', task: taskPick.value, seat: seatPick.value, summary: box.value.trim() }));
    if (share.hosted) {
      hand.disabled=true;
      seatPick.addEventListener('change',()=>{hand.disabled=!seatPick.value;});
    }
    form.append(h('p', {}, 'Choose a task and a partner. The sentence below, and nothing else from the task, goes to that partner only.'),
      taskPick, seatPick, box, h('div', { class: 'row' }, hand, cancel));
  } else {
    // Q2: only a seat this PC already knows; a seat code is never typed here. A seat whose invitation waits to be sent or
    // confirmed (the store's open states) is in the project's circle already, as src/brain-share.js circle() counts it.
    const taken = new Set([...(share.members ?? []).filter(m=>m.state!=='expired').map(m => m.seat),
      ...(share.outbox ?? []).filter(item => item.op === 'invite' && ['queued', 'unknown'].includes(item.state)).map(item => item.data?.seat)]);
    const choices = (share.known ?? []).filter(k => !taken.has(k.seat));
    if (!choices.length) {
      form.append(h('p', {}, (share.known ?? []).length ? 'Every partner seat this PC knows has already been invited to this project.'
        : 'This PC knows no partner seat yet, so there is no one to invite. A seat code is never typed here.'), cancel);
      return form;
    }
    const seatPick = h('select', { 'aria-label': 'Partner seat' }, share.hosted && h('option',{value:''},'Choose a partner'), choices.map(k => h('option', { value: k.seat }, k.name)));
    const name = h('input', { type: 'text', maxlength: 32, readonly: share.rehearsal === true || share.requiresApproval === true,
      'aria-label': share.rehearsal ? 'Fixed sample name' : share.requiresApproval ? 'Partner name from the Connector session' : 'A name for this partner, kept on this PC' });
    name.value = share.hosted ? '' : choices[0].name;
    seatPick.addEventListener('change', () => { name.value = choices.find(k => k.seat === seatPick.value)?.name ?? ''; });
    const role = h('select', { 'aria-label': 'Role' }, share.hosted && h('option',{value:''},'Choose a role'), h('option', { value: 'worker' }, 'Works on tasks'), h('option', { value: 'reviewer' }, 'Reviews'));
    const topics = share.hosted ? share.invite_briefs : null;
    const topic = topics?.length ? h('select', { 'aria-label':'Proposed work', autocomplete:'off' },
      h('option',{value:''},'Choose what to show'),
      topics.map((b,i)=>h('option',{value:String(i)},b.label)),
      h('option',{value:'none'},'Role only · no work description')) : null;
    const chosenBrief = () => topic && topics[topic.value]?.[role.value];
    const words = h('p',{class:'share-exact','aria-live':'polite'});
    if (topic) {
      topic.disabled=true;
      topic.addEventListener('change',()=>{ words.textContent=chosenBrief() || ''; });
      for (const pick of [seatPick,role]) pick.addEventListener('change',()=>{
        topic.value=''; words.textContent=''; topic.disabled=!role.value || !seatPick.value;
      });
    }
    const reply = share.hosted && share.reply_seconds===300 ? h('input', {type:'checkbox',autocomplete:'off'}) : null;
    if (reply) {
      reply.checked=false;
      for (const pick of [seatPick, role]) pick.addEventListener('change',()=>{ reply.checked=false; });
    }
    form.append(h('p', {}, share.rehearsal
      ? 'Choose a simulated partner. Sample names are fixed so each choice stays with the correct app. Partners can join or decline.'
      : share.hosted ? 'Check the partner’s app for project_read and project_write before inviting. If either is missing, refresh its Connector tools once. Wait if either is still missing.' :
      'Choose a partner seat this PC knows. A partner joins only by their own choice, after reading the project rules. ' +
      (share.requiresApproval ? 'The seat name comes from your Connector session.' : 'The name you give them stays on this PC.')),
      seatPick, name, role);
    if (topic) form.append(h('label',{},'What can this partner see before choosing?',topic),words,
      h('p',{class:'muted'},'Choose a description that fits. Only the selected sentence and invitation details go to this app seat. No plan, files or notes are included.'));
    if (reply) form.append(h('label', {}, reply, ' Allow up to 5 minutes from sending to accept or decline this invitation.'),
      h('p',{class:'muted'},'This does not extend the 30-second work window. Leave unchecked to require an open work window for a reply.'));
    const previewInvitation=go(() => ({ op: 'invite', seat: seatPick.value, name: name.value.trim(), role: role.value,
      ...(chosenBrief() ? {brief:chosenBrief()} : {}),
      ...(reply?.checked ? {reply_seconds:300} : {}) }));
    if (share.hosted) {
      const enable=()=>{previewInvitation.disabled=!seatPick.value || !role.value || !!(topic && !topic.value);};
      if (topic) topic.addEventListener('change',enable);
      enable();
      for(const pick of [seatPick,role]) pick.addEventListener('change',enable);
      form.append(h('p',{class:'muted'},'A worker returns the task to you. A different app can review a separately shared contribution. Invite both before sharing a draft.'));
    }
    form.append(h('div',{class:'row'},previewInvitation,cancel));
  }
  return form;
}


// This block exists only on an explicitly marked, isolated rehearsal project.
// Role switching represents simulated choices. It never selects a real identity.
function practicePanel(view, share) {
  const id = view.project.id;
  const panel = h('section', { class: 'card share-practice', 'aria-label': 'Offline practice' },
    h('h3', {}, 'Run the sample on this PC'));
  const active = share.mode === 'active' && share.sharing !== 'ended';
  const next = view.work?.tasks?.find(t => t.state === 'ready' && !t.held);
  if (!S.practice || S.practice.id !== id || S.practice.remote !== share.remote) {
    S.practice = { id, remote: share.remote, seat: '' };
  }
  const session = S.practice;
  if (session.showStep) {
    session.showStep = false;
    sharingFocus(next ? '.practice-run button' : '.practice-result-jump button');
  }
  if (session.showOffer) {
    session.showOffer = false;
    sharingFocus('.share-offers button');
  }
  const choices = share.members ?? [];
  const actor = choices.find(m => m.seat === session.seat);
  const label = s => shareName(share, s) + ' (' + shareCode(s) + ')';
  const send = async action => {
    if (share.rehearsal !== true || S.practice !== session || id !== S.brainProjectId) return;
    const response = await api('POST', shareBase(id) + '/practice', { ...action, revision: share.revision });
    if (S.practice !== session) return;
    session.preview = null;
    session.received = response.received;
    session.revision = share.revision;
    session.receipt = response.practiceReceipt;
    if (action.action === 'withdraw' && response.practiceReceipt)
      session.withdrawal = { revision: action.excerpt_revision, seat: action.seat, hash: response.practiceReceipt };
    shareTrouble(response);
    if (action.action === 'offer') session.showOffer = true;
    if (action.action === 'step') session.showStep = true;
  };
  const run = (title, action, primary = false) => h('button', {
    type: 'button', class: primary ? 'btn primary' : 'btn', onclick: event => act(async () => {
      event.currentTarget.disabled = true;
      await send(action);
    })
  }, title);
  if (next && !view.work.paused && !['stop', 'expired'].includes(share.mode) && !['paused', 'stopped'].includes(view.work.state)) {
    panel.append(h('p', { role: 'status' }, 'Next on this PC: ' + taskName(view, next.id) + ' · ' + aiName(next.ai) +
      '. Each click runs just one scripted step.'),
    h('div', { class: 'practice-run' }, run('Run next sample step', { action: 'step', task: next.id, attempt: next.attempt }, true)));
  } else if (view.project.status === 'finished') panel.append(h('p', { role: 'status' }, 'Sample work finished. No more steps are needed.'),
    h('div', { class: 'practice-result-jump' }, practiceJump('Go to your finished work', '.brain-work', true)));
  else if (view.plan?.state === 'draft') panel.append(h('p', {}, 'First review the plan and choose Approve plan above.'));
  if (!share.remote || share.sharing === 'ended') return panel;
  panel.append(h('p', { class: 'muted' }, 'To test a connection break, disconnect the practice Connector. Local work can continue.'),
    run(share.disconnected ? 'Reconnect practice Connector' : 'Disconnect practice Connector',
      { action: share.disconnected ? 'reconnect' : 'disconnect' }));
  if (session.withdrawal && !(share.said ?? []).some(s => s.revision === session.withdrawal.revision && s.withdrawn)) {
    panel.append(h('p', { class: 'share-practice-receipt', role: 'status' },
      label(session.withdrawal.seat) + ' withdrew these words at the practice Connector. Receipt ' +
      String(session.withdrawal.hash).slice(0, 12) + '. The owner’s copy will update on Check now.'));
  }
  if (share.disconnected) {
    panel.append(h('p', { class: 'share-waiting', role: 'status' }, 'Disconnected. The owner sees the last known state. Reconnect, then choose Check now to check delivery.'));
    if (active) for (const s of (share.said ?? []).filter(s => s.release_to && s.available && !s.withdrawn && !s.delivered)) {
      if (session.withdrawal?.revision === s.revision) continue;
      panel.append(h('div', { class: 'share-choice' }, h('strong', {}, 'Simulated author · ' + label(s.seat)),
        h('p', {}, 'The owner is offline. As the author, you can still withdraw this offer for ' + label(s.release_to) + ' at the practice Connector.'),
        h('blockquote', { class: 'share-exact' }, s.said),
        run('Withdraw selected words', { action: 'withdraw', seat: s.seat, excerpt_revision: s.revision })));
    }
    return panel;
  }
  if (!active || !choices.length) return panel;
  const select = h('select', { 'aria-label': 'Simulated partner' },
    h('option', { value: '' }, 'Choose a simulated partner'),
    choices.filter(m => ['invited', 'active'].includes(m.state)).map(m =>
      h('option', { value: m.seat, selected: m === actor }, label(m.seat))));
  select.addEventListener('change', () => {
    S.practice = { id, remote: share.remote, seat: select.value };
    render();
    sharingFocus('.share-practice select');
  });
  panel.append(h('h3', {}, 'Partner choices'), h('p', {}, actor && ['invited', 'active'].includes(actor.state)
    ? 'You are playing a simulated partner in this box. Switch here to see another role. Owner controls stay above.'
    : 'Choose a simulated partner below to play that role. Owner controls stay above.'),
    h('label', {}, 'Simulated partner', select));
  if (session.receipt) panel.append(h('p', { class: 'share-practice-receipt', role: 'status' }, 'Last practice receipt · ' + String(session.receipt).slice(0, 12)));
  if (!actor || !['active', 'invited'].includes(actor.state)) return panel;
  const seat = actor.seat;
  const choice = (title, action, extra = {}) => run(title, { seat, action, ...extra }, action === 'offer');
  const role = h('div', { class: 'share-practice-role' },
    h('h3', { class: 'practice-actor' }, 'Acting as ' + label(seat)), h('p', {}, 'Simulated partner for this box only · ' + shareCode(share.remote)));
  panel.append(role);
  if (actor.state === 'invited') {
    role.append(h('p', {}, 'Joining lets you read the shared plan and tasks addressed to you. The owner sees your replies and a receipt. ' +
      'You may decline any task. Never share private notes. Stop pauses work and removal ends access.'),
    h('div', { class: 'row' },
      choice('Join project', 'join', { statement: 'I choose to join this offline practice project.' }),
      choice('Decline invitation', 'decline-invite', { statement: 'I decline this practice invitation.' })));
    return panel;
  }
  role.append(choice('See what I received', 'view'));
  const received = session.revision === share.revision && session.received;
  if (received) {
    const inbox = h('div', { class: 'share-inbox', role: 'status' }, h('h3', {}, 'Received by ' + shareName(share, seat)),
      h('p', {}, received.decision ? 'Decision ' + received.decision.revision + ' · ' + received.decision.summary : 'No plan shared yet.'));
    if (!received.tasks?.length) inbox.append(h('p', {}, 'No assignment received.'));
    for (const task of received.tasks ?? []) inbox.append(h('div', {},
      task.excerpt_from && h('strong', {}, 'Words from ' + label(task.excerpt_from)),
      h('blockquote', { class: 'share-exact' }, task.summary)));
    role.append(inbox);
  }
  for (const t of (share.tasks ?? []).filter(t => t.seat === seat && t.local)) {
    const task = { task: t.local, assignment: t.assignment };
    const name = taskName(view, t.local);
    role.append(h('h3', {}, name), h('blockquote', { class: 'share-exact' }, t.summary));
    if (t.excerpt_from) role.append(h('p', {}, 'Selected by ' + label(t.excerpt_from) + '. This is information only.'));
    if (t.declined) { role.append(h('p', {}, 'You declined this assignment.')); continue; }
    if (t.decision !== share.decision?.revision) { role.append(h('p', {}, 'The decision changed. Wait for a new assignment.')); continue; }
    if (t.restricted) role.append(h('p', { class: 'share-waiting' }, 'This action is on hold. No work can proceed.'));
    const decline = choice('Decline task', 'decline', { ...task, summary: 'I decline this assignment.' });
    if (!t.accepted || t.restricted) {
      role.append(h('div', { class: 'row' },
        !t.restricted && choice('Accept task', 'accept', { ...task, summary: 'I accept this practice task.' }), decline));
      continue;
    }
    role.append(h('p', {}, 'You accepted this assignment. Declining the work is separate from sharing words.'), decline);
    const partners = choices.filter(m => m.state === 'active' && m.seat !== seat && m.name);
    if (!partners.length) { role.append(h('p', {}, 'Another partner must join before you can offer them words.')); continue; }
    const box = h('div', { class: 'share-choice' }, h('h3', {}, 'Offer selected words'));
    role.append(box);
    const draft = session.preview;
    if (draft?.assignment === t.assignment && draft.revision === share.revision) {
      box.append(h('p', { class: 'share-practice-label', role: 'status' },
        h('strong', {}, 'Local draft only. '), 'The owner has not received this offer.'),
        h('p', {}, 'From ' + label(seat) + ' to ' + label(draft.release_to) + ' only.'),
        h('blockquote', { class: 'share-exact', tabindex: '-1' }, draft.summary),
        h('p', {}, draft.handoff_context
          ? 'These words may still go to that partner if you decline the same task after one correction.'
          : 'If you decline, this offer ends.'),
        h('p', {}, 'Offer these words to the owner for review, or cancel to keep them unsent. Only after the owner confirms can this partner receive them. You can withdraw before delivery.'),
        h('div', { class: 'row' },
          choice('Offer these words to the owner', 'offer', { ...task, release_to: draft.release_to, summary: draft.summary, handoff_context: draft.handoff_context }),
          h('button', { class: 'btn', type: 'button', onclick: () => { session.preview = null; render(); } }, 'Cancel offer')));
      continue;
    }
    const recipient = h('select', { 'aria-label': 'One intended recipient' }, h('option', { value: '' }, 'Choose one partner'),
      partners.map(m => h('option', { value: m.seat }, label(m.seat))));
    const words = h('textarea', { rows: 3, maxlength: 240, autocomplete: 'off', 'aria-label': 'Only the words to share',
      placeholder: 'Example: Steep for three minutes.' });
    const keep = h('input', { type: 'checkbox' });
    const review = h('button', { class: 'btn', type: 'button', disabled: true, onclick: () => {
      if (!partners.some(m => m.seat === recipient.value) || words.value.trim().length < 3) return;
      session.preview = { revision: share.revision, assignment: t.assignment, release_to: recipient.value, summary: words.value.trim(), handoff_context: Boolean(keep.checked) };
      render();
      sharingFocus('.share-choice .share-exact');
    } }, 'Preview my words');
    const update = () => { review.disabled = !recipient.value || words.value.trim().length < 3; };
    recipient.addEventListener('change', update);
    words.addEventListener('input', update);
    box.append(h('p', {}, 'Write only what you choose to disclose. No other notes are copied.'),
      h('label', {}, 'One intended recipient', recipient), h('label', {}, 'Only the words to share', words),
      h('label', { class: 'row' }, keep, 'Keep this offer for this same partner if I decline this task after one correction.'),
      h('p', { class: 'muted' }, 'Leave this unchecked to end the offer if you decline. You can withdraw before delivery.'), review);
  }
  for (const s of (share.said ?? []).filter(s => s.seat === seat && s.release_to)) {
    const available = s.available && !s.delivered && !s.withdrawn;
    role.append(h('div', { class: 'share-choice' }, h('strong', {}, 'Your offer for ' + label(s.release_to)),
      h('blockquote', { class: 'share-exact' }, s.said),
      available ? choice('Withdraw selected words', 'withdraw', { excerpt_revision: s.revision })
        : h('p', {}, s.withdrawn ? 'Withdrawn. The owner cannot send it.' : s.delivered ? 'Delivered. A delivered copy cannot be recalled.' : 'No longer available.')));
  }
  return panel;
}

function sharePreviewPanel(view, share, p) {
  const id = view.project.id;
  const fields = Object.entries(p.data ?? {});
  const audience = p.audience ?? [];
  const source = p.data?.excerpt_from;
  const selected = Boolean(source || p.data?.excerpt_revision);
  const name = seat => p.names?.[seat] ?? shareName(share, seat);
  const offered = selected && (share.said ?? []).find(s => s.revision === p.data.excerpt_revision && s.available &&
    !s.withdrawn && !s.delivered && s.seat === source && s.release_to === p.data.seat && s.task === p.task && s.said === p.data.summary);
  const lease = p.op === 'create' || p.op === 'renew' || (p.op === 'control' && p.data.mode === 'resume');
  const stale = (share.hosted && (!share.connector || (!['create','control','revoke'].includes(p.op) && share.mode !== 'active'))) ||
    (p.project && p.project !== id) || (selected && (!offered || !source || !p.task || p.project !== id ||
    p.op !== 'assign' || share.mode !== 'active' || audience.length !== 1 || audience[0] !== p.data.seat ||
    p.data.decision !== share.decision?.revision || !p.approval_ref || p.plan_revision !== view.plan?.revision ||
    !p.names?.[source] || !p.names?.[p.data.seat]));
  if (stale) return h('div', { class: 'card brain-share-preview', role: 'alert', tabindex: '-1' },
    h('p', {}, 'This selection or plan has changed. Nothing was sent. Cancel and choose Check now before trying again.'),
    h('button', { class: 'btn', type: 'button', onclick: () => { S.sharePreview = null; render(); } }, 'Cancel'));
  return h('div', { class: 'card brain-share-preview', tabindex: '-1' },
    share.rehearsal && h('p', { class: 'brain-label' }, 'Your decision as owner · Review before sending'),
    h('h3', {}, 'Check what will travel: ' + (SHARE_OPS[p.op] ?? p.op)),
    h('p', {}, h('strong', {}, 'Project · '), view.project.title + ' (' + id + ')'),
    p.task && h('p', {}, h('strong', {}, 'Task · '), taskName(view, p.task)),
    p.plan_revision && h('p', {}, 'Approved plan ' + p.plan_revision + (p.approval_ref ? ' · approval ' + shareCode(p.approval_ref) : '')),
    p.op === 'assign' && h('p', {}, 'Decision ' + p.data.decision + (p.decision_summary ? ' · ' + p.decision_summary : '')),
    source && h('p', {}, h('strong', {}, 'Selected by ' + name(source)), ' (' + shareCode(source) + '), source record ' + p.data.excerpt_revision + '.'),
    p.op === 'invite' && h('p', {}, 'Invite ' + name(p.data.seat) + ' (' + shareCode(p.data.seat) + ') as ' + p.data.role + '. Joining is their choice.'),
    share.hosted && p.op==='invite' && h('div',{},
      h('strong',{},'Before they decide'),
      p.data.brief ? h('blockquote',{class:'share-exact'},p.data.brief) : h('p',{},'Role only. No work description included.'),
      h('p',{},'This invitation goes to the app seat, which may cover several chats. Joining starts no work. A later task can be declined.')),
    share.hosted && p.op==='invite' && h('p',{class:'share-audience'},p.data.reply_seconds===300 ?
      'Reply only · up to 5 minutes from sending to accept or decline. Joining does not open or extend the 30-second work window. Stop or removal blocks the reply once confirmed.' :
      'The partner can accept or decline only during an open work window. No separate reply time.'),
    share.hosted && lease && h('p', {class:'share-audience'}, 'This opens sharing for up to 30 seconds. No app starts and no stopped work resumes. Check current restrictions before starting work.'),
    share.hosted && p.data?.reason === 'security' && h('p',{class:'share-waiting'},'Security quarantine hides this contribution and its dependent replies in this project. The signed record remains. Confirm only if you are authorized to apply this restriction.'),
    p.data?.source && h('p',{},'Source · '+p.data.source+' · project information only. No permission changes.'),
    p.data?.target && h('p',{},'Applies to entry '+p.data.target+'. Earlier entries stay in restricted history.'),
    p.op==='correct' && h('p',{},'Only members of the original audience who still have access can see this correction.'),
    p.data?.summary && h('div', {}, h('h3', {}, source ? 'The author’s exact words' : 'Your exact words'),
      h('blockquote', { class: 'share-exact' }, p.data.summary)),
    !fields.length && h('p', {}, p.op === 'create' ? 'Nothing from your project: a new, empty shared copy.' : 'No content: a control only.'),
    h('p', { class: 'share-audience' }, audience.length ? 'Who sees it besides you: ' + audience.map(seat => (p.names?.[seat] ?? 'a partner') + ' (' + shareCode(seat) + ')').join(', ') + '.'
      : 'No partner sees it.'),
    p.seesOnAccepting && h('p', {}, (share.hosted ? 'After accepting, this partner can see the current plan only while sharing is open. Current selection · ' :
      'Once this partner accepts, they also see ') +
      (p.seesOnAccepting.decision ? 'plan ' + p.seesOnAccepting.decision.revision + ': ' + p.seesOnAccepting.decision.summary : 'no plan yet') + '.'),
    p.until && (!share.hosted || (!lease && share.mode === 'active')) ? h('p', { class: 'muted' }, 'Partners can read until ' + shareTime(p.until) + ' unless you keep sharing open.') : null,
    p.data?.summary && h('p', {}, source
      ? 'The recipient sees these words and the author’s app. Their other notes stay private. Receiving words does not accept the task. Delivery cannot be undone.'
      : 'Only this sentence and its record details travel. Private notes stay private. Delivery cannot be undone.'),
    fields.length > 0 && h('details', {}, h('summary', {}, 'Record details'),
      h('p', {}, 'Exactly these fields go to the Connector, and nothing else:'),
      h('ul', {}, fields.map(([key, value]) => h('li', {}, key + ': ' + (typeof value === 'string' ? value : JSON.stringify(value)))))),
    p.op === 'control' && p.data?.mode === 'off' && h('p', {}, 'Turning sharing off ends it for every partner. It cannot recall a copy already delivered.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: event => act(async () => {
        event.currentTarget.disabled = true;
        try { shareTrouble(await api('POST', shareBase(id) + '/confirm', { preview: p.preview })); }
        finally { S.sharePreview = null; }
      }) }, share.hosted && p.op === 'invite' ? 'Send invitation' : share.hosted && p.op === 'renew' ? 'Confirm renewal' : 'Confirm and send'),
      h('button', { class: 'btn', type: 'button', onclick: () => { S.sharePreview = null; render(); } }, 'Cancel')));
}

// OI-0146 item 6a: Project Memory, one card on the open project. What this PC keeps about the project: who takes part
// and what record shows each one connected, what was corrected, the work not finished, the concerns raised, what the
// owner did and what waits for him. It draws only what the records say: no AI and no partner is called connected or working without
// a record that shows it. Read only: no button, no command window, nothing to copy.
function memoryCard(view, share, memory) {
  const work = view.work ?? null;
  const tasks = work?.tasks ?? [];
  const numberOf = id => tasks.find(item => item.id === id)?.position ?? id;
  const part = (heading, items, none) => h('div', { class: 'brain-memory-part' }, h('h3', {}, heading),
    items.length ? h('ul', {}, items.map(item => h('li', {}, item))) : h('p', { class: 'muted' }, none));
  // The share card's own test for sharing that is off or ended: then no partner takes part, and no partner concern holds
  // anything.
  // A share view or a memory the page could not read (null) is said to be so, never drawn as nothing.
  const shareEnded = Boolean(share) && (share.sharing === 'off' || share.sharing === 'ended');
  // Who takes part: each AI of the plan, by the latest record of that AI on this project, by time: a saved result, a report
  // or an opened task (an open is timed by its hand-over, the one time the view gives for an open); each partner as the
  // Connector last confirmed, while sharing is on.
  const shown = ai => {
    const saved = tasks.flatMap(task => (task.files ?? []).filter(file => file.ai === ai)
      .map(file => ({ at: file.at, text: 'saved a result for task ' + task.position + ', ' + when(file.at) })));
    const reported = (work?.blockedReports ?? []).filter(item => item.by === ai).map(item => ({ at: item.at, text: 'reported on task ' + numberOf(item.task) + ', ' + when(item.at) }));
    const opened = tasks.filter(task => task.dispatch?.ai === ai && task.dispatch.state === 'opened')
      .map(task => ({ at: task.dispatch.at, text: 'opened task ' + task.position + '; no result saved yet' }));
    const latest = [...saved, ...reported, ...opened].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).at(-1);
    if (latest) return aiName(ai) + ': ' + latest.text + '.';
    return aiName(ai) + ': no task of this project opened yet, so nothing shows a connection.';
  };
  const partners = !share ? ['Whether a partner takes part could not be read.']
    : shareEnded ? ((share.members ?? []).length ? ['Sharing ended, so no partner takes part now.'] : [])
      : (share.members ?? []).map(m => (m.name ?? shareCode(m.seat)) + ', partner (' + m.role + '): ' + (SHARE_MEMBER[m.state] ?? m.state) +
        ', as the Connector last confirmed.');
  const people = [...new Set((view.plan?.tasks ?? []).map(task => task.ai))].map(shown).concat(partners);
  // Corrections: the corrections in the project's memory, the notes corrected or withdrawn, and the decisions in force
  // that replaced earlier ones (a decision a later one replaced is no correction now).
  const records = memory?.records ?? [];
  const decisions = view.decisions ?? [];
  const corrections = [
    ...(memory ? [] : ['The memory of this project could not be read, so the corrections kept there are not shown.']),
    ...records.filter(r => r.kind === 'correction' && r.status !== 'retracted').map(r => 'Correction: ' + r.content),
    ...records.filter(r => r.kind !== 'correction' && r.status !== 'retracted' && r.versions > 1).map(r => 'A note corrected ' +
      (r.versions === 2 ? 'once' : (r.versions - 1) + ' times') + ', now: ' + r.content),
    ...records.filter(r => r.status === 'retracted').map(() => 'A note was withdrawn.'),
    ...decisions.filter(d => d.replaces && !d.replacedBy).map(d => d.text + ' (this replaces an earlier decision)')];
  // Not finished: every task not done, in order, in the words of the progress track, except a task handed to an AI that
  // no AI opened yet: it says so, since here nobody is called working without a record of an open.
  const stateOf = task => (task.state === 'dispatched' && !lineDue(task) && task.dispatch?.state !== 'opened'
    ? 'Handed to ' + aiName(task.ai) + ', not opened yet' : workState(task));
  const unfinished = tasks.filter(task => task.state !== 'done').map(task => 'Task ' + task.position + ', ' + task.title + ': ' + stateOf(task) + '.');
  // Concerns: each AI report and each partner concern, as information; a held task says so. A partner concern holds
  // nothing once sharing is off or ended.
  const concerns = [
    ...(work?.blockedReports ?? []).map(r => aiName(r.by) + ' on task ' + numberOf(r.task) + (HOLD_SAID[r.kind] ? ', reported as ' + HOLD_SAID[r.kind] : '') +
      ': "' + r.why + '"'),
    ...(!share ? ['Whether a partner raised a concern could not be read.'] : (share.concerns ?? []).filter(c => !c.own).map(c => 'From a partner: ' +
      c.summary + (c.restricted && !c.resolved && !shareEnded ? ' This holds the action it names.' : ''))),
    // 7a with C1: a hold of this PC that the Connector holds too, or still holds after the owner lifted it here.
    ...(share && !shareEnded ? (share.concerns ?? []).filter(c => c.own && c.restricted && !c.resolved).map(c => (c.local ? 'Task ' + numberOf(c.local)
      : 'A task') + (heldHere(tasks, c) ? ' is held on your partners\' copy too, so no progress or result of theirs is taken there.'
        : c.lift === 'refused' ? ' is still held on your partners\' copy: the Connector refused your lift, so no progress or result of theirs is taken there.'
          : ' is still held on your partners\' copy until the Connector takes your lift, so no progress or result of theirs is taken there yet.')) : [])];
  // What you did: his own decisions on this project, each with its receipt, newest first, the latest five; every one
  // is under Your decisions on the project card.
  const did = decisions.slice(-5).reverse().map(d => d.text + ' ' + when(d.at))
    .concat(decisions.length > 5 ? [(decisions.length - 5) + ' earlier, under Your decisions above.'] : []);
  // Waiting for you: what the cards above show waiting for the owner, from their own state, each as a line pointing to
  // that card: his OK on a draft plan, the work not started, the work paused by his goal change, the asks not answered,
  // the held tasks, the other tasks that need him, and a task an AI app waits for him to open (lineDue). A hold stands
  // across a Stop: on stopped work it waits for him to start the work again and lift the hold.
  const stopped = work?.state === 'stopped';
  const waiting = [
    ...(view.plan?.state === 'draft' ? ['Your plan waits for your OK: see Review your plan above.'] : []),
    ...(S.sharePreview?.project === view.project?.id && S.sharePreview ? ['Review the disclosure above. Choose Confirm and send or Cancel.'] : []),
    ...(share?.mode === 'active' && !S.sharePreview && share.said?.some(s => needsDisclosureReview(share, s))
      ? ['The author offered words for one partner. Choose Review selected words above.'] : []),
    ...(share?.rehearsal && !S.sharePreview && !['stop', 'expired'].includes(share.mode) && !['paused', 'stopped'].includes(work?.state) &&
      tasks.some(t => t.state === 'ready' && !t.held) ? ['Choose Run next sample step in the offline practice panel above.'] : []),
    ...(share?.outbox?.some(item => item.state === 'stale') ? ['A sharing decision changed. Choose Look again above.'] : []),
    ...(work?.state === 'not_started' ? ['The work waits for you to start it: see The work above.'] : []),
    ...(work?.paused ? ['The work is paused because your goal changed after you approved this plan: see The work above.'] : []),
    ...(work?.asks ?? []).filter(item => item.answer === null).map(item => aiName(item.ai) + ' asks you to ' + (item.ask.kind === 'drop' ? 'drop' : 'change') +
      ' check ' + item.ask.check + ' of task ' + numberOf(item.ask.task) + '.'),
    ...tasks.filter(task => task.held).map(task => 'Task ' + task.position + (stopped ? ' stays held until you lift the hold, after you start the work again.'
      : ' is held until you lift the hold, or stop this work.')),
    ...tasks.filter(task => !task.held && (task.state === 'blocked' || task.state === 'interrupted')).map(task => 'Task ' + task.position +
      ' needs you: see The work above.'),
    ...tasks.filter(lineDue).map(task => 'Task ' + task.position + ' waits for you to open it in ' +
      (task.ai === 'codex' ? 'a Codex chat' : 'your Claude Code window') + ': see The work above.')];
  return h('section', { class: 'card brain-memory', tabindex:'-1', 'aria-label': 'Project Memory' }, h('h2', {}, 'Project Memory'),
    h('p', { class: 'muted' }, 'What this PC keeps about this project, from its own records. It is information for you, never an instruction to an AI.'),
    part('Who takes part', people, 'No AI is named in this plan.'),
    part('Corrections', corrections, 'Nothing has been corrected.'),
    part('Not finished', unfinished, work && work.state !== 'not_started' ? 'Every task is done.' : 'The work has not started.'),
    part('Concerns', concerns, 'No AI and no partner has raised a concern.'),
    part('What you did', did, 'You have not decided anything on this project yet.'),
    part('Waiting for you', waiting, 'Nothing waits for you.'));
}
function brainProjectCard(view, shown) {
  const { project, plan, decisions, askItems = [] } = view;
  const draft = plan.state === 'draft';
  const stale = draft && !plan.legacy && !plan.goalCurrent;
  const blocked = stale || plan.legacy || plan.problems.length > 0;
  const card = h('section', { class: 'card brain-project' }, h('h2', {}, project.title),
    view.integrity && !view.integrity.ok && h('div', { class: 'card brain-held', role: 'alert' }, h('p', {}, HELD_PROJECT_TEXT)),
    // S16 (THE_BRIDGE's acceptance run, 2026-12-13): what to do now comes first, above the ask and the whole plan.
    !draft && view.work && workPanel(view, shown),
    !S.planEdit && globalThis.Participants?.panel({h,view,shown,act,api,rehearsal:!!S.state?.rehearsal}),
    h('p', { class: 'muted' }, 'Your ask, in your words:'), h('blockquote', {}, project.ask),
    (view.files ?? []).length > 0 && h('div', { class: 'card brain-files-given' },
      h('p', {}, 'Files you gave your AI team for this project. SPIRALMESH gives each AI in your plan these exact files, and nothing else from ' +
        'this PC. Your Codex app keeps its own tool permissions.'),
      h('ul', {}, view.files.map(item => h('li', {}, item.name + ' \u00b7 ' + sizeText(item.bytes) + ' \u00b7 SHA-256 ' + item.sha256.slice(0, 12))))),
    view.source && h('div', { class: 'card brain-source' },
      h('p', {}, 'Continues your current project "' + view.source.title + '" (' + view.source.taskId + ', revision ' + view.source.revision.slice(0, 8) + ').'),
      h('p', { class: 'muted' }, 'Its decisions, in their own words, as you started this plan:'),
      h('ul', {}, view.source.decisions.map(item => h('li', {}, item.text,
        item.check ? h('p', { class: 'muted' }, 'Its check: ' + item.check) : null))),
      view.source.file ? h('details', {}, h('summary', {}, 'Saved file: ' + view.source.file.path + ', ' + view.source.file.bytes + ' bytes, saved by ' +
        aiName(view.source.file.savedBy) +
        (view.source.file.selectedUnder ? ', selected under revision ' + view.source.file.selectedUnder.slice(0, 8) : '') +
        ' · SHA-256 ' + view.source.file.sha256),
      h('pre', { class: 'brain-file' }, view.source.file.text)) : h('p', { class: 'muted' }, 'No saved file was selected for the next AI.')),
    carryCard(view),
    draft && h('h2', {}, 'Review your plan'),
    h('p', { class: 'brain-label' }, 'Plan, revision ' + plan.revision),
    h('p', { class: 'muted' }, S.state?.rehearsal ? (draft && !blocked && !S.planEdit ? 'Read the plan and choose Approve plan at the bottom. ' : '') +
        'Practice tasks and checks are scripted. No live partners or model calls.' :
      'Who sees this project: ' + Object.keys(plan.payers ?? {}).map(aiName).join(' and ') +
      (Object.keys(plan.payers ?? {}).length === 1 ? ' receives' : ' receive') + ' what their own tasks need, through your own accounts with them.'),
    h('p', { class: 'muted' }, (plan.source === 'spiralmesh-starter'
      ? "Proposed by SPIRALMESH's starter planner from your words. No AI was used."
      : plan.source === 'owner-edit' ? 'Changed by you.'
        : plan.source === 'owner-reconcile' ? 'Confirmed by you under your current goal.'
          : plan.source === 'owner-upgrade' ? 'Converted by you from an earlier build.' : 'Proposed by ' + plan.source + '.') +
      (draft ? ' You can change anything before you approve. Nothing runs before that.' : '')));
  if (stale) {
    card.append(h('div', { class: 'card', role: 'alert' },
      h('p', {}, 'Your goal changed after this plan was made' +
        (plan.goal ? ' (the plan was made under goal version ' + plan.goal.version + ')' : '') +
        '. Read the plan again. If it still fits your goal, confirm it; if not, change it.'),
      h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST',
        '/api/brain/projects/' + encodeURIComponent(project.id) + '/reconcile', { baseRevision: plan.revision, ...shown }),
      'Plan confirmed under your current goal.') }, 'Keep this plan under my current goal')));
  }
  if (draft && plan.legacy) {
    card.append(h('div', { class: 'card', role: 'alert' },
      h('p', {}, 'This plan was made by an earlier SPIRALMESH build. To change or approve it, convert it once to the current ' +
        'plan format. Your task wording is kept, and the earlier revision stays in the history.'),
      h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST',
        '/api/brain/projects/' + encodeURIComponent(project.id) + '/upgrade', { baseRevision: plan.revision, ...shown }),
      'Plan converted. Check the items under "Before you can approve".') }, 'Convert this plan')));
  }
  if (draft && S.planEdit && !plan.legacy) card.append(planEditor(view, shown));
  else card.append(h('ol', { class: 'brain-plan' }, plan.tasks.map(task => h('li', { class: 'brain-task' },
    h('h3', {}, task.title),
    !plan.legacy && h('p', { class: 'muted' }, roleLine(plan, task)),
    h('p', {}, badge(task.ai), aiName(task.ai) + (task.reason ? ': ' + task.reason : '')),
    !plan.legacy && h('dl', { class: 'brain-facts' }, h('dt', {}, 'Backup'), h('dd', {}, backupText(plan, task)),
      h('dt', {}, 'Who pays'), h('dd', {}, payerLine(plan, task))),
    plan.unchecked.includes(task.id) && h('p', { class: 'muted' }, 'You chose no check by another AI for this task.'),
    h('p', { class: 'muted' }, 'Must be true:'),
    h('ul', {}, task.checks.map(check => h('li', {}, check))),
    // Codex, RMSG-3243e4bb: the owner's approved changes to this task's checks, beside the plan he approved.
    (view.work?.checkChanges ?? []).filter(item => item.task === task.id).map(item => h('p', { class: 'muted' }, 'Check ' + item.check +
      (item.kind === 'drop' ? ' is dropped, by your decision.' : ' now reads "' + item.to + '", by your decision.')))))));
  if (plan.leftOut.length) {
    card.append(h('p', {}, 'Left out of this plan on purpose: ' + plan.leftOut.map(n => 'line ' + n +
      (askItems[n - 1] ? ' (' + askItems[n - 1] + ')' : '')).join('; ') + '.'));
  }
  if (draft && !S.planEdit && plan.problems.length) {
    card.append(h('div', { class: 'card brain-problems', role: 'status' }, h('h3', {}, 'Before you can approve'),
      h('ul', {}, plan.problems.map(problem => h('li', {}, problem.text, ' ', problemFixes(project, plan, problem, shown))))));
  }
  if (draft && !S.planEdit && !plan.legacy) {
    const backed = plan.tasks.some(task => task.backup);
    const rehearsal = S.share?.rehearsal === true;
    // Route (ii) (Tally's ruling b): on the codex-app route Codex works in the person's own Codex app, one typed line per task.
    const codexApp = codexAppRoute(view.live);
    const withCodex = planHasCodex(plan);
    card.append(h('div', { class: 'card brain-approve' }, h('h3', {}, 'When you approve'),
      rehearsal ? h('ul', {},
        h('li', {}, 'The sample plan is saved on this PC. Nothing goes to a live AI and no account is charged.'),
        h('li', {}, 'Choose Go to sample step after approval. Each step needs one click. Sharing is optional.'))
        : h('ul', {},
        // Tally's ruling F1 and its review: how each task starts (approveStarts).
        h('li', {}, approveStarts(view.live, plan)),
        codexApp && withCodex && h('li', { class: 'brain-codex-app' }, 'Codex works in your own Codex app, on your own ChatGPT plan; SPIRALMESH does not ' +
          'start Codex. For each Codex task you type one line in a Codex chat; this screen shows the line.'),
        h('li', {}, 'A check that fails sends the work back to its author once; after that it waits for you.'),
        backed && h('li', {}, 'If an AI stalls, the backup named on that task takes the same task under this one approval, and you get one line. ' +
          'Claude Code stalls when no Claude Code window opens the task within ' + (plan.stall?.window ?? 10) + ' minutes, or Claude Code has no result within ' +
          (plan.stall?.result ?? 45) + ' minutes. ' + (codexApp ? 'Codex stalls when no Codex chat opens the task within ' + (plan.stall?.window ?? 10) +
            ' minutes, or has no result within ' + (plan.stall?.result ?? 45) + ' minutes.' : 'Codex stalls when a Codex run fails, is refused or ends without a result.')),
        backed && h('li', {}, 'A check is never done by the AI that wrote the work. If no different AI is free to check, the work waits and you see why.'),
        backed && h('li', {}, 'When one check covers several tasks by the same AI, a stall there waits for you instead of switching AIs.'),
        h('li', { class: 'brain-payers' }, Object.entries(plan.payers ?? {}).map(([ai, p]) => aiName(ai) + ': ' + p.text).join(' '))),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', disabled: blocked, onclick: () => act(async () => {
          await api('POST', '/api/brain/projects/' + encodeURIComponent(project.id) + '/approve', { revision: plan.revision, sha256: plan.sha256 });
        }, rehearsal ? 'Approved. Try a sample step or turn on sharing below.'
          : S.state?.offlineOnly ? 'Approved. Your decision is saved with a receipt. This review window runs no AI work.'
          : 'Approved. The work has started; the screen shows who acts next.').then(result => {
          if (!rehearsal || result === null || project.id !== S.brainProjectId) return;
          const step = $('.brain-work .brain-now-card button');
          step?.scrollIntoView?.({ block: 'center' });
          step?.focus?.({ preventScroll: true });
        }) }, 'Approve plan'),
        h('button', { class: 'btn link', type: 'button', onclick: () => { S.planEdit = copyTasks(plan.tasks); render(); } }, 'Edit plan')),
      !rehearsal && backed && h('p', { class: 'muted' }, 'One approval covers the backups too.')));
  }
  if (decisions.length) {
    card.append(h('h3', {class:'decision-log',tabindex:'-1'}, 'Your decisions'), h('ul', {}, decisions.map(decision => h('li', decision.replacedBy ? { class: 'muted' } : {},
      decision.text + (decision.replacedBy ? ' (replaced by your later decision; no AI gets it as an instruction now)' :
        decision.replaces ? ' (this replaces an earlier decision)' : '') + ' ' + when(decision.at) + ' · ',
      h('a', { href: '/api/brain/projects/' + encodeURIComponent(project.id) + '/receipts/' + encodeURIComponent(decision.id), download: '' },
        'Receipt for this decision')))));
  }
  return card;
}

// Slice 2 (Work): what happens after the one approval. One line says who acts next; when only the owner can take the
// next step, one button takes it, and a step that waits for the owner comes first wherever it is in the order. Saved
// files are shown as plain text, never as page markup.
const CODEX_REASONS = {
  CODEX_CHATGPT_SIGN_IN_REQUIRED: 'Codex is not signed in with your ChatGPT plan on this PC. Sign in to Codex in the Codex app, then press the button. Nothing ran.',
  CODEX_INSTALL_UNVERIFIED: 'SPIRALMESH could not verify the official Codex app for Windows on this PC. Install or update Codex from OpenAI, then press the button. Nothing ran.',
  // F-W8: the check ran out of time twice; nothing says the app or its sign-in is wrong.
  CODEX_CHECK_TIMED_OUT: 'The check of the Codex app on this PC (signature and sign-in) took too long, twice. This can happen while the PC is busy. Nothing ran. Press the button to try again.',
  CODEX_INSTALL_CHANGED: 'The Codex app on this PC changed between the check and the start. Press the button to check it again. Nothing ran.',
  CODEX_WINDOWS_INSTALL_REQUIRED: 'This needs the Codex app for Windows on this PC. Install it from OpenAI, then press the button. Nothing ran.',
  CODEX_START_FAILED: 'Codex could not start. Nothing ran. Press the button to try again.',
  WORK_START_INTERRUPTED: 'Codex was about to start when the work changed, so Codex did not start. Nothing ran.',
};
const PROJECT_REASONS = {
  CURRENT_PROJECT_UNAVAILABLE: 'Your current project could not be read: the Article 11 AI Connector on this PC is not answering. Nothing was started. When it answers again, press the button.',
  CURRENT_PROJECT_STOPPED: 'Your current project is stopped in the Article 11 AI Connector, so nothing was started.',
  CURRENT_PROJECT_CHANGED: 'Your current project changed after you started this plan: a new revision, decision or saved file. Nothing more was started. Look at the change above and carry it into this plan, or stop this work.',
};

// What the owner answers in the Claude Code window, in Claude Code's own words (measured with Claude Code 2.1.335).
const CHANNEL_CHOICE = 'When Claude Code shows the warning about development channels, choose "I am using this for local development".';
// S8: with the developer option, a window opens plain when the person's own switches keep Claude Code's channels off. Then
// Claude Code shows no warning and the window is never rung, so before a window connects the words also say what to do then.
const NO_WARNING = 'If it shows no warning, your own settings keep the ring off for that window: click into it and type: ';
const NO_WARNING_SAID = 'If it shows no warning, your own settings keep the ring off for that window: type the line this page shows in it.';
// F-W7 (THE_BRIDGE's run of 2026-12-11): a click inside the Claude Code window can put it in the console's selection mode,
// which pauses it; its title then starts with Select and a first Enter only ends the selection.
const WINDOW_PAUSED = 'If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it.';
// F-W4: the window falls behind other windows; it keeps the title SPIRALMESH Claude (bin/spiralmesh-claude-work.mjs).
const WINDOW_NAME = 'That window is on your taskbar as SPIRALMESH Claude.';
// Beta 1.1 (design 1, R6): the Claude Code window opens for any signed-in Claude Code, so the words for who pays for
// Claude Code's work name that sign-in's account, whichever it is, and no longer a Claude plan.
const PLAN_OF = { claude: 'the account your Claude Code is signed in with', codex: 'your ChatGPT plan' };
// Route (ii) (THE_BRIDGE's item 4, Tally's ruling a): the one line the person types in a new chat in the Codex app, in the
// SPIRALMESH Codex folder, for each Codex task. SPIRALMESH cannot type the line, start Codex or ring a Codex chat
// (bin/terminal-mcp.mjs, the work bridge's app mode). The screen shows the line with a Copy button wherever a Codex task
// waits for a chat.
const CODEX_LINE = 'Continue this project. Open your SPIRALMESH task with continue_this_project.';
// Beta 1.1 (design 1, R2 and R5): the one line the person types in the Claude Code window, once for each Claude Code task. By
// default SPIRALMESH rings no Claude Code window, so the screen shows this line with Copy wherever a Claude Code task waits
// for a window, the way the Codex line shows.
const CLAUDE_LINE = 'Continue this project';
const typedLine = line => [h('code', { class: 'brain-codex-line' }, line), ' ', h('button', { class: 'btn small', type: 'button', onclick: async () => {
  try { await navigator.clipboard.writeText(line); toast('Copied.'); } catch { toast('Copy was blocked here.', true); } } }, 'Copy')];
// S19: where a Codex task waits, the line ends with that task's code (src/brain-work.js taskCodeOf), so the chat opens that
// task and no other: the line of one project never opens the task of another. Where no task is named (Team and setup),
// the line is the bare one.
const codexLineOf = code => typeof code === 'string' && /^[a-f0-9]{8}$/.test(code) ? CODEX_LINE + ' Task code ' + code : CODEX_LINE;
const codexLine = code => typedLine(codexLineOf(code));
// S21 (Codex's single-waiter case): where a Claude Code task waits, its line ends with that task's code as well, so a
// Claude Code window opens that task and no other. Where the page knows no hand-off yet, the line is the bare one.
const claudeLineOf = code => typeof code === 'string' && /^[a-f0-9]{8}$/.test(code) ? CLAUDE_LINE + '. Task code ' + code : CLAUDE_LINE;
const claudeLine = code => typedLine(claudeLineOf(code));
// S15 (THE_BRIDGE's acceptance run of 2026-12-13): he could not find the Claude Code window among his other windows, typed
// the line into another Claude session, and could not follow a line that asked for several things at once. The lines that
// ask for the typed line are numbered steps now, one action each. The window is named as Windows shows it, with the spiral
// icon SPIRALMESH gives it (src/brain-claude-window.js) and the mouse-over check for a PC that shows no spiral. The Codex
// folder step names the Codex app's own Open folder key (Ctrl+O, as OpenAI's page of Codex app commands lists it for Windows).
const FIND_CLAUDE_WINDOW = 'On the taskbar at the bottom of your screen, click the window named SPIRALMESH Claude. Look for the spiral icon, or hold ' +
  'the mouse over an icon to read its name. It is its own window, not the Claude desktop app.';
const BACK_TO_PAGE = 'Press Enter. Then come back to this page: it updates by itself.';
const CODEX_FOLDER_STEPS = 'In the Codex app, press Ctrl+O (Open folder) and choose this folder. If Codex asks whether you trust the folder, answer yes. ' +
  'Then start a new chat in that folder and type the line there.';
// S17 (his second walk): the step says where the folder is, with Copy, once the folder is made; a chat he already has in it will do.
const CODEX_CHAT_STEP = 'Open the Codex app and open a chat in the SPIRALMESH Codex folder: a chat you already have in that folder, or a new one. ' +
  'The folder is: ';
const CODEX_FOLDER_HINT = ' If the Codex app does not show that folder yet, press Ctrl+O (Open folder) and choose it. You can paste the address.';
const CODEX_CHAT_STEP_NO_FOLDER = 'Open the Codex app and start a new chat in the SPIRALMESH Codex folder. If the app does not show that folder yet, ' +
  'Team and setup says how to open it.';
function codexChatStep() {
  const folder = S.brain?.codexFolder;
  return folder?.ready === true && typeof folder.folder === 'string' && folder.folder !== ''
    ? [CODEX_CHAT_STEP, ...typedLine(folder.folder), CODEX_FOLDER_HINT] : CODEX_CHAT_STEP_NO_FOLDER;
}
// S18 (THE_BRIDGE after his second walk: "maybe codex can do the same thing for his side?"; found by Codex, read by Tally on
// OpenAI's page of Codex app commands): codex://new takes path, an absolute folder used as the workspace, and prompt, text put
// in the composer and not sent. The person clicks and sends; the page makes no request on the click and starts nothing.
// S19 (Codex and CASE on S18): the link names the folder, so the person compares it with step 1 before trusting it.
const CODEX_SHORTCUT = ' opens the Codex app with a new chat in that folder and the line already written. If Codex asks whether you trust the ' +
  'folder, check that it is the folder in step 1, then answer yes. Send the line there, then come back to this page. If nothing opens, do the 3 steps.';
const codexDraftLink = (folder, code) => 'codex://new?path=' + encodeURIComponent(folder) + '&prompt=' + encodeURIComponent(codexLineOf(code));
function codexShortcut(code) {
  const folder = S.brain?.codexFolder;
  if (!(folder?.ready === true && typeof folder.folder === 'string' && folder.folder !== '')) return null;
  return h('span', { class: 'brain-steps-shortcut' }, 'Shortcut: ', h('a', { class: 'btn small', href: codexDraftLink(folder.folder, code) }, 'Open in Codex'),
    CODEX_SHORTCUT);
}
const numbered = (...items) => h('ol', { class: 'brain-steps' }, items.map(item => h('li', {}, item)));
const stepsNote = words => h('span', { class: 'brain-steps-note' }, words);
// Tally's ruling F2: the same line on Home, with the number of the Codex task that waits for it.
const codexWaitLine = (n, code) => ['Task ' + n + ' is for ' + aiName('codex') + '. In the Codex app, start a new chat in the SPIRALMESH Codex folder and type: ',
  codexLine(code)];
// Beta 1.1 (design 1, R5): the Claude Code line on Home, with the number of the Claude Code task that waits for it.
const claudeWaitLine = (n, code) => ['Task ' + n + ' is for ' + aiName('claude') + '. Open the project, press Open Claude Code if no SPIRALMESH Claude window ' +
  'is open, then type in that window: ', claudeLine(code)];
// Critique C3 (Tally's ruling h): the codex-exec words stay for the codex-exec route, which only a stand-in launcher runs in
// the tests and journeys. Every other window, a review window with no runner included, shows Codex on route (ii).
const codexAppRoute = live => live?.codexRoute !== 'codex-exec';
// Whether Codex has a task in the plan, as the AI that does it or as its backup.
const planHasCodex = plan => plan.tasks.some(task => task.ai === 'codex' || task.backup === 'codex');
// Tally's ruling F1 and its review: the approve card's first item says how each task starts. On the codex-app route a Claude
// Code task starts when the person types the line in the Claude Code window the person opens from this screen (Open Claude
// Code, a labeled action; Beta 1.1, design 1, R2), and, when Codex has a task, a Codex task starts when the person types the
// line in a Codex chat. The codex-exec words stay.
const approveStarts = (live, plan) => codexAppRoute(live) ? 'Approving lets these tasks run in order, and nothing outside them. A Claude Code ' +
  'task starts when you type the line in the Claude Code window you open from this screen, as soon as the tasks before it are saved' +
  (planHasCodex(plan) ? '; a Codex task starts when you type the line in a Codex chat' : '') + '. You copy no work between AIs.'
  : 'Approving starts these tasks in order, and nothing outside them. Each task starts as soon as the tasks before it are saved. You copy nothing.';
// OI-0146 item 7a: what an AI reported about a task SPIRALMESH holds, and when the owner lifts that hold.
const HOLD_SAID = { missing_authorization: 'missing an authorization the task needs', safety: 'unsafe to do as written' };
const HOLD_UNTIL = { missing_authorization: 'the authorization the task needs is in place',
  safety: 'the task is safe to do as written, or you have recorded how to do it safely under Change a decision' };
// 7a: one press lifts one hold. It asks for a basis made for the hold this page shows, and uses it at once; a basis is
// good once, for that hold only, and only until a later decision of the owner.
async function liftHold(base, task) {
  const made = await api('POST', base + '/work/hold-basis', { task: task.id, held: task.held.id });
  if (!made.holdBasis) throw new Error('The hold was not lifted. Press Lift the hold again.');
  return api('POST', base + '/work/lift-hold', { task: task.id, basis: made.holdBasis.basis });
}
function workNext(view, shown) {
  const { project, work, live } = view;
  const rehearsal = S.share?.rehearsal === true && S.share.project === project.id;
  const base = '/api/brain/projects/' + encodeURIComponent(project.id);
  const button = (label, fn, ok) => h('button', { class: 'btn primary', type: 'button', onclick: () => act(fn, ok) }, label);
  const stop = () => button('Stop this work', () => api('POST', base + '/work/stop', {}), 'Stopped. Nothing more starts on this project.');
  if (work.state === 'finished') {
    if (rehearsal) return { text: 'All sample steps finished. No more work is needed. The checks were scripted. No independent AI reviewed this work. Download the receipt below.' };
    // KIPP's critique a9a81792: the finished line says what the receipt says, including work left unchecked by choice.
    const unchecked = (view.plan?.unchecked ?? []).map(id => work.tasks.find(item => item.id === id)?.position).filter(Boolean);
    return { text: unchecked.length
      ? 'Finished. Every task is done. ' + (unchecked.length === 1 ? 'Task ' + unchecked[0] + ' had' : 'Tasks ' + unchecked.join(' and ') + ' had') +
        ' no independent AI review, as you chose; every other piece of work was checked by a different AI. Your receipt is below.'
      : 'Finished. Every task is done, and each piece of work was checked by a different AI than the one that did it. Your receipt is below.' };
  }
  // Directive 010, part 3: stopped work can be started again, under the goal and decisions as they are now.
  if (work.state === 'stopped') return { text: 'You stopped this work. Nothing more starts until you start it again: the tasks ' +
    'not yet done then start again, in order, under your current goal and decisions. Finished tasks stay as they are.',
    ...(rehearsal && S.share.mode === 'stop' ? { text: stopPending(S.share) ? stopMessage(S.share) :
      'Stopped on this PC. Connector confirmed Stop. Choose Resume sharing below, confirm, then choose Start again to resume sample tasks.',
      button: practiceJump('Go to sharing', '.brain-share') }
      : live || rehearsal ? { button: button('Start again', () => api('POST', base + '/work/resume', shown),
      'Started again under your current goal and decisions.') } : {}) };
  if (work.paused) return { text: 'Your goal changed after you approved this plan, so the work is paused. If the plan still fits your goal, keep it: every AI then gets your new goal.',
    button: button('Keep this plan under my current goal', () => api('POST', base + '/work/confirm-goal', shown), 'Kept. The work goes on under your current goal.') };
  // Directive 010, part 3: an AI's ask to drop or change a requirement reaches the owner first, as one line.
  const ask = work.asks?.find(item => item.answer === null);
  if (ask) {
    const a = ask.ask;
    const where = 'check ' + a.check + ' of task ' + (work.tasks.find(item => item.id === a.task)?.position ?? a.task);
    const line = aiName(ask.ai) + ' proposes to ' + (a.kind === 'drop' ? 'drop ' + where + ': "' + a.requirement + '"'
      : 'change ' + where + ' from "' + a.requirement + '" to "' + a.to + '"') + '. Why: ' + a.why;
    if (!live) return { text: line + ' (This window runs no AI work: answer it in the SPIRALMESH window.)' };
    const answer = (label, value, ok) => button(label, () => api('POST', base + '/work/answer', { task: ask.task, attempt: ask.attempt, answer: value }), ok);
    return { text: line, button: [answer('Approve the change', 'approve', 'Approved. Every AI from here on gets your decision.'),
      answer('Keep it as planned', 'keep', 'Kept. The requirement stays as it is.')] };
  }
  const task = work.tasks.find(item => item.state === 'blocked' || item.state === 'interrupted') ?? work.tasks.find(item => item.state !== 'done');
  if (!task) return { text: 'Finishing.' };
  const n = task.position;
  const who = aiName(task.ai);
  if (rehearsal && S.sharePreview) return { text: 'Review the sharing request before returning to the sample.', needs: true,
    button: practiceJump('Go to owner review', '.brain-share-preview') };
  if (rehearsal && ['stop', 'expired'].includes(S.share.mode)) return { text: 'Sample steps are paused. Check sharing below.', needs: true,
    button: practiceJump('Go to sharing', '.brain-share') };
  if (rehearsal && task.state === 'ready') return { text: 'Task ' + n + ' waits for ' + who +
    '. Nothing runs until you choose Run next sample step. Sharing with sample partners is optional.', needs: true,
    button: practiceJump('Go to sample step', '.practice-run button', true) };
  if (!live) return { text: 'This SPIRALMESH window runs no AI work (review mode). Task ' + n + ' waits for ' + who + '.' };
  const localNext=globalThis.Participants?.next({h,view,task,act,api});
  if(localNext) return localNext;
  const retry = (label, ok = 'Started again.') => button(label, () => api('POST', base + '/work/retry', { task: task.id, attempt: task.attempt }), ok);
  const noBackup = task.takeover && !task.takeover.ok && NO_TAKEOVER[task.takeover.code] ? ' ' + NO_TAKEOVER[task.takeover.code] : '';
  if (task.state === 'blocked') {
    // OI-0146 item 7a: an AI reported missing authorization or a safety reason, so no AI gets this task until the owner
    // lifts the hold. Lifting starts nothing: the owner starts the task again himself.
    if (task.held) return { text: aiName(task.held.by) + ' reports that task ' + n + ' is ' + HOLD_SAID[task.held.kind] +
      (task.held.why ? ': "' + task.held.why + '"' : '.') + ' SPIRALMESH holds this task, so no AI gets it until you lift the hold. ' +
      'Lift it only when ' + HOLD_UNTIL[task.held.kind] + '. Lifting starts nothing: you then start the task again yourself. Or stop this work.',
      button: [button('Lift the hold on task ' + n, () => liftHold(base, task), 'Hold lifted. Start task ' + n + ' again when you are ready.'), stop()] };
    // 7a: a lifted hold reads the same whether it stopped a hand-out (ACTION_HELD) or came with the AI's own report,
    // whose reason stays AI_BLOCKED, with the report's kind; a report that holds nothing keeps its own words below.
    // The pre-review of 0e01cf4: said only on his own lift decision (the view's lifted). A hold gone without one means the
    // records no longer match their history, which the project's alert says: the card then claims no lift.
    if (task.lifted && (task.reason === 'ACTION_HELD' || (task.reason === 'AI_BLOCKED' && HOLD_SAID[task.blocked?.kind]))) return { text: 'You lifted the hold on task ' + n + '. Nothing has started it since. Start it again when you are ready.',
      button: [retry('Start task ' + n + ' again'), stop()] };
    if (task.reason === 'ACTION_HELD') return { text: 'Task ' + n + ' was held, and the records of this project do not show that you lifted the hold. Nothing ran.', button: stop() };
    const check = /^CHECK_FAILED:(.+)$/.exec(task.reason)?.[1];
    if (check) {
      const by = work.tasks.find(item => item.id === check);
      const together = work.tasks.filter(item => item.state === 'blocked' && item.reason === task.reason);
      const many = together.length > 1;
      const names = together.map(item => item.position).join(' and ');
      const text = (many ? 'Tasks ' + names + ' still fail' : 'Task ' + names + ' still fails') + ' the check in task ' + (by?.position ?? '?') +
        ' after try ' + task.attempt + '. Read that check below, then decide.';
      if (together.some(item => item.attempt >= work.maxAttempts))
        return { text: text + ' ' + (many ? 'They have' : 'It has') + ' been tried ' + work.maxAttempts + ' times; start a new plan instead.', button: stop() };
      return { text, button: retry('Send ' + (many ? 'tasks ' : 'task ') + names + ' back for another try', 'Sent back.') };
    }
    if (PROJECT_REASONS[task.reason]) return { text: PROJECT_REASONS[task.reason], button: task.reason === 'CURRENT_PROJECT_UNAVAILABLE' ? retry('Try again') : stop() };
    if (task.reason === 'NO_INDEPENDENT_CHECKER') return { text: 'Task ' + n + ' checks work that ' + who + ' did, and no other AI the plan names can check it. ' +
      'Stop this work and plan again.', button: stop() };
    if (task.reason === 'AI_BLOCKED') return { text: aiName(task.blocked?.by ?? task.ai) + ' reports being unable to do task ' + n + ': "' + (task.blocked?.why ?? 'no reason given') +
      '" Nothing was saved for this task, and no other AI took it. If a decision of yours answers it, record it under Change a decision first, then start the task again. ' +
      'If a file is missing, stop this work and start a new project with that file: the files of a project cannot change.',
      button: [retry('Start task ' + n + ' again'), stop()] };
    if (CODEX_REASONS[task.reason]) return { text: CODEX_REASONS[task.reason] + noBackup, button: retry('Try ' + aiName('codex') + ' again on task ' + n) };
    return { text: 'Task ' + n + ' could not start (' + task.reason + '). Nothing ran.' + noBackup, button: retry('Try task ' + n + ' again') };
  }
  if (task.state === 'interrupted') {
    const ran = task.dispatch?.route === 'codex-exec' && !CODEX_REASONS[task.reason];
    if (task.reason === 'WORKSPACE_RESTARTED' && !ran)
      return { text: 'SPIRALMESH restarted before task ' + n + ' started, so nothing ran. Continue when you are ready.', button: retry('Continue the work', 'Continuing.') };
    if (CODEX_REASONS[task.reason]) return { text: CODEX_REASONS[task.reason] + noBackup, button: retry('Try ' + aiName('codex') + ' again on task ' + n) };
    // Route (ii), critique G2 (Tally's ruling e): CODEX_CHAT_NOT_OPEN is a codex-app task that no Codex chat opened within the
    // window time. It is a stall like CLAUDE_WINDOW_NOT_OPEN, so the group move below is offered for it too.
    const why = /^WORKSPACE_/.test(task.reason) ? who + ' was working on task ' + n + ' when SPIRALMESH closed, and the result was not saved.'
      : task.reason === 'GOAL_CHANGED' ? 'SPIRALMESH stopped ' + who + ' on task ' + n + ' when your goal changed.'
        : task.reason === 'MAKER_CHANGED' ? 'The maker SPIRALMESH has on record for ' + who + ' changed after task ' + n + ' was handed out, so that hand-off was ended and nothing was saved.'
        : task.reason === 'CLAUDE_WINDOW_NOT_OPEN' ? 'No Claude Code window opened task ' + n + ' within ' + (work.stall?.window ?? 10) + ' minutes.'
          : task.reason === 'CODEX_CHAT_NOT_OPEN' ? 'No Codex chat opened task ' + n + ' within ' + (work.stall?.window ?? 10) + ' minutes.'
          : task.reason === 'NO_RESULT_IN_TIME' ? who + ' had no result for task ' + n + ' within ' + (work.stall?.result ?? 45) + ' minutes.'
            : who + ' stopped before saving task ' + n + '.';
    // OI-0133: when moving the stalled task alone would mix its check, the owner can give all of that work to the backup together.
    const group = task.groupMove;
    if (group?.ok) {
      const names = group.tasks.length === 1 ? 'task ' + group.tasks[0] : 'tasks ' + group.tasks.slice(0, -1).join(', ') + ' and ' + group.tasks.at(-1);
      const move = button('Give ' + names + ' to ' + aiName(group.to), () => api('POST', base + '/work/move-group', { task: task.id, attempt: task.attempt }),
        'Moved. ' + aiName(group.to) + ' starts now.');
      return { text: why + noBackup + ' You can give ' + names + ' to ' + aiName(group.to) + ' together: ' + aiName(group.to) + ' then does all of that work, on ' +
        PLAN_OF[group.to] + ', and the other AI checks it. Or start task ' + n + ' again with ' + who + '.', button: [move, retry('Start task ' + n + ' again')] };
    }
    // S10: whose account that is, by the AI: the words of Who pays (PLAN_OF), since Claude Code may not be on a plan.
    return { text: why + noBackup + ' Starting it again uses ' + PLAN_OF[task.ai] + ' again.', button: retry('Start task ' + n + ' again') };
  }
  const opening = S.claudeOpening && Date.now() - S.claudeOpening < 90_000;
  // Beta 1.1 (design 1, R2 and R5): by default SPIRALMESH rings no Claude Code window, and Claude Code shows no warning about
  // channels. A Claude Code task starts when the person types the line in the window, so until a window opened the task each
  // line below gives the line with Copy and needs the person (needs, with due naming the task).
  // S8 (Codex's condition, RMSG-23bb9b94): the ring words follow the window that is really there, not the option.
  // ringAsked: the workspace runs with the developer option (live.claudeRing), so the next window asks for the ring unless
  // the person's own switches keep it off. It decides only the words before a window connects: the choice on the warning,
  // and what to do if no warning shows. ringWindow: an open window asked to be rung (live.claudeRingWindows). The ringing
  // lines and Ring Claude Code again show only then; a window that did not ask gets the typed-line words, option or not.
  const ringAsked = live.claudeRing === true;
  const ringWindow = ringAsked && live.claudeRingWindows > 0;
  // OI-0131 and OI-0134: the lines say what SPIRALMESH knows, in Claude Code's own words where the owner has to answer it.
  if (task.ai === 'claude' && ['dispatched', 'ready'].includes(task.state) && live.claudeWindows === 0) {
    // F-W5: a window the owner opened connects only once Claude Code runs in it (with the developer option, after he answers
    // the warning); until then SPIRALMESH cannot see it.
    // Tally's ruling F2: while Open Claude Code shows, a labeled action is due (needs), so the work chip says Needs you.
    // Tally's look ruling S2: due names this task, so its chip and its progress stop are amber with the top line.
    const openClaude = () => button('Open Claude Code', async () => { const out = await api('POST', '/api/brain/work/open-claude', {}); S.claudeOpening = Date.now(); return out; },
      'Claude Code is opening in a new window. ' + (ringAsked ? CHANNEL_CHOICE + ' ' + NO_WARNING_SAID + ' ' : '') + WINDOW_PAUSED + ' ' + WINDOW_NAME);
    if (live.claudePending) return { text: ['The Claude Code window you opened at ' + clockOf(live.claudePending) + ' has not connected yet. ',
      ringAsked ? ['It may be waiting for your answer to the warning. ' + CHANNEL_CHOICE + ' ' + NO_WARNING, claudeLine(task.dispatch?.code)]
        : ['If it first names who pays and asks for Enter, press Enter alone there. When it shows Claude Code, click into it and type: ', claudeLine(task.dispatch?.code)],
      ' ' + WINDOW_PAUSED + ' The ' + (work.stall?.window ?? 10) +
      '-minute limit for task ' + n + ' does not run while that window has not connected; the ' + (work.stall?.result ?? 45) + '-minute limit still does. ' +
      WINDOW_NAME], needs: true, due: task.id, button: openClaude() };
    if (opening) return { needs: true, due: task.id, text: ['Claude Code is opening in a new window. ',
      ringAsked ? [CHANNEL_CHOICE + ' ' + NO_WARNING, claudeLine(task.dispatch?.code)] : ['When the window is ready, click into it and type: ', claudeLine(task.dispatch?.code)],
      ' ' + WINDOW_PAUSED + ' ' + WINDOW_NAME] };
    return { needs: true, text: [aiName('claude') + ' has task ' + n + '. Do these 3 steps:', numbered(
      'Press Open Claude Code below. A new window named SPIRALMESH Claude opens on your own Claude Code sign-in. Wait until it shows Claude Code.',
      ['Type this line in that window: ', claudeLine(task.dispatch?.code)], BACK_TO_PAGE)], due: task.id, button: openClaude() };
  }
  if (task.state === 'dispatched' && task.ai === 'claude') {
    // No open window asked to be rung: there is no ring and so no button for one (ring is false).
    const ring = ringWindow && button('Ring Claude Code again', () => api('POST', base + '/work/ring', { task: task.id, attempt: task.attempt }), 'SPIRALMESH rang your Claude Code window again.');
    // S10 (the review of S2, finding 1): the window that opened the task is gone (live.claudeUnheld). Nothing rings another
    // window by default, so the line is due again: typed in any SPIRALMESH Claude window, it takes the task.
    if (task.dispatch?.state === 'opened' && (live.claudeUnheld ?? []).some(item => item.project === project.id && item.task === task.id))
      return { needs: true, due: task.id, text: ['The Claude Code window that opened task ' + n + ' is gone, and no result was saved. Click into a ' +
        'Claude Code window (on your taskbar as SPIRALMESH Claude) and type: ', claudeLine(task.dispatch?.code), ' That window takes task ' + n + ' and reads your files ' +
        'again itself. ' + WINDOW_PAUSED] };
    if (task.dispatch?.state === 'opened') return { text: [aiName('claude') + ' opened task ' + n + ' in your Claude Code window and has not saved a result yet (handed over at ' +
      clockOf(task.dispatch.at) + '). ' + WINDOW_PAUSED + ' If the window shows that it stopped, ',
      [ring ? 'press the button, or click into the window and type: ' : 'click into the window and type: ', claudeLine(task.dispatch?.code)]], button: ring };
    if (ring) return task.dispatch?.state === 'rung' ? { needs: true, due: task.id, text: ['SPIRALMESH is ringing your Claude Code window for task ' + n + ', again every 25 seconds, and the window has not taken it yet. ' +
      CHANNEL_CHOICE + ' ' + WINDOW_PAUSED + ' If the window shows nothing after a minute, click into it and type: ', claudeLine(task.dispatch?.code)], button: ring }
      : { needs: true, due: task.id, text: 'Ringing your Claude Code window for task ' + n + '.' };
    // The window is open and no window opened the task: the typed line is due, as the line typed in a Codex chat is below.
    return { needs: true, due: task.id, text: ['Task ' + n + ' is for ' + aiName('claude') + '. SPIRALMESH does not ring your Claude Code window. Do these 3 steps:',
      numbered(FIND_CLAUDE_WINDOW, ['Type this line in that window: ', claudeLine(task.dispatch?.code)], BACK_TO_PAGE),
      stepsNote(WINDOW_PAUSED + ' If no Claude Code window opens task ' + n + ' within ' +
      (work.stall?.window ?? 10) + ' minutes, the backup named on the plan takes the task, or the task waits for you.')] };
  }
  // Route (ii) (Tally's rulings c and d): a codex-app task waits for the person's own Codex chat. SPIRALMESH cannot start
  // Codex or ring a chat, so the screen shows the line to type; once a chat opened the task, the screen says only what
  // SPIRALMESH knows. The codex-exec words below stay for that route only. Tally's ruling F2: until a chat opens the task, the
  // typed line is a labeled action that is due (needs), so the work chip says Needs you.
  if (task.state === 'dispatched' && task.ai === 'codex' && task.dispatch?.route === 'codex-app') {
    if (task.dispatch.state === 'opened') return { text: aiName('codex') + ' opened task ' + n + ' in a Codex chat (handed over at ' + clockOf(task.dispatch.at) +
      ') and has not saved a result yet. If that chat stopped, type the line there again or in a new chat.', button: codexLine(task.dispatch.code) };
    return { needs: true, text: ['Task ' + n + ' is for ' + aiName('codex') + '. SPIRALMESH cannot start Codex or ring a Codex chat. Do these 3 steps:',
      numbered(codexChatStep(),
        ['Type this line in that chat: ', codexLine(task.dispatch.code)], BACK_TO_PAGE),
      codexShortcut(task.dispatch.code),
      stepsNote('If no Codex chat opens task ' + n + ' within ' + (work.stall?.window ?? 10) +
      ' minutes, the backup named on the plan takes the task, or the task waits for you.')] };
  }
  if (task.state === 'dispatched' && task.ai === 'codex') {
    if (['started', 'opened'].includes(task.dispatch?.state)) return { text: aiName('codex') + ' is doing task ' + n + ' now, on your ChatGPT plan (started ' + when(task.dispatch.at) + ').' };
    return { text: 'Starting ' + aiName('codex') + ' on task ' + n + '.' };
  }
  if (task.state === 'ready') return { text: task.ai === 'codex' && !codexAppRoute(live) ? 'Starting ' + who + ' on task ' + n + '.' : 'Handing task ' + n + ' to ' + who + '.' };
  return { text: 'Next: task ' + n + ', ' + who + '.' };
}

// Directive 010 item 3: each AI shows the product it runs on, with a name it chose beside it once you set one here.
function aiNamesCard(brain) {
  const products = { claude: 'Claude Code', codex: 'Codex' };
  const card = h('section', { class: 'card brain-names' }, h('h2', {}, 'Your AIs'));
  if (S.namesEdit) {
    S.namesDraft = S.namesDraft ?? { claude: brain.names?.claude ?? '', codex: brain.names?.codex ?? '' };
    const rows = Object.entries(products).map(([ai, product]) => {
      const box = h('input', { type: 'text', maxlength: 24, 'aria-label': 'Name beside ' + product });
      box.value = S.namesDraft[ai];
      box.addEventListener('input', () => { S.namesDraft[ai] = box.value; });
      return h('label', { class: 'row' }, product + ' ', box);
    });
    card.append(...rows, h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => {
        await api('POST', '/api/brain/names', { names: Object.fromEntries(Object.keys(products).map(ai => [ai, S.namesDraft[ai].trim() || null])) });
        S.namesEdit = false;
        S.namesDraft = null;
      }, 'Names saved. They are labels only.') }, 'Save names'),
      h('button', { class: 'btn', type: 'button', onclick: () => { S.namesEdit = false; S.namesDraft = null; render(); } }, 'Cancel')));
  } else {
    card.append(h('p', {}, Object.keys(products).map(ai => aiName(ai)).join(' \u00b7 ')),
      h('p', { class: 'muted' }, 'Each AI is listed by product. Beside each product, you can show the name your AI chose. A label only: a name changes nothing an AI may do.'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { S.namesEdit = true; render(); } }, 'Change names'));
  }
  return card;
}

// CASE's goalpost check of Step A: an AI's proposal that no review would see is not applied, and you read it in one line.
function noticeLine(work, notice) {
  const a = notice.ask;
  const where = 'check ' + a.check + ' of task ' + (work.tasks.find(item => item.id === a.task)?.position ?? a.task);
  return aiName(notice.ai) + ' proposed ' + (a.kind === 'drop' ? 'dropping ' + where + ': "' + a.requirement + '"'
    : 'changing ' + where + ' from "' + a.requirement + '" to "' + a.to + '"') + '. Not applied: no review would see the change, and reopening reviewed work is not built.';
}

// Directive 010 item 2: one line per takeover (who stalled, why, who took over), and one when a check moves so that no AI
// checks its own work.
// Route (ii), critique G2 (Tally's ruling e): n is the number of the task that stalled, which CODEX_CHAT_NOT_OPEN names.
const STALL_WHY = (work, reason, n) => reason === 'CLAUDE_WINDOW_NOT_OPEN' ? 'no Claude Code window opened it within ' + (work.stall?.window ?? 10) + ' minutes'
  : reason === 'CODEX_CHAT_NOT_OPEN' ? 'no Codex chat opened task ' + n + ' within ' + (work.stall?.window ?? 10) + ' minutes'
  : reason === 'NO_RESULT_IN_TIME' ? 'no result within ' + (work.stall?.result ?? 45) + ' minutes'
    : reason === 'CODEX_ENDED_WITHOUT_SAVING' ? 'the Codex run ended without a result'
      : reason === 'OWNER_MOVED_GROUP' ? 'you moved it together with the other work under the same check' : 'the Codex run failed or was refused';
function takeoverLines(work) {
  const pos = id => work.tasks.find(item => item.id === id)?.position ?? id;
  const lines = [];
  const groups = new Map();
  for (const t of work.takeovers ?? []) {
    if (t.reason==='OWNER_TRANSFER') { lines.push({text:'You moved unfinished task '+pos(t.task)+' from '+aiName(t.from)+' to '+aiName(t.to)+'. Only the new assignment can save.'}); continue; }
    if (!t.stalled) { lines.push({ text: aiName(t.from) + ' wrote the work task ' + pos(t.task) + ' checks, so ' + aiName(t.to) + ' checks it instead.' }); continue; }
    const key = t.stalled + '/' + t.attempt;
    if (!groups.has(key)) { const group = { t, tasks: [] }; groups.set(key, group); lines.push(group); }
    groups.get(key).tasks.push(pos(t.task));
  }
  return lines.map(line => line.text ?? (line.t.reason === 'OWNER_MOVED_GROUP' ? 'You gave ' + (line.tasks.length === 1 ? 'task ' + line.tasks[0]
    : 'tasks ' + line.tasks.slice(0, -1).join(', ') + ' and ' + line.tasks.at(-1)) + ' to ' + aiName(line.t.to) + ' together, after ' + aiName(line.t.from) +
    ' stalled on task ' + pos(line.t.stalled) + '. They keep their task cards and your decisions, under your one approval.'
    : aiName(line.t.from) + ' stalled on task ' + pos(line.t.stalled) + ': ' + STALL_WHY(work, line.t.reason, pos(line.t.stalled)) + '. ' +
    aiName(line.t.to) + ' took over ' + (line.tasks.length === 1 ? 'task ' + line.tasks[0] : 'tasks ' + line.tasks.slice(0, -1).join(', ') + ' and ' + line.tasks.at(-1)) +
    ', with the same task card and decisions, under your one approval.'));
}
const NO_TAKEOVER = {
  BACKUP_NOT_APPROVED: 'Its backup is not covered by the plan you approved.',
  ALREADY_TAKEN_OVER: 'Its backup already took it over on this try.',
  BACKUP_WROTE_THE_WORK: 'Its backup wrote the work this task checks, and work is never checked by the AI that did it.',
  BACKUP_SAME_MAKER: 'Its backup comes from the same maker as the AI that did the work this task checks, or from a maker SPIRALMESH ' +
    'does not know, so its check would not count as independent.',
  CHECK_WOULD_MIX: 'Moving it would leave one check over work by both AIs, and work is never checked by the AI that did it.',
  NO_INDEPENDENT_CHECKER: 'No AI the plan names could then check that work independently.',
};
const backupOf = ai => (S.brain?.roster ?? []).find(item => item.available && item.id !== ai)?.id;

// Step C (CASE's design v3 Work): what happened, newest first, from the records the project already keeps.
const clockOf = at => { try { return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
function workFeed(view) {
  const work = view.work;
  const pos = id => work.tasks.find(item => item.id === id)?.position ?? id;
  const answered = { approved: 'You approved it.', kept: 'You kept it as planned.', notice: 'Not applied: no review would see the change.' };
  return [
    ...(view.decisions ?? []).map(item => ({ at: item.at, text: item.text })),
    ...(work.takeovers ?? []).map(t => ({ at: t.at, text: t.stalled ? aiName(t.to) + ' took over task ' + pos(t.task) + ' from ' + aiName(t.from) + ': ' +
      STALL_WHY(work, t.reason, pos(t.stalled)) + '.' : aiName(t.to) + ' checks task ' + pos(t.task) + ' instead of ' + aiName(t.from) + ', who wrote the work it checks.' })),
    // 7a: a report that holds its task says what the AI reported, as the task's card does; any other report keeps its words.
    ...(work.blockedReports ?? []).map(item => ({ at: item.at, text: aiName(item.by) + (HOLD_SAID[item.kind] ? ' reported task ' + pos(item.task) +
      ' as ' + HOLD_SAID[item.kind] : ' reported being unable to do task ' + pos(item.task)) + ': "' + item.why + '"' })),
    // S19 (CASE's ask): a Codex chat opened a task that another chat held (src/brain-work.js chatChanges).
    ...(work.chatChanges ?? []).map(item => ({ at: item.at, text: 'Task ' + pos(item.task) + ' was opened again in another Codex chat, or in the same chat ' +
      'after the Codex app restarted. The task is with that chat now. The earlier chat can read and save nothing more for it.' })),
    ...(work.asks ?? []).map(a => ({ at: a.at, text: aiName(a.ai) + ' asked to ' + a.ask.kind + ' check ' + a.ask.check + ' of task ' + pos(a.ask.task) + '. ' +
      (answered[a.answer] ?? 'Waiting for you.') })),
  ].sort((x, y) => String(y.at).localeCompare(String(x.at)));
}
// Tally's ruling F2: next is what workNext shows. A labeled action that is due (the line typed in a Codex chat for a codex-app
// task no chat opened, Open Claude Code while no Claude Code window is open, or, Beta 1.1 (design 1, R5), the line typed in the
// Claude Code window for a task no window opened) needs the person too. A Codex run on the codex-exec route and a Claude Code
// task a window opened stay Working.
function workChip(view, next) {
  const w = view.work;
  if (w.state === 'finished') return h('span', { class: 'chip done' }, 'Finished');
  if (w.state === 'stopped') return h('span', { class: 'chip stopped' }, 'Stopped');
  if (view.integrity && !view.integrity.ok) return h('span', { class: 'chip stopped' }, 'On hold');
  if (w.paused || w.asks?.some(a => a.answer === null) || w.tasks.some(t => t.state === 'blocked' || t.state === 'interrupted') || next?.needs)
    return h('span', { class: 'chip needs' }, 'Needs you');
  return h('span', { class: 'chip working' }, 'Working');
}
// Route (ii), Tally's ruling F2: a codex-app task handed over that no Codex chat opened waits for the line the person types in a
// Codex chat, a labeled action that is due. Candidate 4 (ruling B2): its chip is amber, and its words stay Waiting for your Codex chat.
// Beta 1.1 (design 1, R5): the same for a Claude Code task handed over that no Claude Code window opened, which waits for the line
// the person types in that window.
const lineDue = task => task.state === 'dispatched' && task.dispatch?.state !== 'opened' && ((task.ai === 'codex' && task.dispatch?.route === 'codex-app') ||
  (task.ai === 'claude' && task.dispatch?.route === 'claude-session'));
// Tally's look ruling S2: due is the task the top line asks Open Claude Code for (workNext), so its chip is amber too.
const taskChip = (task, due) => h('span', { class: 'chip ' + (lineDue(task) || task.id === due ? 'needs' : { done: 'done', blocked: 'needs', interrupted: 'needs', stopped: 'stopped',
  dispatched: 'working', ready: 'working' }[task.state] ?? 'neutral') }, workState(task));
// Candidate 4, the v1.6 look (look.md H3): the progress track, one stop per task in order, with its number, its AI and the task's own
// state words. A stop needs the person when the task does, while a codex-app task waits for a Codex chat or a Claude Code task
// waits for the typed line (lineDue), and while the top line asks Open Claude Code for its task (due, Tally's look ruling S2).
const TRACK = { done: 'done', dispatched: 'now', ready: 'now', blocked: 'needs', interrupted: 'needs', stopped: 'stopped' };
const workTrack = (work, due) => h('ol', { class: 'brain-track', 'aria-label': 'Progress' }, work.tasks.map(task => h('li', { class: 'brain-stop ' +
  (lineDue(task) || task.id === due ? 'needs' : TRACK[task.state] ?? 'waiting') }, badge(task.ai), h('b', {}, 'Task ' + task.position),
  h('span', {}, aiName(task.ai) + ' \u00b7 ' + workState(task)))));
// Candidate 4, the v1.6 look (look.md H4): the finished work in three tiles, from the records the receipt is made from: the tasks
// done, the checks done, and the tasks left unchecked by the person's choice. No team time: the work view gives no start time.
function doneTiles(view) {
  const tasks = view.work.tasks;
  const checks = tasks.filter(task => task.role === 'check');
  const unchecked = (view.plan?.unchecked ?? []).filter(id => tasks.some(task => task.id === id));
  const tile = (number, words) => h('div', { class: 'brain-tile' }, h('b', {}, number), h('span', {}, words));
  return h('div', { class: 'brain-tiles' }, tile(tasks.filter(task => task.state === 'done').length + ' of ' + tasks.length, 'tasks done'),
    tile(checks.filter(task => task.state === 'done').length + ' of ' + checks.length, 'checks done'), tile(String(unchecked.length), 'left unchecked'));
}
// Fix (a): a check's backup checks only if the work under that check moves to the AI the check names first.
const backupText = (plan, task) => !task.backup ? 'None' : aiName(task.backup) + ((plan.onlyIfWorkMoves ?? []).includes(task.id)
  ? ', only if the work this task checks moves to ' + aiName(task.ai) + ' first, so work is never checked by the AI that did it' : '');
// claude-plan is the payer value of a plan approved under Beta 1; a stored run keeps it (src/brain-work.js).
const PAYER_WORDS = { 'claude-code-sign-in': PLAN_OF.claude, 'claude-plan': 'your Claude plan', 'chatgpt-plan': 'your ChatGPT plan' };
function payerLine(plan, task) {
  if (S.state?.rehearsal) return 'No charge. Scripted practice only.';
  const words = ai => PAYER_WORDS[plan.payers?.[ai]?.payer] ?? 'the account that AI is signed in with';
  const first = words(task.ai);
  return first.charAt(0).toUpperCase() + first.slice(1) + '.' + (task.backup ? ' If the backup works: ' + words(task.backup) + '.' : '');
}

// Beta 1.1 (design 1, R6): beside the payer the owner approved, the Who pays line says what each Claude Code window
// reported that Claude Code was signed in with, by task, in the words of the record: reported, and not verified by
// SPIRALMESH. A window that named no sign-in (every Beta 1 window) shows as such.
// S10: a window that reported nothing is named apart, so the line never says that Claude Code reported no report. When
// another window saved the result of a card under a different report, the line says both (src/brain-work.js savedBy).
const SIGN_IN_WORDS = { plan: 'a Claude plan', api: 'an Anthropic API account', provider: 'another provider',
  unknown: 'a sign-in SPIRALMESH cannot name', 'not-reported': 'no sign-in' };
function reportedSignIns(work, payer) {
  if (!payer.reported?.length) return '';
  const words = signIn => (Object.hasOwn(SIGN_IN_WORDS, signIn) ? SIGN_IN_WORDS[signIn] : SIGN_IN_WORDS.unknown);
  const taskOf = item => 'task ' + (work.tasks.find(task => task.id === item.task)?.position ?? item.task);
  // S11: a window that took the card over by the typed line is named too, whether or not it saved (takenBy, in order).
  const others = item => [...new Set([...(item.takenBy ?? []), ...(item.savedBy === undefined ? [] : [item.savedBy])])].filter(word => word !== item.signIn);
  const silent = item => item.signIn === 'not-reported' && others(item).length === 0;
  const named = payer.reported.filter(item => !silent(item)).map(item => taskOf(item) + ', ' + (others(item).length === 0 ? words(item.signIn)
    : item.savedBy !== undefined && others(item).length === 1
      ? 'opened by a window that reported ' + words(item.signIn) + ' and saved by a window that reported ' + words(item.savedBy)
      : 'opened by a window that reported ' + words(item.signIn) + ' and taken over by a window that reported ' +
        others(item).map(words).join(', then by a window that reported ')));
  const unnamed = payer.reported.filter(silent).map(taskOf);
  return (named.length ? ' Sign-in reported by ' + payer.reportedBy + ': ' + [...new Set(named)].join('; ') + '.' : '') +
    (unnamed.length ? ' No sign-in was reported for ' + [...new Set(unnamed)].join(', ') + '.' : '');
}

function workState(task) {
  // Critique C7 (Tally's ruling d): a codex-app task that no Codex chat opened waits for the person's chat; one a chat opened
  // is with Codex. SPIRALMESH starts no Codex for either.
  if (task.state === 'dispatched' && task.ai === 'codex' && task.dispatch?.route === 'codex-app')
    return task.dispatch.state === 'opened' ? 'With ' + aiName('codex') : 'Waiting for your Codex chat';
  // Beta 1.1 (design 1, R5): a Claude Code task that no window opened waits for the person's window; an opened one is with Claude Code.
  if (lineDue(task)) return 'Waiting for your Claude Code window';
  if (task.state === 'dispatched') return task.ai === 'codex' ? 'Working on it now' : 'With ' + aiName('claude');
  if (task.state === 'ready') return 'Next';
  if (task.state === 'waiting') return /^RETURNED_BY:/.test(task.reason) ? 'Sent back by a check, waiting to run again' : 'Waiting to start';
  // OI-0146 item 7a: a held task needs the owner, who alone lifts the hold.
  if (task.held) return 'Held: needs you';
  return { done: 'Done', blocked: 'Needs you', interrupted: 'Needs you', stopped: 'Stopped' }[task.state] ?? task.state;
}

function workFile(view, task, file) {
  const url = '/api/brain/projects/' + encodeURIComponent(view.project.id) + '/files/' + encodeURIComponent(task.id) + '/' + file.attempt;
  const key = view.project.id + '/' + task.id + '/' + file.attempt;
  const text = h('pre', { class: 'brain-file' }, S.workFiles?.[key] ?? 'Opening the file…');
  const load = () => {
    if (S.workFiles?.[key] !== undefined) return;
    fetch(url, { credentials: 'same-origin' }).then(r => (r.ok ? r.text() : Promise.reject(new Error('unavailable')))).then(body => {
      S.workFiles = { ...(S.workFiles ?? {}), [key]: body };
      text.textContent = body;
    }).catch(() => { text.textContent = 'This file could not be opened. Refresh the page and try again.'; });
  };
  const box = h('details', { class: 'brain-saved', open: S.workOpen?.has(key) || null },
    h('summary', {}, h('span', { class: 'chip draft' }, 'Draft, not sent'), ' ', file.path + (file.attempt > 1 ? ', try ' + file.attempt : '') + ', ' + file.bytes + ' bytes, saved by ' +
      aiName(file.ai) + ' ' + when(file.at)),
    file.verdicts && h('ul', { class: 'brain-verdicts' }, file.verdicts.map(v => h('li', {},
      (v.passed ? 'Reviewer approved' : 'Reviewer found a problem') + ' (' + aiName(file.ai) + '): task ' +
      (view.work.tasks.find(item => item.id === v.task)?.position ?? v.task) + ', ' + v.text + (v.note ? '. Note: ' + v.note : '')))),
    // Codex's security review, priority 4: a verdict is the reviewer's judgment, never a test SPIRALMESH ran.
    file.verdicts && h('p', { class: 'muted' }, 'These are the review judgments of ' + aiName(file.ai) + '. SPIRALMESH ran no tests.'),
    text,
    h('p', { class: 'muted' }, 'SHA-256 ' + file.sha256 + ' · ', h('a', { href: url, download: '' }, 'Download')));
  box.addEventListener('toggle', () => {
    S.workOpen ??= new Set();
    if (!box.open) { S.workOpen.delete(key); return; }
    S.workOpen.add(key);
    load();
  });
  if (box.open) load();
  return box;
}

function workPanel(view, shown) {
  const { project, work, live } = view;
  const rehearsal = S.share?.rehearsal === true && S.share.project === project.id;
  const base = '/api/brain/projects/' + encodeURIComponent(project.id);
  const panel = h('section', { class: 'card brain-work', tabindex: '-1' }, h('h3', {}, 'The work'));
  if (work.state === 'not_started') {
    panel.append(h('p', {}, 'You approved this plan before SPIRALMESH could hand its tasks to your AIs. Start the work when you are ready: ' +
      'your approval of this plan then covers its tasks, in order, under your current goal.'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', base + '/work/start',
      { revision: view.plan.revision, sha256: view.plan.sha256, ...shown }),
    S.state?.offlineOnly ? 'Started. This review window runs no AI work.' : 'Work started.') }, 'Start the work')));
    return panel;
  }
  if (view.integrity && !view.integrity.ok) panel.append(h('p', { class: 'brain-held', role: 'alert' }, HELD_PROJECT_TEXT));
  const next = workNext(view, shown);
  // Candidate 4, the v1.6 look (look.md H2): the top line keeps its words and its button, in one card that is amber exactly when
  // its chip says Needs you. The progress track follows until the work is finished.
  const chip = workChip(view, next);
  panel.append(h('div', { class: 'brain-now-card' + (chip.className === 'chip needs' ? ' needs' : '') },
    h('div', { class: 'brain-next brain-now', role: 'status' }, chip, ' ', next.text), next.button ? h('div', { class: 'row' }, next.button) : null));
  // Tally's look ruling S2: the task whose labeled action the top line asks for (due) is amber on its stop and its chip too.
  const due = next.needs ? next.due : null;
  if (rehearsal && !S.sharePreview && work.state === 'working') panel.append(
    practiceJump('Go to sharing and partners', '.brain-share'));
  let result;
  if (rehearsal && work.state === 'finished' && work.receipt && view.integrity?.ok !== false) {
    // The last saved writing task is the sample result. Never label the checker's note as the draft.
    result = work.tasks.slice().reverse().find(t => t.files?.length &&
      view.plan.tasks.some(spec => spec.id === t.id && spec.role === 'work'));
    const file = result?.files.at(-1);
    if (file) panel.append(h('div', { class: 'practice-result' },
      h('h3', {}, 'Your finished sample'),
      h('p', {}, 'Open ' + file.path + ' to read your tea guide. Download saves a copy of the file. The receipt records the scripted steps.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => {
          const target = $('.brain-work .practice-output details:last-of-type');
          if (!target) return;
          target.open = true;
          target.querySelector('summary')?.focus();
          target.scrollIntoView({ block: 'center' });
        } }, 'Read the tea guide'),
        practiceJump('Go to receipt', '.brain-finished a'))));
  }
  if (work.state !== 'finished') panel.append(workTrack(work, due));
  for (const notice of work.asks?.filter(item => item.answer === 'notice') ?? []) panel.append(h('p', { class: 'muted brain-notice' }, noticeLine(work, notice)));
  for (const line of takeoverLines(work)) panel.append(h('p', { class: 'brain-takeover', role: 'status' }, line));
  panel.append(h('ol', { class: 'brain-work-tasks brain-plan' }, work.tasks.map(task => h('li', { class: result === task ? 'brain-task practice-output' : 'brain-task' },
    h('h3', {}, task.position + '. ' + task.title),
    h('p', {}, badge(task.ai), taskChip(task, due), aiName(task.ai) + (task.planned && task.planned !== task.ai ? ' (instead of ' + aiName(task.planned) + ')' : '') +
      (task.attempt > 1 ? ' · try ' + task.attempt : '')),
    task.files.map(file => workFile(view, task, file))))));
  if (work.receipt) {
    if (!rehearsal) panel.append(doneTiles(view));
    panel.append(h('p', {}, rehearsal ? 'This sample is for practice. No live AI was used or billed.'
      : 'Nothing was emailed, submitted, signed or paid. The results are drafts for you to review; sending anything is your call.'),
      h('p', { class: 'brain-finished' }, h('a', { href: base + '/work-receipt', download: '' }, 'Download the receipt'),
        ' · finished ' + when(work.receipt.finishedAt) + ' · receipt ' + work.receipt.receiptId.slice(0, 12)),
      h('p', { class: 'muted' }, 'When a project is Finished, reopening the workspace lets you retrieve its saved result and receipt without starting the ' +
        'work again.'));
  }
  // Goalpost step 5: the owner changes one decision partway through, in his own words, and every AI follows it.
  // Codex's recheck (RMSG-ff7d1a88): once one of his decisions here is in force, he says whether the new one replaces one.
  if (['working', 'stopped'].includes(work.state) && (live || rehearsal)) {
    const box = h('input', { type: 'text', maxlength: 300, 'aria-label': 'Your decision, in one line' });
    box.value = S.decisionDraft?.[project.id] ?? '';
    box.addEventListener('input', () => { S.decisionDraft = { ...(S.decisionDraft ?? {}), [project.id]: box.value }; });
    box.addEventListener('focus', () => { S.decideFocus = true; });
    box.addEventListener('blur', () => { S.decideFocus = false; });
    const own = (view.decisions ?? []).filter(item => item.kind === 'work-decided' && !item.replacedBy);
    const pick = own.length ? h('select', { 'aria-label': 'Does this replace an earlier decision?' },
      h('option', { value: '' }, 'Choose one'),
      h('option', { value: 'adds' }, 'It adds to my earlier decisions'),
      own.map(item => h('option', { value: item.id }, 'It replaces: ' + item.text.replace(/^You decided: /, '')))) : null;
    if (pick) {
      const kept = S.decisionPick?.[project.id];
      if (kept && Array.from(pick.options).some(option => option.value === kept)) pick.value = kept;
      pick.addEventListener('change', () => { S.decisionPick = { ...(S.decisionPick ?? {}), [project.id]: pick.value }; });
      pick.addEventListener('focus', () => { S.decideFocus = true; });
      pick.addEventListener('blur', () => { S.decideFocus = false; });
    }
    panel.append(h('div', { class: 'card brain-decide' }, h('h3', {}, 'Change a decision'),
      h('p', { class: 'muted' }, rehearsal ? 'Record a decision on this PC. To send a revised sentence to your simulated partners, use Share the plan below.' :
        'Write one decision in your own words. It is recorded with a receipt, and every AI follows it from that AI\'s ' +
        'next step. ' + (codexAppRoute(live) ? 'Claude Code and Codex cannot save a result under the old decision; the reopened task ' +
        'carries the new one.' : 'A running Codex task restarts under the new decision. Claude Code cannot save a result under the old ' +
        'decision; the reopened task carries the new one.')),
      box,
      pick && h('p', { class: 'muted' }, 'If it replaces one of your earlier decisions, choose that one. The earlier one stays in ' +
        'your history and receipts, and no AI gets it as an instruction again.'),
      pick,
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => {
        const replaces = pick ? (pick.value === 'adds' ? null : pick.value || undefined) : undefined;
        return act(async () => {
          await api('POST', base + '/work/decide', { text: box.value, ...(replaces !== undefined ? { replaces } : {}) });
          S.decisionDraft = { ...(S.decisionDraft ?? {}), [project.id]: '' };
          S.decisionPick = { ...(S.decisionPick ?? {}), [project.id]: '' };
          S.decideFocus = false;
        }, rehearsal ? 'Recorded on this PC. Review any change to the shared plan separately.' :
          replaces ? 'Recorded. It replaces your earlier decision. Every AI follows it from that AI\'s next step.' :
          'Recorded. Every AI follows it from that AI\'s next step.');
      } }, 'Record this decision'))));
  }
  const feed = workFeed(view);
  if (feed.length) panel.append(h('h3', {}, 'What happened'), h('ol', { class: 'brain-feed' }, feed.slice(0, 15).map(item =>
    h('li', {}, h('span', { class: 'muted' }, clockOf(item.at)), h('span', {}, item.text)))));
  panel.append(h('p', { class: 'muted' }, rehearsal ? 'No charge. Scripted steps use no provider account.' :
    'Who pays: ' + Object.entries(work.payers).map(([ai, p]) => aiName(ai) + ': ' + p.text + reportedSignIns(work, p)).join(' ')));
  if (work.state === 'working' && next.button?.textContent !== 'Stop this work') {
    panel.append(h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST', base + '/work/stop', {}),
      'Stopped. Nothing more starts on this project.') }, 'Stop this work')));
  }
  return panel;
}

// The owner's current project, when this workspace is connected to one: a new plan can continue from its decisions and
// the saved file it selected for the next AI, so nothing has to be copied or retold.
function currentProjectCard() {
  const current = S.currentProject;
  if (!current || current.reason === 'CURRENT_PROJECT_NOT_CONNECTED') return null;
  const card = h('section', { class: 'card brain-current' }, h('h2', {}, 'Your current project'));
  if (!current.available) {
    card.append(h('p', { role: 'status' }, current.reason === 'CURRENT_PROJECT_STOPPED' ? 'Your current project is stopped in the Article 11 AI Connector.'
      : 'Your current project could not be read: the Article 11 AI Connector on this PC is not answering. A new plan starts without it.'));
    return card;
  }
  const cp = current.project;
  const box = h('input', { type: 'checkbox', checked: S.useCurrent !== false, onchange: event => { S.useCurrent = event.target.checked; } });
  card.append(h('p', {}, cp.title + ' (' + cp.taskId + ', revision ' + cp.revision.slice(0, 8) + ')'),
    h('p', { class: 'muted' }, 'Its current decisions, in their own words:'),
    cp.decisions.length ? h('ul', {}, cp.decisions.map(item => h('li', {}, item.text,
      item.check ? h('p', { class: 'muted' }, 'Its check: ' + item.check) : null))) : h('p', { class: 'muted' }, 'No current decisions recorded.'),
    cp.file ? h('details', {}, h('summary', {}, 'Saved file for the next AI: ' + cp.file.path + ', ' + cp.file.bytes + ' bytes, saved by ' +
      aiName(cp.file.savedBy) +
      (cp.file.selectedUnder ? ', selected under revision ' + cp.file.selectedUnder.slice(0, 8) : '') + ' · SHA-256 ' + cp.file.sha256), h('pre', { class: 'brain-file' }, cp.file.text))
      : h('p', { class: 'muted' }, 'No saved file is selected for the next AI.'),
    h('label', { class: 'row' }, box, ' Continue this project: my new plan gets its decisions' + (cp.file ? ' and its saved file' : '') + '.'));
  return card;
}

function planEditor(view, shown) {
  const { project, plan, roster } = view;
  const tasks = S.planEdit;
  const form = h('div', { class: 'brain-edit' });
  tasks.forEach((task, index) => {
    const title = h('input', { type: 'text', maxlength: 200, value: task.title, 'aria-label': 'Task ' + (index + 1) + ': what to do' });
    title.addEventListener('input', () => { task.title = title.value; });
    const who = h('select', { 'aria-label': 'Task ' + (index + 1) + ': who does it' },
      roster.filter(ai => ai.available).map(ai => h('option', { value: ai.id, selected: ai.id === task.ai }, ai.name)));
    who.addEventListener('change', () => { task.ai = who.value; task.backup = backupOf(who.value); task.reason = 'You chose ' + aiName(who.value) + ' for this task.'; });
    const checks = h('textarea', { rows: Math.max(2, task.checks.length), 'aria-label': 'Task ' + (index + 1) + ': checks, one per line' });
    checks.value = task.checks.join('\n');
    checks.addEventListener('input', () => { task.checks = checks.value.split('\n').map(text => text.trim()).filter(Boolean); });
    form.append(h('fieldset', {}, h('legend', {}, 'Task ' + (index + 1) + ' · ' + roleLine({ tasks }, task)),
      h('label', {}, 'What to do ', title), h('label', {}, 'Who does it ', who), h('label', {}, 'Checks, one per line ', checks),
      h('button', { class: 'btn small', type: 'button', disabled: tasks.length <= 1, onclick: () => {
        const draft = { tasks, unchecked: [] };
        removeTask(draft, task.id);
        S.planEdit = draft.tasks;
        render();
      } }, 'Remove this task')));
  });
  form.append(h('div', { class: 'row' },
    h('button', { class: 'btn small', type: 'button', disabled: tasks.length >= 12, onclick: () => {
      tasks.push({ id: newTaskId(tasks), role: 'work', title: '', ai: 'claude', ...(backupOf('claude') ? { backup: backupOf('claude') } : {}), reason: 'You added this task.', checks: [] });
      render();
    } }, 'Add a task'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => act(async () => {
      const keep = new Set(tasks.map(task => task.id));
      await api('POST', '/api/brain/projects/' + encodeURIComponent(project.id) + '/plan', { baseRevision: plan.revision, tasks,
        leftOut: plan.leftOut, unchecked: plan.unchecked.filter(id => keep.has(id)), ...shown });
      S.planEdit = null;
    }, 'Plan changed. The earlier revision is kept.') }, 'Save changes'),
    h('button', { class: 'btn', type: 'button', onclick: () => { S.planEdit = null; render(); } }, 'Cancel')));
  return form;
}

function sharedHandoffControl(snapshot) {
  const launch = snapshot.launch;
  if (!launch || snapshot.accepted || snapshot.automatic) return null;
  // Route (ii), critique G7 (Tally's ruling g): in Beta 1 SPIRALMESH starts no Codex, so this screen shows no Start handoff
  // that the workspace always refuses (BETA1_STARTS_NO_CODEX), only one line that points to Team and setup.
  if (S.state?.beta1) return h('section', {class:'card'}, h('p', {role:'status', class:'beta1-no-codex-start'},
    'In this beta, SPIRALMESH does not start Codex. Team and setup says how Codex works in your own Codex app.'));
  const card = h('section', {class:'card'}, h('h2', {}, 'Start a handoff'));
  if (launch.state !== 'ready' || !launch.available || snapshot.stopped ||
      snapshot.context.limits.stop === 'stopped' || snapshot.submissions?.length) {
    card.append(h('p', {role:'status'}, launch.reason || 'Starting this assignment is unavailable.'));
    return card;
  }
  const source = snapshot.drafts.find(draft => draft.path === launch.path && draft.sha256 === launch.sourceSha256);
  if (launch.client !== 'codex') {
    card.append(h('p', {role:'status'}, 'This assignment has a different recipient. Open the assigned app to continue it.'));
    return card;
  }
  if (!source) {
    card.append(h('p', {role:'status'}, 'The saved draft does not match this assignment. Refresh the project to check the source file.'));
    return card;
  }
  const payer = h('select', {id:'handoff-payer', required:true},
    h('option', {value:''}, 'Choose how to run Codex'),
    h('option', {value:'chatgpt-plan'}, 'My ChatGPT plan in Codex'));
  const start = h('button', {type:'button',class:'btn primary',disabled:true}, 'Start handoff');
  payer.addEventListener('change', () => { start.disabled = payer.value !== 'chatgpt-plan'; });
  start.addEventListener('click', async () => {
    if (start.disabled || payer.value !== 'chatgpt-plan') return;
    start.disabled = true;
    payer.disabled = true;
    await act(() => api('POST', '/api/shared-project/start-handoff', {
      assignmentId:launch.assignmentId, revision:launch.revision, path:launch.path,
      sourceSha256:launch.sourceSha256, payer:payer.value,
    }));
  });
  card.append(h('p', {}, 'Codex will continue ', h('strong', {}, source.path), ' from the saved draft below.'),
    h('details', {}, h('summary', {}, 'Inspect saved draft'), h('pre', {class:'text',tabindex:'0'}, source.text),
      h('p', {}, 'Source SHA-256 ', h('code', {}, source.sha256))));
  if (snapshot.continuation?.checks?.length)
    card.append(h('details', {}, h('summary', {}, 'Checks for this assignment'),
      h('ul', {}, snapshot.continuation.checks.map(check =>
        ['contains','not_contains'].includes(check.kind) ? h('li', {},
          check.kind === 'contains' ? 'Must include ' : 'Must leave out ',h('code',{},check.arg)) : h('li', {}, check.label)))));
  card.append(
    h('label', {for:'handoff-payer'}, 'Run with', payer), h('p', {}, launch.billing), start);
  return card;
}

function freshAssignmentForm(snapshot) {
  const previous = snapshot.continuation;
  const revising = snapshot.automatic?.state === 'checks_failed';
  if ((!snapshot.accepted && !revising) || snapshot.stopped || snapshot.context.limits.stop === 'stopped' ||
      snapshot.context.project.status !== 'active' || previous?.from !== 'claude' || previous.to !== 'codex')
    return null;
  const source = snapshot.drafts.find(draft => draft.path === previous.path && draft.sha256 === previous.sourceSha256);
  if (!source) return null;
  const recipient = h('select', {id:'assignment-recipient',required:true},
    h('option',{value:''},'Choose an AI'),h('option',{value:'codex'},'Codex'));
  const task = h('textarea', {id:'assignment-task',rows:3,maxlength:4000,required:true});
  const include = h('textarea', {id:'assignment-contains',rows:2,required:true});
  const exclude = h('textarea', {id:'assignment-excludes',rows:2});
  // Route (ii) (Tally's ruling 3): Beta 1 refuses an automatic hand-off up front, so the choice is not offered there.
  const route = h('select',{id:'assignment-route'},
    h('option',{value:'guided'},'Choose when to start'),
    !S.state?.offlineOnly && !S.state?.beta1 && h('option',{value:'automatic'},'One automatic handoff'));
  const payer = h('select',{id:'automatic-payer',disabled:true,required:true},
    h('option',{value:''},'Choose how to run Codex'),h('option',{value:'chatgpt-plan'},'My ChatGPT plan in Codex'));
  const assign = h('button', {id:'assign-work',type:'submit',class:'btn primary'}, 'Assign work');
  const approve = h('button',{id:'approve-automatic',type:'submit',class:'btn primary',disabled:true},'Approve one automatic handoff');
  const automatic = h('div',{hidden:true},h('p',{},'This approval lets Codex start once on Claude’s saved file for the task and checks above. When every check passes, the workspace saves the checked file and receipt.'),
    h('label',{for:payer.id},'Run with'),payer,
    h('p',{},'The signed-in ChatGPT plan in Codex supplies this run. Its usage limits apply. SPIRALMESH cannot set a dollar cap for this terminal.'),approve);
  // Tally's ruling F4: in Beta 1 SPIRALMESH starts no Codex, so the line names the hand-off.
  const guided = h('div',{},h('p',{},'You can review the assignment and choose your plan before ' +
    (S.state?.beta1 ? 'the hand-off.' : 'starting Codex.')),assign);
  const form = h('form', {class:'card form'}, h('h2', {}, revising ? 'Assign revised work' : 'Assign new work'),
    revising && h('p',{},'Write a revised task or checks for the same saved file. A new automatic handoff uses its own approval.'),
    h('details', {}, h('summary', {}, 'Inspect Claude’s saved ', source.path),
      h('pre', {class:'text',tabindex:'0'}, source.text),h('p',{},'Source SHA-256 ',h('code',{},source.sha256))),
    h('label',{for:recipient.id},'Assign to'),recipient,
    h('label',{for:task.id},'What should the AI do with this file?'),task,
    h('label',{for:include.id},'Words the finished file must include'),include,
    h('label',{for:exclude.id},'Words to leave out (optional)'),exclude,
    h('p',{class:'muted small'},'Enter one exact phrase per line. Checks are case-sensitive.'),
    h('label',{for:route.id},'Handoff'),route,guided,automatic);
  function selectRoute() {
    const auto = route.value === 'automatic';
    guided.hidden = auto; assign.disabled = auto;
    automatic.hidden = !auto; payer.disabled = !auto;
    if (!auto) payer.value = '';
    approve.disabled = !auto || payer.value !== 'chatgpt-plan';
  }
  route.addEventListener('change',selectRoute);
  payer.addEventListener('change',selectRoute);
  form.addEventListener('input', () => {
    task.setCustomValidity(''); include.setCustomValidity(''); exclude.setCustomValidity('');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const auto = route.value === 'automatic';
    const button = auto ? approve : assign;
    if (button.disabled || event.submitter !== button || recipient.value !== 'codex') return;
    const instruction = task.value.trim();
    const checks = [];
    for (const [field,kind] of [[include,'contains'],[exclude,'not_contains']]) {
      const phrases = field.value.split(/\r?\n/).filter(line => line.trim());
      if (field === include && !phrases.length) field.setCustomValidity('Enter at least one phrase the file must include.');
      if (phrases.some(line => line.length > 300)) field.setCustomValidity('Each phrase can have up to 300 characters.');
      for (const arg of phrases) checks.push({id:'check-'+(checks.length+1),kind,arg});
    }
    if (!instruction) task.setCustomValidity('Enter the change you want.');
    if (checks.length > 20) include.setCustomValidity('Use up to 20 phrases in total.');
    if (!form.reportValidity()) return;
    button.disabled = true;
    const fields = [recipient,task,include,exclude,route,payer];
    for (const field of fields) field.disabled = true;
    try {
      await api('POST',auto ? '/api/shared-project/approve-automatic' : '/api/shared-project/assign',{previousAssignmentId:previous.assignmentId,
        revision:previous.revision,path:source.path,sourceSha256:source.sha256,to:recipient.value,
        assignment:instruction,checks,...(auto ? {payer:payer.value} : {})});
      S.sharedOpen = true;
      await refresh(true);
      document.getElementById(auto ? 'automatic-handoff' : 'handoff-payer')?.focus();
    } catch (error) {
      toast(error.message,true);
      if (error.code === 'PROJECT_CHANGED_REOPEN') await refresh(true);
    } finally {
      for (const field of fields) field.disabled = false;
      selectRoute();
    }
  });
  return form;
}

function submittedFile(snapshot) {
  const continuation = snapshot.continuation;
  const card = h('section',{class:'card'},h('h2',{},snapshot.automatic?.state === 'checks_failed' ? 'Failed checks' : 'Check the submitted file'));
  for (const submission of snapshot.submissions ?? []) {
    const draft = snapshot.drafts.find(item => item.path === submission.path && item.sha256 === submission.sha256);
    const passed = submission.checks.status === 'passed';
    card.append(h('h3',{},submission.path),
      h('p',{},'Submitted by ',submission.client),
      draft && h('pre',{class:'text',tabindex:'0'},draft.text),
      h('ul',{class:'project-checks'},submission.checks.results.map(check =>
        h('li',{},check.label,' — ',check.status,check.detail ? ' ('+check.detail+')' : ''))),
      !snapshot.automatic && h('button',{class:'btn primary',type:'button',disabled:!passed || !draft || snapshot.stopped || snapshot.context.limits.stop === 'stopped',
        onclick:() => act(() => api('POST','/api/shared-project/accept',{path:submission.path,sha256:submission.sha256,
          revision:continuation.revision,assignmentId:continuation.assignmentId}), 'The checked file and its receipt are saved.')},
      'Accept checked file'));
  }
  return card;
}

function viewSharedProject() {
  const page = h('section', { class: 'pad shared-project' });
  const open = () => {
    S.sharedOpen = true;
    refresh(true);
  };
  const snapshot = S.sharedProject;
  if (!snapshot) {
    page.append(h('h1', {}, 'Shared project'));
    if (S.sharedError) {
      page.append(h('p', { role: 'alert' }, 'Project access is paused. Reconnect the workspace to its current project, then try again.'),
        h('button', { class: 'btn', type: 'button', onclick: open }, 'Try again'));
    } else {
      page.append(h('p', { role: 'status' }, 'Reading the current project…'));
    }
    return page;
  }

  const { project, work, memory, limits } = snapshot.context;
  const decisions = project.decisions ?? [];
  const requirements = project.requirements ?? [];
  const next = requirements.find(item => item.id === work.next_item);
  const actor = key => work[key + '_label'] || (typeof work[key] === 'string' &&
    !work[key].startsWith('ps_') ? work[key] : work[key] ? 'Assigned partner' : 'Unassigned');
  const list = texts => h('ul', {}, texts.map(text => h('li', {}, text)));
  const decisionsList = decisions.length ? h('ul', { class: 'project-checks' }, decisions.map(item =>
    h('li', {}, item.text, item.check && h('details', {}, h('summary', {}, 'How to check'), h('p', {}, item.check))))) :
    h('p', { class: 'muted' }, 'No current decisions recorded.');

  page.append(h('h1', {}, project.title), h('div', { class: 'card project-result' },
    h('h2', {}, 'Pinned goal'), h('p', {}, project.goal),
    !project.goal.endsWith('Only you can change that goal.') && h('p', { class: 'muted' }, 'Only you can change that goal.')),
    h('section', { class: 'card' }, h('h2', {}, snapshot.accepted ? 'Project assignment' : 'Next task'),
      h('p', {}, snapshot.continuation?.assignment || next?.text || 'No next task is recorded.'),
      h('p', { class: 'next-owner' }, 'Next actor: ', actor('next_actor')),
      work.waiting_on && h('p', {}, 'Waiting on: ', typeof work.waiting_on === 'string' ?
        work.waiting_on : work.waiting_on.question || work.waiting_on.party || 'A recorded decision'),
      h('button', { class: 'btn primary', type: 'button', onclick: open },
        S.sharedOpen ? 'Refresh project' : 'Continue this project')),
    h('section', { class: 'card' }, h('h2', {}, 'Current decisions'), decisionsList));

  if (snapshot.automatic) {
    const approval = snapshot.automatic;
    const statuses = {
      queued:'The approved task is queued. You can close this page.',
      starting:'The workspace is starting Codex.', dispatched:'Codex is working on Claude’s saved file.',
      submitted:'Codex returned a file. See the check results below.',
      completed:'The file passed its checks. Its receipt is ready.',
      checks_failed:'The submitted file failed its checks. You can assign revised work.',
      blocked:'The workspace could not start this handoff.', uncertain:'A launch was recorded. An automatic retry is disabled.',
      stopped:'This automatic handoff was stopped.'
    };
    page.append(h('section',{class:'card',id:'automatic-handoff',tabindex:'-1'},
      h('h2',{},'Automatic handoff'),h('p',{role:'status'},approval.state==='queued' && approval.reason==='CODEX_CHATGPT_SIGN_IN_REQUIRED'
        ? 'Sign in to the official Codex app with your ChatGPT plan. The workspace will check again under this approval.'
        : statuses[approval.state] || approval.reason || 'Read the current approval status.'),
      // Tally's ruling F4: the Beta 1 refusal reads as its plain line, never as its code.
      ['blocked','stopped','uncertain'].includes(approval.state) && approval.reason &&
        h('p',{},approval.reason === 'BETA1_STARTS_NO_CODEX' ? FRIENDLY.BETA1_STARTS_NO_CODEX : approval.reason),
      h('details',{},h('summary',{},'One-use approval'),h('p',{},'Claude’s saved file to Codex on the signed-in ChatGPT plan.'),
        h('p',{},'Approval ',h('code',{},approval.approvalId)))));
  }
  if (snapshot.accepted) {
    const {path: file, text, receipt} = snapshot.accepted;
    const checked = receipt.decisionSource === 'automatic-checks';
    const download = '/api/shared-project/results/' + encodeURIComponent(receipt.receiptId) + '/';
    page.append(h('section', {class:'card project-result'}, h('h2',{},checked ? 'Checked result' : 'Accepted result'),
      h('h3',{},file), h('pre',{class:'text',tabindex:'0'},text),
      h('p',{},'Receipt ',h('code',{},receipt.receiptId)),
      h('div',{class:'row'},
        h('a',{class:'btn',href:download+'file',download:true},checked ? 'Download checked file' : 'Download accepted file'),
        h('a',{class:'btn',href:download+'receipt',download:true},'Download receipt')),
      h('details',{},h('summary',{},'View receipt'),h('pre',{class:'text',tabindex:'0'},JSON.stringify(receipt,null,2)))));
  }
  if (snapshot.automatic?.state === 'checks_failed' && snapshot.submissions?.length)
    page.append(submittedFile(snapshot));
  const fresh = freshAssignmentForm(snapshot);
  if (fresh) page.append(fresh);
  if (snapshot.previousFailedAssignments?.length)
    page.append(h('details',{class:'card'},h('summary',{},'Earlier failed assignments'),
      snapshot.previousFailedAssignments.map(item=>h('section',{},h('h3',{},item.path),h('p',{},item.assignment),
        h('p',{},'Previous approval ',h('code',{},item.approvalId)),h('pre',{class:'text',tabindex:'0'},item.text),
        h('ul',{},item.checks.results.map(c=>h('li',{},c.label,' — ',c.status)))))));
  if (snapshot.previousResults?.length) {
    page.append(h('details',{class:'card'}, h('summary',{},'Earlier results'),
      snapshot.previousResults.map(item => {
        const download = '/api/shared-project/results/'+encodeURIComponent(item.receiptId)+'/';
        return h('section',{},h('h3',{},item.path),h('p',{},item.assignment),h('div',{class:'row'},
          h('a',{class:'btn',href:download+'file',download:true},'Download earlier file'),
          h('a',{class:'btn',href:download+'receipt',download:true},'Download earlier receipt')));
      })));
  }
  for (const handoff of snapshot.handoffs ?? []) {
    const partner = {S18_TALLY_ACTIVE:'Tally', CODEX_ACTIVE:'Codex'}[handoff.recipient] || 'the assigned partner';
    const stages = {
      relay_emitted:'Relay has queued the handoff. The client notification is still unconfirmed.',
      adapter_received:'The client received the notification. A reply is pending.',
      recipient_acknowledged:'The recipient acknowledged the delivery. A reply is pending.',
      partner_replied:'A linked reply is available. Check its contents against the saved draft.',
      outcome_unknown:'The send outcome is unknown. Refresh reads the existing receipt.',
      receipt_unavailable:'The receipt is unavailable. Reconnect to the existing Relay records, then refresh.',
    };
    const pending = ['relay_emitted','adapter_received','recipient_acknowledged'].includes(handoff.state);
    const title = pending ? 'Waiting on '+partner+' to review the saved draft' :
      handoff.state === 'partner_replied' ? partner+' replied about the saved draft' : 'Draft handoff';
    const fields = [['File',handoff.path],['SHA-256',handoff.sha256],['Relay message',handoff.messageId],
      ['Delivery',handoff.deliveryId],['Client notification',handoff.notification?.at],['Reply',handoff.reply?.messageId]];
    const earlier = handoff.revisionScope === 'earlier';
    page.append(h('section', {class:'card'}, h('h2',{},earlier ? 'Earlier project revision' : title),
      h('p',{},earlier ? (handoff.reply ? partner+' replied to the earlier draft.' : 'This receipt covers the earlier draft.') :
        stages[handoff.state] || 'Waiting for a verifiable receipt.'),
      h('details',{},h('summary',{},'Handoff receipt'),fields.filter(([,value])=>value).map(([label,value])=>
        h('p',{},h('strong',{},label+' '), h('code',{},value))))));
  }
  if (snapshot.stopped || limits.stop === 'stopped')
    page.prepend(h('p', { class: 'banner live', role: 'status' }, 'Stopped. Saved work is available to read.'));
  if (!S.sharedOpen) return page;

  function files(title, entries, emptyText) {
    return h('section', { class: 'card' }, h('h2', {}, title),
      entries.length ? entries.map(entry => h('details', { open: entries.length === 1 },
        h('summary', {}, entry.path), h('pre', { class: 'text', tabindex: '0' }, entry.text))) :
      h('p', { class: 'muted' }, emptyText));
  }
  const preferences = memory.preferences ?? [];
  const notes = [...(memory.project ?? []).map(item => item.content), ...(memory.notes ?? []).map(item => item.body)];
  const handoffControl = sharedHandoffControl(snapshot);
  if (handoffControl) page.append(handoffControl);
  if (snapshot.automatic?.state !== 'checks_failed' && snapshot.continuation && !snapshot.accepted && snapshot.submissions?.length)
    page.append(submittedFile(snapshot));
  page.append(files('Saved files', snapshot.files, 'No saved files are shared with this project.'),
    files('Submitted drafts', snapshot.drafts, 'No draft has been submitted.'),
    h('section', { class: 'card' }, h('h2', {}, 'Checks'),
      requirements.length ? h('ul', { class: 'project-checks' }, requirements.map(item => h('li', {},
        h('strong', {}, item.state === 'done' ? 'Recorded as done. ' : 'Open. '),
        item.check || item.text, item.state === 'done' && item.evidence?.length ?
          h('details', {}, h('summary', {}, 'Recorded evidence'), list(item.evidence)) : null))) :
        h('p', { class: 'muted' }, 'No checks recorded.')),
    h('section', { class: 'card' }, h('h2', {}, 'Team'),
      h('p', {}, 'Writer: ', actor('writer')), h('p', {}, 'Checker: ', actor('reviewer'))),
    h('section', { class: 'card' }, h('h2', {}, 'Shared preferences'),
      preferences.length ? list(preferences.map(item => item.content)) : h('p', { class: 'muted' }, 'No preferences shared across projects.')),
    h('section', { class: 'card' }, h('h2', {}, 'Project notes'),
      notes.length ? list(notes) : h('p', { class: 'muted' }, 'No notes shared within this project.')),
    h('section', { class: 'card' }, h('h2', {}, 'Limits'),
      h('p', {}, limits.charter || 'No project limit is recorded.'),
      h('p', { class: 'muted' }, limits.execution === 'unverified' ? 'Remaining execution allowance is unverified.' : limits.execution),
      h('p', { class: 'muted' }, 'Opening this view only reads the project. Starting a worker or changing accepted files requires separate permission.')));
  return page;
}

// ---------- jobs ----------

function viewJobs() {
  const jobs = S.state?.jobs ?? [];
  if (S.state?.projectWorkspace) return DeveloperUI.home(workspace(), jobs);
  return h('section', { class: 'pad' },
    h('div', { class: 'row between' }, h('h1', { text: 'Jobs' }), h('button', { class: 'btn primary', type: 'button', onclick: startNewJob }, 'New job')),
    jobs.length
      ? h('ul', { class: 'cards' }, jobs.map((j) => h('li', {}, h('button', { class: 'card job-card', type: 'button', onclick: () => go('job', j.id) },
        h('span', { class: 'pill ' + j.status }, STATUS[j.status] ?? j.status),
        h('span', { class: 'goal' }, j.goal + (j.parentId ? '  (part of a larger job)' : '')),
        h('span', { class: 'muted small' }, 'Updated ' + when(j.updatedAt))))))
      : h('div', { class: 'empty card' },
        h('h2', { text: S.state?.demo || S.state?.catalogWitness ? 'Bring your catalog' : 'Start a build and check job' }),
        h('p', {}, S.state?.demo ? 'Import your entries and choose new wording for search and reset. See a second worker check the result and open the finished page.' : 'Choose a builder and checker for your first job.'),
        S.state?.demo ? h('p', { class: 'muted' }, 'Stand-in AIs are ready, so you can try a whole job now at $0.') : h('p', { class: 'muted' }, 'Start by adding your AIs, local or cloud.'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: startNewJob }, 'New job'), h('button', { class: 'btn', type: 'button', onclick: () => go('ais') }, 'Your AIs'))));
}

// ---------- new job ----------

function quoted(texts) {
  const out = [];
  for (const t of texts) for (const m of String(t).matchAll(/"([^"]{2,120})"/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

function freshDraft(catalog = Boolean(S.state?.demo || S.state?.catalogWitness)) {
  const list = conns().filter(ordinaryWorker);
  const pick = (re) => list.find((c) => re.test(c.label))?.id ?? '';
  // In the customer workspace no worker is chosen for the person: each role starts unchosen (beta.9 review, finding 1).
  // The offline demo, which runs only stand-ins, keeps them selected.
  const chooses = Boolean(S.state?.projectWorkspace && !S.state.offlineOnly);
  const builder = chooses ? '' : pick(/^Stand-in builder$/i) || list[0]?.id || '';
  return {
    projectId: catalog ? CATALOG : 'default',
    catalog: { ...starterLabels }, goal: '', criteria: catalog ? [] : ['', ''], auto: {}, maxChars: '', json: false, js: false,
    builder,
    checker: chooses ? '' : (catalog && pick(/checker that goes offline/i)) || pick(/^Stand-in checker$/i) || list[1]?.id || '', backup: chooses ? '' : pick(/backup/i),
    rounds: 2, calls: 12, minutes: DeveloperUI.defaultMinutes(connById(builder), 60), minutesEdited:false, cost: catalog ? '0' : '1.00', notes: {}, saveLessons: false,
    ...(S.state?.catalogWitness ? {
      builder:S.state.catalogWitness.builder, checker:S.state.catalogWitness.checker, backup:'',
      rounds:1, calls:4, minutes:5, cost:'0.10',
    } : {}),
  };
}

function editDraft(j) {
  const spec = j.draftSpec;
  if (spec?.projectId === 'static-project-repair') return DeveloperUI.edit(workspace(), j);
  if (!spec) return toast('Reopen the pending job to load its draft settings.', true);
  const d = freshDraft(spec.projectId === CATALOG);
  const checks = spec.checks ?? [];
  const criteria = [...(spec.criteria ?? [])];
  if (spec.catalog) d.catalog = { ...spec.catalog };
  Object.assign(d, {
    id: j.id, revision: j.revision, projectId: spec.projectId, goal: spec.goal, criteria,
    builder: spec.builder, checker: spec.checker, backup: spec.backups[0] ?? '',
    initialBackups: [...spec.backups], initialAutoContinue: spec.autoContinue,
    auto: Object.fromEntries(quoted(criteria).map((p) => [p, checks.some((c) => c.kind === 'contains' && c.arg === p)])),
    js: checks.some((c) => c.kind === 'js_syntax'), json: checks.some((c) => c.kind === 'json_valid'),
    maxChars: checks.find((c) => c.kind === 'max_chars')?.arg ?? '',
    notes: Object.fromEntries(spec.carryForward.map((id) => [id, true])), saveLessons: spec.saveLessons,
    rounds: spec.caps.maxRepairRounds, calls: spec.caps.maxCalls, minutes: spec.caps.maxMinutes, minutesEdited:true, cost: spec.caps.maxCostUsd,
  });
  S.draft = d;
  go('start');
}

function viewStart() {
  if (!S.draft) {
    const initialProject = S.state?.demo || S.state?.catalogWitness ? CATALOG : 'default';
    S.draft = unsentDrafts.get(initialProject) ?? freshDraft();
    unsentDrafts.delete(initialProject);
  }
  const d = S.draft;
  const catalog = d.projectId === CATALOG;
  const list = conns().filter(ordinaryWorker);
  if (!list.length) {
    return h('section', { class: 'pad narrow' }, h('h1', { text: 'New job' }), h('div', { class: 'card' }, h('p', {}, 'Add at least two AIs first: one to build and one to check. They can be local models on this computer, cloud AIs with your own key, or any chat AI by copy and paste.'), h('button', { class: 'btn primary', type: 'button', onclick: () => go('ais') }, 'Add your AIs')));
  }
  const phrases = quoted(d.criteria);
  const sameAI = d.builder && d.checker && connById(d.builder)?.principalId === connById(d.checker)?.principalId;
  const selected = [d.builder,d.checker,d.backup].map(connById).filter(Boolean);
  const usingClaude = manualClaude(connById(d.builder));
  const mixed = usingClaude && selected.some(c => c.id !== d.builder && c.kind !== 'fake');
  const sel = (key, allowNone) => h('select', { onchange: (e) => { d[key] = e.target.value;
    if (key === 'builder' && !d.minutesEdited && !S.state?.catalogWitness) {
      d.minutes = DeveloperUI.defaultMinutes(connById(d.builder), 60);
    }
    render(); } },
    allowNone ? h('option', { value: '', selected: !d[key] }, 'None') : !d[key] ? h('option', { value: '', selected: true }, 'Choose an AI') : null,
    list.filter(c=>key==='builder' || !manualClaude(c)).map((c) => h('option', { value: c.id, selected: d[key] === c.id }, `${c.label} (${kindWord(c)}, ${c.model})`)));
  return h('section', { class: 'pad narrow' },
    h('h1', { text: d.id ? 'Edit your draft' : catalog ? 'Catalog workbench' : 'New job' }),
    catalog ? h('p', {}, 'Change the empty search message and reset button in a working website. The runner tests search, the empty state, and reset on each version.') : null,
    h('div', { class: 'card form' },
      catalog ? catalogFields(d) : [h('label', { for: 'goal' }, 'What do you want done?'),
      h('textarea', { id: 'goal', rows: 3, placeholder: 'For example: Write the help text for our project search page.', oninput: (e) => { d.goal = e.target.value; } , value: d.goal }),
      
      h('label', {}, 'How will we know it is done?'),
      h('p', { class: 'muted small' }, 'Put exact words in quotes, like "No projects match", and SpiralMesh will check them itself on the exact result.'),
      d.criteria.map((c, i) => h('div', { class: 'row' }, h('input', { type: 'text', value: c, placeholder: i === 0 ? 'Shows "No projects match" when a search finds nothing' : 'Another requirement', oninput: (e) => { d.criteria[i] = e.target.value; }, onchange: () => render() }), h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Remove this requirement', onclick: () => { d.criteria.splice(i, 1); render(); } }, 'Remove'))),
      h('button', { class: 'btn small', type: 'button', onclick: () => { d.criteria.push(''); render(); } }, 'Add a requirement'),
      h('fieldset', {}, h('legend', {}, 'Checks SpiralMesh runs itself'),
        phrases.length ? phrases.map((p) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.auto[p] !== false, onchange: (e) => { d.auto[p] = e.target.checked; } }), ` Includes "${p}"`)) : h('p', { class: 'muted small' }, 'Quote exact words in a requirement to add a check here.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.json, onchange: (e) => { d.json = e.target.checked; } }), ' The result is valid JSON'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.js, onchange: (e) => { d.js = e.target.checked; } }), ' The result is JavaScript that parses (it is never run)'),
        h('label', { class: 'inline' }, 'At most ', h('input', { type: 'number', min: 1, class: 'num', value: d.maxChars, oninput: (e) => { d.maxChars = e.target.value; } }), ' characters'))],
      S.state?.catalogWitness ? h('p', {}, 'Builder: Claude Sonnet 5.5 · Checker: Claude Haiku 5.5') : h('fieldset', {}, h('legend', {}, 'Who works on it'),
        h('label', {}, 'Builder', sel('builder')),
        h('label', {}, 'Checker', sel('checker')),
        h('label', {}, 'If one stops or hits its limit, continue with', sel('backup', true)),
        usingClaude ? h('p',{class:mixed?'warn':'muted small'},DeveloperUI.terminalClient(connById(d.builder)) ? 'Connect your terminal to the builder step after approval. Choose stand-ins for the remaining roles. Terminal model identity is unverified.' : 'Copy and paste with your Claude chat. Choose stand-ins for the remaining roles. The author of pasted work is unverified.') : null,
        sameAI ? h('p', { class: 'warn' }, 'The builder and the checker are the same AI. A builder never checks its own work, so choose a different checker.') : null),
      S.state?.catalogWitness ? null : h('fieldset', {}, h('legend', {}, 'Notes from earlier jobs'),
        h('p', { class: 'muted small' }, 'Nothing from other jobs is shared unless you pick it here. The AIs on this job will see exactly the notes you pick.'),
        (S.state?.notes ?? []).length
          ? (S.state.notes).map((n) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(d.notes[n.id]), onchange: (e) => { d.notes[n.id] = e.target.checked; } }), ` ${n.criterion}: ${n.fix}`))
          : h('p', { class: 'muted small' }, 'No saved notes yet.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.saveLessons, onchange: (e) => { d.saveLessons = e.target.checked; } }), ' Save this job\'s fixed findings as notes for later jobs')),
      S.state?.catalogWitness ? h('p', {}, 'One job · four calls · one repair · five minutes · $0.10 total.') : h('details', {}, h('summary', {}, 'Limits'),
        h('div', { class: 'grid2' },
          h('label', {}, 'Fix rounds before you decide', h('input', { type: 'number', min: 0, max: 5, value: d.rounds, oninput: (e) => { d.rounds = e.target.value; } })),
          h('label', {}, 'Most AI calls', h('input', { type: 'number', min: 1, max: 200, value: d.calls, oninput: (e) => { d.calls = e.target.value; } })),
          h('label', {}, 'Most minutes', h('input', { type: 'number', min: 1, max: 1440, value: d.minutes, oninput: (e) => { d.minutes = e.target.value; d.minutesEdited = true; } })),
          usingClaude ? h('p',{},'API-key budget $0') : h('label', {}, 'Most spending, in dollars', h('input', { type: 'number', min: 0, step: '0.01', value: d.cost, oninput: (e) => { d.cost = e.target.value; } })))),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', disabled: mixed || sameAI || d.importPending || Boolean(d.importError) || !d.builder || !d.checker, onclick: createJob }, 'Review the consent'),
        !catalog ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { d.goal = 'Write the help text for our project search page.'; d.criteria = ['Shows "No projects match" when a search finds nothing', 'Offers "Show all projects" to clear the search']; render(); } }, 'Fill in an example') : null),
      S.state?.demo && !d.id ? h('button', { class: 'text-link', type: 'button', onclick: switchStarter }, catalog ? 'Use the general text workspace instead' : 'Use the catalog workbench') : null));
}

async function createJob() {
  const d = S.draft;
  if (d.submitting || d.importPending || d.importError) return;
  if (d.projectId === CATALOG && (!d.catalog.emptyMessage.trim() || !d.catalog.resetLabel.trim())) {
    return toast('Enter both labels before reviewing the job.', true);
  }
  if (!d.builder || !d.checker) return toast('Choose who builds and who checks first.', true);
  d.submitting = true;
  const criteria = d.criteria.map((c) => c.trim()).filter(Boolean);
  const checks = quoted(criteria).filter((p) => d.auto[p] !== false).map((p, i) => ({ id: 'includes-' + (i + 1), kind: 'contains', arg: p }));
  if (d.json) checks.push({ id: 'json', kind: 'json_valid' });
  if (d.js) checks.push({ id: 'js', kind: 'js_syntax' });
  if (Number(d.maxChars) > 0) checks.push({ id: 'length', kind: 'max_chars', arg: Math.floor(Number(d.maxChars)) });
  const carryForward = Object.entries(d.notes ?? {}).filter(([, on]) => on).map(([id]) => id);
  const sameBackup = d.initialBackups && (d.initialBackups[0] ?? '') === d.backup;
  const body = { projectId: d.projectId, ...(d.projectId === CATALOG ? { catalog: d.catalog } : { goal: d.goal, criteria, checks }), builder: d.builder, checker: d.checker, backups: sameBackup ? d.initialBackups : d.backup ? [d.backup] : [], autoContinue: sameBackup ? d.initialAutoContinue : Boolean(d.backup), carryForward, saveLessons: d.saveLessons === true, caps: { maxRepairRounds: Number(d.rounds), maxCalls: Number(d.calls), maxMinutes: Number(d.minutes), maxCostUsd: Number(d.cost) } };
  if (manualClaude(connById(body.builder))) body.caps.maxCostUsd=0;
  if (d.id) body.expectedRevision = d.revision;
  try {
    const path = d.id ? '/api/jobs/' + encodeURIComponent(d.id) + '/revise-draft' : '/api/jobs';
    const r = await api('POST', path, body);
    S.draft = null;
    go('job', r.job.id);
  } catch (err) {
    toast(err.message, true);
    if (err.code === 'STALE_REVISION' && d.id) go('job', d.id);
  } finally {
    d.submitting = false;
  }
}

// ---------- one job ----------

function viewJob() {
  const j = S.job;
  if (!j) return h('p', { class: 'pad muted' }, 'Loading the job…');
  const open = j.decisions.filter((d) => d.status === 'open');
  const s = j.summary;
  const developer = j.projectId === 'static-project-repair';
  if (S.state?.recordView) {
    const jobRoute = '/api/jobs/' + encodeURIComponent(j.id);
    return h('section',{class:'pad'},
      h('h1',{class:'goal-title'},j.goal),
      h('p',{class:'card',role:'note'},S.state.recordView.reviewNote),
      DeveloperUI.result(workspace(),j), DeveloperUI.limits(workspace(),j),
      h('div',{class:'actions'},
        h('a',{class:'btn',href:jobRoute+'/receipt',download:true},'Download the original receipt'),
        h('a',{class:'btn',href:jobRoute+'/checkpoint',download:true},'Download checkpoint')),
      h('details',{class:'card'},h('summary',{},'Versions, reviews and work history'),versionsCard(j),timelineCard(j)));
  }
  const project = developer || j.projectId === CATALOG;
  const progress = h('div', { class: 'five', 'aria-live': 'polite' },
    q5('What is happening', s.happening), q5('Who acts next', s.nextOwner), q5('What changed', s.changed), q5('What is checked', s.checked), q5('Does anything need you', s.needsYou ?? 'No'));
  return h('section', { class: 'pad' },
    h('div', { class: 'row between wrap' },
      h('div', {}, h('p', { class: 'muted small' }, j.parentId ? 'Part of a larger job' : 'Job ' + j.id), h('h1', { class: 'goal-title' }, j.goal)),
      h('span', { class: 'pill big ' + j.status }, STATUS[j.status] ?? j.status)),
    project ? h('p', { class: 'next-owner', 'aria-live': 'polite' }, h('strong', {}, 'Who acts next · '), s.nextOwner) : progress,
    developer ? DeveloperUI.result(workspace(), j) : project && j.candidates.length ? resultCard(j) : null,
    actionBar(j),
    j.status === 'draft' ? consentCard(j) : null,
    open.map((d) => decisionCard(j, d)),
    j.status === 'paused' ? pausedCard(j) : null,
    S.continueOpen ? continuePanel(j) : null,
    DeveloperUI.connectorPanel(workspace(), j),
    manualBox(j),
    !project ? resultCard(j) : null,
    developer ? h('details', { class:'card' }, h('summary', {}, 'Versions, reviews and work history'), versionsCard(j), timelineCard(j)) : [versionsCard(j), timelineCard(j)],
    project ? h('details', { class: 'card' }, h('summary', {}, 'Job status details'), progress) : null,
    developer ? DeveloperUI.limits(workspace(), j) : moneyCard(j),
    carriedCard(j),
    j.brakes.length ? brakeCard(j) : null);
}

function q5(title, text) { return h('div', { class: 'q' }, h('span', { class: 'q-t' }, title), h('span', { class: 'q-a' }, text)); }

function actionBar(j) {
  const closed = ['complete', 'accepted_with_exception', 'unresolved'].includes(j.status);
  // On a connector card the Continue in Codex panel's three buttons are the only hand-offs, and each names the step it acts
  // on (design 6.3): Continue with another AI is not offered there. Stop, the receipt and the checkpoint stay.
  const handOff = !DeveloperUI.isConnectorJob(j);
  return h('div', { class: 'actions' },
    !closed && j.status !== 'stopped' ? h('button', { class: 'btn danger', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/stop`, { reason: 'stopped by the person' }), 'Stopped. Nothing new will start.') }, 'Stop this job') : null,
    j.status === 'stopped' ? h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/resume`, { expectedRevision: j.revision }), j.cloudRoute ? 'Reopened the same job. Nothing is sent until you start the next permitted attempt.' : 'Resumed the same job.') }, j.cloudRoute ? 'Resume saved work' : 'Resume') : null,
    handOff && !closed && j.status !== 'draft' && j.status !== 'stopped' ? h('button', { class: 'btn', type: 'button', onclick: () => { S.continueOpen = !S.continueOpen; render(); } }, 'Continue with another AI') : null,
    j.status === 'paused' ? h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/retry`, { expectedRevision: j.revision }), 'Trying again.') }, j.cloudRoute ? 'Start the next permitted attempt' : 'Retry') : null,
    h('a', { class: 'btn ghost', href: `/api/jobs/${encodeURIComponent(j.id)}/receipt`, download: `spiralmesh-receipt-${j.id}.json` }, 'Download the receipt'),
    h('button', { class: 'btn ghost', type: 'button', onclick: copyCheckpoint }, 'Copy a checkpoint'));
}

async function copyCheckpoint() {
  try {
    const cp = await api('GET', `/api/jobs/${S.job.id}/checkpoint`);
    await navigator.clipboard.writeText(JSON.stringify(cp));
    toast('Checkpoint copied. Keep it somewhere else: it lets you prove later that a receipt was not cut short.');
  } catch (e) { toast(e.message || 'Copy was blocked here.', true); }
}

function consentCard(j) {
  function line(l) {
    const i=l.indexOf(': ');
    return i>0 && i<16 ? h('p',{},h('b',{},l.slice(0,i+1)),' '+l.slice(i+2)) : h('p',{},l);
  }
  const source=DeveloperUI.isSourceJob(j);
  const claude=j.recoveryTrial?.primaryProvider==='anthropic_subscription';
  // A card from an earlier release whose first AI is Codex on a ChatGPT plan cannot start: the page says why and offers no
  // Agree and start (the server refuses it too, CODEX_ROUTE_REMOVED). That is every recovery card whose first AI is not Claude
  // Code: the earliest name no provider, since Codex was the only first AI then.
  // A connector card is carved out of that refusal (src/connector-protocol.js managedCodexCard): its Codex is the person's own
  // app, which SPIRALMESH never starts. Codex first takes plain consent, Agree, and the job then waits for Codex; Claude Code
  // first keeps Agree and start.
  const connector=j.recoveryTrial?.policy==='rc-connector-v1';
  const codexCard=Boolean(j.recoveryTrial) && !connector && !claude;
  const codexFirst=connector && j.recoveryTrial.firstLane!=='claude_code';
  const startsNative=['rc-native-local-v1','rc-native-cloud-v1'].includes(j.recoveryTrial?.policy) || (connector && !codexFirst);
  // A Claude Code card made with the sign-in choice asks for the choice (the remembered pick, or none) and the billing
  // acknowledgment, unticked; a card made before it keeps its usage-credits box.
  const choiceCard=DeveloperUI.claudeChoiceCard(j.recoveryTrial);
  const subscriptionCheck=claude && !choiceCard ? h('input',{type:'checkbox',id:'subscription-only'}) : null;
  const signIn=choiceCard ? DeveloperUI.claudeSignInFields(workspace(),{pick:S.state?.claudeSignIn ?? null,id:'consent-sign-in',acknowledge:true,
    local:!claudeKeyCard(j.recoveryTrial),onPick:choice=>DeveloperUI.rememberPick(workspace(),choice)}) : null;
  return h('div', { class: 'card consent' },
    h('h2', { text: 'Read this, then agree' }),
    codexCard ? h('p',{class:'warn',id:'codex-card-removed'},DeveloperUI.removedCodexCard):null,
    h('div', { class: 'consent-box' }, j.card.lines.map(l=>source && /^Project revision \d+:/.test(l) ?
      [h('p',{},'Selected workers receive the project copy. Writable files · '+j.project.editableFiles.join(', ')),
        h('details',{},h('summary',{},'Shared file list and revision fingerprint'),line(l))]:line(l))),
    subscriptionCheck ? h('label',{class:'check'},subscriptionCheck,' I verified that paid usage credits are off in ',h('a',{href:'https://claude.ai/settings/usage',target:'_blank',rel:'noopener noreferrer'},'my Claude account'),'.') : null,
    signIn ? signIn.node : null,
    codexFirst ? h('p',{class:'needs-action',id:'codex-first-consent'},'Codex needs your action: after you agree, this page shows the sentence to type into Codex in your own app. Codex signs in itself.') : null,
    h('div', { class: 'row' },
      codexCard ? null : h('button', { class: 'btn primary', type: 'button', id: 'agree-card', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/consent`, { cardDigest: j.card.digest, expectedRevision: j.revision, ...(startsNative ? {startNative:true,...(signIn?DeveloperUI.claudeStartBody(signIn):claude?{subscriptionOnlyConfirmed:subscriptionCheck.checked}:{})} : {}) }), codexFirst ? 'Approved. '+DeveloperUI.texts.CONTINUE_IN_CODEX+' The sentence to type into Codex is on this page.' : 'Started. You do not need to carry anything between the AIs.').then((r) => { if (r) S.draft = null; }) }, codexFirst ? 'Agree' : 'Agree and start'),
      j.draftSpec ? h('button', { class: 'btn ghost', type: 'button', onclick: () => editDraft(j) }, 'Change something') : null),
    source?h('details',{class:'small'},h('summary',{},'Consent fingerprint'),h('code',{},j.card.digest)):
      h('p', { class: 'muted small' }, 'Card fingerprint ' + short(j.card.digest) + '. Agreeing records this exact card.'));
}

const OPTION = {
  accept_with_exception: 'Accept it anyway (recorded as an exception; the failed checks stay failed)',
  one_more_round: 'Allow one more fix round', keep_unresolved: 'Close it as unresolved, keeping both positions',
  renew: 'Renew the same consent', stop: 'Stop the job', raise: 'Raise the limit as shown', allow: 'Allow this AI on the job',
  cancel: 'Cancel', continue: 'Continue', trust_new_model: 'Trust the new model', keep_requirement: 'Keep the current requirement',
};

function decisionCard(j, d) {
  const change = d.exactChange ? Object.entries(d.exactChange).map(([k, v]) => h('li', {}, h('b', {}, k + ': '), typeof v === 'object' && v && 'from' in v ? `${fmt(v.from)} → ${fmt(v.to)}` : fmt(v))) : [];
  return h('div', { class: 'card decision' },
    h('h2', { text: 'One decision for you' }),
    h('p', {}, d.question),
    d.positions ? h('div', { class: 'positions' }, d.positions.map((p) => h('div', { class: 'position' }, h('h3', {}, p.who), h('p', { class: 'muted small' }, p.stance), h('pre', { class: 'text' }, p.text)))) : null,
    d.alternateRequests?.length ? changeRequirementPanel(j,d) : null,
    change.length ? h('div', {}, h('p', { class: 'muted small' }, 'Exactly what changes:'), h('ul', { class: 'change' }, change)) : null,
    d.kind === 'consent' ? consentCard({ ...j, status: 'draft' }) : h('div', { class: 'row wrap' }, (d.options ?? []).map((o) => h('button', { class: 'btn ' + (o === 'stop' ? 'danger' : o === (d.options ?? [])[0] ? 'primary' : ''), type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/decide`, { decisionId: d.id, choice: o, expectedRevision: j.revision }), 'Recorded your decision.') }, OPTION[o] ?? o))));
}

function changeRequirementPanel(job,decision) {
  const endpoint = '/api/jobs/' + encodeURIComponent(job.id);
  const fields = {decisionId:decision.id,expectedRevision:job.revision};
  const preview = (request,approvedCheck) => act(()=>api('POST',endpoint+'/requirement-card',{...fields,request,...(approvedCheck?{approvedCheck}:{})}),
    'Read the changed requirement before approving.');
  function choose(request,box) {
    if (!job.project?.acceptance) return preview(request);
    box.replaceChildren('Reading the check…');
    api('POST',endpoint+'/requirement-check-preview',{request}).then(check=>{
      box.replaceChildren(h('p',{},request),h('p',{},'Isolated project checks'),h('ul',{},DeveloperUI.commandLines(check.command).map(command=>h('li',{},h('code',{},command)))),
        h('button',{class:'btn',type:'button',onclick:()=>preview(check.request,check)},'Run this baseline and review the changed terms'));
    }).catch(err=>box.replaceChildren(err.message));
  }
  const commandBox=h('div',{'aria-live':'polite'});
  if (decision.requirementCard) {
    const card = decision.requirementCard;
    return h('section',{class:'consent-box'},h('h3',{},'Review the changed requirement'),
      card.lines.map(line=>h('p',{},line)),
      h('button',{class:'btn primary',type:'button',onclick:()=>act(
        ()=>api('POST',endpoint+'/decide',{...fields,choice:'change_requirement',cardDigest:card.digest}),
        'Approved the new requirement on this job.')},'Approve changed requirement and recheck'),
      h('button',{class:'btn',type:'button',onclick:()=>choose(card.request,commandBox)},'Refresh changed terms'),commandBox);
  }
  const select = h('select',{},decision.alternateRequests.map(request=>h('option',{value:request},request)));
  return h('section',{},h('label',{},'Alternative requirement',select),
    h('button',{class:'btn',type:'button',onclick:()=>choose(select.value,commandBox)},'Change requirement'),commandBox);
}

function fmt(v) {
  if (v === null || v === undefined) return 'none';
  if (Array.isArray(v)) return v.map((x) => connById(x)?.label ?? x).join(', ');
  if (typeof v === 'object') return v.label ? `${v.label} (${v.kind}, ${v.model}${v.local ? ', local' : ''})` : JSON.stringify(v);
  return String(v);
}

// Why a connector job holds, as the engine recorded it, and whether Retry can lead anywhere (review finding 23): at the end
// of the card's Codex steps, or when Codex reported a model from the reviewer's company, Retry keeps the hold. At the end of the
// Codex steps on a card whose OpenAI API is the alternate, the paused card offers the Continue in Codex panel's button Let the
// API backup continue instead, naming the hold it acts on, and Stop (the lead rule of 2026-12-05).
function connectorHold(j) {
  if (!DeveloperUI.isConnectorJob(j)) return [];
  const detail = typeof j.blocked?.detail === 'string' && j.blocked.detail ? h('p', { id: 'paused-detail' }, j.blocked.detail) : null;
  if (j.blocked?.reason === 'connector_step_limit' && j.recoveryTrial?.apiAlternate) {
    const from = j.next?.action === 'fix' ? 'from the version under repair' : 'from the saved files';
    return [detail,
      h('p', { id: 'paused-api-choice' }, 'Retry keeps this hold. If you press Let the API backup continue instead, OpenAI gpt-6.2-sol on your key ' +
        'continues ' + from + '.'),
      h('div', { class: 'row wrap', id: 'paused-api-row' },
        h('button', { class: 'btn primary', type: 'button', id: 'paused-api-instead', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/connector/stop`,
          { attemptId: j.blocked.attemptId, then: 'api' }), 'Recorded. OpenAI gpt-6.2-sol on your key continues ' + from + '.') }, 'Let the API backup continue instead'),
        h('button', { class: 'btn danger', type: 'button', id: 'paused-stop', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/stop`,
          { reason: 'stopped by the person' }), 'Stopped. Nothing new will start.') }, 'Stop this job'))];
  }
  const onlyStop = j.blocked?.reason === 'connector_step_limit' || (j.blocked?.reason === 'no_independent_reviewer' && detail)
    ? h('p', { id: 'paused-only-stop' }, 'Retry keeps this hold. You can only stop the job; its saved work and its record are kept.') : null;
  return [detail, onlyStop];
}

function pausedCard(j) {
  // On a connector card the Continue in Codex panel's buttons are the only hand-offs (design 6.3).
  const handOff = !DeveloperUI.isConnectorJob(j);
  const sug = handOff && j.blocked?.suggestion ? connById(j.blocked.suggestion) : null;
  return h('div', { class: 'card paused' },
    h('h2', { text: 'Paused' }),
    h('p', {}, j.summary.happening + ' The job, its result so far and its record are kept.'),
    ...connectorHold(j),
    j.recoveryRequests?.length ? changeRequirementPanel(j,{alternateRequests:j.recoveryRequests}) : null,
    h('div', { class: 'row wrap' },
      sug ? h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/continue`, { role: j.blocked.role ?? 'checker', connectionId: sug.id, expectedRevision: j.revision }), `Continuing with ${sug.label}.`) }, sug.qualifiedProjectBuilder?'Continue on this PC':`Continue with ${sug.label}`) : null,
      handOff ? h('button', { class: 'btn', type: 'button', onclick: () => { S.continueOpen = true; render(); } }, 'Choose another AI') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/retry`, { expectedRevision: j.revision }), 'Trying again.') }, 'Retry the same AI')));
}

function continuePanel(j) {
  const st = { role: j.blocked?.role ?? j.next?.role ?? 'checker', to: '' };
  const roleSel = h('select', { onchange: (e) => { st.role = e.target.value; showWorkers(); } }, ['builder', 'checker'].map((r) => h('option', { value: r, selected: st.role === r }, r === 'builder' ? 'Builder' : 'Checker')));
  const aiSel = h('select', { onchange: (e) => { st.to = e.target.value; } });
  function showWorkers() {
    const manualJob = j.allowedConnections.some(manualClaude);
    const eligible = conns().filter(c => {
      // SPIRALMESH no longer connects a ChatGPT plan, so a plan connection from an earlier release is never offered.
      if (c.kind==='chatgpt_plan') return false;
      // Nor a connection to Codex or Claude Code in the person's own app: only the connector card that names it takes it.
      if (DeveloperUI.connectorClientOf(c)) return false;
      if (manualClaude(c)) return st.role==='builder';
      if (j.project?.acceptance) return c.capabilities?.includes(st.role==='checker'?'review':'build') &&
        (c.kind!=='ollama' || c.qualifiedProjectBuilder && st.role==='builder' ||
          DeveloperUI.isSourceJob(j) && c.qualifiedProjectReviewer && st.role==='checker');
      return manualJob ? c.kind==='fake' : true;
    });
    st.to='';
    aiSel.replaceChildren(h('option', {value:''}, 'Choose an AI'), ...eligible.map(c => h('option', {value:c.id}, `${c.label} (${kindWord(c)}, ${c.model})`)));
  }
  showWorkers();
  return h('div', { class: 'card' },
    h('h2', { text: 'Continue with another AI' }),
    h('p', { class: 'muted' }, 'The same job continues. The new AI gets the goal, the exact current version, the findings, your decisions, what already failed, the limits left and the next step, and must confirm the exact packet before its work counts. The AI it replaces is cut off: anything it sends later is kept as late and not used.'),
    h('div', { class: 'row wrap' }, h('label', {}, 'Role ', roleSel), h('label', {}, 'AI ', aiSel),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (!st.to) return toast('Choose an AI first.', true);
        const r = await act(() => api('POST', `/api/jobs/${j.id}/continue`, { role: st.role, connectionId: st.to, expectedRevision: j.revision }));
        if (r) toast(r.status === 'needs_decision' ? 'One question first: that AI is not in this job\'s consent yet.' : 'Handed over. Same job.');
        S.continueOpen = false;
        render();
      } }, 'Continue')));
}

const nativeStarts = new Map();
function nativeControls(job, attempt, client) {
  const claude=job.recoveryTrial?.primaryProvider==='anthropic_subscription';
  if (!job.recoveryTrial || client!==(claude?'claude':'codex') || !DeveloperUI.isSourceJob(job) || job.status!=='running' || attempt.state!=='sent') return null;
  // A card whose first AI is Codex on a ChatGPT plan offers no Start: SPIRALMESH no longer starts Codex.
  // A connector card's Codex is the person's own app: it has no Start here and is not the removed route.
  if (!claude) return job.recoveryTrial.policy==='rc-connector-v1' ? null : h('section',{id:'native-recovery-controls'},h('p',{class:'warn',id:'codex-card-removed'},DeveloperUI.removedCodexCard));
  const key=job.id+'/'+attempt.id;
  const controlledInterruption=job.recoveryTrial.controlledInterruption ?? true;
  // The second native attempt on a Claude Code repair card is Claude Code's own repair (src/jobs.js nativeRepairPolicy).
  const repair=claude && attempt.action==='fix' && job.recoveryTrial.maxNativeAttempts===2;
  // A repair with no version follows a Claude Code turn that left the files unchanged: it starts from them (src/jobs.js #packet).
  const unchanged=repair && !job.current;
  // The cloud card recovers with API workers; it can start only when both are configured (Recovery ready).
  const cloud=job.recoveryTrial.policy==='rc-native-cloud-v1';
  // A connector card with Claude Code first recovers through its approved Codex or API worker: it can start when the keys
  // the card needs are held (view.connectorRoute.recoveryReady), never on the local backup.
  const connector=job.recoveryTrial.policy==='rc-connector-v1';
  const codexBackup=connector && job.recoveryTrial.backupLane==='codex';
  const local=cloud ? (job.cloudRoute?.recoveryReady===true || null) : connector ? (job.connectorRoute?.recoveryReady===true || null) :
    job.allowedConnections.find(c=>c.qualifiedProjectBuilder && c.kind==='ollama');
  const pending=nativeStarts.get(key);
  // Every Start on a card made with the sign-in choice asks again for the choice and the billing acknowledgment, unticked; a
  // card made before it keeps its usage-credits box.
  const choiceCard=DeveloperUI.claudeChoiceCard(job.recoveryTrial);
  const subscriptionCheck=claude && !choiceCard?h('input',{type:'checkbox'}):null;
  const signIn=choiceCard?DeveloperUI.claudeSignInFields(workspace(),{pick:S.state?.claudeSignIn ?? null,id:'start-sign-in',acknowledge:true,local:!claudeKeyCard(job.recoveryTrial),
    onPick:choice=>DeveloperUI.rememberPick(workspace(),choice)}):null;
  const start=h('button',{class:'btn primary',type:'button',id:'start-native-recovery',disabled:Boolean(pending)||!local,
    onclick:async()=>{
      if(nativeStarts.has(key)) return;
      nativeStarts.set(key,'requesting'); start.disabled=true;
      try {
        const result=await api('POST','/api/jobs/'+encodeURIComponent(job.id)+'/native-recovery',
          {controlledInterruption,expectedRevision:job.revision,attemptId:attempt.id,...(signIn?DeveloperUI.claudeStartBody(signIn):claude?{subscriptionOnlyConfirmed:subscriptionCheck.checked}:{})});
        if(result?.started===true && result.attemptId===attempt.id) {
          nativeStarts.set(key,'started');
          toast('The native controller accepted this attempt. Saved edits and handoff will appear in this job.');
        } else { nativeStarts.delete(key); toast('The controller did not confirm a start. Check the job status.',true); }
      } catch(err) { nativeStarts.delete(key); toast(err.message,true); }
      await refresh(true);
    }},pending==='started'?'Native start accepted':pending?'Requesting native start…':controlledInterruption?'Start controlled interruption trial':repair?'Start the repair':'Start native builder');
  return h('section',{id:'native-recovery-controls'},h('h3',{},repair?'Repair attempt':cloud?'Claude Code builds first; cloud recovery continues if it stops':
      connector?(codexBackup?'Claude Code builds first; Codex continues if it stops (needs your action)':'Claude Code builds first; OpenAI gpt-6.2-sol continues if it stops'):
      'Claude Code builds first; the local backup continues if it stops'),
    subscriptionCheck?h('label',{class:'check'},subscriptionCheck,' Paid usage credits are off in my Claude account.'):null,
    signIn?signIn.node:null,
    h('p',{},controlledInterruption?'The controller deliberately interrupts the primary after a saved edit to test recovery.':
      repair?'Claude Code gets its current version with the failing check output or the independent reviewer\'s findings and makes one repair. The protected checks run again, and a changed version that passes them goes back to the independent review. If Claude Code ends without saving a change, the job holds for you. You can instead give this repair to the local backup with Continue with another AI.':
      cloud?'Claude Code can finish the change normally. If it ends unfinished, the controller retires its write access and OpenAI gpt-6.2-sol continues from its saved files; Anthropic claude-opus-5-5 reviews every version.':
      connector?'Claude Code can finish the change normally. If it ends unfinished, the controller retires its write access and '+(codexBackup?
        'Codex in your own app continues from its saved files, which needs your action: this page then shows the sentence to type into Codex.':
        'OpenAI gpt-6.2-sol continues from its saved files.')+' Anthropic claude-opus-5-5 reviews every version.':
      'The primary can finish the change normally. If its turn is interrupted, the controller checks for saved work before handing it to the local backup.'),
    unchanged?h('p',{id:'native-no-change'},'Claude Code read the task and ended its previous turn with the files unchanged, so no version exists yet. This repair starts from the unchanged files and their protected-check results.'):null,
    h('p',{},'Stop this job halts the job and its handoff.'),
    !local?h('p',{class:'warn',id:'native-not-ready'},cloud?'Recovery is not ready: connect the approved OpenAI replacement and Anthropic reviewer with your own keys.':
      connector?DeveloperUI.texts.connectAisTexts.connectorKeysNotReady:'This job needs an approved, qualified local backup for the native trial.'):null,start);
}
function terminalBox(job, attempt, client) {
  return h('section',{class:'card',id:'terminal-step'},nativeControls(job,attempt,client));
}

function manualBox(j) {
  const waiting = j.attempts.find((a) => a.state === 'sent' && connById(a.connectionId)?.kind === 'manual');
  if (!waiting) return null;
  const conn = connById(waiting.connectionId);
  const client = DeveloperUI.terminalClient(conn);
  // A step for Codex or Claude Code in the person's own app takes only files saved through the connector: never a pasted
  // reply or the terminal box. The Continue in Codex panel (DeveloperUI.connectorPanel, above) is its place.
  if (DeveloperUI.connectorClientOf(conn) || waiting.lane === 'connector') return null;
  // The Start box of Claude Code started by SPIRALMESH, on a recovery card, while this app can start it.
  if (client && j.recoveryTrial && S.state?.nativeStartAvailable) return terminalBox(j,waiting,client);
  // No other step on a connector card takes a pasted reply either: the engine refuses one on every recovery card.
  if (DeveloperUI.isConnectorJob(j)) return null;
  const ta = h('textarea', { rows: 6, placeholder: 'Paste the AI\'s whole reply here', oninput: (e) => { S.pasteText = e.target.value; }, value: S.pasteText });
  return h('div', { class: 'card' },
    h('h2', { text: `Waiting for a pasted reply from ${waiting.connectionLabel}` }),
    h('p', { class: 'muted' }, 'Copy the prompt into that AI, then paste its whole reply here. The reply must echo this step\'s code, so a reply meant for another step or job is refused.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: async () => { try { const p = await api('GET', `/api/jobs/${j.id}/attempts/${waiting.id}/prompt`); await navigator.clipboard.writeText(p.text); toast('Prompt copied.'); } catch (e) { toast(e.message || 'Copy was blocked here.', true); } } }, 'Copy the prompt')),
    ta,
    h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/paste`, { attemptId: waiting.id, text: S.pasteText }), 'Reply received.').then(() => { S.pasteText = ''; }) }, 'Use this reply'));
}

function resultCard(j) {
  const cur = j.candidates.at(-1);
  if (!cur) return h('div', { class: 'card' }, h('h2', { text: 'Result' }), h('p', { class: 'muted' }, j.status === 'draft' ? 'Nothing runs until you agree.' : 'No version yet.'));
  const accepted = j.acceptance && j.acceptance.candidateHash === cur.hash;
  if (j.projectId === CATALOG) {
    const run = j.checkRuns.find((r) => r.candidateHash === cur.hash && r.execution);
    const base = '/api/jobs/' + encodeURIComponent(j.id) + '/artifacts/' + encodeURIComponent(cur.version) + '/';
    const passed = accepted && !j.acceptance.exception && run?.status === 'passed';
    return h('section', { class: 'card project-result', 'aria-label': 'Catalog result' },
      h('h2', {}, 'Catalog · Version ' + cur.version),
      h('p', {}, passed ? 'This website passed its catalog checks and an independent worker review.' :
        accepted && j.acceptance.exception ? 'Accepted with an exception. The recorded checks are listed below.' : 'This version is available for inspection while the job is reviewed.'),
      run && Number.isInteger(cur.version) ? h('div', { class: 'row wrap' },
        h('a', { class: 'btn primary', href: base + 'preview', target: '_blank', rel: 'noopener noreferrer' }, 'Open catalog preview'),
        h('a', { class: 'btn', href: base + 'download', download: 'catalog-v' + cur.version + '.zip' }, 'Download website (.zip)')) : null);
  }
  return h('div', { class: 'card result' },
    h('div', { class: 'row between wrap' }, h('h2', {}, `Result: version ${cur.version}`), h('span', { class: 'muted small' }, `by ${cur.authorLabel} · fingerprint ${short(cur.hash)}`)),
    accepted ? h('p', { class: j.acceptance.exception ? 'warn' : 'ok' }, j.acceptance.exception ? 'You accepted this version as an exception. Its failed checks stay failed.' : `Accepted: SpiralMesh's own checks passed on this exact version, and ${j.acceptance.reviewerLabel}, which did not write it, passed it.`) : null,
    h('pre', { class: 'text' }, cur.content),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(cur.content); toast('Copied.'); } catch { toast('Copy was blocked here.', true); } } }, 'Copy'),
      j.status !== 'draft' ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => { S.editOpen = !S.editOpen; S.editText = cur.content; render(); } }, 'Edit it myself') : null),
    S.editOpen ? h('div', { class: 'edit' },
      h('p', { class: 'muted small' }, 'Your edit becomes a new version. It needs a fresh independent check; earlier passes stay in the record as history.'),
      h('textarea', { rows: 10, value: S.editText, oninput: (e) => { S.editText = e.target.value; } }),
      h('button', { class: 'btn primary', type: 'button', onclick: () => act(() => api('POST', `/api/jobs/${j.id}/edit`, { content: S.editText, expectedRevision: j.revision }), 'Saved as a new version.').then(() => { S.editOpen = false; }) }, 'Save as a new version')) : null);
}

function versionsCard(j) {
  if (!j.candidates.length) return null;
  return h('div', { class: 'card' },
    h('h2', { text: 'Versions and checks' }),
    h('p', { class: 'muted small' }, 'Automatic checks are measured by SpiralMesh on the exact bytes. Reviews are statements by an AI that did not write that version.'),
    [...j.candidates].reverse().map((c) => {
      const run = [...j.checkRuns].reverse().find((r) => r.candidateHash === c.hash);
      const reviews = j.reviews.filter((r) => r.candidateHash === c.hash);
      const findings = j.findings.filter((f) => f.candidateHash === c.hash);
      return h('details', { class: 'version', open: c === j.candidates.at(-1) },
        h('summary', {}, `Version ${c.version} by ${c.authorLabel}`, h('span', { class: 'muted small' }, ` · ${short(c.hash)} · ${when(c.createdAt)}`), run ? h('span', { class: 'pill tiny ' + run.status }, 'checks ' + run.status) : null, reviews.map((r) => h('span', { class: 'pill tiny ' + (r.verdict === 'pass' ? 'complete' : 'needs_decision') }, `${r.reviewerLabel}: ${r.verdict}`))),
        run?.execution ? h('div', { class: 'project-checks' },
          h('p', {}, 'Local test process · Exit code ' + (run.execution.exitCode ?? 'unavailable')),
          h('ul', { class: 'checks' }, run.results.map((r) => h('li', { class: r.status },
            h('strong', {}, r.status + ' · ' + r.label),
            h('span', { class: 'check-output' }, 'Expected: ' + fmtCheck(r.expected) + ' · Observed: ' + fmtCheck(r.actual))))),
          h('details', {}, h('summary', {}, 'Process output'),
            h('pre', { class: 'text' }, [fmtCheck(run.execution.invocation), run.execution.stdout, run.execution.stderr].filter(Boolean).join('\n'))))
          : run && run.results.length ? h('ul', { class: 'checks' }, run.results.map((r) => h('li', { class: r.status }, `${r.status === 'passed' ? 'Passed' : r.status === 'failed' ? 'Failed' : 'Could not run'}: ${r.label} (${r.detail})`))) : h('p', { class: 'muted small' }, 'No automatic checks on this job.'),
        findings.length ? h('div', {}, h('h3', {}, 'Findings'), h('p', { class: 'muted small' }, 'A reviewer finding is an assessment: SPIRALMESH checks that its cited lines exist in the submitted files, not that its claim is true. Automatic check findings are measured.'), findings.map((f) => h('div', { class: 'finding ' + f.status }, h('p', {}, h('b', {}, f.criterion), ` (${f.severity}, ${f.status}${f.resolvedBy ? ' in version ' + f.resolvedBy : ''}) · ${f.byLabel}`), h('p', { class: 'small' }, f.evidence), h('p', { class: 'small fix' }, 'Proposed fix: ' + f.proposedFix)))) : null);
    }));
}

function fmtCheck(value) {
  if (value === undefined) return 'unavailable';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function chip(label, on, bad) { return h('span', { class: 'step ' + (bad ? 'bad' : on ? 'on' : 'off') }, (bad ? '✕ ' : on ? '✓ ' : '· ') + label); }

const STATE_NOTE = {
  late: 'Late: kept as evidence, not used', fenced: 'Replaced while working; reply will not be used', uncertain: 'No answer; cost held at the worst case',
  failed: 'Failed', unacknowledged: 'Did not confirm the packet; not used', invalid_output: 'Reply not in the agreed form; not used',
  held_model_changed: 'A different model answered; held for you', refused_output: 'Refused', sent: 'Working',
  queued: 'Waiting to send', not_dispatched: 'Never sent (stopped, replaced or no longer covered first); nothing was charged',
};

function timelineCard(j) {
  if (!j.attempts.length && !j.handoffs.length) return null;
  return h('div', { class: 'card' },
    h('h2', { text: 'What happened' }),
    j.handoffs.length ? h('div', {}, h('h3', {}, 'Handoffs'), j.handoffs.map((x) => h('div', { class: 'handoff' },
      h('p', {}, h('b', {}, `${x.role === 'builder' ? 'Builder' : 'Checker'}: ${x.fromLabel} → ${x.toLabel}`), h('span', { class: 'muted small' }, ` · ${x.reason} · authority ${x.authority}`)),
      h('div', { class: 'steps' }, chip('Sent', x.states.sent), chip('Acknowledged', x.states.acknowledged, x.failedAt && !x.states.acknowledged), chip('Executed', x.states.executed), chip('Checked', x.states.checked), chip('Accepted', x.states.accepted))))) : null,
    h('h3', {}, 'Steps'),
    h('ol', { class: 'timeline' }, j.attempts.map((a) => {
      const made = j.candidates.find((c) => c.attemptId === a.id);
      const checked = made ? j.reviews.some((r) => r.candidateHash === made.hash) : false;
      const accepted = made ? j.acceptance?.candidateHash === made.hash : false;
      const bad = ['late', 'fenced', 'uncertain', 'failed', 'unacknowledged', 'invalid_output', 'held_model_changed', 'refused_output'].includes(a.state);
      // A native client's own use (Claude Code) is billed to its sign-in and never measured here, not $0.
      const cost=a.terminalClient?'usage tracked by terminal provider':
        a.costState==='no_charge'?'no charge':a.costState==='terminal_usage_unobserved'?'billed to its own sign-in, not measured':
        a.actualMicros!==null?money(a.actualMicros/1e6):a.costState.replace(/_/g,' ');
      return h('li', { class: bad ? 'bad' : '' },
        h('p', {}, h('b', {}, `${a.action === 'review' ? 'Check' : a.action === 'fix' ? 'Fix' : 'Build'} by ${a.connectionLabel}`), h('span', { class: 'muted small' }, ` · ${when(a.sentAt)} · ${cost}${a.simulated ? ' · stand-in' : ''}`)),
        h('div', { class: 'steps' }, chip('Sent', a.sentAt), chip('Acknowledged', a.ackAt, a.state === 'unacknowledged'), chip('Executed', a.executedAt, bad && !a.executedAt), made || a.action !== 'review' ? chip('Checked', checked) : null, made || a.action !== 'review' ? chip('Accepted', accepted) : null),
        made && a.action === 'review' ? h('p', { class: 'small muted' }, `Failed version ${a.version} and wrote version ${made.version}, so a different AI had to check it.`) : null,
        STATE_NOTE[a.state] && a.state !== 'executed' && a.state !== 'acknowledged' ? h('p', { class: 'small ' + (bad ? 'warn' : 'muted') }, STATE_NOTE[a.state] + (a.lateReason ? ` (${a.lateReason})` : '') + (a.error?.kind ? ` (${a.error.kind.replace(/_/g, ' ')})` : '')) : null);
    })));
}

function moneyCard(j) {
  if (j.allowedConnections.some(c=>DeveloperUI.terminalClient(c))) return DeveloperUI.limits(workspace(),j);
  const u = j.usage;
  const l = j.limits;
  return h('div', { class: 'card' },
    h('h2', { text: 'Money and limits' }),
    h('div', { class: 'grid4' },
      q5('Spent (recorded)', money(u.spentUsd)), q5('Held for running work', money(u.heldUsd)), q5('Unknown, counted at worst case', money(u.unknownUsd)), q5('Job limit', money(l.maxCostUsd)),
      q5('AI calls', `${u.calls} of ${l.maxCalls}`), q5('Fix rounds', `${u.repairRounds} of ${l.maxRepairRounds}`), q5('Time limit', `${l.maxMinutes} minutes`), q5('Overruns', u.overruns.length ? u.overruns.map((o) => `${money(o.actualMicros / 1e6)} vs ${money(o.reservedMicros / 1e6)} reserved`).join('; ') : 'none')),
    h('p', { class: 'muted small' }, 'Costs come from each provider reply at the prices set on the AI. Your provider bills your own key directly; SpiralMesh cannot cap your provider account. It reserves the worst case before every call so this job stays inside its limit, and records any overrun in full.'));
}

function carriedCard(j) {
  if (!j.failedApproaches.length && !j.flags.length && !j.reconciliations.length) return null;
  return h('div', { class: 'card' },
    h('h2', { text: 'Carried forward' }),
    j.failedApproaches.length ? h('div', {}, h('h3', {}, 'What already failed (every new AI on this job is told)'), h('ul', {}, j.failedApproaches.map((f) => h('li', { class: 'small' }, `${f.attempted}: ${f.failure}`)))) : null,
    j.reconciliations.length ? h('div', {}, h('h3', {}, 'Unknown outcomes, reconciled before any retry'), h('ul', {}, j.reconciliations.map((r) => h('li', { class: 'small' }, `${r.effect}. Cost: ${r.cost}. Next: ${r.next}.`)))) : null,
    j.flags.length ? h('div', {}, h('h3', {}, 'Hidden instructions found (treated as data, never followed)'), h('ul', {}, j.flags.map((f) => h('li', { class: 'small' }, `${f.where}: ${f.patterns.join(', ')}`)))) : null);
}

function brakeCard(j) {
  const b = j.brakes.at(-1);
  const col = (t, list) => h('div', {}, h('h3', {}, t), list.length ? h('ul', {}, list.map((x) => h('li', { class: 'small' }, x))) : h('p', { class: 'muted small' }, 'None'));
  return h('div', { class: 'card brake' },
    h('h2', { text: 'Stop receipt' }),
    h('p', { class: 'muted small' }, `${when(b.at)} · ${b.reason}`),
    h('div', { class: 'grid4' }, col('Done', b.lists.committed), col('Kept as drafts, can be undone', b.lists.reversible), col('Never started', b.lists.pending), col('Could not confirm', b.lists.failed_or_unobserved)));
}

// ---------- your AIs ----------

const KINDS = [
  { id: 'local_openai', kind: 'openai_compat', name: 'Local AI on this computer: OpenAI-compatible server', hint: 'LM Studio, llama.cpp server, vLLM, Jan, LocalAI and others. Paste the address your server shows on this computer, usually ending in /v1. A local gateway can forward requests and incur charges. Jobs require a verified billing route.', address: 'http://127.0.0.1:PORT/v1', key: 'optional' },
  { id: 'local_ollama', kind: 'ollama', name: 'Local AI on this computer: Ollama', hint: 'Paste the address Ollama shows on this computer. A reported digest helps identify a model. Jobs also require a verified billing route.', address: 'http://127.0.0.1:PORT' },
  { id: 'anthropic', kind: 'anthropic', name: 'Cloud AI: Claude (your Anthropic key)', hint: 'Your key is kept by this service, never shown again, and used only for your jobs. Prices come from the service\'s trusted table; a model not in it cannot be used in a job yet.', address: 'https://api.anthropic.com', key: 'required', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] },
  { id: 'cloud_openai', kind: 'openai_compat', name: 'Cloud AI: OpenAI-compatible (your key)', hint: 'OpenAI or another service that speaks the OpenAI chat format. Use its https address. Until its model has a trusted price on this service, it cannot be used in a job, because the spending limit could not be enforced.', address: 'https://', key: 'required' },
  { id: 'manual', kind: 'manual', name: 'Any chat AI, by copy and paste', hint: 'SpiralMesh writes the whole prompt; you paste the reply back, and a reply for the wrong step is refused. A pasted reply cannot be verified as a particular AI, so it can build but never counts as the independent check.' },
  { id: 'fake', kind: 'fake', name: 'Stand-in (no model, for trying it out)', hint: 'Makes no model call. Use it to see how jobs, handoffs and checks work.' },
];
const BOUND_WORD = { trusted: 'trusted price', none: 'no charge through SpiralMesh', unknown: 'cost unknown: cannot be used in a job' };

function viewAis() {
  if (S.state?.projectWorkspace) return DeveloperUI.providers(workspace());
  const f = (S.aiForm ??= { kind: 'local_openai', label: '', address: '', model: '', key: '', inUsd: '', outUsd: '', behavior: 'normal' });
  const k = KINDS.find((x) => x.id === f.kind);
  const list = conns();
  if (S.state?.catalogWitness) return h('section', {class:'pad narrow'}, h('h1', {}, 'Approved workers'),
    h('ul', {}, list.map(c => h('li', {}, c.model + ' · ' + c.origin))));
  if (S.state?.offlineOnly) return h('section', { class: 'pad narrow' },
    h('h1', {}, 'Demo workers'),
    h('p', {}, 'These simulated workers run on this computer. Choose their roles when you create a job. Model charges are $0.'),
    h('ul', { class: 'cards' }, list.filter((c) => c.simulated).map((c) =>
      h('li', { class: 'card' }, h('strong', {}, c.label)))));
  const field = (label, input) => h('label', {}, label, input);
  return h('section', { class: 'pad' },
    h('h1', { text: 'Your AIs' }),
    h('p', { class: 'muted' }, 'Mix local models on this computer with cloud AIs that use your own keys. Who may check whom is decided by the model, never by a name, a key or an address: the same model under a second key, another local address or another host is still the same model, and never checks its own work.'),
    list.length ? h('ul', { class: 'cards' }, list.map((c) => h('li', { class: 'card ai' },
      h('div', { class: 'row between wrap' }, h('h3', {}, c.label), h('span', { class: 'pill tiny ' + (c.simulated ? 'draft' : c.local ? 'complete' : 'running') }, kindWord(c))),
      h('p', { class: 'small' }, `${c.model}${c.origin ? ' · ' + c.origin : ''}`),
      h('p', { class: 'muted small' }, `Model identity ${c.modelKnown ? c.modelIdentity : 'unknown (pasted replies)'} · connection ${short(c.connectionIdentity)} · ${c.pinStrength}${c.pin?.digest ? ' ' + short(c.pin.digest.replace('sha256:', '')) : ''}`),
      h('p', { class: c.costBound === 'unknown' ? 'small warn' : 'muted small' }, `${BOUND_WORD[c.costBound] ?? c.costBound}${c.prices.inputPerMTok || c.prices.outputPerMTok ? ` · $${c.prices.inputPerMTok}/$${c.prices.outputPerMTok} per million tokens` : ''}${c.priceSource ? ' · ' + c.priceSource : ''}`),
      c.hasKey ? h('p', { class: 'small' }, 'Key saved. It is never shown again.') : null,
      list.some((o) => o.id !== c.id && o.principalId === c.principalId) ? h('p', { class: 'small warn' }, `Same identity as ${list.filter((o) => o.id !== c.id && o.principalId === c.principalId).map((o) => o.label).join(', ')}: SpiralMesh cannot tell them apart, so they never check each other's work.`) : null,
      h('div', { class: 'row wrap' },
        ['openai_compat', 'ollama', 'anthropic'].includes(c.kind) ? h('button', { class: 'btn small', type: 'button', onclick: () => testAi(c) }, 'Test') : null,
        c.hasKey ? h('button', { class: 'btn small', type: 'button', onclick: () => act(() => api('POST', `/api/connections/${c.id}/forget-key`, {}), 'Key deleted.') }, 'Delete the key') : null,
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => act(() => api('POST', `/api/connections/${c.id}/remove`, {}), 'Removed.') }, 'Remove'))))) : h('p', { class: 'muted' }, 'No AIs yet.'),
    h('div', { class: 'card form' },
      h('h2', { text: 'Add an AI' }),
      field('Kind', h('select', { onchange: (e) => { f.kind = e.target.value; const nk = KINDS.find((x) => x.id === f.kind); f.address = nk.address && !nk.address.includes('PORT') && nk.address !== 'https://' ? nk.address : ''; render(); } }, KINDS.map((x) => h('option', { value: x.id, selected: x.id === f.kind }, x.name)))),
      h('p', { class: 'muted small' }, k.hint),
      field('Name you will see', h('input', { type: 'text', value: f.label, placeholder: 'For example: My local coder', oninput: (e) => { f.label = e.target.value; } })),
      ['openai_compat', 'ollama', 'anthropic'].includes(k.kind) ? field('Address', h('input', { type: 'url', value: f.address, placeholder: k.address, oninput: (e) => { f.address = e.target.value; } })) : null,
      ['openai_compat', 'ollama', 'anthropic'].includes(k.kind) ? field('Model', h('input', { type: 'text', value: f.model, list: k.models ? 'model-list' : null, placeholder: k.models ? k.models[0] : 'the exact model name', oninput: (e) => { f.model = e.target.value; } })) : null,
      k.models ? h('datalist', { id: 'model-list' }, k.models.map((m) => h('option', { value: m }))) : null,
      k.key ? field(k.key === 'required' ? 'Your key' : 'Key (only if your local server needs one)', h('input', { type: 'password', autocomplete: 'off', value: f.key, oninput: (e) => { f.key = e.target.value; } })) : null,
      k.id === 'anthropic' || k.id === 'cloud_openai' ? h('p', { class: 'muted small' }, 'Trusted prices on this service: ' + ((S.state?.trustedPrices ?? []).map((t) => `${t.route.split(':')[1]} $${t.inputPerMTok}/$${t.outputPerMTok}`).join(', ') || 'none') + ' per million tokens.') : null,
      k.kind === 'fake' ? field('Behavior', h('select', { onchange: (e) => { f.behavior = e.target.value; } }, [['normal', 'Works normally'], ['offline', 'Goes offline'], ['strict', 'Never agrees']].map(([v, t]) => h('option', { value: v, selected: f.behavior === v }, t)))) : null,
      h('button', { class: 'btn primary', type: 'button', onclick: addAi }, 'Add this AI')));
}

async function addAi() {
  const f = S.aiForm;
  const k = KINDS.find((x) => x.id === f.kind);
  const spec = { kind: k.kind, label: f.label || k.name };
  if (['openai_compat', 'ollama', 'anthropic'].includes(k.kind)) { spec.baseUrl = f.address; spec.model = f.model; }
  if (f.key) spec.key = f.key;
  if (k.kind === 'fake') { spec.persona = 'stand-in-' + crypto.randomUUID().slice(0, 8); spec.fakeScript = f.behavior === 'offline' ? { unavailable: true } : f.behavior === 'strict' ? { alwaysFail: true } : {}; }
  f.key = '';
  const r = await act(() => api('POST', '/api/connections', spec), 'Added.');
  if (r) S.aiForm = null;
  render();
}

async function testAi(c) {
  try {
    const r = await api('POST', `/api/connections/${c.id}/test`, {});
    if (r.ok) toast(`Reached it. Models: ${r.models.slice(0, 8).join(', ')}${r.models.length > 8 ? '…' : ''}${r.models.includes(c.model) ? '' : '. The model you named is not in that list.'}`);
    else toast(`Could not reach it (${String(r.error?.kind ?? 'error').replace(/_/g, ' ')}${r.error?.status ? ', HTTP ' + r.error.status : ''}).`, true);
    await refresh(true);
  } catch (e) { toast(e.message, true); }
}

// ---------- check a receipt ----------

function viewVerify() {
  const st = (S.verify ??= { receipt: '', checkpoint: '' });
  return h('section', { class: 'pad narrow' },
    h('h1', { text: 'Check a receipt' }),
    h('p', { class: 'muted' }, 'Paste a receipt, or load the file. Add a checkpoint you kept elsewhere to catch a receipt that was cut short or rewritten. A check shows that the receipt is consistent; it does not show that what an AI said is true.'),
    h('div', { class: 'card form' },
      h('label', {}, 'Receipt file', h('input', { type: 'file', accept: '.json,application/json', onchange: async (e) => { const file = e.target.files?.[0]; if (file) { st.receipt = await file.text(); render(); } } })),
      h('label', {}, 'Receipt', h('textarea', { rows: 8, value: st.receipt, oninput: (e) => { st.receipt = e.target.value; } })),
      h('label', {}, 'Checkpoint you kept (optional)', h('textarea', { rows: 2, value: st.checkpoint, oninput: (e) => { st.checkpoint = e.target.value; } })),
      h('button', { class: 'btn primary', type: 'button', onclick: verifyNow }, 'Check it')),
    S.verifyOut ? h('div', { class: 'card ' + (S.verifyOut.ok ? 'okcard' : 'badcard') }, h('h2', {}, S.verifyOut.ok ? 'Consistent' : 'Not consistent'), h('pre', { class: 'text' }, JSON.stringify(S.verifyOut, null, 2))) : null);
}

async function verifyNow() {
  const st = S.verify;
  let receipt;
  let checkpoint;
  try { receipt = JSON.parse(st.receipt); } catch { return toast('The receipt is not valid JSON.', true); }
  if (st.checkpoint.trim()) { try { checkpoint = JSON.parse(st.checkpoint); } catch { return toast('The checkpoint is not valid JSON.', true); } }
  try { S.verifyOut = await api('POST', '/api/verify', { receipt, checkpoint }); } catch (e) { toast(e.message, true); }
  render();
}

// ---------- start ----------

function workspace() {
  return { h, api, go, render, refresh, toast, conns: conns(), state: S.state, options: S.projectOptions, status: STATUS };
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('nav [data-view]');
  if (b?.dataset.view === 'start') startNewJob();
  else if (b) go(b.dataset.view, b.dataset.view === 'job' ? S.jobId : null);
});
$('#stop-all').addEventListener('click', () => act(async () => {
  const control=$('#stop-all');
  control.disabled=true; control.textContent='Stopping…'; control.setAttribute('aria-busy','true');
  try {
    const r = await api('POST', '/api/stop-all', { reason: 'Stop everything' });
    // Directive 010, part 3: the owner is told which projects stopped.
    const names = (r?.projects ?? []).map(item => '"' + item.title + '"');
    toast((S.state?.rehearsal || S.article11 ? 'Stop recorded on this PC. Check each project for confirmation.' : 'Stop recorded. Nothing new will start.') + (names.length ? ' Stopped: ' + names.join(', ') + '.' : ''));
    // Step C: Beta 1 then shows what the stop reached, project by project.
    if (S.state?.beta1 && !S.state?.recordView) {
      resetSharingControls();
      S.stopped = r; go('stopped');
    }
    return r;
  }
  finally {control.disabled=false; control.textContent='Stop everything';control.setAttribute('aria-busy','false');}
}));

refresh(true).then(loop);
