import { getDb } from '../db/connection'

// Whitelist plutôt qu'une clé libre : le renderer ne doit pouvoir écrire que
// des clés d'état connues, pas n'importe quelle chaîne (défense en profondeur
// — un renderer compromis peut de toute façon déjà tout lire/écrire via les
// canaux légitimes, mais autant ne pas ouvrir un stockage clé/valeur arbitraire
// en plus).
//
// youtubeCookiesBrowser : nom du navigateur (parmi une liste fixe, cf.
// SettingsView.tsx) dont spotDL doit lire les cookies pour réduire les
// blocages anti-scraping YouTube (429 / "Sign in to confirm you're not a
// bot") — jamais activé par défaut, l'utilisateur doit le choisir
// explicitement. Voir spotdlRunner.ts::getYoutubeCookiesBrowser pour où et
// comment cette valeur est utilisée, et pourquoi ce n'est PAS un secret à
// protéger comme un token : c'est juste un NOM (ex. "chrome") qui dit à
// spotDL/yt-dlp où aller lire les cookies — les cookies eux-mêmes ne
// transitent jamais par cette app, ils restent dans le magasin chiffré du
// navigateur, lus directement par le process spotDL au moment du
// téléchargement.
// onboardingSource ('plugin' | 'local') : chemin choisi à l'écran 1 du
// wizard (OnboardingWizard.tsx) — 'local' ("Mes fichiers") débloque l'app
// sans jamais poser de Client ID/OAuth externe ; 'plugin' = connexion réussie
// à un plugin externe (Spotify aujourd'hui) (cf. le gating dans App.tsx).
// Absence de clé = profil créé avant ce champ (ou onboarding jamais
// terminé) ; le gating retombe alors sur la présence d'un Client ID, comme
// avant.
// artistImageProprietarySources ('on' | 'off') : autorise ou non les sources
// de portraits d'artiste dont les CGU encadrent l'usage commercial (Deezer,
// iTunes) — cf. artistAlbum.ts::fetchArtistImageUrl. Activé par défaut (clé
// absente = 'on') parce que sans elles la couverture mesurée le 29/07/2026
// plafonne à 65 % des artistes contre ~100 % avec ; le réglage existe pour
// pouvoir repasser l'app en 100 % sources ouvertes (MusicBrainz / Wikidata /
// Commons, licences CC) d'un seul geste le jour d'une distribution
// commerciale, sans retoucher le code.
export type AppStateKey =
  | 'playback'
  | 'theme'
  | 'youtubeCookiesBrowser'
  | 'onboardingSource'
  | 'artistImageProprietarySources'

// Stockage générique clé/valeur (JSON côté appelant) pour l'état d'UI à faire
// traverser les redémarrages — pour l'instant la reprise de la dernière
// lecture (étape 10) et le nom du navigateur pour les cookies YouTube
// (ci-dessus). Rien de sensible ici (pas de token/clé), donc pas besoin d'un
// chiffrement dédié au-delà de celui déjà appliqué à tout le fichier .db
// (SQLCipher, cf. db/connection.ts).
export function getAppState(key: AppStateKey): string | null {
  const row = getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setAppState(key: AppStateKey, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value)
}
