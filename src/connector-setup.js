// SPIRALMESH project connector: the values a person copies to add SPIRALMESH to Codex or Claude Code in their own app, and
// the one folder SPIRALMESH may prepare for them (DESIGN-CONNECTOR-001-r2 2.6 and 2.7; LEAD-DECISIONS-001 item 4).
//
// SPIRALMESH never writes the person's Codex or Claude Code configuration and never runs a Codex or Claude Code program for
// setup. The functions here only build text: the one Command Prompt line the person runs at user scope (the primary route),
// the values of the ChatGPT desktop app's and the IDE extension's Add server form, and the file of the SPIRALMESH Workbench
// folder (the second choice), and for Beta 1's route (ii) the file of the SPIRALMESH Codex folder (codexWorkProject).
// prepare() writes that one new file inside a new folder SPIRALMESH owns; it refuses when the file exists with other content
// and changes no existing file. bin/terminal-setup.mjs, the app's Connect AIs page and Beta 1's setup (src/server.js) use
// this module. It imports Node's own modules and src/connector-protocol.js only, never src/jobs.js.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONNECTOR_CLIENTS } from './connector-protocol.js';

// The name of the server entry in every app, and of the folder the second route prepares under the person's profile folder.
export const SERVER_NAME = 'spiralmesh';
export const WORKBENCH_FOLDER = 'SPIRALMESH Workbench';
// Route (ii) (THE_BRIDGE's item 4): the folder under the person's profile folder from which the person's own Codex app starts
// SPIRALMESH's Beta 1 work tools, and the four tools its file enables (bin/terminal-mcp.mjs, the work bridge's app mode).
export const CODEX_WORK_FOLDER = 'SPIRALMESH Codex';
export const CODEX_WORK_TOOLS = Object.freeze(['continue_this_project', 'save_task_result', 'read_project_file', 'report_blocked']);
// The code of prepare's refusal when a different file is already where its file goes.
const DIFFERENT_FILE = 'FOLDER_FILE_DIFFERENT';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const BUNDLED_RUNTIME = { 'win32-x64': ['runtime', 'win-x64', 'node.exe'], 'linux-x64': ['runtime', 'linux-x64', 'node'] };
const CONTROL = /[\u0000-\u001f\u007f]/;
const pathsOf = platform => platform === 'win32' ? path.win32 : path.posix;
const frozen = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) frozen(value[key]);
  }
  return value;
};

// Plain sentences the setup shows beside the values (design 2.6, 2.7 and 6.1). The page under ui/ cannot import a module, so
// the app's Connect AIs route passes them on.
export const ROUTE_TEXTS = frozen({
  userScope: {
    codex: 'This adds SPIRALMESH to every Codex thread in every folder, in the Codex CLI, the IDE extension and the ChatGPT desktop app, which share one configuration. Any thread can then call its tools, including a thread working on untrusted text such as another repository or a web page. spiralmesh_status and spiralmesh_read_task are marked read-only, so Codex may run them without asking. SPIRALMESH tells Codex to act only when you asked in that conversation and named the job code; that is an instruction, not a lock.',
    claude: 'This adds SPIRALMESH to every Claude Code session in every project. Any session can then call its tools, including a session working on untrusted text such as another repository or a web page. SPIRALMESH tells Claude Code to act only when you asked in that conversation and named the job code; that is an instruction, not a lock.',
  },
  needsCli: { codex: 'Needs the Codex CLI.', claude: 'Needs the Claude Code CLI.' },
  commandPrompt: 'Open Command Prompt (not PowerShell) and paste this line.',
  terminal: 'Open a terminal and paste this line.',
  workbench: 'When you continue a job, open Codex in the SPIRALMESH Workbench folder (spiralmesh.cmd connect codex --apply, or Prepare a SPIRALMESH folder for Codex on Connect AIs, makes it), not in your own project.',
  sandbox: 'Keep Codex\'s sandbox on (Auto or read only). Codex then asks before it edits files outside the folder it was opened in. It does not stop a program from reading files, so SPIRALMESH does not rely on it.',
  signIn: {
    codex: 'Codex signs in itself, with your ChatGPT plan or your own API key. SPIRALMESH cannot see that sign-in.',
    claude: 'Claude Code signs in itself. SPIRALMESH cannot see that sign-in.',
  },
});

