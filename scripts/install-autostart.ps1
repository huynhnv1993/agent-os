<#
.SYNOPSIS
  Opt-in Windows Task Scheduler installer for Cục Súc Local Telegram Bot.
.DESCRIPTION
  Registers (or unregisters) a user-level logon task `CucSucLocalBot` that runs
  `scripts\run-supervised.ps1` hidden at user logon without requiring Administrator privileges.
  Run manually when you want Windows auto-start:
    powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
  To remove:
    powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [switch]$Uninstall,
  [string]$TaskName = "CucSucLocalBot"
)

$ErrorActionPreference = "Stop"

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task '$TaskName'."
  } else {
    Write-Host "Scheduled task '$TaskName' does not exist."
  }
  exit 0
}

$SupervisorScript = Join-Path $PSScriptRoot "run-supervised.ps1"
if (-not (Test-Path $SupervisorScript)) {
  throw "Supervisor script not found at $SupervisorScript"
}

$Action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$SupervisorScript`""

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Supervised local Telegram AI Agent Bot (Cuc Suc)" `
  -Force | Out-Null

Write-Host "Installed Windows Task Scheduler job '$TaskName' (AtLogOn for $env:USERNAME)."
Write-Host "Start immediately with: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Uninstall anytime with: powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Uninstall"
