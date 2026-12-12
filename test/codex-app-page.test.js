// Route (ii) for SPIRALMESH Beta 1, candidate 4, stage 3 (THE_BRIDGE's item 4; Tally's rulings c, d, e, g and h): what the
// shipped page draws for Codex, drawn in a VM with no browser and no network, as test/b10-route-names.test.js draws it. A
// codex-app task never shows Starting Codex; the codex-exec words stay for that route only; a task that no Codex chat
// opened says so; and in Beta 1 the older shared-project screen offers neither a Start handoff nor an automatic hand-off,
// which the workspace would always refuse. The installed-browser journey test/browser-brain-codex-app.mjs checks the words
// on the live page. Invented content only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const pageSources = ['ui/developer-ui.js', 'ui/app.js'].map(read);
function draw(expression, values) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener() {}
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: () => new Element('div'),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    fetch: async () => { throw Error('This drawing makes no request.'); } });
  for (const source of pageSources) runInContext(source, context);
  Object.assign(context, structuredClone(values));
  return runInContext(expression, context);
}
// The text of a drawing (a string, an element, or a list of both), and the elements in it that match. A list drawn inside
// the VM is copied into this realm first, so assert.deepEqual compares plain lists.
const text = node => node === null || node === undefined || node === false ? '' : Array.isArray(node) ? Array.from(node, text).join('')
  : typeof node === 'object' ? text(node.kids) : String(node);
const all = (node, match) => node === null || typeof node !== 'object' ? [] : Array.isArray(node) ? Array.from(node).flatMap(kid => all(kid, match))
  : [...(match(node) ? [node] : []), ...all(node.kids, match)];

const LINE = 'Continue this project. Open your SPIRALMESH task with continue_this_project.';
const at = '2026-12-11T20:00:00.000Z';
// A working project whose task 1 (Claude Code) is done and whose task 2 is for Codex, on the route given.
const project = (route, task2) => ({ project: { id: 'P-0a1b2c3d' }, plan: { unchecked: [] },
  live: { claudeWindows: 0, codexRunning: 0, codexRoute: route, claudePending: null },
  work: { state: 'working', stall: { window: 10, result: 45 }, asks: [], takeovers: [], tasks: [
    { id: 'T1', position: 1, title: 'Write the brief', ai: 'claude', state: 'done', attempt: 1, files: [] },
    { id: 'T2', position: 2, title: 'Check the brief', ai: 'codex', attempt: 1, files: [], ...task2 }] } });
const next = (route, task2) => draw('workNext(view, {})', { view: project(route, task2) });

