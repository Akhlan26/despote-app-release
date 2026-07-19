#!/usr/bin/env node
// scripts/security-check.mjs — Déspote Hi-Fi
// À lancer à chaque nouvelle session/étape (cf. CLAUDE.md "Hygiène des dépendances").
// Ne remplace ni /security-review, ni le rituel des 5 failles, ni les tests manuels §7.
// Détecte le gaspillage évident : CVE connues, deps dépréciées, retards de version.
//
// Usage : node scripts/security-check.mjs   (ou : npm run security-check)

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Deps où une version dépréciée / abandonnée est un vrai risque (pas juste du bruit).
const SENSITIVE = [
  "electron", "electron-builder", "@electron/rebuild",
  "keytar", "@napi-rs/keyring",
  "better-sqlite3-multiple-ciphers", "better-sqlite3", "sqlite3",
  "node-fetch", "axios", "express",
];

const AUDIT_LEVEL = "high"; // seuil qui fait échouer le script : high|critical

let failed = false;
const line = (c = "─") => console.log(c.repeat(60));

function run(cmd) {
  // On capture sans jeter : npm audit/outdated sortent en code ≠ 0 sur findings,
  // ce qui n'est pas une erreur d'exécution. On décide nous-mêmes du verdict.
  try {
    return { out: execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
  } catch (e) {
    return { out: (e.stdout || "") + (e.stderr || ""), code: e.status ?? 1 };
  }
}

// 1) Vulnérabilités connues -----------------------------------------------
line("═");
console.log("1/3  npm audit (seuil d'échec : " + AUDIT_LEVEL + ")");
line();
const audit = run("npm audit --json");
try {
  const j = JSON.parse(audit.out);
  const v = j.metadata?.vulnerabilities ?? {};
  console.log(
    `  info:${v.info||0}  low:${v.low||0}  moderate:${v.moderate||0}` +
    `  high:${v.high||0}  critical:${v.critical||0}`
  );
  if ((v.high || 0) + (v.critical || 0) > 0) {
    failed = true;
    console.log("  ✗ Vulnérabilités high/critical présentes → `npm audit fix` ou MAJ manuelle.");
  } else {
    console.log("  ✓ Rien en high/critical.");
  }
} catch {
  console.log("  ! Sortie audit illisible :\n" + audit.out.slice(0, 500));
}

// 2) Deps sensibles dépréciées / vieilles ---------------------------------
line("═");
console.log("2/3  Deps sensibles : dépréciation + date de publication");
line();
let pkg;
try {
  pkg = JSON.parse(readFileSync("package.json", "utf8"));
} catch {
  console.log("  ! package.json introuvable — lance le script depuis la racine du repo.");
  process.exit(2);
}
const installed = { ...pkg.dependencies, ...pkg.devDependencies };
const present = SENSITIVE.filter((p) => p in installed);
if (present.length === 0) {
  console.log("  (aucune dep de la liste sensible présente pour l'instant)");
}
for (const p of present) {
  const dep = run(`npm view ${p} deprecated --silent`).out.trim();
  const times = run(`npm view ${p} time --json --silent`).out.trim();
  let last = "?";
  try {
    const t = JSON.parse(times);
    last = t.modified || Object.keys(t).filter((k) => k !== "created").pop() || "?";
  } catch {}
  const ageDays = last !== "?" ? Math.floor((Date.now() - Date.parse(last)) / 864e5) : null;
  const stale = ageDays !== null && ageDays > 730; // > 2 ans
  const flag = dep ? "✗ DÉPRÉCIÉ" : stale ? "⚠ vieux (>2 ans)" : "✓";
  if (dep || stale) failed = failed || !!dep; // la dépréciation d'une dep sensible fait échouer
  console.log(`  ${flag}  ${p}  (dernière publi : ${last})`);
  if (dep) console.log(`         → ${dep}`);
}

// 3) Retards de version (info, ne fait pas échouer) -----------------------
line("═");
console.log("3/3  npm outdated (info)");
line();
const outdated = run("npm outdated");
console.log(outdated.out.trim() || "  ✓ Tout est à jour.");

// Verdict -----------------------------------------------------------------
line("═");
if (failed) {
  console.log("VERDICT : ✗ À traiter (high/critical ou dep sensible dépréciée).");
  console.log("Rappel : ce script ne détecte que l'évident. Le vrai gate reste");
  console.log("/security-review + rituel des 5 failles (CLAUDE.md §Méthode de dev).");
  process.exit(1);
}
console.log("VERDICT : ✓ Rien ne clignote au rouge — mais ≠ 'c'est solide'.");
console.log("Enchaîne selon la nature du changement (cf. Workflow outils d'audit).");
