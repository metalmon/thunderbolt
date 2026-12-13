#Requires -Version 5.1
# Fill images/ from the images CI published, on a machine that HAS internet.
# The air-gapped host then runs load-images.ps1 and gets exactly the tags
# docker-compose.yml names by default — no .env override, no retagging.
#
#   scripts\save-images.ps1 -Version 0.1.176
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

# Image → archive name. Keep in step with load-images.ps1|sh, which checks for
# exactly these files, and with the defaults in docker-compose.yml.
$images = [ordered]@{
    "ghcr.io/metalmon/thunderbolt/volt-frontend:$Version" = "volt-frontend.tar.gz"
    "ghcr.io/metalmon/thunderbolt/volt-backend:$Version"  = "volt-backend.tar.gz"
    "quay.io/keycloak/keycloak:26.0"                      = "keycloak.tar.gz"
    "docker.io/journeyapps/powersync-service:latest"      = "powersync.tar.gz"
    "docker.io/library/postgres:18-alpine"                = "postgres.tar.gz"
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
    # `docker save -o` and then tar.exe (bsdtar, in Windows since 1803): a
    # PowerShell pipeline is text and would corrupt the archive.
    docker save -o $tar $image
    if ($LASTEXITCODE -ne 0) { throw "docker save failed for $image" }
    if (Test-Path $archive) { Remove-Item $archive }
    & tar -czf $archive -C $imagesDir (Split-Path -Leaf $tar)
    if ($LASTEXITCODE -ne 0) { throw "gzip failed for $tar" }
    Remove-Item $tar
}

Write-Host "==> images\:"
Get-ChildItem $imagesDir -Filter *.tar.gz | ForEach-Object { "{0}  {1:N0} MB" -f $_.Name, ($_.Length / 1MB) }
