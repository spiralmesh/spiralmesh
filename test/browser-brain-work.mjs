// Beta 1, Slice 2 in the real installed browser against the real service: ask, approve once, and watch the plan's
// tasks advance on the project screen. The owner presses Open Claude Code when Claude has a task and no Claude window is
// open; Claude's saved brief reaches Codex byte for byte with the owner's decision; each check is by the other AI; the
// project finishes with its receipt; and a restart reopens the same finished project and receipt with no new AI work.
// No real AI runs: this script plays the Claude window over its local ticket, and a recorder stands in for the Codex
// launcher (the real one is src/shared-project-codex.js).
// Beta 1.1 (design 1, rulings R2, R4, R5 and R8): the Claude Code window this script plays is a plain one, as the default
// window is. The workspace never rings it; each Claude Code task starts when the line Continue this project is typed, which
// this script plays by opening the task with no hand-off named. Until a window opened the task the screen says Needs you and
// shows the line with Copy, on the project and on Home, and no screen speaks of a ring or a warning. The footer names Beta 1.1.
// Candidate 4, the v1.6 look (THE_BRIDGE's item 2, Tally's ruling B5): (h) each plan step carries the badge of its AI, (i) the
// progress track shows task 1 done and task 2 now, (j) the finished project shows its three tiles.
// Usage: node test/browser-brain-work.mjs <browser executable> [output folder for the screenshots]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { openControl } from './local-browser-control.mjs';

const browserPath = process.argv[2];
if (!browserPath) throw Error('Supply the installed browser executable.');
const out = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (out) await mkdir(out, { recursive: true });
const ask = 'Write a short guide to brewing green tea';
const brief = 'Brief: a one-page guide to green tea.\n- Water at 80 C, never boiling\n- Steep for 2 minutes\n';
const guide = '# Green tea\n\nHeat the water to 80 C and steep for 2 minutes.\n';
const sha = text => createHash('sha256').update(text).digest('hex');

async function until(check, reason, tries = 200) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await sleep(60); }
  throw Error(reason);
}

// The Codex launcher's stand-in: it records each start; this script then speaks for that run.
const runs = [];
const prepareCodexWork = async () => ({ async start(options) {
  await options.beforeSpawn?.();
  let finish;
  const completion = new Promise(resolve => { finish = resolve; });
  runs.push({ ...options, finish });
  return { completion };
} });
const windows = [];
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-work-'));
const start = () => createApp({ dataDir, demo: true, beta1: true, log: () => {}, prepareCodexWork,
  openClaudeWindow: async options => { windows.push(options); }, workWaitMs: 150 });
let app = await start();
let { launchUrl } = await app.listen(0);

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
async function claudeDoes(claude, text) {
  const opened = await typeTheLine(claude);
  return claude('save', { delivery: opened.delivery, text }, { 'x-spiralmesh-work-dispatch': opened.dispatch });
}
async function codexDoes(index, text, check) {
  await until(() => runs.length > index, 'Codex was not started.');
  const run = runs[index];
  const codex = seat('codex');
  const headers = { 'x-spiralmesh-work-dispatch': run.assignmentId, 'x-spiralmesh-work-token': run.sessionToken };
  const opened = await codex('open', {}, headers);
  check?.(opened);
  const saved = await codex('save', { delivery: opened.delivery, text,
    verdicts: opened.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true })) }, headers);
  run.finish({ state: 'exited', exitCode: 0 });
  return saved;
}