test('Route (ii) page: a codex-app task never shows Starting Codex: a task no Codex chat opened shows the line to type with Copy, an opened one says only what SPIRALMESH knows, one no chat opened in time says so, and the codex-exec words stay for that route', () => {
  const app = { route: 'codex-app', state: 'reserved', at };
  const waiting = next('codex-app', { state: 'dispatched', dispatch: app });
  assert.equal(text(waiting.text), 'Task 2 is for Codex. SPIRALMESH cannot start Codex or ring a Codex chat. In the Codex app, start a new chat in ' +
    'the SPIRALMESH Codex folder and type: ' + LINE + ' Copy If no Codex chat opens task 2 within 10 minutes, the backup named on the plan takes ' +
    'the task, or the task waits for you.');
  assert.deepEqual(all(waiting.text, node => node.tag === 'code').map(text), [LINE]);
  assert.deepEqual(all(waiting.text, node => node.tag === 'button').map(text), ['Copy']);
  const opened = next('codex-app', { state: 'dispatched', dispatch: { ...app, state: 'opened' } });
  assert.match(text(opened.text), /^Codex opened task 2 in a Codex chat \(handed over at [^)]+\) and has not saved a result yet\. If that chat stopped, type the line there again or in a new chat\.$/);
  assert.equal(text(opened.button), LINE + ' Copy');
  assert.equal(text(next('codex-app', { state: 'ready' }).text), 'Handing task 2 to Codex.');
  // Critique G2: a codex-app task that no Codex chat opened in the window time, whose backup could not take it.
  const late = next('codex-app', { state: 'interrupted', reason: 'CODEX_CHAT_NOT_OPEN', dispatch: app, takeover: { ok: false, code: 'BACKUP_WROTE_THE_WORK' } });
  assert.equal(text(late.text), 'No Codex chat opened task 2 within 10 minutes. Its backup wrote the work this task checks, and work is never ' +
    'checked by the AI that did it. Starting it again uses your plan again.');
  for (const shown of [waiting, opened, late, next('codex-app', { state: 'ready' })])
    assert.doesNotMatch(text(shown.text), /Starting Codex|is doing task|SPIRALMESH starts Codex/);
  // Critique C7: the task's own line on the codex-app route.
  const state = task => draw('workState(task)', { task: { ai: 'codex', state: 'dispatched', ...task } });
  assert.equal(state({ dispatch: app }), 'Waiting for your Codex chat');
  assert.equal(state({ dispatch: { ...app, state: 'opened' } }), 'With Codex');
  // Critique G2: the takeover line names the task that no Codex chat opened.
  assert.equal(draw("STALL_WHY(work, 'CODEX_CHAT_NOT_OPEN', 2)", { work: { stall: { window: 10, result: 45 } } }), 'no Codex chat opened task 2 within 10 minutes');
  // Ruling h: the codex-exec route, which only a stand-in launcher runs, keeps its own words.
  const exec = { route: 'codex-exec', state: 'reserved', at };
  assert.equal(text(next('codex-exec', { state: 'dispatched', dispatch: exec }).text), 'Starting Codex on task 2.');
  assert.equal(text(next('codex-exec', { state: 'ready' }).text), 'Starting Codex on task 2.');
  assert.match(text(next('codex-exec', { state: 'dispatched', dispatch: { ...exec, state: 'started' } }).text), /^Codex is doing task 2 now, on your ChatGPT plan/);
  assert.equal(state({ dispatch: exec }), 'Working on it now');
});

test('Route (ii) page: the refusals of the route (ii) routes read as plain lines, and a refused folder shows neither its path nor its file', () => {
  const said = data => draw('explain(data)', { data });
  const folder = 'C:\\Profile\\SPIRALMESH Codex';
  assert.equal(said({ error: 'BETA1_STARTS_NO_CODEX' }),
    'In this beta, SPIRALMESH does not start Codex. Codex works in your own Codex app: Team and setup says how.');
  assert.equal(said({ error: 'CODEX_FOLDER_FILE_DIFFERENT', detail: 'A different file is already there. SPIRALMESH changes no existing file. ' +
    'Choose another folder: ' + folder + '\\.codex\\config.toml' }), 'A different SPIRALMESH Codex settings file is already in that folder, maybe from ' +
    'an earlier SPIRALMESH. SPIRALMESH changes no existing file. Rename the folder SPIRALMESH Codex in your user folder, then press the button again.');
  assert.equal(said({ error: 'CODEX_FOLDER_NOT_MADE', detail: 'The first setup needs an empty folder: ' + folder }), 'SPIRALMESH could not make the ' +
    'SPIRALMESH Codex folder in your user folder, and no existing file was changed. If a folder named SPIRALMESH Codex is already there, rename ' +
    'that folder, then press the button again.');
  assert.equal(said({ error: 'SETUP_CONSENT' }), 'This setup step needs your confirmation on this page. Refresh the page, then press its button again.');
});

// The older shared-project screen, with Claude Code's saved draft assigned to Codex (invented).
const DRAFT = { path: 'checklist.md', sha256: 'a'.repeat(64), text: 'Checklist (invented).' };
const launch = { state: 'ready', available: true, client: 'codex', path: DRAFT.path, sourceSha256: DRAFT.sha256, assignmentId: 'b'.repeat(64),
  revision: 'c'.repeat(64), billing: 'Your ChatGPT plan in Codex.' };
const shared = { launch, accepted: null, automatic: null, stopped: false, submissions: [], drafts: [DRAFT],
  context: { limits: { stop: 'unverified' }, project: { status: 'active' } },
  continuation: { from: 'claude', to: 'codex', path: DRAFT.path, sourceSha256: DRAFT.sha256, assignmentId: launch.assignmentId, revision: launch.revision, checks: [] } };

