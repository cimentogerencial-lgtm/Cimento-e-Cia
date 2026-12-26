@echo off
setlocal

where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js para abrir o sistema localmente.
  pause
  exit /b 1
)

if not exist "%~dp0node_modules\express\package.json" (
  echo Execute npm ci na pasta do projeto antes de iniciar.
  pause
  exit /b 1
)
node.exe "%~dp0backend\server.mjs" --abrir
if errorlevel 1 pause