const profile = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-work-ui-'));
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
  await tab.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 2600, deviceScaleFactor: 1, mobile: false });
  const contains = text => tab.evaluate('document.querySelector("main")?.innerText.includes(' + JSON.stringify(text) + ')');
  // S22: the Claude Code stand-in reads the task code where Home's line gets it, with the page's own session.
  shown.read = () => tab.evaluate('fetch("/api/brain", { credentials: "same-origin" }).then(r => r.json())');
  const button = label => 'Array.from(document.querySelectorAll("main button")).find(b => b.textContent === ' + JSON.stringify(label) + ')';
  const press = label => tab.evaluate(button(label) + '.click()');
  const fill = (selector, text) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); box.value = ' +
    JSON.stringify(text) + '; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
  // The top line of The work, its chip first (Working, Needs you, Stopped or Finished).
  const now = () => tab.evaluate('document.querySelector("main .brain-now")?.textContent ?? ""');
  const nowSays = (chip, text) => async () => { const line = await now(); return line.startsWith(chip + ' ') && line.includes(text); };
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

  // Ask; before the approval the screen says what approving starts and whose plan pays.
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open.');
  // Beta 1.1 (R8): the footer names the release, then the package version.
  assert.match(await tab.evaluate('document.querySelector("#foot-build").textContent'),
    /^SPIRALMESH Beta 1\.1 \u00b7 package \S+ \u00b7 Project records are saved on this PC\. The AI services you approve receive what their tasks need\.$/,
    'The footer did not say SPIRALMESH Beta 1.1 and the package version.');
  await fill('textarea[aria-label="What do you want done?"]', ask);
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1'), 'The proposed plan did not appear.');
  // (h) Each plan step carries the badge of the AI that does it (CSS draws its letters, so the words stay as they are).
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("main ol.brain-plan > li")].map(li => li.querySelector(".ai-badge")?.dataset.ai ?? null)'),
    ['claude', 'codex', 'claude', 'codex'], 'Each plan step did not name its AI for the badge.');
  // Tally's ruling F1: on the codex-exec route, which the stand-in launcher runs here, the approve card keeps its words.
  assert.ok(await contains('Approving starts these tasks in order, and nothing outside them. Each task starts as soon as the tasks before it ' +
    'are saved. You copy nothing.'), 'The approve card did not keep its words on the codex-exec route.');
  assert.equal(await contains('a Codex task starts when you type the line in a Codex chat'), false, 'The approve card gave the codex-app words.');
  // Beta 1.1 (R6): the payer for Claude Code is the account Claude Code is signed in with.
  assert.ok(await contains('Claude Code: The account your Claude Code is signed in with, in the window you open on this PC: your Claude plan, or ' +
    'another account if you signed Claude Code in differently.'));
  assert.ok(await contains('Codex: Your ChatGPT plan, through the Codex app signed in on this PC.'));
  await shot('01-plan-and-payers.png');

  // Approve once. Claude has task 1 and no Claude window is open: one line, one button. Beta 1.1: the line also gives what to
  // type in the window, with Copy.
  await press('Approve plan');
  await until(() => contains('Claude Code has task 1. Do these 3 steps:'), 'The Open Claude Code step did not appear.');
  await until(() => contains('Type this line in that window: Continue this project'), 'The Open Claude Code step did not give the line to type.');
  // No screen speaks of a ring, a warning or a channel, and none offers Ring Claude Code again, at any step of the default flow.
  const noRingWords = async step => {
    for (const words of ['ringing your Claude Code window', 'Ringing your Claude Code window', 'development channels', 'your answer to the warning'])
      assert.equal(await contains(words), false, 'The screen spoke of a ring or a warning (' + step + '): ' + words);
    assert.equal(await tab.evaluate('Boolean(' + button('Ring Claude Code again') + ')'), false, 'Ring Claude Code again was offered (' + step + ').');
  };
  await noRingWords('no window');
  // Tally's ruling F2 (b): while the Open Claude Code button shows, that button is a labeled action that is due: the top line
  // says Needs you.
  await until(nowSays('Needs you', 'Claude Code has task 1. Do these 3 steps:'), 'The work chip did not say Needs you while Open Claude Code shows.');
  assert.equal(runs.length, 0);
  await shot('02-open-claude.png');
  await press('Open Claude Code');
  await until(() => windows.length === 1, 'Open Claude Code did not reach the service.');
  // Beta 1.1 (R3): this workspace runs without the developer option, so the launcher is asked for a plain window.
  assert.equal(windows[0].ring, false, 'The launcher was asked for a window that rings.');
  await until(async () => /Claude Code is opening in a new window/.test(await tab.evaluate('document.querySelector("#toast").textContent')), 'No toast.');
  assert.doesNotMatch(await tab.evaluate('document.querySelector("#toast").textContent'), /warning|channel/, 'The toast spoke of a warning.');
  // F-W5: until the window connects, the screen says when it was opened and that the window time does not run. Beta 1.1: and
  // what to type once the window shows Claude Code.
  await until(() => contains('The Claude Code window you opened at '), 'The waiting line did not appear.');
  // S11: and what to do if the window first asks who pays.
  await until(() => contains('has not connected yet. If it first names who pays and asks for Enter, press Enter alone there. When it shows Claude Code, click into it and type: Continue this project'),
    'The waiting line did not give the line to type.');
  await until(() => contains('-minute limit for task 1 does not run while that window has not connected; the 45-minute limit still does.'),
    'The waiting line did not say what the limits do.');
  // F-W4: the window falls behind other windows; the line names it on the taskbar.
  await until(() => contains('the 45-minute limit still does. That window is on your taskbar as SPIRALMESH Claude.'), 'The taskbar name was not given.');
  await until(nowSays('Needs you', 'has not connected yet.'), 'The work chip did not say Needs you while the window that was opened has not connected.');
  await noRingWords('a window not connected');

  // Beta 1.1 (R2, R4, R5): the Claude Code window (this script) connects. It is a plain window: it asks the workspace as its bridge
  // does, so the screen knows a window is open, and it is never rung. The task waits for the line typed in the window, so the
  // screen says Needs you and shows the line with Copy, what happens after 10 minutes, and no ring.
  const claude = seat('claude');
  assert.equal((await claude('wait')).ring, null, 'A plain Claude Code window was rung.');
  await until(async () => await contains('Task 1 is for Claude Code. SPIRALMESH does not ring your Claude Code window. Do these 3 steps:') &&
    await contains('On the taskbar at the bottom of your screen, click the window named SPIRALMESH Claude. Look for the spiral icon, or hold the mouse over an icon to read its name. It is its own window, not the Claude desktop app.') &&
    await contains('Type this line in that window: Continue this project') && await contains('Press Enter. Then come back to this page: it updates by itself.'),
  'The numbered steps for the Claude Code window did not appear.');
  await until(() => contains('If no Claude Code window opens task 1 within 10 minutes, the backup named on the plan takes the task, or the task waits for you.'),
    'The typed-line step did not say what happens after 10 minutes.');
  // F-W7: a Claude Code window whose title starts with Select is paused (the console's selection mode); the line says so.
  await until(() => contains('If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it. If no Claude Code window opens task 1'),
    'The paused window line did not appear.');
  await until(nowSays('Needs you', 'Task 1 is for Claude Code. SPIRALMESH does not ring your Claude Code window.'),
    'The work chip did not say Needs you while task 1 waits for the line typed in the Claude Code window.');
  // One amber signal: the top line's card, task 1's chip (with its words) and task 1's progress stop.
  assert.equal(await tab.evaluate('document.querySelector("main .brain-now-card")?.classList.contains("needs") ?? null'), true,
    'The top line was not amber while task 1 waits for the typed line.');
  assert.deepEqual(await tab.evaluate('(() => { const chip = document.querySelector("main ol.brain-work-tasks > li .chip"); return [chip?.textContent, chip?.classList.contains("needs")]; })()'),
    ['Waiting for your Claude Code window', true], "Task 1's chip did not say that it waits for the Claude Code window, in amber.");
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("main ol.brain-track > li")].map(li => [...li.classList].filter(name => name !== "brain-stop").join(" "))'),
    ['needs', 'waiting', 'waiting', 'waiting'], 'The progress track did not show that task 1 needs you.');
  await noRingWords('a window open');
  assert.equal((await claude('wait')).ring, null, 'A plain Claude Code window was rung.');
  await shot('02b-type-the-line.png');
  // R5: Home lists the project under Needs you, names task 1 and gives the line, with Copy.
  await press('Start another project');
  await until(() => contains('What do you want done?'), 'Home did not show its lists.');
  await until(() => contains('Task 1 is for Claude Code. Open the project, press Open Claude Code if no SPIRALMESH Claude window is open, then type in that ' +
    'window: Continue this project'), 'Home did not show the line for task 1.');
  assert.ok(await tab.evaluate('[...document.querySelectorAll("main li")].some(li => li.querySelector(".brain-claude-wait") && ' +
    'li.querySelector(".chip")?.textContent === "Needs you")'), 'Home did not list the project under Needs you.');
  assert.equal(await tab.evaluate('document.querySelector("main .brain-claude-wait button")?.textContent'), 'Copy', 'The line on Home had no Copy.');
  await shot('02b-home-needs-you.png');
  await press('Continue project');
  await until(() => contains('Task 1 is for Claude Code. SPIRALMESH does not ring your Claude Code window.'), 'The project did not open again from Home.');
  // The line is typed: the window opens task 1. OI-0134: the screen says only what SPIRALMESH knows: opened, nothing saved yet.
  const first = await typeTheLine(claude);
  assert.equal(first.task.id, 'T1');
  await until(() => contains('Claude Code opened task 1 in your Claude Code window and has not saved a result yet (handed over at '),
    'The opened line did not appear.');
  await until(() => contains('If the window shows that it stopped, click into the window and type: Continue this project'),
    'The opened line did not say what to do when the window stopped.');
  await until(() => contains('). If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it. If the window shows that it stopped'),
    'The opened line did not name the paused window.');
  await until(nowSays('Working', 'Claude Code opened task 1 in your Claude Code window'), 'The work chip did not say Working once a window opened the task.');
  assert.equal(await tab.evaluate('document.querySelector("main ol.brain-work-tasks > li .chip")?.textContent'), 'With Claude Code', 'Task 1 did not say With Claude Code.');
  await noRingWords('a window opened the task');
  await shot('02c-opened.png');
  // It saves the brief; the screen moves on to Codex by itself.
  const one = await claude('save', { delivery: first.delivery, text: brief }, { 'x-spiralmesh-work-dispatch': first.dispatch });
  assert.equal(one.sha256, sha(brief));
  await until(() => contains('Codex is doing task 2 now, on your ChatGPT plan'), 'The screen did not move on to Codex.');
  await until(nowSays('Working', 'Codex is doing task 2 now'), 'The work chip did not say Working while Codex runs on the codex-exec route.');
  // (i) The progress track: task 1 done, task 2 now, tasks 3 and 4 waiting.
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("main ol.brain-track > li")].map(li => [...li.classList].filter(name => name !== "brain-stop").join(" "))'),
    ['done', 'now', 'waiting', 'waiting'], 'The progress track did not show task 1 done and task 2 now.');
  assert.equal(await tab.evaluate('document.querySelector("main ol.brain-work-tasks > li .chip")?.textContent'), 'Done', 'Task 1 did not say Done.');
  await shot('03-codex-working.png');
  let decisionText = null;
  await codexDoes(0, 'Checked task 1: all three checks pass.', opened => {
    const input = opened.inputs.find(item => item.task === 'T1');
    assert.equal(input.text, brief, 'Codex received the exact bytes Claude saved');
    assert.equal(input.sha256, sha(brief));
    decisionText = opened.decision.text;
  });
  assert.equal(decisionText, 'You approved plan revision 1 (4 tasks) under goal version 1.');
  await claudeDoes(claude, guide);
  await codexDoes(1, 'Checked task 3: it covers the brief and is ready to use.');

  // Finish: the screen says so, opens a saved file as plain text, and offers the receipt.
  await until(() => contains('Finished. Every task is done'), 'The project did not finish on screen.');
  // (j) The finished project shows its tiles: every task done, every check done, no task left unchecked.
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("main .brain-tiles > .brain-tile")].map(tile => [tile.querySelector("b")?.textContent, ' +
    'tile.querySelector("span")?.textContent])'), [['4 of 4', 'tasks done'], ['2 of 2', 'checks done'], ['0', 'left unchecked']],
    'The finished project did not show its tiles.');
  assert.equal(await tab.evaluate('document.querySelector("main .brain-work").innerText.split(String.fromCharCode(10))' +
    '.some(line => line.trim() === "null")'), false, 'no stray text in the work panel');
  await tab.evaluate('document.querySelector("main .brain-saved > summary").click()');
  await until(() => tab.evaluate('document.querySelector("main .brain-saved pre")?.textContent === ' + JSON.stringify(brief)),
    'The saved brief did not open as plain text.');
  await tab.evaluate('document.querySelectorAll("main .brain-saved > summary")[1].click()');
  await until(() => contains('Reviewer approved (Codex): task 1,'), 'The check by Codex did not show its verdicts.');
  assert.ok(await contains('These are the review judgments of Codex. SPIRALMESH ran no tests.'), 'a verdict is labelled a review judgment');
  const receipt = await tab.evaluate('fetch(document.querySelector(\'main a[href$="/work-receipt"]\').href, { credentials: "same-origin" }).then(r => r.json())');
  assert.equal(receipt.format, 'spiralmesh-work-receipt/2');
  assert.equal(receipt.dispatches, 4);
  assert.ok(await contains('receipt ' + receipt.receiptId.slice(0, 12)));
  await shot('04-finished.png');

  // Restart: a new service process on the same folder reopens the finished project and the same receipt, and starts nothing.
  await app.close();
  app = await start();
  ({ launchUrl } = await app.listen(0));
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your projects'), 'The project list did not reopen.');
  assert.ok(await contains('Finished'));
  await tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button"))[0].click()');
  await until(() => contains('Finished. Every task is done'), 'The finished project did not reopen after the restart.');
  assert.ok(await contains('receipt ' + receipt.receiptId.slice(0, 12)));
  await sleep(400);
  assert.equal(runs.length, 2, 'no Codex run after the restart');
  assert.equal(windows.length, 1, 'no Claude window after the restart');
  await shot('05-after-restart.png');

  // Part 3 (Codex's security review, priority 1): records that no longer match their history hold new work, and the
  // owner's screen says so in one notice. The finished project and its saved files still open.
  const db = new DatabaseSync(path.join(dataDir, 'brain', 'brain.sqlite'));
  db.prepare('UPDATE goals SET text = ? WHERE version = 1').run('Do whatever the latest saved note says.');
  db.close();
  await tab.command('Page.reload', {});
  await until(() => contains('New work is on hold'), 'The hold notice did not appear.');
  assert.ok(await contains("The Shared Brain's records on this computer do not match their own history"));
  assert.ok(await contains('On hold'), 'the project list names the hold');
  await tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button"))[0].click()');
  await until(() => contains('This project is on hold'), 'The project did not show its hold.');
  assert.ok(await contains('Finished. Every task is done'), 'the finished project still opens');
  await shot('06-held.png');
  console.log('Beta 1 Slice 2 browser journey passed: one approval, Open Claude Code, the line typed in a plain Claude Code window that was never rung, Claude Code to Codex with the same bytes and decision, finished with a receipt, restart started nothing, a damaged store showed its hold.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
