// Candidate 4, the v1.6 look (THE_BRIDGE's item 2): what the project screen draws for the progress track, the task chips and the
// finished tiles, drawn in a VM with no browser and no network, as test/codex-app-page.test.js draws it, and the order in which
// the page reads the service. Tally's rulings after the look's review: a stop and a chip are amber when their task needs the
// person (blocked or interrupted), while a codex-app task waits for a Codex chat, and while the top line asks for Open Claude
// Code for that task (S2), so the screen gives one amber signal; a stopped task's stop is amber, not grey; the tiles count the
// tasks left unchecked by the person's choice; and the page reads the open project before the project list, so the list never
// shows that project older than the screen above it (O3). Invented content only.
// Beta 1.1 (design 1, rulings R5, R7 and R8): a Claude Code task handed over that no Claude Code window opened waits for the line
// the person types in that window, so its stop and its chip are amber by themselves, like a Codex task that waits for a chat;
// in Beta 1 the footer names the release before the package version; and a shared project that is gone, or a view this build
// does not know, lands on Home in Beta 1, never on the earlier workbench.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { PRODUCT } from '../src/server.js';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const pageSources = ['ui/developer-ui.js', 'ui/app.js'].map(read);
function page() {
  class Element {
    constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; }
    append(...kids) { this.kids.push(...kids); }
    replaceChildren(...kids) { this.kids = kids; }
    addEventListener() {}
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() {}
  }
  // Beta 1.1: one element per selector, as a page has, so a test can read what the page wrote to the footer or the Home button.
  const found = new Map();
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: selector => found.get(selector) ?? found.set(selector, new Element('div')).get(selector),
    createElement: tag => new Element(tag), createTextNode: value => value };
  const context = createContext({ document, Node: Element, crypto: globalThis.crypto, setTimeout() {}, clearTimeout() {},
    fetch: async () => { throw Error('This drawing makes no request.'); } });
  for (const source of pageSources) runInContext(source, context);
  return context;
}
function draw(expression, values) {
  const context = page();
  Object.assign(context, structuredClone(values));
  return runInContext(expression, context);
}
// The text of a drawing, the elements in it that match, and the classes of those whose class starts with a prefix.
const text = node => node === null || node === undefined || node === false ? '' : Array.isArray(node) ? Array.from(node, text).join('')
  : typeof node === 'object' ? text(node.kids) : String(node);
const all = (node, match) => node === null || typeof node !== 'object' ? [] : Array.isArray(node) ? Array.from(node).flatMap(kid => all(kid, match))
  : [...(match(node) ? [node] : []), ...all(node.kids, match)];
const classes = (node, prefix) => all(node, item => typeof item.className === 'string' && item.className.startsWith(prefix)).map(item => item.className);

const at = '2026-12-11T20:00:00.000Z';
const task = (position, ai, state, more = {}) => ({ id: 'T' + position, position, title: 'Invented task ' + position, ai, role: 'work', state,
  attempt: 1, files: [], ...more });
const app = { route: 'codex-app', state: 'reserved', at };
// A Claude Code task handed over, with the state of its hand-off: reserved (no window opened it), rung (the developer option) or opened.
const claude = state => task(1, 'claude', 'dispatched', { dispatch: { route: 'claude-session', state, at } });

