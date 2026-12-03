# Backs up the database, photos and settings to OneDrive, keeping the newest 14 backups.
# Sign-in sessions, reset links and passwords are left out on purpose; restore.ps1 recreates them.
$ErrorActionPreference = 'Stop'
$keep = 14
$dataHome = Join-Path $env:LOCALAPPDATA 'StorageBins'
$log = Join-Path $dataHome 'backup.log'
$binDir = 'C:\Program Files\PostgreSQL\17\bin'
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$work = Join-Path $dataHome "backup-work\$stamp"

function Write-BackupLog([string]$message) {
  Add-Content -Path $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message"
}

try {
  # Before login the OneDrive variable may be missing, so fall back to OneDrive's own setting.
  $oneDrive = $env:OneDrive
  if (-not $oneDrive) {
    $oneDrive = (Get-ItemProperty 'HKCU:\Software\Microsoft\OneDrive\Accounts\Personal' -Name UserFolder -ErrorAction SilentlyContinue).UserFolder
  }
  if (-not $oneDrive -or -not (Test-Path $oneDrive)) { throw 'OneDrive folder not found' }
  $target = Join-Path $oneDrive 'Documents\Storage-QR\Backups'
  New-Item -ItemType Directory -Force $target, $work | Out-Null

  $config = Get-Content -Raw (Join-Path $dataHome 'config.json') | ConvertFrom-Json
  $db = [Uri]$config.databaseUrl
  $user, $password = $db.UserInfo -split ':', 2
  $env:PGPASSWORD = [Uri]::UnescapeDataString($password)

  $dump = Join-Path $work 'database.dump'
  & "$binDir\pg_dump.exe" -h $db.Host -p $db.Port -U $user -d storagebins -Fc --no-owner `
    --exclude-table-data=sessions --exclude-table-data=reset_tokens -f $dump
  if ($LASTEXITCODE) { throw "pg_dump failed ($LASTEXITCODE)" }
  & "$binDir\pg_restore.exe" --list $dump | Out-Null
  if ($LASTEXITCODE) { throw "The database dump is unreadable ($LASTEXITCODE)" }

  $photos = Join-Path $work 'photos'
  robocopy (Join-Path $dataHome 'photos') $photos /E /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying photos failed ($LASTEXITCODE)" }
  $global:LASTEXITCODE = 0

  # Settings without the database password or the Gmail App Password.
  $settings = [ordered]@{
    publicUrl = $config.publicUrl
    port = $config.port
    emailFrom = if ($config.smtp) { $config.smtp.from } else { $null }
    emailUser = if ($config.smtp) { $config.smtp.transport.auth.user } else { $null }
  }
  $settings | ConvertTo-Json | Set-Content -Path (Join-Path $work 'settings.json') -Encoding utf8

  $name = "storage-bins-$stamp.zip"
  $zip = Join-Path $dataHome "backup-work\$name"
  & "$env:SystemRoot\System32\tar.exe" -a -c -f $zip -C $work database.dump photos settings.json
  if ($LASTEXITCODE) { throw "Creating the zip failed ($LASTEXITCODE)" }

  $partial = Join-Path $target "$name.partial"
  Copy-Item $zip $partial -Force
  if ((Get-Item $partial).Length -ne (Get-Item $zip).Length) { throw 'The OneDrive copy is incomplete' }
  Move-Item $partial (Join-Path $target $name)
  $size = [math]::Round((Get-Item (Join-Path $target $name)).Length / 1KB)
  Remove-Item $zip -Force

  # Old backups are removed only after a new one succeeds.
  Get-ChildItem $target -File |
    Where-Object { $_.Name -match '^storage-bins-\d{4}-\d{2}-\d{2}_\d{6}\.zip$' } |
    Sort-Object Name -Descending | Select-Object -Skip $keep | Remove-Item -Force

  Write-BackupLog "OK $name ${size}KB"
} catch {
  Write-BackupLog "FAILED $($_.Exception.Message)"
  exit 1
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
