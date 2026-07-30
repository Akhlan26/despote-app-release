#!/usr/bin/env pwsh
# scripts/audit.ps1 — Déspote Hi-Fi
# Vérifie en < 30 s les invariants de sécurité listés dans docs/07_OUTILLAGE_AUDIT.md §2.
# Ne remplace ni le rituel des 5 failles, ni les tests manuels, ni un humain qui lit.
# Usage : powershell -ExecutionPolicy Bypass -File scripts/audit.ps1

Set-Location (Join-Path $PSScriptRoot '..')

$script:failed = $false

function Test-Ok([string]$msg) { Write-Host "[OK]   $msg" -ForegroundColor Green }
function Test-Warn([string]$msg) { Write-Host "[!]    $msg" -ForegroundColor Yellow }
function Test-Fail([string]$msg) { Write-Host "[FAIL] $msg" -ForegroundColor Red; $script:failed = $true }

# Lit le fichier ENTIER (pas ligne par ligne) pour qu'un appel/requête étalé
# sur plusieurs lignes ne passe pas sous le radar d'un grep mono-ligne.
function Get-RawMatchPaths {
  param([string]$Path, [string]$Pattern, [string]$ExcludeNameLike)
  Get-ChildItem -Path $Path -Recurse -Filter *.ts -ErrorAction SilentlyContinue |
    Where-Object { -not $ExcludeNameLike -or $_.Name -notlike $ExcludeNameLike } |
    ForEach-Object {
      if ((Get-Content -Raw -Path $_.FullName) -match $Pattern) { $_.FullName }
    }
}

Write-Host ('=' * 60)
Write-Host 'Déspote Hi-Fi — audit.ps1 (invariants de sécurité)'
Write-Host ('=' * 60)

# Checks 9/10 dépendent du registre npm. Lancés en tâche de fond ICI, en
# parallèle des checks 1-8 (greps locaux, quasi instantanés). Testé : 7
# `Start-Job { npm view ... }` séparés + 1 `npm audit` = 8 process spawns
# (chacun powershell -> npm.cmd -> node) tournant en même temps ne va PAS
# 8x plus vite que le total série sur cette machine (91 s -> 83 s à peine :
# probablement contention CPU/antivirus sur autant de process neufs à la
# fois) — donc un seul process Node fait les 7 lookups de dépréciation en
# HTTP concurrent DANS le même process (pas de re-spawn par dépendance),
# ramené à 2 process de fond au lieu de 8.
$sensitiveDeps = @('electron', 'electron-builder', '@electron/rebuild', '@napi-rs/keyring', 'better-sqlite3-multiple-ciphers', 'ssh2-sftp-client', 'music-metadata')

# Risques npm audit accepté sciemment (check 9) — une entrée = une décision
# humaine documentée, jamais un moyen de faire taire le check en douce.
# `reviewBy` dépassée => le risque redevient un [FAIL] tant qu'il n'est pas
# revalidé (nouvelle date) ou corrigé pour de vrai : un risque "accepté" qui
# ne se périme jamais est juste un [FAIL] déguisé en [OK] permanent.
$acceptedRisks = @(
  @{
    id      = 'GHSA-mh99-v99m-4gvg'
    package = 'brace-expansion'
    reason  = "DoS (crash memoire, pattern glob non borne) dans la chaine de build electron-builder (@electron/asar/glob/minimatch), jamais dans du code livre. Corriger forcerait soit electron-builder ^25 (regression 3-4 versions majeures), soit un override brace-expansion@5.x qui casse minimatch@3.x/5.x/9.x (verifie le 25/07 : nouvelle forme d'export incompatible, cf. Journal des ecarts 07_OUTILLAGE_AUDIT.md). Aucune entree utilisateur non fiable n'atteint ces patterns glob en build local -> risque reel quasi nul."
    reviewBy = '2026-10-25'
  }
)
$repoRoot = (Get-Location).Path
$auditJob = Start-Job -ArgumentList $repoRoot -ScriptBlock {
  param($root)
  Set-Location $root
  npm audit --json
}

