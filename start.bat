@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Christmas Tree - 3D Particle Gesture Card

echo.
echo   ============================================
echo     Christmas Tree - 3D Particle Gesture Card
echo   ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [!] Node.js not found.
  echo   [!] Install it first: https://nodejs.org
  echo   [!] Or serve with: python -m http.server 8123
  echo.
  pause
  exit /b
)

echo   Serving on http://127.0.0.1:8123
echo   Browser opens in 2 seconds. Close this window to stop.
echo   ( Do NOT double-click index.html directly - it will not work. )
echo.

node server.mjs 8123 --open
echo.
echo   Server stopped.
pause
