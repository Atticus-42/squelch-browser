@echo off
rem Installs Squelch Browser for the current Windows user (no administrator rights needed).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Fox.ps1" %*
if errorlevel 1 pause
