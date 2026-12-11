@echo off
chcp 65001 >nul
cd /d "%~dp0"
title ATMOS-CMD // AI Meteoroloji Komuta Merkezi

where python >nul 2>&1
if %errorlevel%==0 (
  set PYCMD=python
) else (
  where py >nul 2>&1
  if %errorlevel%==0 (
    set PYCMD=py -3
  ) else (
    echo Python bulunamadi, index.html dogrudan aciliyor...
    start "" "%~dp0index.html"
    exit /b 0
  )
)

echo ATMOS-CMD Yerel Sunucu Baslatiliyor: http://127.0.0.1:8766/
echo Bu pencere acik kaldigi surece uygulama tarayicide calisir.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:8766/"
%PYCMD% -m http.server 8766 --bind 127.0.0.1
pause