function client(value) {
  if (!CONNECTOR_CLIENTS.includes(value)) throw Error('Choose codex or claude.');
  return value;
}

// A full local path without control characters; on Windows a drive path (a network path or a path that depends on the
// current drive is refused). Gives the resolved path.
export function absolutePath(value, platform = process.platform) {
  const p = pathsOf(platform);
  if (typeof value !== 'string' || !p.isAbsolute(value) || CONTROL.test(value) || /^[\\/]{2}/.test(value) ||
      (platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))) {
    throw Error(platform === 'win32' ? 'Use a full drive path, such as C:\\folder, without control characters.'
      : 'Use a full path without control characters.');
  }
  return p.resolve(value);
}

const samePath = (a, b, platform) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function below(parent, child, platform) {
  const p = pathsOf(platform);
  const relative = p.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + p.sep) && !p.isAbsolute(relative));
}

// Where everything is, for one installation. packageDir is the unpacked SPIRALMESH folder; the runtime is the bundled Node
// when it is there, else the one running now. dataDir is the app's data folder: when it is the default one
// (<package>/.spiralmesh-workspace, which spiralmesh.cmd uses and the entry scripts read) the values name the one-argument
// entry script; any other folder needs the flag form of bin/terminal-mcp.mjs.
export function connectorPaths({ packageDir = PACKAGE_DIR, platform = process.platform, arch = process.arch, execPath = process.execPath,
  exists = existsSync, home = homedir(), dataDir = null } = {}) {
  const p = pathsOf(platform);
  const root = absolutePath(packageDir, platform);
  const bundled = BUNDLED_RUNTIME[platform + '-' + arch];
  const bundledPath = bundled ? p.join(root, ...bundled) : null;
  const runtime = bundledPath && exists(bundledPath) ? bundledPath : absolutePath(execPath, platform);
  const defaultDataDir = p.join(root, '.spiralmesh-workspace');
  const data = dataDir === null || dataDir === undefined ? null : absolutePath(dataDir, platform);
  return frozen({
    platform, packageDir: root, runtime,
    adapter: p.join(root, 'bin', 'terminal-mcp.mjs'),
    entries: { codex: p.join(root, 'bin', 'spiralmesh-codex.mjs'), claude: p.join(root, 'bin', 'spiralmesh-claude.mjs') },
    defaultDataDir, dataDir: data && !samePath(data, defaultDataDir, platform) ? data : null,
    workbench: p.join(absolutePath(home, platform), WORKBENCH_FOLDER),
    codexWork: p.join(absolutePath(home, platform), CODEX_WORK_FOLDER),
  });
}

// The command an app starts: the runtime and one argument, the client's entry script, for the default data folder; the flag
// form for any other.
export function launch(name, paths) {
  client(name);
  const args = paths.dataDir ? [paths.adapter, '--client', name, '--data-dir', paths.dataDir] : [paths.entries[name]];
  return { command: paths.runtime, args };
}

