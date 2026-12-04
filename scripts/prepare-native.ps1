$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
python -m pip install --target .runtime/pdfium --no-deps --only-binary=:all: pypdfium2==4.30.0
if ($LASTEXITCODE -ne 0) { throw 'PDFium download failed' }
New-Item -ItemType Directory -Force src-tauri/resources | Out-Null
$dll = '.runtime/pdfium/pypdfium2_raw/pdfium.dll'
if ((Get-FileHash $dll).Hash -ne 'B2C15CD4537D8EFAF23B85B3353ABE7A0B863E9C52B2F017DD87BB86A55F9C72') {
    throw 'Unexpected PDFium binary. Phase 00 requires the Windows x64 fixture runtime.'
}
Copy-Item -Force $dll src-tauri/resources/pdfium.dll
Get-FileHash src-tauri/resources/pdfium.dll
