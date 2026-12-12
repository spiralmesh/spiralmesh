// The owner-only folders inside the app's data folder: the project connector's ticket files (purpose connector,
// src/connector-service.js) and the private copies of native attempts (purpose attempt-files, src/attempt-files.js).
// The per-step terminal pairing this file once held is gone: the project connector replaced it (DESIGN-CONNECTOR-001-r2 2.1).
import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Set a protected DACL on the directory before creating a file containing a
// bearer. Pass the path as data. The script never sees the ticket or prompt.
const protectWindowsDirectory = [
  "$ErrorActionPreference = 'Stop'",
  '$directory = [IO.DirectoryInfo]::new($env:SPIRALMESH_TERMINAL_DIRECTORY)',
  "if (!$directory.Exists -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected a local directory' }",
  '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$acl = $directory.GetAccessControl()',
  '$acl.SetAccessRuleProtection($true, $false)',
  'foreach ($entry in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) { $acl.RemoveAccessRuleSpecific($entry) }',
  "$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')",
  '$acl.AddAccessRule($rule)',
  '$directory.SetAccessControl($acl)',
  '$actual = $directory.GetAccessControl()',
  '$rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))',
  "if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $actual.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { throw 'The directory must be owned and accessible only by the current account' }",
].join('\n');

// The Windows helper starts PowerShell, and on a busy PC that start alone can outlast its time limit (OI-0129: a 10 second
// limit failed four full test runs, and the same limit can close the app as it starts). The limit is 30 seconds, and a run
// that hit it is tried once more. Any other failure means the folder is not owned by and limited to this account: that
// is final at the first try, so a folder that is not private never passes on a second run.
export const FOLDER_CHECK = Object.freeze({ timeoutMs: 30_000, tries: 2 });
export function protectOnWindows(dir, { run = execFileSync, limits = FOLDER_CHECK } = {}) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (let attempt = 1; ; attempt += 1) {
    try {
      run(powershell, ['-NoProfile', '-NonInteractive', '-Command', protectWindowsDirectory], {
        env: { SystemRoot: process.env.SystemRoot, SPIRALMESH_TERMINAL_DIRECTORY: dir }, stdio: 'ignore', windowsHide: true, timeout: limits.timeoutMs,
      });
      return attempt;
    } catch (error) {
      if (error?.code !== 'ETIMEDOUT' || attempt >= limits.tries) throw error;
    }
  }
}

// The helper reads the folder from SPIRALMESH_TERMINAL_DIRECTORY, its environment name, which tests that allow only this
// one PowerShell helper look for.
export function privateDirectory(dataDir, purpose) {
  if (!['connector', 'attempt-files', 'shared-project', 'brain', 'brain-work'].includes(purpose)) throw Error('Unknown private directory');
  const dir = path.join(realpathSync(dataDir), purpose);
  try { mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid private directory');
  if (process.platform === 'win32') {
    protectOnWindows(dir);
  } else {
    if (stat.uid !== process.getuid()) throw Error('Private directory has a different owner');
    chmodSync(dir, 0o700);
  }
  return dir;
}
