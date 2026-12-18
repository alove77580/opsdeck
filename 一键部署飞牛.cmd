@echo off
set "AUTOSHIP_SCRIPT_ROOT=%~dp0scripts"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:AUTOSHIP_SCRIPT_ROOT 'Deploy-FnOS.ps1'), [Text.Encoding]::UTF8))) -Interactive"
set "AUTOSHIP_DEPLOY_EXIT=%ERRORLEVEL%"
if not "%AUTOSHIP_DEPLOY_EXIT%"=="0" pause
exit /b %AUTOSHIP_DEPLOY_EXIT%
