@echo off
rem Starts Case Discovery. Uses Node from PATH, or the Node bundled with the Salesforce CLI.
cd /d "%~dp0"
if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo Created .env from .env.example - fill in SF_CLIENT_ID, then run start.cmd again.
  notepad ".env"
  exit /b 1
)
set "NODE=node"
where node >nul 2>nul || set "NODE=C:\Program Files\sf\client\bin\node.exe"
if not "%NODE%"=="node" if not exist "%NODE%" (
  echo Node.js 18+ is required. Install it from https://nodejs.org and try again.
  exit /b 1
)
start "" http://localhost:3000
"%NODE%" server.js
