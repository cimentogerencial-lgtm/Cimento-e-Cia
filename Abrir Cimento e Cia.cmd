@echo off
setlocal

where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js para abrir o sistema localmente.
  pause
  exit /b 1
)

node.exe "%~dp0scripts\servidor-local.cjs" --abrir
if errorlevel 1 pause
