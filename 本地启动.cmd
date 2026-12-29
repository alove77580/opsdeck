@echo off
set "AUTOSHIP_SCRIPT_ROOT=%~dp0scripts"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:AUTOSHIP_SCRIPT_ROOT 'Start-Local.ps1'), [Text.Encoding]::UTF8)))"
pause
