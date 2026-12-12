// Route (ii) for SPIRALMESH Beta 1, candidate 4, stage 2 (THE_BRIDGE's item 4): the SPIRALMESH Codex folder
// (src/connector-setup.js codexWorkProject and makeCodexWorkFolder). The person opens that folder in the person's own Codex
// app and trusts it; its one file starts SPIRALMESH's work tools there. SPIRALMESH never starts Codex. No Codex program runs
// here, and nothing is written outside this test's own temporary folders: the profile folder is always a temporary folder,
// never the real one. The package and profile paths of the first tests are made up and only computed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CODEX_WORK_FOLDER, CODEX_WORK_TOOLS, SERVER_NAME, codexWorkProject, connectorPaths, makeCodexWorkFolder } from '../src/connector-setup.js';

const PKG = 'C:\\Program Files\\SPIRALMESH beta 1';
const HOME = 'D:\\Profile of the person';
const RUNTIME = PKG + '\\runtime\\win-x64\\node.exe';
const ENTRY = PKG + '\\bin\\spiralmesh-codex-work.mjs';
const FOUR = ['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked'];
const winPaths = (extra = {}) => connectorPaths({ packageDir: PKG, platform: 'win32', arch: 'x64', execPath: 'C:\\Node\\node.exe',
  exists: () => true, home: HOME, ...extra });

