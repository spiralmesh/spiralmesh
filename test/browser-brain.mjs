// Beta 1, Slice 1 in the real installed browser against the real service: open on the pinned goal, ask, see the
// proposed plan, change it into a self-check and fix that from the screen, change the pinned goal and confirm the plan
// once under it, approve once, restart the service and find the same plan and decision. No AI runs.
// Candidate 4, the v1.6 look (THE_BRIDGE's items 2 and 6): (a) the Windows font and no downloaded font, (b) nothing to press
// under 44 px, (c) the plan editor offers only the AIs in this beta (item 5), (d) light by default and dark when Windows is
// dark, (e) no sideways scroll on the plan at 375 px.
// Usage: node test/browser-brain.mjs <browser executable> [output folder for the screenshots]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/server.js';
import { PINNED_GOAL } from '../src/brain.js';
import { openControl } from './local-browser-control.mjs';

const browserPath = process.argv[2];
if (!browserPath) throw Error('Supply the installed browser executable.');
const out = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (out) await mkdir(out, { recursive: true });
const ask = 'Build a one-page website for my bakery with an order form, and write the welcome text.';
const newGoal = 'Get the bakery online this month, with words a customer understands. Only you can change that goal.';
const thirdGoal = 'Get the bakery online before the holidays, order form first. Only you can change that goal.';

