// SPIRALMESH project connector: the card policy rc-connector-v1 and what the engine shows of it (DESIGN-CONNECTOR-001-r2 3.1,
// 3.8, section 4 and 6.2; LEAD-DECISIONS-001 item 7: three card rows at launch).
//
// It never imports src/jobs.js (design section 8): src/jobs.js imports this file, and an ES module cycle fails at any
// top-level use of an imported constant. What it needs from the engine arrives as arguments (ctx). It reads a job record, or
// a receipt, and changes nothing.
//
// What a connection reports about itself (its client name, its model, its company) is reported, not observed: any program
// running under the person's account can use a connection. Reported data can remove independence, never grant it.
import { APPROVED_INPUTS } from './adapters/cloud-project.js';
import { claudeModel, claudeProvider, claudeSignInRule } from './native-claude-contract.js';
import { isJavaScriptProject } from './javascript-project.js';
import { developerSource } from './project-router-v2.js';
import { CARD_LIMITS, COMPANY_NAMES, COMPANY_OF_CLIENT, CONNECTOR_BUILD_CLIENTS, CONNECTOR_CARD, CONNECTOR_ROWS, LIMITS, NOTES_LINE,
  NOTE_FROM, REPORTED, apiOf, companyOf, sentence } from './connector-protocol.js';

// The connector record of a connection added through the connector ({kind: 'manual', connector: {client, company}}), or null.
export const connectorOf = conn => conn?.kind === 'manual' && conn.connector && typeof conn.connector === 'object' ? conn.connector : null;

// A Codex step is taken once and taken again at most this many times by the same session (a reply lost to the loopback
// timeout). Each re-take is recorded and saved, so it is bounded as every other connector write is; the verifier's
// CONNECTOR_STEP holds the same bound.
export const RETAKES_PER_STEP = 3;

// The draft a repair step continues (design 3.5 and 3.6): the saves of an earlier repair step of the same version, under the
// same requirement revision, that the step's hand-off carries and that differ from that version. Null otherwise, and any
// other repair starts from the version itself. attempts: the job's or the receipt's; packet: the step's.
export function repairDraftOf(attempts, packet) {
  const candidate = packet?.candidate, draft = packet?.continuation?.unfinishedDraft;
  if (!candidate || !draft || draft.hash === candidate.hash || draft.requirementRevision !== packet.requirementRevision) return null;
  const writer = (attempts ?? []).find(a => a.id === draft.attemptId);
  return writer?.lane === 'connector' && writer.packet?.candidate?.version === candidate.version ? draft : null;
}

const KEEP = 'A revised recovery card keeps its approved policy, first AI and execution mode. Start a new job to change them.';
const ROWS = 'The connector card offers three choices: Codex in your own app first with the OpenAI API on your key as the backup; ' +
  'Codex in your own app first alone; or Claude Code on this PC first with Codex in your own app as the backup. Claude Code first ' +
  'with the OpenAI API backup is the cloud recovery card.';
const GATE_1 = 'Only Codex in your own app can build through the connector in this release. Claude Code in your own app can read the ' +
  'job and leave notes.';
const GATE_2 = 'An app that builds through the connector must come from a different company than the reviewer, as the connection ' +
  'reports it.';
const NUMBERS = 'The connector card needs 1 to 6 Codex steps; 2 to 12 API calls, at least 4 when the OpenAI API can build; a dollar ' +
  'cap above $0 and at most $50; a deadline of 1, 2, 4, 8, 12 or 24 hours; one repair round; and limits that add up: calls equal ' +
  'the Claude Code launch, the Codex steps and the API calls, minutes equal the deadline, dollars equal the cap. It shares no ' +
  'notes from earlier jobs, continues on its own within the card, and sets its own approval window.';
const WORKERS = 'The connector card needs Anthropic claude-opus-5-5 at api.anthropic.com as the reviewer and, where the OpenAI API ' +
  'is on the card, OpenAI gpt-6.2-sol at api.openai.com, each with your own key held now; a reader is Claude Code in your own app.';

