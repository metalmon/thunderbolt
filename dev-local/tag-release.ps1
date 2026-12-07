# Tag the assembled master as a release.
#
# The fork does not bump versions. The number is whatever came in with the last
# upstream sync — `package.json` arrives from `main` and we stay level with it
# (see "Версия ровно за апстримом"). So a release here is one thing only: putting
# `v<version>` on the assembled master. `build-all.yml` does the rest — a tag
# matching `v*.*.*` builds every platform and attaches the bundles to a DRAFT
# GitHub Release.
#
# ⚠ The tag is pushed straight to the remote ref (`master:refs/tags/vX`) rather
# than created locally first. The local tag name is usually TAKEN: `git fetch
# origin` brings upstream's own `v0.1.176`, which points at upstream's commit.
# Creating ours locally would either collide or quietly shadow theirs; writing the
# remote ref leaves both repositories correct.
#
# Usage:  pwsh dev-local/tag-release.ps1          # tag master with its own version
#         pwsh dev-local/tag-release.ps1 -DryRun  # say what it would do

[CmdletBinding()]
param(
    [switch]$DryRun,
    [string]$Remote = 'fork'
)

$ErrorActionPreference = 'Stop'

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'master') {
    throw "Выпуск собирается из master, а сейчас $branch. Переключитесь и повторите."
}

if ((git status --porcelain --untracked-files=no)) {
    throw 'Дерево грязное. Выпуск ставится только на зафиксированное состояние.'
}

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if (-not $version) { throw 'Не прочитал версию из package.json.' }

# The rule, enforced rather than remembered: our version IS the upstream release
# that came in with the sync. A mismatch means someone bumped by hand, and the tag
# would then name a release that is not the one we assembled.
$upstream = (git show main:package.json | ConvertFrom-Json).version
if ($version -ne $upstream) {
    throw "master на $version, а main (апстрим) на $upstream. Форк версии не поднимает: сперва синхронизация, потом метка."
}

$tag = "v$version"
$head = (git rev-parse master).Trim()

$existing = (git ls-remote --tags $Remote $tag) -split "`t" | Select-Object -First 1
if ($existing) {
    if ($existing.Trim() -eq $head) {
        Write-Host "Метка $tag уже стоит ровно на этом коммите — делать нечего." -ForegroundColor Yellow
        return
    }
    throw "Метка $tag на $Remote уже существует и указывает на $($existing.Substring(0,9)), а master — $($head.Substring(0,9)). Опубликованные метки не двигаем: нужен следующий номер от апстрима."
}

Write-Host "Выпуск $tag -> $($head.Substring(0,9)) (удалённый: $Remote)" -ForegroundColor Cyan
if ($DryRun) {
    Write-Host 'Это была холостая проверка, ничего не отправлено.' -ForegroundColor Yellow
    return
}

git push $Remote "master:refs/tags/$tag"
if ($LASTEXITCODE -ne 0) { throw "Не удалось отправить метку $tag." }

Write-Host ''
Write-Host "Метка $tag отправлена. Дальше само:" -ForegroundColor Green
Write-Host '  * build-all.yml собирает Windows, Linux и Android по этой метке;'
Write-Host '  * бандлы прикладываются к ЧЕРНОВИКУ релиза — он намеренно черновик,'
Write-Host '    чтобы один прогон служил и приёмкой, и выпуском.'
Write-Host ''
Write-Host "Опубликовать, когда установщик проверен:" -ForegroundColor Cyan
Write-Host "  gh release edit $tag --repo metalmon/thunderbolt --draft=false"
