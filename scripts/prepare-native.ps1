$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
python -m pip install --target .runtime/pdfium-5.15.2 --no-deps --only-binary=:all: pypdfium2==5.15.2
if ($LASTEXITCODE -ne 0) { throw 'PDFium download failed' }
New-Item -ItemType Directory -Force src-tauri/resources | Out-Null
$dll = '.runtime/pdfium-5.15.2/pypdfium2_raw/pdfium.dll'
if ((Get-FileHash $dll).Hash -ne '42D87F68957D745CE9377DFB1D8D63691E19082A7EC29FF421D22779D3142B29') {
    throw 'Unexpected PDFium binary. Expected the pinned Windows x64 runtime.'
}
Copy-Item -Force $dll src-tauri/resources/pdfium.dll
Get-FileHash src-tauri/resources/pdfium.dll

