@echo off
setlocal
pushd "%~dp0server" || exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Install Node.js 24 with npm from https://nodejs.org/ first.
  goto failed
)
if not exist "node_modules\.package-lock.json" (
  call npm.cmd ci --ignore-scripts
  if errorlevel 1 goto failed
)
node setup.mjs
if errorlevel 1 goto failed
echo Keep this window open. Press Ctrl+C to stop.
node --env-file=.env index.mjs
if errorlevel 1 goto failed
popd
exit /b 0
:failed
popd
pause
exit /b 1