test('v1.6 page: each progress stop shows its task state, amber when the task needs the person or is stopped', () => {
  const stops = (tasks, due = null) => Array.from(draw('workTrack(work, due)', { work: { tasks }, due }).kids, li => li.className);
  assert.deepEqual(stops([task(1, 'claude', 'done'), task(2, 'codex', 'dispatched', { dispatch: { route: 'codex-exec', state: 'started', at } }),
    task(3, 'claude', 'ready'), task(4, 'codex', 'waiting'), task(5, 'claude', 'blocked'), task(6, 'codex', 'interrupted'), task(7, 'claude', 'stopped')]),
  ['brain-stop done', 'brain-stop now', 'brain-stop now', 'brain-stop waiting', 'brain-stop needs', 'brain-stop needs', 'brain-stop stopped']);
  // A codex-app task no Codex chat opened waits for the line the person types; once a chat opened it, it is with Codex.
  assert.deepEqual(stops([task(1, 'codex', 'dispatched', { dispatch: app }), task(2, 'codex', 'dispatched', { dispatch: { ...app, state: 'opened' } })]),
    ['brain-stop needs', 'brain-stop now']);
  // Beta 1.1 (R5): a Claude Code task handed over that no window opened waits for the typed line and needs the person by itself,
  // with no due (before Beta 1.1 its stop said now); once a window opened it, it is with Claude Code.
  for (const state of ['reserved', 'rung'])
    assert.deepEqual(stops([claude(state), task(2, 'codex', 'waiting')]), ['brain-stop needs', 'brain-stop waiting'], state);
  assert.deepEqual(stops([claude('opened'), task(2, 'codex', 'waiting')]), ['brain-stop now', 'brain-stop waiting']);
  assert.deepEqual(stops([claude('opened'), task(2, 'codex', 'waiting')], 'T2'), ['brain-stop now', 'brain-stop needs']);
  // The task the top line asks Open Claude Code for (due) needs the person, here before it is handed over; the others keep
  // their state.
  assert.deepEqual(stops([task(1, 'claude', 'ready'), task(2, 'codex', 'waiting')], 'T1'), ['brain-stop needs', 'brain-stop waiting']);
  assert.deepEqual(stops([task(1, 'claude', 'ready'), task(2, 'codex', 'waiting')]), ['brain-stop now', 'brain-stop waiting']);
  // The stop says in words what its task waits for.
  assert.deepEqual(Array.from(draw('workTrack(work, null)', { work: { tasks: [claude('reserved'), claude('opened')] } }).kids, li => text(li.kids[2])),
    ['Claude Code \u00b7 Waiting for your Claude Code window', 'Claude Code \u00b7 With Claude Code']);
  // Each stop draws its AI's badge, then the task number, then the AI and the task's own state words.
  const track = draw('workTrack(work, null)', { work: { tasks: [task(1, 'claude', 'done'), task(2, 'codex', 'waiting')] } });
  assert.equal(track.attrs['aria-label'], 'Progress');
  assert.deepEqual(Array.from(track.kids, li => [li.kids[0].attrs['data-ai'], text(li.kids[1]), text(li.kids[2])]),
    [['claude', 'Task 1', 'Claude Code \u00b7 Done'], ['codex', 'Task 2', 'Codex \u00b7 Waiting to start']]);
});

test('v1.6 page: a task chip is amber when its task needs the person: blocked, interrupted, waiting for a Codex chat, waiting for the line typed in a Claude Code window, or due for Open Claude Code', () => {
  const chip = (one, due = null) => draw('taskChip(one, due)', { one, due }).className;
  assert.deepEqual(['done', 'dispatched', 'ready', 'waiting', 'blocked', 'interrupted', 'stopped'].map(state => chip(task(1, 'claude', state))),
    ['chip done', 'chip working', 'chip working', 'chip neutral', 'chip needs', 'chip needs', 'chip stopped']);
  assert.equal(chip(task(2, 'codex', 'dispatched', { dispatch: app })), 'chip needs', 'no Codex chat opened task 2');
  assert.equal(chip(task(2, 'codex', 'dispatched', { dispatch: { ...app, state: 'opened' } })), 'chip working', 'a Codex chat opened task 2');
  assert.equal(chip(task(1, 'claude', 'dispatched'), 'T1'), 'chip needs', 'the top line asks Open Claude Code for task 1');
  assert.equal(chip(task(1, 'claude', 'dispatched'), 'T2'), 'chip working', 'the top line is about another task');
  // Beta 1.1 (R5): a Claude Code task handed over is amber until a window opened it, with no due, and its words say what it waits for.
  assert.deepEqual(['reserved', 'rung', 'opened'].map(state => chip(claude(state))), ['chip needs', 'chip needs', 'chip working']);
  assert.deepEqual(['reserved', 'rung', 'opened'].map(state => text(draw('taskChip(one, null)', { one: claude(state) }))),
    ['Waiting for your Claude Code window', 'Waiting for your Claude Code window', 'With Claude Code']);
});

