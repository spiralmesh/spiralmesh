// SPIRALMESH Shared Brain: integrity at the moment of action.
// Codex's security review of bbf8ca3 (priority 1) and THE_BRIDGE's Directive 009 (part 3).
//
// Before the Shared Brain approves a plan, hands a task to an AI, delivers that task's material or accepts a result,
// it checks three things:
//   1. the event chain: every event links to the one before it and its digest recomputes;
//   2. the append-only triggers: exactly the expected ones exist, each with the exact text that refuses edits;
//   3. the records the work reads: each stored row still matches the event that wrote it, and every state field
//      (project status, plan state, run state, the run's goal) follows from the events.
// Any mismatch holds new work until the owner restores a good copy. Stop, the screens and saved files keep working.
// The check repairs nothing. It compares digests and fields; it does not judge, score or read for meaning what any AI
// wrote. Limit: a consistent rewrite of the whole store passes it. Only a fingerprint kept off this PC catches that.

import { HOLD_KINDS, WORK_PAYERS, legacyPayer, routeAllowed } from './brain-work.js';
import { MEMORY_TRIGGERS } from './project-memory.js';

export const BRAIN_TRIGGERS = Object.freeze([
  ['events', 'EVENTS_APPEND_ONLY'],
  ['project_sources', 'SOURCES_APPEND_ONLY'],
  ['project_source_versions', 'SOURCES_APPEND_ONLY'],
  ['project_files', 'PROJECT_FILES_APPEND_ONLY'],
  ['work_files', 'WORK_FILES_APPEND_ONLY'],
  ['work_deliveries', 'WORK_DELIVERIES_APPEND_ONLY'],
  // Interface v1, section 5: the memory table's pair comes from the module that owns the table; src/brain.js makes the
  // two triggers from it with this same template.
  ...MEMORY_TRIGGERS,
].flatMap(([table, message]) => ['update', 'delete'].map(op => Object.freeze({
  name: `${table}_no_${op}`,
  sql: `CREATE TRIGGER ${table}_no_${op} BEFORE ${op.toUpperCase()} ON ${table} BEGIN SELECT RAISE(ABORT, '${message}'); END`,
}))));

// Event kinds that record an owner decision (src/brain.js approvePlan and decide() in src/brain-work.js).
export const DECISION_KINDS = Object.freeze(['plan-approved', 'work-started-by-owner', 'work-sent-back', 'work-retried',
  'work-rung-again', 'work-stopped', 'work-goal-confirmed', 'work-resumed', 'work-ask-approved', 'work-ask-kept',
  'work-source-carried', 'work-decided', 'work-group-moved',
  // Interface v1, 3.2: the owner's selection of a task's card, and its withdrawal.
  'work-card-selected', 'work-card-selection-withdrawn',
  // OI-0146 item 7a: the owner lifts one hold with its single-use basis.
  'work-hold-lifted']);
const STATUS_OF = Object.freeze({ 'plan-approved': 'approved', 'work-started': 'working', 'work-finished': 'finished',
  'work-stopped': 'stopped', 'work-resumed': 'working' });
const RUN_STATE_OF = Object.freeze({ 'work-started': 'working', 'work-finished': 'finished', 'work-stopped': 'stopped',
  'work-resumed': 'working' });
const GOAL_KINDS = ['goal-set', 'goal-changed'];
const MAX_PROBLEMS = 25;
const squeeze = text => String(text ?? '').replace(/\s+/g, ' ').trim();