# Fichier temporaire plutôt que `node -e "<script>"` : une chaîne contenant
# des guillemets imbriqués passée comme argument à un exe natif se fait mal
# ré-échapper par PowerShell (testé deux fois — les guillemets JSON internes
# disparaissaient avant d'atteindre node). Un chemin de fichier n'a pas ce
# problème.
$depsScriptPath = Join-Path ([System.IO.Path]::GetTempPath()) "despote-audit-deps-$PID.mjs"
$depsJsonArg = ($sensitiveDeps | ConvertTo-Json -Compress)
@"
const deps = $depsJsonArg;
const url = (n) => ``https://registry.npmjs.org/`${n.replace('/', '%2f')}``;
Promise.all(deps.map((d) =>
  fetch(url(d), { headers: { 'User-Agent': 'despote-audit' } })
    .then((r) => r.json())
    .then((j) => ({ name: d, deprecated: j.versions?.[j['dist-tags']?.latest]?.deprecated || null }))
    .catch((e) => ({ name: d, error: e.message }))
)).then((results) => console.log(JSON.stringify(results)));
"@ | Set-Content -Path $depsScriptPath -Encoding utf8
$depsJob = Start-Job -ArgumentList $depsScriptPath -ScriptBlock {
  param($scriptPath)
  node $scriptPath
}

# 1. Config Electron : contextIsolation / sandbox / nodeIntegration ----------
$mainPath = 'electron/main.ts'
if (-not (Test-Path $mainPath)) {
  Test-Warn "1. $mainPath introuvable — vérifier contextIsolation/sandbox/nodeIntegration manuellement (renommé/déplacé ?)"
} else {
  $mainContent = Get-Content $mainPath -Raw
  $problems = @()
  if ($mainContent -notmatch 'contextIsolation:\s*true') { $problems += 'contextIsolation:true absent' }
  if ($mainContent -notmatch 'sandbox:\s*true') { $problems += 'sandbox:true absent' }
  $nodeIntegrationHits = Get-ChildItem -Path electron -Recurse -Filter *.ts -ErrorAction SilentlyContinue |
    Select-String -Pattern 'nodeIntegration:\s*true'
  if ($nodeIntegrationHits) { $problems += "nodeIntegration:true trouvé ($($nodeIntegrationHits.Count) occurrence(s))" }
  # Même risque, autre surface : un <webview> côté renderer active nodeintegration
  # via un attribut HTML, invisible au grep ci-dessus qui ne regarde que electron/.
  $webviewHits = Get-ChildItem -Path src -Recurse -Include *.tsx, *.ts -ErrorAction SilentlyContinue |
    Select-String -Pattern '<webview[^>]*nodeintegration'
  if ($webviewHits) { $problems += "<webview nodeintegration> trouvé côté renderer ($($webviewHits.Count) occurrence(s))" }
  if ($problems.Count -gt 0) {
    Test-Fail "1. $($problems -join '; ')"
  } else {
    Test-Ok '1. contextIsolation:true + sandbox:true présents, nodeIntegration:true absent'
  }
}

# 2. CSP ----------------------------------------------------------------------
if (-not (Test-Path $mainPath)) {
  Test-Warn "2. $mainPath introuvable — vérifier la CSP manuellement"
} elseif ($mainContent -match 'Content-Security-Policy') {
  Test-Ok "2. Content-Security-Policy présente dans $mainPath"
} else {
  Test-Fail "2. Aucune Content-Security-Policy trouvée dans $mainPath"
}

