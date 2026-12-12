// beta.10 connector build, builder A (DESIGN-CONNECTOR-001-r2 2.6 and 2.7; LEAD-DECISIONS-001 item 4): the values a person
// copies to add SPIRALMESH to Codex or Claude Code in their own app (src/connector-setup.js), the one folder SPIRALMESH may
// prepare, bin/terminal-setup.mjs and the launcher's connect command. SPIRALMESH never runs Codex or Claude Code and never
// writes their own settings; nothing here does either. The package and profile folders below are made up; a prepared folder
// is always inside this test's own temporary folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTE_TEXTS, SERVER_NAME, WORKBENCH_FOLDER, commandLine, connectorPaths, desktopFormValues, folderConfig, folderNext, launch,
  makeProject, prepare } from '../src/connector-setup.js';

const setup = fileURLToPath(new URL('../bin/terminal-setup.mjs', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));
const PKG = 'C:\\Program Files\\SPIRALMESH beta 10';
const HOME = 'D:\\Profile of the person';
const winPaths = (extra = {}) => connectorPaths({ packageDir: PKG, platform: 'win32', arch: 'x64', execPath: 'C:\\Node\\node.exe',
  exists: () => true, home: HOME, ...extra });
const RUNTIME = PKG + '\\runtime\\win-x64\\node.exe';
const entry = client => PKG + '\\bin\\spiralmesh-' + client + '.mjs';

