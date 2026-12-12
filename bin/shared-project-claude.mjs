// Start Claude Code interactively and idle. Keep project context inside the authenticated MCP bridge.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { connectorPaths } from '../src/connector-setup.js';
import { claudeSessionEnv } from '../src/native-claude-setup.js';

const instructions = [
  'This opens Claude Code with your Claude plan. Your Claude usage-credit setting controls any overage.',
  'In Claude Code, open /mcp and select spiralmesh. Wait for both project tools to appear:',
  '  continue_this_project and propose_file_revision',
  'Then close the tools panel with Esc and type: Continue this project.',
];

export function plan(dataDir) {
  const paths=connectorPaths({dataDir});
  const data=paths.dataDir??paths.defaultDataDir;
  const mcp={mcpServers:{spiralmesh:{type:'stdio',command:paths.runtime,
    args:[paths.adapter,'--shared-project','--client','claude','--data-dir',data],alwaysLoad:true}}};
  const tools=['mcp__spiralmesh__continue_this_project','mcp__spiralmesh__propose_file_revision'];
  const settings={autoMemoryEnabled:false,promptSuggestionEnabled:false,fastMode:false,fallbackModel:[]};
  return {mcp,tools,data,args:['--restricted','--no-chrome','--tools','','--strict-mcp-config','--mcp-config',JSON.stringify(mcp),
    '--allowedTools',tools.join(','),'--permission-mode','default','--settings',JSON.stringify(settings)]};
}

export function sessionEnvironment(source) {
  const env={...claudeSessionEnv,ENABLE_TOOL_SEARCH:'false',CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_TELEMETRY:'1'};
  const system=['PATH','PATHEXT','COMSPEC','SystemRoot','SystemDrive','WINDIR','TEMP','TMP','USERPROFILE',
    'HOME','LOCALAPPDATA','APPDATA','PROGRAMDATA','ProgramFiles','ProgramFiles(x86)','PROCESSOR_ARCHITECTURE','TERM','LANG'];
  for (const name of system) if(source[name])env[name]=source[name];
  return env;
}

function main() {
  const {values}=parseArgs({options:{'data-dir':{type:'string'},preview:{type:'boolean'}}});
  const launch=plan(values['data-dir']);
  if(values.preview) {console.log(JSON.stringify({mode:'interactive-idle',tools:launch.tools,mcp:launch.mcp,steps:instructions},null,2));return;}
  if(!existsSync(path.join(launch.data,'shared-project','claude.json'))) throw Error('Open the SPIRALMESH workspace for this project first.');
  const client=path.join(homedir(),'.local','bin','claude.exe');
  if(!existsSync(client)) throw Error('Install the official Claude Code Windows client and sign in with your plan.');
  const env=sessionEnvironment(process.env);
  const dir=path.join(launch.data,'shared-project-client');
  mkdirSync(dir,{recursive:true});
  const status=spawnSync(client,['--restricted','auth','status','--json'],{env,cwd:dir,encoding:'utf8',windowsHide:true,timeout:15000});
  let account;
  try {account=JSON.parse(status.stdout);} catch {}
  if(status.status!==0 || account?.loggedIn!==true || account.authMethod!=='claude.ai' || account.apiProvider!=='firstParty'
      || !account.subscriptionType) throw Error('Choose your Claude plan in Claude Code, then open this launcher again.');
  console.log(instructions.join('\n'));
  // The native app owns the terminal and waits for the person's first message. Nothing is submitted at launch.
  const result=spawnSync(client,launch.args,{env,cwd:dir,stdio:'inherit'});
  if(result.error)throw Error('Claude Code could not open.');
  process.exitCode=result.status??1;
}

if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try{main();}catch(error){console.error(error.message);process.exitCode=1;}
}
