#Requires -Version 5.1
# Generate .\.env from conf\.env.example with random secrets, pointed at the
# given public hostname/IP. Re-run is safe: it overwrites .env, but will not
# touch an existing one unless -Force is given.
#
# Usage: scripts\gen-secrets.ps1 -PublicHost <public-hostname-or-ip> [-Tls] [-Voltd] [-Force]
#
# NOTE: the parameter is -PublicHost, not -Host. $Host is a read-only automatic
# variable in PowerShell, and a param of that name fails on every machine with
# "Cannot overwrite variable Host because it is read-only or constant" before a
# single line of the script runs.
param(
    [Parameter(Mandatory = $true)] [string]$PublicHost,
    [switch]$Tls,
    [switch]$Voltd,
    [switch]$Force
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$envPath = Join-Path $root ".env"
if ((Test-Path $envPath) -and (-not $Force)) {
    Write-Error ".env already exists — pass -Force to overwrite."
    exit 1
}

# voltd needs the backend reachable over https: the issuer it fetches discovery
# and JWKS from is rejected by the backend itself unless it is https or loopback,
# and a rejected issuer silently turns the whole feature off rather than failing
# loudly. Refuse the combination here.
if ($Voltd -and (-not $Tls)) {
    Write-Error "-Voltd requires -Tls: a non-loopback http:// issuer is refused and the feature would start up silently disabled."
    exit 1
}

function New-RandomSecret([int]$Bytes) {
    $buf = New-Object byte[] $Bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
    return [Convert]::ToBase64String($buf)
}

function New-RandomHex([int]$Bytes) {
    $buf = New-Object byte[] $Bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
    return -join ($buf | ForEach-Object { $_.ToString("x2") })
}

# Postgres applies POSTGRES_PASSWORD at initdb and never again, and
# conf\postgres\init-db\ is skipped entirely once the data directory exists. A fresh
# password here would leave the backend and PowerSync unable to log in - which for
# PowerSync means sync stops while the application itself looks perfectly healthy.
if (Test-Path (Join-Path $root "data\postgres")) {
    Write-Host "Postgres already has a data directory (.\data\postgres), so new passwords" -ForegroundColor Yellow
    Write-Host "would not reach it: the backend and PowerSync would stop being able to log in," -ForegroundColor Yellow
    Write-Host "and the new OIDC client secret would never reach Keycloak's realm, which is" -ForegroundColor Yellow
    Write-Host "read on its first boot only. Change a password on a running stand with ALTER" -ForegroundColor Yellow
    Write-Host "USER instead, or start the stand over - which deletes ALL pilot data, every" -ForegroundColor Yellow
    Write-Host "account included:" -ForegroundColor Yellow
    Write-Host "  docker compose down; Remove-Item -Recurse -Force data\postgres" -ForegroundColor Yellow
    exit 1
}

$betterAuthSecret = New-RandomSecret 32
$powersyncSecret = New-RandomSecret 32
# Hex rather than base64 for BOTH database passwords: each is interpolated into a
# postgresql://user:PASSWORD@host URI (DATABASE_URL, PS_REPLICATION_URI,
# PS_STORAGE_URI), and a `/` or `+` out of base64 makes that string unparseable —
# the backend dies on "TypeError: Invalid URL" and retries "database not ready"
# thirty times, naming the database rather than the password.
$postgresPassword = New-RandomHex 24
# The role PowerSync replicates as.
$powersyncDbPassword = New-RandomHex 24
# Keycloak's own login role. Hex for the same reason, and because KC_DB_PASSWORD
# travels through a JDBC URL on some deployments.
$keycloakDbPassword = New-RandomHex 24
$keycloakAdminPassword = New-RandomSecret 18
# The one account the realm ships with. Hex rather than base64 because a human reads
# this one out and types it into a login form once; `temporary` in realm.json makes
# Keycloak demand a new one on that first sign-in, so it never stays the password.
$voltAdminPassword = New-RandomHex 12
# The realm's client secret is generated too, and written into BOTH .env and
# realm.json below. The committed placeholder is the same on every copy of the
# kit, and "remember to change it by hand in two files" is not a control.
$oidcClientSecret = New-RandomHex 16

# The JWK form of the PowerSync secret, for conf\powersync\config.yaml's `k`. base64URL:
# the standard alphabet's `+` and `/` are not valid in a JWK, and a key that merely fails
# to parse would take sync down without touching anything the operator can see.
$powersyncSecretK = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($powersyncSecret)).TrimEnd('=').Replace('+', '-').Replace('/', '_')