# 3. Secrets dans le build (dist/ = renderer vite, dist-electron/ = main+preload
# compilés par vite-plugin-electron, app.asar = le vrai contenu packagé par
# electron-builder, cf. package.json build.files/asar — "out/" n'est produit
# par aucun script de ce repo et ne protège rien) -----------------------------
# release/ n'est PAS scanné en entier : testé en vrai sur ce repo, 1.6 Go /
# 346 fichiers (electron.exe, DLLs Chromium, 6 vieux installeurs .exe jamais
# nettoyés, locales, .pak) — aucun rapport avec le code de l'app, et le
# `Select-String -Recurse` dessus faisait passer le script de <1s à 80s+.
# Seul app.asar (le paquet réel de dist/+dist-electron/, cf. build.files)
# peut contenir du code à nous.
$buildTargets = @()
foreach ($d in @('dist', 'dist-electron')) { if (Test-Path $d) { $buildTargets += Get-ChildItem -Path $d -Recurse -File -ErrorAction SilentlyContinue } }
if (Test-Path 'release') { $buildTargets += Get-ChildItem -Path release -Recurse -Filter 'app.asar' -ErrorAction SilentlyContinue }
if ($buildTargets.Count -eq 0) {
  Test-Warn '3. dist/, dist-electron/ et release/**/app.asar absents — lance un build (npm run build / npm run dist) avant ce check'
} else {
  # dist-electron/ contient forcément le MOT refresh_token/client_secret (nom
  # de colonne SQL, clé JSON de la réponse Spotify, cf. tokenStore.ts) — grep
  # sur le nom seul crierait au loup en permanence. On ne flague que ce qui
  # ressemble à une VALEUR embarquée : le mot suivi de : ou = puis une chaîne
  # entre guillemets d'au moins 20 caractères (une vraie valeur de secret,
  # jamais une simple référence à un champ/une colonne).
  $secretHits = $buildTargets | Select-String -Pattern '(refresh_token|client_secret|api_key)[''"`]?\s*[:=]\s*[''"`][A-Za-z0-9_\-\.]{20,}[''"`]'
  if ($secretHits) {
    Test-Fail "3. Secret(s) potentiel(s) dans le build : $($secretHits.Count) occurrence(s), ex. $($secretHits[0].Path)"
  } else {
    Test-Ok "3. Aucune valeur refresh_token/client_secret/api_key embarquée trouvée dans dist/, dist-electron/, release/**/app.asar"
  }
}

# 4. Logs contenant un token ---------------------------------------------------
$tokenLogHits = Get-ChildItem -Path electron -Recurse -Filter *.ts -ErrorAction SilentlyContinue |
  Select-String -Pattern '(console\.log|logError)\([^)]*token'
if ($tokenLogHits) {
  Test-Warn "4. À vérifier à la main — possible log de token : $((($tokenLogHits | ForEach-Object { "$($_.Path):$($_.LineNumber)" }) -join ', '))"
} else {
  Test-Ok "4. Aucun console.log/logError suspect contenant 'token'"
}

# 5. Résidu safeStorage (migration keyring) ------------------------------------
$safeStorageHits = Get-ChildItem -Path electron -Recurse -Filter *.ts -ErrorAction SilentlyContinue |
  Select-String -Pattern 'safeStorage\.(encryptString|decryptString)'
if ($safeStorageHits) {
  Test-Warn "5. Résidu safeStorage trouvé — migration incomplète ou régression ? : $((($safeStorageHits | ForEach-Object { "$($_.Path):$($_.LineNumber)" }) -join ', '))"
} else {
  Test-Ok "5. Aucun résidu safeStorage.encryptString/decryptString"
}

