// OI-0138, Beta 1.1 (design 1, R8): the words a person reads before and beside the screens say what this build does.
// Beta 1's README and guide told every person to choose "I am using this for local development" and to wait for a ring,
// and said nowhere that the Claude Code window dropped the person's own privacy switches. These tests hold the README,
// the guide and the bug form to the corrected build: a Claude Code task starts with the line the person types; the
// README names the four tools the window gets and the four switches the window keeps, by the names the launcher uses
// (bin/spiralmesh-claude-work.mjs), so the words and the code cannot drift apart; the developer option is one paragraph
// of the guide; the version is one value in every place that names it. Files are read as written; nothing is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { PERSON_SWITCHES, plan, workWindowEnvironment } from '../bin/spiralmesh-claude-work.mjs';
import { claudeCredentialNames } from '../src/native-claude-setup.js';
import { PRODUCT } from '../src/server.js';
import { RESTART_GRACE_MS } from '../src/brain-runner.js';
import { codexWorkProject, connectorPaths } from '../src/connector-setup.js';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const flat = text => text.replace(/\s+/g, ' ');
const readme = read('README.md'), guide = read('docs/BETA1-GUIDE.md'), bugForm = read('.github/ISSUE_TEMPLATE/bug.yml');
// The line the screens show for a Claude Code task (ui/app.js CLAUDE_LINE), so the documents name that same line.
const CLAUDE_LINE = /^const CLAUDE_LINE = '([^']+)';$/m.exec(read('ui/app.js'))[1];
// One section of a Markdown file: from its heading to the next heading of the same level.
const section = (text, heading) => {
  const from = text.indexOf('\n' + heading + '\n');
  assert.notEqual(from, -1, heading);
  const next = text.indexOf('\n## ', from + 1);
  return flat(text.slice(from, next === -1 ? text.length : next));
};
const WINDOW = '## What the Claude Code window does';

test('Beta 1.1 words: the guide says a Claude Code task starts with the line typed in the window, once for each task', () => {
  assert.equal(CLAUDE_LINE, 'Continue this project');
  assert.ok(guide.includes('\n## 5. Open Claude Code and type the line, or type the line in Codex, when the screen asks\n'), 'the heading of step 5');
  // S21: the line ends with the code of its task; the guide shows it with an example code.
  assert.ok(guide.includes('Click into the window and type the line the screen shows:\n\n    ' + CLAUDE_LINE + '. Task code 3f9a2c1b\n\n'), 'the line, on a line of its own');
  const text = flat(guide);
  for (const words of ['Type the line once for each Claude Code task', 'SPIRALMESH does not ring the window and asks Claude Code for no development channel.',
    'Press it, then type the line the screen shows in that window.',
    'a Claude Code task starts when you type the line in the Claude Code window you open from the project screen, and a Codex task starts when you type the line in a Codex chat;',
    'Press the button, then type the line in the new window'])
    assert.ok(text.includes(words), words);
});

test('Beta 1.1 words: the guide never says that SPIRALMESH rings again every 25 seconds, and tells no one to answer a warning so as to type nothing', () => {
  const text = flat(guide);
  assert.doesNotMatch(text, /rings again every 25 seconds/);
  assert.doesNotMatch(text, /so you type nothing there|Choose "I am using this for local development"|the task rings in the new window/);
});

test('Beta 1.1 words: the README says a Claude Code task starts when the person types the line', () => {
  // S21: the README no longer quotes the line, since each task's line ends with its own code; the screen shows it.
  assert.ok(flat(readme).includes('A Claude Code task starts when you type one line in the Claude Code window you open from the project screen.'));
  assert.ok(!flat(readme).includes('`' + CLAUDE_LINE + '`'));
});

