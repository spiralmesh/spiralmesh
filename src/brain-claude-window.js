// The Open Claude button (Slice 2: Work): a new console window on this PC that runs bin/spiralmesh-claude-work.mjs,
// which opens Claude Code on the owner's own sign-in with SPIRALMESH's work tools and its channel. The window is
// the owner's; SPIRALMESH only rings it. Fixed program paths only: no request text reaches this command line.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../bin/spiralmesh-claude-work.mjs', import.meta.url));
// Characters that cmd.exe would read as syntax inside a quoted argument. A path holding one is refused, not escaped.
const UNSAFE = /["%!^&|<>\r\n]/;
const refused = code => Object.assign(new Error(code), { code });

export function claudeWindowCommand({ dataDir, node = process.execPath, systemRoot = process.env.SystemRoot }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || /^[\\/]{2}/.test(dataDir) || typeof systemRoot !== 'string' ||
      !path.isAbsolute(systemRoot) || [dataDir, node, script].some(item => UNSAFE.test(item))) throw refused('CLAUDE_WINDOW_PATH_UNSUPPORTED');
  // cmd /s /c "<line>" removes only the outer quotes; start's first quoted argument is the window title.
  const line = `/d /s /c "start "SPIRALMESH Claude" "${node}" "${script}" --data-dir "${dataDir}""`;
  return { file: path.join(systemRoot, 'System32', 'cmd.exe'), args: [line],
    options: { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: false } };
}

export async function openClaudeWindow({ dataDir }, host = {}) {
  if ((host.platform ?? process.platform) !== 'win32') throw refused('CLAUDE_WINDOW_WINDOWS_ONLY');
  const { file, args, options } = claudeWindowCommand({ dataDir, ...(host.node ? { node: host.node } : {}),
    ...(host.systemRoot ? { systemRoot: host.systemRoot } : {}) });
  const child = (host.spawn ?? spawn)(file, args, { ...options, env: host.env ?? process.env });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(refused('CLAUDE_WINDOW_FAILED')));
  });
  child.unref?.();
}