# 6. Credential hors keyring (module 03) ---------------------------------------
$sourcesPath = 'electron/sources'
if (-not (Test-Path $sourcesPath)) {
  Test-Warn "6. $sourcesPath introuvable — vérifier manuellement"
} else {
  # Borné à l'intérieur d'UNE chaîne litérale passée à .prepare(...) (pas une
  # fenêtre de N caractères, qui déborderait sur un paramètre de fonction sans
  # rapport nommé "password" plus loin dans le fichier — testé, faux positif
  # réel sur sourceStore.ts avant ce resserrement).
  $credHits = Get-RawMatchPaths -Path $sourcesPath -Pattern '\.prepare\(\s*[''"`][^''"`]*(password|passphrase)[^''"`]*[''"`]'
  if ($credHits) {
    Test-Fail "6. password/passphrase référencé dans une requête SQL : $($credHits -join ', ')"
  } else {
    Test-Ok "6. Aucun password/passphrase dans une requête SQL sous $sourcesPath"
  }
}

# 7. Verrou add-only Spotify (module 05) ----------------------------------------
$spotifyPath = 'electron/spotify'
if (-not (Test-Path $spotifyPath)) {
  Test-Warn "7. $spotifyPath introuvable — vérifier manuellement"
} else {
  # Fenêtre de 40 caractères après "method:" (au lieu d'une seule ligne) pour
  # attraper un objet d'options fetch() étalé sur plusieurs lignes. Reste
  # aveugle à un verbe indirect via variable (method: someVar) — indétectable
  # par grep sans vraie analyse statique, limite acceptée du script.
  $deleteHits = Get-RawMatchPaths -Path $spotifyPath -Pattern 'method\s*:\s*[\s\S]{0,40}?[''"]DELETE[''"]'
  if ($deleteHits) {
    Test-Fail "7. Appel DELETE vers l'API Spotify détecté (verrou add-only violé) : $($deleteHits -join ', ')"
  } else {
    Test-Ok "7. Aucun appel DELETE vers l'API Spotify sous $spotifyPath"
  }
}

# 8. oauth_tokens hors périmètre backup (module 06) ------------------------------
$backupPath = 'electron/backup'
if (-not (Test-Path $backupPath)) {
  Test-Warn "8. $backupPath introuvable — vérifier manuellement"
} else {
  # Même resserrement qu'au check 6 : borné à l'intérieur d'une chaîne
  # litérale de .prepare(...), pas une fenêtre de N caractères.
  $oauthHits = Get-RawMatchPaths -Path $backupPath -Pattern '\.prepare\(\s*[''"`][^''"`]*oauth_tokens[^''"`]*[''"`]' -ExcludeNameLike '*.test.ts'
  if ($oauthHits) {
    Test-Fail "8. 'oauth_tokens' référencé dans $backupPath : $($oauthHits -join ', ')"
  } else {
    Test-Ok "8. Aucune référence à oauth_tokens dans $backupPath (hors tests)"
  }
}

