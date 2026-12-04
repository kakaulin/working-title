# Собирает плоские zip-архивы для Cloud Functions: в корне index.js, db.js, package.json, node_modules.
# Использование: .\deploy.ps1   (или -Functions hold,cleanup -OutDir D:\build)
param(
    [string[]]$Functions = @('hold', 'cleanup', 'plays', 'book', 'confirm', 'cancel', 'reminder', 'admin-auth', 'admin-api'),
    [string]$OutDir = (Join-Path $PSScriptRoot '.build')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = $PSScriptRoot
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

foreach ($name in $Functions) {
    $stage = Join-Path $OutDir $name
    if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
    New-Item -ItemType Directory -Force -Path $stage | Out-Null

    Copy-Item (Join-Path $root "$name\index.js") $stage
    Copy-Item (Join-Path $root 'db.js') $stage
    Copy-Item (Join-Path $root 'mail.js') $stage
    Copy-Item (Join-Path $root 'mail-seats.js') $stage
    Copy-Item -Recurse (Join-Path $root 'templates') $stage
    Copy-Item (Join-Path $root 'package.json') $stage
    Copy-Item -Recurse (Join-Path $root 'node_modules') (Join-Path $stage 'node_modules')

    # В архиве структура плоская, поэтому требование '../db' превращается в './db' (и то же для mail.js).
    $index = Join-Path $stage 'index.js'
    $code = (Get-Content $index -Raw).Replace("require('../", "require('./")
    Set-Content -Path $index -Value $code -NoNewline

    # CLI не принимает архивы больше 3.5 МБ, поэтому из node_modules выкидывается всё, что нужно только разработке.
    $modules = Join-Path $stage 'node_modules'
    Get-ChildItem $modules -Recurse -File -Include '*.d.ts', '*.map', '*.md', '*.ts' | Remove-Item -Force
    Get-ChildItem $modules -Recurse -Directory -Filter '__tests__' | Remove-Item -Recurse -Force
    foreach ($dir in 'ydb-sdk\build\esm', 'rxjs\src', 'rxjs\dist\bundles', 'rxjs\dist\esm', 'rxjs\dist\esm5', 'rxjs\dist\types') {
        $path = Join-Path $modules $dir
        if (Test-Path $path) { Remove-Item -Recurse -Force $path }
    }
    Get-ChildItem $modules -Recurse -File -Include 'LICENSE', 'LICENSE.txt', 'LICENSE.md' | Remove-Item -Force

    $zip = Join-Path $OutDir "$name.zip"
    if (Test-Path $zip) { Remove-Item -Force $zip }
    # .NET вместо tar/Compress-Archive: переживает не-ASCII путь и не добавляет папку-обёртку.
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

    $size = [math]::Round((Get-Item $zip).Length / 1MB, 2)
    Write-Output "$name.zip: $size MB"

    Remove-Item -Recurse -Force $stage
}