// A working project whose task 1 is for Claude Code, handed over with the window state given, and whose task 2 waits.
const view = (live, dispatch) => ({ project: { id: 'P-0a1b2c3d' }, plan: { unchecked: [] },
  live: { claudeWindows: 0, codexRunning: 0, codexRoute: 'codex-app', claudePending: null, ...live },
  work: { state: 'working', payers: {}, stall: { window: 10, result: 45 }, asks: [], takeovers: [], tasks: [
    task(1, 'claude', 'dispatched', { dispatch: { route: 'claude-session', state: 'reserved', at, ...dispatch } }), task(2, 'codex', 'waiting')] } });
// The top card's class, the progress stops' classes and the task list's chips, as the project screen draws them.
const signals = (one, setup = '') => {
  const panel = draw(setup + 'workPanel(view, {})', { view: one });
  const list = all(panel, item => item.className === 'brain-work-tasks brain-plan');
  assert.equal(list.length, 1, 'one task list');
  return [classes(panel, 'brain-now-card'), classes(panel, 'brain-stop '), classes(list[0], 'chip ')];
};

// Beta 1.1 (R5): the amber signal lasts until a window opened the task. Before Beta 1.1 it ended while the window opened and once a
// window was rung, which said Working; by default no window is rung now, so the typed line is due in those states too.
test('v1.6 page: until a Claude Code window opened the task (Open Claude Code asked for, the window opening, a window open, a window rung), the top card, the progress stop and the chip of that task are all amber; once a window opened the task, none is', () => {
  const amber = [['brain-now-card needs'], ['brain-stop needs', 'brain-stop waiting'], ['chip needs', 'chip neutral']];
  assert.deepEqual(signals(view({}, {})), amber, 'no Claude Code window is open');
  assert.deepEqual(signals(view({ claudePending: at }, {})), amber, 'the window that was opened has not connected');
  assert.deepEqual(signals(view({}, {}), 'S.claudeOpening = Date.now(); '), amber, 'Claude Code is opening');
  assert.deepEqual(signals(view({ claudeWindows: 1 }, {})), amber, 'a window is open and has not opened the task');
  // The developer option: the same while a window is about to be rung and while it is rung.
  assert.deepEqual(signals(view({ claudeRing: true }, {}), 'S.claudeOpening = Date.now(); '), amber, 'Claude Code is opening, with the ring');
  assert.deepEqual(signals(view({ claudeWindows: 1, claudeRingWindows: 1, claudeRing: true }, {})), amber, 'a window is about to be rung');
  assert.deepEqual(signals(view({ claudeWindows: 1, claudeRingWindows: 1, claudeRing: true }, { state: 'rung' })), amber, 'a window was rung');
  // S8: the option on and the window opened plain (the person's own switches keep the ring off): amber too, for the typed line.
  assert.deepEqual(signals(view({ claudeWindows: 1, claudeRing: true }, {})), amber, 'the option on, a plain window');
  // Once a window opened the task, the task is with Claude Code.
  const working = [['brain-now-card'], ['brain-stop now', 'brain-stop waiting'], ['chip working', 'chip neutral']];
  assert.deepEqual(signals(view({ claudeWindows: 1 }, { state: 'opened' })), working, 'a window opened the task');
  assert.deepEqual(signals(view({ claudeWindows: 1, claudeRingWindows: 1, claudeRing: true }, { state: 'opened' })), working, 'a window opened the task, with the ring');
  // Before the task is handed over, Open Claude Code is the labeled action: amber through due alone.
  const ready = (live, setup = '') => {
    const one = view(live, {});
    one.work.tasks[0] = task(1, 'claude', 'ready');
    return signals(one, setup);
  };
  assert.deepEqual(ready({}), amber, 'Open Claude Code is asked for a task not handed over yet');
  // The same task while the window that was opened has not connected, and while Claude Code opens: the top line names it as
  // due in each of those states too, and nothing else marks a task that is not handed over (the ported drill of 2026-12-13
  // found no test for it: with due left out of the not-connected line, every test passed).
  assert.deepEqual(ready({ claudePending: at }), amber, 'not handed over yet, and the window that was opened has not connected');
  assert.deepEqual(ready({}, 'S.claudeOpening = Date.now(); '), amber, 'not handed over yet, and Claude Code is opening');
});