function temp(t) {
  const parent = path.resolve(tmpdir());
  const dir = mkdtempSync(path.join(parent, 'spiralmesh-setup-check-'));
  t.after(() => {
    assert.equal(path.dirname(dir), parent);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// A small TOML reader for exactly what the folder file may hold: table headers, keys, literal and basic strings, arrays of
// strings and integers. A table defined twice fails, as it fails in Codex.
function parseToml(text) {
  const out = {};
  const tables = new Set();
  let table = out;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const header = /^\[([A-Za-z0-9_.]+)\]$/.exec(line);
    if (header) {
      assert.equal(tables.has(header[1]), false, 'table defined twice: ' + header[1]);
      tables.add(header[1]);
      table = out;
      for (const key of header[1].split('.')) table = table[key] ??= {};
      continue;
    }
    const pair = /^([A-Za-z0-9_]+) = (.+)$/.exec(line);
    assert.ok(pair, 'TOML line: ' + line);
    const [value, end] = tomlValue(pair[2], 0);
    assert.equal(end, pair[2].length, 'TOML value: ' + line);
    assert.equal(Object.hasOwn(table, pair[1]), false, 'key defined twice: ' + pair[1]);
    table[pair[1]] = value;
  }
  return out;
}
function tomlValue(text, i) {
  if (text[i] === '\'') {
    const end = text.indexOf('\'', i + 1);
    assert.ok(end > i, 'closed literal string');
    return [text.slice(i + 1, end), end + 1];
  }
  if (text[i] === '"') {
    let j = i + 1;
    while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    return [JSON.parse(text.slice(i, j + 1)), j + 1];
  }
  if (text[i] === '[') {
    const items = [];
    i++;
    while (text[i] !== ']') {
      const [value, next] = tomlValue(text, i);
      items.push(value);
      i = text.startsWith(', ', next) ? next + 2 : next;
    }
    return [items, i + 1];
  }
  const number = /^\d+/.exec(text.slice(i));
  assert.ok(number, 'TOML value at ' + i);
  return [Number(number[0]), i + number[0].length];
}

test('the Command Prompt line adds SPIRALMESH at user scope with one argument, the entry script of each app', () => {
  const paths = winPaths();
  assert.equal(SERVER_NAME, 'spiralmesh');
  assert.equal(paths.runtime, RUNTIME);
  assert.equal(paths.dataDir, null);
  assert.equal(paths.workbench, HOME + '\\' + WORKBENCH_FOLDER);
  assert.equal(commandLine('codex', paths), 'codex mcp add spiralmesh -- "' + RUNTIME + '" "' + entry('codex') + '"');
  assert.equal(commandLine('claude', paths), 'claude mcp add --transport stdio --scope user spiralmesh -- "' + RUNTIME + '" "' + entry('claude') + '"');
  assert.deepEqual(launch('codex', paths), { command: RUNTIME, args: [entry('codex')] });
  for (const client of ['grok', 'Codex', '']) assert.throws(() => commandLine(client, paths), /Choose codex or claude/);
  // Without the bundled runtime the values name the Node that runs now.
  assert.equal(winPaths({ exists: () => false }).runtime, 'C:\\Node\\node.exe');
  // On Linux the line is for a POSIX shell.
  const posix = connectorPaths({ packageDir: '/opt/spiral mesh', platform: 'linux', arch: 'x64', execPath: '/usr/bin/node', exists: () => true,
    home: '/var/lib/person' });
  assert.equal(commandLine('codex', posix), 'codex mcp add spiralmesh -- \'/opt/spiral mesh/runtime/linux-x64/node\' \'/opt/spiral mesh/bin/spiralmesh-codex.mjs\'');
  const apostrophe = connectorPaths({ packageDir: '/opt/owner\'s', platform: 'linux', arch: 'x64', execPath: '/usr/bin/node', exists: () => true, home: '/var/lib/person' });
  assert.equal(commandLine('claude', apostrophe).split(' -- ')[1], '\'/opt/owner\'\\\'\'s/runtime/linux-x64/node\' \'/opt/owner\'\\\'\'s/bin/spiralmesh-claude.mjs\'');
});

test('a path that Command Prompt would change is refused, never changed', () => {
  const refusal = /percent sign or a quotation mark/;
  assert.throws(() => commandLine('codex', winPaths({ packageDir: 'C:\\Tools\\100%done' })), refusal);
  assert.throws(() => commandLine('codex', winPaths({ packageDir: 'C:\\Tools\\say"hi' })), refusal);
  // A data folder at a drive's root would end in a backslash, which quotes the closing mark.
  assert.throws(() => commandLine('claude', winPaths({ dataDir: 'E:\\' })), refusal);
  for (const bad of ['relative\\folder', '\\\\server\\share\\pkg', 'C:no-slash', 'C:\\tab' + String.fromCharCode(9) + 'here'])
    assert.throws(() => winPaths({ packageDir: bad }), /full drive path/, JSON.stringify(bad));
});

test('the desktop app form takes the runtime and one argument; Claude Code has no form; another data folder takes the flag form', () => {
  const paths = winPaths();
  assert.deepEqual(desktopFormValues('codex', paths), { name: 'spiralmesh', type: 'STDIO', command: RUNTIME, argument: entry('codex'),
    args: [entry('codex')], oneLine: '"' + RUNTIME + '" "' + entry('codex') + '"' });
  assert.equal(desktopFormValues('claude', paths), null);
  assert.throws(() => desktopFormValues('grok', paths), /Choose codex or claude/);
  // The app's own data folder, in any case, is the default one: the entry script.
  assert.equal(winPaths({ dataDir: PKG.toUpperCase() + '\\.SPIRALMESH-WORKSPACE' }).dataDir, null);
  const custom = winPaths({ dataDir: 'E:\\SPIRALMESH data' });
  const adapter = PKG + '\\bin\\terminal-mcp.mjs';
  assert.deepEqual(launch('codex', custom), { command: RUNTIME, args: [adapter, '--client', 'codex', '--data-dir', 'E:\\SPIRALMESH data'] });
  assert.equal(desktopFormValues('codex', custom).argument, null);
  assert.deepEqual(desktopFormValues('codex', custom).args, [adapter, '--client', 'codex', '--data-dir', 'E:\\SPIRALMESH data']);
  assert.equal(commandLine('codex', custom), 'codex mcp add spiralmesh -- "' + RUNTIME + '" "' + adapter + '" "--client" "codex" "--data-dir" "E:\\SPIRALMESH data"');
});

test('the Workbench files: Codex config.toml is the design\'s text and parses as TOML; Claude Code .mcp.json names the same command', () => {
  const paths = winPaths();
  const codex = makeProject('codex', paths);
  assert.equal(codex.folder, HOME + '\\SPIRALMESH Workbench\\codex');
  assert.equal(codex.filename, HOME + '\\SPIRALMESH Workbench\\codex\\.codex\\config.toml');
  assert.equal(codex.body, [
    '[mcp_servers.spiralmesh]',
    'command = \'' + RUNTIME + '\'',
    'args = [\'' + entry('codex') + '\']',
    '',
    '[mcp_servers.spiralmesh.tools.spiralmesh_read_task]',
    'output_token_limit = 8000',
    '',
    '[mcp_servers.spiralmesh.tools.spiralmesh_status]',
    'output_token_limit = 8000',
    ''].join('\n'));
  assert.deepEqual(parseToml(codex.body), { mcp_servers: { spiralmesh: { command: RUNTIME, args: [entry('codex')],
    tools: { spiralmesh_read_task: { output_token_limit: 8000 }, spiralmesh_status: { output_token_limit: 8000 } } } } });
  assert.deepEqual(folderConfig('codex', paths), codex);
  // A path with an apostrophe cannot be a literal string; a basic string keeps its backslashes as escapes.
  const owner = winPaths({ packageDir: 'C:\\Owner\'s tools\\SPIRALMESH' });
  const parsed = parseToml(makeProject('codex', owner).body).mcp_servers.spiralmesh;
  assert.equal(parsed.command, 'C:\\Owner\'s tools\\SPIRALMESH\\runtime\\win-x64\\node.exe');
  assert.deepEqual(parsed.args, ['C:\\Owner\'s tools\\SPIRALMESH\\bin\\spiralmesh-codex.mjs']);
  const claude = makeProject('claude', paths);
  assert.equal(claude.filename, HOME + '\\SPIRALMESH Workbench\\claude\\.mcp.json');
  assert.deepEqual(JSON.parse(claude.body), { mcpServers: { spiralmesh: { type: 'stdio', command: RUNTIME, args: [entry('claude')] } } });
  assert.deepEqual(folderNext(codex), ['Open Codex in ' + codex.folder + '.',
    'Trust the folder when Codex asks: Codex reads a project\'s .codex/config.toml only in a trusted folder.', ROUTE_TEXTS.sandbox, ROUTE_TEXTS.signIn.codex]);
  assert.deepEqual(folderNext(claude), ['Open Claude Code in ' + claude.folder + '.',
    'Approve the spiralmesh server when Claude Code asks: it asks before it uses a project\'s server.', ROUTE_TEXTS.signIn.claude]);
  // The folder and the app's data stay apart.
  assert.throws(() => makeProject('codex', winPaths({ dataDir: HOME + '\\SPIRALMESH Workbench\\codex\\data' })), /apart/);
  assert.throws(() => makeProject('codex', paths, PKG + '\\.spiralmesh-workspace'), /apart/);
});

test('prepare writes one new file in a new folder, says so again unchanged, and refuses other content and other files', async t => {
  const dir = temp(t);
  const paths = connectorPaths({ home: dir });
  const parent = path.join(dir, 'Workbench');
  const codex = makeProject('codex', paths, parent);
  assert.equal(await prepare(codex), 'Prepared');
  assert.equal(readFileSync(codex.filename, 'utf8'), codex.body);
  assert.deepEqual(readdirSync(codex.folder), ['.codex']);
  assert.equal(await prepare(codex), 'Already prepared');
  const claude = makeProject('claude', paths, parent);
  mkdirSync(claude.folder);
  writeFileSync(claude.filename, '{"existing":"value that must stay private"}');
  await assert.rejects(prepare(claude), error => /A different file is already there/.test(error.message) &&
    !error.message.includes('value that must stay private'));
  assert.equal(readFileSync(claude.filename, 'utf8'), '{"existing":"value that must stay private"}');
  const other = makeProject('codex', paths, path.join(dir, 'Other'));
  mkdirSync(other.folder, { recursive: true });
  writeFileSync(path.join(other.folder, 'project.txt'), 'the person\'s project');
  await assert.rejects(prepare(other), /The first setup needs an empty folder/);
  assert.equal(existsSync(path.join(other.folder, '.codex')), false);
  const settings = makeProject('codex', paths, path.join(dir, 'Settings'));
  mkdirSync(path.join(settings.folder, '.codex'), { recursive: true });
  writeFileSync(path.join(settings.folder, '.codex', 'other.toml'), 'x = 1\n');
  await assert.rejects(prepare(settings), /already holds other settings/);
  assert.equal(existsSync(settings.filename), false);
});

test('terminal-setup prints the user-scope line by default, prepares the folder only with --apply, and never echoes an argument', t => {
  const dir = temp(t);
  const run = (...args) => spawnSync(process.execPath, [setup, ...args], { encoding: 'utf8', cwd: dir, timeout: 10_000 });
  const paths = connectorPaths();
  const codex = run('--client', 'codex');
  assert.equal(codex.status, 0, codex.stderr);
  assert.ok(codex.stdout.includes(commandLine('codex', paths)));
  assert.ok(codex.stdout.includes(ROUTE_TEXTS.userScope.codex));
  assert.ok(codex.stdout.includes('Needs the Codex CLI. Open Command Prompt (not PowerShell) and paste this line.') || process.platform !== 'win32');
  assert.ok(codex.stdout.includes('  Argument: ' + paths.entries.codex));
  assert.ok(codex.stdout.includes(ROUTE_TEXTS.workbench));
  const claude = run('--client', 'claude', '--scope', 'user');
  assert.equal(claude.status, 0, claude.stderr);
  assert.ok(claude.stdout.includes(commandLine('claude', paths)));
  assert.equal(claude.stdout.includes('Argument:'), false);
  const custom = run('--client', 'codex', '--data-dir', path.join(dir, 'app data'));
  assert.equal(custom.status, 0, custom.stderr);
  assert.ok(custom.stdout.includes(commandLine('codex', connectorPaths({ dataDir: path.join(dir, 'app data') }))));
  assert.deepEqual(readdirSync(dir), []);
  const workbench = path.join(dir, 'Workbench');
  const preview = run('--client', 'claude', '--scope', 'workspace', '--workspace', workbench);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /^Preview \(claude\) /);
  assert.match(preview.stdout, /Repeat with --apply/);
  assert.equal(existsSync(workbench), false);
  const applied = run('--client', 'codex', '--apply', '--workspace', workbench);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /^Prepared \(codex\) /);
  const project = makeProject('codex', paths, workbench);
  assert.equal(readFileSync(project.filename, 'utf8'), project.body);
  assert.match(run('--client', 'codex', '--apply', '--workspace', workbench).stdout, /^Already prepared \(codex\) /);
  for (const [args, message] of [
    [['--client', 'codex', '--scope', 'user', '--apply'], 'User scope prints a line for you to run. Omit --apply, or use --scope workspace --apply.'],
    [['--client', 'codex', '--workspace', workbench], '--workspace names the folder of --scope workspace.'],
    [['--client', 'grok'], null], [['--client', 'codex', '--scope', 'everywhere'], null], [['--client', 'codex', 'unexpected-private-input'], null],
    [['--client', 'codex', '--data-dir', 'relative'], null],
  ]) {
    const refused = run(...args);
    assert.equal(refused.status, 1, args.join(' '));
    assert.equal(refused.stdout, '');
    if (message) assert.equal(refused.stderr.trim(), message);
    assert.equal(refused.stderr.includes('unexpected-private-input'), false);
  }
  assert.deepEqual(readdirSync(dir), ['Workbench']);
});

