param([switch]$Json)
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$featureJsonPath = Join-Path $repoRoot ".specify\feature.json"
$featureDirRel = "specs/001-telegram-local-agent-bot"
if (Test-Path $featureJsonPath) {
  $meta = Get-Content $featureJsonPath -Raw | ConvertFrom-Json
  if ($meta.feature_directory) { $featureDirRel = $meta.feature_directory }
}
$featureDir = Join-Path $repoRoot $featureDirRel
$result = @{
  FEATURE_DIR  = $featureDir
  FEATURE_SPEC = (Join-Path $featureDir "spec.md")
  IMPL_PLAN    = (Join-Path $featureDir "plan.md")
  TASKS_FILE   = (Join-Path $featureDir "tasks.md")
  SPECS_DIR    = (Join-Path $repoRoot "specs")
}
if ($Json) { $result | ConvertTo-Json -Compress } else { $result }
