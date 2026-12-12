// The desktop shortcut script of the download (make-shortcut.cmd): it makes one shortcut to spiralmesh.cmd in its own
// folder, on the person's desktop, and nothing else: no administrator rights, no network, no change outside that one
// shortcut file, and an existing shortcut with the same name is left as it is. The folder path reaches PowerShell only
// through an environment variable. Any error stops it before the shortcut is saved, and every refusal ends with exit
// code 1. Read as text only: running it would write to the real desktop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const raw = readFileSync(new URL('../make-shortcut.cmd', import.meta.url));
const text = raw.toString('utf8');
const BS = String.fromCharCode(92);
const lines = text.split(String.fromCharCode(13, 10));
const psLine = lines.filter(line => line.includes('powershell.exe" -NoProfile -NonInteractive -Command "'));
const cmd = psLine.length === 1 ? psLine[0].slice(psLine[0].indexOf('-Command "') + 10, -1) : '';
// The text of one PowerShell block: from where it opens to its closing brace.
const block = start => { const at = cmd.indexOf(start); return at < 0 ? '' : cmd.slice(at, cmd.indexOf('}', at) + 1); };

test('make-shortcut.cmd makes one desktop shortcut to spiralmesh.cmd in its own folder, and leaves an existing one as it is', () => {
  assert.ok(raw.every(byte => byte < 128), 'ASCII only');
  assert.equal(lines.at(-1), '', 'the file ends with CRLF');
  assert.ok(lines.every(line => !line.includes(String.fromCharCode(10))), 'every line ends with CRLF');
  assert.equal(lines[0], '@echo off');
  assert.ok(lines.includes('setlocal DisableDelayedExpansion'));
  assert.ok(lines.includes('set "SPIRALMESH_HERE=%~dp0"'));
  assert.equal(psLine.length, 1, 'one PowerShell command');
  // PowerShell by its full Windows path, so no file in the folder can stand in for it.
  assert.equal(psLine[0].slice(0, psLine[0].indexOf('" -NoProfile') + 1),
    '"%SystemRoot%' + BS + 'System32' + BS + 'WindowsPowerShell' + BS + 'v1.0' + BS + 'powershell.exe"');
  assert.ok(psLine[0].endsWith('"'));
  // The folder path is read from the environment inside PowerShell, never written into the command text.
  assert.ok(cmd.startsWith("$ErrorActionPreference = 'Stop'; $here = $env:SPIRALMESH_HERE;"));
  assert.equal(cmd.includes('%'), false, 'no cmd variable inside the PowerShell command');
  assert.ok(cmd.includes("$target = Join-Path $here 'spiralmesh.cmd';"));
  assert.ok(cmd.includes("$desktop = [Environment]::GetFolderPath('Desktop');"));
  assert.ok(cmd.includes("$link = Join-Path $desktop 'SPIRALMESH.lnk';"));
  assert.ok(cmd.includes('$shortcut.TargetPath = $target; $shortcut.WorkingDirectory = $here'));
  // Every refusal ends the script with exit code 1, before anything is saved.
  const save = cmd.indexOf('$shortcut.Save();');
  for (const start of ['if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {', 'if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {',
    'if (Test-Path -LiteralPath $link) {', 'catch {', 'if ($shortcut.TargetPath -ne $target) {']) {
    const at = cmd.indexOf(start);
    assert.ok(at > 0 && at < save, start + ' comes before the shortcut is saved');
    assert.ok(block(start).endsWith('; exit 1 }'), start + ' ends with exit 1');
  }
  assert.ok(cmd.indexOf('if (Test-Path -LiteralPath $link) {') < cmd.indexOf('CreateShortcut'), 'an existing shortcut is checked first');
  assert.ok(cmd.includes("$node = Join-Path (Join-Path (Join-Path $here 'runtime') 'win-x64') 'node.exe';"));
  assert.equal(cmd.split('.Save()').length - 1, 1, 'one file is written');
  // cmd reports a failed run and ends with exit code 1; a good run ends with 0.
  const failed = lines.indexOf('if errorlevel 1 (');
  assert.ok(failed > lines.indexOf(psLine[0]), 'the exit code is read after PowerShell');
  assert.deepEqual(lines.slice(failed + 1, failed + 5), ['  echo The shortcut was not made.', '  pause', '  exit /b 1', ')']);
  assert.deepEqual(lines.slice(-3), ['pause', 'exit /b 0', '']);
});

test('make-shortcut.cmd needs no administrator rights, uses no network and removes nothing', () => {
  for (const word of [/https?:/i, /Invoke-WebRequest|Invoke-RestMethod|\biwr\b|\birm\b/i, /curl|wget|bitsadmin|Start-BitsTransfer|Net\.WebClient/i,
    /RunAs/i, /ExecutionPolicy/i, /\breg(?:\.exe)?\s+add\b|Set-ItemProperty|HKLM|HKCU/i, /Remove-Item|\bdel\b|\berase\b|\brd\b|\brmdir\b/i])
    assert.doesNotMatch(text, word);
});
