// S15 (THE_BRIDGE's acceptance run of the Beta 1.1 candidate, 2026-12-13). He could not find the Claude Code window among
// his other windows, typed the line into another Claude session, and could not follow a line that asked for several things
// at once: "If I dont understand it. others arent". So each line that asks for the typed line is three numbered steps,
// one action each; the window has SPIRALMESH's own name and spiral icon; and the guide says the same steps. The page is
// drawn in a VM with no browser and no network, as test/codex-app-page.test.js draws it. Invented content only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { CLAUDE_WINDOW_ICON, claudeWindowCommand, claudeWindowLink, makeClaudeLink, openClaudeWindow } from '../src/brain-claude-window.js';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const pageSources = ['ui/developer-ui.js', 'ui/app.js'].map(read);
function draw(expression, values) {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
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
const text = node => node === null || node === undefined || node === false ? '' : Array.isArray(node) ? Array.from(node, text).join('')
  : typeof node === 'object' ? text(node.kids) : String(node);
const all = (node, match) => node === null || typeof node !== 'object' ? [] : Array.isArray(node) ? Array.from(node).flatMap(kid => all(kid, match))
  : [...(match(node) ? [node] : []), ...all(node.kids, match)];
const classed = name => node => String(node.className ?? node.attrs?.class ?? '').split(' ').includes(name);

const FIND = 'On the taskbar at the bottom of your screen, click the window named SPIRALMESH Claude. Look for the spiral icon, or hold ' +
  'the mouse over an icon to read its name. It is its own window, not the Claude desktop app.';
const BACK = 'Press Enter. Then come back to this page: it updates by itself.';
const FOLDER = 'In the Codex app, press Ctrl+O (Open folder) and choose this folder. If Codex asks whether you trust the folder, answer yes. ' +
  'Then start a new chat in that folder and type the line there.';
const CLAUDE_LINE = 'Continue this project';
const CODEX_LINE = 'Continue this project. Open your SPIRALMESH task with continue_this_project.';
const at = '2026-12-13T20:00:00.000Z';
const view = (task2, live = {}) => ({ project: { id: 'P-0a1b2c3d' }, plan: { unchecked: [] },
  live: { claudeWindows: 0, codexRunning: 0, codexRoute: 'codex-app', claudePending: null, ...live },
  work: { state: 'working', stall: { window: 10, result: 45 }, asks: [], takeovers: [], tasks: [
    { id: 'T1', position: 1, title: 'Write the brief', ai: 'claude', state: 'done', attempt: 1, files: [] },
    { id: 'T2', position: 2, title: 'Check the brief', attempt: 1, files: [], state: 'dispatched', ...task2 }] } });
const next = (task2, live) => draw('workNext(view, {})', { view: view(task2, live) });
// The numbered list of a top line: its steps as text, and where the typed line and its Copy button sit.
function stepsOf(shown) {
  const lists = all(shown.text, node => node.tag === 'ol');
  assert.equal(lists.length, 1, 'one numbered list');
  assert.ok(classed('brain-steps')(lists[0]), 'the list has the class the style sheet draws');
  const items = all(lists[0], node => node.tag === 'li');
  return { steps: items.map(text), lineAt: items.findIndex(item => all(item, node => node.tag === 'code').length === 1),
    line: all(lists[0], node => node.tag === 'code').map(text), copy: all(lists[0], node => node.tag === 'button').map(text),
    note: all(shown.text, classed('brain-steps-note')).map(text) };
}

test('S15 page: a Claude Code task with an open window is three numbered steps: find the window by its name and spiral icon, type the line, press Enter', () => {
  const shown = next({ ai: 'claude', dispatch: { route: 'claude-session', at, state: 'reserved' } }, { claudeWindows: 1 });
  const drawn = stepsOf(shown);
  assert.deepEqual(drawn.steps, [FIND, 'Type this line in that window: ' + CLAUDE_LINE + ' Copy', BACK]);
  assert.deepEqual([drawn.lineAt, drawn.line, drawn.copy], [1, [CLAUDE_LINE], ['Copy']], 'the line and its Copy button are step 2');
  assert.match(text(shown.text), /^Task 2 is for Claude Code\. SPIRALMESH does not ring your Claude Code window\. Do these 3 steps:/);
  assert.deepEqual(drawn.note, ['If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it. ' +
    'If no Claude Code window opens task 2 within 10 minutes, the backup named on the plan takes the task, or the task waits for you.']);
  assert.deepEqual([shown.needs, shown.due], [true, 'T2']);
  // What makes the window findable, each said once: its name, the icon, the check when no icon shows, and what it is not.
  for (const words of ['the window named SPIRALMESH Claude', 'the spiral icon', 'hold the mouse over an icon to read its name', 'not the Claude desktop app'])
    assert.equal(FIND.split(words).length, 2, words);
});

test('S15 page: a Claude Code task with no window is three numbered steps that start with the Open Claude Code button', () => {
  const shown = next({ ai: 'claude', dispatch: { route: 'claude-session', at, state: 'reserved' } });
  const drawn = stepsOf(shown);
  assert.deepEqual(drawn.steps, ['Press Open Claude Code below. A new window named SPIRALMESH Claude opens on your own Claude Code sign-in. ' +
    'Wait until it shows Claude Code.', 'Type this line in that window: ' + CLAUDE_LINE + ' Copy', BACK]);
  assert.deepEqual([drawn.lineAt, drawn.line, drawn.copy], [1, [CLAUDE_LINE], ['Copy']]);
  assert.match(text(shown.text), /^Claude Code has task 2\. Do these 3 steps:/);
  assert.deepEqual(all(shown.button, node => node.tag === 'button').map(text), ['Open Claude Code'], 'the button the first step names is there');
  assert.deepEqual([shown.needs, shown.due], [true, 'T2']);
});

test('S15 page: a Codex task that waits for a chat is three numbered steps, and the folder card names the Open folder key of the Codex app', () => {
  const shown = next({ ai: 'codex', dispatch: { route: 'codex-app', at, state: 'reserved' } });
  const drawn = stepsOf(shown);
  assert.deepEqual(drawn.steps, ['Open the Codex app and start a new chat in the SPIRALMESH Codex folder. If the app does not show that folder yet, ' +
    'Team and setup says how to open it.', 'Type this line in that chat: ' + CODEX_LINE + ' Copy', BACK]);
  assert.deepEqual([drawn.lineAt, drawn.line, drawn.copy], [1, [CODEX_LINE], ['Copy']]);
  assert.match(text(shown.text), /^Task 2 is for Codex\. SPIRALMESH cannot start Codex or ring a Codex chat\. Do these 3 steps:/);
  assert.deepEqual(drawn.note, ['If no Codex chat opens task 2 within 10 minutes, the backup named on the plan takes the task, or the task waits for you.']);
  const card = ready => text(draw('codexFolderCard(brain)', { brain: { codexFolder: { folder: 'C:\\Invented\\SPIRALMESH Codex', ready } } }));
  assert.ok(card(true).includes(FOLDER), 'a ready folder says how to open it in the Codex app');
  assert.ok(!card(false).includes('Ctrl+O'), 'a folder that is not made yet gives no step for the Codex app');
});

test('S15 page: the top line is drawn in a block that may hold a list, and the style sheet draws the steps and their note', () => {
  const app = read('ui/app.js');
  assert.ok(app.includes("h('div', { class: 'brain-next brain-now', role: 'status' }, chip, ' ', next.text)"));
  assert.ok(!app.includes("h('p', { class: 'brain-next brain-now'"), 'a list inside a paragraph is not valid');
  const styles = read('ui/styles.css');
  for (const rule of ['.brain-steps {', '.brain-steps li {', '.brain-steps-note { display: block; font-weight: 400;']) assert.ok(styles.includes(rule), rule);
});

test('S15 guide: step 5 gives the same steps as the screen, the folder step names Ctrl+O, and it says how to help someone else through them', () => {
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  assert.ok(guide.includes(FIND), 'the guide finds the window in the words of the screen');
  assert.ok(guide.includes('in the Codex app, press Ctrl+O (Open folder) and choose this folder. If Codex asks whether you trust the folder, answer yes.'));
  assert.ok(guide.includes('give one step at a time, name the window or the button exactly as it is written here, and wait until the person says it is done.'));
  assert.ok(guide.includes('If your PC opens it in Windows Terminal instead, the icon may be the one of Windows Terminal: find the window by its name.'));
  // The screen's own sentences are in the page as the guide and this test quote them.
  const app = read('ui/app.js').replace(/' \+\r?\n\s*'/g, '');
  for (const words of [FIND, BACK, FOLDER]) assert.ok(app.includes("'" + words + "'"), words);
});

const NODE = 'C:\\SPIRALMESH\\node.exe';
const DATA = 'C:\\SPIRALMESH data';
const LINK = DATA + '\\brain-work\\SPIRALMESH Claude.lnk';
const paths = { dataDir: DATA, node: NODE, systemRoot: 'C:\\Windows' };

test('S15 window: the shortcut is SPIRALMESH Claude in the data folder, runs the launcher with the same arguments as the plain line, and carries the spiral icon', () => {
  const spec = claudeWindowLink(paths);
  assert.equal(spec.link, LINK);
  assert.equal(spec.folder, DATA + '\\brain-work');
  assert.equal(spec.target, NODE);
  assert.match(spec.arguments, /^".+spiralmesh-claude-work\.mjs" --data-dir "C:\\SPIRALMESH data"$/);
  assert.equal(spec.icon, CLAUDE_WINDOW_ICON);
  assert.equal(spec.powershell, path.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  // The plain line runs that program with those arguments, so both ways open the same window.
  assert.equal(claudeWindowCommand(paths).args[0], '/d /s /c "start "SPIRALMESH Claude" "' + NODE + '" ' + spec.arguments + '"');
  // The developer option is one fixed word, and only for the boolean true.
  assert.equal(claudeWindowLink({ ...paths, ring: true }).arguments, spec.arguments + ' --ring');
  for (const value of [false, undefined, null, 'true', 1, ' & calc', {}]) assert.equal(claudeWindowLink({ ...paths, ring: value }).arguments, spec.arguments, String(value));
  // A path no shortcut or command line can carry gives no shortcut.
  for (const dataDir of ['C:\\a&b', 'C:\\a"b', 'C:\\100%', 'relative', '\\\\server\\share', undefined]) assert.equal(claudeWindowLink({ ...paths, dataDir }), null, String(dataDir));
  assert.equal(claudeWindowLink({ ...paths, icon: 'C:\\a,b\\spiralmesh.ico' }), null, 'a comma would cut the path of the icon short');
  assert.equal(claudeWindowLink({ ...paths, node: 'C:\\a&b\\node.exe' }), null);
  assert.equal(claudeWindowLink({ ...paths, systemRoot: 'Windows' }), null, 'a Windows folder that is no full path');
});

test('S15 window: with a shortcut the window is started from it, and without one, or with one no command line can carry, by the plain line', () => {
  const plain = claudeWindowCommand(paths).args[0];
  assert.equal(claudeWindowCommand({ ...paths, link: LINK }).args[0], '/d /s /c "start "" "' + LINK + '""');
  assert.equal(claudeWindowCommand({ ...paths, link: LINK }).file, path.join('C:\\Windows', 'System32', 'cmd.exe'));
  for (const link of [undefined, null, '', 'relative.lnk', 'C:\\a&b\\x.lnk', 'C:\\a"b.lnk', 7]) assert.equal(claudeWindowCommand({ ...paths, link }).args[0], plain, String(link));
  // A refused data folder is refused with a shortcut too.
  assert.throws(() => claudeWindowCommand({ ...paths, dataDir: 'C:\\a&b', link: LINK }), { code: 'CLAUDE_WINDOW_PATH_UNSUPPORTED' });
});

test('S15 window: the button makes the shortcut for exactly this workspace and option, starts the window from it, and opens the window plainly when no shortcut was made', async () => {
  const spawned = [];
  const asked = [];
  const host = make => ({ platform: 'win32', node: NODE, systemRoot: 'C:\\Windows', env: { MARK: 'm' }, makeLink: async (spec, options) => { asked.push([spec, options]); return make(spec); },
    spawn: (file, args) => { spawned.push(args[0]); const child = new EventEmitter(); setImmediate(() => child.emit('spawn')); return child; } });
  await openClaudeWindow({ dataDir: DATA }, host(spec => spec.link));
  await openClaudeWindow({ dataDir: DATA, ring: true }, host(spec => spec.link));
  const fromLink = '/d /s /c "start "" "' + LINK + '""';
  assert.deepEqual(spawned, [fromLink, fromLink]);
  assert.deepEqual(asked.map(([spec]) => spec), [claudeWindowLink(paths), claudeWindowLink({ ...paths, ring: true })], 'the shortcut is asked for with this data folder, this runtime and this option');
  assert.deepEqual(asked.map(([, options]) => options), [{ env: { MARK: 'm' } }, { env: { MARK: 'm' } }]);
  // No shortcut: the maker answers null, or fails.
  const plain = claudeWindowCommand(paths).args[0];
  spawned.length = 0;
  await openClaudeWindow({ dataDir: DATA }, host(() => null));
  await openClaudeWindow({ dataDir: DATA }, host(() => { throw Error('no shortcut'); }));
  assert.deepEqual(spawned, [plain, plain]);
  // A refused path makes no shortcut and opens nothing.
  asked.length = 0; spawned.length = 0;
  await assert.rejects(openClaudeWindow({ dataDir: 'C:\\a&b' }, host(spec => spec?.link)), { code: 'CLAUDE_WINDOW_PATH_UNSUPPORTED' });
  assert.deepEqual([asked, spawned], [[], []]);
});

test('S15 window: the shortcut is written by a fixed command that takes every value from the environment, and counts only when the file is there afterwards', async () => {
  const spec = claudeWindowLink(paths);
  const calls = [];
  const run = outcome => (file, args, options, done) => { calls.push({ file, args, options }); if (outcome === 'throws') throw Error('cannot start'); done(outcome === 'fails' ? Error('exit 3') : null); };
  const there = present => file => present.includes(file);
  assert.equal(await makeClaudeLink(spec, { run: run('ok'), env: { PATH: 'p' }, exists: there([spec.icon, spec.folder, spec.link]) }), spec.link);
  const [call] = calls;
  assert.equal(call.file, spec.powershell);
  assert.deepEqual(call.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  const command = call.args[4];
  for (const value of [spec.link, spec.target, spec.arguments, spec.icon, spec.folder, DATA, NODE]) assert.ok(!command.includes(value), 'no value is in the command text');
  for (const name of ['SPIRALMESH_LINK_FILE', 'SPIRALMESH_LINK_TARGET', 'SPIRALMESH_LINK_ARGUMENTS', 'SPIRALMESH_LINK_ICON', 'SPIRALMESH_LINK_FOLDER'])
    assert.ok(command.includes('$env:' + name), name);
  assert.match(command, /\$s\.IconLocation=\$env:SPIRALMESH_LINK_ICON\+',0'/);
  // The values are checked as Windows took them before the file is saved.
  assert.ok(command.indexOf('{exit 3}') > 0 && command.indexOf('{exit 3}') < command.indexOf('$s.Save()'));
  assert.deepEqual(call.options.env, { PATH: 'p', SPIRALMESH_LINK_FILE: spec.link, SPIRALMESH_LINK_TARGET: NODE, SPIRALMESH_LINK_ARGUMENTS: spec.arguments,
    SPIRALMESH_LINK_ICON: spec.icon, SPIRALMESH_LINK_FOLDER: spec.folder });
  assert.deepEqual([call.options.windowsHide, call.options.timeout], [true, 15000]);
  // No shortcut: the command failed, could not start, or left no file; and nothing is run when the icon or the folder is missing.
  assert.equal(await makeClaudeLink(spec, { run: run('fails'), exists: there([spec.icon, spec.folder, spec.link]) }), null);
  assert.equal(await makeClaudeLink(spec, { run: run('throws'), exists: there([spec.icon, spec.folder, spec.link]) }), null);
  assert.equal(await makeClaudeLink(spec, { run: run('ok'), exists: there([spec.icon, spec.folder]) }), null);
  calls.length = 0;
  assert.equal(await makeClaudeLink(spec, { run: run('ok'), exists: there([spec.folder, spec.link]) }), null);
  assert.equal(await makeClaudeLink(spec, { run: run('ok'), exists: there([spec.icon, spec.link]) }), null);
  assert.equal(await makeClaudeLink(null, { run: run('ok'), exists: () => true }), null);
  assert.equal(calls.length, 0);
});

test('S15 window: the spiral icon is in the package as a Windows icon file with the sizes the taskbar and the title bar use', () => {
  assert.equal(path.basename(CLAUDE_WINDOW_ICON), 'spiralmesh.ico');
  assert.equal(path.basename(path.dirname(CLAUDE_WINDOW_ICON)), 'ui');
  const icon = readFileSync(CLAUDE_WINDOW_ICON);
  assert.deepEqual([icon.readUInt16LE(0), icon.readUInt16LE(2)], [0, 1], 'an icon file');
  const count = icon.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_, i) => icon[6 + 16 * i] || 256);
  for (const size of [16, 24, 32, 48, 256]) assert.ok(sizes.includes(size), String(size));
  assert.ok(icon.length < 200 * 1024);
});

test('S15 window, on Windows: the real command writes a shortcut that names this runtime, these arguments and the spiral icon', { skip: process.platform !== 'win32' }, async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'spiralmesh-s15-'));
  try {
    mkdirSync(path.join(home, 'brain-work'));
    const spec = claudeWindowLink({ dataDir: home });
    assert.equal(await makeClaudeLink(spec), spec.link);
    assert.ok(existsSync(spec.link));
    const link = readFileSync(spec.link);
    assert.equal(link.readUInt32LE(0), 0x4c, 'a Windows shortcut');
    const wide = value => link.includes(Buffer.from(value, 'utf16le'));
    assert.ok(wide(spec.arguments), 'the arguments');
    assert.ok(wide(spec.icon), 'the icon');
    assert.ok(wide(path.join(home, 'brain-work')), 'the folder it starts in');
    assert.ok(link.includes(Buffer.from(path.basename(process.execPath), 'latin1')) || wide(path.basename(process.execPath)), 'the runtime');
    // A second window writes the same file again.
    assert.equal(await makeClaudeLink(spec), spec.link);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// S16, the same acceptance run: the box that says what to do now was drawn under the ask and the whole plan, so he had to
// scroll to find his next click. The work card is drawn right under the project's title.
const working = () => { const base = view({ ai: 'claude', dispatch: { route: 'claude-session', at, state: 'reserved' } }, { claudeWindows: 1 });
  return { ...base, work: { ...base.work, payers: {} } }; };
const cardView = (state, more = {}) => ({ ...working(),
  project: { id: 'P-0a1b2c3d', title: 'Green tea notes', ask: 'Write a short note about green tea.' }, decisions: [], askItems: [],
  plan: { state, revision: 'r1', sha256: 'a'.repeat(64), source: 'spiralmesh-starter', goalCurrent: true, problems: [], unchecked: [], leftOut: [],
    payers: { claude: {}, codex: {} }, tasks: [] }, ...more });
test('S16 page: the work card with the steps is the first thing under the project title, above the ask and the plan', () => {
  const card = draw('brainProjectCard(view, {})', { view: cardView('approved') });
  const kids = card.kids.flat(Infinity).filter(kid => kid && typeof kid === 'object');
  const work = kids.findIndex(classed('brain-work'));
  const ask = kids.findIndex(kid => text(kid) === 'Your ask, in your words:');
  const plan = kids.findIndex(kid => text(kid).startsWith('Plan, revision'));
  assert.equal(kids[0].tag, 'h2');
  assert.deepEqual([work, ask > work, plan > ask], [1, true, true], 'title, then the work card, then the ask, then the plan');
  assert.equal(all(card, classed('brain-work')).length, 1, 'the work card is drawn once');
  assert.equal(all(card, node => node.tag === 'ol' && classed('brain-steps')(node)).length, 1, 'and it holds the numbered steps');
  // A project that is held says so before anything else; the work card follows it.
  const held = draw('brainProjectCard(view, {})', { view: cardView('approved', { integrity: { ok: false } }) }).kids.flat(Infinity)
    .filter(kid => kid && typeof kid === 'object');
  assert.deepEqual([classed('brain-held')(held[1]), classed('brain-work')(held[2])], [true, true]);
  // A plan that is not approved yet has no work card at all.
  assert.equal(all(draw('brainProjectCard(view, {})', { view: cardView('draft') }), classed('brain-work')).length, 0);
});

// S17, his second walk the same evening. He pressed Stop everything on a finished project and was told to press Start
// again: "there is not start again option ... button isnt there". The page spoke of a button it did not draw. And asked for
// the receipt, he sent the receipt of one decision: both links read alike.
const IDLE = 'No project was working when you pressed Stop everything, so nothing was stopped and there is nothing to start again. ' +
  'Nothing you saved is lost: your finished work and your receipts are where they were.';
const buttons = node => all(node, kid => kid.tag === 'button').map(text);
test('S17 page: Stop everything with nothing working says nothing was stopped and offers the way back, never a Start again that is not there', () => {
  const stoppedPage = views => draw('(S.stoppedViews = views, viewStopped())', { views });
  const finished = { ...working(), project: { id: 'P-0a1b2c3d', title: 'Green tea notes' } };
  finished.work.state = 'finished';
  for (const views of [[], [finished]]) {
    const page = stoppedPage(views);
    assert.equal(text(all(page, node => node.tag === 'p')[0]), IDLE);
    assert.deepEqual(buttons(page), ['Back to Home']);
    assert.doesNotMatch(text(page), /Start again starts|Leave it stopped|No new work starts/);
  }
  // A project the stop reached keeps its own words and both ways on.
  const stopped = { ...working(), project: { id: 'P-0a1b2c3d', title: 'Green tea notes' } };
  stopped.work.state = 'stopped';
  const page = stoppedPage([stopped]);
  assert.deepEqual(buttons(page), ['Start again', 'Leave it stopped']);
  assert.match(text(page), /^You stopped everythingNo new work starts\. Nothing you saved is lost\./);
  assert.match(text(page), /Start again starts the stopped tasks under your goal and decisions as they are now\. Finished work is kept, not redone\.$|Finished work is kept, not redone\.Leave it stopped$/);
  assert.equal(text(page).includes(IDLE), false);
});
test('S17 page: the receipt of one decision is named for the decision, and only the finished work offers Download the receipt', () => {
  const decided = cardView('approved', { decisions: [{ id: 'D-71964b21', text: 'You approved plan revision 1.', at }] });
  const links = all(draw('brainProjectCard(view, {})', { view: decided }), node => node.tag === 'a').map(text);
  assert.deepEqual(links, ['Receipt for this decision']);
  // In the project card the words Download the receipt belong to the finished work alone.
  const card = read('ui/app.js').split('function brainProjectCard(')[1].split('\nfunction ')[0];
  assert.equal(card.includes('Download'), false, 'no other Download link in the project card');
  assert.match(read('docs/BETA1-GUIDE.md'), /If no project was working when you pressed it, the screen says so: nothing was stopped, there is nothing to start\n  again, and you press \[Back to Home\]\./);
});

// S17, the Codex step. His words after the second walk: "the page told me to open it and open the folder. if I didn't
// know where the folder was, it wouldn't have helped." The step shows the folder's own address with Copy.
test('S17 page: the Codex step shows where the SPIRALMESH Codex folder is, with Copy, and takes a chat already in that folder', () => {
  const folder = 'C:\\Invented\\SPIRALMESH Codex';
  const codexTask = view({ ai: 'codex', dispatch: { route: 'codex-app', at, state: 'reserved' } });
  const withFolder = codexFolder => draw('(S.brain = brain, workNext(view, {}))', { view: codexTask, brain: { codexFolder } });
  const drawn = stepsOf(withFolder({ folder, exists: true, ready: true }));
  assert.deepEqual(drawn.steps, ['Open the Codex app and open a chat in the SPIRALMESH Codex folder: a chat you already have in that folder, or a new one. ' +
    'The folder is: ' + folder + ' Copy If the Codex app does not show that folder yet, press Ctrl+O (Open folder) and choose it. You can paste the address.',
    'Type this line in that chat: ' + CODEX_LINE + ' Copy', BACK]);
  assert.deepEqual([drawn.line, drawn.copy], [[folder, CODEX_LINE], ['Copy', 'Copy']], 'the folder and the line each have their own Copy');
  // A folder that is not made yet, or not known, is not shown as a place to open: Team and setup makes it first.
  const before = 'Open the Codex app and start a new chat in the SPIRALMESH Codex folder. If the app does not show that folder yet, Team and setup says how to open it.';
  for (const codexFolder of [{ folder, exists: false, ready: false }, { folder: '', exists: true, ready: true }, null])
    assert.equal(stepsOf(withFolder(codexFolder)).steps[0], before);
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  assert.ok(guide.includes('1. Open the Codex app and open a chat in the SPIRALMESH Codex folder: a chat you already have in that folder, or a new one. ' +
    'The screen shows where the folder is, with a Copy button. If the Codex app does not show that folder yet, press Ctrl+O (Open folder) and choose it. ' +
    'You can paste the address.'));
});

// S18. His words after the second walk: "I feel like the claude side was perfect and automatic. maybe codex can do the same
// thing for his side?" OpenAI's page of Codex app commands documents a link, codex://new, with path (an absolute folder, used
// as the workspace) and prompt (text put in the composer, not sent). The page offers it as a shortcut under the three steps.
test('S18 page: a Codex task offers Open in Codex, a link to a new chat in the folder with the line written and not sent, and nothing happens on the page when it is clicked', () => {
  const codexTask = view({ ai: 'codex', dispatch: { route: 'codex-app', at, state: 'reserved' } });
  const withFolder = codexFolder => draw('(S.brain = brain, workNext(view, {}))', { view: codexTask, brain: { codexFolder } });
  const links = shown => all(shown.text, node => node.tag === 'a');
  const folder = 'C:\\Invented & Co\\50% #1\\SPIRALMESH Codex';
  const shown = withFolder({ folder, exists: true, ready: true });
  assert.equal(links(shown).length, 1);
  const [link] = links(shown);
  assert.equal(text(link), 'Open in Codex');
  assert.equal(link.attrs.href, 'codex://new?path=C%3A%5CInvented%20%26%20Co%5C50%25%20%231%5CSPIRALMESH%20Codex' +
    '&prompt=Continue%20this%20project.%20Open%20your%20SPIRALMESH%20task%20with%20continue_this_project.');
  const query = new URLSearchParams(link.attrs.href.split('?')[1]);
  assert.deepEqual([...query.keys()], ['path', 'prompt']);
  assert.deepEqual([query.get('path'), query.get('prompt')], [folder, CODEX_LINE], 'the folder and the line come back exactly');
  assert.equal(link.on, undefined, 'the page does nothing on the click: no request, no record');
  const shortcut = all(shown.text, classed('brain-steps-shortcut')).map(text);
  assert.deepEqual(shortcut, ['Shortcut: Open in Codex opens the Codex app with a new chat in that folder and the line already written. ' +
    'If Codex asks whether you trust the folder, check that it is the folder in step 1, then answer yes. Send the line there, then come back to this page. ' +
    'If nothing opens, do the 3 steps.']);
  // The three steps stay as they are, above the shortcut.
  assert.equal(stepsOf(shown).steps.length, 3);
  assert.match(text(shown.text), /Do these 3 steps:.*Press Enter\. Then come back to this page: it updates by itself\.Shortcut: Open in Codex/);
  // No folder to open, no link.
  for (const codexFolder of [{ folder, exists: false, ready: false }, { folder: '', exists: true, ready: true }, null])
    assert.equal(links(withFolder(codexFolder)).length, 0);
  // A Claude Code task has no such link.
  const claudeTask = view({ ai: 'claude', dispatch: { route: 'claude-session', at, state: 'reserved' } }, { claudeWindows: 1 });
  assert.equal(all(draw('(S.brain = brain, workNext(view, {}))', { view: claudeTask, brain: { codexFolder: { folder, exists: true, ready: true } } }).text,
    node => node.tag === 'a').length, 0);
  assert.ok(read('ui/styles.css').includes('.brain-steps-shortcut { display: block;'));
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  assert.ok(guide.includes('Shortcut for a Codex task: under the three steps, [Open in Codex] opens the Codex app with a new chat in that folder and the line ' +
    'already written. If Codex asks whether you trust the folder, check that it is the folder step 1 shows, then answer yes. Send the line there, ' +
    'then come back to the SPIRALMESH page. ' +
    'It is a link the Codex app documents; SPIRALMESH sends nothing and starts nothing when you click it. If nothing opens, do the three steps.'));
});

// S19 (Codex's two reproductions of 2026-12-13): the line on a project's page names that project's task by a task code,
// so a Codex chat opens that task and no other. The page shows the code the workspace gives, in the line, behind its Copy
// button, in the Open in Codex link and on Home; where no task is named, the line is the bare one.
test("S19 page: where a Codex task waits for a chat, the line and the Open in Codex link end with that task's code; a code of any other shape is never shown", () => {
  const folder = 'C:\\Invented\\SPIRALMESH Codex';
  const brain = { codexFolder: { folder, exists: true, ready: true } };
  const shownFor = dispatch => draw('(S.brain = brain, workNext(view, {}))',
    { view: view({ ai: 'codex', dispatch: { route: 'codex-app', at, ...dispatch } }), brain });
  const lines = node => all(node, classed('brain-codex-line')).map(text);
  const prompt = shown => new URLSearchParams(all(shown.text, node => node.tag === 'a')[0].attrs.href.split('?')[1]).get('prompt');
  const coded = CODEX_LINE + ' Task code ab12cd34';
  const waiting = shownFor({ state: 'reserved', code: 'ab12cd34' });
  assert.deepEqual(lines(waiting.text), [folder, coded], 'the folder address, then the line with its code');
  assert.equal(stepsOf(waiting).steps[1], 'Type this line in that chat: ' + coded + ' Copy');
  assert.equal(prompt(waiting), coded, 'the link writes the same line');
  // Once a chat opened the task, the line to type again carries the same code.
  assert.deepEqual(lines(shownFor({ state: 'opened', code: 'ab12cd34' }).button), [coded]);
  // A code of any other shape is not shown: the line is the bare one.
  for (const code of ['AB12CD34', 'ab12cd3', 'ab12cd345', ' ab12cd34', 'ab12cd34 ', 'ab12cd3g', 12345678, null, undefined, '']) {
    const shown = shownFor({ state: 'reserved', ...(code === undefined ? {} : { code }) });
    assert.deepEqual([lines(shown.text), prompt(shown)], [[folder, CODEX_LINE], CODEX_LINE], JSON.stringify(code));
    assert.deepEqual(lines(shownFor({ state: 'opened', ...(code === undefined ? {} : { code }) }).button), [CODEX_LINE], JSON.stringify(code));
  }
  // Home: the row of a project whose Codex task waits shows the line with that task's code, from the row's codexCode.
  assert.deepEqual(lines(draw('codexWaitLine(2, code)', { code: 'ab12cd34' })), [coded]);
  assert.deepEqual(lines(draw('codexWaitLine(2, code)', { code: 'AB12CD34' })), [CODEX_LINE]);
  assert.ok(read('ui/app.js').includes('codexWaitLine(item.codexChat, item.codexCode)'));
  // Team and setup names no task, so its line is the bare one.
  assert.deepEqual(lines(draw('codexFolderCard(brain)', { brain })), [CODEX_LINE]);
  // The guide says what the code is for and what each refusal means.
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  for (const words of ['Continue this project. Open your SPIRALMESH task with continue_this_project. Task code 3f9a2c1b',
    'The line ends with a task code, eight characters that are different for each task (the one above is an example).',
    'The code names this one task, so the line of one project never opens the task of another.',
    '[Copy] beside the line copies the line with its code, and [Open in Codex] writes it for you.',
    'If the task that a line names is no longer waiting (stopped, finished, taken over or handed off again), the chat opens nothing and tells you ' +
      'to copy the line the screen shows now.',
    // S22: a line with no code opens no new task.
    'A line without a code opens no new task, even when only one project waits: the chat asks you for the line from the page of the project you ' +
      'mean. Only a chat that already has a task open shows you that same task again.'])
    assert.ok(guide.includes(words), words);
});

// S19 (CASE's ask of 2026-12-14): a task that moved from one Codex chat to another is noted under What happened, and
// the guide says what the move does.
test('S19 page: a task that moved to another Codex chat is noted under What happened, and the guide says that the first chat stops', () => {
  const moved = view({ ai: 'codex', dispatch: { route: 'codex-app', at, state: 'opened', code: 'ab12cd34' } });
  const NOTE = 'Task 2 was opened again in another Codex chat, or in the same chat after the Codex app restarted. The task is with that chat now. ' +
    'The earlier chat can read and save nothing more for it.';
  moved.work.chatChanges = [{ task: 'T2', attempt: 1, dispatch: 'ab12cd34'.repeat(8), at }];
  assert.deepEqual(Array.from(draw('workFeed(view)', { view: moved }), item => [item.at, item.text]), [[at, NOTE]]);
  // No move, no note.
  delete moved.work.chatChanges;
  assert.deepEqual(Array.from(draw('workFeed(view)', { view: moved })), []);
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  assert.ok(guide.includes('If you send the line for the same task in a second chat, the task moves to that chat and the first chat stops: it can read and ' +
    'save nothing more for that task. The screen notes the move under What happened, and the work receipt lists it.'));
});

// S21 (Codex's single-waiter case of 2026-12-14): the Claude Code line names its task by the task code, as the Codex line
// does. Every place that asks for the typed line shows it with the code the workspace gives for that task, behind its Copy
// button too; where the page knows no code, the line is the bare one.
test("S21 page: where a Claude Code task waits, each place that asks for the Claude Code line shows it with that task's code; a code of any other shape is never shown", () => {
  const coded = CLAUDE_LINE + '. Task code ab12cd34';
  const lines = shown => all(shown.text, classed('brain-codex-line')).map(text);
  const shownFor = (state, live, code, setup = '') => draw(setup + 'workNext(view, {})',
    { view: view({ ai: 'claude', dispatch: { state, at, route: 'claude-session', ...(code === undefined ? {} : { code }) } }, live) });
  // Each place the typed line is asked for, by what the page knows: [name, hand-off state, live, drawing setup].
  const gone = [{ project: 'P-0a1b2c3d', task: 'T2' }];
  const places = [
    ['no window is open: the 3 steps with Open Claude Code', 'reserved', {}, ''],
    ['the window was opened and has not connected', 'reserved', { claudePending: at }, ''],
    ['Open Claude Code was just pressed', 'reserved', {}, 'S.claudeOpening = Date.now(); '],
    ['a window is open: the 3 steps', 'reserved', { claudeWindows: 1 }, ''],
    ['the window that opened the task is gone', 'opened', { claudeWindows: 1, claudeUnheld: gone }, ''],
    ['a window opened the task and has not saved', 'opened', { claudeWindows: 1 }, ''],
    // The developer option: the same two places before a window connects, in its own words.
    ['with the developer option, the window was opened and has not connected', 'reserved', { claudeRing: true, claudePending: at }, ''],
    ['with the developer option, Open Claude Code was just pressed', 'reserved', { claudeRing: true }, 'S.claudeOpening = Date.now(); ']];
  assert.equal(new Set(places.map(([, state, live, setup]) => text(shownFor(state, live, undefined, setup).text))).size, places.length, 'eight different places');
  for (const [name, state, live, setup] of places) {
    const [bare, withCode] = [undefined, 'ab12cd34'].map(code => shownFor(state, live, code, setup));
    assert.deepEqual([lines(bare), lines(withCode)], [[CLAUDE_LINE], [coded]], name);
    // Nothing else of the place changes.
    assert.equal(text(withCode.text).replace(coded, CLAUDE_LINE), text(bare.text), name);
    assert.deepEqual([withCode.needs, withCode.due, Boolean(withCode.button)], [bare.needs, bare.due, Boolean(bare.button)], name);
    // A code of any other shape is not shown: the line is the bare one.
    for (const code of ['AB12CD34', 'ab12cd3', 'ab12cd345', ' ab12cd34', 'ab12cd34 ', 'ab12cd3g', 12345678, null, ''])
      assert.deepEqual(lines(shownFor(state, live, code, setup)), [CLAUDE_LINE], name + ' ' + JSON.stringify(code));
  }
  // The numbered steps carry the line as step 2, with Copy.
  for (const live of [{}, { claudeWindows: 1 }]) {
    const drawn = stepsOf(shownFor('reserved', live, 'ab12cd34'));
    assert.equal(drawn.steps[1], 'Type this line in that window: ' + coded + ' Copy');
    assert.deepEqual([drawn.lineAt, drawn.line, drawn.copy], [1, [coded], ['Copy']]);
  }
  // The line of one task never carries the code of another: each task's own hand-off gives it.
  assert.deepEqual(lines(shownFor('reserved', { claudeWindows: 1 }, '0123abcd')), [CLAUDE_LINE + '. Task code 0123abcd']);
});

test('S21 Home, the window and the guide: the Home line shows the line with the code of its row, Home is drawn again when the code changes, the window ' +
  'tells the person to type the line the screen shows, and the guide says what the code is for', async () => {
  const lines = node => all(node, classed('brain-codex-line')).map(text);
  const coded = CLAUDE_LINE + '. Task code ab12cd34';
  assert.deepEqual(lines(draw('claudeWaitLine(3, code)', { code: 'ab12cd34' })), [coded]);
  for (const code of ['AB12CD34', 'ab12cd3', 12345678, null, ''])
    assert.deepEqual(lines(draw('claudeWaitLine(3, code)', { code })), [CLAUDE_LINE], JSON.stringify(code));
  assert.deepEqual(lines(draw('claudeWaitLine(3)', {})), [CLAUDE_LINE]);
  assert.equal(text(draw('claudeWaitLine(3, code)', { code: 'ab12cd34' })).replace(coded, CLAUDE_LINE), text(draw('claudeWaitLine(3)', {})), 'the Home line is otherwise as before');
  const page = read('ui/app.js');
  assert.ok(page.includes('claudeWaitLine(item.claudeLine, item.claudeCode)'), 'the Home row hands its code to the line');
  assert.ok(page.includes('row.claudeLine ?? null, row.claudeCode ?? null]'), 'a change of the code draws Home again');
  // Every place in the page that asks for the Claude Code line gives it the hand-off's code, and none shows the line bare.
  // S22: nine, with the line of a window that was rung and has not taken its task.
  assert.equal(page.split('claudeLine(task.dispatch?.code)').length - 1, 9);
  assert.equal(page.split('claudeLine()').length - 1, 0);
  // The window's own steps send the person to the line the screen shows.
  const { stepsFor, ringKeptOff } = await import('../bin/spiralmesh-claude-work.mjs');
  assert.equal(stepsFor()[1], 'When the project screen shows a task for Claude Code, come to this window and type the line that screen shows. ' +
    'The line starts with Continue this project and ends with a task code.');
  assert.ok(ringKeptOff(['DISABLE_TELEMETRY']).endsWith('For each task, type the line the project screen shows.'));
  // The guide and the README say what the code is for and what each refusal means.
  const guide = read('docs/BETA1-GUIDE.md').replace(/\s+/g, ' ');
  for (const words of ['Click into the window and type the line the screen shows: Continue this project. Task code 3f9a2c1b The line ends with a task code,',
    'The code names this one task, so the line of one project never opens the task of another. [Copy] beside the line copies the line with its code. ' +
      'If the task that a line names is no longer waiting (stopped, finished or handed off again), the window opens nothing and tells you to copy the ' +
      'line the screen shows now.',
    // S22: a line with no code opens no new task.
    'A line without a code opens no new task, even when only one project waits: the window asks you for the line from the page of the project you ' +
      'mean. Only a window that already has a task open shows you that same task again.',
    'The typed line always works. A ring opens the task it was rung for and no other: if that task is no longer waiting, the ring opens nothing.',
    'Type the line once for each Claude Code task, and leave the window open between tasks.'])
    assert.ok(guide.includes(words), words);
  assert.ok(read('README.md').replace(/\s+/g, ' ').includes('A Claude Code task starts when you type one line in the Claude Code window you open from the ' +
    'project screen. A Codex task starts when you type one line in a new Codex chat in the SPIRALMESH Codex folder. The screen shows each line, with ' +
    'Copy, and each line ends with a code that names its task.'));
});
