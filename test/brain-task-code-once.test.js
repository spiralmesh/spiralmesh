// Beta 1.1 S23 (the owner's word of 2026-12-14, on Codex's finding of that day about S22): a task code names one task.
// The code is the first 8 characters of a hand-off's id. Until S22 two hand-offs could get the same 8 characters, and a
// call with a code set the ended hand-offs aside before it counted: so the old line of one project opened the waiting
// task of another. Three rules, all in src/brain-work.js:
//   1. reserve: a hand-off id is drawn again while any hand-off this workspace keeps carries its first 8 characters, of
//      any project, AI and route and whatever became of it. So no code is given out twice.
//   2. dispatchFor: a call with a code counts every kept hand-off that carries it before any is set aside. More than
//      one: nothing opens. So in a workspace an earlier build made, a code that two hand-offs carry names neither.
//   3. recover: in such a workspace, a task that is still to be done under a code another hand-off carries waits for
//      the owner at the start, whether a window was rung for it or a window or a chat had it open; started again,
//      under the same approval, it gets a code of its own. So after a start no line the page shows is a dead line.
// Also here, owed since the drill on S22: the route condition of the call that names no task.
//
// No AI runs here, and no runner: a Claude Code window and a Codex chat are this test calling the store. Two things
// are stood in. The random bytes of a hand-off id: where a test hands ids in, the store draws those, in order, and the
// first test shows that it does. And the workspace of an earlier build: test/fixtures/s22-shared-code-store.json is a
// store that tree 16ac2ab wrote with its own code, with the ids handed in so that nine pairs share a code; its note
// says how. No path of this build makes such a pair.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openBrain } from '../src/brain.js';
import { CODEX_APP_ROUTE, TASK_CODE, WORK_ROUTES, taskCodeOf } from '../src/brain-work.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/s22-shared-code-store.json', import.meta.url), 'utf8'));
const STALE = { code: 'WORK_TASK_CODE_STALE' };

// The ids the store is handed. A draw of 32 bytes made while this list holds one takes it; every other draw is real.
const handed = [];
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = (size, ...rest) => (size === 32 && handed.length && !rest.length ? Buffer.from(handed.shift(), 'hex') : realRandomBytes(size, ...rest));
syncBuiltinESMExports();
const session = () => realRandomBytes(16).toString('hex');
let made = 0;
// An id that starts with the code, and one that starts with 8 characters of its own.
const idWith = code => code + sha('brain-task-code-once ' + (made += 1)).slice(8);
const freshId = () => sha('brain-task-code-once fresh ' + (made += 1));

// One workspace folder. open() is a start of SPIRALMESH on it; restart() closes it and starts it again.
function place(t, dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-task-code-once-')), clock = undefined) {
  const world = { dataDir, brain: null };
  world.open = () => (world.brain = openBrain(dataDir, clock ? { clock } : {}));
  world.restart = () => { world.brain.close(); return world.open(); };
  t.after(() => { try { world.brain?.close(); } catch { /* closed in the test */ } rmSync(dataDir, { recursive: true, force: true }); });
  world.open();
  return world;
}
function rows(world, sql, ...values) {
  const db = new DatabaseSync(path.join(world.dataDir, 'brain', 'brain.sqlite'), { readOnly: true });
  try { return db.prepare(sql).all(...values).map(row => ({ ...row })); } finally { db.close(); }
}
const handOffs = world => rows(world, 'SELECT * FROM work_dispatches ORDER BY event');
const sharedCodes = world => rows(world, 'SELECT substr(id, 1, 8) AS code, count(*) AS n FROM work_dispatches GROUP BY code HAVING n > 1');
const cardsMade = world => rows(world, "SELECT count(*) AS n FROM events WHERE kind = 'task-delivered'")[0].n;
const taskOf = (world, id, n = 1) => world.brain.project(id).work.tasks[n - 1];