// memoryIntegrity (interface v1, section 5): the memory module's own check of its rows against the events that wrote
// them, for one project. Left out, no memory rows are checked (a caller that has no memory).
export function brainIntegrity({ db, sha, canonical, verifyChain, sourceSummary, memoryIntegrity = null }) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const same = (a, b) => canonical(a ?? null) === canonical(b ?? null);
  const parse = text => { try { return JSON.parse(text); } catch { return undefined; } };

  function triggers(problem) {
    const found = new Map(all("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").map(row => [row.name, squeeze(row.sql)]));
    const tables = new Set(all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name));
    for (const { name, sql } of BRAIN_TRIGGERS) {
      // A table a later build adds is absent from a store that build never opened: there is nothing there to guard yet.
      if (!tables.has(name.replace(/_no_(update|delete)$/, '')) && !found.has(name)) continue;
      if (!found.has(name)) problem('triggers', name, 'missing');
      else if (found.get(name) !== sql) problem('triggers', name, 'changed');
      found.delete(name);
    }
    for (const name of found.keys()) problem('triggers', name, 'unexpected');
  }

  function goals(problem) {
    const rows = all('SELECT * FROM goals ORDER BY version');
    const events = all(`SELECT * FROM events WHERE kind IN ('goal-set', 'goal-changed') ORDER BY seq`);
    if (rows.length !== events.length) problem('goals', null, 'count');
    for (const row of rows) {
      const event = events.find(item => item.seq === row.event);
      const body = event ? parse(event.body) : undefined;
      if (!body || !GOAL_KINDS.includes(event.kind) || event.project !== null || body.version !== row.version || body.text !== row.text ||
          event.actor !== row.actor || event.at !== row.at) problem('goals', row.version, 'differs');
    }
  }

  function project(id, problem) {
    const events = all('SELECT * FROM events WHERE project = ? ORDER BY seq', id).map(event => ({ ...event, body: parse(event.body) }));
    const kinds = kind => events.filter(event => event.kind === kind);
    const row = one('SELECT * FROM projects WHERE id = ?', id);
    if (!row) { problem('projects', id, 'missing'); return; }
    // The project's memory records: each row against the event that wrote it (the module reports each mismatch itself).
    if (memoryIntegrity) { try { memoryIntegrity(id, { problem }); } catch { problem('memory_records', id, 'unreadable'); } }
    const asked = kinds('project-asked');
    if (asked.length !== 1 || asked[0].seq !== row.event) problem('projects', id, 'event');
    else if (asked[0].body?.title !== row.title || asked[0].body?.ask !== row.ask || asked[0].at !== row.created_at || asked[0].actor !== 'owner')
      problem('projects', id, 'differs');
    const lastStatus = events.filter(event => STATUS_OF[event.kind]).at(-1);
    if (row.status !== (lastStatus ? STATUS_OF[lastStatus.kind] : 'plan_draft')) problem('projects', id, 'status');

    // Security review F11: the saved file a plan continues from must still be the text its recorded SHA-256 names. The
    // digest is bound to the event through the summary below; the text itself is in no event, so it is recomputed here.
    const fileHolds = bound => !bound.file || (typeof bound.file.text === 'string' && sha(bound.file.text) === bound.file.sha256);

    // The owner's current project this one continues: bound once, at creation.
    const source = one('SELECT * FROM project_sources WHERE project = ?', id);
    const continues = kinds('project-continues');
    if (continues.length !== (source ? 1 : 0)) problem('project_sources', id, 'count');
    if (source) {
      const bound = parse(source.body);
      if (sha(source.body) !== source.sha256 || !bound) problem('project_sources', id, 'digest');
      else if (!fileHolds(bound)) problem('project_sources', id, 'file');
      else if (!continues[0] || continues[0].seq !== source.event || continues[0].at !== source.at || !same(continues[0].body, sourceSummary(bound)))
        problem('project_sources', id, 'differs');
    }

    // The versions the owner carried forward (Directive 010, part 3), each anchored to his carry decision. A store that no
    // build of this version has opened has no such table: it then has no versions, and any carry event is a mismatch.
    let versions = [];
    try { versions = all('SELECT * FROM project_source_versions WHERE project = ? ORDER BY version', id); } catch { versions = []; }
    const carries = kinds('work-source-carried');
    if (versions.length !== carries.length || (versions.length && !source)) problem('project_source_versions', id, 'count');
    versions.forEach((row, i) => {
      const key = `${id}/${row.version}`;
      const bound = parse(row.body);
      const event = carries.find(item => item.seq === row.event);
      if (sha(row.body) !== row.sha256 || !bound) problem('project_source_versions', key, 'digest');
      else if (!fileHolds(bound)) problem('project_source_versions', key, 'file');
      else if (!event || row.version !== i + 2 || event.body?.version !== row.version || event.at !== row.at || !same(event.body?.source, sourceSummary(bound)))
        problem('project_source_versions', key, 'differs');
    });

    // OI-0132: the files the owner gave this project, bound once, when he asked. His event holds each file's name, size
    // and SHA-256; the bytes are in no event, so they are recomputed here. A store no build of this version has opened
    // has no such table: it then has no files, and a files event is a mismatch.
    let given = [];
    try { given = all('SELECT * FROM project_files WHERE project = ? ORDER BY position', id); } catch { given = []; }
    const gave = kinds('project-files-given');
    const listed = Array.isArray(gave[0]?.body?.files) ? gave[0].body.files : [];
    if (gave.length > 1 || (gave.length === 1 && gave[0].actor !== 'owner') || listed.length !== given.length || (gave.length === 1 && !given.length))
      problem('project_files', id, 'count');
    given.forEach((row, i) => {
      const key = `${id}/${row.position}`;
      const data = row.data instanceof Uint8Array ? row.data : null;
      if (!data || sha(data) !== row.sha256 || data.length !== row.bytes) problem('project_files', key, 'digest');
      else if (row.position !== i + 1 || !gave[0] || row.event !== gave[0].seq || row.at !== gave[0].at ||
          !same(listed[i], { name: row.name, sha256: row.sha256, bytes: row.bytes })) problem('project_files', key, 'differs');
    });

    // Every plan revision, its body digest and its state.
    const plans = all('SELECT * FROM plans WHERE project = ? ORDER BY revision', id);
    const proposed = kinds('plan-proposed');
    const approvals = kinds('plan-approved');
    if (plans.length !== proposed.length) problem('plans', id, 'count');
    plans.forEach((plan, i) => {
      const key = `${id}/${plan.revision}`;
      if (sha(plan.body) !== plan.sha256) { problem('plans', key, 'digest'); return; }
      const event = proposed.find(item => item.seq === plan.event);
      const body = event?.body;
      if (!body || body.revision !== plan.revision || body.sha256 !== plan.sha256 || body.source !== plan.source ||
          canonical(body.plan) !== plan.body || event.actor !== plan.actor || event.at !== plan.at) { problem('plans', key, 'differs'); return; }
      const approved = approvals.some(item => item.body?.revision === plan.revision && item.body?.sha256 === plan.sha256);
      if (plan.state !== (approved ? 'approved' : i < plans.length - 1 ? 'replaced' : 'draft')) problem('plans', key, 'state');
    });
    for (const approval of approvals)
      if (!plans.some(plan => plan.revision === approval.body?.revision && plan.sha256 === approval.body?.sha256)) problem('plans', id, 'approval');

    // The owner's decisions: the latest one goes to every AI as the current decision.
    const decisions = all('SELECT * FROM decisions WHERE project = ? ORDER BY event', id);
    const decided = events.filter(event => DECISION_KINDS.includes(event.kind));
    if (decisions.length !== decided.length) problem('decisions', id, 'count');
    for (const decision of decisions) {
      const event = decided.find(item => item.seq === decision.event);
      const receipt = parse(decision.receipt);
      if (!event || event.kind !== decision.kind || event.body?.decision !== decision.id || event.body?.text !== decision.text ||
          event.actor !== decision.actor || event.at !== decision.at) problem('decisions', decision.id, 'differs');
      else if (!receipt || receipt.decision !== decision.id || receipt.kind !== decision.kind || receipt.event?.seq !== event.seq ||
          receipt.event?.sha256 !== event.sha256) problem('decisions', decision.id, 'receipt');
    }

    // Codex's recheck of Record this decision (RMSG-ff7d1a88) and his follow-up on 443e590 (RMSG-207fd9d9). Every
    // decision's receipt carries exactly the replaces link its own event carries: the same id, the same null, or no link
    // at all. A receipt that claims a link its event lacks, or lacks one its event has, is a problem for a decision of
    // any kind. (A receipt that is not a record at all is the 'receipt' problem above.) Then a decision that replaces
    // another names an earlier decision the owner made with Change a decision in this project, one nothing replaced
    // before. What the AIs are told comes from the event (decisionsOf in src/brain-work.js).
    const linkOf = record => (Object.hasOwn(record, 'replaces') ? canonical({ replaces: record.replaces }) : 'absent');
    const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const replacedSoFar = new Set();
    for (const decision of decisions) {
      const body = decided.find(item => item.seq === decision.event)?.body;
      const receipt = parse(decision.receipt);
      let bad = isRecord(receipt) && isRecord(body) && linkOf(receipt) !== linkOf(body);
      const replaces = body?.replaces;
      if (decision.kind === 'work-decided' && replaces !== undefined && replaces !== null) {
        const target = decisions.find(item => item.id === replaces);
        if (typeof replaces !== 'string' || !target || target.kind !== 'work-decided' || target.event >= decision.event ||
            replacedSoFar.has(replaces)) bad = true;
        replacedSoFar.add(replaces);
      }
      if (bad) problem('decisions', decision.id, 'replaces');
    }

    // OI-0146 item 7a, and the pre-review of 0e01cf4 (F2): an AI's report that holds is written with its hold, in one write,
    // so the hold is the very next event and names it, for the same task, try, kind and AI. A lift names a hold of its task
    // that came before it. A hold dropped from the end of the history, while the report that made it still says it holds,
    // or a lift of a hold that is not there, is a mismatch.
    const holdEvents = kinds('work-action-held');
    for (const report of kinds('task-blocked-by-ai').filter(event => HOLD_KINDS.includes(event.body?.kind))) {
      const named = holdEvents.filter(event => event.body?.report === report.seq);
      const held = named[0]?.body;
      if (named.length !== 1 || named[0].seq !== report.seq + 1 || held.task !== report.body.task || held.attempt !== report.body.attempt ||
          held.kind !== report.body.kind || held.ai !== report.body.ai) problem('events', report.seq, 'hold');
    }
    for (const lift of kinds('work-hold-lifted'))
      if (!holdEvents.some(event => event.seq === lift.body?.held && event.seq < lift.seq && event.body?.task === lift.body?.task)) problem('events', lift.seq, 'lift');

    // The work the approval started.
    const run = one('SELECT * FROM work_runs WHERE project = ?', id);
    const started = kinds('work-started');
    if (started.length !== (run ? 1 : 0)) problem('work_runs', id, 'count');
    if (!run) {
      for (const table of ['work_tasks', 'work_dispatches', 'work_files'])
        if (one(`SELECT 1 FROM ${table} WHERE project = ?`, id)) problem(table, id, 'without-run');
      return;
    }
    const start = started[0];
    const payers = parse(run.payers);
    if (!start || start.seq !== run.started_event || start.body?.revision !== run.plan_revision || start.body?.sha256 !== run.plan_sha256 ||
        start.body?.decision !== run.approval || !payers || !same(start.body?.payers, payers)) problem('work_runs', id, 'differs');
    // Beta 1.1 (design 1, R6): a run approved under Beta 1 holds the payer value of that build for Claude Code; it is still
    // the approved payer of that run (src/brain-work.js legacyPayer). Any other value is a mismatch, as before.
    if (!payers || Object.entries(payers).some(([ai, payer]) => WORK_PAYERS[ai] !== payer && !legacyPayer(ai, payer))) problem('work_runs', id, 'payer');
    const planRow = plans.find(plan => plan.revision === run.plan_revision);
    if (!planRow || planRow.sha256 !== run.plan_sha256 || planRow.state !== 'approved') problem('work_runs', id, 'plan');
    const goalSet = events.filter(event => ['work-started', 'work-goal-confirmed', 'work-resumed'].includes(event.kind)).at(-1);
    if (!goalSet || !same(goalSet.body?.goal, parse(run.goal))) problem('work_runs', id, 'goal');
    const lastState = events.filter(event => RUN_STATE_OF[event.kind]).at(-1);
    if (run.state !== RUN_STATE_OF[lastState?.kind]) problem('work_runs', id, 'state');
    if ((kinds('work-finished').at(-1)?.seq ?? null) !== (run.finished_event ?? null)) problem('work_runs', id, 'finished');

    // The tasks, in the approved order, each by the AI and in the role the approved plan names.
    const plan = planRow ? parse(planRow.body) : null;
    const tasks = all('SELECT * FROM work_tasks WHERE project = ? ORDER BY position', id);
    const order = Array.isArray(start?.body?.order) ? start.body.order : [];
    if (tasks.length !== order.length || tasks.some((task, i) => task.task !== order[i] || task.position !== i + 1)) problem('work_tasks', id, 'order');
    for (const task of tasks) {
      const spec = plan?.tasks?.find(item => item.id === task.task);
      if (!spec || spec.role !== task.role || spec.ai !== task.ai) problem('work_tasks', `${id}/${task.task}`, 'differs');
    }

    // Each hand-off, by the route and payer the owner approved. A Codex hand-off may be on either Codex route (route (ii):
    // a chat in the person's own Codex app); a Claude hand-off on any route but claude-session is a mismatch.
    const dispatches = all('SELECT * FROM work_dispatches WHERE project = ? ORDER BY event', id);
    const dispatched = kinds('task-dispatched');
    if (dispatches.length !== dispatched.length) problem('work_dispatches', id, 'count');
    for (const d of dispatches) {
      const key = `${id}/${d.task}/${d.attempt}`;
      const event = dispatched.find(item => item.seq === d.event);
      const body = event?.body;
      if (!body || body.dispatch !== d.id || body.task !== d.task || body.attempt !== d.attempt || body.ai !== d.ai || body.route !== d.route ||
          body.payer !== d.payer || event.at !== d.at) problem('work_dispatches', key, 'differs');
      else if (!routeAllowed(d.ai, d.route) || !payers || d.payer !== payers[d.ai]) problem('work_dispatches', key, 'route');
      // Directive 010 item 2: a hand-off goes only to the AI the approved plan names for the task, or to its named backup.
      else if (plan && !plan.tasks?.some(item => item.id === d.task && (item.ai === d.ai || item.backup === d.ai))) problem('work_dispatches', key, 'ai');
    }
    for (const task of tasks)
      if (task.dispatch && !dispatches.some(d => d.id === task.dispatch && d.task === task.task)) problem('work_tasks', `${id}/${task.task}`, 'dispatch');

    // What each AI was given: a delivery's id is the digest of its body.
    const deliveries = all(`SELECT w.* FROM work_deliveries w JOIN work_dispatches d ON d.id = w.dispatch WHERE d.project = ?
      ORDER BY w.event`, id);
    const delivered = kinds('task-delivered');
    if (deliveries.length !== delivered.length) problem('work_deliveries', id, 'count');
    for (const delivery of deliveries) {
      const event = delivered.find(item => item.seq === delivery.event);
      if (sha(delivery.body) !== delivery.id) problem('work_deliveries', `${id}/${delivery.event}`, 'digest');
      else if (!event || event.body?.delivery !== delivery.id || event.body?.dispatch !== delivery.dispatch || event.at !== delivery.at)
        problem('work_deliveries', `${id}/${delivery.event}`, 'differs');
    }

    // What each AI saved, byte for byte.
    const files = all('SELECT * FROM work_files WHERE project = ? ORDER BY event', id);
    const saved = kinds('task-saved');
    if (files.length !== saved.length) problem('work_files', id, 'count');
    for (const file of files) {
      const key = `${id}/${file.task}/${file.attempt}`;
      const event = saved.find(item => item.seq === file.event);
      const body = event?.body;
      const verdicts = file.verdicts === null ? null : parse(file.verdicts);
      if (sha(file.text) !== file.sha256 || Buffer.byteLength(file.text) !== file.bytes) { problem('work_files', key, 'digest'); continue; }
      if (!body || body.task !== file.task || body.attempt !== file.attempt || body.dispatch !== file.dispatch ||
          body.delivery !== file.delivery || body.path !== file.path || body.sha256 !== file.sha256 || body.bytes !== file.bytes ||
          verdicts === undefined || !same(body.verdicts, verdicts) || !same(body.ask, file.ask == null ? null : parse(file.ask)) ||
          event.actor !== file.ai || event.at !== file.at) problem('work_files', key, 'differs');
      else if (!dispatches.some(d => d.id === file.dispatch && d.task === file.task && d.ai === file.ai) ||
          !deliveries.some(delivery => delivery.id === file.delivery && delivery.dispatch === file.dispatch)) problem('work_files', key, 'dispatch');
    }
  }

  // scope: null checks the chain, the triggers and the goals; a project id adds that project's records; '*' adds every
  // project's and reports each one. ok is false on any mismatch. Problems name a table, a row key and a check, never content.
  return function integrity(scope = null) {
    const problems = [];
    const held = new Set();
    let total = 0;
    let current = null;
    const problem = (area, key, check) => {
      total += 1;
      if (current) held.add(current);
      if (problems.length < MAX_PROBLEMS) problems.push({ area, ...(key === null || key === undefined ? {} : { key: String(key) }), check });
    };
    let chain;
    try { chain = verifyChain(); } catch { chain = { ok: false, events: 0 }; }
    if (!chain.ok) problem('events', chain.brokenAt ?? null, 'chain');
    try { triggers(problem); } catch { problem('triggers', null, 'unreadable'); }
    try { goals(problem); } catch { problem('goals', null, 'unreadable'); }
    const globalOk = total === 0;
    let ids = [];
    try { ids = scope === '*' ? all('SELECT id FROM projects ORDER BY id').map(row => row.id) : scope ? [scope] : []; }
    catch { problem('projects', null, 'unreadable'); }
    for (const id of ids) {
      current = id;
      try { project(id, problem); } catch { problem('projects', id, 'unreadable'); }
      current = null;
    }
    return { ok: total === 0, chain, problems, more: total - problems.length,
      ...(scope === '*' ? { projects: Object.fromEntries(ids.map(id => [id, globalOk && !held.has(id)])) } : {}) };
  };
}
