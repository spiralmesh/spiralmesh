@echo off
rem Makes one desktop shortcut, named SPIRALMESH, that starts SPIRALMESH from this folder. Run it once, from the folder
rem you unpacked. It needs no administrator rights and uses no network. It writes only that one shortcut file, and it
rem leaves an existing shortcut with the same name as it is. The folder path reaches PowerShell only through an
rem environment variable, never inside the command text. Any error stops it before the shortcut is saved.
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%~dp0runtime\win-x64\node.exe" exit /b 1
"%~dp0runtime\win-x64\node.exe" "%~dp0bin\check-install.mjs"
if errorlevel 1 (
  echo Could not verify this copy. Read START_HERE.md before making a shortcut.
  pause
  exit /b 1
)
set "SPIRALMESH_HERE=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference = 'Stop'; $here = $env:SPIRALMESH_HERE; $target = Join-Path $here 'spiralmesh.cmd'; if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { Write-Output 'spiralmesh.cmd is not in this folder. Run this from the folder you unpacked.'; exit 1 }; $node = Join-Path (Join-Path (Join-Path $here 'runtime') 'win-x64') 'node.exe'; if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { Write-Output 'The Node.js runtime is missing from this folder. Download the SPIRALMESH Windows ZIP from the Releases page, not the Code button, and unpack all of it.'; exit 1 }; $desktop = [Environment]::GetFolderPath('Desktop'); $link = Join-Path $desktop 'SPIRALMESH.lnk'; if (Test-Path -LiteralPath $link) { Write-Output 'A shortcut named SPIRALMESH is already on your desktop. It was left as it is. Rename or delete it, then run this again.'; exit 1 }; $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link); try { $shortcut.TargetPath = $target; $shortcut.WorkingDirectory = $here } catch { Write-Output 'Windows cannot make a shortcut to this folder because of a letter in its path. Move the folder to a path in plain letters, or start spiralmesh.cmd in it directly.'; exit 1 }; if ($shortcut.TargetPath -ne $target) { Write-Output 'Windows cannot make a shortcut to this folder because of a letter in its path. Move the folder to a path in plain letters, or start spiralmesh.cmd in it directly.'; exit 1 }; $shortcut.Description = 'Start SPIRALMESH'; $shortcut.Save(); Write-Output 'Made the SPIRALMESH shortcut on your desktop. Start SPIRALMESH from it.'"
if errorlevel 1 (
  echo The shortcut was not made.
  pause
  exit /b 1
)
pause
exit /b 0