test('Beta 1.1 words: the README names each of the four switches the Claude Code window keeps, by the launcher\'s own names', () => {
  const text = section(readme, WINDOW);
  assert.equal(PERSON_SWITCHES.length, 4);
  assert.ok(text.includes('The window keeps the privacy switches you set:'), 'the sentence');
  for (const name of PERSON_SWITCHES) assert.ok(text.includes('`' + name + '`'), name);
  // S10: a switch set in the env block of Claude Code's own settings file is his switch too (the launcher reads that block).
  assert.ok(text.includes('that you set as a Windows environment variable, or in the `env` block of Claude Code\'s own settings file, goes into the window with your value'), 'with the person\'s value');
  // S12: the file is opened and read whole to find those names (the launcher's settingsSwitches), so the words no longer
  // say that only one block is read; they say what is used and kept of it: nothing.
  for (const words of ['SPIRALMESH opens that settings file (`settings.json` in the folder of Claude Code) and looks only at those four names in its `env` block; ' +
      'it uses nothing else from the file, keeps nothing of it and changes nothing in it.',
    'Where both places name a switch, the value in the settings file is the one carried.',
    'If that file cannot be read as settings, the window turns all four on and says so; a value there that is a list or an object, or that holds a control ' +
      'character, counts as that switch being on.',
    'A switch you set in Windows while SPIRALMESH is running is seen after you close SPIRALMESH and start it again.'])
    assert.ok(text.includes(words), words);
  assert.doesNotMatch(flat(readme), /never reads a password or a key|reads that one block of the settings file/, 'stronger than the code');
  assert.ok(flat(readme).includes('It never uses, shows, keeps or sends a password or a key; it only checks what kind of sign-in Claude Code reports.'));
  // The README lists the four in the launcher's order and says which two SPIRALMESH turns on itself: the two a window
  // holds on a PC whose owner set none.
  assert.deepEqual([...PERSON_SWITCHES].sort((a, b) => text.indexOf('`' + a + '`') - text.indexOf('`' + b + '`')), [...PERSON_SWITCHES]);
  assert.deepEqual(PERSON_SWITCHES.filter(name => Object.hasOwn(workWindowEnvironment({}), name)), [PERSON_SWITCHES[0], PERSON_SWITCHES[2]]);
  assert.ok(text.includes('SPIRALMESH turns the first and the third on itself unless you set them.'), 'the own two');
});

test('Beta 1.1 words: the README says the window gets only the four SPIRALMESH tools, asks for no development channel, and who pays', () => {
  const text = section(readme, WINDOW);
  const tools = plan(os.tmpdir()).tools.map(name => name.replace(/^mcp__spiralmesh__/, ''));
  assert.equal(tools.length, 4);
  assert.ok(text.includes("with only SPIRALMESH's four tools:"), 'the count');
  for (const name of tools) assert.ok(text.includes('`' + name + '`'), name);
  for (const words of ['The window asks Claude Code for no development channel, and SPIRALMESH does not ring the window: you type the line.',
    'Whichever account your Claude Code is signed in with pays.', 'When the report is not a Claude plan,', 'waits for you to press Enter before Claude Code starts'])
    assert.ok(text.includes(words), words);
});

test('Beta 1.1 words: neither the README, START_HERE nor the guide says that the window opens only with a Claude plan', () => {
  const start = flat(read('START_HERE.md'));
  for (const [name, text] of [['README.md', flat(readme)], ['START_HERE.md', start], ['docs/BETA1-GUIDE.md', flat(guide)]])
    assert.doesNotMatch(text, /opens on your own Claude plan|reports a sign-in with a Claude plan|Claude Code on your own Claude plan|signed in with your (own )?Claude plan[.;]|paid by the plan of that AI/, name);
  // START_HERE is the first page a person reads in the download: it names the two sign-ins the window can use, as the README does.
  assert.ok(start.includes('signed in, with your own Claude plan or an Anthropic Console account; and the Codex app, signed in with your own ChatGPT plan.'), 'START_HERE');
  assert.ok(flat(readme).includes('it only checks what kind of sign-in Claude Code reports.'), 'what SPIRALMESH checks');
  assert.ok(flat(guide).includes('A Claude Code window opens on your own Claude Code sign-in.'), 'the guide');
});

