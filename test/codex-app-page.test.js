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
    // Beta 1.1: the handler is kept, so a test can press a drawn button (the Copy beside a typed line, Open Claude Code).
    addEventListener(type, handler) { (this.on ??= {})[type] = handler; }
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
// Beta 1.1 (design 1, R2): the line the person types in the Claude Code window, once for each Claude Code task.
const CLAUDE_LINE = 'Continue this project';
// S15: the numbered steps. The text of a drawing joins its parts with nothing between them, so a list reads as one run.
const FIND = 'On the taskbar at the bottom of your screen, click the window named SPIRALMESH Claude. Look for the spiral icon, or hold the mouse over an icon to read its name. It is its own window, not the Claude desktop app.';
const BACK = 'Press Enter. Then come back to this page: it updates by itself.';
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
  assert.equal(text(waiting.text), 'Task 2 is for Codex. SPIRALMESH cannot start Codex or ring a Codex chat. Do these 3 steps:' +
    'Open the Codex app and start a new chat in the SPIRALMESH Codex folder. If the app does not show that folder yet, Team and setup says how to open it.' +
    'Type this line in that chat: ' + LINE + ' Copy' + BACK + 'If no Codex chat opens task 2 within 10 minutes, the backup named on the plan takes ' +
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
    'checked by the AI that did it. Starting it again uses your ChatGPT plan again.');
  // S10: for a Claude Code task the words name the account Claude Code is signed in with, which may be no plan.
  assert.equal(text(next('codex-app', { ai: 'claude', state: 'interrupted', reason: 'CLAUDE_WINDOW_NOT_OPEN', dispatch: { route: 'claude-session', state: 'reserved', at },
    takeover: { ok: false, code: 'BACKUP_WROTE_THE_WORK' } }).text), 'No Claude Code window opened task 2 within 10 minutes. Its backup wrote the work this task checks, ' +
    'and work is never checked by the AI that did it. Starting it again uses the account your Claude Code is signed in with again.');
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