function temp(t) {
  const parent = path.resolve(tmpdir());
  const dir = mkdtempSync(path.join(parent, 'codex-app-setup-'));
  t.after(() => {
    assert.equal(path.dirname(dir), parent);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// A small TOML reader for exactly what this file may hold: table headers, keys, literal and basic strings, and arrays of
// strings. A table or a key defined twice fails, as it fails in Codex.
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
  assert.equal(text[i], '[', 'TOML value at ' + i);
  const items = [];
  i++;
  while (text[i] !== ']') {
    const [item, next] = tomlValue(text, i);
    items.push(item);
    i = text.startsWith(', ', next) ? next + 2 : next;
  }
  return [items, i + 1];
}

test('Route (ii) setup: one new folder with one file starts only the work bridge with the four tools and names no sign-in, model, provider or approval setting; a different file there is refused, the same file is fine', async t => {
  assert.equal(CODEX_WORK_FOLDER, 'SPIRALMESH Codex');
  assert.deepEqual(CODEX_WORK_TOOLS, FOUR);
  assert.equal(SERVER_NAME, 'spiralmesh');

  // The file, exactly: the bundled Node.js of this package, the one-argument entry script, the four tools, and nothing else.
  const project = codexWorkProject(winPaths());
  assert.equal(project.folder, HOME + '\\SPIRALMESH Codex');
  assert.equal(project.filename, HOME + '\\SPIRALMESH Codex\\.codex\\config.toml');
  assert.deepEqual([project.command, project.args], [RUNTIME, [ENTRY]]);
  assert.equal(project.body, [
    '[mcp_servers.spiralmesh]',
    'command = \'' + RUNTIME + '\'',
    'args = [\'' + ENTRY + '\']',
    'enabled_tools = [\'continue_this_project\', \'save_task_result\', \'read_project_file\', \'report_blocked\']',
    ''].join('\n'));
  assert.deepEqual(parseToml(project.body), { mcp_servers: { spiralmesh: { command: RUNTIME, args: [ENTRY], enabled_tools: FOUR } } });
  // No sign-in, model, provider, approval or sandbox setting, and no environment or other server: those stay the person's
  // own Codex settings.
  assert.doesNotMatch(project.body, /login|sign|auth|model|provider|approv|sandbox|env|token|key|chatgpt|openai|required|startup/i);
  assert.equal(project.body.match(/^\[/gm).length, 1, 'one table: the spiralmesh server');

  // Written for real, inside a temporary profile folder: one new folder, holding one new file with exactly that text.
  const home = temp(t);
  const paths = connectorPaths({ home });
  const real = codexWorkProject(paths);
  assert.equal(real.folder, path.join(home, 'SPIRALMESH Codex'));
  assert.equal(real.filename, path.join(home, 'SPIRALMESH Codex', '.codex', 'config.toml'));
  assert.deepEqual(await makeCodexWorkFolder(paths), { folder: real.folder, made: true });
  assert.deepEqual(readdirSync(home), ['SPIRALMESH Codex']);
  assert.deepEqual(readdirSync(real.folder), ['.codex']);
  assert.deepEqual(readdirSync(path.join(real.folder, '.codex')), ['config.toml']);
  assert.equal(readFileSync(real.filename, 'utf8'), real.body);
  assert.deepEqual(parseToml(real.body).mcp_servers.spiralmesh.enabled_tools, FOUR);
  // The same file already there is fine: nothing is written again.
  assert.deepEqual(await makeCodexWorkFolder(paths), { folder: real.folder, made: false });
  assert.equal(readFileSync(real.filename, 'utf8'), real.body);
  assert.deepEqual(readdirSync(home), ['SPIRALMESH Codex']);

  // A different file where the file goes is refused with its own code; it stays as it was, and its text is never shown.
  const other = temp(t);
  const otherPaths = connectorPaths({ home: other });
  const target = codexWorkProject(otherPaths);
  const mine = '[mcp_servers.spiralmesh]\ncommand = \'a value of the person that must stay\'\n';
  mkdirSync(path.dirname(target.filename), { recursive: true });
  writeFileSync(target.filename, mine);
  await assert.rejects(makeCodexWorkFolder(otherPaths), error => error.code === 'CODEX_FOLDER_FILE_DIFFERENT' &&
    !error.message.includes('a value of the person'));
  assert.equal(readFileSync(target.filename, 'utf8'), mine);
  assert.deepEqual(readdirSync(path.dirname(target.filename)), ['config.toml']);

  // A folder of that name that already holds something else gets no file: the first setup needs an empty folder.
  const busy = temp(t);
  const busyPaths = connectorPaths({ home: busy });
  const busyFolder = codexWorkProject(busyPaths).folder;
  mkdirSync(busyFolder);
  writeFileSync(path.join(busyFolder, 'notes.txt'), 'a file of the person');
  await assert.rejects(makeCodexWorkFolder(busyPaths), error => error.code === 'CODEX_FOLDER_NOT_MADE' && /empty folder/.test(error.message));
  assert.deepEqual(readdirSync(busyFolder), ['notes.txt']);
});

test('Route (ii) setup: another data folder takes the flag form of the work bridge, and the folder stays apart from the app\'s data', () => {
  const custom = codexWorkProject(winPaths({ dataDir: 'E:\\SPIRALMESH data' }));
  const adapter = PKG + '\\bin\\terminal-mcp.mjs';
  assert.deepEqual(custom.args, [adapter, '--brain-work-app', '--client', 'codex', '--data-dir', 'E:\\SPIRALMESH data']);
  assert.deepEqual(parseToml(custom.body), { mcp_servers: { spiralmesh: { command: RUNTIME,
    args: [adapter, '--brain-work-app', '--client', 'codex', '--data-dir', 'E:\\SPIRALMESH data'], enabled_tools: FOUR } } });
  // The app's own data folder, in any case, is the default one: the one-argument entry script.
  assert.deepEqual(codexWorkProject(winPaths({ dataDir: PKG.toUpperCase() + '\\.SPIRALMESH-WORKSPACE' })).args, [ENTRY]);
  // A path with an apostrophe cannot be a literal string; a basic string keeps its backslashes as escapes.
  const owner = codexWorkProject(winPaths({ packageDir: 'C:\\Owner\'s tools\\SPIRALMESH' }));
  assert.deepEqual(parseToml(owner.body).mcp_servers.spiralmesh.args, ['C:\\Owner\'s tools\\SPIRALMESH\\bin\\spiralmesh-codex-work.mjs']);
  // The folder and the app's data stay apart, either way round.
  assert.throws(() => codexWorkProject(winPaths({ dataDir: HOME + '\\SPIRALMESH Codex\\data' })), /apart/);
  assert.throws(() => codexWorkProject(winPaths({ dataDir: HOME })), /apart/);
});
