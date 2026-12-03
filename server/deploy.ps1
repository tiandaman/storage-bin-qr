# Builds the app into %LOCALAPPDATA%\StorageBins\runtime, outside OneDrive.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$runtime = Join-Path $env:LOCALAPPDATA 'StorageBins\runtime'

robocopy (Join-Path $repo 'app') (Join-Path $runtime 'app') /MIR /XD node_modules dist demo-dist /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copying the app failed ($LASTEXITCODE)" }
robocopy (Join-Path $repo 'server') (Join-Path $runtime 'server') /MIR /XD node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copying the server failed ($LASTEXITCODE)" }
$global:LASTEXITCODE = 0

Push-Location (Join-Path $runtime 'app')
try {
  npm ci --no-audit --no-fund
  if ($LASTEXITCODE) { throw 'Installing app packages failed' }
  npx tsc --noEmit
  if ($LASTEXITCODE) { throw 'Type check failed' }
  npx vite build
  if ($LASTEXITCODE) { throw 'App build failed' }
} finally { Pop-Location }

Push-Location (Join-Path $runtime 'server')
try {
  npm install --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE) { throw 'Installing server packages failed' }
  node setup.mjs
  if ($LASTEXITCODE) { throw 'Database setup failed' }
} finally { Pop-Location }
