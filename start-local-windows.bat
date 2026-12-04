@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo DinoWorld Portal - Local Development
echo ============================================
echo.

REM Create the local environment file before checking Node.js.
if not exist ".env" (
  if exist ".env.example" (
    copy /Y ".env.example" ".env" >nul
    if errorlevel 1 (
      echo Could not create .env from .env.example.
      echo Check that this folder is writable.
      pause
      exit /b 1
    )
    echo Created .env from .env.example.
  ) else (
    echo .env.example was not found in this folder.
    echo Make sure you extracted the complete DinoWorld ZIP package.
    pause
    exit /b 1
  )
  echo Opening .env in Notepad. Fill in the required values, save, and close Notepad.
  start "DinoWorld environment settings" /wait notepad.exe "%CD%\.env"
  echo.
  echo Configuration window closed. Run this file again to start DinoWorld.
  pause
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Install Node.js 22 or newer from https://nodejs.org/en/download/.
  echo Then close and reopen this window and run this file again.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo Dependency installation failed. Copy the error text and ask for help.
    pause
    exit /b 1
  )
)

echo Starting DinoWorld at http://localhost:3000 ...
call npm start
pause
