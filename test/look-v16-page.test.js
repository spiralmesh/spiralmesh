// Candidate 4, the v1.6 look (THE_BRIDGE's item 2): what the project screen draws for the progress track, the task chips and the
// finished tiles, drawn in a VM with no browser and no network, as test/codex-app-page.test.js draws it, and the order in which
// the page reads the service. Tally's rulings after the look's review: a stop and a chip are amber when their task needs the
// person (blocked or interrupted), while a codex-app task waits for a Codex chat, and while the top line asks for Open Claude
// Code for that task (S2), so the screen gives one amber signal; a stopped task's stop is amber, not grey; the tiles count the
// tasks left unchecked by the person's choice; and the page reads the open project before the project list, so the list never
// shows that project older than the screen above it (O3). Invented content only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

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
  const document = { addEventListener() {}, querySelectorAll: () => [], querySelector: () => new Element('div'),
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

test('v1.6 page: each progress stop shows its task state, amber when the task needs the person or is stopped', () => {
  const stops = (tasks, due = null) => Array.from(draw('workTrack(work, due)', { work: { tasks }, due }).kids, li => li.className);
  assert.deepEqual(stops([task(1, 'claude', 'done'), task(2, 'codex', 'dispatched', { dispatch: { route: 'codex-exec', state: 'started', at } }),
    task(3, 'claude', 'ready'), task(4, 'codex', 'waiting'), task(5, 'claude', 'blocked'), task(6, 'codex', 'interrupted'), task(7, 'claude', 'stopped')]),
  ['brain-stop done', 'brain-stop now', 'brain-stop now', 'brain-stop waiting', 'brain-stop needs', 'brain-stop needs', 'brain-stop stopped']);
  // A codex-app task no Codex chat opened waits for the line the person types; once a chat opened it, it is with Codex.
  assert.deepEqual(stops([task(1, 'codex', 'dispatched', { dispatch: app }), task(2, 'codex', 'dispatched', { dispatch: { ...app, state: 'opened' } })]),
    ['brain-stop needs', 'brain-stop now']);
  // The task the top line asks Open Claude Code for (due) needs the person; the others keep their state.
  const claude = task(1, 'claude', 'dispatched', { dispatch: { route: 'claude-session', state: 'reserved', at } });
  assert.deepEqual(stops([claude, task(2, 'codex', 'waiting')], 'T1'), ['brain-stop needs', 'brain-stop waiting']);
  assert.deepEqual(stops([claude, task(2, 'codex', 'waiting')]), ['brain-stop now', 'brain-stop waiting']);
  // Each stop draws its AI's badge, then the task number, then the AI and the task's own state words.
  const track = draw('workTrack(work, null)', { work: { tasks: [task(1, 'claude', 'done'), task(2, 'codex', 'waiting')] } });
  assert.equal(track.attrs['aria-label'], 'Progress');
  assert.deepEqual(Array.from(track.kids, li => [li.kids[0].attrs['data-ai'], text(li.kids[1]), text(li.kids[2])]),
    [['claude', 'Task 1', 'Claude Code \u00b7 Done'], ['codex', 'Task 2', 'Codex \u00b7 Waiting to start']]);
});

test('v1.6 page: a task chip is amber when its task needs the person: blocked, interrupted, waiting for a Codex chat, or due for Open Claude Code', () => {
  const chip = (one, due = null) => draw('taskChip(one, due)', { one, due }).className;
  assert.deepEqual(['done', 'dispatched', 'ready', 'waiting', 'blocked', 'interrupted', 'stopped'].map(state => chip(task(1, 'claude', state))),
    ['chip done', 'chip working', 'chip working', 'chip neutral', 'chip needs', 'chip needs', 'chip stopped']);
  assert.equal(chip(task(2, 'codex', 'dispatched', { dispatch: app })), 'chip needs', 'no Codex chat opened task 2');
  assert.equal(chip(task(2, 'codex', 'dispatched', { dispatch: { ...app, state: 'opened' } })), 'chip working', 'a Codex chat opened task 2');
  assert.equal(chip(task(1, 'claude', 'dispatched'), 'T1'), 'chip needs', 'the top line asks Open Claude Code for task 1');
  assert.equal(chip(task(1, 'claude', 'dispatched'), 'T2'), 'chip working', 'the top line is about another task');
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

test('v1.6 page: while the top line asks for Open Claude Code, the top card, the progress stop and the chip of that task are all amber; once a window has the task, none is', () => {
  const amber = [['brain-now-card needs'], ['brain-stop needs', 'brain-stop waiting'], ['chip needs', 'chip neutral']];
  assert.deepEqual(signals(view({}, {})), amber, 'no Claude Code window is open');
  assert.deepEqual(signals(view({ claudePending: at }, {})), amber, 'the window that was opened has not connected');
  // While the window opens (no button), and once a window was rung for the task or holds it, the task is with Claude Code.
  const working = [['brain-now-card'], ['brain-stop now', 'brain-stop waiting'], ['chip working', 'chip neutral']];
  assert.deepEqual(signals(view({}, {}), 'S.claudeOpening = Date.now(); '), working, 'Claude Code is opening');
  assert.deepEqual(signals(view({ claudeWindows: 1 }, { state: 'rung' })), working, 'a window was rung');
  assert.deepEqual(signals(view({ claudeWindows: 1 }, { state: 'opened' })), working, 'a window holds the task');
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