test('Route (ii) page: in Beta 1 the older shared-project screen shows no Start handoff and offers no automatic hand-off, only one line that points to Team and setup; outside Beta 1 both stay', () => {
  const start = beta1 => draw('S.state = state; sharedHandoffControl(snapshot)', { state: { beta1 }, snapshot: shared });
  const inBeta1 = start(true);
  assert.equal(text(inBeta1), 'In this beta, SPIRALMESH does not start Codex. Team and setup says how Codex works in your own Codex app.');
  assert.deepEqual(all(inBeta1, node => node.tag === 'button'), []);
  assert.deepEqual(all(start(false), node => node.tag === 'button').map(text), ['Start handoff']);
  // The form for new work after an accepted result: Beta 1 refuses an automatic hand-off up front, so it is not offered.
  const routes = beta1 => all(draw('S.state = state; freshAssignmentForm(snapshot)', { state: { beta1 }, snapshot: { ...shared, accepted: { path: DRAFT.path } } }),
    node => node.tag === 'select' && node.attrs.id === 'assignment-route').flatMap(select => all(select, node => node.tag === 'option').map(text));
  assert.deepEqual(routes(true), ['Choose when to start']);
  assert.deepEqual(routes(false), ['Choose when to start', 'One automatic handoff']);
});

// Tally's ruling F2: a labeled action that is due needs the person. The work chip is drawn with the line workNext gives for the
// same view, as the work panel draws them.
const chipOf = view => text(draw('workChip(view, workNext(view, {}))', { view }));
const claudeTask = (live, dispatch) => ({ ...project('codex-app', { ai: 'claude', state: 'dispatched', dispatch: { route: 'claude-session', at, ...dispatch } }),
  live: { claudeWindows: 0, codexRunning: 0, codexRoute: 'codex-app', claudePending: null, ...live } });

test('Route (ii) page: a labeled action that is due needs the person: the work chip says Needs you while a codex-app task waits for the line typed in a Codex chat and while Open Claude Code shows; it says Working once a chat or a window has the task, and for a Codex run on the codex-exec route; Home gives the task number and the line with Copy', () => {
  const app = { route: 'codex-app', state: 'reserved', at };
  assert.equal(chipOf(project('codex-app', { state: 'dispatched', dispatch: app })), 'Needs you', 'no Codex chat opened task 2 yet');
  assert.equal(chipOf(project('codex-app', { state: 'dispatched', dispatch: { ...app, state: 'opened' } })), 'Working', 'a Codex chat opened task 2');
  // Never on the codex-exec route, where SPIRALMESH starts the Codex run itself.
  for (const state of ['reserved', 'started', 'opened'])
    assert.equal(chipOf(project('codex-exec', { state: 'dispatched', dispatch: { route: 'codex-exec', state, at } })), 'Working', 'codex-exec ' + state);
  // Claude Code: Needs you while the Open Claude Code button shows, with or without a window that was opened and has not
  // connected yet.
  assert.equal(chipOf(claudeTask({}, { state: 'reserved' })), 'Needs you', 'no Claude Code window is open');
  assert.equal(chipOf(claudeTask({ claudePending: at }, { state: 'reserved' })), 'Needs you', 'the window that was opened has not connected');
  // Working while the window opens (no button), once a window was rung for the task, and once a window holds it.
  assert.equal(text(draw('S.claudeOpening = Date.now(); workChip(view, workNext(view, {}))', { view: claudeTask({}, { state: 'reserved' }) })), 'Working',
    'Claude Code is opening');
  assert.equal(chipOf(claudeTask({ claudeWindows: 1 }, { state: 'rung' })), 'Working', 'a window was rung');
  assert.equal(chipOf(claudeTask({ claudeWindows: 1 }, { state: 'opened' })), 'Working', 'a window holds the task');
  // Home names the Codex task that waits for the line, and gives the line with Copy.
  const home = draw('codexWaitLine(2)', {});
  assert.equal(text(home), 'Task 2 is for Codex. In the Codex app, start a new chat in the SPIRALMESH Codex folder and type: ' + LINE + ' Copy');
  assert.deepEqual(all(home, node => node.tag === 'code').map(text), [LINE]);
  assert.deepEqual(all(home, node => node.tag === 'button').map(text), ['Copy']);
});

