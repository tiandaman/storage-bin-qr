# Sets up Windows to run Storage bins on its own. Run once, as administrator, after deploy.ps1:
#   Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File <path>\install-tasks.ps1'
#
# - StorageBinsServer: the app server, started at boot before anyone logs in.
# - StorageBinsBackup: nightly backup at 3 AM, also before login.
# - StorageBinsTray:   the status icon by the clock, started at login.
# The tasks run as the given user without storing their Windows password and without admin rights.
param([string]$User = "$env:USERDOMAIN\$env:USERNAME", [string]$DataHome = (Join-Path $env:LOCALAPPDATA 'StorageBins'))
$ErrorActionPreference = 'Stop'
$server = Join-Path $DataHome 'runtime\server'
$node = (Get-Command node).Source
$background = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'StorageBinsServer' -Force -Principal $background -Settings $settings `
  -Action (New-ScheduledTaskAction -Execute $node -Argument 'index.mjs' -WorkingDirectory $server) `
  -Trigger (New-ScheduledTaskTrigger -AtStartup) | Out-Null

$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15) -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$backup = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $server 'backup.ps1')`""
Register-ScheduledTask -TaskName 'StorageBinsBackup' -Force -Principal $background -Settings $settings `
  -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $backup) `
  -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) | Out-Null

# The tray icon is a tiny program built with the C# compiler that ships with Windows.
$trayDir = Join-Path $DataHome 'tray'
$tray = Join-Path $trayDir 'StorageBinsTray.exe'
New-Item -ItemType Directory -Force $trayDir | Out-Null
Stop-ScheduledTask -TaskName 'StorageBinsTray' -ErrorAction SilentlyContinue
Get-Process StorageBinsTray -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:winexe "/out:$tray" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.ServiceProcess.dll /r:System.Core.dll `
  (Join-Path $server 'tray\StorageBinsTray.cs') | Out-Null
if ($LASTEXITCODE) { throw 'Building the tray icon failed.' }
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'StorageBinsTray' -Force -Settings $settings `
  -Principal (New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited) `
  -Action (New-ScheduledTaskAction -Execute $tray -WorkingDirectory $trayDir) `
  -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $User) | Out-Null
Start-ScheduledTask -TaskName 'StorageBinsTray'

Write-Host 'Storage bins tasks are installed.'