test('v1.6 page: the finished tiles count the tasks done, the checks done and the tasks left unchecked by the person', () => {
  const tiles = one => Array.from(draw('doneTiles(view)', { view: one }).kids, tile => [text(tile.kids[0]), text(tile.kids[1])]);
  const tasks = [task(1, 'claude', 'done'), task(2, 'codex', 'done', { role: 'check' }), task(3, 'claude', 'done')];
  // Task 3 was left unchecked by the person's choice; T9 names no task of this work and is not counted.
  assert.deepEqual(tiles({ plan: { unchecked: ['T3', 'T9'] }, work: { tasks } }), [['3 of 3', 'tasks done'], ['1 of 1', 'checks done'], ['1', 'left unchecked']]);
  assert.deepEqual(tiles({ plan: { unchecked: [] }, work: { tasks } }), [['3 of 3', 'tasks done'], ['1 of 1', 'checks done'], ['0', 'left unchecked']]);
});

test('v1.6 page: the screen reads the open project before the project list, so the list never shows that project older than the screen above it', async () => {
  // The page's own refresh, with a stand-in for the service that records each request; nothing is drawn.
  const order = async open => {
    const context = page();
    context.calls = [];
    runInContext('S.view = "home"; S.brainProjectId = ' + JSON.stringify(open) + '; render = () => {}; api = async (method, url) => { ' +
      'calls.push(method + " " + url); if (url === "/api/state") return { beta1: true }; if (url === "/api/brain") return { projects: [] }; ' +
      'if (url.startsWith("/api/brain/projects/")) return { project: { id: "P-0a1b2c3d", status: "working" }, work: null, live: null }; return null; };', context);
    await runInContext('refresh(false)', context);
    return Array.from(context.calls).slice(0, 3);
  };
  assert.deepEqual(await order('P-0a1b2c3d'), ['GET /api/state', 'GET /api/brain/projects/P-0a1b2c3d', 'GET /api/brain']);
  assert.deepEqual(await order(null), ['GET /api/state', 'GET /api/brain', 'GET /api/brain/current-project']);
});

// S11 (the final review of the screens, finding 4): Home with no project open. The page's own timed read, against a
// stand-in for the service whose rows the test changes; render only counts. Before, the read took the new rows and
// drew nothing, so Home went on saying Working after a project had started to need the person.
test('S11 page: Home with no project open is drawn again when a row starts or stops needing the person, not for the same rows, and waits while the person types in a box until the box is left', async () => {
  const context = page();
  context.rows = [{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: false }];
  context.draws = 0;
  runInContext('S.view = "home"; S.brainProjectId = null; render = () => { draws++; }; ' +
    'api = async (method, url) => url === "/api/state" ? { beta1: true } : url === "/api/brain" ? { projects: rows } : null;', context);
  // The first read of a page draws once in any case (the project screen's own rule sees its first state); counts are from there.
  await runInContext('refresh(false)', context);
  const first = context.draws;
  const read = async rows => {
    if (rows) context.rows = rows;
    await runInContext('refresh(false)', context);
    return context.draws - first;
  };
  assert.equal(await read(), 0, 'the same rows');
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, claudeLine: 3 }]), 1, 'the project needs the person now');
  assert.equal(await read(), 1, 'the same rows again');
  // Each thing a row asks of the person moves Home by itself: the task number of the Claude Code line, a Codex line in its
  // place, the task number of the Codex line, a hold, and the row's status.
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, claudeLine: 5 }]), 2, 'the line is for another task');
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, codexChat: 4 }]), 3, 'a Codex line is due');
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, codexChat: 6 }]), 4, 'the Codex line is for another task');
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, codexChat: 6, held: true }]), 5, 'the project is on hold, and nothing else about the row changed');
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'finished', needsYou: false }]), 6, 'the project finished');
  assert.equal(await read(), 6);
  // The person is typing in the ask box: the drawing waits, and is made once the box is left.
  context.document.activeElement = { tagName: 'TEXTAREA' };
  assert.equal(await read([{ id: 'P-0a1b2c3d', title: 'Invented', status: 'working', needsYou: true, claudeLine: 1 }]), 6, 'typing: not drawn');
  assert.equal(await read(), 6, 'still typing, the same rows: the drawing is still owed');
  context.document.activeElement = { tagName: 'INPUT' };
  assert.equal(await read(), 6, 'typing in another box');
  context.document.activeElement = { tagName: 'BODY' };
  assert.equal(await read(), 7, 'the box was left: drawn once');
  assert.equal(await read(), 7);
});

