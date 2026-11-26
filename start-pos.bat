@echo off
title POS FnB
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js belum terpasang. Jalankan install.bat terlebih dahulu.
  pause
  exit /b 1
)
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node --no-warnings --env-file-if-exists=.env server.js
pause