async function until(check, reason) {
  for (let i = 0; i < 160; i++) { if (await check()) return; await sleep(60); }
  throw Error(reason);
}
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-data-'));
// OI-0132: two invented files the owner picks, one of text and one that is not.
const picks = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-picks-'));
const notes = Buffer.from('Order form fields (invented)\r\nName, phone, pickup day\r\n');
await writeFile(path.join(picks, 'order-form-notes.txt'), notes);
await writeFile(path.join(picks, 'scan.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0x00, 0x01]));
const start = () => createApp({ dataDir, demo: true, offlineOnly: true, beta1: true, log: () => {} });
let app = await start();
let { launchUrl } = await app.listen(0);
const profile = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-ui-'));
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
  const disabled = label => tab.evaluate(button(label) + '.disabled');
  const fill = (selector, text) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); box.value = ' +
    JSON.stringify(text) + '; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const tasks = () => tab.evaluate('[...document.querySelectorAll("ol.brain-plan > li")].map(li => li.innerText)');
  // Candidate 4, the v1.6 look: each picture twice, in light and in dark (this PC may default to either), then the page's own
  // setting again. Only with an output folder, so a drill run (no folder) is unchanged.
  const scheme = value => tab.command('Emulation.setEmulatedMedia', { features: value ? [{ name: 'prefers-color-scheme', value }] : [] });
  const shot = async name => {
    if (!out) return;
    for (const value of ['light', 'dark']) {
      await scheme(value);
      const image = await tab.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(path.join(out, name.replace(/\.png$/, '-' + value + '.png')), Buffer.from(image.data, 'base64'));
    }
    await scheme(null);
  };
  // (b) Nothing to press is under 44 px tall: every visible button in the header and on the screen (CASE's v4 rule 6).
  const controlsAtLeast44 = async () => {
    const small = await tab.evaluate('[...document.querySelectorAll("header button, main button")].filter(b => b.getClientRects().length && ' +
      'getComputedStyle(b).visibility !== "hidden").map(b => [b.textContent, b.getBoundingClientRect().height]).filter(([, height]) => height < 44)');
    assert.deepEqual(small, [], 'A control is smaller than 44 px: ' + JSON.stringify(small));
  };

  // Open: the launch link signs the person in and lands on the project screen, pinned goal first.
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open first.');
  assert.ok(await contains(PINNED_GOAL));
  assert.ok(await contains('Version 1, set '));
  assert.equal(await tab.evaluate('document.querySelector(\'nav [data-view="home"]\').getAttribute("aria-current")'), 'page');
  // beta.10's job views are off the Beta 1 path: Home, Team and setup (Step C) and Stop everything remain in the header.
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("nav [data-view]")].filter(b => !b.hidden).map(b => b.dataset.view)'), ['home', 'setup']);
  assert.equal(await tab.evaluate('document.querySelector("#stop-all").hidden'), false);
  assert.equal(await tab.evaluate('document.querySelector(".tagline").textContent'), 'Shared Brain');
  // (d) Light by default, and dark when Windows is dark: the page background in each scheme, read at once after each change.
  const backgrounds = [];
  for (const value of ['light', 'dark']) {
    await scheme(value);
    backgrounds.push(await tab.evaluate('getComputedStyle(document.body).backgroundColor'));
  }
  await scheme(null);
  assert.deepEqual(backgrounds, ['rgb(247, 247, 244)', 'rgb(17, 20, 24)'], 'Dark mode did not follow the Windows setting.');
  await controlsAtLeast44();
  await shot('01-open.png');

  // Ask and Plan: the brief and its check, the site by Codex, the words by Claude, and each checked by the other AI.
  await fill('textarea[aria-label="What do you want done?"]', ask);
  // OI-0132: the owner picks files for his AI team in the browser's own file chooser. A text file is listed with its
  // size; a PDF is refused by name and goes nowhere; the page sends the listed file's bytes with the ask.
  assert.ok(await contains('Files your AI team may read (optional)'));
  // S14: the ask screen says what SPIRALMESH gives each AI, and that the Codex app keeps its own tool permissions.
  assert.ok(await contains('SPIRALMESH gives each AI in your plan these exact files, and nothing else from this PC; your Codex app keeps its own tool permissions.'),
    'The ask screen did not scope the file promise.');
  assert.equal(await tab.evaluate(button('Choose files') + ' !== undefined'), true);
  // F-W1: the card says that files in another folder are a second pick.
  assert.ok(await contains('One pick takes files from one folder. For files in another folder, pick again with Add more files; each pick adds to the list.'), 'The second-folder line did not appear.');
  const { root } = await tab.command('DOM.getDocument', {});
  const { nodeId } = await tab.command('DOM.querySelector', { nodeId: root.nodeId, selector: 'main input[type="file"]' });
  await tab.command('DOM.setFileInputFiles', { nodeId, files: [path.join(picks, 'order-form-notes.txt'), path.join(picks, 'scan.pdf')] });
  await until(() => contains('order-form-notes.txt'), 'The picked text file was not listed.');
  assert.ok(await contains('order-form-notes.txt · ' + notes.length + ' bytes'));
  assert.ok(await contains('scan.pdf is not plain text. Your AI team can read text files only, such as .txt or .md.'));
  assert.equal(await tab.evaluate(button('Add more files') + ' !== undefined'), true);
  await shot('01b-files-picked.png');
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1'), 'The proposed plan did not appear.');
  // (a) THE_BRIDGE's item 6: the heading and the body text use a font of this PC (Segoe UI on Windows) and no downloaded font.
  // Read once more if a redraw replaced a node between two calls (render() replaces main in one call).
  const platformFonts = async () => {
    const { root: doc } = await tab.command('DOM.getDocument', { depth: 0 });
    const read = {};
    for (const selector of ['main h1', 'main p.brain-label']) {
      const { nodeId: node } = await tab.command('DOM.querySelector', { nodeId: doc.nodeId, selector });
      read[selector] = (await tab.command('CSS.getPlatformFontsForNode', { nodeId: node })).fonts.map(font => [font.familyName, font.isCustomFont]);
    }
    return read;
  };
  await tab.command('DOM.enable');
  await tab.command('CSS.enable');
  let fonts;
  try {
    fonts = await platformFonts().catch(platformFonts);
  } finally {
    await tab.command('CSS.disable');
    await tab.command('DOM.disable');
  }
  assert.ok(Object.values(fonts).every(used => used.length && used.every(([family, custom]) => !custom && (process.platform !== 'win32' ||
    family.startsWith('Segoe UI')))), 'The page did not use the Windows font. ' + JSON.stringify(fonts));
  await controlsAtLeast44();
  assert.ok(await contains('Files you gave your AI team for this project.'));
  // S14: and so does the project screen, above the list of the files.
  assert.ok(await contains('SPIRALMESH gives each AI in your plan these exact files, and nothing else from this PC. Your Codex app keeps its own tool permissions.'),
    'The project screen did not scope the file promise.');
  assert.equal(await contains('reads these exact files'), false, 'The old promise is still on the screen.');
  assert.ok(await contains('order-form-notes.txt · ' + notes.length + ' bytes · SHA-256 ' + createHash('sha256').update(notes).digest('hex').slice(0, 12)));
  assert.equal(await contains('scan.pdf'), false, 'the refused file went nowhere');
  assert.ok(await contains("Proposed by SPIRALMESH's starter planner from your words. No AI was used."));
  assert.ok(await contains(ask));
  let list = await tasks();
  assert.equal(list.length, 6);
  assert.match(list[1], /Checks task 1\s+Codex: Codex checks the brief Claude Code wrote/);
  assert.match(list[2], /Codex: Codex is the best fit for writing, running and fixing code\./);
  assert.match(list[3], /Claude Code: Claude Code is the best fit for writing\./);
  assert.match(list[4], /Checks task 3\s+Claude Code: Claude Code checks the work Codex did/);
  assert.match(list[5], /Checks task 4\s+Codex: Codex checks the work Claude Code did/);
  assert.ok(list.every(task => task.includes('Must be true:')));
  assert.equal(await contains('Before you can approve'), false);
  assert.equal(await disabled('Approve plan'), false);
  await shot('02-plan.png');
  // (e) The same plan on a 375 px phone screen: nothing scrolls sideways. The page's width is read beside the room it has, which
  // a scroll bar of this browser may narrow below 375 px.
  await tab.command('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: false });
  try {
    const wide = await tab.evaluate('[innerWidth, document.documentElement.clientWidth, document.documentElement.scrollWidth]');
    assert.ok(wide[0] === 375 && wide[2] <= wide[1] && wide[2] <= 375, 'The Beta 1 screen overflows at 375 px. (width, room, scrollWidth) ' + JSON.stringify(wide));
    await shot('02-plan-375.png');
  } finally {
    await tab.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 2600, deviceScaleFactor: 1, mobile: false });
  }

  // Change: the owner gives the words to Codex. The screen shows that Codex would now check its own words, and fixes it in one click.
  await press('Edit plan');
  await until(() => tab.evaluate('Boolean(document.querySelector(\'select[aria-label="Task 4: who does it"]\'))'), 'The plan editor did not open.');
  // (c) Ollama (Ember) is not in this beta: the plan editor offers only the AIs that can take work (Tally's ruling B3).
  assert.deepEqual(await tab.evaluate('[...document.querySelector(\'select[aria-label="Task 4: who does it"]\').options].map(option => option.textContent)'),
    ['Claude Code', 'Codex'], 'The plan editor offered an AI that is not in this beta.');
  await tab.evaluate('(() => { const s = document.querySelector(\'select[aria-label="Task 4: who does it"]\'); s.value = "codex"; ' +
    's.dispatchEvent(new Event("change", { bubbles: true })); })()');
  await press('Save changes');
  await until(() => contains('Plan, revision 2'), 'The changed plan did not appear.');
  assert.ok(await contains('Before you can approve'));
  assert.ok(await contains("Task 6 has Codex checking Codex's own work in task 4."));
  assert.ok(await contains('Task 4 (Codex) has no check by a different AI.'));
  assert.equal(await disabled('Approve plan'), true);
  await shot('03-self-check.png');
  await press("Give task 6's check to Claude Code");
  await until(() => contains('Plan, revision 3'), 'The fixed plan did not appear.');
  assert.equal(await contains('Before you can approve'), false);
  list = await tasks();
  assert.match(list[5], /Checks task 4\s+Claude Code: You chose Claude Code to check this, so work is never checked by the AI that did it\./);

  // The goal changes after the plan was made: approval waits until the owner confirms the plan once under the new goal.
  await press('Change goal');
  await until(() => tab.evaluate('Boolean(document.querySelector(\'textarea[aria-label="Your goal"]\'))'), 'The goal editor did not open.');
  await fill('textarea[aria-label="Your goal"]', newGoal);
  await press('Save goal');
  await until(() => contains('Your goal changed after this plan was made'), 'The stale-goal notice did not appear.');
  assert.ok(await contains(newGoal));
  assert.ok(await contains('Version 2, set '));
  assert.equal(await disabled('Approve plan'), true);
  await shot('04-goal-changed.png');
  // Codex's recheck of 3cdd962: another window changes the goal again while this screen still shows version 2. The
  // still-open confirmation is refused, writes nothing, and the page shows the current goal.
  assert.equal(await tab.evaluate("fetch('/api/brain/goal', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': " +
    "'application/json', 'idempotency-key': 'another-window-goal-3' }, body: JSON.stringify({ text: " + JSON.stringify(thirdGoal) +
    ", baseVersion: 2 }) }).then(r => r.status)"), 200);
  assert.equal(await contains(thirdGoal), false, 'this screen still shows goal 2');
  await press('Keep this plan under my current goal');
  await until(() => contains(thirdGoal), 'The page did not show the current goal after the refused confirmation.');
  assert.match(await tab.evaluate('document.querySelector("#toast").textContent'), /Your goal changed in another window\./);
  assert.ok(await contains('Version 3, set '));
  assert.ok(await contains('Plan, revision 3'), 'the refused confirmation made no revision');
  assert.ok(await contains('Your goal changed after this plan was made'));
  await press('Keep this plan under my current goal');
  await until(() => contains('Plan, revision 4'), 'The confirmed plan did not appear.');
  assert.ok(await contains('Confirmed by you under your current goal.'));
  assert.equal(await disabled('Approve plan'), false);

  // Approve once: the decision names the plan revision and the goal version, with a receipt. This review window
  // (offlineOnly) runs no AI work, and its screen says so; test/browser-brain-work.mjs follows the work itself.
  await press('Approve plan');
  await until(() => contains('Your decisions'), 'The approval did not appear.');
  assert.ok(await contains('You approved plan revision 4 (6 tasks) under goal version 3. Your AI team may read the 1 file you gave this project.'));
  assert.ok(await contains('This SPIRALMESH window runs no AI work (review mode). Task 1 waits for Claude Code.'));
  assert.equal(await tab.evaluate('document.querySelectorAll("main a[download]").length'), 1);
  assert.equal(await tab.evaluate(button('Approve plan') + ' === undefined'), true);
  await shot('05-approved.png');

  // Restart: a new service process on the same folder shows the same goal, plan and decision.
  await app.close();
  app = await start();
  ({ launchUrl } = await app.listen(0));
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your projects'), 'The project list did not reopen.');
  assert.ok(await contains(thirdGoal));
  await tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button"))[0].click()');
  await until(() => contains('You approved plan revision 4 (6 tasks) under goal version 3.'), 'The decision did not reopen after the restart.');
  assert.ok(await contains('Plan, revision 4'));
  assert.ok(await contains('order-form-notes.txt \u00b7 ' + notes.length + ' bytes \u00b7 SHA-256 '), 'the picked file is still listed after the restart');
  await shot('06-after-restart.png');
  console.log('Beta 1 Slice 1 browser journey passed: open, ask, plan, self-check fixed, goal changed, a stale confirmation refused, confirmed once, one approval, restart; one picked file listed, bound and kept, one refused by name.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(picks, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
