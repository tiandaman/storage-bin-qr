# Restores Storage bins from a backup zip made by backup.ps1.
#
#   Restore the live app:   .\restore.ps1 -Backup <path to storage-bins-....zip>
#   Check a backup only:    .\restore.ps1 -Backup <zip> -Check
#
# A live restore first backs up the current data, so it can be undone with the newest backup.
# Everyone signs in again afterwards. Run setup-email.mjs again if email reset was set up.
param(
  [Parameter(Mandatory)] [string]$Backup,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$dataHome = Join-Path $env:LOCALAPPDATA 'StorageBins'
$bin = 'C:\Program Files\PostgreSQL\17\bin'
$secret = Join-Path $dataHome 'postgres-superuser.secret'
$work = Join-Path $dataHome "restore-work\$(Get-Date -Format 'yyyyMMdd_HHmmss')"
$database = if ($Check) { 'storagebins_restore_check' } else { 'storagebins' }
$photosTarget = if ($Check) { Join-Path $work 'photos-check' } else { Join-Path $dataHome 'photos' }
$counts = "select (select count(*) from boxes where deleted_at is null) || ' boxes, ' || (select count(*) from items where deleted_at is null) || ' items, ' || (select count(*) from photos where deleted_at is null) || ' photos, ' || (select count(*) from users) || ' accounts'"

if (-not (Test-Path $Backup)) { throw "Backup not found: $Backup" }
if (-not (Test-Path $secret)) { throw 'PostgreSQL is not set up on this PC yet. Install it and run deploy.ps1 first.' }
New-Item -ItemType Directory -Force $work | Out-Null
$env:PGPASSWORD = (Get-Content -Raw $secret).Trim()
function Invoke-Sql([string]$db, [string]$sql) {
  $out = & "$bin\psql.exe" -h 127.0.0.1 -U postgres -d $db -v ON_ERROR_STOP=1 -Atc $sql
  if ($LASTEXITCODE) { throw "Database command failed: $sql" }
  $out
}

try {
  & "$env:SystemRoot\System32\tar.exe" -x -f $Backup -C $work
  if ($LASTEXITCODE -or -not (Test-Path (Join-Path $work 'database.dump'))) { throw 'That file is not a Storage bins backup.' }

  if ($Check) {
    Invoke-Sql postgres "drop database if exists $database" | Out-Null
    Invoke-Sql postgres "create database $database owner storagebins" | Out-Null
  } else {
    Write-Host 'Backing up the current data first...'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup.ps1')
    if ($LASTEXITCODE) { throw 'The safety backup failed, so nothing was restored.' }
    Write-Host "Current data before restore: $(Invoke-Sql storagebins $counts)"
    Stop-ScheduledTask -TaskName StorageBinsServer -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  }

  # Objects are recreated as the app's own login so the app can use them.
  & "$bin\pg_restore.exe" -h 127.0.0.1 -U postgres -d $database --clean --if-exists --no-owner --role=storagebins --exit-on-error (Join-Path $work 'database.dump')
  if ($LASTEXITCODE) { throw 'Restoring the database failed.' }

  $photos = Join-Path $work 'photos'
  if (Test-Path $photos) {
    robocopy $photos $photosTarget /MIR /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Restoring photos failed.' }
    $global:LASTEXITCODE = 0
  }

  $restored = Invoke-Sql $database $counts
  $photoFiles = @(Get-ChildItem $photosTarget -File -ErrorAction SilentlyContinue).Count
  Write-Host "Restored: $restored, $photoFiles photo files."

  $settingsFile = Join-Path $work 'settings.json'
  if (-not $Check -and (Test-Path $settingsFile)) {
    $settings = Get-Content -Raw $settingsFile | ConvertFrom-Json
    if ($settings.emailUser) { Write-Host "Email reset used $($settings.emailUser). Run setup-email.mjs to connect it again." }
  }
} finally {
  if ($Check) { & "$bin\psql.exe" -h 127.0.0.1 -U postgres -d postgres -Atc "drop database if exists $database" | Out-Null }
  if (-not $Check) { Start-ScheduledTask -TaskName StorageBinsServer -ErrorAction SilentlyContinue }
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
