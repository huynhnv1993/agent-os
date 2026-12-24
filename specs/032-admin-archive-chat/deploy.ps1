$ErrorActionPreference = 'Stop'
$releaseDirectory = (Get-Content specs/032-admin-archive-chat/deployment-current.json | ConvertFrom-Json).directory
$release = Get-Content (Join-Path $releaseDirectory 'release.json') | ConvertFrom-Json
$before = (docker inspect cuc-suc-bot | ConvertFrom-Json)[0]
if ($before.Id -ne $release.oldContainerId -or $before.Image -ne $release.baseImage) { throw 'Deployment baseline changed' }
docker compose stop --timeout 180 bot
if ($LASTEXITCODE -ne 0) { throw 'Old container did not stop' }
$stopped = (docker inspect cuc-suc-bot | ConvertFrom-Json)[0]
if ($stopped.State.Running -or $stopped.Id -ne $before.Id) { throw 'Old container state changed' }
$workspacePath = (Resolve-Path workspace).Path
$workspaceMount = @($stopped.Mounts | Where-Object Destination -eq '/app/workspace')[0].Source
$runningIds = @(docker ps -q)
$running = if ($runningIds.Count) { @(docker inspect $runningIds | ConvertFrom-Json) } else { @() }
if (@($running | Where-Object { @($_.Mounts | Where-Object { $_.Source -eq $workspaceMount -and $_.RW }).Count -gt 0 }).Count -gt 0) { throw 'Another running container writes this workspace' }
$hostWriters = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|bun|tsx)(\.exe)?$' -and $_.CommandLine -match '(dist[/\\](index|scripts[/\\]observe-only)\.js|src[/\\](index|scripts[/\\]observe-only)\.ts)' -and $_.CommandLine -notmatch '@upstash[/\\]context7-mcp[/\\]dist[/\\]index\.js' })
if ($hostWriters.Count) { throw 'Potential host bot/observer is running' }
$locks = @(Get-ChildItem -LiteralPath (Join-Path $workspacePath '.bot/account-archive') -Directory | Where-Object { $_.Name -match '^[1-9][0-9]{0,19}$' } | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -File -Filter 'writer.lock' })
foreach ($item in $locks) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or $item.Directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected lock path' }
  $lockPath = $item.FullName
  $lockText = Get-Content -LiteralPath $lockPath -Raw
  $lock = $lockText | ConvertFrom-Json
  if ($lock.host -ne $before.Config.Hostname) { throw 'Remaining lock does not belong to the stopped baseline container' }
  $backupLock = [IO.Path]::GetFullPath((Join-Path $releaseDirectory ('stopped-' + $item.Directory.Name + '-writer.lock')))
  if (-not $backupLock.StartsWith($workspacePath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Backup target outside workspace' }
  if ((Get-Content -LiteralPath $lockPath -Raw) -ne $lockText) { throw 'Lock changed during validation' }
  Move-Item -LiteralPath $lockPath -Destination $backupLock
  @{at=[DateTime]::UtcNow.ToString('o'); stoppedContainer=$before.Id; oldOwnerHost=$lock.host; otherContainerWriters=0; hostWriters=0; backup=$backupLock} | ConvertTo-Json | Set-Content (Join-Path $releaseDirectory 'lock-recovery.json')
  Write-Output 'Moved the stopped baseline container lock into the release backup.'
}
docker image tag $release.candidateImage cuc-suc-agent-os:latest
if ($LASTEXITCODE -ne 0) { throw 'Release tagging failed' }
docker compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 bot
if ($LASTEXITCODE -ne 0) { throw 'Compose rollout failed' }
