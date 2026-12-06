param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$SevenZip
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$candidate = (Resolve-Path -LiteralPath $Installer).Path
$extractor = (Resolve-Path -LiteralPath $SevenZip).Path
$scratch = (New-Item -ItemType Directory -Force -Path '.runtime').FullName
$verify = (New-Item -ItemType Directory -Path (Join-Path $scratch ('payload-' + [Guid]::NewGuid()))).FullName
$source = (Resolve-Path -LiteralPath 'public/specimen.pdf').Path

& $extractor x $candidate "-o$verify" -y | Select-Object -Last 6
if ($LASTEXITCODE -ne 0) { throw 'NSIS payload extraction failed' }

foreach ($file in @(
    'cloudea-reader.exe',
    'libcrypto-3-x64.dll',
    'libssl-3-x64.dll',
    'resources/ecdict.db',
    'resources/pdfium.dll',
    'resources/licenses/OpenSSL-3.5.10.txt',
    'resources/licenses/dependencies/index.json'
)) {
    if (!(Test-Path -LiteralPath (Join-Path $verify $file) -PathType Leaf)) {
        throw "Missing release payload file: $file"
    }
}

$previousPath = $env:Path
try {
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\Wbem"
    $native = @{
        FilePath = Join-Path $verify 'cloudea-reader.exe'
        WorkingDirectory = $verify
        RedirectStandardInput = $source
        WindowStyle = 'Hidden'
        PassThru = $true
        Wait = $true
    }
    $parse = Join-Path $verify 'parse.json'
    $process = Start-Process @native -ArgumentList '--parse-pdf' -RedirectStandardOutput $parse
    if ($process.ExitCode -ne 0) { throw 'Packaged PDF parser failed' }
    $parsed = Get-Content -LiteralPath $parse -Raw -Encoding utf8 | ConvertFrom-Json
    if ($parsed.pages -ne 1 -or ($parsed.blocks.text -join ' ') -notmatch 'Reading in context') {
        throw 'Unexpected release parser result'
    }
    $rasterPath = Join-Path $verify 'raster.gray'
    $process = Start-Process @native -ArgumentList '--ocr-raster 0' -RedirectStandardOutput $rasterPath
    if ($process.ExitCode -ne 0) { throw 'Packaged OCR raster helper failed' }
    $raster = [IO.File]::ReadAllBytes($rasterPath)
    $width = [BitConverter]::ToUInt32($raster, 0)
    $height = [BitConverter]::ToUInt32($raster, 4)
    if ($width -eq 0 -or $height -eq 0 -or ($width * $height + 8) -ne $raster.Length) {
        throw 'Unexpected release raster dimensions'
    }
    $hash = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash.ToLowerInvariant()
    $signature = Get-AuthenticodeSignature -LiteralPath $candidate
    Write-Host "Release payload parsed the PDF and rasterized its first page ($width x $height)."
    Write-Host "Authenticode: $($signature.Status)"
    Write-Host "SHA-256: $hash"
} finally {
    $env:Path = $previousPath
}
