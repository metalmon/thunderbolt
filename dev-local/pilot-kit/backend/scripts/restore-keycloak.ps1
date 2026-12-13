#Requires -Version 5.1
<#
.SYNOPSIS
Put a backup-keycloak dump back, replacing Keycloak's current database.

.DESCRIPTION
Shipped as a script rather than as instructions in the README because the step in the
middle drops every Keycloak table, and the place it would be typed by hand is an
objekt, under time pressure, with the stand down.

Everything in Keycloak goes back to the moment of the dump: accounts, passwords,
sessions, and anything changed in the admin console since.

.EXAMPLE
pwsh scripts\restore-keycloak.ps1                          # newest archive, asks first
pwsh scripts\restore-keycloak.ps1 -Archive data\keycloak-backup\keycloak-20261005-120000.dump -Yes
#>
[CmdletBinding()]
param([string]$Archive, [switch]$Yes)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not $Archive) {
    $Archive = (Get-ChildItem "data\keycloak-backup\keycloak-*.dump" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
if (-not $Archive -or -not (Test-Path $Archive)) {
    Write-Error "no archive to restore (looked in data\keycloak-backup)"; exit 1
}
if (-not ((docker compose ps --status running --services) -contains "postgres")) {
    Write-Error "Postgres is not running — start the stand first: scripts\up.ps1"
    exit 1
}

Write-Host "restore $Archive  ->  the keycloak database"
Write-Host "Everything Keycloak holds now is discarded, including accounts created after that dump."
if (-not $Yes) {
    $answer = Read-Host "type 'yes' to go ahead"
    if ($answer -ne "yes") { Write-Host "cancelled."; exit 1 }
}

# Keycloak is stopped for the restore: it caches schema and sessions, and pg_restore
# cannot drop a table another connection is holding. Only restarted if it was up, so
# running this on a stopped stand leaves it stopped.
$wasRunning = (docker compose ps --status running --services) -contains "keycloak"
if ($wasRunning) { Write-Host "stopping keycloak ..."; docker compose stop keycloak | Out-Null }

# --clean --if-exists: drop what the dump is about to re-create, and say nothing about
# objects that are not there (a restore into an empty database is the normal case after
# `docker compose down -v`). cmd /c so the redirect feeds raw bytes to pg_restore.
cmd /c "docker compose exec -T postgres pg_restore -U postgres -d keycloak --clean --if-exists < `"$Archive`""
$failed = $LASTEXITCODE -ne 0

if ($wasRunning) { Write-Host "starting keycloak ..."; docker compose start keycloak | Out-Null }
if ($failed) { Write-Error "pg_restore failed — the database may be incomplete. Restore again, from another archive."; exit 1 }

Write-Host "restored. Keycloak needs about half a minute before it answers."
