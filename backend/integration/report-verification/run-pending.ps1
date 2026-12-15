param(
  [string[]]$ReportIds,
  [ValidateSet("calculation", "filters")]
  [string]$Mode = "calculation",
  [ValidateRange(1, 10)]
  [int]$GroupSize = 3
)

$ErrorActionPreference = "Stop"
$backend = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
$repo = (Resolve-Path (Join-Path $backend "..")).Path
$audit = Join-Path $repo "ERP_REPORT_ACCURACY_AUDIT"
$queuePath = Join-Path $audit "BATCH3_EXECUTION_QUEUE.json"
$inventoryPath = Join-Path $PSScriptRoot "inventory.json"
$runnerPath = Join-Path $PSScriptRoot "runner.mjs"
$manifestPath = Join-Path $audit "CASE_EXECUTION_MANIFEST.json"
$checkpointPath = Join-Path $audit "COORDINATOR_EXECUTION_STATE.json"
$outputLog = Join-Path $audit "COORDINATOR_EXECUTION_LOG.json"

foreach ($required in @($queuePath, $inventoryPath, $runnerPath)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Safety preflight failed: required file missing: $required" }
}
if (-not (Test-Path -LiteralPath (Join-Path $backend "node_modules/mongodb-memory-server"))) {
  throw "Safety preflight failed: disposable MongoDB dependency is unavailable."
}

$queue = Get-Content -LiteralPath $queuePath -Raw | ConvertFrom-Json
$inventory = Get-Content -LiteralPath $inventoryPath -Raw | ConvertFrom-Json
$known = @{}; foreach ($item in $inventory) { $known[$item.id] = $item }
function Write-JsonCheckpoint([string]$path, $value) {
  $temporaryPath = "$path.$PID.tmp"
  $json = ConvertTo-Json -InputObject $value -Depth 25
  [System.IO.File]::WriteAllText($temporaryPath, $json, [System.Text.UTF8Encoding]::new($false))
  [System.IO.File]::Move($temporaryPath, $path, $true)
}
if ($ReportIds) {
  $ReportIds = @($ReportIds | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  $invalid = @($ReportIds | Where-Object { -not $known.ContainsKey($_) })
  if ($invalid.Count) { throw "Unknown report ID(s): $($invalid -join ', ')" }
} else {
  $ReportIds = @($queue.maintained | Where-Object {
    if ($Mode -eq "calculation") { $_.status -match "CALCULATION_(PARTIAL|PENDING|NOT_TESTED)" }
    else { $_.status -match "FILTER_(PARTIAL|PENDING|NOT_TESTED)" }
  } | ForEach-Object { $_.id })
}

$manifest = @{ cases = @{} }
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) { $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json -AsHashtable }
function Test-CurrentCaseEvidence([string]$id, [string]$caseMode) {
  $item = $known[$id]
  $caseKind = if ($caseMode -eq "filters") { "filter" } else { "calculation" }
  $entries = @($manifest.cases.Values | Where-Object { $_.reportId -eq $id -and $_.category -eq $caseKind -and $_.status -eq "PASS" })
  if (-not $entries.Count) { return $false }
  $testPath = if ($item.category -eq "purchase") { Join-Path $backend "integration/report-verification/purchase-report-api.test.js" } else { Join-Path $backend "integration/report-verification/sales-report-api.test.js" }
  if ($item.category -notin @("sales", "purchase")) { return $false }
  $testHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $testPath).Hash.ToLowerInvariant()
  $selectionHash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot "report-case-selection.mjs")).Hash.ToLowerInvariant()
  foreach ($entry in $entries) {
    if ($entry.testFingerprint -ne $testHash -or $entry.orchestrationFingerprint -ne $selectionHash) { continue }
    $source = $entry.sourceFingerprint | ConvertFrom-Json
    $sourceValid = $true
    foreach ($property in $source.files.PSObject.Properties) {
      $filePath = Join-Path $repo $property.Name
      if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) { $sourceValid = $false; break }
      if ((Get-FileHash -Algorithm SHA256 -LiteralPath $filePath).Hash.ToLowerInvariant() -ne $property.Value) { $sourceValid = $false; break }
    }
    if ($sourceValid) { return $true }
  }
  return $false
}