// The card policy of a new or revised connector card (design 3.1), or a refusal through ctx.refuse('BAD_JOB', detail).
// ctx: {project, builder, checker, backups, alternates, readers, keyHeld(conn), cloudWorkerOk(conn, role),
// terminalClient(conn), routes: CLOUD_ROUTE, refuse(code, detail)}. spec carries the card's numbers as the page sends them
// (ui/developer-ui.js connectorCardSpec), and as the cloud card takes its own from its caps: codexSteps beside the caps, the
// API calls being the calls the Claude Code launch and the Codex steps leave, the deadline the caps' minutes and the dollars
// the caps' cost; and controlledInterruption, true only when Claude Code is first.
export function connectorPolicyFrom(spec, previous, ctx) {
  const { project, builder, checker, backups = [], alternates = [], readers = [], keyHeld, cloudWorkerOk, terminalClient, routes, refuse } = ctx;
  const bad = detail => refuse('BAD_JOB', detail);
  const prior = previous?.recoveryTrial;
  if (prior && prior.policy !== CONNECTOR_CARD) bad(KEEP);
  if (!project || !isJavaScriptProject(project)) bad('The connector card works on a JavaScript project only.');
  // Gate 1 (design 2.7): no connector builder whose client may not build.
  for (const conn of [builder, ...backups]) {
    const connector = connectorOf(conn);
    if (connector && !CONNECTOR_BUILD_CLIENTS.includes(connector.client)) bad(GATE_1);
  }
  const codex = conn => connectorOf(conn)?.client === 'codex';
  const managedClaude = conn => Boolean(conn) && conn.connector === undefined && terminalClient(conn) === 'claude';
  const firstLane = codex(builder) ? 'codex' : managedClaude(builder) ? 'claude_code' : null;
  if (!firstLane) bad(ROWS);
  if (prior && prior.firstLane !== firstLane) bad(KEEP);
  if (backups.length > 1 || alternates.length > 1 || readers.length > 1) bad(ROWS);
  const [backup = null] = backups, [alternate = null] = alternates, [reader = null] = readers;
  const apiWorker = conn => Boolean(conn) && cloudWorkerOk(conn, 'replacement') && keyHeld(conn);
  const backupLane = !backup ? 'none' : codex(backup) ? 'codex' : apiWorker(backup) ? 'openai_api' : null;
  if (!backupLane) bad(WORKERS);
  // LEAD-DECISIONS-001 item 7: the three rows of CONNECTOR_ROWS; Claude Code first with the OpenAI API backup stays the cloud card.
  const row = CONNECTOR_ROWS.find(r => r.firstLane === firstLane && r.backupLane === backupLane);
  if (!row) bad(ROWS);
  if (alternate && !row.alternateAllowed) bad(ROWS);
  if (alternate && !apiWorker(alternate)) bad(WORKERS);
  if (reader && connectorOf(reader)?.client !== 'claude') bad(WORKERS);
  if (!checker || !cloudWorkerOk(checker, 'reviewer') || !keyHeld(checker)) bad(WORKERS);
  // Gate 2 (design 2.7): every connector builder's company differs from the reviewer's, both from the connections alone.
  const reviewerCompany = companyOf(checker);
  for (const conn of [builder, backup].filter(connectorOf)) {
    const company = connectorOf(conn).company, reported = COMPANY_OF_CLIENT[connectorOf(conn).client];
    if (!reviewerCompany || !company || company === reviewerCompany || reported === reviewerCompany) bad(GATE_2);
  }
  const controlledInterruption = spec.controlledInterruption ?? prior?.controlledInterruption ?? false;
  if (typeof controlledInterruption !== 'boolean' || (firstLane === 'codex' && controlledInterruption) ||
      (prior && controlledInterruption !== prior.controlledInterruption)) bad(KEEP);
  const apiBuilder = backupLane === 'openai_api' || Boolean(alternate);
  const launches = firstLane === 'claude_code' ? CARD_LIMITS.claudeLaunchesWhenFirst : 0;
  const caps = spec.caps && typeof spec.caps === 'object' ? spec.caps : {};
  const steps = spec.codexSteps, minutes = caps.maxMinutes, usd = caps.maxCostUsd;
  const calls = Number.isSafeInteger(caps.maxCalls) && Number.isSafeInteger(steps) ? caps.maxCalls - launches - steps : null;
  if (!Number.isSafeInteger(steps) || steps < CARD_LIMITS.codexSteps.min || steps > CARD_LIMITS.codexSteps.max ||
      !Number.isSafeInteger(calls) || calls < (apiBuilder ? CARD_LIMITS.apiCalls.minWithApiBuilder : CARD_LIMITS.apiCalls.min) ||
      calls > CARD_LIMITS.apiCalls.max || !Number.isFinite(usd) || !(usd > CARD_LIMITS.apiUsd.above) || usd > CARD_LIMITS.apiUsd.max ||
      !CARD_LIMITS.deadlineMinutes.choices.includes(minutes) || caps.maxRepairRounds !== CARD_LIMITS.repairRounds ||
      spec.autoContinue !== true || spec.strictTotalSpend === true || (Array.isArray(spec.carryForward) && spec.carryForward.length) ||
      spec.grantHours !== undefined) bad(NUMBERS);
  const codexId = firstLane === 'codex' ? builder.id : backupLane === 'codex' ? backup.id : null;
  return {
    policy: CONNECTOR_CARD, firstLane, primary: builder.id,
    primaryProvider: firstLane === 'codex' ? 'openai_codex_connector' : claudeProvider,
    primaryModel: firstLane === 'codex' ? null : claudeModel,
    ...(firstLane === 'claude_code' ? { primarySignIn: claudeSignInRule } : {}),
    controlledInterruption, backupLane, backup: backup?.id ?? null, apiAlternate: alternate?.id ?? null, codex: codexId,
    readers: reader ? ['claude'] : [], reviewer: checker.id,
    replacementModel: apiBuilder ? routes.replacement.model : null, replacementProvider: apiBuilder ? routes.replacement.provider : null,
    reviewerModel: routes.reviewer.model, reviewerProvider: routes.reviewer.provider,
    maxNativeAttempts: launches, maxCodexSteps: steps, maxApiCalls: calls, maxApiUsd: usd, maxRepairRounds: CARD_LIMITS.repairRounds,
    deadlineMinutes: minutes, leaseMinutes: CARD_LIMITS.leaseMinutes, claudeLaunchMinutes: CARD_LIMITS.claudeLaunchMinutes,
    sharedInputs: { codex: [...APPROVED_INPUTS.replacement], replacement: [...APPROVED_INPUTS.replacement], reviewer: [...APPROVED_INPUTS.reviewer] },
  };
}

