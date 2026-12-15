#!/usr/bin/env pwsh
# Подписывает выпускаемые файлы Windows сертификатом издателя Окта Плюс.
#
#   pwsh dev-local/sign-release.ps1 -Pfx D:\keys\publisher.pfx C:\pilot-kit\apps\Volt_0.1.176_x64-setup.exe
#   pwsh dev-local/sign-release.ps1 -Pfx D:\keys\publisher.pfx -Path C:\pilot-kit\apps   # все *.exe в каталоге
#
# Пароль спрашивается один раз, вводится скрыто и остаётся SecureString: в
# командную строку он не попадает — иначе лежал бы в списке процессов, в истории
# оболочки и в журнале Windows, откуда его видно любой учётной записи машины.
#
# ⚠ Штамп времени обязателен. Без него подпись перестанет проверяться в тот день,
#   когда истечёт сертификат; со штампом остаётся годной и после.
# ⚠ Контрольные суммы считаются ПОСЛЕ подписи — подпись меняет байты файла.
#   Страница раздачи считает их сама при перерисовке, руками ничего не нужно.
# Правила выпуска целиком: ~/.claude/code-signing.md

[CmdletBinding()]
param(
  # Файлы для подписи. Можно и каталог — тогда берутся все *.exe в нём.
  [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
  [string[]] $Path,

  # Сертификат издателя с закрытой половиной.
  [Parameter(Mandatory = $true)]
  [string] $Pfx,

  # Публичная служба штампов. Меняется, только если digicert недоступен.
  [string] $TimestampServer = 'http://timestamp.digicert.com'
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Pfx)) { throw "Нет файла сертификата: $Pfx" }
if (-not $Path) { throw 'Нечего подписывать: укажите файлы или каталог' }

# Каталог разворачивается в *.exe; отдельные файлы берутся как есть.
$targets = foreach ($p in $Path) {
  if (-not (Test-Path -LiteralPath $p)) { throw "Нет файла: $p" }
  if (Test-Path -LiteralPath $p -PathType Container) {
    Get-ChildItem -LiteralPath $p -Filter *.exe -File
  }
  else {
    Get-Item -LiteralPath $p
  }
}
if (-not $targets) { throw 'Ни одного *.exe не нашлось' }

Write-Host 'Будут подписаны:'
$targets | ForEach-Object { Write-Host "  $($_.FullName)" }

$password = Read-Host -Prompt "Пароль к $(Split-Path -Leaf $Pfx)" -AsSecureString
$cert = Get-PfxCertificate -FilePath $Pfx -Password $password
if (-not $cert.HasPrivateKey) { throw 'В сертификате нет закрытого ключа — подписать им нельзя' }
Write-Host "Издатель: $($cert.Subject)"
Write-Host "Годен до: $($cert.NotAfter.ToString('dd.MM.yyyy'))"
if ($cert.NotAfter -lt (Get-Date)) { throw 'Сертификат истёк — выпускать им нельзя' }

$failed = @()
foreach ($file in $targets) {
  Write-Host "`nПодписываю $($file.Name)"
  # -IncludeChain NotRoot кладёт в файл промежуточный сертификат, но не корень:
  # без промежуточного цепочка на машине заказчика не соберётся, а корень там и
  # так обязан лежать в хранилище — вкладывать его бессмысленно.
  $result = Set-AuthenticodeSignature -FilePath $file.FullName -Certificate $cert `
    -HashAlgorithm SHA256 -IncludeChain NotRoot -TimestampServer $TimestampServer

  # Проверяем не словом «подписал», а перечитыванием файла с диска.
  $check = Get-AuthenticodeSignature -FilePath $file.FullName
  $signer = $check.SignerCertificate
  $stamped = $null -ne $check.TimeStamperCertificate

  if (-not $signer) { $failed += "$($file.Name): подпись не легла ($($result.StatusMessage))"; continue }
  if (-not $stamped) { $failed += "$($file.Name): нет штампа времени"; continue }

  # ⚠ Статус `UnknownError`/`NotTrusted` здесь — норма, если на ЭТОЙ машине нет
  # нашего корня в доверенных: издатель закрытый. Это говорит о хранилище машины,
  # а не о подписи, поэтому в отказ не записывается — только отмечается.
  $trust = if ($check.Status -eq 'Valid') { 'цепочка проверяется' } else { "цепочка не проверена на этой машине ($($check.Status))" }
  Write-Host "  готово: $($signer.Subject.Split(',')[0]), штамп есть, $trust"
  Write-Host "  sha256: $((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLower())"
}

if ($failed) {
  Write-Host "`nНе подписано:" -ForegroundColor Red
  $failed | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  exit 1
}

Write-Host "`nДальше — выложить и перерисовать страницу раздачи:"
$targets | ForEach-Object { Write-Host "  scp `"$($_.FullName)`" ai:/opt/volt/apps/" }
Write-Host "  ssh ai 'docker exec volt-tls-1 sh /usr/local/bin/make-install-page.sh /srv/volt-apps /usr/share/nginx/install /etc/nginx/certs/ca.crt.pem'"
Write-Host 'Суммы на странице пересчитаются сами.'
