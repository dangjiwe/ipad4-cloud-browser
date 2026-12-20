@echo off
chcp 65001 >nul
title Cai dat 1 cham - iPad 4 Cloud Chrome Hybrid
cd /d "%~dp0"

echo ========================================================
echo   TRINH CAI DAT 1 CHAM: IPAD 4 CLOUD CHROME HYBRID
echo ========================================================

echo Kiem tra mo cong 3000 tren Tuong lua Windows (cho mang Wi-Fi Public/Private)...
netsh advfirewall firewall show rule name="iPad4 Cloud Browser Setup 3000" >nul 2>&1
if errorlevel 1 (
  echo Dang xin quyen mo cong 3000 trong Windows Firewall - vui long bam YES neu bang UAC hien len...
  powershell -NoProfile -Command "Start-Process netsh -ArgumentList 'advfirewall firewall add rule name=\"iPad4 Cloud Browser Setup 3000\" dir=in action=allow protocol=TCP localport=3000 profile=any' -Verb RunAs -Wait"
)

if not exist "node_modules" (
  echo Dang cai dat thu vien can thiet...
  call npm install --no-audit --no-fund
)

start "" "http://localhost:3000/setup"
node src/index.js --setup
pause
