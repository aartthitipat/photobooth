@echo off
cd /d "%~dp0"
if not exist node_modules\@mediapipe\tasks-vision (
  echo Installing packages...
  call npm install --omit=dev
)
node server\index.js
pause
