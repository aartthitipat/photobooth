@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install from https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo Installing packages...
  call npm install --omit=dev || (pause & exit /b 1)
)
node serve.js
pause
