<#
.SYNOPSIS
  Supervised Windows launcher for Cục Súc Local Telegram Bot (PowerShell 5.1 compatible).
.DESCRIPTION
  - Builds dist/ if missing, then launches `node dist/index.js` under supervision.
  - Exponential crash backoff: 3s -> 10s -> 30s (resets to 3s after 5m healthy uptime).
  - Monitors `workspace\.bot\heartbeat.json` every 60s; restarts bot if heartbeat stalls > 180s
    (after an initial 120s startup grace period).
  - Writes daily rotating logs to `workspace\.bot\logs\bot-YYYY-MM-DD.log` with 7-day retention.
#>
[CmdletBinding()]
param(
  [int]$HeartbeatStallSeconds = 180,
  [int]$StartupGraceSeconds = 120,
  [int]$LogRetentionDays = 7
)

$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$RepoRoot = Split-Path -Parent $PSScriptRoot
$WorkspaceDir = Join-Path $RepoRoot "workspace"
$BotDataDir = Join-Path $WorkspaceDir ".bot"
$HeartbeatPath = Join-Path $BotDataDir "heartbeat.json"
$LogsDir = Join-Path $BotDataDir "logs"
$DistEntry = Join-Path $RepoRoot "dist\index.js"

if (-not (Test-Path $LogsDir)) {
  New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
}

function Get-DailyLogPath {
  $today = Get-Date -Format "yyyy-MM-dd"
  return Join-Path $LogsDir "bot-$today.log"
}

function Write-SupervisorLog {
  param([string]$Message)
  $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  $line = "[$stamp] [Supervisor] $Message"
  Write-Host $line
  Add-Content -Path (Get-DailyLogPath) -Value $line -Encoding UTF8
}

function Invoke-PruneOldLogs {
  $cutoff = (Get-Date).AddDays(-$LogRetentionDays)
  Get-ChildItem -Path $LogsDir -Filter "bot-*.log" -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.LastWriteTime -lt $cutoff) {
      Remove-Item -Path $_.FullName -Force -ErrorAction SilentlyContinue
    }
  }
}

function Stop-ChildTree {
  param([int]$TargetPid)
  if ($TargetPid -le 0) { return }
  try {
    & taskkill /PID $TargetPid /T /F 2>&1 | Out-Null
  } catch {
    # Ignore already exited process
  }
}

$BackoffSchedule = @(3, 10, 30)
$ConsecutiveCrashes = 0

Write-SupervisorLog "Starting supervised runner in $RepoRoot"

if (-not (Test-Path $DistEntry)) {
  Write-SupervisorLog "dist\index.js not found — running npm run build..."
  Push-Location $RepoRoot
  try {
    & npm run build
  } finally {
    Pop-Location
  }
}

while ($true) {
  Invoke-PruneOldLogs
  $startedAt = Get-Date
  $logFile = Get-DailyLogPath
  Write-SupervisorLog "Launching node dist\index.js (log: $logFile)"

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "node"
  $psi.Arguments = "`"$DistEntry`""
  $psi.WorkingDirectory = $RepoRoot
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi

  $outHandler = [System.Diagnostics.DataReceivedEventHandler]{
    param($sender, $eventArgs)
    if ($eventArgs.Data) {
      $line = "[$(Get-Date -Format 'HH:mm:ss')] $($eventArgs.Data)"
      Add-Content -Path (Get-DailyLogPath) -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    }
  }
  $errHandler = [System.Diagnostics.DataReceivedEventHandler]{
    param($sender, $eventArgs)
    if ($eventArgs.Data) {
      $line = "[$(Get-Date -Format 'HH:mm:ss')] [STDERR] $($eventArgs.Data)"
      Add-Content -Path (Get-DailyLogPath) -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    }
  }

  $proc.add_OutputDataReceived($outHandler)
  $proc.add_ErrorDataReceived($errHandler)

  $started = $proc.Start()
  if (-not $started) {
    Write-SupervisorLog "Failed to start node process."
  } else {
    $proc.BeginOutputReadLine()
    $proc.BeginErrorReadLine()
    Write-SupervisorLog "Bot started with PID=$($proc.Id)"

    $stalledRestart = $false
    while (-not $proc.HasExited) {
      Start-Sleep -Seconds 15
      $elapsedSec = ((Get-Date) - $startedAt).TotalSeconds
      if ($elapsedSec -ge $StartupGraceSeconds -and (Test-Path $HeartbeatPath)) {
        try {
          $raw = Get-Content -Path $HeartbeatPath -Raw -Encoding UTF8
          $hb = $raw | ConvertFrom-Json
          if ($hb -and $hb.updatedAt) {
            $hbTime = [DateTime]::Parse($hb.updatedAt).ToUniversalTime()
            $ageSec = ([DateTime]::UtcNow - $hbTime).TotalSeconds
            if ($ageSec -gt $HeartbeatStallSeconds) {
              Write-SupervisorLog "Heartbeat stalled for $([math]::Round($ageSec))s (> ${HeartbeatStallSeconds}s). Restarting PID=$($proc.Id)..."
              Stop-ChildTree -TargetPid $proc.Id
              $stalledRestart = $true
              break
            }
          }
        } catch {
          # Ignore transient JSON read race during atomic rename
        }
      }
    }

    $proc.WaitForExit(5000) | Out-Null
    $uptimeSec = ((Get-Date) - $startedAt).TotalSeconds
    $exitCode = if ($proc.HasExited) { $proc.ExitCode } else { -1 }
    Write-SupervisorLog "Bot process exited (exitCode=$exitCode, uptime=$([math]::Round($uptimeSec))s, stalled=$stalledRestart)"

    if ($uptimeSec -ge 300 -and -not $stalledRestart) {
      $ConsecutiveCrashes = 0
    } else {
      $ConsecutiveCrashes += 1
    }
  }

  $backoffIdx = [math]::Min($ConsecutiveCrashes - 1, $BackoffSchedule.Length - 1)
  if ($backoffIdx -lt 0) { $backoffIdx = 0 }
  $waitSec = $BackoffSchedule[$backoffIdx]
  Write-SupervisorLog "Restarting in ${waitSec}s (consecutive restarts: $ConsecutiveCrashes)..."
  Start-Sleep -Seconds $waitSec
}
