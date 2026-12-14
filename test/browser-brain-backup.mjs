// Beta 1, Directive 010 item 2 (Step B) in the real installed browser against the real service: the plan shows each
// task's backup before the one approval; no Claude Code window opens task 1, so the Codex stand-in takes it and the owner
// sees one line; task 2's check moves to Claude Code and, with no window there either, waits visibly rather than let
// Codex check its own work; the owner names Claude Code, starts task 2 again and the work finishes. KIPP's made-up
// fixture D010-BID-SYNTHETIC-01. No real AI runs: this script plays the Claude window over its local ticket, a recorder
// stands in for the Codex launcher, and the short stall times come only from this harness (createApp option workStall).
// Beta 1.1 (design 1, rulings R2 and R4): the Claude Code window this script plays is a plain one, never rung; each Claude Code
// task it does starts with the typed line, which this script plays by opening the task with no hand-off named. Team and setup
// says to type the line and names no channel.
// Candidate 4, the v1.6 look (THE_BRIDGE's items 2 and 5, Tally's rulings B3 and B5): (f) Team and setup shows the Coming
// features as words only, five cards in order, each marked Coming, with nothing to press or focus; (g) the step that needs the
// owner shows in amber.
// Usage: node test/browser-brain-backup.mjs <browser executable> [output folder for the screenshots]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { openControl } from './local-browser-control.mjs';

const browserPath = process.argv[2];
if (!browserPath) throw Error('Supply the installed browser executable.');
const out = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (out) await mkdir(out, { recursive: true });
const ask = 'Draft an internal quote for 10 imaginary Widget-Z units, fictional unit cost 20 credits, fixed delivery cost 30 credits. No outbound actions.';

async function until(check, reason, tries = 250) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await sleep(60); }
  throw Error(reason);
}

const runs = [];
const prepareCodexWork = async () => ({ async start(options) {
  await options.beforeSpawn?.();
  let finish;
  const completion = new Promise(resolve => { finish = resolve; });
  options.signal?.addEventListener('abort', () => finish({ state: 'stopped' }), { once: true });
  runs.push({ ...options, finish });
  return { completion };
} });
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-backup-'));
const app = await createApp({ dataDir, demo: true, beta1: true, log: () => {}, prepareCodexWork, openClaudeWindow: async () => {}, workWaitMs: 150,
  workStall: { windowMs: 3000, resultMs: 30000 } });
const { launchUrl } = await app.listen(0);

