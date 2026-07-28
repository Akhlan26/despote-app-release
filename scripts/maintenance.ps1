# scripts/maintenance.ps1 — hygiène de début de session (cf. docs/07_OUTILLAGE_AUDIT.md §3).
# Enchaîne : security-check (deps) -> audit.ps1 (invariants) -> rappel spotdl
# (affiché, jamais exécuté automatiquement — une MAJ en plein download
# planifié serait une mauvaise surprise).
# Usage : npm run maintenance

Set-Location (Join-Path $PSScriptRoot '..')
$failed = $false

Write-Host "`n=== 1/3 npm run security-check ===" -ForegroundColor Cyan
npm run security-check
if ($LASTEXITCODE -ne 0) { $failed = $true }

Write-Host "`n=== 2/3 audit.ps1 ===" -ForegroundColor Cyan
powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'audit.ps1')
if ($LASTEXITCODE -ne 0) { $failed = $true }

Write-Host "`n=== 3/3 Rappel ===" -ForegroundColor Cyan
Write-Host "Pense à lancer 'pipx upgrade spotdl' à la main (pas automatique : une MAJ en plein download planifié serait une mauvaise surprise)." -ForegroundColor Yellow

if ($failed) { exit 1 }
exit 0