// The card's own accounting (design 3.8), for a live job or a receipt: Claude Code launches, Codex steps (each connector
// attempt counts, taken or not), and API calls to the API worker and the reviewer, each counted from its durable dispatch
// intent unless it was withdrawn before the adapter ran.
export function connectorCardUsage(job) {
  const p = job.recoveryTrial, attempts = job.attempts ?? [], events = job.events ?? [];
  const states = new Map(attempts.map(a => [a.id, a.state]));
  const workers = [apiOf(p), p.reviewer].filter(Boolean);
  const calls = events.filter(e => e.type === 'attempt.dispatch_intent' && workers.includes(e.data?.connectionId) &&
    states.get(e.data.attemptId) !== 'not_dispatched');
  const reviewerCalls = calls.filter(e => e.data.connectionId === p.reviewer).length;
  const codexAttempts = p.codex ? attempts.filter(a => a.connectionId === p.codex) : [];
  const taken = new Set(events.filter(e => e.type === 'connector.step_taken').map(e => e.data?.attemptId));
  return {
    nativeLaunchIntents: events.filter(e => e.type === 'trial.native_launch_intent').length,
    codexSteps: codexAttempts.length, codexStepsTaken: codexAttempts.filter(a => taken.has(a.id)).length,
    apiCalls: calls.length, replacementCalls: calls.length - reviewerCalls, reviewerCalls,
    remainingApiCalls: p.maxApiCalls - calls.length, remainingCodexSteps: p.maxCodexSteps - codexAttempts.length,
  };
}

