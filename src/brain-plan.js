// The Beta 1 starter planner (Step 0 teach-back, review mailbox 7055de78, point 3: Ask and Plan). It turns the owner's
// plain words into a short draft plan: the tasks, the AI proposed for each with a one-line reason, and the checks each
// result must pass. It is deterministic and uses no AI, and the screen says so. The owner can change anything before
// the one approval; nothing runs before it.
//
// Codex's review of 711638e (mailbox 9d490d22) set three rules that hold for the starter plan and for every owner edit:
// every piece of work is checked by a different AI than the one that did it, or the owner says plainly that it needs
// no check; every line of a listed ask is in the plan, or the owner leaves it out on purpose; and a plan names the
// pinned goal it was made under (src/brain.js compares that at approval). A broken rule is a problem the screen shows;
// approval waits until each problem is resolved.

export const ROSTER = Object.freeze([
  Object.freeze({ id: 'claude', name: 'Claude Code', app: 'Claude Code', maker: 'anthropic', available: true,
    fit: 'planning, writing, research and reviewing' }),
  Object.freeze({ id: 'codex', name: 'Codex', app: 'Codex', maker: 'openai', available: true,
    fit: 'writing, running and fixing code and data files' }),
  Object.freeze({ id: 'ember', name: 'Ollama (Ember)', app: 'Ember on this PC', maker: 'unknown', available: false,
    fit: 'local work that stays on this PC',
    note: 'Ember keeps the Central Neural Brain and takes on work only on her own yes.' }),
  // Interface v1, 2.1: the local seat. One pinned local model on this PC, offered only once it is set up and has answered
  // the join offer. Until then it is unavailable and its maker is not known. It is not Ember.
  Object.freeze({ id: 'local', name: 'Local model', app: 'This PC', maker: 'unknown', kind: 'local', available: false,
    fit: 'work that stays on this PC' }),
]);
// OI-0137: the roster is a value. The plan functions below take the roster they are handed (src/brain.js openBrain
// passes its own); the built-in one above is the default, so a caller that names none gets what it always got.
const entryOf = (id, roster) => roster.find(ai => ai.id === id);
export const assignable = (id, roster = ROSTER) => entryOf(id, roster)?.available === true;
const nameOf = (id, roster = ROSTER) => entryOf(id, roster)?.name ?? id;
// OI-0137: independence is between makers, not between names. Two AIs of one maker are not independent of each other,
// whatever they are called, and a maker that is not known never counts as a different one: an entry with no maker,
// an AI that is not in the roster and the word 'unknown' all mean not known.
export const UNKNOWN_MAKER = 'unknown';
// KIPP's review of C2 (mailbox 7edf07d6): a maker counts only by its canonical id, one of this closed list, exactly as
// written here. Another spelling, another case, a name with a space around it, an alias or any other text is not known.
// Comparing two makers is comparing two of these ids; it verifies nothing about which company's model answers.
export const KNOWN_MAKERS = Object.freeze(['anthropic', 'openai', 'google', 'ibm', 'meta', 'mistral', 'microsoft', 'xai']);
export const knownMaker = maker => (KNOWN_MAKERS.includes(maker) ? maker : UNKNOWN_MAKER);
export const makerOf = (id, roster = ROSTER) => knownMaker(entryOf(id, roster)?.maker);
export const differentMakers = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && b !== '' &&
  a !== UNKNOWN_MAKER && b !== UNKNOWN_MAKER && a !== b;
// May this AI check that AI's work? Never its own, and only across two known, different makers.
export const independentOf = (checker, author, roster = ROSTER) => checker !== author &&
  differentMakers(makerOf(checker, roster), makerOf(author, roster));