test('spiralmesh.cmd connect prints the line for Codex or Claude Code and names Connect AIs in its usage', { skip: process.platform !== 'win32' }, () => {
  // By its full path: Command Prompt may be set not to look in the current folder (NoDefaultCurrentDirectoryInExePath).
  const launcher = path.join(root, 'spiralmesh.cmd');
  const run = (...args) => spawnSync('cmd.exe', ['/d', '/s', '/c', '""' + launcher + '" ' + args.join(' ') + '"'],
    { encoding: 'utf8', cwd: root, timeout: 20_000, windowsHide: true, windowsVerbatimArguments: true });
  const paths = connectorPaths();
  const codex = run('connect', 'codex');
  assert.equal(codex.status, 0, codex.stderr);
  assert.ok(codex.stdout.includes(commandLine('codex', paths)));
  const claude = run('connect', 'CLAUDE');
  assert.equal(claude.status, 0, claude.stderr);
  assert.ok(claude.stdout.includes(commandLine('claude', paths)));
  for (const args of [['connect'], ['connect', 'grok'], ['connect', 'codex', '--apply', 'extra'], ['connect', 'codex', '--force'], ['terminal', 'all']]) {
    const usage = run(...args);
    assert.equal(usage.status, 2, args.join(' '));
    assert.match(usage.stdout, /spiralmesh\.cmd connect codex \(or connect claude\).*Connect AIs in the app shows the same\./);
  }
});
