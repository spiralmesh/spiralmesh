// Beta 1, Slice 2 in the real installed browser against the real service: ask, approve once, and watch the plan's
// tasks advance on the project screen. The owner presses Open Claude Code when Claude has a task and no Claude window is
// open; Claude's saved brief reaches Codex byte for byte with the owner's decision; each check is by the other AI; the
// project finishes with its receipt; and a restart reopens the same finished project and receipt with no new AI work.
// No real AI runs: this script plays the Claude window over its local ticket, and a recorder stands in for the Codex
// launcher (the real one is src/shared-project-codex.js).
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
  return async (action, body = {}, headers = {}) => {
    const ticket = JSON.parse(await readFile(path.join(dataDir, 'brain-work', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session, ...headers } });
    const json = await r.json();
    assert.ok(r.ok, action + ': ' + JSON.stringify(json));
    return json;
  };
};
async function claudeDoes(claude, text) {
  let ring = null;
  await until(async () => { ring = (await claude('wait')).ring; return ring; }, 'Claude was not rung.');
  const opened = await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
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
  assert.ok(await contains('Claude Code: Your Claude plan, in the Claude Code window you open on this PC.'));
  assert.ok(await contains('Codex: Your ChatGPT plan, through the Codex app signed in on this PC.'));
  await shot('01-plan-and-payers.png');

  // Approve once. Claude has task 1 and no Claude window is open: one line, one button.
  await press('Approve plan');
  await until(() => contains('Claude Code has task 1. Open Claude Code on this PC so Claude Code can start'), 'The Open Claude Code step did not appear.');
  // Tally's ruling F2 (b): while the Open Claude Code button shows, that button is a labeled action that is due: the top line
  // says Needs you.
  await until(nowSays('Needs you', 'Claude Code has task 1. Open Claude Code on this PC'), 'The work chip did not say Needs you while Open Claude Code shows.');
  assert.equal(runs.length, 0);
  await shot('02-open-claude.png');
  await press('Open Claude Code');
  await until(() => windows.length === 1, 'Open Claude Code did not reach the service.');
  await until(async () => /Claude Code is opening in a new window/.test(await tab.evaluate('document.querySelector("#toast").textContent')), 'No toast.');
  // F-W5: until the window connects (after the owner answers its warning), the screen says when it was opened and that
  // the window time does not run.
  await until(() => contains('The Claude Code window you opened at '), 'The waiting line did not appear.');
  await until(() => contains('has not connected yet. It may be waiting for your answer to the warning.'), 'The waiting line did not appear.');
  await until(() => contains('-minute limit for task 1 does not run while that window has not connected; the 45-minute limit still does.'),
    'The waiting line did not say what the limits do.');
  // F-W4: the window falls behind other windows; the line names it on the taskbar.
  await until(() => contains('the 45-minute limit still does. That window is on your taskbar as SPIRALMESH Claude.'), 'The taskbar name was not given.');
  await until(nowSays('Needs you', 'has not connected yet.'), 'The work chip did not say Needs you while the window that was opened has not connected.');

  // The Claude window (this script) is rung. OI-0131: until it takes the bell, the screen says that the bell repeats, what
  // to choose in Claude Code's own words, and what to type if the window shows nothing.
  const claude = seat('claude');
  let ring = null;
  await until(async () => { ring = (await claude('wait')).ring; return ring; }, 'Claude was not rung.');
  await until(() => contains('SPIRALMESH is ringing your Claude Code window for task 1, again every 25 seconds, and the window has not taken it yet.'),
    'The ringing line did not appear.');
  await until(() => contains('When Claude Code shows the warning about development channels, choose "I am using this for local development".'),
    'The choice on the Claude Code warning was not named in its own words.');
  await until(() => contains('If the window shows nothing after a minute, click into it and type: Continue this project'), 'The typed way was not offered.');
  // F-W7: a Claude Code window whose title starts with Select is paused (the console's selection mode); the line says so.
  await until(() => contains('"I am using this for local development". If the title of the Claude Code window starts with Select, that window is paused: ' +
    'press Esc once in it. If the window shows nothing after a minute'), 'The paused window line did not appear.');
  await until(nowSays('Working', 'SPIRALMESH is ringing your Claude Code window for task 1'), 'The work chip did not say Working while a window was rung for the task.');
  await shot('02b-ringing.png');
  // OI-0134: once the window opened the task, the screen says only what SPIRALMESH knows: opened, nothing saved yet.
  const first = await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  await until(() => contains('Claude Code opened task 1 in your Claude Code window and has not saved a result yet (handed over at '),
    'The opened line did not appear.');
  await until(() => contains('If the window shows that it stopped, press the button, or click into the window and type: Continue this project'),
    'The opened line did not say what to do when the window stopped.');
  await until(() => contains('). If the title of the Claude Code window starts with Select, that window is paused: press Esc once in it. If the window shows that it stopped'),
    'The opened line did not name the paused window.');
  await until(nowSays('Working', 'Claude Code opened task 1 in your Claude Code window'), 'The work chip did not say Working once a window opened the task.');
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
  console.log('Beta 1 Slice 2 browser journey passed: one approval, Open Claude Code, Claude Code to Codex with the same bytes and decision, finished with a receipt, restart started nothing, a damaged store showed its hold.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
