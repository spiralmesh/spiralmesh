@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_COMPILE_CACHE="
set "NODE_EXTRA_CA_CERTS="
set "NODE_REDIRECT_WARNINGS="
set "NODE_V8_COVERAGE="
set "SPIRALMESH_REVIEWER_QUALIFICATION_DIR="
set "SPIRALMESH_REVIEWER_QUALIFICATION_FREEZE_SHA256="
if not "%~2"=="" goto usage
if /i "%~1"=="verify" goto verify
if not "%~1"=="" goto usage
if not exist "runtime\win-x64\node.exe" goto missing
"runtime\win-x64\node.exe" "bin\check-install.mjs"
if errorlevel 1 goto damaged
title SPIRALMESH - keep this window open
"runtime\win-x64\node.exe" "bin\spiralmesh.mjs" --workspace --beta1 --open-browser
if errorlevel 1 goto failed
exit /b 0
:verify
if not exist "runtime\win-x64\node.exe" exit /b 1
"runtime\win-x64\node.exe" "bin\check-install.mjs"
exit /b %errorlevel%
:usage
echo Double-click spiralmesh.cmd to start, or run spiralmesh.cmd verify to check the files.
exit /b 2
:missing
echo The Windows runtime is missing. Extract the entire Windows ZIP into a new folder.
pause
exit /b 1
:damaged
echo This copy could not be verified. Keep your workspace. See START_HERE.md for recovery.
pause
exit /b 1
:failed
echo Could not start or close cleanly. Check for an open SPIRALMESH window and read START_HERE.md.
pause
exit /b 1