// The card's dispatch rule (design 3.8), as trialDispatchHold is for the other cards: null, or why nothing may be sent.
// Claude Code started by SPIRALMESH builds once; Codex takes at most the card's steps; the API keeps room for the review
// and, while the repair round is unused, for that repair and its final review (the cloud rule); a review keeps 2 calls for a
// repair and its final review when the OpenAI API can build on the card, else 1. nativeSlotUsed: whether a Claude Code
// build already holds the one launch slot (the engine's nativeRepairState), else any attempt on the primary counts.
export function connectorDispatchHold(job, connectionId, action, { nativeSlotUsed } = {}) {
  const p = job.recoveryTrial, usage = connectorCardUsage(job);
  if (p.firstLane === 'claude_code' && connectionId === p.primary) {
    const used = nativeSlotUsed ?? (job.attempts ?? []).some(a => a.connectionId === p.primary);
    return action === 'build' && !used && usage.nativeLaunchIntents < p.maxNativeAttempts ? null : 'native_attempt_limit';
  }
  if (p.codex && connectionId === p.codex) {
    if (action === 'review') return 'trial_route_closed';
    return usage.remainingCodexSteps > 0 ? null : 'connector_step_limit';
  }
  const repairAvailable = (job.counters?.repairRounds ?? 0) < p.maxRepairRounds;
  if (action === 'review') {
    if (connectionId !== p.reviewer) return 'trial_route_closed';
    const reserve = repairAvailable ? (apiOf(p) ? 2 : 1) : 0;
    return usage.remainingApiCalls > reserve ? null : 'trial_api_allowance';
  }
  if (!apiOf(p) || connectionId !== apiOf(p)) return 'trial_route_closed';
  return usage.remainingApiCalls > (repairAvailable ? 3 : 1) ? null : 'trial_api_allowance';
}

const list = items => items.join(', ');
const hours = minutes => minutes / 60 + (minutes === 60 ? ' hour' : ' hours');
const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const RECEIVES_BUILD = ['request', 'examples', 'editable files as saved', 'protected test files', 'check results', 'open findings'];
const RECEIVES_REVIEW = ['request', 'examples', 'editable files under review', 'protected test files', 'check results'];
// spiralmesh_status passes the notes connected apps leave between the two apps, never to an API worker or the reviewer.
const NOTES_RECEIVED = 'notes other connected apps leave on this job';
const RECEIVES_CODEX = [...RECEIVES_BUILD, NOTES_RECEIVED];
const RECEIVES_READER = ['request', 'examples', 'released current files', 'protected test files', 'check results', 'open findings', NOTES_RECEIVED];

// Where each worker's data goes, as the card, the job page and spiralmesh_status say it (design section 4, Destinations).
// claudeDestination: what src/jobs.js claudeDestination says of Claude Code's sign-in on this job. you: the job page's wording,
// which speaks to the person; spiralmesh_status speaks to an AI about the person.
export function connectorDestinations(p, { claudeDestination = null, you = false } = {}) {
  const out = [];
  const api = apiOf(p);
  const your = you ? 'your' : 'the person\'s', press = you ? 'you press' : 'the person presses';
  if (p.firstLane === 'claude_code') out.push({ who: 'Claude Code on this PC, started by SPIRALMESH', how: 'after ' + press + ' Start',
    company: claudeDestination?.provider ?? 'The company behind Claude Code\'s sign-in', companyEvidence: 'named in the launch record of each Start',
    sendsTo: claudeDestination?.provider ?? 'the company behind the sign-in chosen at Start', receives: ['the task and the project copy in its own Claude Code session'],
    from: 'when ' + press + ' Start' });
  if (p.codex) out.push({ who: 'Codex in ' + your + ' own app', how: 'needs ' + your + ' action', company: COMPANY_NAMES.openai,
    companyEvidence: REPORTED, sendsTo: 'the provider Codex is set to use (OpenAI when signed in with ChatGPT)', receives: [...RECEIVES_CODEX],
    from: 'when a step is offered to Codex and it takes the step' });
  if (api) out.push({ who: 'OpenAI ' + p.replacementModel + ' on ' + your + ' API key',
    how: p.backupLane === 'openai_api' ? 'automatic backup' : 'only when ' + press + ' Let the API backup continue instead, while a Codex step waits or runs or once the Codex steps are used',
    company: COMPANY_NAMES.openai, companyEvidence: 'company observed (api.openai.com); model as the API reports it', sendsTo: COMPANY_NAMES.openai,
    receives: [...RECEIVES_BUILD], from: 'when it continues the job' });
  out.push({ who: 'Anthropic ' + p.reviewerModel + ' on ' + your + ' API key', how: 'automatic reviewer', company: COMPANY_NAMES.anthropic,
    companyEvidence: 'company observed (api.anthropic.com); model as the API reports it', sendsTo: COMPANY_NAMES.anthropic,
    receives: [...RECEIVES_REVIEW], from: 'when a version passes the protected checks' });
  if (p.readers?.includes('claude')) out.push({ who: 'Claude Code in ' + your + ' own app', how: 'reads and leaves notes',
    company: COMPANY_NAMES.anthropic, companyEvidence: REPORTED, sendsTo: 'the company behind ' + your + ' Claude Code sign-in',
    receives: [...RECEIVES_READER], from: 'from ' + your + ' approval on' });
  return out;
}