# 9. Vulnérabilités connues -------------------------------------------------------
# Pas de --omit=dev : electron/electron-builder/@electron/rebuild sont en
# devDependencies mais SONT le runtime distribué — les exclure laisserait
# passer une CVE critique sur Electron lui-même sans jamais faire échouer ce check.
try {
  if (-not (Wait-Job $auditJob -Timeout 60)) {
    throw 'npm audit timed out after 60s'
  }
  $auditOut = Receive-Job $auditJob | Out-String
  Remove-Job $auditJob -Force
  $audit = $auditOut | ConvertFrom-Json
  if (-not $audit -or -not $audit.metadata -or -not $audit.metadata.vulnerabilities) {
    throw 'npm audit output missing metadata.vulnerabilities'
  }
  $vulns = $audit.metadata.vulnerabilities
  $high = 0; if ($vulns.high) { $high = [int]$vulns.high }
  $critical = 0; if ($vulns.critical) { $critical = [int]$vulns.critical }
  if (($high + $critical) -gt 0) {
    # Une alerte qui remonte peut être un risque déjà accepté (§ ci-dessus) —
    # collecte tous les identifiants GHSA réellement présents dans l'audit
    # (pas seulement le nom du paquet : deux CVE différentes sur le même
    # paquet ne doivent jamais se couvrir l'une l'autre par accident).
    $foundIds = @()
    foreach ($vulnProp in $audit.vulnerabilities.PSObject.Properties) {
      foreach ($via in $vulnProp.Value.via) {
        if ($via -is [System.Management.Automation.PSCustomObject] -and $via.url -match 'GHSA-[a-zA-Z0-9\-]+') {
          $foundIds += $matches[0]
        }
      }
    }
    $foundIds = $foundIds | Select-Object -Unique
    $acceptedIds = $acceptedRisks | ForEach-Object { $_.id }
    $unaccepted = $foundIds | Where-Object { $_ -notin $acceptedIds }

    if ($foundIds.Count -gt 0 -and $unaccepted.Count -eq 0) {
      $relevant = $acceptedRisks | Where-Object { $foundIds -contains $_.id }
      $expired = $relevant | Where-Object { (Get-Date) -gt [datetime]$_.reviewBy }
      if ($expired) {
        Test-Fail "9. npm audit : $critical critical / $high high — risque(s) accepté(s) EXPIRÉ(S), à revalider (nouvelle date) ou corriger : $(($expired | ForEach-Object { "$($_.id) (échéance $($_.reviewBy) dépassée)" }) -join '; ')"
      } else {
        Test-Warn "9. npm audit : $critical critical / $high high — entièrement couvert par un risque accepté documenté ($(($relevant | ForEach-Object { "$($_.id), à revoir avant le $($_.reviewBy)" }) -join '; '))"
      }
    } else {
      Test-Fail "9. npm audit : $critical critical / $high high — npm audit fix ou MAJ manuelle$(if ($unaccepted.Count -gt 0) { " (nouvelle(s) alerte(s) non couverte(s) par un risque accepté : $($unaccepted -join ', '))" })"
    }
  } else {
    Test-Ok '9. npm audit : rien en high/critical (toutes dépendances, y compris devDependencies)'
  }
} catch {
  Test-Warn '9. Sortie npm audit illisible — vérifier manuellement (npm audit)'
}

# 10. Dépendances sensibles dépréciées ---------------------------------------------
try {
  if (-not (Wait-Job $depsJob -Timeout 60)) {
    throw 'lookup registre npm trop lent (>60s)'
  }
  $depsOut = Receive-Job $depsJob | Out-String
  Remove-Job $depsJob -Force
  Remove-Item -Path $depsScriptPath -Force -ErrorAction SilentlyContinue
  $depsResults = $depsOut | ConvertFrom-Json
  if (-not $depsResults) { throw 'réponse vide du lookup registre npm' }
  $deprecatedFound = $false
  $depsUnreachable = @()
  foreach ($r in $depsResults) {
    if ($r.error) { $depsUnreachable += $r.name; continue }
    if ($r.deprecated) {
      Test-Warn "10. $($r.name) déprécié : $($r.deprecated)"
      $deprecatedFound = $true
    }
  }
  if ($depsUnreachable.Count -gt 0) {
    Test-Warn "10. Registre npm injoignable pour : $($depsUnreachable -join ', ') — vérifier manuellement"
  }
  if (-not $deprecatedFound -and $depsUnreachable.Count -eq 0) {
    Test-Ok "10. Aucune dépendance sensible dépréciée ($($sensitiveDeps -join ', '))"
  }
} catch {
  Test-Warn "10. Vérification des dépréciations impossible ($($_.Exception.Message)) — vérifier manuellement"
}

# 11. Zéro référence Spotify hors plugin (Phase 3, module 16 §6) ------------------
# Test décisif du principe directeur : le noyau ne contient aucune référence à
# Spotify. Toute occurrence hors plugins\ = [FAIL].
$spotifyHitsOutside = Get-ChildItem -Path electron,src -Recurse -Include *.ts,*.tsx,*.js,*.jsx -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch '\\plugins\\' } |
  Select-String -Pattern 'spotify' -SimpleMatch
