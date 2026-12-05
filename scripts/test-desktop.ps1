param([int]$Port = 19752)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is already in use"
}
$previousArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$previousStore = $env:CLOUDEA_SMOKE_STORAGE
$testRoot = (New-Item -ItemType Directory -Force -Path .runtime).FullName
$testStore = (New-Item -ItemType Directory -Path (Join-Path $testRoot ('smoke-' + [Guid]::NewGuid()))).FullName
try {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    $env:CLOUDEA_SMOKE_STORAGE = $testStore
    $app = Start-Process -PassThru -WindowStyle Hidden -FilePath .\src-tauri\target\debug\cloudea-reader.exe
    node scripts/smoke.mjs "http://127.0.0.1:$Port" $app.Id
    if ($LASTEXITCODE -ne 0) { throw 'Desktop smoke test failed' }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArgs
    $env:CLOUDEA_SMOKE_STORAGE = $previousStore
    if ($app -and !$app.HasExited) {
        $app.CloseMainWindow() | Out-Null
        $app.WaitForExit(5000) | Out-Null
    }
    $resolved = (Resolve-Path -LiteralPath $testStore).Path
    $parent = (Resolve-Path -LiteralPath $testRoot).Path
    if ((!$app -or $app.HasExited) -and
        $resolved.StartsWith($parent + '\', [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Parent $resolved) -eq $parent) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