// The approval card's lines for a connector card (design 6.2). ctx: {conn(id), expires (ms), iso(ms), usd(micros),
// sol and opus (the trusted price entries, or null), claudeIdentityLine, sharedProvider (CLOUD_SHARED_PROVIDER),
// claudeLabel (the managed primary's label)}.
export function connectorCardLines(job, ctx) {
  const p = job.recoveryTrial, source = developerSource(job.project);
  const tests = JSON.parse(job.project.files['spiralmesh-project.json']).commands.map(([, script]) => script);
  const claudeFirst = p.firstLane === 'claude_code', api = apiOf(p), sol = p.replacementModel;
  const lines = [`Job: ${job.goal}`];
  if (claudeFirst) lines.push('Claude Code on this PC builds first. SPIRALMESH starts it when you press Start, for at most 30 minutes. At each ' +
    'Start you choose how Claude Code signs in (your Claude plan, your Anthropic API key in SPIRALMESH, or another sign-in set up in ' +
    'Claude Code) and confirm how its use is billed. That use is billed to the sign-in you choose, never counts under the cap on this ' +
    'card, and SPIRALMESH cannot cap it. Claude Code sends what it reads to the company behind that sign-in.' + ctx.claudeIdentityLine);
  lines.push('Codex in your own app ' + (claudeFirst ? 'continues if Claude Code stops' : 'builds first') + ', and that needs your action: ' +
    'you type one sentence in Codex. Codex signs in itself. Its use counts against or is billed to Codex\'s own sign-in, which ' +
    'SPIRALMESH cannot see or cap. Codex sends what it reads to the provider it is set to use (OpenAI when signed in with ChatGPT). ' +
    'Codex\'s own shell, file and network tools follow Codex\'s settings, not this job\'s limits. It receives the request, the ' +
    'examples, the editable files as saved, the protected test files, the check results, the open findings and the notes other ' +
    'connected apps leave on this job, only after a step is offered to it and it takes the step. Only files Codex saves through ' +
    'SPIRALMESH count.');
  const apiNamed = api ? 'OpenAI ' + sol + ' on your key' : null;
  const handOffs = [];
  if (claudeFirst) handOffs.push('If Claude Code stops with its files saved, Codex continues from them, which needs your action.');
  handOffs.push('Once Codex takes a step, if it neither saves nor checks in for 20 minutes, its step ends and ' + (p.backupLane === 'openai_api'
    ? apiNamed + ' continues from the saved files.' : 'the next step is offered to Codex again while Codex steps remain, which needs your action.') +
    ' A step Codex has not taken waits for it until the deadline, unless you press Codex stopped' + (api ? ' or Let the API backup continue instead' : '') + '.');
  handOffs.push('If a version Codex wrote fails the protected checks or the review finds a problem, the one repair goes to ' +
    (p.backupLane === 'openai_api' ? apiNamed + '.' : 'Codex again, which needs your action.'));
  if (claudeFirst) handOffs.push('If a version Claude Code wrote fails the protected checks or the review finds a problem, the one repair goes to ' +
    'Codex, which needs your action.');
  if (p.backupLane === 'openai_api') handOffs.push('After Codex reports a usage limit or that it cannot finish, after you press Codex stopped, or ' +
    'when its lease runs out, the OpenAI API backup on your key continues. If Codex says it needs you or refuses the task, the job waits for you.');
  if (p.apiAlternate) handOffs.push(apiNamed + ' runs only when you press Let the API backup continue instead, which you can press while a ' +
    'Codex step waits or runs. Once the Codex steps are used, the job holds: from that hold the same button hands the job to the API, or you can ' +
    'stop the job. Retry keeps the hold. If Codex says it needs you or refuses the task, the job waits for you instead, and a task Codex ' +
    'refused never goes to the API.');
  else if (p.backupLane !== 'openai_api') handOffs.push('Once the Codex steps are used, the job holds, and you can only stop the job.');
  lines.push(handOffs.join(' '));
  lines.push((api ? apiNamed + (p.backupLane === 'openai_api' ? ' is the automatic backup' : ' is the alternate you can call on while a Codex step waits or runs, or once the Codex steps are used') +
    ': company observed (api.openai.com), model as the API reports it. ' : '') + 'Anthropic ' + p.reviewerModel + ' on your key reviews every ' +
    'version against its exact hash before anything is accepted: company observed (api.anthropic.com), model as the API reports it. ' +
    'Where Codex built, the review is independent by company; Codex\'s company is reported by the connection, not observed.');
  if (claudeFirst) lines.push(ctx.sharedProvider);
  lines.push('What the APIs receive. ' + (api ? 'OpenAI ' + sol + ': the request and its examples, the editable files (' + list(source.editableFiles) +
    ') as last saved, the protected test files (' + list(tests) + '), the protected check results for those files, and the open findings for ' +
    'that version. ' : '') + 'Anthropic ' + p.reviewerModel + ': the same items for the version under review. Each failing check is sent as ' +
    'printed, up to 1,200 characters of detail and 2,400 of output; when a test prints text from another project file, any run of 32 or ' +
    'more characters found in that file is withheld. No other project file, note, decision, earlier reply or command log is sent.');
  if (p.readers?.includes('claude')) lines.push('Claude Code in your own app (reader): from your approval on, it can read the request, the ' +
    'examples, the current files SPIRALMESH has released, the protected test files, the protected check results, the open findings and the ' +
    'notes other connected apps leave on this job, and leave notes. It sends what it reads to the company behind your Claude Code sign-in.');
  lines.push('Which program used a connection is reported, not observed: any program running under your Windows account can use it.');
  lines.push(`Project revision ${job.requirementRevision}. Only ${list(source.editableFiles)} may change. Revision fingerprint: ${source.baselineDigest}.`);
  lines.push('Approved project check: ' + source.acceptance.command.map(part => Array.isArray(part) ? part.join(' ') : part).join(', ') + ' in ' +
    source.acceptance.cwd + '. Only the controller runs these protected commands, in Docker without network, on the exact files.');
  lines.push('Limits: the job ends ' + hours(p.deadlineMinutes) + ' after you approve; ' + count(p.maxCodexSteps, 'Codex step', 'Codex steps') + '; ' +
    (claudeFirst ? '1 Claude Code launch; ' : '') + 'at most ' + count(p.maxApiCalls, 'API call', 'API calls') + ' that SPIRALMESH sends to ' +
    (api ? 'OpenAI and Anthropic' : 'Anthropic') + ' and $' + ctx.usd(job.caps.maxCostMicros) + ' for those calls; 1 repair round; each Codex ' +
    'step holds a 20-minute lease that renews while Codex saves or checks in. The cap covers only the calls SPIRALMESH sends, and SPIRALMESH ' +
    'never raises it or moves those calls to another provider.');
  lines.push((ctx.sol && ctx.opus ? 'API prices: ' + (api ? sol + ' $' + ctx.sol.inputPerMTok + ' input, $' + ctx.sol.cachedInputPerMTok +
    ' cached input and $' + ctx.sol.outputPerMTok + ' output per million tokens on the standard tier, for inputs up to ' +
    ctx.sol.shortContext.maxInputTokens + ' tokens; ' : '') + p.reviewerModel + ' $' + ctx.opus.inputPerMTok + ' input and $' + ctx.opus.outputPerMTok +
    ' output per million tokens. ' : 'API prices: not configured on this service, so no API call can be made. ') + 'Before each API call ' +
    'SPIRALMESH reserves its worst case and sends nothing that would pass the cap. Your providers bill your keys directly.');
  lines.push('Who: ' + (claudeFirst ? (ctx.claudeLabel ?? 'Claude Code') + ' builds first; Codex in your own app continues if it stops.'
    : 'Codex in your own app builds first.' + (p.backupLane === 'openai_api' ? ' ' + apiNamed + ' continues if Codex stops.' : '')) +
    ' Anthropic ' + p.reviewerModel + ' on your key checks. Where SPIRALMESH can see the model (Claude Code and the OpenAI API), an AI never ' +
    'checks work its own model wrote. Codex\'s model is reported by the connection, not observed, so a reviewer from a different company than ' +
    'the one the connection reports checks its work.');
  const cardTime = ctx.expires - job.grantHours * 3_600_000;
  lines.push('After you approve, the job has ' + hours(p.deadlineMinutes) + '; then nothing new starts. Approve within 24 hours of ' +
    ctx.iso(cardTime) + ' to keep the whole window. Changing a destination, a limit, the file list or the deadline asks you again. ' +
    'Stop any time. This consent ends ' + ctx.iso(ctx.expires) + '.');
  return lines;
}

