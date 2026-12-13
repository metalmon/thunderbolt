#Requires -Version 5.1
<#
.SYNOPSIS
Create the role and database Keycloak logs in as, on a Postgres that is ALREADY
initialised.

.DESCRIPTION
conf/postgres/init-db\ runs on the FIRST initialisation of an empty data directory
and never again. A stand that has been running — in particular one being moved from
the embedded H2 to production mode — therefore never executes 02-keycloak.sh: the
role and the database are missing, and Keycloak stops at
"FATAL: database `"keycloak`" does not exist" before it ever reaches the realm.

Safe to run on a stand that is already correct: the role has its password aligned
with .env, the database is created only if absent. Nothing is dropped.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Test-Path ".env")) {
    Write-Error "No .env found - run scripts\gen-secrets.ps1 -PublicHost <host> first."
    exit 1
}
$password = (Select-String -Path ".env" -Pattern '^KEYCLOAK_DB_PASSWORD=(.*)$' |
    Select-Object -First 1).Matches.Groups[1].Value
if (-not $password) {
    Write-Error "KEYCLOAK_DB_PASSWORD is empty in .env - nothing to set."
    exit 1
}
if (-not ((docker compose ps --status running --services) -contains "postgres")) {
    Write-Error "Postgres is not running - start it first: docker compose up -d postgres"
    exit 1
}

# The password reaches psql as a variable, never as SQL text: interpolating it would
# be an injection waiting for the first password with a quote in it.
#
# SQL goes in on STDIN rather than through `-c`: psql substitutes `:'name'` only in
# input it reads, never in a `-c` command, where the token reaches the server verbatim
# and fails with "syntax error at or near :". conf/postgres/init-db/01-powersync.sh
# feeds it the same way, which is why that one works.
function Invoke-AsPostgres([string]$Sql) {
    $Sql | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -v role_password="$password" -U postgres -d postgres | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "psql failed" }
}
function Get-Scalar([string]$Query) {
    ((docker compose exec -T postgres psql -tAU postgres -d postgres -c $Query) -join '').Trim()
}

if ((Get-Scalar "select 1 from pg_roles where rolname='keycloak'") -eq '1') {
    Invoke-AsPostgres "ALTER ROLE keycloak WITH LOGIN PASSWORD :'role_password';"
    Write-Host "role keycloak: password aligned with .env"
} else {
    Invoke-AsPostgres "CREATE ROLE keycloak WITH LOGIN PASSWORD :'role_password';"
    Write-Host "role keycloak: created"
}

# CREATE DATABASE cannot run inside a transaction, so it is guarded from here rather
# than from a DO block. No variable in it, so `-c` is fine.
if ((Get-Scalar "select 1 from pg_database where datname='keycloak'") -eq '1') {
    Write-Host "database keycloak: already there"
} else {
    docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d postgres -c 'CREATE DATABASE keycloak OWNER keycloak' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "could not create the keycloak database" }
    Write-Host "database keycloak: created"
}

Write-Host "Now start Keycloak: docker compose up -d keycloak"
