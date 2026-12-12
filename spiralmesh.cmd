@echo off
setlocal
cd /d "%~dp0"
if /i "%~1"=="verify" goto verify
if /i "%~1"=="connect" goto connect
if not "%~1"=="" goto usage
"runtime\win-x64\node.exe" "bin\spiralmesh.mjs" --workspace --beta1 --open-browser
exit /b %errorlevel%
:verify
"runtime\win-x64\node.exe" "verify.mjs" %2 %3 %4 %5
exit /b %errorlevel%
:connect
set "client="
if /i "%~2"=="codex" set "client=codex"
if /i "%~2"=="claude" set "client=claude"
if not defined client goto usage
if not "%~4"=="" goto usage
if "%~3"=="" goto connectline
if not "%~3"=="--apply" goto usage
"runtime\win-x64\node.exe" "bin\terminal-setup.mjs" --client %client% --scope workspace --apply
exit /b %errorlevel%
:connectline
"runtime\win-x64\node.exe" "bin\terminal-setup.mjs" --client %client% --scope user
exit /b %errorlevel%
:usage
echo Use spiralmesh.cmd to start, spiralmesh.cmd verify to check, or spiralmesh.cmd connect codex (or connect claude) to print the line that adds SPIRALMESH to that app. Add --apply to prepare its SPIRALMESH Workbench folder instead. Connect AIs in the app shows the same.
exit /b 2
