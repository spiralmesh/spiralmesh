// Beta 1, route (ii) (THE_BRIDGE's item 4; Tally's rulings a to f for stage 3) in the real installed browser against the
// real service, with NO Codex launcher: Codex works in a chat in the person's own Codex app, and SPIRALMESH starts no Codex
// process. Team and setup shows the SPIRALMESH Codex folder's path (a temporary profile folder here) and makes the folder
// with one button; the approve card says that Codex works in the person's own Codex app; a task for Codex shows the line to
// type, with Copy; a stand-in Codex chat (this script, speaking the work API with the codex ticket, as the other journeys
// speak for Claude Code windows) opens the task, the screen says so, and the result that chat saved shows; the project
// finishes with every Codex step on the codex-app route. A second workspace with short stall times (createApp option
// workStall, from this harness only) shows what the screen says when no Codex chat opens a task in time. No real AI runs,
// and no Codex or Claude Code program starts. The page never says that SPIRALMESH starts Codex. Invented content only.
// Candidate 4 review (Tally's rulings F1 and F2): the approve card says that a Codex task starts when the person types the
// line; while a Codex task waits for a chat the work chip says Needs you and Home names the task with the line and Copy.
// Candidate 4, the v1.6 look (Tally's rulings B2 and B5): while task 2 waits for a chat, the top line's card, task 2's chip and
// task 2's progress stop are amber; once a chat opened task 2, the top line's card is not.
// Beta 1.1 (design 1, rulings R2 and R4): the Claude Code window this script plays is a plain one, never rung; each Claude Code
// task starts with the typed line, which this script plays by opening the task with no hand-off named. The approve card says
// that a Claude Code task starts when the person types the line in the window.
// Usage: node test/browser-brain-codex-app.mjs <browser executable> [output folder for the screenshots]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
const brief = 'Brief: a one-page guide to green tea.\n- Water at 80 C, never boiling\n- Steep for 2 minutes\n';
const guide = '# Green tea\n\nHeat the water to 80 C and steep for 2 minutes.\n';
const LINE = 'Continue this project. Open your SPIRALMESH task with continue_this_project.';
// Words that belong to the codex-exec route only, which this journey never runs: none may show.
const EXEC_WORDS = ['SPIRALMESH starts Codex', 'Starting Codex', 'Codex is doing task', 'Codex stalls when a Codex run fails',
  'Sign in to Codex in the Codex app', 'Try Codex again', 'A running Codex task restarts'];
const sha = text => createHash('sha256').update(text).digest('hex');

async function until(check, reason, tries = 250) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await sleep(60); }
  throw Error(reason);
}

const temps = [];
const tempDir = async prefix => { const dir = await mkdtemp(path.join(os.tmpdir(), prefix)); temps.push(dir); return dir; };
const dataDir = await tempDir('spiralmesh-beta1-codexapp-');
const stallDir = await tempDir('spiralmesh-beta1-codexapp-stall-');
// The profile folder, where the SPIRALMESH Codex folder goes: a temporary folder, never the real one. Candidate 4: with an
// output folder for the pictures it is made inside that folder (and removed at the end like the others), so Team and setup,
// which shows the SPIRALMESH Codex folder's path, shows no user folder of this PC in any picture.
const home = out ? await mkdtemp(path.join(out, 'profile-')) : await tempDir('spiralmesh-beta1-codexapp-home-');
if (out) temps.push(home);
const codexFolder = path.join(home, 'SPIRALMESH Codex');
const windows = [];
// No prepareCodexWork: Beta 1's own setting, so the runner is on the codex-app route.
const start = (folder, extra = {}) => createApp({ dataDir: folder, demo: true, beta1: true, log: () => {}, profileDir: home,
  openClaudeWindow: async options => { windows.push(options); }, workWaitMs: 150, ...extra });
let app = await start(dataDir);
let { launchUrl } = await app.listen(0);
let seatDir = dataDir;

