@echo off
setlocal
cd /d "%~dp0"

if not exist "%~dp0.env" (
  if not exist "%~dp0.env.example" (
    echo ERROR: .env.example is missing.
    echo Please extract the entire DinoWorld ZIP package first.
    pause
    exit /b 1
  )
  copy /Y "%~dp0.env.example" "%~dp0.env" >nul
  if errorlevel 1 (
    echo ERROR: Could not create .env in this folder.
    echo Move the extracted DinoWorld folder to your Desktop or Documents and try again.
    pause
    exit /b 1
  )
)

if not exist "%~dp0.env" (
  echo ERROR: .env could not be created.
  pause
  exit /b 1
)

echo Opening %~dp0.env in Notepad...
notepad.exe "%~dp0.env"