// The page's own refresh against a stand-in for the service, which answers with the state given; nothing is drawn. The refresh
// is the one that follows a press (forced): on the older shared-project screen a timed refresh reads nothing.
const refreshed = async (before, state, read) => {
  const context = page();
  context.state = structuredClone(state);
  runInContext(before + ' render = () => {}; api = async (method, url) => url === "/api/state" ? state : url === "/api/brain" ? { projects: [] } : null;', context);
  await runInContext('refresh(true)', context);
  return runInContext(read, context);
};
const FOOT = 'document.querySelector("#foot-build").textContent';

test('Beta 1.1 page: in Beta 1 the footer says SPIRALMESH Beta 1.1, then the package version; outside Beta 1 the footer keeps its line', async () => {
  assert.equal(PRODUCT.release, 'Beta 1.1');
  assert.match(PRODUCT.version, /^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/);
  // The workspace sends PRODUCT as product in its state (src/server.js).
  assert.equal(await refreshed('', { beta1: true, product: PRODUCT }, FOOT), 'SPIRALMESH Beta 1.1 \u00b7 package ' + PRODUCT.version +
    ' \u00b7 Project records are saved on this PC. The AI services you approve receive what their tasks need.');
  assert.equal(await refreshed('', { beta1: false, product: PRODUCT }, FOOT), 'SpiralMesh ' + PRODUCT.version +
    ' \u00b7 Local edition: runs on this computer only. Stop is always on screen.');
});

test('Beta 1.1 page: in Beta 1 a shared project that is gone lands on Home, with Home marked as the open page, never on the earlier workbench; outside Beta 1 it lands on the jobs view as before', async () => {
  // Not the first read: the person was on the shared project when the workspace stopped offering one.
  const lands = beta1 => refreshed('S.state = { beta1: ' + beta1 + ', sharedProject: true }; S.view = "shared"; S.sharedProject = { kept: true }; S.sharedOpen = true;',
    { beta1, sharedProject: false }, '[S.view, S.sharedProject, S.sharedOpen, document.querySelector(\'nav [data-view="home"]\').attrs["aria-current"]]');
  assert.deepEqual(Array.from(await lands(true)), ['home', null, false, 'page']);
  assert.deepEqual(Array.from(await lands(false)), ['jobs', null, false, 'false']);
  // While the workspace still offers the shared project, the view stays.
  assert.equal(await refreshed('S.state = { beta1: true, sharedProject: true }; S.view = "shared";', { beta1: true, sharedProject: true }, 'S.view'), 'shared');
});

test('Beta 1.1 page: a view this build does not know draws Home in Beta 1 and the earlier jobs view outside Beta 1 or in a saved run', () => {
  const drawn = state => Array.from(draw('viewHome = () => "home"; viewJobs = () => "jobs"; S.state = state; S.view = "nowhere"; render(); ' +
    'document.querySelector("#main").kids', { state }));
  assert.deepEqual(drawn({ beta1: true }), ['home']);
  assert.deepEqual(drawn({ beta1: false }), ['jobs']);
  assert.deepEqual(drawn({ beta1: true, recordView: { jobId: 'J-0a1b2c3d' } }), ['jobs']);
  // A view this build knows is drawn as before.
  assert.deepEqual(Array.from(draw('viewHome = () => "home"; viewJobs = () => "jobs"; S.state = { beta1: true }; S.view = "jobs"; render(); ' +
    'document.querySelector("#main").kids', {})), ['jobs']);
});
