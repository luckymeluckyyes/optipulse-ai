@echo off
title OptiPulse AI — Launching Desktop App...
cd /d "%~dp0"

:: Check if port 4000 is already listening; if not, start backend server
netstat -ano | findstr ":4000 " | findstr "LISTENING" >nul
if %errorlevel% neq 0 (
  start "OptiPulse Server" /min cmd /c "node server/index.js"
  timeout /t 2 /nobreak >nul
)

:: Open as standalone desktop app window (Edge or Chrome app mode)
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=http://localhost:4000
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=http://localhost:4000
) else (
  start "" "http://localhost:4000"
)
