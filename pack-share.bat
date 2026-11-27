@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Pack for sharing

echo.
echo   ============================================
echo     Pack this project into a zip for sharing
echo   ============================================
echo   Output: christmastree-share.zip
echo   Personal photos in the root folder are skipped.
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [!] Node.js is required to pack. https://nodejs.org
  echo.
  pause
  exit /b
)

node tools\pack-share.mjs
if errorlevel 1 (
  echo.
  echo   [!] Pack failed. See the error above.
  echo.
  pause
  exit /b
)

echo   Send the zip to your friend.
echo   They unzip it and run start.bat - NOT index.html.
echo.
pause
