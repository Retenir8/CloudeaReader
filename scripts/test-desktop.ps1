param([int]$Port = 19752)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is already in use"
}
$previousArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
try {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    $app = Start-Process -PassThru -WindowStyle Hidden -FilePath .\src-tauri\target\debug\cloudea-reader.exe
    node scripts/smoke.mjs "http://127.0.0.1:$Port" $app.Id
    if ($LASTEXITCODE -ne 0) { throw 'Desktop smoke test failed' }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArgs
    if ($app -and !$app.HasExited) { $app.CloseMainWindow() | Out-Null }
}