test('Beta 1.1 words: the guide has one paragraph on the developer option, with the start line of spiralmesh.cmd and --claude-ring', () => {
  const text = flat(guide);
  const cmd = read('spiralmesh.cmd');
  // The option is what bin/spiralmesh.mjs takes and spiralmesh.cmd never passes (R3).
  assert.ok(read('bin/spiralmesh.mjs').includes("'claude-ring': { type: 'boolean' },"), 'the option');
  assert.equal(cmd.includes('claude-ring'), false, 'spiralmesh.cmd never passes it');
  const start = /^(.+ --workspace --beta1 --open-browser)$/m.exec(cmd)[1].replaceAll('"', '');
  assert.ok(guide.includes('\n\n    ' + start + ' --claude-ring\n\n'), 'the start line');
  for (const words of ['The developer option (`--claude-ring`) is for people developing with SPIRALMESH.', 'The shortcut, `spiralmesh.cmd` and the screens never turn it on.',
    'Claude Code then shows the warning about development channels', 'The option never removes a switch you set:', 'The typed line always works.'])
    assert.ok(text.includes(words), words);
  assert.equal(text.split('--claude-ring').length - 1, 2, 'named in that one paragraph only');
});

test('Beta 1.1 words: the package version is 0.8.8-beta.10 in the package, the lock file and the product, and the README and the guide name the line at the bottom', () => {
  const version = JSON.parse(read('package.json')).version, lock = JSON.parse(read('package-lock.json'));
  assert.equal(version, '0.8.8-beta.10');
  assert.equal(PRODUCT.version, version);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  assert.equal(PRODUCT.release, 'Beta 1.1');
  assert.ok(flat(readme).includes('The line at the bottom of the SPIRALMESH page says SPIRALMESH ' + PRODUCT.release + ' and names the package version, ' + version + '.'), 'the README');
  assert.ok(flat(guide).includes('The line at the bottom names the build (SPIRALMESH ' + PRODUCT.release + ' and the package version)'), 'the guide');
  assert.doesNotMatch(flat(readme) + flat(guide), /0\.8\.8-beta\.9|SpiralMesh and its version/);
});