export const otherAi = id => (id === 'codex' ? 'claude' : 'codex');
// Directive 011: the runner is a setting. A task's backup is the first other AI this person has (the roster's available
// entries), so an API or a local runner joins by becoming available, with no change here.
// A task's backup by default is the first other hosted AI this person has. The local seat is a backup only where the owner
// names it himself: work moved to it stays on this PC, and what a hosted AI takes over from it does not.
export const backupFor = (ai, roster = ROSTER) => roster.find(item => item.available && item.id !== ai && item.kind !== 'local')?.id;
// Interface v1, 2.1: hosted (an app of the person's own, on the person's own plan) or local (a model on this PC).
export const seatKind = (id, roster = ROSTER) => (entryOf(id, roster)?.kind === 'local' ? 'local' : 'hosted');
// Fix (a) (THE_BRIDGE's word of 2026-12-11, item 3): a check's backup never checks work that AI did (src/brain-work.js
// takeoverPlan, BACKUP_WROTE_THE_WORK). When a check names as its backup the AI that did work the check covers, that
// backup checks only if that work moves first to the AI the check names. Display only: the plan and the guards stay.
export const backupOnlyIfWorkMoves = (plan, task) => task?.role === 'check' && Boolean(task.backup) &&
  (task.reviews ?? []).some(id => plan.tasks.find(other => other.id === id)?.ai === task.backup);
// Every AI a plan may hand work to: the AI named on each task and its backup. The one approval covers them all.
export const planAis = plan => [...new Set((plan?.tasks ?? []).flatMap(task => [task.ai, task.backup].filter(Boolean)))].sort();

// The first matching kind wins for one line; a whole ask may name up to two kinds.
const KINDS = [
  ['code', /\b(apps?|application|build|code|coding|scripts?|program|software|website|web ?site|web ?page|landing page|api|database|bugs?|feature|deploy|automate|automation|tool|extension|plugin|html|css|javascript|typescript|python|game|bot|backend|frontend|server|installer)\b/i],
  ['data', /\b(data|csv|spreadsheets?|charts?|graphs?|budget|dashboard|excel|numbers)\b/i],
  ['writing', /\b(write|writing|draft|blog|posts?|articles?|emails?|letters?|copy|docs|documentation|guide|readme|story|outline|summary|summari[sz]e|proposal|essay|speech|press release|newsletter|resume|cover letter|policy|bio|pitch)\b/i],
  ['research', /\b(research|compare|comparison|find out|investigate|analy[sz]e|analysis|survey|market|options|pros and cons|evaluate)\b/i],
];

const MAIN = {
  code: { ai: 'codex', title: 'Build it: write the code, run it on this PC and save the files',
    reason: 'Codex is the best fit for writing, running and fixing code.',
    checks: ['It runs on this PC without errors', 'Every check in the brief that applies to the code passes',
      'No passwords, keys or personal data are in the files'] },
  data: { ai: 'codex', title: 'Build the data file or chart the brief describes',
    reason: 'Codex is the best fit for data files, formulas and charts.',
    checks: ['The numbers match their source', 'The file opens in an ordinary spreadsheet app',
      'Every check in the brief that applies passes'] },
  writing: { ai: 'claude', title: 'Write it in plain words, to the brief',
    reason: 'Claude Code is the best fit for writing.',
    checks: ['It covers everything in the brief', 'It is ready to use without edits', 'Any fact that needs a source names one'] },
  research: { ai: 'claude', title: 'Research it and report what was found, with sources',
    reason: 'Claude Code is the best fit for research and for explaining what the research found.',
    checks: ['It answers the question you asked', 'Each claim names its source', 'It says plainly what is still unknown'] },
  general: { ai: 'claude', title: 'Do the work the brief describes',
    reason: 'Claude Code is the best fit for work that is mostly thinking and writing.',
    checks: ['It covers everything in the brief', 'It is ready to use'] },
};

const LIST_ITEM = /^\s*(?:[-*•]|\d{1,2}[.)])\s+(.+?)\s*$/;
const clip = (text, max) => text.length <= max ? text : text.slice(0, max - 3).replace(/\s+\S*$/, '') + '...';
const kindOf = text => (KINDS.find(([, pattern]) => pattern.test(text)) ?? ['general'])[0];

// The listed lines of an ask, numbered from 1 in the order they appear. An ask with fewer than two is free text.
export function askItems(ask) {
  const items = String(ask).split(/\r?\n/).map(line => LIST_ITEM.exec(line)?.[1]).filter(Boolean);
  return items.length >= 2 ? items : [];
}