const seat = client => {
  const session = randomBytes(16).toString('hex');
  // Beta 1.1 (R2, R4): a plain window, as the default bridge is: its wait calls ask for no ring. refusals: the caller reads a
  // refusal itself.
  return async (action, body = {}, headers = {}, refusals = false) => {
    const ticket = JSON.parse(await readFile(path.join(dataDir, 'brain-work', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session, ...headers } });
    const json = await r.json();
    if (!refusals) assert.ok(r.ok, action + ': ' + JSON.stringify(json));
    return json;
  };
};
const passAll = card => card.save.verdicts?.map(v => ({ task: v.task, check: v.check, passed: true }));
const claude = seat('claude');
const codex = seat('codex');
// Beta 1.1 (R2): the typed line, in a plain Claude Code window. S22: the line the person types is the one the screen shows,
// and it ends with the task code; a line with no code opens no new task. This stand-in reads the code where Home's line
// gets it (GET /api/brain, with the page's own session: shown.read, set where the page is open), and sends a line with no
// code only while Home shows none. While no task is handed to Claude Code there is nothing to open, so this asks again, as
// a person types the line once the screen shows it.
const shown = { read: null };
async function typeTheLine(claude) {
  let card = null;
  await until(async () => {
    let rows = [];
    try { rows = ((await shown.read?.())?.projects ?? []).filter(row => row.claudeCode); } catch { return false; }
    const got = await claude('open', rows.length === 1 ? { code: rows[0].claudeCode } : {}, {}, true);
    if (got.error) {
      assert.ok(['WORK_NOTHING_FOR_YOU', 'WORK_PICK_A_PROJECT', 'WORK_TASK_CODE_STALE'].includes(got.error), JSON.stringify(got));
      return false;
    }
    card = got;
    return true;
  }, 'No Claude Code task opened for the typed line.');
  return card;
}
async function claudeDoes(text) {
  const card = await typeTheLine(claude);
  await claude('save', { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, { 'x-spiralmesh-work-dispatch': card.dispatch });
  return card;
}
async function codexDoes(index, text) {
  await until(() => runs.length > index, `Codex run ${index + 1} did not start.`);
  const headers = { 'x-spiralmesh-work-dispatch': runs[index].assignmentId, 'x-spiralmesh-work-token': runs[index].sessionToken };
  const card = await codex('open', {}, headers);
  await codex('save', { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, headers);
  return card;
}

const profile = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-backup-ui-'));
const chrome = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
  '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=localhost;127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const exited = once(chrome, 'exit');
let tab;
try {
  let port;
  await until(async () => { try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; }
    catch { /* The browser is starting */ } return port; }, 'Browser did not start.');
  tab = await openControl(port);
  await tab.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 2800, deviceScaleFactor: 1, mobile: false });
  const contains = text => tab.evaluate('document.querySelector("main")?.innerText.includes(' + JSON.stringify(text) + ')');
  // S22: the Claude Code stand-in reads the task code where Home's line gets it, with the page's own session.
  shown.read = () => tab.evaluate('fetch("/api/brain", { credentials: "same-origin" }).then(r => r.json())');
  const toastSays = text => tab.evaluate('(document.querySelector("#toast")?.textContent ?? "").includes(' + JSON.stringify(text) + ')');
  const button = label => 'Array.from(document.querySelectorAll("main button")).find(b => b.textContent === ' + JSON.stringify(label) + ')';
  const press = label => tab.evaluate(button(label) + '.click()');
  const fill = (selector, text) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); box.value = ' +
    JSON.stringify(text) + '; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
  // Candidate 4, the v1.6 look: each picture twice, in light and in dark (this PC may default to either), then the page's own
  // setting again. Only with an output folder, so a drill run (no folder) is unchanged.
  const shot = async name => {
    if (!out) return;
    for (const value of ['light', 'dark']) {
      await tab.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
      const image = await tab.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(path.join(out, name.replace(/\.png$/, '-' + value + '.png')), Buffer.from(image.data, 'base64'));
    }
    await tab.command('Emulation.setEmulatedMedia', { features: [] });
  };

  // The owner names Claude Code once; every label follows.
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open.');
  // Step C: names live on Team and setup.
  await tab.evaluate('document.querySelector("nav [data-view=\\"setup\\"]").click()');
  await until(() => contains('Team and setup'), 'The setup screen did not open.');
  // Beta 1.1 (R2): the Claude Code step says to type the line in the window, and names no channel.
  await until(() => contains('Press it: a Claude Code window opens on your own Claude Code sign-in. Then type the line the project screen shows in that ' +
    'window; the line has Copy. Opening it approves nothing.'), 'Team and setup did not say to type the line in the Claude Code window.');
  assert.equal(await contains('SPIRALMESH channel'), false, 'Team and setup named a channel.');
  // (f) THE_BRIDGE's item 5 and his choice of 2026-12-12: one Coming features section, words only, in the words of the beta page.
  // First, nothing in the section can be pressed or focused: no control, link, fold or tabindex, and no event handler on any
  // element in it. Then every word in the section, in order (no date and no other word), and its five cards, each marked Coming.
  const COMING = [['Local AI', 'Use an AI model that runs on your own computer.'], ['Use your own API key', 'Connect with a key from your AI provider.'],
    ['Gemini and Grok', 'Connect through the Article 11 AI Connector.'],
    ['Names and roles', 'Make your AIs an executive team: a name and a role title for each, or keep the stock names.'],
    ['A page for each AI', "Written in that AI's own words. Each AI reads the project rules and says yes or no before joining."]];
  const SECTION = 'document.querySelector("main .brain-coming-grid")?.closest("section.card")';
  const pressable = await tab.evaluate('(() => { const section = ' + SECTION + '; return section ? [...section.querySelectorAll("button, a, input, select, ' +
    'textarea, summary, iframe, [tabindex], [contenteditable], [onclick]")].map(item => item.outerHTML.slice(0, 80)) : null; })()');
  assert.ok(pressable, 'A coming option did not say Coming: Team and setup has no Coming features section.');
  const { result: found } = await tab.command('Runtime.evaluate', { expression: SECTION });
  const handlers = (await tab.command('DOMDebugger.getEventListeners', { objectId: found.objectId, depth: -1, pierce: true })).listeners.map(item => item.type);
  await tab.command('Runtime.releaseObject', { objectId: found.objectId });
  assert.deepEqual([pressable, handlers], [[], []], 'A coming option offered something to press. ' + JSON.stringify([pressable, handlers]));
  const coming = await tab.evaluate('(() => { const section = ' + SECTION + '; const words = []; const walk = document.createTreeWalker(section, NodeFilter.SHOW_TEXT); ' +
    'while (walk.nextNode()) { const text = walk.currentNode.textContent.trim(); if (text) words.push(text); } ' +
    'return { words, cards: [...section.querySelector(".brain-coming-grid").children].map(card => [card.className, ' +
    'card.querySelector(":scope > p > span.chip.neutral")?.textContent ?? null, card.querySelector(":scope > h3")?.textContent ?? null, ' +
    'card.querySelector(":scope > h3 + p")?.textContent ?? null]) }; })()');
  assert.deepEqual(coming, { words: ['Coming features', 'Not in this beta yet.', ...COMING.flatMap(([title, text]) => ['Coming', title, text])],
    cards: COMING.map(([title, text]) => ['card brain-coming', 'Coming', title, text]) }, 'A coming option did not say Coming. ' + JSON.stringify(coming));
  await until(() => contains('Claude Code · Codex'), 'The product names did not show.');
  await shot('00-team-and-setup.png');
  await press('Change names');
  await until(() => tab.evaluate('Boolean(document.querySelector("input[aria-label=\\"Name beside Claude Code\\"]"))'), 'The name box did not open.');
  await fill('input[aria-label="Name beside Claude Code"]', 'Tally');
  await press('Save names');
  await until(() => toastSays('Names saved. They are labels only.'), 'The names were not saved.');
  await until(() => contains('Claude Code (Tally) · Codex'), 'The chosen name did not show beside the product.');
  await tab.evaluate('document.querySelector("nav [data-view=\\"home\\"]").click()');
  await until(() => contains('What do you want done?'), 'Home did not open again.');

  // The plan shows each task's backup and the stall rule before the one approval.
  await fill('textarea[aria-label="What do you want done?"]', ask);
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1'), 'The proposed plan did not appear.');
  assert.ok(await contains('Claude Code (Tally): Claude Code is the best fit for planning and writing, and turns your words into the brief everyone works from.'));
  assert.equal(await tab.evaluate('document.querySelector(".brain-facts dd").textContent'), 'Codex', 'the first task names Codex as its backup');
  // Fix (a): task 2 checks the work of Claude Code, its backup, so that backup checks only if the work moves to Codex first.
  assert.equal(await tab.evaluate('document.querySelectorAll(".brain-facts dd")[2].textContent'),
    'Claude Code (Tally), only if the work this task checks moves to Codex first, so work is never checked by the AI that did it', 'The check did not say when its backup checks.');
  assert.ok(await contains('If an AI stalls, the backup named on that task takes the same task under this one approval'));
  // CASE's goalpost check of Step B (9d360782): the one-line limit is on the plan before approval.
  assert.ok(await contains('When one check covers several tasks by the same AI, a stall there waits for you instead of switching AIs.'));
  await shot('01-plan-with-backups.png');
  await press('Approve plan');

  // No window opens task 1: the Codex stand-in takes it, and the owner sees one line.
  await until(() => runs.length === 1, 'Codex did not take task 1.');
  await until(() => contains('Claude Code (Tally) stalled on task 1: no Claude Code window opened it within 10 minutes. Codex took over task 1, with the same task card and decisions, under your one approval.'),
    'The takeover line did not appear.');
  await shot('02-takeover-line.png');
  const first = await codexDoes(0, 'Internal quote draft: cost 230 credits, total 276 credits. No outbound action.');
  assert.deepEqual([first.task.id, first.task.ai, first.task.insteadOf], ['T1', 'codex', 'claude']);

  // Task 2 checks Codex's work, so it moves to Claude Code; with no window there, it waits visibly.
  await until(() => contains('Codex wrote the work task 2 checks, so Claude Code (Tally) checks it instead.'), 'The check-moves line did not appear.');
  await until(() => contains('No Claude Code window opened task 2 within 10 minutes. Its backup wrote the work this task checks, and work is never checked by the AI that did it.'),
    'Task 2 was not held visibly.');
  // (g) The step that needs the owner is amber: the now card's border and background are the light tokens --warn-line (#F2C66D)
  // and --warn-pale (#FEF6E0), read in light, since this PC may default to dark; then the page's own setting again.
  await tab.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const amber = await tab.evaluate('(() => { const card = document.querySelector("main .brain-now-card.needs"); if (!card) return null; ' +
    'const style = getComputedStyle(card); return [style.borderTopColor, style.backgroundColor]; })()');
  await tab.command('Emulation.setEmulatedMedia', { features: [] });
  assert.deepEqual(amber, ['rgb(242, 198, 109)', 'rgb(254, 246, 224)'], 'The step that needs you was not shown in amber. ' + JSON.stringify(amber));
  assert.equal(runs.length, 1, 'Codex never checks its own work');
  await shot('03-held-visibly.png');

  // A window is open and the line is typed in it; the owner starts task 2 again, and the work finishes with one more Codex run
  // for task 4.
  const second = claudeDoes('Checked: 10 x 20 + 30 = 230; plus 20 percent is 276.');
  await press('Start task 2 again');
  assert.deepEqual([(await second).task.id, (await second).task.insteadOf], ['T2', 'codex']);
  // F-W6: the decision names Claude Code, which has task 2 after the independence move, not Codex, which the plan named.
  await until(() => contains('You started task 2 again, with Claude Code'), 'The Start again decision did not name the AI that has the task.');
  await claudeDoes('Quote package draft for review. Not sent.');
  await codexDoes(1, 'Review of the package.');
  await until(() => contains('Finished. Every task is done, and each piece of work was checked by a different AI than the one that did it.'), 'The work did not finish.');
  assert.ok(await contains('Codex (instead of Claude Code (Tally))'));
  await shot('04-finished.png');

  // OI-0133 and OI-0134: a second project. Task 3 stalls under a check it shares with task 5, so moving it alone would mix
  // that check. The owner gives both tasks to Codex with one press. Codex then says in one line that it cannot do task 3,
  // and the owner reads its words, with nothing saved and no other AI pushed onto the task.
  await press('Start another project');
  await until(() => contains('What do you want done?'), 'Home did not open for the second project.');
  await fill('textarea[aria-label="What do you want done?"]', 'Things to do:\n- write the launch email\n- build the signup script\n- compare three mail services');
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1') && contains('compare three mail services'), 'The second plan did not appear.');
  await press('Approve plan');
  await claudeDoes('Brief.');
  await codexDoes(2, 'Review of the brief.');
  await until(() => contains('You can give tasks 3 and 5 to Codex together'), 'The move of both tasks was not offered.');
  assert.ok(await contains('No Claude Code window opened task 3 within 10 minutes. Moving it would leave one check over work by both AIs, and work is never checked by the AI that did it.'));
  await until(() => contains('Codex then does all of that work, on your ChatGPT plan, and the other AI checks it.'), 'The move did not say whose plan pays.');
  assert.equal(await tab.evaluate(button('Start task 3 again') + ' !== undefined'), true);
  await shot('05-move-offered.png');
  await press('Give tasks 3 and 5 to Codex');
  await until(() => contains('You gave tasks 3 and 5 to Codex together, after Claude Code (Tally) stalled on task 3.'), 'The owner decision for the move did not appear.');
  await until(() => contains('They keep their task cards and your decisions, under your one approval.'), 'The line for the moved tasks did not appear.');
  await until(() => runs.length === 4, 'Codex was not started on task 3.');
  const moved = { 'x-spiralmesh-work-dispatch': runs[3].assignmentId, 'x-spiralmesh-work-token': runs[3].sessionToken };
  const card = await codex('open', {}, moved);
  assert.deepEqual([card.task.id, card.task.ai, card.task.insteadOf], ['T3', 'codex', 'claude']);
  await codex('blocked', { delivery: card.delivery, why: 'The mail list this task needs is not among the files I was given.' }, moved);
  await until(() => contains('Codex reports being unable to do task 3: "The mail list this task needs is not among the files I was given."'), 'The line from the AI did not appear.');
  await until(() => contains('Nothing was saved for this task, and no other AI took it.'), 'The screen did not say that nothing was saved.');
  await until(() => contains('If a file is missing, stop this work and start a new project with that file: the files of a project cannot change.'),
    'The screen did not say what to do about a missing file.');
  await until(() => contains('Codex reported being unable to do task 3: "The mail list this task needs is not among the files I was given."'),
    'The history did not keep the line from the AI.');
  assert.equal(await tab.evaluate(button('Start task 3 again') + ' !== undefined'), true);
  assert.equal(await tab.evaluate(button('Stop this work') + ' !== undefined'), true);
  assert.equal(runs.length, 4, 'no other AI was started on it');
  await shot('06-ai-says-it-cannot.png');
  console.log('Beta 1 Step B browser journey passed: backups on the plan, one takeover line, a check moved to stay independent and held visibly, names beside products, finished; two tasks given to the backup together with one press; an AI that cannot do a task is quoted.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
