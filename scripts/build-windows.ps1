param(
    [string]$CondaPython = 'python',
    [switch]$PrepareOnly
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$package = 'openssl-3.5.10-hcddeb53_0.conda'
$sha = '9573f874b2873e225e42fff83afa3c37dadab6d4cdf7b511385dbcaef3248d61'
$cache = (New-Item -ItemType Directory -Force .runtime).FullName
$archive = Join-Path $cache $package
$extracted = Join-Path $cache 'openssl-3.5.10'
if (!(Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest "https://conda.anaconda.org/conda-forge/win-64/$package" -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {
    throw "OpenSSL package checksum failed"
}
& $CondaPython -c 'import sys; from conda_package_handling.api import extract; extract(sys.argv[1], dest_dir=sys.argv[2])' $archive $extracted
if ($LASTEXITCODE -ne 0) { throw 'OpenSSL archive extraction failed' }

$native = Join-Path $extracted 'Library'
$windowsResources = (New-Item -ItemType Directory -Force src-tauri/resources/windows).FullName
foreach ($dll in @('libcrypto-3-x64.dll', 'libssl-3-x64.dll')) {
    Copy-Item -LiteralPath (Join-Path $native "bin/$dll") -Destination $windowsResources -Force
}
Copy-Item -LiteralPath (Join-Path $extracted 'info/licenses/LICENSE.txt') -Destination 'src-tauri/resources/licenses/OpenSSL-3.5.10.txt' -Force
$pdfium = 'src-tauri/resources/pdfium.dll'
if (!(Test-Path -LiteralPath $pdfium)) { & .\scripts\prepare-native.ps1 }
if ((Get-FileHash -LiteralPath $pdfium -Algorithm SHA256).Hash -ne '42D87F68957D745CE9377DFB1D8D63691E19082A7EC29FF421D22779D3142B29') {
    throw 'PDFium checksum failed'
}
if (!$PrepareOnly) {
    $env:OPENSSL_DIR = $native
    $env:Path = (Join-Path $native 'bin') + ';' + $env:Path
    python scripts/collect-notices.py
    if ($LASTEXITCODE -ne 0) { throw 'Dependency notice collection failed' }
    pnpm.cmd tauri build --config src-tauri/tauri.release.windows.conf.json --bundles nsis -- --locked
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
