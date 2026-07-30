import { getDb } from '../db/connection'

// Whitelist plutôt qu'une clé libre : le renderer ne doit pouvoir écrire que
// des clés d'état connues, pas n'importe quelle chaîne (défense en profondeur
// — un renderer compromis peut de toute façon déjà tout lire/écrire via les
// canaux légitimes, mais autant ne pas ouvrir un stockage clé/valeur arbitraire
// en plus).
//
// youtubeCookiesBrowser est désormais stocké sous plugin_config:<id_plugin>:youtubeCookiesBrowser,
// lu/écrit par le plugin via plugins:getPreActivationConfig/setPreActivationConfig
// (cf. migration noyau v12 qui renomme la ligne existante).
// onboardingSource ('plugin' | 'local') : chemin choisi à l'écran 1 du
// wizard (OnboardingWizard.tsx) — 'local' ("Mes fichiers") débloque l'app
// sans jamais poser de Client ID/OAuth externe ; 'plugin' = connexion réussie
// à un plugin externe (cf. le gating dans App.tsx).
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
  | 'onboardingSource'
  | 'artistImageProprietarySources'

// Stockage générique clé/valeur (JSON côté appelant) pour l'état d'UI à faire
// traverser les redémarrages — reprise de la dernière lecture (étape 10),
// état de l'onboarding, sources propriétaires de portraits d'artiste. Rien de sensible ici (pas de token/clé), donc pas besoin d'un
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