// Tally's ruling F1 and its review: the approve card's first item, drawn for each route, with Codex in the plan as the AI that
// does a task, as a backup only, or not at all.
test("Route (ii) page: the approve card's first item says how each task starts: on the codex-app route a Claude Code task in the window the person opens from this screen and, when Codex has a task as the work AI or the backup, a Codex task when the person types the line; the codex-exec words stay", () => {
  const plan = (...pairs) => ({ tasks: pairs.map(([ai, backup]) => ({ ai, ...(backup ? { backup } : {}) })) });
  const starts = (route, made) => draw('approveStarts(live, plan)', { live: route ? { codexRoute: route } : null, plan: made });
  const withCodex = 'Approving lets these tasks run in order, and nothing outside them. A Claude Code task starts in the Claude Code window you ' +
    'open from this screen, as soon as the tasks before it are saved; a Codex task starts when you type the line in a Codex chat. You copy no ' +
    'work between AIs.';
  const claudeOnly = 'Approving lets these tasks run in order, and nothing outside them. A Claude Code task starts in the Claude Code window ' +
    'you open from this screen, as soon as the tasks before it are saved. You copy no work between AIs.';
  const exec = 'Approving starts these tasks in order, and nothing outside them. Each task starts as soon as the tasks before it are saved. ' +
    'You copy nothing.';
  assert.equal(starts('codex-app', plan(['claude'], ['codex'])), withCodex, 'Codex does task 2');
  assert.equal(starts('codex-app', plan(['claude', 'codex'])), withCodex, 'Codex is the backup only');
  assert.equal(starts('codex-app', plan(['claude'], ['claude'])), claudeOnly, 'no Codex in the plan');
  assert.equal(starts(null, plan(['claude'], ['codex'])), withCodex, 'a window with no runner shows Beta 1 words');
  assert.equal(starts('codex-exec', plan(['claude'], ['codex'])), exec, 'the codex-exec route');
  assert.equal(starts('codex-exec', plan(['claude'])), exec, 'the codex-exec route, no Codex');
});

// Tally's ruling F4: the older shared-project screen, which the Shared project button still opens in Beta 1.
test('Route (ii) page: in Beta 1 the older shared-project screen names the hand-off, not starting Codex, and shows the plain line for BETA1_STARTS_NO_CODEX instead of its code; outside Beta 1 its words stay', () => {
  const guided = beta1 => text(draw('S.state = state; freshAssignmentForm(snapshot)', { state: { beta1 }, snapshot: { ...shared, accepted: { path: DRAFT.path } } }));
  assert.ok(guided(true).includes('You can review the assignment and choose your plan before the hand-off.'));
  assert.doesNotMatch(guided(true), /starting Codex/);
  assert.ok(guided(false).includes('You can review the assignment and choose your plan before starting Codex.'));
  // An automatic hand-off approved outside Beta 1 that ended blocked once the folder opened as Beta 1.
  const blocked = { ...shared, launch: null, automatic: { state: 'blocked', reason: 'BETA1_STARTS_NO_CODEX', approvalId: 'd'.repeat(64) },
    context: { ...shared.context, work: {}, memory: {}, project: { status: 'active', title: 'Pack for the trip (invented)',
      goal: 'A packing list for the trip. Only you can change that goal.', decisions: [], requirements: [] } } };
  const screen = automatic => text(draw('S.state = state; S.sharedOpen = false; S.sharedProject = snapshot; viewSharedProject()',
    { state: { beta1: true }, snapshot: { ...blocked, automatic: { ...blocked.automatic, ...automatic } } }));
  const shown = screen({});
  assert.ok(shown.includes('The workspace could not start this handoff.'), shown);
  assert.ok(shown.includes('In this beta, SPIRALMESH does not start Codex. Codex works in your own Codex app: Team and setup says how.'), shown);
  assert.doesNotMatch(shown, /BETA1_STARTS_NO_CODEX/);
  // Another reason keeps its own words there.
  assert.ok(screen({ reason: 'The approval was used once already (invented).' }).includes('The approval was used once already (invented).'));
});
