@echo off
chcp 65001 >nul
title MOSS-Live - 设置 API Key
setlocal

echo ============================================
echo   MOSS-Live API Key 设置
echo ============================================
echo.
echo 说明：
echo   - Key 会保存到【当前用户的系统环境变量】MOSS_API_KEY
echo   - 不会写入任何项目文件，也不会随代码分发
echo   - 如要更换，重新运行本脚本即可
echo.

set /p KEY=请粘贴你的 MOSS API Key (sk-...): 

if "%KEY%"=="" (
    echo.
    echo [取消] 未输入内容。
    pause
    exit /b 1
)

echo.
echo 正在写入用户环境变量...
setx MOSS_API_KEY "%KEY%" >nul 2>&1

if %ERRORLEVEL% NEQ 0 (
    echo [失败] 写入环境变量失败。
    pause
    exit /b 1
)

echo [成功] 已保存。
echo.
echo 注意：环境变量对【新启动的进程】生效，
echo       本窗口后续启动的启动器会自动读取。
echo.
pause
