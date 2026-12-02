@echo off
setlocal
set "SCRIPT=%~dp0opencode-unlimited.ps1"
set "NODECLI=%~dp0opencode-unlimited"

if /i "%~1"=="warp" goto nodecli
if /i "%~1"=="watch" goto nodecli
goto legacy

:nodecli
where node >nul 2>nul
if errorlevel 1 goto legacy
node "%NODECLI%" %*
exit /b %ERRORLEVEL%

:legacy
where pwsh >nul 2>nul
if %ERRORLEVEL%==0 (
    pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
    exit /b %ERRORLEVEL%
)

powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
exit /b %ERRORLEVEL%
