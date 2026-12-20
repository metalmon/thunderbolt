#Requires -Version 5.1
# Fill images/ from the images CI published, on a machine that HAS internet.
# The air-gapped host then runs load-images.ps1 and gets exactly the tags
# docker-compose.yml names by default — no .env override, no retagging.
#
#   scripts\save-images.ps1 -Version 0.1.176
#
# Довод один — версия Вольта. Версия мини-аппа «Документы» СВОЯ и берётся
# из умолчания в docker-compose.miniapps.yml.
#
# Run it from this kit, not from the repository: the archives land next to the
# compose file that will use them.
param(
    [Parameter(Mandatory = $true)][string]$Version
)
$ErrorActionPreference = "Stop"

$kit = Split-Path -Parent $PSScriptRoot
$imagesDir = Join-Path $kit "images"
New-Item -ItemType Directory -Force -Path $imagesDir | Out-Null

# ⚠ Версия панели «Документы» к версии Вольта НЕ привязана: разные продукты
# с разным сроком жизни. Вычитывается из умолчания в compose, чтобы цифра
# жила в комплекте одним местом.
$miniapps = Join-Path $kit "docker-compose.miniapps.yml"
$docsMatch = Select-String -Path $miniapps -Pattern 'volt-docs:\$\{VOLT_DOCS_TAG:-([^}]+)\}'
if (-not $docsMatch) { throw "не вычитал умолчание VOLT_DOCS_TAG из $miniapps" }
$docsVersion = $docsMatch.Matches[0].Groups[1].Value

# Image → archive name. Keep in step with load-images.ps1|sh, which checks for
# exactly these files, and with the defaults in docker-compose.yml.
$images = [ordered]@{
    "ghcr.io/metalmon/thunderbolt/volt-frontend:$Version" = "volt-frontend.tar.gz"
    "ghcr.io/metalmon/thunderbolt/volt-backend:$Version"  = "volt-backend.tar.gz"
    "quay.io/keycloak/keycloak:26.0"                      = "keycloak.tar.gz"
    "docker.io/journeyapps/powersync-service:1.31.1"      = "powersync.tar.gz"
    "docker.io/library/postgres:18-alpine"                = "postgres.tar.gz"
    "ghcr.io/metalmon/volt-onlyoffice-panel/volt-docs:$docsVersion" = "volt-docs.tar.gz"
}

foreach ($image in $images.Keys) {
    Write-Host "==> docker pull $image"
    docker pull $image
    if ($LASTEXITCODE -ne 0) { throw "docker pull failed for $image" }
}

foreach ($image in $images.Keys) {
    $name = $images[$image]
    $tar = Join-Path $imagesDir ($name -replace '\.gz$', '')
    $archive = Join-Path $imagesDir $name
    Write-Host "==> docker save $image -> $name"
    # `docker save -o`, then GZIP the file: a PowerShell pipeline is text and
    # would corrupt the archive, so `docker save | gzip` is not available here.
    #
    # ⚠ The step that must NOT come back: `tar -czf $archive $tar` packs the
    # saved tar INSIDE a second archive. `docker load` then refuses the lot with
    # "invalid archive: does not contain a manifest.json", which sends the reader
    # hunting through the image while the fault is in the packing — and the
    # checksums match, because the kit was delivered exactly as it was built.
    # Shipped that way once, found on the first real installation run.
    docker save -o $tar $image
    if ($LASTEXITCODE -ne 0) { throw "docker save failed for $image" }
    if (Test-Path $archive) { Remove-Item $archive }

    $input = [System.IO.File]::OpenRead($tar)
    try {
        $output = [System.IO.File]::Create($archive)
        try {
            $gzip = New-Object System.IO.Compression.GZipStream($output, [System.IO.Compression.CompressionMode]::Compress)
            try { $input.CopyTo($gzip) } finally { $gzip.Dispose() }
        } finally { $output.Dispose() }
    } finally { $input.Dispose() }
    Remove-Item $tar

    # Проверка в месте сборки, а не у заказчика: внутри обязан лежать
    # `manifest.json` самого образа. Если его нет — упаковали не то.
    $listing = & tar -tzf $archive 2>$null
    if ($LASTEXITCODE -ne 0 -or ($listing -notcontains 'manifest.json')) {
        throw "в $name нет manifest.json: образ упакован неверно"
    }
}

Write-Host "==> images\:"
Get-ChildItem $imagesDir -Filter *.tar.gz | ForEach-Object { "{0}  {1:N0} MB" -f $_.Name, ($_.Length / 1MB) }
