#Requires -Version 5.1
# Bring the pilot stack up. Usage: scripts\up.ps1 [-Tls]
param([switch]$Tls)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path ".env")) {
    Write-Error "No .env found - run scripts/gen-secrets.ps1 -Host <host> first."
    exit 1
}

# Ask compose which images THIS .env resolves to, rather than keeping a second
# list here: the two drifted once already, and the symptom was a kit refusing to
# start over an image name it no longer uses.
$requiredImages = docker compose config --images
if ($LASTEXITCODE -ne 0) { throw "docker compose config failed - check .env and docker-compose.yml" }
$missing = $false
foreach ($img in $requiredImages) {
    docker image inspect $img *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Error "MISSING image: $img - run scripts\load-images.ps1 first."
        $missing = $true
    }
}
if ($missing) { exit 1 }

# The committed realm carries a placeholder where the OIDC client secret belongs, and
# copying conf/.env.example to .env is a documented way to start - which would raise a
# stand whose backend authenticates to Keycloak with a secret published in this
# repository. gen-secrets replaces it; refusing here is what makes skipping it
# impossible rather than merely discouraged. (The shipped admin password is
# deliberately `admin`, and Keycloak demands a new one at the first sign-in.)
foreach ($placeholder in @("volt-dev-secret")) {
    if (Select-String -Path "conf/keycloak/realm.json" -Pattern $placeholder -SimpleMatch -Quiet) {
        Write-Error "conf/keycloak/realm.json still holds the shipped placeholder '$placeholder'. Run scripts/gen-secrets.ps1 -PublicHost <host> first - starting now would publish an account whose password is in the repository."
        exit 1
    }
}

$profileArgs = @()
if ($Tls) {
    $profileArgs = @("--profile", "tls")
    if (-not (Select-String -Path ".env" -Pattern '^VOLT_TLS_SERVER_NAME=.+' -Quiet)) {
        Write-Error "VOLT_TLS_SERVER_NAME is not set in .env - required for -Tls."
        exit 1
    }
    if (-not ((Test-Path "conf\certs\fullchain.pem") -and (Test-Path "conf\certs\privkey.pem"))) {
        Write-Error "conf\certs\fullchain.pem + privkey.pem are missing - required for -Tls (see README-pilot-tls.md)."
        exit 1
    }
    # A warning, not a refusal: a publicly signed certificate needs no extra CA.
    # With a private one it is not optional - desktop sign-in has the backend call
    # its own public URL, and an untrusted chain answers 500 there.
    if (-not (Select-String -Path ".env" -Pattern '^VOLT_BACKEND_EXTRA_CA=.+' -Quiet)) {
        Write-Host "note: VOLT_BACKEND_EXTRA_CA is empty. If this certificate is signed by your own CA," -ForegroundColor Yellow
        Write-Host "      put its ca.crt.pem (or ca.crt) in conf\certs\ and set the variable, or sign-in fails" -ForegroundColor Yellow
        Write-Host "      with 'self signed certificate in certificate chain'." -ForegroundColor Yellow
    }
}

docker compose -f docker-compose.yml @profileArgs up -d
if ($LASTEXITCODE -ne 0) { throw "docker compose up failed" }

$envVars = @{}
Get-Content ".env" | ForEach-Object {
    if ($_ -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $envVars[$Matches[1]] = $Matches[2] }
}

Write-Host ""
Write-Host "==> URLs"
Write-Host "App:       $($envVars['PUBLIC_URL'])"
Write-Host "Keycloak:  $($envVars['KEYCLOAK_PUBLIC_URL']) (admin console: /admin, user admin)"
Write-Host ""
Write-Host "==> OTP / magic-link (email is log-only in this kit)"
Write-Host "docker compose logs backend | Select-String -Pattern 'otp|magic'"
