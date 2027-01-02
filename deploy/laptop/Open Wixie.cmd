@echo off
setlocal
title Wixie
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.local\bin;%ProgramFiles%\Git\cmd;%LocalAppData%\Programs\Git\cmd;%PATH%"
where git.exe >nul 2>&1 || goto setup
where claude.exe >nul 2>&1 || goto setup
"runtime\python.exe" "app\launch.py" %1
if errorlevel 1 pause
exit /b
:setup
echo Wixie needs Git and Claude Code. See START HERE.txt for manual setup.
choice /M "Install missing apps with Windows Package Manager"
if errorlevel 2 exit /b
where git.exe >nul 2>&1 || winget install --id Git.Git --exact --source winget
where claude.exe >nul 2>&1 || winget install --id Anthropic.ClaudeCode --exact --source winget
echo After installation, close this window and double-click Open Wixie again.
pause