// The three kinds of hand-off: a Claude Code window, a chat in the person's own Codex app, and a Codex run that
// SPIRALMESH starts itself (no code is ever shown for that one, and it is not in the shipped start).
const KINDS = {
  'Claude Code': { client: 'claude', route: WORK_ROUTES.claude, window: true, stall: 'CLAUDE_WINDOW_NOT_OPEN' },
  'a Codex chat': { client: 'codex', route: CODEX_APP_ROUTE, window: true, stall: 'CODEX_CHAT_NOT_OPEN' },
  'a Codex run': { client: 'codex', route: WORK_ROUTES.codex, window: false, stall: 'NO_RESULT_IN_TIME' },
};
let asked = 0;
// A plan whose task 1 is for that kind, approved once. Claude Code: the starter plan (its task 1 is Claude Code's).
function approved(world, kind) {
  const ask = 'Write list number ' + (asked += 1) + ' for a weekend trip';
  const first = world.brain.createProject({ ask }, 'owner');
  const id = first.project.id;
  if (kind.client === 'claude') { world.brain.approvePlan(id, { revision: 1, sha256: first.plan.sha256 }, 'owner'); return id; }
  const goal = world.brain.view().goal;
  const revised = world.brain.revisePlan(id, { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
    tasks: [{ id: 'T1', role: 'work', ai: 'codex', backup: 'claude', title: 'Write the list', reason: 'Codex writes the list.', checks: ['It names every item once.'] }],
    leftOut: [], unchecked: ['T1'] }, 'owner');
  world.brain.approvePlan(id, { revision: 2, sha256: revised.plan.sha256 }, 'owner');
  return id;
}
// Hands the project's ready task out. ids: what the store draws for the hand-off's id, in order; every one must be drawn.
// With no kind: to a window of the AI that has the task now.
function handOut(world, project, kind, ids = []) {
  const task = world.brain.work.readyTasks().find(item => item.project === project);
  assert.ok(task, 'a task of the project is ready');
  kind ??= task.ai === 'claude' ? KINDS['Claude Code'] : KINDS['a Codex chat'];
  handed.push(...ids);
  try { return world.brain.work.reserve(task, { route: kind.route, ...(kind.window ? {} : { tokenHash: sha('ticket ' + project) }) }); }
  finally { assert.deepEqual(handed.splice(0), [], 'the store drew every id it was handed'); }
}
const opens = (world, kind, code, seat = session()) => world.brain.work.open(kind.client, { code, session: seat });
const refuses = (world, client, code) => assert.throws(() => world.brain.work.open(client, { code, session: session() }), STALE);

test('S23, the stand-in: a hand-off takes the id the store draws for it, and its code is the first 8 characters; an id whose code no kept hand-off carries is ' +
  'drawn once', t => {
  const world = place(t);
  const id = approved(world, KINDS['Claude Code']);
  const drawn = freshId();
  const d = handOut(world, id, KINDS['Claude Code'], [drawn]);
  assert.equal(d.id, drawn);
  assert.deepEqual([taskCodeOf(d.id), taskOf(world, id).dispatch.code, TASK_CODE.test(taskCodeOf(d.id))], [drawn.slice(0, 8), drawn.slice(0, 8), true]);
  assert.equal(opens(world, KINDS['Claude Code'], drawn.slice(0, 8)).project.id, id);
});

// What became of the first hand-off before the second one is made. opens: does its code still open its own task.
const FATES = {
  'still waits': () => true,
  'was opened': ({ world, kind, code }) => { opens(world, kind, code); return true; },
  'was stopped by the owner': ({ world, project }) => { world.brain.stopWork(project, {}, 'owner'); return false; },
  'was saved': ({ world, kind, code, d }) => {
    const seat = session();
    const card = opens(world, kind, code, seat);
    assert.equal(world.brain.work.save(kind.client, { dispatch: d.id, session: seat }, { delivery: card.delivery, text: 'The list.\n' }).status, 'saved');
    return false;
  },
  'ended when nobody took it in time': ({ world, kind, d }) => { assert.equal(world.brain.work.ended(d.id, kind.stall), true); return false; },
  'ended when SPIRALMESH was closed and started again': ({ world }) => { world.restart(); return false; },
};
const EVERY = Object.keys(FATES);
const CASES = [
  ['Claude Code', 'Claude Code', EVERY], ['a Codex chat', 'a Codex chat', EVERY],
  ['Claude Code', 'a Codex chat', ['still waits', 'was stopped by the owner']], ['a Codex chat', 'Claude Code', ['still waits', 'was stopped by the owner']],
  ['a Codex run', 'a Codex chat', ['still waits', 'ended when nobody took it in time']], ['a Codex run', 'Claude Code', ['still waits', 'ended when nobody took it in time']],
];
for (const [first, second, fates] of CASES) for (const fate of fates)
  test('S23, rule 1: a task code is given out once. A hand-off for ' + first + ' that ' + fate + ' keeps its code: a hand-off of another project for ' + second +
    ', whose id would start with the same 8 characters, twice, is given the third id', t => {
    const world = place(t);
    const [one, two] = [KINDS[first], KINDS[second]];
    const older = approved(world, one);
    const kept = freshId();
    const code = kept.slice(0, 8);
    const d = handOut(world, older, one, [kept]);
    const stillOpens = FATES[fate]({ world, kind: one, project: older, code, d }) && one.window;
    const younger = approved(world, two);
    const fresh = freshId();
    const next = handOut(world, younger, two, [idWith(code), idWith(code), fresh]);
    assert.equal(next.id, fresh, 'the id with a code of its own');
    assert.deepEqual(sharedCodes(world), [], 'no two kept hand-offs carry one code');
    assert.equal(handOffs(world).find(row => row.id === kept).project, older, 'the first hand-off is kept, with its id');
    assert.equal(taskOf(world, younger).dispatch.code, fresh.slice(0, 8), 'the page shows the new code');
    // The first code opens its own task while that task still waits for its own kind, and never the other project's.
    const before = cardsMade(world);
    for (const kind of [KINDS['Claude Code'], KINDS['a Codex chat']]) {
      if (stillOpens && kind === one) assert.equal(opens(world, kind, code).project.id, older);
      else refuses(world, kind.client, code);
    }
    assert.equal(cardsMade(world), before + (stillOpens && fate === 'still waits' ? 1 : 0), "no card of the other project's task was made");
    assert.equal(opens(world, two, fresh.slice(0, 8)).project.id, younger, 'the new code opens the new task');
    assert.deepEqual([world.brain.integrity(older).ok, world.brain.integrity(younger).ok], [true, true]);
  });