$supported = @($ReportIds | Where-Object {
  $item = $known[$_]
  ($Mode -eq "calculation" -and $item.category -in @("sales", "purchase")) -or
  ($Mode -eq "filters" -and $item.category -eq "sales")
} | Where-Object { -not (Test-CurrentCaseEvidence $_ $Mode) })
$unsupported = @($ReportIds | Where-Object { $_ -notin $supported -and -not (Test-CurrentCaseEvidence $_ $Mode) })
$node = (Get-Command node -ErrorAction Stop).Source
$groups = @()
for ($index = 0; $index -lt $supported.Count; $index += $GroupSize) {
  $end = [Math]::Min($index + $GroupSize - 1, $supported.Count - 1)
  $groups += ,@($supported[$index..$end])
}
$events = [System.Collections.Generic.List[object]]::new()
$envNames = @("MONGODB_URI", "DISPOSABLE_MONGODB_URI", "MONGO_URL", "DATABASE_URL", "ATLAS_URI")
$savedEnv = @{}
foreach ($name in $envNames) {
  $entry = Get-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
  if ($entry) { $savedEnv[$name] = $entry.Value; Remove-Item -LiteralPath "Env:$name" }
}
try {
  foreach ($group in $groups) {
    $args = @($runnerPath, "--mode", $Mode, "--reports", ($group -join ","))
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $node
    $startInfo.WorkingDirectory = $backend
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    foreach ($argument in $args) { [void]$startInfo.ArgumentList.Add($argument) }
    $process = [System.Diagnostics.Process]::new(); $process.StartInfo = $startInfo
    if (-not $process.Start()) { throw "Could not start runner for group $($group -join ',')." }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    $event = [ordered]@{ timestamp = [DateTime]::UtcNow.ToString("o"); mode = $Mode; reportIds = $group; exitCode = $process.ExitCode; stdout = $stdout; stderr = $stderr }
    $events.Add($event)
    Write-JsonCheckpoint $outputLog @($events)
    $checkpoint = [ordered]@{ updatedAt = $event.timestamp; mode = $Mode; completedGroups = @($events | Where-Object { $_.exitCode -in @(0, 1, 2) } | ForEach-Object { $_.reportIds }); lastExitCode = $process.ExitCode; pendingUnsupported = $unsupported }
    Write-JsonCheckpoint $checkpointPath $checkpoint
    if ($process.ExitCode -notin @(0, 1, 2)) { throw "Runner safety/runtime failure ($($process.ExitCode)); see $outputLog" }
    if ($process.ExitCode -eq 1) { Write-Warning "Group failed mandatory assertions; continuing independent groups. See $outputLog" }
  }
  if ($unsupported.Count) { Write-Warning "No exact existing handler for these pending $Mode reports: $($unsupported -join ', '). They remain pending." }
  $acceptOutput = @(& npm.cmd run test:report-verification:final 2>&1 | ForEach-Object { $_.ToString() })
  $acceptCode = $LASTEXITCODE
  $events.Add([ordered]@{ timestamp = [DateTime]::UtcNow.ToString("o"); mode = "final-acceptance"; reportIds = @(); exitCode = $acceptCode; output = ($acceptOutput -join [Environment]::NewLine) })
  Write-JsonCheckpoint $outputLog @($events)
  Write-Output "Coordinator groups: $($groups.Count); unsupported pending reports: $($unsupported.Count); final acceptance exit code: $acceptCode"
  exit $acceptCode
} finally {
  foreach ($name in $savedEnv.Keys) { Set-Item -LiteralPath "Env:$name" -Value $savedEnv[$name] }
}
