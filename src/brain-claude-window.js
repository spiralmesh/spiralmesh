// The Open Claude button (Slice 2: Work): a new console window on this PC that runs bin/spiralmesh-claude-work.mjs,
// which opens Claude Code on the owner's own sign-in with SPIRALMESH's work tools. The window is the owner's. Beta 1.1
// (design 1, R2, R3): it asks for SPIRALMESH's channel, so that SPIRALMESH can ring it, only under the developer
// option, which arrives here as ring === true and leaves as the fixed word --ring. Fixed program paths only: no request
// text reaches this command line.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url));
// Characters that cmd.exe would read as syntax inside a quoted argument. A path holding one is refused, not escaped.
const UNSAFE = /["%!^&|<>\r\n]/;
const refused = code => Object.assign(new Error(code), { code });
const launcherArguments = (dataDir, ring) => `"${script}" --data-dir "${dataDir}"${ring === true ? ' --ring' : ''}`;

// S15 (THE_BRIDGE's acceptance run of 2026-12-13): the window carried the icon of the program that runs it, a green
// six-sided shape that says nothing of SPIRALMESH, and he could not tell it from his other windows. Windows gives a
// console window the icon and the name of the shortcut it was started from (MEASURED on his PC on 2026-12-13 with
// Windows's own console window: a window started from a shortcut showed that shortcut's icon and name). So the window
// is started from a shortcut that SPIRALMESH writes into its own data folder each time: SPIRALMESH Claude, with the
// spiral icon of this package (ui/spiralmesh.ico). The shortcut runs the same program with the same arguments as the
// line below it. Not measured: a PC whose console windows open in Windows Terminal, which may show its own icon.
// Every value reaches PowerShell through an environment variable, never inside the command text, as in
// make-shortcut.cmd. If the shortcut cannot be made, the window opens as before, by the name alone.
export const CLAUDE_WINDOW_ICON = fileURLToPath(new URL('../ui/spiralmesh.ico', import.meta.url));
const MAKE_LINK = [
  "$ErrorActionPreference='Stop'",
  '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:SPIRALMESH_LINK_FILE)',
  '$s.TargetPath=$env:SPIRALMESH_LINK_TARGET',
  '$s.Arguments=$env:SPIRALMESH_LINK_ARGUMENTS',
  "$s.IconLocation=$env:SPIRALMESH_LINK_ICON+',0'",
  '$s.WorkingDirectory=$env:SPIRALMESH_LINK_FOLDER',
  "$s.Description='SPIRALMESH Claude'",
  '$s.WindowStyle=1',
  'if ($s.TargetPath -ne $env:SPIRALMESH_LINK_TARGET -or $s.Arguments -ne $env:SPIRALMESH_LINK_ARGUMENTS) {exit 3}',
  '$s.Save()',
].join(';');

// What the shortcut holds, or null when a path cannot be carried by one: a comma would cut the icon's path short.
export function claudeWindowLink({ dataDir, ring, node = process.execPath, systemRoot = process.env.SystemRoot, icon = CLAUDE_WINDOW_ICON }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || /^[\\/]{2}/.test(dataDir) || typeof systemRoot !== 'string' ||
      !path.isAbsolute(systemRoot)) return null;
  const folder = path.join(dataDir, 'brain-work');
  const link = path.join(folder, 'SPIRALMESH Claude.lnk');
  if ([dataDir, node, script, icon, link].some(item => UNSAFE.test(item)) || icon.includes(',')) return null;
  return { link, folder, target: node, arguments: launcherArguments(dataDir, ring), icon,
    powershell: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') };
}

// Writes the shortcut and gives back its path, or null when it could not be made. It never throws: the window then
// opens without it. Nothing but that one file is written, and it is written again for each window.
export async function makeClaudeLink(spec, { run = execFile, env = process.env, exists = existsSync } = {}) {
  if (!spec || !exists(spec.icon) || !exists(spec.folder)) return null;
  const made = await new Promise(resolve => {
    try {
      run(spec.powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', MAKE_LINK], { windowsHide: true, timeout: 15000,
        env: { ...env, SPIRALMESH_LINK_FILE: spec.link, SPIRALMESH_LINK_TARGET: spec.target, SPIRALMESH_LINK_ARGUMENTS: spec.arguments,
          SPIRALMESH_LINK_ICON: spec.icon, SPIRALMESH_LINK_FOLDER: spec.folder } }, error => resolve(!error));
    } catch { resolve(false); }
  });
  return made && exists(spec.link) ? spec.link : null;
}

export function claudeWindowCommand({ dataDir, ring, link, node = process.execPath, systemRoot = process.env.SystemRoot }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || /^[\\/]{2}/.test(dataDir) || typeof systemRoot !== 'string' ||
      !path.isAbsolute(systemRoot) || [dataDir, node, script].some(item => UNSAFE.test(item))) throw refused('CLAUDE_WINDOW_PATH_UNSUPPORTED');
  // cmd /s /c "<line>" removes only the outer quotes; start's first quoted argument is the window title. S15: a window
  // started from the shortcut takes its name and icon from the shortcut, so start gives it no title of its own.
  const usesLink = typeof link === 'string' && path.isAbsolute(link) && !UNSAFE.test(link);
  const line = usesLink ? `/d /s /c "start "" "${link}""`
    : `/d /s /c "start "SPIRALMESH Claude" "${node}" ${launcherArguments(dataDir, ring)}"`;
  return { file: path.join(systemRoot, 'System32', 'cmd.exe'), args: [line],
    options: { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: false } };
}

export async function openClaudeWindow({ dataDir, ring }, host = {}) {
  if ((host.platform ?? process.platform) !== 'win32') throw refused('CLAUDE_WINDOW_WINDOWS_ONLY');
  const paths = { dataDir, ring, ...(host.node ? { node: host.node } : {}), ...(host.systemRoot ? { systemRoot: host.systemRoot } : {}) };
  // The paths are checked first, so a path that is refused makes no shortcut either.
  claudeWindowCommand(paths);
  let link = null;
  try { link = await (host.makeLink ?? makeClaudeLink)(claudeWindowLink(paths), { env: host.env ?? process.env }); } catch { link = null; }
  const { file, args, options } = claudeWindowCommand({ ...paths, ...(link ? { link } : {}) });
  const child = (host.spawn ?? spawn)(file, args, { ...options, env: host.env ?? process.env });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(refused('CLAUDE_WINDOW_FAILED')));
  });
  child.unref?.();
}