test('S23, rule 1, inside one project: a task that is started again is not given the code of its own earlier hand-off', t => {
  const world = place(t);
  const kind = KINDS['Claude Code'];
  const id = approved(world, kind);
  const kept = freshId();
  handOut(world, id, kind, [kept]);
  world.restart();
  assert.deepEqual([taskOf(world, id).state, taskOf(world, id).reason], ['interrupted', 'WORKSPACE_RESTARTED']);
  world.brain.retryWork(id, { task: 'T1', attempt: 1 }, 'owner');
  const fresh = freshId();
  assert.equal(handOut(world, id, kind, [idWith(kept.slice(0, 8)), fresh]).id, fresh);
  assert.deepEqual(sharedCodes(world), []);
  refuses(world, 'claude', kept.slice(0, 8));
  assert.equal(opens(world, kind, fresh.slice(0, 8)).project.id, id);
  assert.equal(world.brain.integrity(id).ok, true);
});

// The stored workspace of tree 16ac2ab, copied row by row into a fresh store folder.
//   stored(t): the rows are put in with their own tables and triggers, and then this build starts on the folder, as it
//     does on a person's workspace after the update. The start rule (rule 3) has run.
//   stored(t, { beforeStart: true }): this build starts on an empty folder first, at the instant the stored workspace
//     started, so its first record (the starting goal) is the stored one to the byte; then the other rows are put in.
//     So every row is as tree 16ac2ab left it, and no start rule has run on it. Rule 2 is tested there, alone: after
//     a start, rule 3 leaves no task that is still to be done under a shared code, so rule 2 could not be seen to act.
function stored(t, { beforeStart = false } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'brain-task-code-once-stored-'));
  const file = path.join(dataDir, 'brain', 'brain.sqlite');
  const fill = (db, skip = () => false) => {
    for (const [table, list] of Object.entries(FIXTURE.tables))
      for (const row of list.filter(item => !skip(table, item))) {
        const names = Object.keys(row);
        const value = name => (row[name] !== null && typeof row[name] === 'object' ? Buffer.from(row[name].base64, 'base64') : row[name]);
        db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(value));
      }
  };
  if (beforeStart) {
    const first = { at: FIXTURE.tables.events[0].at };
    const world = place(t, dataDir, () => first.at ?? new Date().toISOString());
    const db = new DatabaseSync(file);
    try {
      const all = table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({ ...row }));
      // The store of this build has the tables and triggers of tree 16ac2ab, to the letter. It holds its first record,
      // the starting goal, which is the stored one to the byte, and nothing else.
      assert.deepEqual(db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()
        .map(row => ({ ...row })), FIXTURE.schema);
      const held = { events: [FIXTURE.tables.events[0]], goals: FIXTURE.tables.goals };
      assert.equal(FIXTURE.tables.goals.length, 1);
      for (const table of Object.keys(FIXTURE.tables)) assert.deepEqual(all(table), held[table] ?? [], table);
      fill(db, (table, row) => table === 'goals' || (table === 'events' && row.seq === 1));
      for (const table of Object.keys(FIXTURE.tables)) assert.deepEqual(all(table), FIXTURE.tables[table], table);
    } finally { db.close(); }
    first.at = null;
    return world;
  }
  mkdirSync(path.join(dataDir, 'brain'));
  const db = new DatabaseSync(file);
  for (const item of FIXTURE.schema.filter(entry => entry.type === 'table')) db.exec(item.sql);
  fill(db);
  for (const item of FIXTURE.schema.filter(entry => entry.type !== 'table')) db.exec(item.sql);
  db.close();
  return place(t, dataDir);
}
const beforeStart = t => stored(t, { beforeStart: true });
const PAIR = Object.fromEntries(Object.entries(FIXTURE.pairs).map(([name, pair]) => [name, { code: pair.code, ...Object.fromEntries(pair.members.map(m => [m.label, m])) }]));
const kindOf = member => Object.values(KINDS).find(kind => kind.route === member.route);
const KIND_NAME = { 'claude-session': 'a Claude Code window', 'codex-app': 'a Codex chat' };
// The holder of a stored hand-off, by the whole id: what its window or chat still has.
const holderSaves = (world, member, text = 'The list.\n') => {
  const card = world.brain.work.open(member.client, { dispatch: member.dispatch, session: member.session });
  assert.equal(card.project.id, member.project);
  return world.brain.work.save(member.client, { dispatch: member.dispatch, session: member.session }, { delivery: card.delivery, text });
};