// S9: the words that name the release, and what S8 and a run in a real console added.
test('Beta 1.1 words: the README, the guide, the release status and the security page name this release, and the README names its download', () => {
  const release = 'SPIRALMESH ' + PRODUCT.release;
  assert.equal(release, 'SPIRALMESH Beta 1.1');
  assert.ok(readme.startsWith('# ' + release + '\n\n'), 'the README title');
  assert.ok(guide.startsWith('# ' + release + ': your guide\n'), 'the guide title');
  assert.ok(read('RELEASE_STATUS.md').includes(release + ' is the current release.'), 'the release status');
  assert.ok(read('SECURITY.md').includes(PRODUCT.release + ', the latest release on this repository\'s Releases page. Earlier builds, Beta 1 among them, are not supported.'), 'the security page');
  const zip = 'SPIRALMESH-' + PRODUCT.release.replace(' ', '') + '-Windows.zip';
  assert.equal(zip, 'SPIRALMESH-Beta1.1-Windows.zip');
  assert.equal(readme.split(zip).length - 1, 4, 'the download is named in the two Start steps, three times, and once in If you have Beta 1');
  assert.doesNotMatch(readme + guide, /SPIRALMESH-Beta1-Windows\.zip|# SPIRALMESH Beta 1(\n|:)/, 'no Beta 1 title or download name is left');
});

test('Beta 1.1 words: the README and the guide say that only Enter alone opens Claude Code on the who-pays line', () => {
  const window = section(readme, WINDOW);
  assert.ok(window.includes('Only Enter alone opens it: if you type anything first, or close the window, Claude Code is not opened.'), 'the README');
  assert.ok(flat(guide).includes('Only Enter alone opens it: if you type anything first, Claude Code is not opened. Close the window to open nothing. ' +
    'A key pressed before that line is shown does not count: the window says so and asks again.'), 'the guide');
  assert.ok(flat(guide).includes('and [Home] lists the project under Needs you with the line. Press the button, then type the line in the new window, which takes the ' +
    'task and reads your files again itself. If another SPIRALMESH Claude window is still open, type the line there.'), 'the guide, a closed window');
  // The launcher's own words for a line that is not Enter (bin/spiralmesh-claude-work.mjs waitForEnter).
  assert.ok(read('bin/spiralmesh-claude-work.mjs').includes("throw Error('SPIRALMESH read something other than Enter alone, so Claude Code was not opened.');"));
});

test('Beta 1.1 words: the README says the window gets no key and no provider setting from Windows environment variables, and the window gets none of the sign-in variables Claude Code documents', () => {
  const window = section(readme, WINDOW);
  for (const words of ['Apart from those four switches, the window gets none of your own environment variables: no key, no provider setting, no proxy or ' +
      'certificate setting, no `CLAUDE_CONFIG_DIR` and no model choice.',
    'The window also opens Claude Code so that the settings file of Claude Code is left aside.',
    'Claude Code signs in there with a sign-in that Claude Code has stored: your Claude plan, or an Anthropic Console account.',
    'or if you moved the folder of Claude Code with `CLAUDE_CONFIG_DIR`, the window reports no sign-in, or a different one than your own Claude Code uses; ' +
      'the window names the sign-in found before Claude Code starts.',
    'If your PC reaches the internet only through a proxy that you set as a variable, Claude Code in that window cannot connect.',
    'A key pressed before that line is shown does not count.',
    'The project screen and the receipt show what each window reported beside who pays; SPIRALMESH does not verify it.'])
    assert.ok(window.includes(words), words);
  // The names are the earlier workbench's own list of Claude Code's sign-in variables (src/native-claude-setup.js).
  assert.ok(claudeCredentialNames.length >= 40 && claudeCredentialNames.includes('ANTHROPIC_API_KEY') && claudeCredentialNames.includes('CLAUDE_CODE_USE_BEDROCK'));
  const everySignIn = Object.fromEntries(claudeCredentialNames.map(name => [name, 'set-by-the-person']));
  for (const ring of [false, true]) {
    const env = workWindowEnvironment({ ...everySignIn, PATH: 'C:/invented' }, { ring });
    assert.deepEqual(claudeCredentialNames.filter(name => Object.hasOwn(env, name)), [], 'ring ' + ring);
    assert.equal(Object.values(env).includes('set-by-the-person'), false, 'no value of them either, ring ' + ring);
    assert.equal(env.PATH, 'C:/invented', 'the control: a system name does pass');
  }
  // S12: and none of the other variables the README names.
  const others = { HTTPS_PROXY: 'http://invented:8080', HTTP_PROXY: 'http://invented:8080', NODE_EXTRA_CA_CERTS: 'C:/invented.pem', CLAUDE_CONFIG_DIR: 'D:/invented',
    ANTHROPIC_MODEL: 'invented-model' };
  assert.deepEqual(Object.keys(others).filter(name => Object.hasOwn(workWindowEnvironment({ ...others, PATH: 'C:/invented' }), name)), []);
});

// S12 (the final review of the public words, findings 2 to 4).
test('Beta 1.1 words: the README tells a Beta 1 person how to update, no public sentence calls Claude Code or an AI "it", the shortcut script names no old download, and the issue forms write SPIRALMESH', () => {
  const text = flat(readme);
  for (const words of ['## If you have Beta 1', 'Your projects stay. They are in `.spiralmesh-workspace` inside your SPIRALMESH folder, and the download does not contain that folder.',
    '1. Close SPIRALMESH (its window), any SPIRALMESH Claude window, and the Codex app.',
    'copy it into the folder you run SPIRALMESH from now, the one that holds `.spiralmesh-workspace`. When Windows asks, choose to replace the files.',
    'Your desktop shortcut and your SPIRALMESH Codex folder keep working, because the folder did not move.',
    'Do not go back to Beta 1 with the same folder afterwards: Beta 1 puts a project that you approved under Beta 1.1 on hold.'])
    assert.ok(text.includes(words), words);
  for (const [name, words] of [['README.md', text], ['docs/BETA1-GUIDE.md', flat(guide)], ['START_HERE.md', flat(read('START_HERE.md'))],
    ['the launcher', read('bin/spiralmesh-claude-work.mjs').split('\n').filter(line => !line.trimStart().startsWith('//')).join(' ')]])
    assert.doesNotMatch(words, /leaves its own settings file aside|it has stored itself|sign-in of its own|in its settings file|files by itself|stay its only instructions/, name);
  assert.ok(flat(guide).includes('- A Windows 11 PC, 64-bit (x64).'), 'the guide names the Windows the README names');
  const shortcut = read('make-shortcut.cmd');
  assert.doesNotMatch(shortcut, /Beta 1 ZIP/);
  assert.ok(shortcut.includes('Download the SPIRALMESH Windows ZIP from the Releases page, not the Code button, and unpack all of it.'));
  for (const form of ['bug.yml', 'idea.yml']) assert.doesNotMatch(read('.github/ISSUE_TEMPLATE/' + form), /SpiralMesh/, form);
});

test('Beta 1.1 words: the guide says the screens follow the window under the developer option, and what a task that waited shows after a restart', () => {
  const text = flat(guide);
  for (const words of ['the window opens without the channel and says so, and the screens show the typed line as they do without the option.',
    'The screens speak of ringing only while a window that asked for the channel is open.',
    '**After you close SPIRALMESH and start it again:** a task that was waiting for its line when SPIRALMESH closed did not start, and the screen shows [Continue the work]. Press it, then type the line for that task.'])
    assert.ok(text.includes(words), words);
  // The button and the screen's own words for that state (ui/app.js).
  const app = read('ui/app.js');
  assert.ok(app.includes("button: retry('Continue the work', 'Continuing.')"), 'the button');
  assert.ok(app.includes("'SPIRALMESH restarted before task ' + n + ' started, so nothing ran. Continue when you are ready.'"), 'the line');
});

// S11: what the take-over by the typed line does, in the guide's words, held to the code's own numbers.
test('Beta 1.1 words: the guide says a take-over by the typed line starts the result time again, and what happens to an opened task after a restart when its window is gone', () => {
  const text = flat(guide);
  assert.ok(text.includes('When another Claude Code window takes an open task over by the typed line, the time for a result starts again for that window.'), 'the result time');
  assert.ok(text.includes('If that Claude Code window is no longer open, press [Open Claude Code] and type the line in the new window: it takes the task. For the first half ' +
    'minute after the start SPIRALMESH still waits for the earlier window, and Claude Code answers that the task is open in another window; type the line again after that.'), 'after a restart');
  // "half a minute" is the runner's own number, and the answer is the bridge's own words for that refusal.
  assert.equal(RESTART_GRACE_MS, 30_000);
  assert.ok(read('bin/terminal-mcp.mjs').includes("WORK_OPEN_ELSEWHERE:'This task is open in another Claude window. Do nothing more here.'"));
});

test('Beta 1.1 words: the bug form asks for Windows 11, 64-bit, welcomes a report from another Windows version, and still asks to leave out the device name', () => {
  const line = bugForm.split('\n').find(item => item.includes('Leave out your device name.'));
  assert.ok(line, 'Leave out your device name');
  assert.match(line, /^      description: /);
  assert.ok(line.includes('Windows 11, 64-bit'), line);
  assert.ok(line.includes('A report from another Windows version is still welcome.'), line);
  assert.equal(bugForm.includes('Windows 10'), false);
});

test('Beta 1.1 words: every relative Markdown link in the README, START_HERE and the guide leads to a file of this tree, and the three are plain ASCII', () => {
  let links = 0;
  for (const name of ['README.md', 'START_HERE.md', 'docs/BETA1-GUIDE.md']) {
    const text = read(name);
    assert.ok(/^[\x09\x0a\x20-\x7e]*$/.test(text), name + ' is plain ASCII with LF line ends');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
      links += 1;
      assert.ok(existsSync(new URL(target.split('#')[0], new URL('../' + name, import.meta.url))), name + ': ' + target);
    }
  }
  assert.ok(links >= 6, 'the links were read');
  assert.ok(/^[\x09\x0a\x20-\x7e]*$/.test(bugForm), 'the bug form is plain ASCII with LF line ends');
});

