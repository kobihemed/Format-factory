@echo off
chcp 65001 >nul
title Format Factory Web — Local Download Helper
echo ============================================================
echo   Format Factory Web — Local YouTube / URL Download Helper
echo ============================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python 3 is not installed or not in PATH.
    echo Please install Python 3 from https://www.python.org/downloads/
    pause
    exit /b 1
)

python -m yt_dlp --version >nul 2>nul
if errorlevel 1 (
    echo Installing yt-dlp...
    python -m pip install --user -U yt-dlp
    if errorlevel 1 (
        echo [ERROR] Failed to install yt-dlp.
        pause
        exit /b 1
    )
)

echo Starting local helper on http://127.0.0.1:8787 ...
echo Keep this window open while using the URL Downloader tab.
echo.
python "%~dp0ff_companion.py"
pause