if ($Tls) {
    $publicUrl = "https://$PublicHost"
    $keycloakPublicUrl = "https://${PublicHost}:8444"
} else {
    $publicUrl = "http://${PublicHost}:3000"
    $keycloakPublicUrl = "http://${PublicHost}:8180"
}

Copy-Item (Join-Path $root "conf\.env.example") $envPath -Force
$content = Get-Content $envPath -Raw
$content = $content -replace '(?m)^PUBLIC_URL=.*', "PUBLIC_URL=$publicUrl"
$content = $content -replace '(?m)^KEYCLOAK_PUBLIC_URL=.*', "KEYCLOAK_PUBLIC_URL=$keycloakPublicUrl"
$content = $content -replace '(?m)^VOLT_TLS_SERVER_NAME=.*', "VOLT_TLS_SERVER_NAME=$PublicHost"
$content = $content -replace '(?m)^POSTGRES_PASSWORD=.*', "POSTGRES_PASSWORD=$postgresPassword"
$content = $content -replace '(?m)^BETTER_AUTH_SECRET=.*', "BETTER_AUTH_SECRET=$betterAuthSecret"
$content = $content -replace '(?m)^POWERSYNC_JWT_SECRET=.*', "POWERSYNC_JWT_SECRET=$powersyncSecret"
$content = $content -replace '(?m)^POWERSYNC_JWT_K=.*', "POWERSYNC_JWT_K=$powersyncSecretK"
$content = $content -replace '(?m)^POWERSYNC_DB_PASSWORD=.*', "POWERSYNC_DB_PASSWORD=$powersyncDbPassword"
$content = $content -replace '(?m)^KEYCLOAK_DB_PASSWORD=.*', "KEYCLOAK_DB_PASSWORD=$keycloakDbPassword"
$content = $content -replace '(?m)^KEYCLOAK_ADMIN_PASSWORD=.*', "KEYCLOAK_ADMIN_PASSWORD=$keycloakAdminPassword"
$content = $content -replace '(?m)^VOLT_ADMIN_PASSWORD=.*', "VOLT_ADMIN_PASSWORD=$voltAdminPassword"
$content = $content -replace '(?m)^OIDC_CLIENT_SECRET=.*', "OIDC_CLIENT_SECRET=$oidcClientSecret"
# The backend reaches its own public URL for desktop sign-in (it POSTs to its own
# /v1/api/auth/sign-in/sso through the TLS terminator), so with a private CA it has
# to trust that CA or the whole sign-in answers 500 - "self signed certificate in
# certificate chain". Only when the file is actually there: pointing
# NODE_EXTRA_CA_CERTS at a missing path buys a warning and no trust, and a publicly
# signed certificate needs none.
if ($Tls -and (Test-Path (Join-Path $root "conf/certs/ca.crt"))) {
    $content = $content -replace '(?m)^VOLT_BACKEND_EXTRA_CA=.*', "VOLT_BACKEND_EXTRA_CA=/etc/volt/certs/ca.crt"
}
if ($Voltd) {
    # The backend's own TLS hop to voltd is made by Bun, whose root store knows
    # nothing about the pilot CA. Without this the roster call fails with "unable
    # to verify the first certificate" and no agent is ever published.
    $content = $content -replace '(?m)^VOLT_BACKEND_EXTRA_CA=.*', "VOLT_BACKEND_EXTRA_CA=/etc/volt/certs/ca.crt.pem"
}
Set-Content -Path $envPath -Value $content -NoNewline

# Point the realm's client at the SAME origin as PUBLIC_URL. Keycloak matches
# redirect_uri exactly, so a realm left on http://localhost:3000 refuses the SSO
# callback with "Invalid parameter: redirect_uri" on every host that is not the
# operator's own laptop — i.e. every real pilot. Matched on the URL's shape, not
# the literal localhost origin, so a second run with a new host still repoints it.
$realmPath = Join-Path $root "conf\keycloak\realm.json"
$realm = Get-Content $realmPath -Raw
$realm = $realm -replace '"https?://[^"]*/v1/api/auth/sso/callback/sso"', "`"$publicUrl/v1/api/auth/sso/callback/sso`""
$realm = $realm -replace '"https?://[^"]*/\*"', "`"$publicUrl/*`""
$realm = $realm -replace '"https?://[^"/]*"', "`"$publicUrl`""
$realm = $realm -replace '"secret": "[^"]*"', "`"secret`": `"$oidcClientSecret`""
# The seeded account's password. `"value"` appears exactly once in the realm, in that
# credential, so this stays correct on a second run as well.
$realm = $realm -replace '"value": "[^"]*"', "`"value`": `"$voltAdminPassword`""
Set-Content -Path $realmPath -Value $realm -NoNewline