// A seat over its local ticket, as SPIRALMESH's tools in a Claude Code window or a Codex chat call: a session of its own
// and no run token. A Codex chat names no hand-off; the workspace gives that chat the task that waits for a chat.
const seat = client => {
  const session = randomBytes(16).toString('hex');
  // Beta 1.1 (R2, R4): a plain window, as the default bridge is: its wait calls ask for no ring. refusals: the caller reads a
  // refusal itself.
  return async (action, body = {}, headers = {}, refusals = false) => {
    const ticket = JSON.parse(await readFile(path.join(seatDir, 'brain-work', client + '.json'), 'utf8'));
    const r = await fetch(ticket.origin + '/api/connector/brain-work/' + action, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ticket.token, 'x-spiralmesh-work-session': session, ...headers } });
    const json = await r.json();
    if (!refusals) assert.ok(r.ok, action + ': ' + JSON.stringify(json));
    return json;
  };
};
const passAll = card => card.save.verdicts?.map(v => ({ task: v.task, check: v.check, passed: true }));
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
  const card = await typeTheLine(claude);
  return claude('save', { delivery: card.delivery, text, ...(card.save.verdicts ? { verdicts: passAll(card) } : {}) }, { 'x-spiralmesh-work-dispatch': card.dispatch });
}

const profile = await tempDir('spiralmesh-beta1-codexapp-ui-');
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
  // Copy writes to the clipboard, which a headless tab may not use. A stand-in clipboard in the page keeps what each press
  // wrote, so the journey can read it; it is put in place after the page opens.
  const standInClipboard = () => tab.evaluate('Object.defineProperty(navigator, "clipboard", { configurable: true, value: ' +
    '{ writeText: text => { window.__copied = (window.__copied || []).concat([String(text)]); return Promise.resolve(); } } }); true');
  const said = () => tab.evaluate('document.querySelector("main")?.innerText ?? ""');
  const contains = text => tab.evaluate('document.querySelector("main")?.innerText.includes(' + JSON.stringify(text) + ')');
  // S22: the Claude Code stand-in reads the task code where Home's line gets it, with the page's own session.
  shown.read = () => tab.evaluate('fetch("/api/brain", { credentials: "same-origin" }).then(r => r.json())');
  const toastSays = text => tab.evaluate('(document.querySelector("#toast")?.textContent ?? "").includes(' + JSON.stringify(text) + ')');
  const button = label => 'Array.from(document.querySelectorAll("main button")).find(b => b.textContent === ' + JSON.stringify(label) + ')';
  const press = label => tab.evaluate(button(label) + '.click()');
  const fill = (selector, text) => tab.evaluate('(() => { const box = document.querySelector(' + JSON.stringify(selector) + '); box.value = ' +
    JSON.stringify(text) + '; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const copied = () => tab.evaluate('JSON.stringify(window.__copied || [])').then(JSON.parse);
  const chips = () => tab.evaluate('[...document.querySelectorAll("main .brain-work-tasks > li")].map(li => li.querySelector(".chip")?.textContent ?? "")');
  // The chip of the top line of The work (Working, Needs you, Stopped or Finished).
  const workChip = () => tab.evaluate('document.querySelector("main .brain-now .chip")?.textContent ?? ""');
  // The owner's own calls from the signed-in page (his session, this origin, a request key), as the page makes them.
  const owner = (method, p, body) => tab.evaluate('fetch(' + JSON.stringify(p) + ', { method: ' + JSON.stringify(method) + ', credentials: "same-origin", ' +
    'headers: ' + JSON.stringify(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': 'codexapp-' + randomBytes(8).toString('hex') } : {}) +
    (method === 'POST' ? ', body: ' + JSON.stringify(JSON.stringify(body ?? {})) : '') + ' }).then(async r => ({ status: r.status, json: await r.json() }))');
  const neverStarts = async where => {
    const page = await said();
    assert.deepEqual(EXEC_WORDS.filter(words => page.includes(words)), [], 'The page said that SPIRALMESH starts Codex (' + where + ').');
  };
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

  // Team and setup (ruling f): Codex works in the person's own Codex app; the folder's path shows before the press, and the
  // button makes the folder with its one file. No screenshot here in this build; a picture of this screen shows a path inside
  // the output folder (see the profile folder above), never a user folder of this PC.
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open.');
  await standInClipboard();
  await tab.evaluate('document.querySelector("nav [data-view=\\"setup\\"]").click()');
  await until(() => contains('Team and setup'), 'The setup screen did not open.');
  await until(() => contains('Codex works in your own Codex app, on your own ChatGPT plan. SPIRALMESH does not start Codex or sign you in, and cannot ' +
    'see your sign-in or model. The tools of the Codex app follow your Codex settings.'), 'The setup page still says SPIRALMESH starts Codex.');
  await until(() => contains('The SPIRALMESH Codex folder: ' + codexFolder), 'The folder path and its button did not appear.');
  assert.ok(await tab.evaluate('Boolean(' + button('Make the SPIRALMESH Codex folder') + ')'), 'The folder path and its button did not appear.');
  assert.deepEqual(await readdir(home), [], 'nothing is made before the press');
  assert.equal(await contains('In the Codex app, press Ctrl+O (Open folder) and choose this folder.'), false, 'the next step shows only once the folder holds its file');
  await neverStarts('Team and setup');
  await press('Make the SPIRALMESH Codex folder');
  await until(() => toastSays('The SPIRALMESH Codex folder is ready.'), 'The folder was not made.');
  await until(() => contains('In the Codex app, press Ctrl+O (Open folder) and choose this folder. If Codex asks whether you trust the folder, answer yes. Then start a new chat in that folder and type the line there.'),
    'The setup page did not say what to do in the Codex app.');
  await until(() => contains(LINE), 'The line to type in Codex did not appear.');
  assert.deepEqual(await readdir(home), ['SPIRALMESH Codex']);
  const settings = await readFile(path.join(codexFolder, '.codex', 'config.toml'), 'utf8');
  assert.match(settings, /^\[mcp_servers\.spiralmesh\]\ncommand = '.+'\nargs = \[.+\]\nenabled_tools = \['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked'\]\n$/);
  await press('Copy');
  await until(async () => (await copied()).at(-1) === LINE && await toastSays('Copied.'), 'The Copy button did not copy the line.');
  await tab.evaluate('document.querySelector("nav [data-view=\\"home\\"]").click()');
  await until(() => contains('What do you want done?'), 'Home did not open again.');

  // The approve card (ruling b): Codex works in the person's own Codex app, one typed line per Codex task, and its stall rule.
  await fill('textarea[aria-label="What do you want done?"]', ask);
  await press('Propose a plan');
  await until(() => contains('Plan, revision 1'), 'The proposed plan did not appear.');
  await until(() => contains('Codex works in your own Codex app, on your own ChatGPT plan; SPIRALMESH does not start Codex. For each Codex task you ' +
    'type one line in a Codex chat; this screen shows the line.'), 'The approve card did not say that Codex works in your own Codex app.');
  await until(() => contains('Codex stalls when no Codex chat opens the task within 10 minutes, or has no result within 45 minutes.'),
    'The approve card did not give the Codex stall line.');
  // Ruling F1 and its review: the first item says how each task starts: a Claude Code task when the person types the line in
  // the Claude Code window the person opens from this screen (Beta 1.1, R2), a Codex task when the person types the line in a
  // Codex chat. Nothing says that every task starts by itself.
  await until(() => contains('Approving lets these tasks run in order, and nothing outside them. A Claude Code task starts when you type the line in ' +
    'the Claude Code window you open from this screen, as soon as the tasks before it are saved; a Codex task starts when you type the line in a ' +
    'Codex chat. You copy no work between AIs.'),
    'The approve card did not say how each task starts.');
  assert.equal(await contains('Each task starts as soon as the tasks before it are saved.'), false, 'The approve card said that every task starts by itself.');
  await neverStarts('the plan');
  await shot('01-approve-codex-app.png');
  await press('Approve plan');

  // Task 1 is Claude Code's brief: a Claude Code window (this script), where the line was typed, opens it and saves.
  const claude = seat('claude');
  assert.equal((await claudeDoes(claude, brief)).sha256, sha(brief));

  // Task 2 is for Codex and waits for a chat (ruling c), with the line and Copy; its task line says so (critique C7).
  await until(async () => await contains('Task 2 is for Codex. SPIRALMESH cannot start Codex or ring a Codex chat. Do these 3 steps:') &&
    await contains('Open the Codex app and open a chat in the SPIRALMESH Codex folder: a chat you already have in that folder, or a new one. The folder is: ') &&
    await contains('If the Codex app does not show that folder yet, press Ctrl+O (Open folder) and choose it. You can paste the address.') &&
    await contains('Press Enter. Then come back to this page: it updates by itself.'), 'The numbered steps for a Codex chat did not appear.');
  await until(() => contains('Type this line in that chat: ' + LINE), 'The waiting line did not show the line to type.');
  await until(() => contains('If no Codex chat opens task 2 within 10 minutes, the backup named on the plan takes the task, or the task waits for you.'),
    'The waiting line did not say what happens after 10 minutes.');
  await until(async () => (await chips())[1] === 'Waiting for your Codex chat', 'Task 2 was not shown as waiting for your Codex chat.');
  // Ruling F2: until a chat opens task 2, the line is a labeled action that is due, so the top line says Needs you.
  await until(async () => (await workChip()) === 'Needs you', 'The work chip did not say Needs you while task 2 waits for a Codex chat.');
  // Candidate 4, the v1.6 look (ruling B2): the step that waits for the line is amber on the top line's card, on task 2's chip and on
  // task 2's progress stop; the chip keeps its words.
  const amberNow = () => tab.evaluate('document.querySelector("main .brain-now-card")?.classList.contains("needs") ?? null');
  assert.equal(await amberNow(), true, 'The top line was not amber while task 2 waits for a Codex chat.');
  assert.equal(await tab.evaluate('document.querySelectorAll("main .brain-work-tasks > li")[1]?.querySelector(".chip")?.classList.contains("needs") ?? null'),
    true, "Task 2's chip was not amber while task 2 waits for a Codex chat.");
  assert.deepEqual(await tab.evaluate('[...document.querySelectorAll("main ol.brain-track > li")].map(li => [...li.classList].filter(name => name !== "brain-stop").join(" "))'),
    ['done', 'needs', 'waiting', 'waiting'], 'The progress track did not show that task 2 needs you.');
  await neverStarts('task 2 waits for a chat');
  const receiptLink = await tab.evaluate('document.querySelector(\'main a[href*="/receipts/"]\').getAttribute("href")');
  const projectId = /\/api\/brain\/projects\/(P-[a-f0-9]{8})\//.exec(receiptLink)?.[1];
  const project = (await owner('GET', '/api/brain/projects/' + projectId)).json;
  assert.deepEqual([project.work.tasks[1].dispatch.route, project.work.tasks[1].dispatch.state, project.live.codexRoute, project.live.codexRunning],
    ['codex-app', 'reserved', 'codex-app', 0], 'the task waits for a chat, and SPIRALMESH started no Codex run');
  // S19: the line ends with this task's code, the one the workspace gives for its hand-off.
  const taskCode = project.work.tasks[1].dispatch.code;
  assert.match(taskCode, /^[a-f0-9]{8}$/);
  const CODED = LINE + ' Task code ' + taskCode;
  assert.equal(await contains('Type this line in that chat: ' + CODED), true, 'The line did not end with the task code.');
  // S17: step 1 shows where the SPIRALMESH Codex folder is, with its own Copy; step 2 keeps the line and its Copy.
  await until(async () => await tab.evaluate('document.querySelector("main ol.brain-steps li code")?.textContent ?? null') === codexFolder,
    'Step 1 did not show where the SPIRALMESH Codex folder is.');
  // S18: the shortcut is a link the Codex app documents. The journey reads it and never clicks it: a click would open the
  // real Codex app of whoever runs this test.
  assert.equal(await tab.evaluate('document.querySelector(\'main .brain-steps-shortcut a[href^="codex://"]\')?.getAttribute("href") ?? null'),
    'codex://new?path=' + encodeURIComponent(codexFolder) + '&prompt=' + encodeURIComponent(CODED), 'The Open in Codex link did not carry the folder and the line with its code.');
  assert.equal(await contains('Shortcut: Open in Codex opens the Codex app with a new chat in that folder and the line already written.'), true);
  await press('Copy');
  await until(async () => (await copied()).length === 2 && (await copied()).at(-1) === codexFolder, 'The first Copy button did not copy the folder address.');
  await tab.evaluate('document.querySelectorAll("main ol.brain-steps li")[1].querySelector("button").click()');
  await until(async () => (await copied()).length === 3 && (await copied()).at(-1) === CODED, 'The Copy button did not copy the line with its code.');
  await shot('02-waiting-for-a-codex-chat.png');
  // Ruling F2: Home lists the project under Needs you, names task 2 and gives the line, with Copy.
  await press('Start another project');
  await until(() => contains('What do you want done?'), 'Home did not show its lists.');
  await until(() => contains('Task 2 is for Codex. In the Codex app, start a new chat in the SPIRALMESH Codex folder and type: ' + CODED),
    'Home did not show the line for task 2.');
  assert.ok(await tab.evaluate('[...document.querySelectorAll("main li")].some(li => li.querySelector(".brain-codex-wait") && ' +
    'li.querySelector(".chip")?.textContent === "Needs you")'), 'Home did not list the project under Needs you.');
  // Candidate 4, the v1.6 look: the Needs you card on Home is amber while something waits for the person.
  assert.equal(await tab.evaluate('document.querySelector("main .brain-codex-wait")?.closest("section.card")?.classList.contains("needs") ?? null'), true,
    'The Needs you card on Home was not amber.');
  await tab.evaluate('document.querySelector("main .brain-codex-wait button").click()');
  await until(async () => (await copied()).length === 4 && (await copied()).at(-1) === CODED, 'The Copy button on Home did not copy the line with its code.');
  await neverStarts('Home, while task 2 waits for a chat');
  await shot('02b-home-needs-you.png');
  await press('Continue project');
  await until(() => contains('Task 2 is for Codex. SPIRALMESH cannot start Codex or ring a Codex chat.'), 'The project did not open again from Home.');

  // A stand-in Codex chat, where the person typed the line, opens task 2 with Claude Code's exact bytes (ruling d: the
  // screen says only that a chat opened the task, and what to do if that chat stopped).
  const chat = seat('codex');
  // S19: the chat passes on the task code of the line, as the bridge of a Codex chat does.
  const card = await chat('open', { code: taskCode });
  assert.equal(card.task.id, 'T2');
  const input = card.inputs.find(item => item.task === 'T1');
  assert.deepEqual([input.text, input.sha256], [brief, sha(brief)], 'the chat received the exact bytes Claude Code saved');
  await until(() => contains('Codex opened task 2 in a Codex chat (handed over at '), 'The opened line for a Codex chat did not appear.');
  await until(() => contains(') and has not saved a result yet. If that chat stopped, type the line there again or in a new chat.'),
    'The opened line did not say what to do when the chat stopped.');
  await until(async () => (await chips())[1] === 'With Codex', 'Task 2 was not shown as with Codex.');
  await until(async () => (await workChip()) === 'Working', 'The work chip did not say Working once a Codex chat opened task 2.');
  assert.equal(await amberNow(), false, 'The top line stayed amber once a Codex chat opened task 2.');
  await neverStarts('task 2 opened in a chat');
  await shot('03-opened-in-a-codex-chat.png');
  const checked = 'Checked task 1: all three checks pass.';
  // As the work bridge does: the save names the hand-off the chat opened.
  await chat('save', { delivery: card.delivery, text: checked, verdicts: passAll(card) }, { 'x-spiralmesh-work-dispatch': card.dispatch });

  // The saved result shows, by Codex, as the reviewer's judgment.
  await until(() => contains('saved by Codex'), 'The result the Codex chat saved did not show.');
  await tab.evaluate('document.querySelectorAll("main .brain-saved > summary")[1].click()');
  await until(() => tab.evaluate('document.querySelectorAll("main .brain-saved pre")[1]?.textContent === ' + JSON.stringify(checked)),
    'The result the Codex chat saved did not show.');
  await until(() => contains('Reviewer approved (Codex): task 1,'), 'The result the Codex chat saved did not show.');

  // Task 3 by Claude Code; task 4 is for Codex again, and a new Codex chat takes it.
  await claudeDoes(claude, guide);
  await until(() => contains('Task 4 is for Codex. SPIRALMESH cannot start Codex or ring a Codex chat.'), 'The waiting line for a Codex chat did not appear.');
  const second = seat('codex');
  // S22: a line with no code opens no new task, though task 4 is the one task that waits. The chat types the line the
  // screen shows, which ends with task 4's code.
  assert.equal((await second('open', {}, {}, true)).error, 'WORK_PICK_A_PROJECT');
  const code4 = (await owner('GET', '/api/brain/projects/' + projectId)).json.work.tasks[3].dispatch.code;
  assert.match(code4, /^[a-f0-9]{8}$/);
  assert.notEqual(code4, taskCode, 'each task has its own code');
  assert.equal(await contains('Type this line in that chat: ' + LINE + ' Task code ' + code4), true, 'The line for task 4 did not end with its task code.');
  const card4 = await second('open', { code: code4 });
  assert.equal(card4.task.id, 'T4');
  await second('save', { delivery: card4.delivery, text: 'Checked task 3: it covers the brief and is ready to use.', verdicts: passAll(card4) },
    { 'x-spiralmesh-work-dispatch': card4.dispatch });
  await until(() => contains('Finished. Every task is done'), 'The project did not finish on screen.');
  await neverStarts('finished');
  const receipt = await tab.evaluate('fetch(document.querySelector(\'main a[href$="/work-receipt"]\').href, { credentials: "same-origin" }).then(r => r.json())');
  assert.deepEqual(receipt.steps.filter(step => step.ai === 'codex').map(step => step.route), ['codex-app', 'codex-app'], 'every Codex step on the codex-app route');
  assert.deepEqual(receipt.runs.filter(item => item.ai === 'codex').map(item => item.route), ['codex-app', 'codex-app']);
  assert.equal(windows.length, 0, 'no Claude Code window was opened by the page');
  await shot('04-finished.png');

  // Critique G2 (ruling e): a second workspace with short stall times. Project A's Codex task names Claude Code as its
  // backup; no Codex chat opens it in time, so Claude Code takes it over, and the line says why. Project B's Codex task
  // has no backup, so it waits for the owner, and its line says why.
  await app.close();
  app = await start(stallDir, { workStall: { windowMs: 1500, resultMs: 60_000 } });
  ({ launchUrl } = await app.listen(0));
  seatDir = stallDir;
  await tab.command('Page.navigate', { url: launchUrl });
  await until(() => contains('Your goal'), 'The project screen did not open in the second workspace.');
  const codexPlan = async (text, task) => {
    const made = await owner('POST', '/api/brain/projects', { ask: text });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const id = made.json.project.id;
    const goal = (await owner('GET', '/api/brain')).json.goal;
    const revised = await owner('POST', '/api/brain/projects/' + id + '/plan', { baseRevision: 1, goalVersion: goal.version, goalSha256: goal.sha256,
      tasks: [task], leftOut: [], unchecked: [task.id] });
    assert.equal(revised.status, 200, JSON.stringify(revised.json));
    const approved = await owner('POST', '/api/brain/projects/' + id + '/approve', { revision: revised.json.plan.revision, sha256: revised.json.plan.sha256 });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    return made.json.project.title;
  };
  const list = { id: 'T1', role: 'work', ai: 'codex', title: 'Write the list', reason: 'Codex writes the list.', checks: ['It names every item once.'] };
  const titleA = await codexPlan('Write a packing list for a weekend trip', { ...list, backup: 'claude' });
  const titleB = await codexPlan('Write a shopping list for a picnic', list);
  // The plans were made through the page's own calls, not its buttons, so the page is opened again to list them.
  await tab.command('Page.reload', {});
  const openProject = title => tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button")).find(b => b.textContent === ' +
    JSON.stringify(title) + ').click()');
  await until(() => tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button")).length === 2'), 'The two projects were not listed.');
  await openProject(titleA);
  await until(() => contains('Codex stalled on task 1: no Codex chat opened task 1 within 10 minutes. Claude Code took over task 1, with the same task ' +
    'card and decisions, under your one approval.'), 'The takeover line did not say that no Codex chat opened the task.');
  await until(() => contains('Claude Code took over task 1 from Codex: no Codex chat opened task 1 within 10 minutes.'),
    'The history did not say that no Codex chat opened the task.');
  await neverStarts('a Codex task taken over');
  await shot('05-no-codex-chat-in-time-backup.png');
  await tab.evaluate('document.querySelector("nav [data-view=\\"home\\"]").click()');
  await until(() => tab.evaluate('Array.from(document.querySelectorAll("main .brain-projects button")).length === 2'), 'The two projects were not listed again.');
  await openProject(titleB);
  await until(() => contains('No Codex chat opened task 1 within 10 minutes. Starting it again uses your ChatGPT plan again.'),
    'The stalled task did not say that no Codex chat opened the task.');
  assert.ok(await tab.evaluate('Boolean(' + button('Start task 1 again') + ')'));
  await neverStarts('a Codex task that waits for the owner');
  await shot('06-no-codex-chat-in-time-waits.png');
  console.log('Beta 1 Codex app browser journey passed: Team and setup made the SPIRALMESH Codex folder after showing its path; the approve card and each ' +
    'Codex task named the line to type, with Copy; stand-in Codex chats opened and saved both Codex tasks on the codex-app route; a task no chat opened ' +
    'in time went to its backup or waited, with the reason; no Codex process was started and the page never said SPIRALMESH starts Codex.');
} finally {
  tab?.ws.close();
  chrome.kill();
  await exited;
  await app.close();
  for (const dir of temps) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
