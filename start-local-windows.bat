@echo off
chcp 65001 >nul
title Chay Cuc Bo 0ms LAN - iPad 4 Cloud Chrome Hybrid
cd /d "%~dp0"

echo ========================================================
echo   CHAY TRUC TIEP TREN WINDOWS (CHE DO MANG NOI BO 0ms)
echo ========================================================

if not exist "node_modules" (
  echo Dang cai dat thu vien...
  call npm install --no-audit --no-fund
)

if not exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
  if not exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    echo Dang tai nhan trinh duyet Chromium...
    call npx playwright install chromium
  )
)

if "%APP_PASSWORD%"=="" (
  set /p APP_PASSWORD="Nhap mat khau truy cap cho iPad 4 (mac dinh: ipad4-1234): "
)
if "%APP_PASSWORD%"=="" set APP_PASSWORD=ipad4-1234

node src/index.js
pause