test('S23, the stored workspace: the fixture is the store tree 16ac2ab wrote, and nine pairs of its hand-offs share a code', () => {
  assert.equal(FIXTURE.tree, '16ac2ab9a5a4ce9254abbe2d8c9da5f2b1850035');
  assert.deepEqual(Object.fromEntries(Object.entries(FIXTURE.pairs).map(([name, pair]) => [name, pair.members.map(m => [m.label, m.client, m.route, m.state].join(' '))])), {
    again: ['K1 claude claude-session ended', 'K2 claude claude-session opened'],
    againRung: ['L1 claude claude-session ended', 'L2 claude claude-session rung'],
    claude: ['A claude claude-session opened', 'B claude claude-session opened'],
    saved: ['C claude claude-session saved', 'D claude claude-session rung'],
    codex: ['E codex codex-app stopped', 'F codex codex-app opened'],
    cross: ['G claude claude-session opened', 'H codex codex-app opened'],
    bell: ['I codex codex-app stopped', 'J claude claude-session rung'],
    waits: ['M claude claude-session stopped', 'N claude claude-session reserved'],
    run: ['O claude claude-session stopped', 'Q codex codex-exec opened'] });
  assert.equal(new Set(Object.values(FIXTURE.pairs).map(pair => pair.code)).size, 9);
  for (const pair of Object.values(FIXTURE.pairs)) {
    assert.match(pair.code, TASK_CODE);
    assert.deepEqual(pair.members.map(m => taskCodeOf(m.dispatch)), [pair.code, pair.code]);
    assert.notEqual(pair.members[0].dispatch, pair.members[1].dispatch);
  }
  // Two pairs are inside one project: two hand-offs of one task. The other five are of two projects each.
  assert.deepEqual(Object.entries(FIXTURE.pairs).filter(([, pair]) => pair.members[0].project === pair.members[1].project).map(([name]) => name), ['again', 'againRung']);
  assert.deepEqual(FIXTURE.tables.work_dispatches.map(row => [row.id, row.state]).sort(),
    Object.values(FIXTURE.pairs).flatMap(pair => pair.members.map(m => [m.dispatch, m.state])).sort());
});

// ---- Rule 2, on the stored workspace before any start under this build.

test('S23, the stored workspace before a start: every row is as tree 16ac2ab wrote it, the history check passes, and this build writes on from there', t => {
  const world = beforeStart(t);
  for (const table of Object.keys(FIXTURE.tables)) assert.deepEqual(rows(world, `SELECT * FROM ${table} ORDER BY rowid`), FIXTURE.tables[table], table);
  assert.equal(sharedCodes(world).length, 9);
  assert.equal(world.brain.integrity('*').ok, true);
  // A step of the owner is written after the stored history, and the history check still passes.
  world.brain.stopWork(PAIR.claude.A.project, {}, 'owner');
  assert.equal(rows(world, 'SELECT count(*) AS n FROM events')[0].n > FIXTURE.tables.events.length, true);
  assert.deepEqual(rows(world, 'SELECT * FROM events ORDER BY seq').slice(0, FIXTURE.tables.events.length), FIXTURE.tables.events);
  assert.equal(world.brain.integrity('*').ok, true);
});

// Codex's rows of 2026-12-14 (mailbox 413a0932), on real stored hand-offs. The hand-off that is still current is open
// in a window that is gone, so in tree 16ac2ab a line with its code, typed in a new window, took it over.
const CLAUDE_CAUSES = {
  'both are current': () => {},
  'the first was stopped by the owner': ({ world, A }) => { world.brain.stopWork(A.project, {}, 'owner'); },
  'the first was saved': ({ world, A }) => { assert.equal(holderSaves(world, A).status, 'saved'); },
  'the first ended with no result in time': ({ world, A }) => { assert.equal(world.brain.work.ended(A.dispatch, 'NO_RESULT_IN_TIME'), true); },
};
for (const cause of Object.keys(CLAUDE_CAUSES))
  test('S23, rule 2, two Claude Code hand-offs of two projects with one code, ' + cause + ': the code opens nothing, in a Claude Code window and in a Codex ' +
    'chat; no task card is made; the holder of the other one still saves it by the whole id', t => {
    const world = beforeStart(t);
    const { code, A, B } = PAIR.claude;
    CLAUDE_CAUSES[cause]({ world, A });
    const before = [cardsMade(world), JSON.stringify(taskOf(world, B.project))];
    refuses(world, 'claude', code);
    refuses(world, 'codex', code);
    assert.deepEqual([cardsMade(world), JSON.stringify(taskOf(world, B.project))], before, "the other project's task is as it was");
    // The window that holds B still has it: its line with no code shows it that task, and it saves it.
    assert.equal(world.brain.work.open('claude', { session: B.session }).project.id, B.project);
    assert.equal(holderSaves(world, B).status, 'saved');
    refuses(world, 'claude', code);
    assert.deepEqual([world.brain.integrity(A.project).ok, world.brain.integrity(B.project).ok], [true, true]);
  });