if (-not $Tls) {
    # No terminator in front, so the SPA and Keycloak have to be reachable on the
    # LAN directly. Every other published port stays on loopback either way. The
    # template's line is rewritten rather than a second one appended: compose
    # would honour the last, but a file a human reads must not state it twice.
    $content = Get-Content $envPath -Raw
    $content = $content -replace '(?m)^VOLT_BIND_ADDR=.*', 'VOLT_BIND_ADDR=0.0.0.0'
    Set-Content -Path $envPath -Value $content -NoNewline
    Write-Host "NOTE: no -Tls, so web and Keycloak are published on 0.0.0.0 in plain HTTP."
}

Write-Host "Wrote .env (PUBLIC_URL=$publicUrl, KEYCLOAK_PUBLIC_URL=$keycloakPublicUrl)"
Write-Host "PowerSync reads its Postgres URIs and HS256 key from .env - nothing to edit."
Write-Host "Repointed conf\keycloak\realm.json's redirect URIs at $publicUrl and gave"
Write-Host "  the volt-app client a fresh secret (same value in .env and realm.json)."
Write-Host "AI provider key was left as-is — see .env comments."
Write-Host "The realm ships with ONE account: volt-admin, in group volt-admins."
Write-Host "  Password: $voltAdminPassword   (also VOLT_ADMIN_PASSWORD in .env)"
Write-Host "  Keycloak demands a new one at the first sign-in - this is not the final password."
Write-Host "Further accounts: the Keycloak admin console at $keycloakPublicUrl/admin"
Write-Host "  (user 'admin', password in .env), then put each one in volt-admins /"
Write-Host "  volt-avk / volt-kb as needed."

if ($Voltd) {
    # voltd agent auto-discovery: merge the overlay and name the gateway. The
    # backend reads these from .env (its env_file), so they must not also appear
    # in the compose `environment:` block — see docker-compose.voltd.yml.
    $voltdBlock = @"

# ============================================================
# voltd agent auto-discovery (added by gen-secrets.ps1 -Voltd)
# ============================================================

# Merge docker-compose.voltd.yml on top of docker-compose.yml for every
# ``docker compose`` call. COMPOSE_PATH_SEPARATOR is required: compose defaults
# it to ';' on Windows, which would read the ':' below as part of a file name.
COMPOSE_FILE=docker-compose.yml:docker-compose.voltd.yml
COMPOSE_PATH_SEPARATOR=:

# voltd's public ACP endpoint. Unset/empty = feature off (no agents published,
# no relay route). Must be wss:// unless it is loopback.
VOLTD_URL=wss://${PublicHost}:8443/acp

# The ``iss`` our access tokens carry and the base voltd fetches
# /.well-known/openid-configuration + /voltd/jwks from. MUST equal ``issuer``
# in voltd's [oidc.volt] block, including the /v1.
VOLTD_ISSUER=$publicUrl/v1

# Dotted path to the group claim Keycloak emits (the realm's Group Membership
# mapper writes ``groups``). Must equal ``claim_path`` in [oidc.volt].
VOLTD_GROUPS_CLAIM=groups
"@
    Add-Content -Path $envPath -Value $voltdBlock

    Write-Host "voltd enabled: VOLTD_URL=wss://${PublicHost}:8443/acp, VOLTD_ISSUER=$publicUrl/v1"
    Write-Host "  1) scripts\gen-voltd-keys.ps1   (ES256 keypair the tokens are signed with)"
    Write-Host "  2) copy certs\out\ca.crt.pem into conf\certs\  (Bun must trust voltd's leaf)"
    Write-Host "  3) on the voltd side: uncomment [oidc.volt], issuer = $publicUrl/v1"
}

if ($Tls) {
    Write-Host "TLS profile requested: put fullchain.pem + privkey.pem in conf\certs\ before 'up.ps1 -Tls'."
}