const MAX_TASKS = 12;
const checkTask = (id, reviewer, reviewed, title, roster) => ({ id, role: 'check', ai: reviewer, reviews: reviewed.map(task => task.id), title,
  reason: `${nameOf(reviewer, roster)} checks the work ${nameOf(reviewed[0].ai, roster)} did, so work is never checked by the AI that did it.`,
  checks: ['Every check for that work is marked pass or fail, with what was tried', 'Each problem found names a fix'] });

export function starterPlan(ask, roster = ROSTER) {
  const text = String(ask).trim();
  const items = askItems(text);
  const brief = { id: 'T1', role: 'brief', ai: 'claude',
    title: 'Write a one-page brief: what done looks like and how each part is checked',
    reason: 'Claude Code is the best fit for planning and writing, and turns your words into the brief everyone works from.',
    checks: ['Every part of your ask appears in the brief', 'Each piece of work has a check that can pass or fail',
      'Open questions are listed for you, not guessed'] };
  const briefCheck = { id: 'T2', role: 'check', ai: otherAi(brief.ai), reviews: ['T1'],
    title: 'Check the brief against your words, line by line',
    reason: `${nameOf(otherAi(brief.ai), roster)} checks the brief ${nameOf(brief.ai, roster)} wrote, so the work starts from what you asked.`,
    checks: ['Every line of your ask is in the brief', 'Nothing in the brief goes beyond your ask without saying so',
      'Open questions go to you, not guessed'] };
  let work;
  if (items.length) {
    // Every listed line goes into the plan. When there are more lines than places, neighbouring lines share a task:
    // as few as needed, the first groups one line larger than the rest.
    const groups = Math.min(items.length, MAX_TASKS - 4);
    const base = Math.floor(items.length / groups);
    const extra = items.length % groups;
    work = [];
    for (let g = 0, start = 0; g < groups; g++) {
      const size = base + (g < extra ? 1 : 0);
      const group = items.slice(start, start + size);
      start += size;
      const lines = group.map((item, offset) => start - size + offset + 1);
      const counts = new Map();
      for (const item of group) { const ai = MAIN[kindOf(item)].ai; counts.set(ai, (counts.get(ai) ?? 0) + 1); }
      const ai = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      const title = group.length === 1 ? clip(group[0], 200)
        : clip(`Lines ${lines[0]} to ${lines.at(-1)} of your ask: ` + group.join('; '), 200);
      work.push({ role: 'work', ai, title, covers: lines,
        reason: MAIN[kindOf(group[0])].ai === ai ? MAIN[kindOf(group[0])].reason : MAIN[ai === 'codex' ? 'code' : 'writing'].reason,
        checks: group.map((item, offset) => clip(`It does what line ${lines[offset]} of your ask says: ${item}`, 200)).slice(0, 8) });
    }
  } else {
    const kinds = KINDS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind).slice(0, 2);
    work = (kinds.length ? kinds : ['general']).map(kind => ({ role: 'work', ...MAIN[kind], checks: [...MAIN[kind].checks] }));
  }
  work.forEach((task, index) => { task.id = 'T' + (index + 3); });
  const authors = [...new Set(work.map(task => task.ai))];
  const checks = authors.map((author, index) => {
    const reviewed = work.filter(task => task.ai === author);
    const numbers = reviewed.map(task => work.indexOf(task) + 3);
    const title = reviewed.length === 1 ? 'Check task ' + numbers[0] + ' against the brief, one check at a time'
      : 'Check tasks ' + numbers.join(', ') + ' against the brief, one check at a time';
    return checkTask('T' + (work.length + 3 + index), otherAi(author), reviewed, title, roster);
  });
  return { tasks: [brief, briefCheck, ...work, ...checks].map(task => ({ ...task, ...(backupFor(task.ai, roster) ? { backup: backupFor(task.ai, roster) } : {}),
    checks: [...task.checks] })), leftOut: [], unchecked: [] };
}

