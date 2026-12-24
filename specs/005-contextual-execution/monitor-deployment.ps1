$ErrorActionPreference = 'Stop'
$repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$baseline = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'deployment-baseline.json') -Raw | ConvertFrom-Json
$initial = (docker inspect cuc-suc-bot | ConvertFrom-Json)[0]
if ($LASTEXITCODE -ne 0) { throw 'Container inspection failed' }
$start = [DateTimeOffset]::UtcNow
$until = $start.AddSeconds(120)
Write-Output "Monitoring container events until $($until.ToString('o'))"
$eventLines = @(docker events --filter 'container=cuc-suc-bot' --since $start.ToUnixTimeSeconds() --until $until.ToUnixTimeSeconds() --format '{{json .}}')
if ($LASTEXITCODE -ne 0) { throw 'Docker event monitoring failed' }
$events = @($eventLines | ForEach-Object { $_ | ConvertFrom-Json })
$current = (docker inspect cuc-suc-bot | ConvertFrom-Json)[0]
$heartbeat = Get-Content -LiteralPath (Join-Path $repo 'workspace/.bot/heartbeat.json') -Raw | ConvertFrom-Json
$groupRoot = Join-Path $repo 'workspace/.bot/groups/m1005900104310'
$hashes = @(Get-ChildItem -LiteralPath $groupRoot -File -Recurse | ForEach-Object { [pscustomobject]@{ path = [System.IO.Path]::GetRelativePath($groupRoot, $_.FullName); sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash } })
$before = @($baseline.disabledGroupFiles | ForEach-Object { "$($_.path)|$($_.sha256)" })
$after = @($hashes | ForEach-Object { "$($_.path)|$($_.sha256)" })
$differences = @(Compare-Object -ReferenceObject $before -DifferenceObject $after)
$logs = @(docker logs --since $current.State.StartedAt cuc-suc-bot 2>&1 | ForEach-Object { $_.ToString() })
$critical = @($logs | Where-Object { $_ -match '(?i)fatal|uncaught|unhandled|EADDRINUSE|SQLITE_BUSY|SQLITE_ERROR' })
$adverse = @($events | Where-Object { $_.Action -in @('die', 'kill', 'oom', 'restart', 'health_status: unhealthy') })
$policy = @($current.Config.Env | Where-Object { $_ -match '^(AI_CLI_PROVIDER|OPENAI_CHAT_MODEL|DISABLED_GROUP_IDS)=' })
$heartbeatTimestamp = if ($heartbeat.updatedAt -is [DateTime]) { [DateTimeOffset]::new($heartbeat.updatedAt) } else { [DateTimeOffset]::Parse($heartbeat.updatedAt) }
$heartbeatAge = [Math]::Round(([DateTimeOffset]::UtcNow - $heartbeatTimestamp).TotalSeconds, 1)
$passed = $current.State.Health.Status -eq 'healthy' -and $current.RestartCount -eq $initial.RestartCount -and $adverse.Count -eq 0 -and $critical.Count -eq 0 -and $differences.Count -eq 0 -and $heartbeatAge -lt 90 -and $heartbeat.mtprotoOk -and ($policy -contains 'DISABLED_GROUP_IDS=-1005900104310')
$report = [ordered]@{
  monitoringStartedAt = $start.ToString('o'); monitoringEndedAt = [DateTimeOffset]::UtcNow.ToString('o')
  containerStartedAt = $current.State.StartedAt; image = $current.Image; health = $current.State.Health.Status
  restartCount = $current.RestartCount; adverseEventCount = $adverse.Count; criticalLogCount = $critical.Count
  warningLineCount = @($logs | Where-Object { $_ -match '(?i)warn|failed|error|timeout' }).Count
  heartbeat = $heartbeat; heartbeatAgeSeconds = $heartbeatAge; policy = $policy
  disabledGroupFileCount = $hashes.Count; disabledGroupChangedFiles = $differences; passed = $passed
  note = 'Bounded event monitoring in this session only. No recurring automation or Telegram probe messages.'
}
$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'deployment-monitor.json') -Encoding utf8
$report | ConvertTo-Json -Depth 8
if (-not $passed) { exit 1 }
