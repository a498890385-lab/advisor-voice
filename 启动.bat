@echo off
setlocal enabledelayedexpansion

set "KEY="
set "AKEY="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('MOSS_API_KEY','User')"`) do (
    set "KEY=%%A"
)
for /f "usebackq delims=" %%A in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','User')"`) do (
    set "AKEY=%%A"
)

if "!KEY!"=="" (
    echo.
    echo [ERROR] MOSS API Key not found.
    echo Run setup-key.bat first.
    echo.
    pause
    exit /b 1
)

start "" wscript.exe "%~dp0launch.vbs" "!KEY!" "!AKEY!"
exit /b 0
