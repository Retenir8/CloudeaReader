param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CloudeaReader'
if (Test-Path -LiteralPath $regPath) { throw 'This smoke test requires no existing CloudeaReader installation in the current Windows user account.' }
$testRoot = (New-Item -ItemType Directory -Force .runtime).FullName
$test = (New-Item -ItemType Directory -Path (Join-Path $testRoot ('install-' + [Guid]::NewGuid()))).FullName
$install = Join-Path $test 'app'
$previousPath = $env:Path
try {
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\Wbem"
    $setup = Start-Process -FilePath $installerPath -ArgumentList "/S /D=$install" -PassThru -Wait -WindowStyle Hidden
    if ($setup.ExitCode -ne 0) { throw "Installer exited with $($setup.ExitCode)" }
    foreach ($name in @(
        'cloudea-reader.exe',
        'libcrypto-3-x64.dll',
        'libssl-3-x64.dll',
        'resources/ecdict.db',
        'resources/pdfium.dll',
        'resources/licenses/OpenSSL-3.5.10.txt',
        'resources/licenses/dependencies/index.json'
    )) {
        if (!(Test-Path -LiteralPath (Join-Path $install $name))) { throw "Installed dependency missing: $name" }
    }
    $processArgs = @{
        FilePath = Join-Path $install 'cloudea-reader.exe'
        ArgumentList = '--parse-pdf'
        RedirectStandardInput = (Resolve-Path public/specimen.pdf).Path
        RedirectStandardOutput = Join-Path $test 'parse.json'
        WindowStyle = 'Hidden'
        Wait = $true
        PassThru = $true
    }
    $native = Start-Process @processArgs
    if ($native.ExitCode -ne 0) { throw "Installed PDF parser exited with $($native.ExitCode)" }
    $parsed = Get-Content -LiteralPath (Join-Path $test 'parse.json') -Raw -Encoding utf8 | ConvertFrom-Json
    if ($parsed.pages -ne 1 -or ($parsed.blocks.text -join ' ') -notmatch 'Reading in context') { throw 'Unexpected installed parser output' }
    $entry = Get-ItemProperty -LiteralPath $regPath
    Write-Host "Installed version $($entry.DisplayVersion), PDF fixture parsed and bundled runtimes found."
    Get-AuthenticodeSignature -LiteralPath $installerPath | Select-Object Status
} finally {
    $env:Path = $previousPath
    $uninstall = Join-Path $install 'uninstall.exe'
    if (Test-Path -LiteralPath $uninstall) {
        $removed = Start-Process -FilePath $uninstall -ArgumentList "/S _?=$install" -Wait -PassThru -WindowStyle Hidden
        if ($removed.ExitCode -ne 0 -or (Test-Path -LiteralPath $regPath)) { throw 'Test uninstall did not complete' }
    }
    $resolved = (Resolve-Path -LiteralPath $test).Path
    $parent = (Resolve-Path -LiteralPath $testRoot).Path
    if ($resolved.StartsWith($parent + '\', [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Parent $resolved) -eq $parent) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
