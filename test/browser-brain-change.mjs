// Beta 1, goalpost part 3 (Change and Finish; THE_BRIDGE's Directive 010, Step A) in the real installed browser against
// the real service. Codex's check asks to drop one requirement: the owner sees one line with Approve and Keep, approves,
// and the work goes on. He stops the work and starts it again from the screen. Stop everything names the project it
// stopped. No real AI runs: this script plays the Claude window over its local ticket, and a recorder stands in for the
// Codex launcher (the real one is src/shared-project-codex.js).
// Usage: node test/browser-brain-change.mjs <browser executable> [output folder for the screenshots]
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
const ask = 'Write a short guide to brewing green tea';

async function until(check, reason, tries = 200) {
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
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-change-'));
const app = await createApp({ dataDir, demo: true, beta1: true, log: () => {}, prepareCodexWork, openClaudeWindow: async () => {}, workWaitMs: 150 });
const { launchUrl } = await app.listen(0);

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

const profile = await mkdtemp(path.join(os.tmpdir(), 'spiralmesh-beta1-change-ui-'));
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
  const toastSays = text => tab.evaluate('(document.querySelector("#toast")?.textContent ?? "").includes(' + JSON.stringify(text) + ')');
  const button = label => 'Array.from(document.querySelectorAll("main button")).find(b => b.textContent === ' + JSON.stringify(label) + ')';
  const has = label => tab.evaluate('Boolean(' + button(label) + ')');
  const press = label => tab.evaluate(button(label) + '.click()');
  const fill = (selector, text) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); box.value = ' +
    JSON.stringify(text) + '; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const choose = (selector, optionText) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); ' +
    'const option = Array.from(box.options).find(item => item.textContent === ' + JSON.stringify(optionText) + '); box.value = option.value; ' +
    'box.dispatchEvent(new Event("change", { bubbles: true })); })()');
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

  // Ask and approve once.
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open.');
  await fill('textarea[aria-label="What do you want done?"]', ask);
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1'), 'The proposed plan did not appear.');
  await press('Approve plan');

  // Claude saves the brief; Codex checks it and asks to drop one requirement.
  const claude = seat('claude');
  let ring = null;
  await until(async () => { ring = (await claude('wait')).ring; return ring; }, 'Claude was not rung.');
  const brief = await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  await claude('save', { delivery: brief.delivery, text: 'Brief: steep the leaves at 80 C for two minutes.' }, { 'x-spiralmesh-work-dispatch': brief.dispatch });
  await until(() => runs.length === 1, 'Codex was not started.');
  const codex = seat('codex');
  const headers = { 'x-spiralmesh-work-dispatch': runs[0].assignmentId, 'x-spiralmesh-work-token': runs[0].sessionToken };
  const review = await codex('open', {}, headers);
  const requirement = review.approvedPlan.tasks[2].checks[0];
  await codex('save', { delivery: review.delivery, text: 'Review of the brief.', verdicts: review.save.verdicts.map(v => ({ task: v.task, check: v.check, passed: true })),
    ask: { kind: 'drop', task: 'T3', check: 1, why: 'The guide is one page, so this adds nothing.' } }, headers);
  runs[0].finish({ state: 'exited', exitCode: 0 });

  // The owner sees one line, with Approve and Keep. He approves; the work goes on to Claude's next task.
  await until(() => contains('Codex proposes to drop check 1 of task 3: "' + requirement + '". Why: The guide is one page, so this adds nothing.'), 'The ask line did not appear.');
  assert.ok(await has('Approve the change') && await has('Keep it as planned'), 'one line, two answers');
  await shot('01-ask-line.png');
  await press('Approve the change');
  await until(() => toastSays('Approved. Every AI from here on gets your decision.'), 'The approval was not confirmed.');
  await until(async () => !(await contains('Codex proposes to drop')), 'The ask line did not go.');
  ring = null;
  await until(async () => { ring = (await claude('wait')).ring; return ring; }, 'Claude was not rung for task 3.');
  assert.equal(ring.task, 'T3');

  // He stops the work and starts it again from the screen.
  await press('Stop this work');
  await until(() => contains('You stopped this work. Nothing more starts until you start it again'), 'The stopped line did not appear.');
  assert.ok(await has('Start again'));
  await shot('02-stopped.png');
  await press('Start again');
  await until(() => toastSays('Started again under your current goal and decisions.'), 'The resume was not confirmed.');
  await until(async () => !(await contains('You stopped this work.')), 'The work did not start again.');
  await shot('03-started-again.png');

  // Goalpost step 5: he changes one decision partway through, in his own words, from the screen.
  await until(() => tab.evaluate('Boolean(document.querySelector(\'input[aria-label="Your decision, in one line"]\'))'), 'The decision box did not appear.');
  // Tally's ruling F3: every AI follows a decision from that AI's next step.
  assert.ok(await contains("It is recorded with a receipt, and every AI follows it from that AI's next step."),
    "The decision card did not say that every AI follows a decision from that AI's next step.");
  await fill('input[aria-label="Your decision, in one line"]', 'Use loose-leaf tea only.');
  await press('Record this decision');
  await until(() => toastSays("Recorded. Every AI follows it from that AI's next step."), 'The decision was not recorded.');
  await until(() => contains('You decided: Use loose-leaf tea only.'), 'The decision did not show.');
  await shot('03b-decision-recorded.png');
  // Codex's recheck of Record this decision (RMSG-ff7d1a88): a correction says which decision it replaces. Without his
  // answer it is not recorded; with it, the earlier one stays in his history, marked, and reaches no AI as an instruction.
  // Found by a failed full verify on 2026-12-10: the redraw after the owner's own press was lost whenever a timed refresh
  // started while that redraw was still loading, because the timed refresh redraws only when the work has moved. A second
  // decision moves nothing in the work, so the screen kept the old text. With every request slowed here, the timed
  // refresh always overtakes the redraw.
  await tab.command('Network.enable');
  await tab.command('Network.emulateNetworkConditions', { offline: false, latency: 450, downloadThroughput: -1, uploadThroughput: -1 });
  await fill('input[aria-label="Your decision, in one line"]', 'Correction: use tea bags, not loose-leaf tea.');
  await press('Record this decision');
  await until(() => toastSays('Choose whether this replaces one of your earlier decisions, or adds to them.'), 'Recording without his answer was not refused.');
  await choose('select[aria-label="Does this replace an earlier decision?"]', 'It replaces: Use loose-leaf tea only.');
  await press('Record this decision');
  await until(() => toastSays("Recorded. It replaces your earlier decision. Every AI follows it from that AI's next step."), 'The correction was not recorded.');
  await until(() => contains('You decided: Use loose-leaf tea only. (replaced by your later decision; no AI gets it as an instruction now)'),
    'The replaced decision was not marked.');
  assert.ok(await contains('You decided: Correction: use tea bags, not loose-leaf tea. (this replaces an earlier decision)'));
  await tab.command('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await shot('03c-decision-replaced.png');
  ring = null;
  await until(async () => { ring = (await claude('wait')).ring; return ring; }, 'Claude was not rung for its task.');
  const card = await claude('open', {}, { 'x-spiralmesh-work-dispatch': ring.dispatch });
  assert.deepEqual(card.decisions.filter(item => item.kind === 'work-decided').map(item => item.text),
    ['You decided: Correction: use tea bags, not loose-leaf tea.'], 'only the correction is an instruction');
  assert.deepEqual(card.replacedDecisions.map(item => [item.text, item.replacedBy]), [['You decided: Use loose-leaf tea only.', card.decision.id]]);

  // Stop everything names the project it stopped.
  await tab.evaluate('document.querySelector("#stop-all").click()');
  await until(() => toastSays('Stop recorded. Nothing new will start. Stopped: "' + ask + '".'), 'Stop everything did not name the project.');
  // Step C: the Stopped screen shows what the stop reached, and Start again for the project.
  await until(() => contains('You stopped everything'), 'The Stopped screen did not appear.');
  await until(async () => (await contains(ask)) && (await has('Start again')), 'The Stopped screen did not name the project.');
  assert.ok(await contains('No new work starts. Nothing you saved is lost.'));
  await shot('04-stop-everything.png');
  console.log('Beta 1 part 3 browser journey passed: an AI ask answered in one line, stop and start again, Stop everything named the project.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