const planError = code => Object.assign(new Error(code), { code, status: 400 });
const CONTROL = /[\x00-\x1f\x7f]/;
const TASK_ID = /^T[0-9a-z]{1,10}$/;
const ROLES = new Set(['brief', 'work', 'check']);
const line = (value, min, max) => typeof value === 'string' && !CONTROL.test(value) &&
  value.trim().length >= min && value.trim().length <= max;
const numbers = (value, max) => Array.isArray(value) && value.every(n => Number.isInteger(n) && n >= 1 && n <= max) &&
  new Set(value).size === value.length;

// The shape check every plan passes before it is stored, the starter's or the owner's. It refuses a malformed plan; a
// well-formed plan that breaks one of the three rules is stored with its problems (planProblems) and cannot be approved.
export function validatePlan(body, items, roster = ROSTER) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw planError('PLAN_INVALID');
  if (Object.keys(body).some(key => !['tasks', 'leftOut', 'unchecked'].includes(key))) throw planError('PLAN_INVALID');
  const { tasks, leftOut = [], unchecked = [] } = body;
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > MAX_TASKS) throw planError('PLAN_TASKS_1_TO_12');
  const ids = new Set();
  const out = tasks.map(task => {
    if (!task || typeof task !== 'object' || Array.isArray(task)) throw planError('PLAN_TASK_INVALID');
    if (Object.keys(task).some(key => !['id', 'role', 'title', 'ai', 'backup', 'reason', 'checks', 'reviews', 'covers'].includes(key)))
      throw planError('PLAN_TASK_UNKNOWN_FIELD');
    if (typeof task.id !== 'string' || !TASK_ID.test(task.id) || ids.has(task.id)) throw planError('PLAN_TASK_ID');
    ids.add(task.id);
    if (!ROLES.has(task.role)) throw planError('PLAN_TASK_ROLE');
    if (!line(task.title, 3, 200)) throw planError('PLAN_TASK_TITLE');
    if (!assignable(task.ai, roster)) throw planError('PLAN_TASK_AI_UNAVAILABLE');
    if (task.backup !== undefined && (!assignable(task.backup, roster) || task.backup === task.ai)) throw planError('PLAN_TASK_BACKUP');
    if (task.reason !== undefined && !(typeof task.reason === 'string' && task.reason.length <= 300 && !CONTROL.test(task.reason)))
      throw planError('PLAN_TASK_REASON');
    if (!Array.isArray(task.checks) || task.checks.length < 1 || task.checks.length > 8 || !task.checks.every(check => line(check, 3, 200)))
      throw planError('PLAN_TASK_CHECKS');
    if ((task.reviews !== undefined) !== (task.role === 'check')) throw planError('PLAN_TASK_REVIEWS');
    if (task.covers !== undefined && (task.role !== 'work' || !numbers(task.covers, items.length) || !task.covers.length))
      throw planError('PLAN_TASK_COVERS');
    const clean = { id: task.id, role: task.role, title: task.title.trim(), ai: task.ai, reason: (task.reason ?? '').trim(),
      checks: task.checks.map(check => check.trim()) };
    if (task.role === 'check') clean.reviews = task.reviews;
    if (task.covers !== undefined) clean.covers = task.covers;
    if (task.backup !== undefined) clean.backup = task.backup;
    return clean;
  });
  for (const task of out) {
    if (task.role === 'check' && (!Array.isArray(task.reviews) || new Set(task.reviews).size !== task.reviews.length ||
        !task.reviews.every(id => out.some(other => other.id === id && other.role !== 'check')))) throw planError('PLAN_TASK_REVIEWS');
  }
  if (!numbers(leftOut, items.length)) throw planError('PLAN_LEFT_OUT');
  if (!Array.isArray(unchecked) || new Set(unchecked).size !== unchecked.length ||
      !unchecked.every(id => out.some(task => task.id === id && task.role !== 'check'))) throw planError('PLAN_UNCHECKED');
  return { tasks: out, leftOut: [...leftOut].sort((a, b) => a - b), unchecked: [...unchecked] };
}