// S13: the README's own words about its check. Three test files of the earlier workbench have each stopped a whole run on
// our test PC and passed on the next run. The README names each of them, says the cause is not known, and says what to do.
test('Beta 1.1 words: the README names each test file of the earlier workbench that has stopped the check, says the cause is not known, and each named file is in this tree', () => {
  const text = section(readme, '## Check this copy');
  const named = ['test/cloud-route.test.js', 'test/connector-fencing.test.js', 'test/recovery-trial-budget.test.js'];
  assert.ok(text.includes('the check on our test PC has stopped at one of those tests (in `' + named[0] + '`, `' + named[1] + '` or `' + named[2] +
    '`) a few times, and the next run passed; the cause is not yet known.'), 'the three files, and no cause claimed');
  assert.ok(text.includes('If the check stops there, run it again, or run that file on its own.'), 'what to do');
  for (const name of named) assert.ok(existsSync(new URL('../' + name, import.meta.url)), name + ' is a file of this tree');
  assert.doesNotMatch(text, /under load|because of|caused by/, 'no cause is claimed');
});

// S14 (Codex's independent check of afeed03, his one point): the promise about the files a person gives. Beta 1 and the
// first frozen Beta 1.1 said that each AI "reads these exact files, and nothing else from this PC". SPIRALMESH can say what
// SPIRALMESH gives. It can say what the Claude Code window can do, because the launcher gives that window no built-in
// tool. It cannot say what the person's own Codex app can open: the SPIRALMESH Codex folder's one file sets no sandbox
// and no approval rule, so those stay the person's Codex settings. The words are held to both facts here.
test('Beta 1.1 words: the guide and both screens say what SPIRALMESH gives each AI, not what an AI can read, and that the Codex app keeps its own tool permissions', () => {
  // The page script's sentences, with the joins between its string pieces taken out.
  const ui = read('ui/app.js').replace(/' \+\s*(?:\/\/[^\n]*\s*)*'/g, '');
  const GIVES = 'SPIRALMESH gives each AI in your plan these exact files, and nothing else from this PC';
  assert.ok(flat(guide).includes("SPIRALMESH gives each AI in your plan those exact files, and nothing else from this PC. In the Claude Code window, " +
    "SPIRALMESH's four tools are the only tools Claude Code has. Your Codex app keeps its own tool permissions (step 2): what Codex can open on this PC " +
    'follows your Codex settings, not SPIRALMESH.'), 'the guide');
  assert.ok(flat(guide).includes('The tools of the Codex app follow your Codex settings.'), 'step 2 of the guide, which the sentence points to');
  assert.ok(ui.includes('Pick the text files this project needs, such as .txt or .md. ' + GIVES + '; your Codex app keeps its own tool permissions. ' +
    'Up to 12 files, 32 KB each, 64 KB together.'), 'the ask screen');
  assert.ok(ui.includes('Files you gave your AI team for this project. ' + GIVES + '. Your Codex app keeps its own tool permissions.'), 'the project screen');
  for (const [name, text] of [['README.md', flat(readme)], ['docs/BETA1-GUIDE.md', flat(guide)], ['ui/app.js', ui]])
    assert.doesNotMatch(text, /reads th[eo]se exact files|Each AI in your plan reads|No AI gets a(?:ny other)? way to open/, name + ' still says what an AI can read');
  // The Claude Code half is true because of how the launcher opens the window: no built-in tool, and the four tools only.
  const launch = plan(os.tmpdir());
  assert.equal(launch.args[launch.args.indexOf('--tools') + 1], '', 'the window gets no built-in tool');
  assert.ok(launch.args.includes('--strict-mcp-config'), 'and no other tool server');
  assert.deepEqual(launch.args[launch.args.indexOf('--allowedTools') + 1].split(',').sort(), [...launch.tools].sort());
  assert.equal(launch.tools.length, 4, 'four tools');
  // The Codex half: the one file of the SPIRALMESH Codex folder names the program, its arguments and the four tools, and
  // sets nothing about what the Codex app itself may do.
  const body = codexWorkProject(connectorPaths({ home: os.tmpdir() })).body;
  assert.deepEqual(body.split('\n').filter(Boolean).map(line => line.split(' = ')[0]), ['[mcp_servers.spiralmesh]', 'command', 'args', 'enabled_tools']);
  assert.doesNotMatch(body, /sandbox|approval|permission|model|provider/i, 'no setting of the Codex app itself');
});