// The newest notes for the job page and for spiralmesh_status, as data under the fixed line (design section 5): the newest 8
// within 8,000 characters, each labelled with its connection, and how many were left out. The caller passes the job's notes:
// only the readers the design names read the store itself.
export function noteItems(notes, { max = LIMITS.statusNotes, chars = LIMITS.statusNotesChars } = {}) {
  const items = [];
  let used = 0;
  for (const note of [...notes].reverse()) {
    if (items.length >= max || used + note.text.length > chars) break;
    items.push({ id: note.id, kind: note.kind, from: NOTE_FROM[note.client] ?? 'a connection (reported)', at: note.at, text: note.text });
    used += note.text.length;
  }
  return { line: NOTES_LINE, items, notesOmitted: notes.length - items.length };
}

// view.connectorRoute for the job page (design section 8, builder E). ctx: {now, deadline (ms or null), iso(ms), usd(micros),
// conn(id), keyHeld(conn), workerReady(conn, role), heldDraft, savedBy (label of the draft's writer), claudeDestination,
// sharedProvider, codexStep (the live or finishing Codex step, or null), committedMicros}.
export function connectorRouteView(job, root, ctx) {
  const p = root.recoveryTrial, usage = connectorCardUsage(root);
  const api = apiOf(p);
  const workers = [[api, 'replacement', 'OpenAI'], [p.reviewer, 'reviewer', 'Anthropic']].filter(([id]) => id)
    .map(([id, role, provider]) => [ctx.conn(id), role, provider]);
  const recoveryReady = workers.every(([conn, role]) => ctx.workerReady(conn, role));
  const keysNeeded = workers.filter(([conn]) => conn && !conn.removed && !ctx.keyHeld(conn))
    .map(([conn, , provider]) => ({ connectionId: conn.id, label: conn.label, provider }));
  const code = root.connectorJobCode ?? null;
  let savedFiles = null;
  try {
    if (job.progress) savedFiles = { hash: job.progress.hash, files: Object.keys(JSON.parse(job.progress.content)), by: ctx.savedBy ?? null,
      heldDraft: ctx.heldDraft };
  } catch { savedFiles = null; }
  const elapsed = root.counters.startedAt === null ? 0 : ctx.now - root.counters.startedAt;
  return {
    jobCode: code, sentence: code ? sentence(code, 'build') : null, readerSentence: code && p.readers?.includes('claude') ? sentence(code, 'read') : null,
    firstLane: p.firstLane, backupLane: p.backupLane, apiAlternate: Boolean(p.apiAlternate), recoveryReady, keysNeeded,
    codexStep: ctx.codexStep, savedFiles,
    // The remaining limits under the cloud route's names (view.cloudRoute.remaining), which the page reads for both routes.
    remaining: { codexSteps: Math.max(0, usage.remainingCodexSteps), nativeLaunches: Math.max(0, p.maxNativeAttempts - usage.nativeLaunchIntents),
      apiCalls: Math.max(0, usage.remainingApiCalls), usd: ctx.usd(Math.max(0, root.caps.maxCostMicros - ctx.committedMicros)),
      minutes: Math.max(0, Math.ceil((root.caps.maxMinutes * 60_000 - elapsed) / 60_000)),
      repairRounds: Math.max(0, root.caps.maxRepairRounds - root.counters.repairRounds) },
    destinations: connectorDestinations(p, { claudeDestination: ctx.claudeDestination, you: true }),
    disclosures: p.firstLane === 'claude_code' ? [ctx.sharedProvider] : [],
    deadline: ctx.deadline === null ? null : ctx.iso(ctx.deadline),
    approveBy: root.card?.expiresAt ? ctx.iso(Date.parse(root.card.expiresAt) - (root.grantHours - CARD_LIMITS.grantExtraHours) * 3_600_000) : null,
    bindings: (root.connectorBindings ?? []).map(b => ({ client: b.client, scopes: [...b.scopes], expiresAt: b.expiresAt, revoked: Boolean(b.revokedAt) })),
    lastHello: { codex: null, claude: null },
    notes: noteItems(root.connectorNotes ?? []),
  };
}