test('S23, rule 2, two Codex chat hand-offs with one code, the first stopped: the line of the stopped project opens nothing, where tree 16ac2ab opened the other ' +
  "project's task; the chat that holds that task still saves it", t => {
  const world = beforeStart(t);
  const { code, E, F } = PAIR.codex;
  assert.equal(world.brain.project(E.project).work.state, 'stopped');
  const before = [cardsMade(world), JSON.stringify(taskOf(world, F.project)), rows(world, "SELECT count(*) AS n FROM events WHERE kind = 'task-chat-changed'")[0].n];
  refuses(world, 'codex', code);
  refuses(world, 'claude', code);
  assert.deepEqual([cardsMade(world), JSON.stringify(taskOf(world, F.project)), rows(world, "SELECT count(*) AS n FROM events WHERE kind = 'task-chat-changed'")[0].n], before,
    'no chat took the task over');
  assert.equal(holderSaves(world, F).status, 'saved');
  assert.equal(world.brain.project(F.project).work.state, 'finished');
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, rule 2, a Claude Code hand-off and a Codex chat hand-off with one code: the code opens nothing in either, where tree 16ac2ab opened each in its own ' +
  'kind; both holders still save by the whole id', t => {
  const world = beforeStart(t);
  const { code, G, H } = PAIR.cross;
  const before = cardsMade(world);
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.equal(cardsMade(world), before);
  assert.equal(holderSaves(world, G).status, 'saved');
  assert.equal(holderSaves(world, H).status, 'saved');
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, rule 2 inside one project: a task that was started again under the code of its own earlier hand-off. The code opens nothing; the window that ' +
  'holds the task keeps it and saves it by the whole id', t => {
  const world = beforeStart(t);
  const { code, K1, K2 } = PAIR.again;
  assert.equal(K1.project, K2.project);
  const before = cardsMade(world);
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.equal(cardsMade(world), before);
  assert.equal(world.brain.work.open('claude', { session: K2.session }).project.id, K2.project);
  assert.equal(holderSaves(world, K2).status, 'saved');
  assert.equal(world.brain.integrity(K2.project).ok, true);
});

test('S23, rule 2 counts codes, not rings: a stopped hand-off of a Codex chat and a Claude Code hand-off that a window was rung for carry one code. The code ' +
  'opens nothing; the ring, which names its hand-off whole, still opens its own task and no other', t => {
  const world = beforeStart(t);
  const { code, J } = PAIR.bell;
  const before = cardsMade(world);
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.equal(cardsMade(world), before);
  assert.equal(world.brain.work.open('claude', { dispatch: J.dispatch, session: J.session }).project.id, J.project);
  assert.equal(cardsMade(world), before + 1);
  refuses(world, 'claude', code);
});

// Codex's finding in its plainest form (mailbox 413a0932): one project was stopped, and a task of another waits for a
// window under the same code. In tree 16ac2ab the line of the stopped project, typed in a new window, opened that task.
test('S23, rule 2, a stopped Claude Code hand-off and one that waits for a window with one code: the line of the stopped project opens nothing, where tree ' +
  "16ac2ab opened the other project's waiting task; no task card is made; a ring, which names its hand-off whole, still opens the waiting task", t => {
  const world = beforeStart(t);
  const { code, M, N } = PAIR.waits;
  assert.deepEqual([world.brain.project(M.project).work.state, taskOf(world, N.project).state, N.state], ['stopped', 'dispatched', 'reserved']);
  const before = [cardsMade(world), JSON.stringify(taskOf(world, N.project))];
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.deepEqual([cardsMade(world), JSON.stringify(taskOf(world, N.project))], before, 'the waiting task is as it was');
  const seat = session();
  assert.equal(world.brain.work.rung(N.dispatch, seat), true);
  assert.equal(world.brain.work.open('claude', { dispatch: N.dispatch, session: seat }).project.id, N.project);
  refuses(world, 'claude', code);
  assert.equal(world.brain.integrity('*').ok, true);
});

// ---- Rule 3: the start. What a person's workspace meets when SPIRALMESH starts after the update.
// The reason each kind ends with, and so the sentence the project page has for it (ui/app.js): a task that had not
// started ("SPIRALMESH restarted before task n started, so nothing ran", Continue the work), and a task that was being
// worked on ("... was working on task n when SPIRALMESH closed, and the result was not saved", Start task n again).
// Two of the stored hand-offs end at every start by the rules tree 16ac2ab had, as tasks that had not started: N, which
// waits for a window that was never rung, and Q, a Codex run that SPIRALMESH started itself. Under a shared code they
// end the same way, and once.
const endsAs = m => (!['reserved', 'rung', 'opened'].includes(m.state) ? undefined
  : m.route !== WORK_ROUTES.codex && m.state === 'opened' ? 'WORKSPACE_CLOSED' : 'WORKSPACE_RESTARTED');
const STILL_OPEN = Object.values(FIXTURE.pairs).flatMap(pair => pair.members).filter(m => endsAs(m));

test('S23, rule 3, the stored workspace starts under this build: every hand-off that was still open under a shared code is ended, once: one that waited for a ' +
  'window or was rung as a task that had not started, one that a window or a chat had open as a task that was being worked on, and a Codex run of ' +
  'SPIRALMESH itself as every such run ends at a start; the history check passes, nothing else that was kept is rewritten, and the finished receipt reads ' +
  'back as stored', t => {
  const world = stored(t);
  const whole = world.brain.integrity('*');
  assert.deepEqual([whole.ok, whole.chain.ok, whole.problems, Object.values(whole.projects)], [true, true, [], FIXTURE.tables.projects.map(() => true)]);
  assert.deepEqual(STILL_OPEN.map(m => m.label + ' ' + m.state).sort(), ['A opened', 'B opened', 'D rung', 'F opened', 'G opened', 'H opened', 'J rung', 'K2 opened', 'L2 rung', 'N reserved', 'Q opened']);
  const endOf = id => { const m = STILL_OPEN.find(item => item.dispatch === id); return m && endsAs(m); };
  // The history: every stored event is there, unchanged, and eleven were added, one for each of those hand-offs.
  const events = rows(world, 'SELECT * FROM events ORDER BY seq');
  assert.deepEqual(events.slice(0, FIXTURE.tables.events.length), FIXTURE.tables.events);
  const byProject = list => [...list].sort((a, b) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  assert.equal(new Set(STILL_OPEN.map(m => m.project)).size, 11, 'eleven projects, one hand-off each');
  assert.deepEqual(byProject(events.slice(FIXTURE.tables.events.length).map(event => [event.actor, event.kind, event.project, JSON.parse(event.body)])),
    byProject(STILL_OPEN.map(m => ['spiralmesh', 'task-interrupted', m.project, { task: 'T1', attempt: 1, dispatch: m.dispatch, reason: endsAs(m) }])));
  // The hand-offs: every row as stored, but the state and reason of those eleven. Their tasks wait for the owner.
  assert.deepEqual(handOffs(world), FIXTURE.tables.work_dispatches.map(row => (endOf(row.id) ? { ...row, state: 'ended', reason: endOf(row.id) } : row)));
  assert.deepEqual(rows(world, 'SELECT * FROM work_tasks ORDER BY rowid'), FIXTURE.tables.work_tasks.map(row =>
    (endOf(row.dispatch) ? { ...row, state: 'interrupted', reason: endOf(row.dispatch) } : row)));
  // So no hand-off that is still open carries a code that another kept hand-off carries.
  assert.deepEqual(rows(world, `SELECT id FROM work_dispatches d WHERE d.state IN ('reserved', 'started', 'rung', 'opened')
    AND (SELECT count(*) FROM work_dispatches o WHERE substr(o.id, 1, 8) = substr(d.id, 1, 8)) > 1`), []);
  // Everything else: approvals, plans, runs, task cards, saved results.
  for (const table of ['goals', 'projects', 'plans', 'decisions', 'work_runs', 'work_deliveries', 'work_files', 'work_reads'])
    assert.deepEqual(rows(world, `SELECT * FROM ${table} ORDER BY rowid`), FIXTURE.tables[table], table);
  assert.deepEqual(world.brain.workReceipt(FIXTURE.finished.project), FIXTURE.finished.receipt);
  assert.equal(FIXTURE.finished.receipt.steps[0].dispatch.id, PAIR.saved.C.dispatch, 'the receipt names the hand-off by the id it had');
  // Home lists each of those projects under Needs you, and no other for this reason.
  assert.deepEqual(world.brain.view().projects.filter(project => project.needsYou).map(project => project.id).sort(), [...new Set(STILL_OPEN.map(m => m.project))].sort());
  // A second start changes nothing more.
  world.restart();
  assert.equal(rows(world, 'SELECT count(*) AS n FROM events')[0].n, FIXTURE.tables.events.length + 11);
  assert.equal(world.brain.integrity('*').ok, true);
});

for (const m of STILL_OPEN.filter(item => item.route !== WORK_ROUTES.codex))
  test('S23, the start, hand-off ' + m.label + ' of the stored workspace (' + m.state + ' for ' + KIND_NAME[m.route] + '): after the start its task waits for the ' +
    'owner; the old code opens nothing, and the window or chat that had it opens and saves nothing more; started again under the same approval, the task gets a ' +
    'code no kept hand-off carries, and that code opens it', t => {
    const world = stored(t);
    const pair = Object.values(PAIR).find(item => Object.values(item).some(member => member?.dispatch === m.dispatch));
    assert.deepEqual([taskOf(world, m.project).state, taskOf(world, m.project).reason], ['interrupted', endsAs(m)]);
    refuses(world, 'claude', pair.code);
    refuses(world, 'codex', pair.code);
    // What its window or chat still has: the whole id of the hand-off, and its own session. (N had no window: any one.)
    const seat = m.session || session();
    assert.throws(() => world.brain.work.open(m.client, { dispatch: m.dispatch, session: seat }), STALE);
    assert.throws(() => world.brain.work.open(m.client, { session: seat }), { code: 'WORK_NOTHING_FOR_YOU' });
    const card = FIXTURE.tables.work_deliveries.find(row => row.dispatch === m.dispatch)?.id ?? 'a'.repeat(64);
    assert.throws(() => world.brain.work.save(m.client, { dispatch: m.dispatch, session: seat }, { delivery: card, text: 'The list.\n' }), { code: 'WORK_CHANGED_REOPEN' });
    assert.deepEqual([cardsMade(world), rows(world, 'SELECT count(*) AS n FROM work_files')[0].n], [FIXTURE.tables.work_deliveries.length, FIXTURE.tables.work_files.length]);
    // The owner's own step. No plan is approved again: the run and its approval are the stored ones.
    const run = rows(world, 'SELECT * FROM work_runs WHERE project = ?', m.project);
    world.brain.retryWork(m.project, { task: 'T1', attempt: 1 }, 'owner');
    const next = handOut(world, m.project);
    assert.deepEqual(rows(world, 'SELECT * FROM work_runs WHERE project = ?', m.project), run);
    assert.deepEqual([next.ai, next.route, next.attempt], [m.client, m.route, 1]);
    const fresh = taskCodeOf(next.id);
    assert.deepEqual(handOffs(world).filter(row => taskCodeOf(row.id) === fresh).map(row => row.id), [next.id], 'a code of its own');
    assert.equal(taskOf(world, m.project).dispatch.code, fresh, 'the page shows the new code');
    assert.equal(opens(world, kindOf(m), fresh).project.id, m.project);
    refuses(world, m.client, pair.code);
    // The other hand-off of the pair, if it had ended before, is what it was.
    for (const other of Object.values(pair).filter(member => member?.dispatch && !endsAs(member)))
      assert.deepEqual(handOffs(world).find(row => row.id === other.dispatch), FIXTURE.tables.work_dispatches.find(row => row.id === other.dispatch));
    assert.equal(world.brain.integrity('*').ok, true);
  });

test('S23, the start, hand-off Q of the stored workspace (open in a Codex run that SPIRALMESH started itself, under a shared code): it ends once, as every such ' +
  'run ends at a start; the old code opens nothing and the run that had it opens nothing more; started again, the task gets a code no kept hand-off carries', t => {
  const world = stored(t);
  const { code, Q } = PAIR.run;
  assert.deepEqual([taskOf(world, Q.project).state, taskOf(world, Q.project).reason], ['interrupted', 'WORKSPACE_RESTARTED']);
  assert.deepEqual(rows(world, "SELECT body FROM events WHERE kind = 'task-interrupted' AND project = ?", Q.project).map(row => JSON.parse(row.body).reason), ['WORKSPACE_RESTARTED']);
  refuses(world, 'claude', code);
  refuses(world, 'codex', code);
  assert.throws(() => world.brain.work.open('codex', { dispatch: Q.dispatch, tokenHash: Q.ticket }), error => /^WORK_/.test(error.code));
  assert.equal(cardsMade(world), FIXTURE.tables.work_deliveries.length);
  world.brain.retryWork(Q.project, { task: 'T1', attempt: 1 }, 'owner');
  const next = handOut(world, Q.project, KINDS['a Codex run']);
  assert.deepEqual([next.ai, next.route, next.attempt], ['codex', WORK_ROUTES.codex, 1]);
  assert.deepEqual(handOffs(world).filter(row => taskCodeOf(row.id) === taskCodeOf(next.id)).map(row => row.id), [next.id], 'a code of its own');
  assert.equal(world.brain.work.open('codex', { dispatch: next.id, tokenHash: sha('ticket ' + Q.project) }).project.id, Q.project);
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, the start rule counts what it ends, each hand-off once: called on the stored workspace before a start, it answers eleven, the state is what a ' +
  'start gives, and a second call answers none and writes nothing', t => {
  const world = beforeStart(t);
  assert.equal(world.brain.work.recover(), STILL_OPEN.length);
  assert.equal(STILL_OPEN.length, 11);
  const endOf = id => { const m = STILL_OPEN.find(item => item.dispatch === id); return m && endsAs(m); };
  assert.deepEqual(handOffs(world), FIXTURE.tables.work_dispatches.map(row => (endOf(row.id) ? { ...row, state: 'ended', reason: endOf(row.id) } : row)));
  const events = rows(world, 'SELECT count(*) AS n FROM events')[0].n;
  assert.equal(events, FIXTURE.tables.events.length + 11);
  assert.equal(world.brain.work.recover(), 0);
  assert.equal(rows(world, 'SELECT count(*) AS n FROM events')[0].n, events);
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, rule 3 acts alone: when the tasks that end at every start are out of the way (the owner stopped their projects), a start still ends the nine ' +
  'hand-offs that a window or a chat had under a shared code, and writes nothing else', t => {
  const world = beforeStart(t);
  const byOldRules = STILL_OPEN.filter(m => m.state === 'reserved' || m.route === WORK_ROUTES.codex);
  const byRule3 = STILL_OPEN.filter(m => !byOldRules.includes(m));
  assert.deepEqual([byOldRules.map(m => m.label).sort(), byRule3.length], [['N', 'Q'], 9]);
  for (const m of byOldRules) world.brain.stopWork(m.project, {}, 'owner');
  const before = rows(world, 'SELECT count(*) AS n FROM events')[0].n;
  world.restart();
  assert.equal(rows(world, 'SELECT count(*) AS n FROM events')[0].n, before + 9);
  for (const m of byRule3) {
    assert.deepEqual([taskOf(world, m.project).state, taskOf(world, m.project).reason], ['interrupted', endsAs(m)], m.label);
    assert.deepEqual(handOffs(world).filter(row => row.id === m.dispatch).map(row => [row.state, row.reason]), [['ended', endsAs(m)]], m.label);
  }
  assert.deepEqual(rows(world, "SELECT id FROM work_dispatches WHERE state IN ('reserved', 'started', 'rung', 'opened')"), []);
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, rule 3, to the end: the task of project F, which a Codex chat had open under a shared code, is started again, opened by its new code and saved. The ' +
  'project finishes with a receipt that counts both hand-offs and names the one that saved, and the history check passes', t => {
  const world = stored(t);
  const { F } = PAIR.codex;
  world.brain.retryWork(F.project, { task: 'T1', attempt: 1 }, 'owner');
  const next = handOut(world, F.project);
  const seat = session();
  const card = opens(world, KINDS['a Codex chat'], taskCodeOf(next.id), seat);
  assert.equal(world.brain.work.save('codex', { dispatch: next.id, session: seat }, { delivery: card.delivery, text: 'The songs.\n' }).status, 'saved');
  assert.equal(world.brain.project(F.project).work.state, 'finished');
  const receipt = world.brain.workReceipt(F.project);
  assert.deepEqual([receipt.format, receipt.dispatches, receipt.steps.length, receipt.steps[0].dispatch.id], ['spiralmesh-work-receipt/2', 2, 1, next.id]);
  assert.equal(world.brain.integrity('*').ok, true);
});

test('S23, rule 3 touches no other task: a window that was rung for a task whose code is its own keeps that bell through a restart, and a task that a window ' +
  'has opened stays open', t => {
  const world = place(t);
  const kind = KINDS['Claude Code'];
  const [rung, open] = [approved(world, kind), approved(world, kind)];
  const [dRung, dOpen] = [handOut(world, rung, kind), handOut(world, open, kind)];
  const [bell, holder] = [session(), session()];
  assert.equal(world.brain.work.rung(dRung.id, bell), true);
  opens(world, kind, taskCodeOf(dOpen.id), holder);
  const before = rows(world, 'SELECT count(*) AS n FROM events')[0].n;
  world.restart();
  assert.equal(rows(world, 'SELECT count(*) AS n FROM events')[0].n, before, 'the start wrote nothing');
  assert.deepEqual(handOffs(world).map(row => [row.id, row.state]), [[dRung.id, 'rung'], [dOpen.id, 'opened']]);
  assert.equal(world.brain.work.open('claude', { dispatch: dRung.id, session: bell }).project.id, rung);
  assert.equal(world.brain.work.open('claude', { session: holder }).project.id, open);
});

test('S23 (owed from the drill on S22): a call that names no task counts only tasks of its own route. While a Codex run that SPIRALMESH started holds a task, ' +
  'a Codex chat that names none is told there is nothing for it, not to pick a project', t => {
  const world = place(t);
  const id = approved(world, KINDS['a Codex run']);
  const d = handOut(world, id, KINDS['a Codex run']);
  assert.deepEqual([d.route, taskOf(world, id).state], ['codex-exec', 'dispatched']);
  assert.throws(() => world.brain.work.open('codex', { session: session() }), { code: 'WORK_NOTHING_FOR_YOU' });
  assert.throws(() => world.brain.work.open('claude', { session: session() }), { code: 'WORK_NOTHING_FOR_YOU' });
  // The control: a task that waits for a chat is counted, and a chat that holds none is told to pick.
  const chat = approved(world, KINDS['a Codex chat']);
  handOut(world, chat, KINDS['a Codex chat']);
  assert.throws(() => world.brain.work.open('codex', { session: session() }), { code: 'WORK_PICK_A_PROJECT' });
  assert.equal(cardsMade(world), 0);
});
