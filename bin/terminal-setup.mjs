#!/usr/bin/env node
// Prints the one line that adds SPIRALMESH to Codex or Claude Code in your own app for your user account (the route Connect
// AIs lists first), or prepares the app's SPIRALMESH Workbench folder with --apply (DESIGN-CONNECTOR-001-r2 2.6 and 2.7).
// It never runs Codex or Claude Code and never changes their own settings: the person runs the printed line.
import { parseArgs } from 'node:util';
import { ROUTE_TEXTS, commandLine, connectorPaths, desktopFormValues, folderNext, makeProject, prepare } from '../src/connector-setup.js';

const clients = ['codex', 'claude'];
const titles = { codex: 'Codex in your own app', claude: 'Claude Code in your own app (reads jobs and leaves notes)' };
const usage = [
  'terminal-setup.mjs --client codex|claude [--scope user|workspace] [--apply]',
  '  [--workspace ABSOLUTE_PARENT_FOLDER] [--data-dir ABSOLUTE_APP_DATA_FOLDER]',
  'Default: print the line that adds SPIRALMESH to that app for your user account. You run it yourself.',
  'Use --apply to prepare the app\'s SPIRALMESH Workbench folder instead; --scope workspace without --apply previews it.',
  'SPIRALMESH never runs Codex or Claude Code and never changes their own settings.',
].join('\n');

function userScope(client, paths) {
  const line = commandLine(client, paths);
  const lines = [titles[client] + ', for your user account', ROUTE_TEXTS.userScope[client], '',
    ROUTE_TEXTS.needsCli[client] + ' ' + (paths.platform === 'win32' ? ROUTE_TEXTS.commandPrompt : ROUTE_TEXTS.terminal), '', line, ''];
  const form = desktopFormValues(client, paths);
  if (form) {
    lines.push('Without the Codex CLI, enter the same values in the ChatGPT desktop app (Settings, MCP servers, Add server) or the IDE ' +
      'extension (the gear menu, MCP servers), then restart the app or the extension:', '  Name: ' + form.name, '  Type: ' + form.type,
      '  Command: ' + form.command, ...form.args.map(arg => '  Argument: ' + arg),
      'If the form takes the command and its argument as one value, enter: ' + form.oneLine, '', ROUTE_TEXTS.workbench, ROUTE_TEXTS.sandbox);
  }
  lines.push(ROUTE_TEXTS.signIn[client]);
  console.log(lines.join('\n'));
}

async function folder(client, paths, root, apply) {
  const project = makeProject(client, paths, root ?? paths.workbench);
  const status = apply ? await prepare(project) : 'Preview';
  console.log([status + ' (' + client + ') ' + project.filename, ...folderNext(project),
    ...(apply ? [] : ['Repeat with --apply to create this folder and this one file.'])].join('\n'));
}

async function main() {
  const { values } = parseArgs({ options: {
    client: { type: 'string' }, workspace: { type: 'string' }, 'data-dir': { type: 'string' },
    scope: { type: 'string' }, apply: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!clients.includes(values.client) || (values.scope !== undefined && !['user', 'workspace'].includes(values.scope))) throw Error(usage);
  const scope = values.scope ?? (values.apply ? 'workspace' : 'user');
  if (scope === 'user' && values.apply) throw Error('User scope prints a line for you to run. Omit --apply, or use --scope workspace --apply.');
  if (scope === 'user' && values.workspace !== undefined) throw Error('--workspace names the folder of --scope workspace.');
  const paths = connectorPaths({ dataDir: values['data-dir'] ?? null });
  if (scope === 'user') userScope(values.client, paths);
  else await folder(values.client, paths, values.workspace, Boolean(values.apply));
}

main().catch(error => {
  const argumentError = error.code?.startsWith('ERR_PARSE_ARGS_');
  console.error(argumentError ? usage : error.message);
  process.exitCode = 1;
});
