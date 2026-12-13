#Requires -Version 5.1
<#
.SYNOPSIS
Copy of Keycloak's database — the pilot's whole account list.

.DESCRIPTION
Keycloak runs in production mode on the kit's own Postgres, so this is a pg_dump of
the `keycloak` database and the stand stays up while it runs. (It used to be a cold
tar of an embedded H2 file, which meant stopping the IdP for every backup.)

A dump rather than a realm export: the export the admin console and the admin API
produce leaves credentials out, so a login cannot be restored from it, and even the
offline `kc.sh export`, which does carry them, needs the server stopped and covers one
realm. This carries the password hashes of every pilot account — treat the file
accordingly.

Keeps the last 7 archives. Restore with scripts\restore-keycloak.ps1.
#>
[CmdletBinding()]
param([string]$Dest = "data\keycloak-backup")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not ((docker compose ps --status running --services) -contains "postgres")) {
    Write-Error "Postgres is not running — start the stand first: scripts\up.ps1"
    exit 1
}

New-Item -ItemType Directory -Force -Path $Dest | Out-Null
# The archive is Keycloak's whole database, password hashes of every pilot account
# included, so the folder is taken off inherited permissions and granted to this user
# alone. On a drive without ACL support (FAT32 flash drive) icacls fails and says so,
# which is itself worth knowing before copying backups onto one.
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $Dest /inheritance:r /grant:r "${me}:(OI)(CI)F" 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "note: could not restrict permissions on $Dest" -ForegroundColor Yellow }
$archive = Join-Path $Dest "keycloak-$(Get-Date -Format 'yyyyMMdd-HHmmss').dump"

Write-Host "dumping the keycloak database -> $archive ..."
# -Fc (custom format): compressed, and pg_restore can clean the target first.
# cmd /c so the redirect writes raw bytes; a PowerShell pipeline would decode the
# dump as text and corrupt it.
# Ownership is kept (no --no-owner): the tables belong to the `keycloak` role, and a
# restore that leaves them owned by `postgres` is NOT merely untidy. Keycloak's schema
# check reads information_schema, which shows a role only what it has privileges on — so
# an unprivileged Keycloak sees an empty database, liquibase decides the schema is new,
# and the first CREATE fails with "relation databasechangeloglock already exists". The
# IdP then does not start at all.
cmd /c "docker compose exec -T postgres pg_dump -U postgres -d keycloak -Fc > `"$archive`""
if ($LASTEXITCODE -ne 0) {
    Remove-Item $archive -ErrorAction SilentlyContinue
    Write-Error "pg_dump failed — no archive written."
    exit 1
}

Get-ChildItem "$Dest\keycloak-*.dump" | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 7 | Remove-Item -Force

Write-Host "done:"
Get-ChildItem "$Dest\keycloak-*.dump" | Sort-Object LastWriteTime -Descending |
    Select-Object -First 3 Name, Length, LastWriteTime | Format-Table -AutoSize