if ($spotifyHitsOutside) {
  Test-Fail "11. spotify trouvé hors plugins\ — $($spotifyHitsOutside.Count) occurrence(s) : $(($spotifyHitsOutside | Select-Object -First 3 | ForEach-Object { "$($_.Path):$($_.LineNumber)" }) -join ', ')"
} else {
  Test-Ok '11. Aucune référence à Spotify hors plugins\'
}

# 12. Zéro code de téléchargement/scraping hors plugin ---------------------------
$dlPatterns = @('spotdl', 'yt-dlp', 'youtube')
$dlHitsOutside = @()
foreach ($pat in $dlPatterns) {
  $hits = Get-ChildItem -Path electron,src -Recurse -Include *.ts,*.tsx,*.js,*.jsx -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\plugins\\' } |
    Select-String -Pattern $pat -SimpleMatch
  if ($hits) { $dlHitsOutside += $hits }
}
if ($dlHitsOutside.Count -gt 0) {
  Test-Fail "12. spotdl/youtube/yt-dlp trouvé hors plugins\ — $($dlHitsOutside.Count) occurrence(s) : $(($dlHitsOutside | Select-Object -First 3 | ForEach-Object { "$($_.Path):$($_.LineNumber)" }) -join ', ')"
} else {
  Test-Ok '12. Aucun code spotdl/youtube/yt-dlp hors plugins\'
}

# 13. Zéro scraping de pages de paroles (même dans plugins\) --------------------
$lyricScrapeHits = Get-ChildItem -Path electron,src,plugins -Recurse -Include *.ts,*.tsx,*.js,*.jsx -ErrorAction SilentlyContinue |
  Select-String -Pattern 'genius\.com|musixmatch\.com'
if ($lyricScrapeHits) {
  Test-Fail "13. genius.com/musixmatch.com trouvé — $($lyricScrapeHits.Count) occurrence(s) (scraping de paroles exclu partout, y compris dans plugins\) : $(($lyricScrapeHits | Select-Object -First 3 | ForEach-Object { "$($_.Path):$($_.LineNumber)" }) -join ', ')"
} else {
  Test-Ok '13. Aucun scraping genius.com/musixmatch.com'
}

# 14. Build sans plugins\ (check d'intégration, pas un grep) ---------------------
# Coûteux en temps — réservé à la clôture de phase, pas au pre-push courant.
if (Test-Path 'plugins') {
  $pluginBackup = 'plugins_.hidden_'
  if (Test-Path $pluginBackup) {
    Test-Warn "14. $pluginBackup existe déjà (résidu d'un précédent run ?) — build sans plugins non testé"
  } else {
    try {
      Rename-Item 'plugins' $pluginBackup
      $buildResult = npm run build 2>&1
      if ($LASTEXITCODE -eq 0) {
        Test-Ok '14. Build réussit avec plugins\ temporairement renommé'
      } else {
        Test-Fail "14. Build ÉCHOUE sans plugins\ — le noyau dépend du dossier plugins\ (sortie npm : $($buildResult | Select-Object -Last 5 | Out-String))"
      }
    } catch {
      Test-Fail "14. Impossible de tester le build sans plugins\ : $($_.Exception.Message)"
    } finally {
      if (Test-Path $pluginBackup) { Rename-Item $pluginBackup 'plugins' -ErrorAction SilentlyContinue }
    }
  }
} else {
  Test-Ok '14. Dossier plugins\ absent — build déjà testé sans'
}

# Verdict --------------------------------------------------------------------
Write-Host ('=' * 60)
if ($script:failed) {
  Write-Host 'VERDICT : [FAIL] Au moins un invariant violé — corrige avant de push.' -ForegroundColor Red
} else {
  Write-Host 'VERDICT : [OK] Rien au rouge.' -ForegroundColor Green
}
Write-Host 'Rien au rouge ≠ solide — rituel des 5 failles et tests manuels toujours obligatoires.' -ForegroundColor Yellow

if ($script:failed) { exit 1 }
exit 0