// What still stands between this plan and an approval, in plain words, with the task or line it concerns.
export function planProblems(plan, items, roster = ROSTER) {
  const problems = [];
  const number = id => plan.tasks.findIndex(task => task.id === id) + 1;
  for (const check of plan.tasks.filter(task => task.role === 'check')) {
    // Interface v1, 2.3: the local seat does work only. A local model is not an independent reviewer merely because it
    // runs here, so a check is never given to it, as its AI or as its backup.
    for (const ai of [check.ai, check.backup].filter(Boolean))
      if (seatKind(ai, roster) === 'local') problems.push({ code: 'LOCAL_CHECK_NOT_OFFERED', task: check.id,
        text: `Task ${number(check.id)} is a check, and ${nameOf(ai, roster)} does work only in this build.` });
    if (!check.reviews.length) problems.push({ code: 'CHECK_EMPTY', task: check.id,
      text: `Task ${number(check.id)} is a check with nothing to check.` });
    for (const id of check.reviews) {
      const done = plan.tasks.find(task => task.id === id);
      if (done.ai === check.ai) problems.push({ code: 'SELF_CHECK', task: check.id, of: id,
        text: `Task ${number(check.id)} has ${nameOf(check.ai, roster)} checking ${nameOf(done.ai, roster)}'s own work in task ${number(id)}.` });
      // OI-0137: a different name is not enough. The checker and the author must come from two known, different makers.
      else if (!independentOf(check.ai, done.ai, roster)) problems.push({ code: 'SAME_MAKER_CHECK', task: check.id, of: id,
        text: makerOf(check.ai, roster) === UNKNOWN_MAKER || makerOf(done.ai, roster) === UNKNOWN_MAKER
          ? `Task ${number(check.id)} has ${nameOf(check.ai, roster)} checking ${nameOf(done.ai, roster)}'s work in task ${number(id)}, and SPIRALMESH does not know who made one of them, so that check would not count as independent.`
          : `Task ${number(check.id)} has ${nameOf(check.ai, roster)} checking ${nameOf(done.ai, roster)}'s work in task ${number(id)}, and both come from the same maker, so that check would not count as independent.` });
    }
  }
  for (const task of plan.tasks.filter(task => task.role !== 'check')) {
    const independent = plan.tasks.some(check => check.role === 'check' && independentOf(check.ai, task.ai, roster) && check.reviews.includes(task.id));
    if (!independent && !plan.unchecked.includes(task.id)) problems.push({ code: 'UNCHECKED_WORK', task: task.id,
      text: `Task ${number(task.id)} (${nameOf(task.ai, roster)}) has no check by a different AI.` });
  }
  items.forEach((item, index) => {
    const n = index + 1;
    if (!plan.leftOut.includes(n) && !plan.tasks.some(task => task.covers?.includes(n)))
      problems.push({ code: 'ASK_LINE_MISSING', line: n, ai: aiForLine(item), item: clip(item, 200),
        text: `Line ${n} of your ask is not in the plan: ${clip(item, 160)}` });
  });
  return problems;
}

// The AI a new task for one listed line would go to, for the screen's "Add a task for it".
export const aiForLine = item => MAIN[kindOf(item)].ai;

// A draft saved by the first Slice 1 candidate (711638e) has tasks without an id or a role. Converting it keeps each
// task's wording, AI, reason and checks; the first task is the brief when its title says so, a task whose title starts
// with "Check" is a check of every other task done by a different AI, and every other task is work. Whatever that
// leaves unchecked shows as a problem for the owner to resolve before approval (planProblems).
export const isLegacyPlan = body => !Array.isArray(body?.leftOut) ||
  !body.tasks.every(task => typeof task.id === 'string' && typeof task.role === 'string');
export function upgradeLegacyTasks(oldTasks) {
  const tasks = oldTasks.map((task, index) => ({ id: 'T' + (index + 1),
    role: index === 0 && /^write a one-page brief/i.test(task.title) ? 'brief' : /^check\b/i.test(task.title) ? 'check' : 'work',
    title: task.title, ai: task.ai, reason: task.reason ?? '', checks: [...task.checks] }));
  for (const check of tasks.filter(task => task.role === 'check'))
    check.reviews = tasks.filter(task => task.role !== 'check' && task.ai !== check.ai).map(task => task.id);
  return tasks;
}
