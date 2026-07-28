# scripts/install-hooks.ps1 — installe le hook Git pre-push (audit.ps1).
# cf. docs/07_OUTILLAGE_AUDIT.md §4 : pre-push, pas pre-commit (30 s à chaque
# commit, tu le désactiverais en une semaine).
# N'écrase jamais un hook pre-push existant qui ne vient pas de ce script.
# Usage : powershell -ExecutionPolicy Bypass -File scripts/install-hooks.ps1

Set-Location (Join-Path $PSScriptRoot '..')

$marker = 'despote-audit-hook'
# --git-path respecte core.hooksPath si configuré ; --git-dir + 'hooks/'
# codé en dur ignore ce réglage et écrirait le hook dans un dossier que git
# ne consulte jamais tout en annonçant [OK] — faux succès.
$hooksDir = (git rev-parse --git-path hooks).Trim()
if (-not (Test-Path $hooksDir)) { New-Item -ItemType Directory -Path $hooksDir -Force | Out-Null }
$hookPath = Join-Path $hooksDir 'pre-push'

if ((Test-Path $hookPath) -and -not (Select-String -Path $hookPath -Pattern $marker -SimpleMatch -Quiet)) {
  Write-Host "[!] $hookPath existe déjà et n'a pas été créé par ce script — rien touché." -ForegroundColor Yellow
  Write-Host '    Ajoute manuellement dans ce hook : powershell -ExecutionPolicy Bypass -File scripts/audit.ps1'
  exit 1
}

$content = @'
#!/bin/sh
# despote-audit-hook - installe par scripts/install-hooks.ps1, cf. docs/07_OUTILLAGE_AUDIT.md paragraphe 4.
powershell -ExecutionPolicy Bypass -File scripts/audit.ps1
exit $?
'@

# -Encoding ascii : un BOM avant le shebang (ce que ferait -Encoding utf8 en
# PowerShell 5.1) empêche sh de reconnaître "#!/bin/sh" et casse le hook.
Set-Content -Path $hookPath -Value $content -NoNewline -Encoding ascii
Write-Host "[OK] pre-push installé -> $hookPath" -ForegroundColor Green