// Command Prompt keeps every character inside double quotes as it is, except a percent sign (it can expand a variable even
// there) and a quotation mark; a path that ends in a backslash would quote the closing mark. Such a path is refused, never
// changed.
function commandPromptQuote(value) {
  if (/["%]/.test(value) || CONTROL.test(value) || value.endsWith('\\')) {
    throw Error('This folder path holds a character that Command Prompt would change (a percent sign or a quotation mark). ' +
      'Move SPIRALMESH to a folder without it, or use the SPIRALMESH Workbench folder.');
  }
  return '"' + value + '"';
}
function posixQuote(value) {
  if (CONTROL.test(value)) throw Error('This folder path holds a control character. Move SPIRALMESH to another folder.');
  return '\'' + value.replaceAll('\'', '\'\\\'\'') + '\'';
}

// The one line the person runs to add SPIRALMESH to the app at user scope (design 2.6 (b) and 2.7). On Windows it is a
// Command Prompt line: Windows PowerShell 5.1 may refuse the npm codex.ps1 shim under the default execution policy, and it
// can consume a bare --.
const ADD = {
  codex: ['codex', 'mcp', 'add', SERVER_NAME, '--'],
  claude: ['claude', 'mcp', 'add', '--transport', 'stdio', '--scope', 'user', SERVER_NAME, '--'],
};
export function commandLine(name, paths) {
  const { command, args } = launch(name, paths);
  const quote = paths.platform === 'win32' ? commandPromptQuote : posixQuote;
  return [...ADD[name], ...[command, ...args].map(quote)].join(' ');
}

// The values of the ChatGPT desktop app's Add server form (Settings, MCP servers) and of the IDE extension's MCP servers
// setting (design 2.6 (a)). Claude Code has no such form: null. oneLine is the same command as one value, for a form that
// takes the command and its argument together (LEAD-DECISIONS-001 item 2: Trial 3 and the clean laptop record which).
export function desktopFormValues(name, paths) {
  const { command, args } = launch(name, paths);
  if (name !== 'codex') return null;
  return frozen({ name: SERVER_NAME, type: 'STDIO', command, argument: args.length === 1 ? args[0] : null, args: [...args],
    oneLine: [command, ...args].map(value => '"' + value + '"').join(' ') });
}

// A TOML literal string keeps backslashes as they are; a value that holds an apostrophe takes a basic string, whose escapes
// JSON's are (no control character reaches here).
const tomlString = value => value.includes('\'') ? JSON.stringify(value) : '\'' + value + '\'';
function codexToml(command, args) {
  return '[mcp_servers.' + SERVER_NAME + ']\n' +
    'command = ' + tomlString(command) + '\n' +
    'args = [' + args.map(tomlString).join(', ') + ']\n' +
    '\n[mcp_servers.' + SERVER_NAME + '.tools.spiralmesh_read_task]\noutput_token_limit = 8000\n' +
    '\n[mcp_servers.' + SERVER_NAME + '.tools.spiralmesh_status]\noutput_token_limit = 8000\n';
}

// The folder route (design 2.6 (c) and 2.7): <root>/<client> with Codex's .codex/config.toml (the server, its one argument
// and the output limit of the two large results) or Claude Code's .mcp.json. root is the SPIRALMESH Workbench folder unless
// the person names another parent. The folder and the app's data stay apart.
export function makeProject(name, paths, root = paths.workbench) {
  client(name);
  const p = pathsOf(paths.platform);
  const folder = p.join(absolutePath(root, paths.platform), name);
  const data = paths.dataDir ?? paths.defaultDataDir;
  if (below(data, folder, paths.platform) || below(folder, data, paths.platform)) {
    throw Error('Keep the SPIRALMESH Workbench folder and the app\'s data folder apart. Choose another folder.');
  }
  const { command, args } = launch(name, paths);
  if (CONTROL.test([command, ...args].join(''))) throw Error('This folder path holds a control character. Move SPIRALMESH to another folder.');
  if (name === 'claude') {
    const settings = { mcpServers: { [SERVER_NAME]: { type: 'stdio', command, args } } };
    return frozen({ client: name, folder, filename: p.join(folder, '.mcp.json'), body: JSON.stringify(settings, null, 2) + '\n', command, args });
  }
  return frozen({ client: name, folder, filename: p.join(folder, '.codex', 'config.toml'), body: codexToml(command, args), command, args });
}
export const folderConfig = (name, paths) => makeProject(name, paths);

// What the person does after the folder is prepared.
export function folderNext(project) {
  if (project.client === 'claude') {
    return ['Open Claude Code in ' + project.folder + '.', 'Approve the spiralmesh server when Claude Code asks: it asks before it uses a project\'s server.',
      ROUTE_TEXTS.signIn.claude];
  }
  return ['Open Codex in ' + project.folder + '.', 'Trust the folder when Codex asks: Codex reads a project\'s .codex/config.toml only in a trusted folder.',
    ROUTE_TEXTS.sandbox, ROUTE_TEXTS.signIn.codex];
}

async function statIfPresent(filename) {
  try { return await lstat(filename); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function ensurePlainDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw Error('Choose a regular local folder: ' + directory);
}

async function alreadyPrepared(project) {
  const info = await statIfPresent(project.filename);
  if (!info) return false;
  if (info.isFile() && info.size === Buffer.byteLength(project.body) &&
    await readFile(project.filename, 'utf8') === project.body) return true;
  throw Object.assign(Error('A different file is already there. SPIRALMESH changes no existing file. Choose another folder: ' + project.filename),
    { code: DIFFERENT_FILE });
}

// Writes the one file of the folder route into a new, empty client folder. Gives 'Prepared', or 'Already prepared' when the
// exact file is there; refuses a folder that holds anything else and a file with other content, which it never prints.
export async function prepare(project) {
  await ensurePlainDirectory(project.folder);
  const directory = path.dirname(project.filename);
  const configDir = await statIfPresent(directory);
  if (configDir && !configDir.isDirectory()) throw Error('Use a regular settings folder: ' + directory);
  if (await alreadyPrepared(project)) return 'Already prepared';
  const entries = await readdir(project.folder);
  const configDirName = path.basename(directory);
  if (entries.some(entry => directory === project.folder || entry !== configDirName)) {
    throw Error('The first setup needs an empty folder: ' + project.folder);
  }
  if (configDir && directory !== project.folder && (await readdir(directory)).length) {
    if (await alreadyPrepared(project)) return 'Already prepared';
    throw Error('That folder already holds other settings. Choose another folder: ' + directory);
  }
  await ensurePlainDirectory(directory);
  try {
    await writeFile(project.filename, project.body, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST' || !await alreadyPrepared(project)) throw error;
    return 'Already prepared';
  }
  return 'Prepared';
}

// Route (ii) (THE_BRIDGE's item 4): the one file of the SPIRALMESH Codex folder. The person opens that folder in Codex and
// trusts it; Codex then starts SPIRALMESH's work tools from it (bin/spiralmesh-codex-work.mjs, the one-argument entry script,
// for the default data folder; the flag form of bin/terminal-mcp.mjs for any other). The file names the program, its
// arguments and the four tools, and nothing else: no sign-in, model, provider, approval or sandbox setting, which stay the
// person's own Codex settings. The folder and the app's data stay apart.
export function codexWorkProject(paths) {
  const p = pathsOf(paths.platform);
  const folder = paths.codexWork;
  const data = paths.dataDir ?? paths.defaultDataDir;
  if (below(data, folder, paths.platform) || below(folder, data, paths.platform)) {
    throw Error('Keep the SPIRALMESH Codex folder and the app\'s data folder apart.');
  }
  const command = paths.runtime;
  const args = paths.dataDir ? [paths.adapter, '--brain-work-app', '--client', 'codex', '--data-dir', paths.dataDir]
    : [p.join(paths.packageDir, 'bin', 'spiralmesh-codex-work.mjs')];
  if (CONTROL.test([command, ...args].join(''))) throw Error('This folder path holds a control character. Move SPIRALMESH to another folder.');
  const body = ['[mcp_servers.' + SERVER_NAME + ']', 'command = ' + tomlString(command), 'args = [' + args.map(tomlString).join(', ') + ']',
    'enabled_tools = [' + CODEX_WORK_TOOLS.map(tomlString).join(', ') + ']', ''].join('\n');
  return frozen({ client: 'codex', folder, filename: p.join(folder, '.codex', 'config.toml'), body, command, args });
}

// Makes the SPIRALMESH Codex folder with its one file (prepare: a new folder, and no existing file is ever changed). The same
// file already there is fine. Gives the folder and whether this call made the file. A refusal has a code of its own:
// CODEX_FOLDER_FILE_DIFFERENT when a different file is already there (it stays as it is and its content is never shown),
// else CODEX_FOLDER_NOT_MADE, with the plain reason as its message.
export async function makeCodexWorkFolder(paths) {
  let project, state;
  try {
    project = codexWorkProject(paths);
    state = await prepare(project);
  } catch (error) {
    throw Object.assign(Error(typeof error?.message === 'string' && error.message ? error.message : 'The folder could not be made.'),
      { code: error?.code === DIFFERENT_FILE ? 'CODEX_FOLDER_FILE_DIFFERENT' : 'CODEX_FOLDER_NOT_MADE' });
  }
  return { folder: project.folder, made: state === 'Prepared' };
}

// Route (ii) (Tally's ruling 2): what the owner's screen shows before he presses the button. The folder's path, whether it
// exists, and whether its file is exactly this build's file (as prepare's own check reads it: a plain file with the same
// text). It only reads; nothing is written, and a file's text is never returned.
export function codexWorkFolderState(paths) {
  const folder = paths.codexWork;
  let ready = false;
  try {
    const project = codexWorkProject(paths);
    const info = lstatSync(project.filename);
    ready = info.isFile() && info.size === Buffer.byteLength(project.body) && readFileSync(project.filename, 'utf8') === project.body;
  } catch { ready = false; }
  return { folder, exists: existsSync(folder), ready };
}
