param(
    [int]$Port = 19752,
    [string]$Executable = '.\src-tauri\target\debug\cloudea-reader.exe',
    [ValidateSet('full', 'seed', 'upgrade', 'refinements', 'ocr-reopen')][string]$Mode = 'full',
    [string]$DataDirectory
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is already in use"
}
$previousArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$previousStore = $env:CLOUDEA_SMOKE_STORAGE
$testRoot = (New-Item -ItemType Directory -Force -Path .runtime).FullName
$testStore = if ($DataDirectory) {
    (Resolve-Path -LiteralPath $DataDirectory).Path
} else {
    (New-Item -ItemType Directory -Path (Join-Path $testRoot ('smoke-' + [Guid]::NewGuid()))).FullName
}
if (!$testStore.StartsWith($testRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The smoke data directory must be under the workspace .runtime folder'
}
try {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    $env:CLOUDEA_SMOKE_STORAGE = $testStore
    $app = Start-Process -PassThru -WindowStyle Hidden -FilePath $Executable
    if ($Mode -eq 'ocr-reopen') {
        node scripts/research-ocr-reopen.mjs "http://127.0.0.1:$Port" $testStore
    } else {
        node scripts/smoke.mjs "http://127.0.0.1:$Port" $app.Id $Mode
    }
    if ($LASTEXITCODE -ne 0) { throw 'Desktop smoke test failed' }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArgs
    $env:CLOUDEA_SMOKE_STORAGE = $previousStore
    if ($app -and !$app.HasExited) {
        $app.CloseMainWindow() | Out-Null
        if (!$app.WaitForExit(5000)) {
            $app.Kill()
            $app.WaitForExit(3000) | Out-Null
        }
    }
    $resolved = (Resolve-Path -LiteralPath $testStore).Path
    $parent = (Resolve-Path -LiteralPath $testRoot).Path
    if (!$DataDirectory -and (!$app -or $app.HasExited) -and
        $resolved.StartsWith($parent + '\', [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Parent $resolved) -eq $parent) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
