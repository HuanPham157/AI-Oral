[CmdletBinding()]
param(
  [switch]$IncludeSupabaseCrud,
  [switch]$ConfirmDatabaseWrites
)

$ErrorActionPreference = 'Continue'
$repoRoot = Split-Path -Parent $PSScriptRoot
$evidenceDir = $PSScriptRoot

if ($IncludeSupabaseCrud -and -not $ConfirmDatabaseWrites) {
  throw 'Supabase CRUD tests create and delete test rows. Re-run with -ConfirmDatabaseWrites only for a dedicated test project/account.'
}

$cheatingPython = Join-Path $repoRoot 'cheating-api\.venv\Scripts\python.exe'
$graderPython = Join-Path $repoRoot 'backend\src\ai-service\.venv\Scripts\python.exe'
foreach ($pythonPath in @($cheatingPython, $graderPython)) {
  if (-not (Test-Path $pythonPath)) {
    throw "Project Python environment not found: $pythonPath"
  }
}

$script:Results = New-Object System.Collections.Generic.List[object]

function Invoke-TestCommand {
  param(
    [string]$Name,
    [string]$Executable,
    [string[]]$Arguments,
    [string]$WorkingDirectory
  )

  Push-Location $WorkingDirectory
  try {
    $output = @(& $Executable @Arguments 2>&1 | ForEach-Object { $_.ToString() })
    $exitCode = $LASTEXITCODE
  }
  catch {
    $output = @()
    $exitCode = 1
  }
  finally {
    Pop-Location
  }

  $summaryLines = @(
    $output | Where-Object {
      $_ -match '\b\d+\s+(passed|failed|skipped)\b' -or
      $_ -match '\b\d+\s+problems?\b|No tests ran|Compiled successfully|Finished TypeScript'
    } | ForEach-Object { $_.Trim() } | Select-Object -Last 5
  )
  if ($summaryLines.Count -eq 0) {
    $summary = if ($exitCode -eq 0) { 'completed' } else { 'failed; see terminal output when running directly' }
  }
  else {
    $summary = $summaryLines -join '; '
  }

  $status = if ($exitCode -eq 0) { 'PASS' } else { 'FAIL' }
  $script:Results.Add([pscustomobject]@{
    Name = $Name
    Status = $status
    ExitCode = $exitCode
    Summary = $summary
  })
  Write-Host "[$status] $Name — $summary"
}

Invoke-TestCommand `
  -Name 'Playwright Chromium E2E (local/mocked; excludes database-writing integration cases)' `
  -Executable 'npx.cmd' `
  -Arguments @(
    'playwright', 'test', '--project=chromium', '--reporter=list',
    '--grep-invert', 'API tham gia lớp và dữ liệu trước/sau|đã xác thực|Supabase thật'
  ) `
  -WorkingDirectory $repoRoot

if ($IncludeSupabaseCrud) {
  Invoke-TestCommand `
    -Name 'Playwright CRUD against configured Supabase test account' `
    -Executable 'npx.cmd' `
    -Arguments @(
      'playwright', 'test', 'tests/tasks.spec.ts', '--project=chromium',
      '--reporter=list', '--grep', 'đã xác thực|Supabase thật'
    ) `
    -WorkingDirectory $repoRoot
}

Invoke-TestCommand `
  -Name 'cheating-api Python tests' `
  -Executable $cheatingPython `
  -Arguments @('-m', 'pytest', '-q') `
  -WorkingDirectory (Join-Path $repoRoot 'cheating-api')

Invoke-TestCommand `
  -Name 'AI grader Python tests' `
  -Executable $graderPython `
  -Arguments @('-m', 'pytest', '-q', 'tests') `
  -WorkingDirectory (Join-Path $repoRoot 'backend\src\ai-service')

Invoke-TestCommand `
  -Name 'ESLint' `
  -Executable 'npx.cmd' `
  -Arguments @('eslint', '.') `
  -WorkingDirectory $repoRoot

Invoke-TestCommand `
  -Name 'TypeScript type check' `
  -Executable 'npx.cmd' `
  -Arguments @('tsc', '--noEmit') `
  -WorkingDirectory $repoRoot

Invoke-TestCommand `
  -Name 'Next.js production build' `
  -Executable 'npm.cmd' `
  -Arguments @('run', 'build') `
  -WorkingDirectory $repoRoot

$failedCount = @($script:Results | Where-Object { $_.ExitCode -ne 0 }).Count
$testResults = @($script:Results | Where-Object { $_.Name -match 'Playwright|Python tests' })
$testPassed = 0
$testFailed = 0
$testSkipped = 0
foreach ($result in $testResults) {
  if ($result.Summary -match '(\d+)\s+passed') { $testPassed += [int]$Matches[1] }
  if ($result.Summary -match '(\d+)\s+failed') { $testFailed += [int]$Matches[1] }
  if ($result.Summary -match '(\d+)\s+skipped') { $testSkipped += [int]$Matches[1] }
}

$report = New-Object System.Collections.Generic.List[string]
$report.Add('AIOralCheck automated test run')
$report.Add("Run time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')")
$report.Add("Database CRUD opt-in: $([bool]$IncludeSupabaseCrud)")
$report.Add('')
foreach ($result in $script:Results) {
  $report.Add("[$($result.Status)] $($result.Name)")
  $report.Add("  $($result.Summary)")
}
$report.Add('')
$report.Add("Test cases: $testPassed passed, $testFailed failed, $testSkipped skipped")
$report.Add("Suites passed: $($script:Results.Count - $failedCount)/$($script:Results.Count)")
$report.Add("Suites failed: $failedCount")
$report.Add('Detailed raw output is not stored; run an individual command to inspect failures.')

[System.IO.File]::WriteAllLines(
  (Join-Path $evidenceDir 'latest-test-run.txt'),
  $report,
  (New-Object System.Text.UTF8Encoding($false))
)

Write-Host ''
Write-Host "Test cases: $testPassed passed, $testFailed failed, $testSkipped skipped"
Write-Host "Suites passed: $($script:Results.Count - $failedCount)/$($script:Results.Count)"
Write-Host "Summary saved to evidence\latest-test-run.txt"

if ($failedCount -gt 0) {
  exit 1
}