// Beta 1.1, slice S5 (design 1, R7): the earlier workbench's two routes that reach its Claude Code Start answer
// BETA1_STARTS_NO_CLAUDE in Beta 1 (test/beta1-starts-no-claude.test.js). The page words that code as it words the Codex one.
test('Beta 1.1 S5 page: the refusal BETA1_STARTS_NO_CLAUDE reads as a plain line that points to the window opened from the project and to Team and setup, not as its code', () => {
  assert.equal(draw('explain(data)', { data: { error: 'BETA1_STARTS_NO_CLAUDE' } }),
    'In this beta, SPIRALMESH does not start Claude Code for a job. Claude Code works in the window you open from your project: Team and setup says how.');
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

// Beta 1.1 (design 1, R5): a Claude Code task that no window has opened needs the person too, since by default no window is rung
// and the task starts only with the line typed in the window. So the chip says Needs you in every state before a window opened
// the task, also while the window opens and, with the developer option, while a window is rung; before Beta 1.1 the last two
// said Working.
test('Route (ii) page: a labeled action that is due needs the person: the work chip says Needs you while a codex-app task waits for the line typed in a Codex chat, and for a Claude Code task until a Claude Code window opened it (no window, a window not connected, a window opening, a window open, a window rung); it says Working once a chat or a window opened the task, and for a Codex run on the codex-exec route; Home gives the task number and the line with Copy for either AI', () => {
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
  // Needs you while the window opens (no button) and while a window is open that has not opened the task: the line is due.
  const openingChip = live => text(draw('S.claudeOpening = Date.now(); workChip(view, workNext(view, {}))', { view: claudeTask(live, { state: 'reserved' }) }));
  assert.equal(openingChip({}), 'Needs you', 'Claude Code is opening');
  assert.equal(chipOf(claudeTask({ claudeWindows: 1 }, { state: 'reserved' })), 'Needs you', 'a window is open and has not opened the task');
  // The developer option (the ring): Needs you in the same states. S8: what an open window asked for decides, not the option,
  // so the cases are a window that asked to be rung (about to be rung, rung) and, with the option on, a window that opened
  // plain because the person's own switches keep the ring off.
  const ringWindow = { claudeWindows: 1, claudeRingWindows: 1, claudeRing: true };
  assert.equal(openingChip({ claudeRing: true }), 'Needs you', 'Claude Code is opening, with the option');
  assert.equal(chipOf(claudeTask(ringWindow, { state: 'reserved' })), 'Needs you', 'a window is about to be rung');
  assert.equal(chipOf(claudeTask(ringWindow, { state: 'rung' })), 'Needs you', 'a window was rung');
  assert.equal(chipOf(claudeTask({ claudeWindows: 1, claudeRing: true }, { state: 'reserved' })), 'Needs you', 'the option is on and the window opened plain');
  // Working once a window opened the task, with or without the ring.
  assert.equal(chipOf(claudeTask({ claudeWindows: 1 }, { state: 'opened' })), 'Working', 'a window opened the task');
  assert.equal(chipOf(claudeTask(ringWindow, { state: 'opened' })), 'Working', 'a window opened the task, with the ring');
  // Home names the Codex task that waits for the line, and gives the line with Copy.
  const home = draw('codexWaitLine(2)', {});
  assert.equal(text(home), 'Task 2 is for Codex. In the Codex app, start a new chat in the SPIRALMESH Codex folder and type: ' + LINE + ' Copy');
  assert.deepEqual(all(home, node => node.tag === 'code').map(text), [LINE]);
  assert.deepEqual(all(home, node => node.tag === 'button').map(text), ['Copy']);
  // Beta 1.1: and the Claude Code task that waits for its line, with that line and Copy.
  const claudeHome = draw('claudeWaitLine(1)', {});
  assert.equal(text(claudeHome), 'Task 1 is for Claude Code. Open the project, press Open Claude Code if no SPIRALMESH Claude window is open, then type in ' +
    'that window: ' + CLAUDE_LINE + ' Copy');
  assert.deepEqual(all(claudeHome, node => node.tag === 'code').map(text), [CLAUDE_LINE]);
  assert.deepEqual(all(claudeHome, node => node.tag === 'button').map(text), ['Copy']);
});

// Beta 1.1 (design 1, R2 and R5). What the top line of The work says for a Claude Code task, state by state, as the default
// workspace draws it: no ring, no warning about channels, and the line to type with Copy until a window opened the task.
const PAUSED = 'If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it.';
const TASKBAR = 'That window is on your taskbar as SPIRALMESH Claude.';
const CHOICE = 'When Claude Code shows the warning about development channels, choose "I am using this for local development".';
const RING_WORDS = /ringing|Ringing|rang |Ring Claude Code again|warning|development channels|press the button/;
// S8: with the developer option, what the screen adds before a window connects, since that window may open plain.
const NO_WARNING = 'If it shows no warning, your own settings keep the ring off for that window: click into it and type: ';
// S22: the toast names no line of its own: the line to type is the one this page shows, which ends with the task code.
const NO_WARNING_SAID = 'If it shows no warning, your own settings keep the ring off for that window: type the line this page shows in it.';
const claudeNext = (live, dispatch, setup = '') => draw(setup + 'workNext(view, {})', { view: claudeTask(live, dispatch) });
const lineIn = shown => [all(shown.text, node => node.tag === 'code').map(text), all(shown.text, node => node.tag === 'button').map(text)];
const buttonsOf = shown => all(shown.button, node => node.tag === 'button').map(text);

test('Beta 1.1 page: by default every line for a Claude Code task that no window has opened gives Continue this project with Copy and needs the person, and no line speaks of a ring, a warning or Ring Claude Code again', () => {
  const none = claudeNext({}, { state: 'reserved' });
  assert.equal(text(none.text), 'Claude Code has task 2. Do these 3 steps:Press Open Claude Code below. A new window named SPIRALMESH Claude opens on your own ' +
    'Claude Code sign-in. Wait until it shows Claude Code.Type this line in that window: ' + CLAUDE_LINE + ' Copy' + BACK);
  assert.deepEqual([none.needs, none.due, buttonsOf(none)], [true, 'T2', ['Open Claude Code']], 'no window');
  const pending = claudeNext({ claudePending: at }, { state: 'reserved' });
  assert.match(text(pending.text), new RegExp('^The Claude Code window you opened at \\S.* has not connected yet\\. If it first names who pays and asks for Enter, press Enter alone there\\. When it shows Claude Code, click into it ' +
    'and type: ' + CLAUDE_LINE + ' Copy ' + PAUSED.replace(/\./g, '\\.') + ' The 10-minute limit for task 2 does not run while that window has not ' +
    'connected; the 45-minute limit still does\\. ' + TASKBAR.replace(/\./g, '\\.') + '$'));
  assert.deepEqual([pending.needs, pending.due, buttonsOf(pending)], [true, 'T2', ['Open Claude Code']], 'a window that has not connected');
  const opening = claudeNext({}, { state: 'reserved' }, 'S.claudeOpening = Date.now(); ');
  assert.equal(text(opening.text), 'Claude Code is opening in a new window. When the window is ready, click into it and type: ' + CLAUDE_LINE + ' Copy ' +
    PAUSED + ' ' + TASKBAR);
  assert.deepEqual([opening.needs, opening.due, buttonsOf(opening)], [true, 'T2', []], 'a window opening');
  const open = claudeNext({ claudeWindows: 1 }, { state: 'reserved' });
  assert.equal(text(open.text), 'Task 2 is for Claude Code. SPIRALMESH does not ring your Claude Code window. Do these 3 steps:' + FIND +
    'Type this line in that window: ' + CLAUDE_LINE + ' Copy' + BACK + PAUSED + ' If no Claude Code window opens task 2 within 10 minutes, the backup named on ' +
    'the plan takes the task, or the task waits for you.');
  assert.deepEqual([open.needs, open.due, buttonsOf(open)], [true, 'T2', []], 'a window open that has not opened the task');
  const opened = claudeNext({ claudeWindows: 1 }, { state: 'opened' });
  assert.match(text(opened.text), new RegExp('^Claude Code opened task 2 in your Claude Code window and has not saved a result yet \\(handed over at [^)]+\\)\\. ' +
    PAUSED.replace(/\./g, '\\.') + ' If the window shows that it stopped, click into the window and type: ' + CLAUDE_LINE + ' Copy$'));
  assert.deepEqual([opened.needs, opened.due, buttonsOf(opened)], [undefined, undefined, []], 'a window opened the task');
  for (const [name, shown] of Object.entries({ none, pending, opening, open, opened })) {
    assert.deepEqual(lineIn(shown), [[CLAUDE_LINE], ['Copy']], name + ': the line once, with one Copy');
    assert.doesNotMatch(text(shown.text) + ' ' + buttonsOf(shown).join(' '), RING_WORDS, name);
  }
  // S8: a hand-off can stay rung while no open window asks to be rung (the window that was rung is gone and a plain one is
  // open): the screen gives the typed-line words and offers no ring.
  const rung = claudeNext({ claudeWindows: 1 }, { state: 'rung' });
  assert.equal(text(rung.text), text(open.text));
  assert.deepEqual([rung.needs, rung.due, buttonsOf(rung)], [true, 'T2', []]);
  // S8 (Codex's condition, RMSG-23bb9b94): the developer option is on, and the window that connected opened plain because the
  // person's own switches keep Claude Code's channels off. No open window asked to be rung, so every line is the typed-line
  // one, word for word, and nothing offers a ring.
  for (const [state, plainShown] of [['reserved', open], ['rung', open], ['opened', opened]]) {
    const shown = claudeNext({ claudeRing: true, claudeWindows: 1 }, { state });
    assert.equal(text(shown.text), text(plainShown.text), 'the option on, a plain window, ' + state);
    assert.deepEqual([shown.needs, shown.due, buttonsOf(shown), lineIn(shown)], [plainShown.needs, plainShown.due, [], [[CLAUDE_LINE], ['Copy']]], state);
    assert.doesNotMatch(text(shown.text), RING_WORDS, state);
  }
  // The toast of Open Claude Code names no warning either.
  const toasts = live => Array.from(draw('said = []; act = (fn, ok) => { said.push(ok); }; for (const live of lives) { view.live = { ...view.live, ...live }; ' +
    'workNext(view, {}).button.on.click(); } said', { view: claudeTask({}, { state: 'reserved' }), lives: [{}, { claudePending: at }].map(one => ({ ...one, ...live })) }));
  assert.deepEqual(toasts({}), Array(2).fill('Claude Code is opening in a new window. ' + PAUSED + ' ' + TASKBAR));
  // S8: with the option, nobody knows before the window connects whether Claude Code will show the warning, so the toast
  // says what to do either way.
  assert.deepEqual(toasts({ claudeRing: true }), Array(2).fill('Claude Code is opening in a new window. ' + CHOICE + ' ' + NO_WARNING_SAID + ' ' + PAUSED + ' ' + TASKBAR));
});

// S8 (Codex's condition, RMSG-23bb9b94): the ring words follow the window that is really there. The option (live.claudeRing)
// decides only the words before a window connects; the ringing lines and Ring Claude Code again show only while an open
// window asked to be rung (live.claudeRingWindows).
test('Beta 1.1 page: with the developer option, before a window connects the screen gives the choice on the warning and what to do if no warning shows; the ringing lines and Ring Claude Code again show only while an open window asked to be rung in a workspace that runs with the option', () => {
  const asked = { claudeRing: true };
  const none = claudeNext(asked, { state: 'reserved' });
  assert.equal(text(none.text), 'Claude Code has task 2. Do these 3 steps:Press Open Claude Code below. A new window named SPIRALMESH Claude opens on your own ' +
    'Claude Code sign-in. Wait until it shows Claude Code.Type this line in that window: ' + CLAUDE_LINE + ' Copy' + BACK);
  const pending = claudeNext({ ...asked, claudePending: at }, { state: 'reserved' });
  assert.match(text(pending.text), new RegExp('^The Claude Code window you opened at \\S.* has not connected yet\\. It may be waiting for your answer to the ' +
    'warning\\. ' + CHOICE.replace(/\./g, '\\.') + ' ' + NO_WARNING + CLAUDE_LINE + ' Copy ' + PAUSED.replace(/\./g, '\\.') + ' The 10-minute limit for task 2 does not run while that window has ' +
    'not connected; the 45-minute limit still does\\. ' + TASKBAR.replace(/\./g, '\\.') + '$'));
  assert.deepEqual([pending.needs, pending.due, buttonsOf(pending), lineIn(pending)], [true, 'T2', ['Open Claude Code'], [[CLAUDE_LINE], ['Copy']]]);
  const opening = claudeNext(asked, { state: 'reserved' }, 'S.claudeOpening = Date.now(); ');
  assert.equal(text(opening.text), 'Claude Code is opening in a new window. ' + CHOICE + ' ' + NO_WARNING + CLAUDE_LINE + ' Copy ' + PAUSED + ' ' + TASKBAR);
  assert.deepEqual([opening.needs, opening.due, lineIn(opening)], [true, 'T2', [[CLAUDE_LINE], ['Copy']]]);
  // S11: without the option the workspace rings no window (S10) and refuses Ring again, so a count of ring windows without
  // the option draws the typed line, with no ring words and no button that would be refused.
  for (const state of ['reserved', 'rung', 'opened']) {
    const without = claudeNext({ claudeWindows: 1, claudeRingWindows: 1 }, { state });
    assert.deepEqual(buttonsOf(without), [], 'without the option, ' + state);
    assert.doesNotMatch(text(without.text) + ' ' + buttonsOf(without).join(' '), RING_WORDS, 'without the option, ' + state);
  }
  // An open window asked to be rung, in a workspace that runs with the option: Beta 1's ring words, also beside a plain window.
  for (const ring of [{ claudeRing: true, claudeWindows: 1, claudeRingWindows: 1 }, { claudeRing: true, claudeWindows: 2, claudeRingWindows: 1 }]) {
    const about = claudeNext(ring, { state: 'reserved' });
    assert.equal(text(about.text), 'Ringing your Claude Code window for task 2.');
    assert.deepEqual([about.needs, about.due, buttonsOf(about)], [true, 'T2', []]);
    const rung = claudeNext(ring, { state: 'rung' });
    assert.equal(text(rung.text), 'SPIRALMESH is ringing your Claude Code window for task 2, again every 25 seconds, and the window has not taken it yet. ' +
      CHOICE + ' ' + PAUSED + ' If the window shows nothing after a minute, click into it and type: Continue this project Copy');
    assert.deepEqual([rung.needs, rung.due, buttonsOf(rung)], [true, 'T2', ['Ring Claude Code again']]);
    // S22: the ring lines give the line as every other line does, with Copy and ending with the hand-off's task code. A
    // line with no code opens no new task, so no screen line gives one where the workspace gave a code.
    const coded = CLAUDE_LINE + '. Task code ab12cd34';
    assert.deepEqual(lineIn(claudeNext(ring, { state: 'rung', code: 'ab12cd34' })), [[coded], ['Copy']]);
    assert.deepEqual(lineIn(claudeNext(ring, { state: 'opened', code: 'ab12cd34' })), [[coded], ['Copy']]);
    assert.ok(text(claudeNext(ring, { state: 'opened', code: 'ab12cd34' }).text).endsWith(' press the button, or click into the window and type: ' + coded + ' Copy'));
    const opened = claudeNext(ring, { state: 'opened' });
    assert.match(text(opened.text), new RegExp('^Claude Code opened task 2 in your Claude Code window and has not saved a result yet \\(handed over at [^)]+\\)\\. ' +
      PAUSED.replace(/\./g, '\\.') + ' If the window shows that it stopped, press the button, or click into the window and type: Continue this project Copy$'));
    assert.deepEqual([opened.needs, opened.due, buttonsOf(opened), lineIn(opened)], [undefined, undefined, ['Ring Claude Code again'], [[CLAUDE_LINE], ['Copy']]]);
  }
});

// S10 (the review of S2, finding 1): the window that opened a Claude Code task is gone (live.claudeUnheld, from the runner).
test('S10 page: when the window that opened a Claude Code task is gone, the top line says so, needs the person and gives the line with Copy; a gone window of another project or task changes nothing', () => {
  const unheld = [{ project: 'P-0a1b2c3d', task: 'T2', position: 2 }];
  const gone = claudeNext({ claudeWindows: 1, claudeUnheld: unheld }, { state: 'opened' });
  assert.equal(text(gone.text), 'The Claude Code window that opened task 2 is gone, and no result was saved. Click into a Claude Code window (on your taskbar ' +
    'as SPIRALMESH Claude) and type: ' + CLAUDE_LINE + ' Copy That window takes task 2 and reads your files again itself. ' + PAUSED);
  assert.deepEqual([gone.needs, gone.due, buttonsOf(gone), lineIn(gone)], [true, 'T2', [], [[CLAUDE_LINE], ['Copy']]]);
  assert.equal(chipOf(claudeTask({ claudeWindows: 1, claudeUnheld: unheld }, { state: 'opened' })), 'Needs you');
  assert.doesNotMatch(text(gone.text), RING_WORDS);
  for (const other of [[{ project: 'P-ffffffff', task: 'T2', position: 2 }], [{ project: 'P-0a1b2c3d', task: 'T9', position: 9 }], [], undefined]) {
    const held = claudeNext({ claudeWindows: 1, ...(other ? { claudeUnheld: other } : {}) }, { state: 'opened' });
    assert.match(text(held.text), /^Claude Code opened task 2 in your Claude Code window and has not saved a result yet /, JSON.stringify(other));
    assert.deepEqual([held.needs, held.due], [undefined, undefined], JSON.stringify(other));
  }
  // The list is about tasks a window opened. A task no window opened keeps its own line.
  const reserved = claudeNext({ claudeWindows: 1, claudeUnheld: unheld }, { state: 'reserved' });
  assert.match(text(reserved.text), /^Task 2 is for Claude Code\. SPIRALMESH does not ring your Claude Code window\. /);
  // With no window open at all, the line is the one that offers Open Claude Code, as before.
  const none = claudeNext({ claudeWindows: 0, claudeUnheld: unheld }, { state: 'opened' });
  assert.deepEqual(buttonsOf(none), ['Open Claude Code']);
});

// Beta 1.1: Copy copies the line beside it, whichever AI the line is for.
test('Beta 1.1 page: Copy beside a typed line copies that line: Continue this project for Claude Code, the Codex line for Codex', async () => {
  const copied = async expression => {
    const [line, kept] = draw('kept = []; navigator = { clipboard: { writeText: async value => { kept.push(value); } } }; toast = () => {}; [' + expression + ', kept]', {});
    const [copy] = all(line, node => node.tag === 'button');
    await copy.on.click();
    return [all(line, node => node.tag === 'code').map(text), Array.from(kept)];
  };
  assert.deepEqual(await copied('claudeLine()'), [[CLAUDE_LINE], [CLAUDE_LINE]]);
  assert.deepEqual(await copied('codexLine()'), [[LINE], [LINE]]);
  assert.deepEqual(await copied('claudeWaitLine(3)'), [[CLAUDE_LINE], [CLAUDE_LINE]]);
  assert.equal(CLAUDE_LINE, 'Continue this project');
});

// Beta 1.1 (design 1, R5): the task's own words on its chip and its progress stop.
test('Beta 1.1 page: a Claude Code task says Waiting for your Claude Code window until a window opened it, then With Claude Code', () => {
  const state = dispatch => draw('workState(task)', { task: { ai: 'claude', state: 'dispatched', dispatch: { route: 'claude-session', at, ...dispatch } } });
  assert.deepEqual(['reserved', 'rung', 'opened'].map(one => state({ state: one })), ['Waiting for your Claude Code window', 'Waiting for your Claude Code window',
    'With Claude Code']);
  // A chosen name shows beside the product once a window opened the task, as before.
  assert.equal(draw('LABELS = { claude: "Claude Code (Tally)", codex: "Codex" }; workState(task)',
    { task: { ai: 'claude', state: 'dispatched', dispatch: { route: 'claude-session', state: 'opened', at } } }), 'With Claude Code (Tally)');
});

// Beta 1.1 (design 1, R5): Home, drawn whole from the Shared Brain view, with one project row of each kind (invented).
test('Beta 1.1 page: Home lists a project whose Claude Code task waits for the typed line under Needs you, with the task number, the line and Copy, as it does for the Codex line', () => {
  const row = (id, more) => ({ id, title: 'Invented project ' + id, status: 'working', createdAt: at, held: false, needsYou: true, ...more });
  const brain = { goal: { text: 'An invented goal. Only you can change it.', version: 1, sha256: 'a'.repeat(64), at }, integrity: { ok: true }, roster: [],
    projects: [row('P-1', { claudeLine: 1 }), row('P-2', { codexChat: 2 }), row('P-3', {}), row('P-4', { needsYou: false })] };
  const home = draw('S.state = { beta1: true }; S.brain = brain; S.brainProject = null; S.currentProject = null; viewHome()', { brain });
  const [needs] = all(home, node => node.className === 'card brain-needs needs');
  assert.ok(needs, 'the Needs you card is amber');
  const rows = all(needs, node => node.tag === 'li').map(li => [text(all(li, node => node.tag === 'button')[0]), text(all(li, node => node.className === 'chip needs')),
    all(li, node => node.className === 'brain-claude-wait').map(text), all(li, node => node.className === 'brain-codex-wait').map(text)]);
  assert.deepEqual(rows, [
    ['Invented project P-1', 'Needs you', ['Task 1 is for Claude Code. Open the project, press Open Claude Code if no SPIRALMESH Claude window is open, then type ' +
      'in that window: ' + CLAUDE_LINE + ' Copy'], []],
    ['Invented project P-2', 'Needs you', [], ['Task 2 is for Codex. In the Codex app, start a new chat in the SPIRALMESH Codex folder and type: ' + LINE + ' Copy']],
    ['Invented project P-3', 'Needs you', [], []]]);
});

// Beta 1.1 (design 1, R2): Team and setup says how a Claude Code task starts, with no word about a channel.
test('Beta 1.1 page: Team and setup tells the person to open the window and type the line the project screen shows, and names no channel', () => {
  // S22: the step names no line of its own. The line to type is the one the project screen shows, with its task code.
  assert.equal(draw('SETUP_STEPS.claude', {}), 'When a task is for Claude Code and no Claude Code window is open, your project shows Open Claude Code. Press it: ' +
    'a Claude Code window opens on your own Claude Code sign-in. Then type the line the project screen shows in that window; the line has Copy. ' +
    'Opening it approves nothing.');
  assert.doesNotMatch(draw('SETUP_STEPS.claude', {}), /Continue this project/);
  assert.doesNotMatch(draw('SETUP_STEPS.claude', {}), /channel|warning|ring/i);
});

// Tally's ruling F1 and its review: the approve card's first item, drawn for each route, with Codex in the plan as the AI that
// does a task, as a backup only, or not at all.
// Beta 1.1 (design 1, R2): a Claude Code task starts when the person types the line in that window, so the card says so; before
// Beta 1.1 it said the task starts in the window.
test("Route (ii) page: the approve card's first item says how each task starts: on the codex-app route a Claude Code task when the person types the line in the window the person opens from this screen and, when Codex has a task as the work AI or the backup, a Codex task when the person types the line; the codex-exec words stay", () => {
  const plan = (...pairs) => ({ tasks: pairs.map(([ai, backup]) => ({ ai, ...(backup ? { backup } : {}) })) });
  const starts = (route, made) => draw('approveStarts(live, plan)', { live: route ? { codexRoute: route } : null, plan: made });
  const withCodex = 'Approving lets these tasks run in order, and nothing outside them. A Claude Code task starts when you type the line in the ' +
    'Claude Code window you open from this screen, as soon as the tasks before it are saved; a Codex task starts when you type the line in a ' +
    'Codex chat. You copy no work between AIs.';
  const claudeOnly = 'Approving lets these tasks run in order, and nothing outside them. A Claude Code task starts when you type the line in the ' +
    'Claude Code window you open from this screen, as soon as the tasks before it are saved. You copy no work between AIs.';
  const exec = 'Approving starts these tasks in order, and nothing outside them. Each task starts as soon as the tasks before it are saved. ' +
    'You copy nothing.';
  assert.equal(starts('codex-app', plan(['claude'], ['codex'])), withCodex, 'Codex does task 2');
  assert.equal(starts('codex-app', plan(['claude', 'codex'])), withCodex, 'Codex is the backup only');
  assert.equal(starts('codex-app', plan(['claude'], ['claude'])), claudeOnly, 'no Codex in the plan');
  assert.equal(starts(null, plan(['claude'], ['codex'])), withCodex, 'a window with no runner shows Beta 1 words');
  assert.equal(starts('codex-exec', plan(['claude'], ['codex'])), exec, 'the codex-exec route');
  assert.equal(starts('codex-exec', plan(['claude'])), exec, 'the codex-exec route, no Codex');
});

// Beta 1.1 (design 1, R6): the Claude Code window opens for any signed-in Claude Code, so no line says that a Claude plan
// pays for Claude Code's work. The plan card names the account Claude Code is signed in with; the Who pays line of The
// work adds what each Claude Code window reported, by task, as reported and not verified.
test('Beta 1.1 page: who pays for Claude Code is the account Claude Code is signed in with, on the plan card, in the group move and in Who pays, which adds what each window reported', () => {
  const payers = { claude: { payer: 'claude-code-sign-in', text: 'The account (invented server words).' }, codex: { payer: 'chatgpt-plan', text: 'Your ChatGPT plan (invented).' } };
  const line = (task, given = payers) => draw('payerLine(plan, task)', { plan: { payers: given }, task });
  assert.equal(line({ ai: 'claude' }), 'The account your Claude Code is signed in with.');
  assert.equal(line({ ai: 'codex', backup: 'claude' }), 'Your ChatGPT plan. If the backup works: the account your Claude Code is signed in with.');
  assert.equal(line({ ai: 'claude', backup: 'codex' }), 'The account your Claude Code is signed in with. If the backup works: your ChatGPT plan.');
  // A plan approved under Beta 1 keeps its own words.
  assert.equal(line({ ai: 'claude' }, { claude: { payer: 'claude-plan' } }), 'Your Claude plan.');
  assert.equal(line({ ai: 'claude' }, { claude: { payer: 'something-else' } }), 'The account that AI is signed in with.');
  // The group move says whose account the moved work then runs on.
  const stalled = { state: 'interrupted', reason: 'CODEX_CHAT_NOT_OPEN', dispatch: { route: 'codex-app', state: 'reserved', at },
    takeover: { ok: false, code: 'CHECK_WOULD_MIX' }, groupMove: { ok: true, to: 'claude', tasks: [2], checks: [3] } };
  assert.match(text(next('codex-app', stalled).text), / You can give task 2 to Claude Code together: Claude Code then does all of that work, on the account your Claude Code is signed in with, and the other AI checks it\. /);
  assert.match(text(next('codex-app', { ...stalled, ai: 'claude', reason: 'CLAUDE_WINDOW_NOT_OPEN', groupMove: { ...stalled.groupMove, to: 'codex' } }).text),
    / Codex then does all of that work, on your ChatGPT plan, and the other AI checks it\. /);
  // Who pays, under The work.
  const by = 'Claude Code (claude auth status) when the window opened; relayed by the window, not verified by SPIRALMESH';
  const whoPays = reported => {
    const view = { ...project('codex-app', { state: 'waiting' }) };
    view.work = { ...view.work, payers: { claude: { ...payers.claude, ...(reported ? { reported, reportedBy: by } : {}) }, codex: payers.codex } };
    return all(draw('workPanel(view, {})', { view }), node => node.tag === 'p').map(text).filter(words => words.startsWith('Who pays: '));
  };
  assert.deepEqual(whoPays(), ['Who pays: Claude Code: The account (invented server words). Codex: Your ChatGPT plan (invented).'], 'nothing reported yet');
  assert.deepEqual(whoPays([{ task: 'T1', attempt: 1, signIn: 'plan', at }]), ['Who pays: Claude Code: The account (invented server words). Sign-in reported by ' +
    by + ': task 1, a Claude plan. Codex: Your ChatGPT plan (invented).']);
  // Every word of the closed list, a window that reported nothing, a second attempt of the same task (said once) and a
  // word this page does not know, which it never prints.
  assert.deepEqual(whoPays([{ task: 'T1', attempt: 1, signIn: 'not-reported', at }, { task: 'T1', attempt: 2, signIn: 'api', at },
    { task: 'T1', attempt: 3, signIn: 'api', at }, { task: 'T2', attempt: 1, signIn: 'provider', at }, { task: 'T2', attempt: 2, signIn: 'unknown', at },
    { task: 'T2', attempt: 3, signIn: '<b>someone@example.com</b>', at }, { task: 'T2', attempt: 4, signIn: 'constructor', at },
    { task: 'T9', attempt: 1, signIn: 'plan', at }]),
  ['Who pays: Claude Code: The account (invented server words). Sign-in reported by ' + by + ': task 1, an Anthropic API account; ' +
    'task 2, another provider; task 2, a sign-in SPIRALMESH cannot name; task T9, a Claude plan. No sign-in was reported for task 1. Codex: Your ChatGPT plan (invented).']);
  // S10: when no window reported anything (every Beta 1 window), the line does not say that Claude Code reported it.
  assert.deepEqual(whoPays([{ task: 'T1', attempt: 1, signIn: 'not-reported', at }, { task: 'T2', attempt: 1, signIn: 'not-reported', at }]),
    ['Who pays: Claude Code: The account (invented server words). No sign-in was reported for task 1, task 2. Codex: Your ChatGPT plan (invented).']);
  // S10: another window saved the result under another report: the line says both, the window that saved last.
  assert.deepEqual(whoPays([{ task: 'T1', attempt: 1, signIn: 'plan', savedBy: 'api', at }, { task: 'T2', attempt: 1, signIn: 'not-reported', savedBy: 'plan', at },
    { task: 'T2', attempt: 2, signIn: 'api', savedBy: 'not-reported', at }]),
  ['Who pays: Claude Code: The account (invented server words). Sign-in reported by ' + by + ': task 1, opened by a window that reported a Claude plan and saved by a ' +
    'window that reported an Anthropic API account; task 2, opened by a window that reported no sign-in and saved by a window that reported a Claude plan; task 2, opened ' +
    'by a window that reported an Anthropic API account and saved by a window that reported no sign-in. Codex: Your ChatGPT plan (invented).']);
  // S11: a window that took the card over by the typed line is named whether or not it saved; one that reported the same as
  // the first window adds nothing; the window that saved last keeps S10's words when it is the only other one.
  assert.deepEqual(whoPays([{ task: 'T1', attempt: 1, signIn: 'plan', takenBy: ['api'], at }, { task: 'T2', attempt: 1, signIn: 'plan', takenBy: ['plan'], at },
    { task: 'T3', attempt: 1, signIn: 'not-reported', takenBy: ['api', 'not-reported', 'provider'], at },
    { task: 'T4', attempt: 1, signIn: 'plan', takenBy: ['api'], savedBy: 'api', at },
    { task: 'T5', attempt: 1, signIn: 'plan', takenBy: ['api', 'provider'], savedBy: 'provider', at }]),
  ['Who pays: Claude Code: The account (invented server words). Sign-in reported by ' + by + ': task 1, opened by a window that reported a Claude plan and taken over ' +
    'by a window that reported an Anthropic API account; task 2, a Claude plan; task T3, opened by a window that reported no sign-in and taken over by a window that ' +
    'reported an Anthropic API account, then by a window that reported another provider; task T4, opened by a window that reported a Claude plan and saved by a window ' +
    'that reported an Anthropic API account; task T5, opened by a window that reported a Claude plan and taken over by a window that reported an Anthropic API account, ' +
    'then by a window that reported another provider. Codex: Your ChatGPT plan (invented).']);
  // No screen line of the Beta 1 work loop still says a Claude plan pays for Claude Code.
  const app = read('ui/app.js');
  assert.doesNotMatch(app, /on your own Claude plan/);
  assert.equal(app.split("'your Claude plan'").length - 1, 1, 'only as the words of a plan approved under Beta 1');
  // S10: the plan card's Who sees line, and the plain line for a ring asked of a workspace that rings nothing.
  assert.ok(app.includes("' what their own tasks need, through your own accounts with them.'"), 'Who sees this project');
  assert.ok(app.includes("CLAUDE_RING_OFF: 'SPIRALMESH rings no Claude Code window in this workspace. Click into the Claude Code window and type the line your project page shows.',"));
  // S22: no words of the page tell the person to type the line without its code. The line is written out in one place,
  // CLAUDE_LINE, and every use of it goes through claudeLineOf, which adds the code the workspace gave.
  assert.deepEqual(app.split(String.fromCharCode(10)).filter(line => line.includes("'Continue this project'")).map(line => line.trim()),
    ["const CLAUDE_LINE = 'Continue this project';", "S.sharedOpen ? 'Refresh project' : 'Continue this project')),"],
    'CLAUDE_LINE, and the label of a button on the older Shared project screen');
  assert.equal(app.split('type: Continue this project').length - 1, 0);
  assert.equal(app.split('type Continue this project').length - 1, 0);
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
