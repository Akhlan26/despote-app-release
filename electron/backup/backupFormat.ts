// Forme du fichier despote-backup-v*.json + validation + transaction de
// restauration — module PUR (zéro dépendance getDb()/Electron, seulement le
// driver SQLite lui-même), volontairement séparé d'export.ts/restore.ts pour
// rester testable directement avec `node` (cf. backupErrors.test.ts), comme
// dedupEngine.ts/downloadErrors.ts.

import { existsSync } from 'node:fs'
import type Database from 'better-sqlite3-multiple-ciphers'

// Phase 3 — la version de schéma n'est plus une constante codée en dur : elle
// est lue depuis PRAGMA user_version (propriété exclusive du noyau) au moment
// de l'export. Le format de backup gagne core_schema_version (remplace
// l'ancien schema_version) et plugin_schema_versions (objet {pluginId: version}
// lu depuis la table plugin_schema_versions).
// Cf. 10_ARCHITECTURE_PLUGINS.md §6 et 16_BASCULE_ET_AUDIT.md §3.

export interface BackupData {
  schema_version?: number
  core_schema_version?: number
  plugin_schema_versions?: Record<string, number>
  exported_at: string
  profile_name: string
  artists: { id: number; name: string }[]
  albums: { id: number; artist_id: number; title: string; cover_path: string | null }[]
  tracks: {
    id: number
    album_id: number | null
    artist_id: number
    title: string
    duration_seconds: number | null
    file_path: string | null
    lyrics_path: string | null
    external_id: string | null
    added_at: string
    external_metadata_json: string | null
  }[]
  playlists: { id: number; name: string; external_id: string | null; created_at: string; cover_path: string | null }[]
  playlist_tracks: { playlist_id: number; track_id: number; position: number }[]
  liked_tracks: { track_id: number; added_at: string }[]
  dedup_dismissals: { track_a: number; track_b: number; dismissed_at: string }[]
  merged_external_ids: { external_id: string; merged_at: string }[]
  app_state: { key: string; value: string }[]
}

// Normalise un backup ancien format (schema_version à plat, noms de colonnes
// spotify_*) vers le format unifié actuel (external_id, external_metadata_json,
// merged_external_ids). Idempotent : un backup déjà au format unifié passe
// tel quel. Cf. 16_BASCULE_ET_AUDIT.md §3 (rétrocompatibilité).
export function normalizeBackupData(raw: Record<string, unknown>): BackupData {
  const hasCore = typeof raw.core_schema_version === 'number'
  const hasOld = typeof raw.schema_version === 'number'

  const data: Record<string, unknown> = { ...raw }

  // Normalise les noms de propriété Phase 2 → Phase 3
  if (Array.isArray(raw.merged_spotify_ids) && !Array.isArray(raw.merged_external_ids)) {
    data.merged_external_ids = (raw.merged_spotify_ids as Array<Record<string, unknown>>).map((r) => ({
      external_id: r.spotify_id ?? r.external_id,
      merged_at: r.merged_at,
    }))
  }

  if (Array.isArray(raw.tracks)) {
    data.tracks = (raw.tracks as Array<Record<string, unknown>>).map((t) => ({
      ...t,
      external_id: t.external_id ?? t.spotify_id ?? null,
      external_metadata_json: t.external_metadata_json ?? t.spotify_metadata_json ?? null,
    }))
  }

  if (Array.isArray(raw.playlists)) {
    data.playlists = (raw.playlists as Array<Record<string, unknown>>).map((p) => ({
      ...p,
      external_id: p.external_id ?? p.spotify_id ?? null,
    }))
  }

  // Version : core_schema_version prioritaire, repli sur schema_version
  if (!hasCore && hasOld) {
    data.core_schema_version = raw.schema_version
  }

  return data as unknown as BackupData
}

export function isBackupData(value: unknown): value is BackupData {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  // Accepte aussi bien l'ancien format (schema_version) que le nouveau
  // (core_schema_version). merged_spotify_ids est accepté comme alias
  // historique de merged_external_ids.
  const hasSchemaVersion =
    typeof v.schema_version === 'number' || typeof v.core_schema_version === 'number'
  const hasMerged = Array.isArray(v.merged_external_ids) || Array.isArray(v.merged_spotify_ids)
  return (
    hasSchemaVersion &&
    typeof v.exported_at === 'string' &&
    typeof v.profile_name === 'string' &&
    Array.isArray(v.artists) &&
    Array.isArray(v.albums) &&
    Array.isArray(v.tracks) &&
    Array.isArray(v.playlists) &&
    Array.isArray(v.playlist_tracks) &&
    Array.isArray(v.liked_tracks) &&
    Array.isArray(v.dedup_dismissals) &&
    hasMerged &&
    Array.isArray(v.app_state)
  )
}

// Remplace intégralement la bibliothèque du profil actif par celle du
// backup. Les DELETE s'appuient sur ON DELETE CASCADE (db/schema.ts) : vider
// playlists puis artists suffit à vider en cascade playlist_tracks, albums,
// tracks, liked_tracks et dedup_dismissals — merged_external_ids n'a pas de
// FK donc se vide à part. app_state n'est PAS vidée : ses clés hors export
// (youtubeCookiesBrowser, spotdl_ffmpeg_ready, backup_destination,
// last_backup_*) sont locales à cette machine et doivent survivre à la
// restauration ; seules les clés présentes dans le backup sont réécrites
// (upsert), le reste est laissé tel quel.
export function applyRestore(db: Database.Database, data: BackupData): void {
  const tx = db.transaction(() => {
    db.exec('DELETE FROM playlists')
    db.exec('DELETE FROM artists')
    db.exec('DELETE FROM merged_external_ids')

    const insertArtist = db.prepare('INSERT INTO artists (id, name) VALUES (?, ?)')
    for (const a of data.artists) insertArtist.run(a.id, a.name)

    const insertAlbum = db.prepare('INSERT INTO albums (id, artist_id, title, cover_path) VALUES (?, ?, ?, ?)')
    for (const a of data.albums) insertAlbum.run(a.id, a.artist_id, a.title, a.cover_path)

    const insertTrack = db.prepare(
      `INSERT INTO tracks (id, album_id, artist_id, title, duration_seconds, file_path, lyrics_path, external_id,
                            added_at, external_metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const t of data.tracks)
      insertTrack.run(
        t.id,
        t.album_id,
        t.artist_id,
        t.title,
        t.duration_seconds,
        t.file_path,
        t.lyrics_path,
        t.external_id,
        t.added_at,
        t.external_metadata_json,
      )

    const insertPlaylist = db.prepare(
      'INSERT INTO playlists (id, name, external_id, created_at, cover_path) VALUES (?, ?, ?, ?, ?)',
    )
    for (const p of data.playlists) insertPlaylist.run(p.id, p.name, p.external_id, p.created_at, p.cover_path)

    const insertPlaylistTrack = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)',
    )
    for (const pt of data.playlist_tracks) insertPlaylistTrack.run(pt.playlist_id, pt.track_id, pt.position)

    const insertLiked = db.prepare('INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?)')
    for (const l of data.liked_tracks) insertLiked.run(l.track_id, l.added_at)

    const insertDismissal = db.prepare(
      'INSERT INTO dedup_dismissals (track_a, track_b, dismissed_at) VALUES (?, ?, ?)',
    )
    for (const d of data.dedup_dismissals) insertDismissal.run(d.track_a, d.track_b, d.dismissed_at)

    const insertMerged = db.prepare('INSERT INTO merged_external_ids (external_id, merged_at) VALUES (?, ?)')
    for (const m of data.merged_external_ids) insertMerged.run(m.external_id, m.merged_at)

    const upsertAppState = db.prepare(
      `INSERT INTO app_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    for (const s of data.app_state) upsertAppState.run(s.key, s.value)
  })
  tx()
}

// "Profil vierge" = aucune bibliothèque à écraser (artists ET playlists
// vides — les deux racines de la hiérarchie FK). Détermine si une
// confirmation explicite d'écrasement est nécessaire.
export function isProfileEmpty(db: Database.Database): boolean {
  const artists = db.prepare('SELECT COUNT(*) AS c FROM artists').get() as { c: number }
  const playlists = db.prepare('SELECT COUNT(*) AS c FROM playlists').get() as { c: number }
  return artists.c === 0 && playlists.c === 0
}

export interface MergeResult {
  artistsAdded: number
  albumsAdded: number
  tracksAdded: number
  tracksMatched: number
  tracksSkippedTombstoned: number
  playlistsAdded: number
  playlistsMatched: number
  likedTracksAdded: number
  dedupDismissalsAdded: number
  filesUnreachable: number
}

// Fusionne le contenu d'un backup dans le profil ACTIF, sans rien effacer —
// contrairement à applyRestore ci-dessus (qui vide la bibliothèque puis
// réécrit les ids littéraux du backup, ce qui ne marche QUE parce que les
// tables sont vides). Ici elles ne le sont jamais : chaque ligne obtient un
// NOUVEL id auto-incrémenté, sauf correspondance EXACTE déjà locale (nom
// d'artiste/album, external_id de titre ou de playlist) — même règle
// d'identité que upsertArtist/upsertAlbum/upsertTrack/upsertPlaylist
// (import.ts), réimplémentée en ligne ici : ce module reste
// PUR (voir l'en-tête du fichier, aucun import de getDb()/Electron), donc
// pas d'import direct de ces helpers-là.
//
// Le SEUL rapprochement automatique de titres est une correspondance
    // external_id exacte (même objet externe, pas un "candidat") : même
// titre/artiste avec external_id différent ou absent crée deux lignes
// distinctes, qui remontent ensuite dans findDuplicates() (module 01) pour
// une revue humaine — jamais de fusion floue automatique (invariant
// CLAUDE.md "jamais d'auto-merge dédup, validation manuelle obligatoire").
//
// app_state n'est JAMAIS touché par une fusion (contrairement à
// applyRestore) : le external_client_id/theme/playback d'un tiers ne doit
// jamais écraser ceux du profil actif — même classe de risque que
// l'incident Opera GX (un réglage valide sur une machine, silencieusement
// cassant sur une autre).
export function applyMerge(db: Database.Database, data: BackupData): MergeResult {
  const result: MergeResult = {
    artistsAdded: 0,
    albumsAdded: 0,
    tracksAdded: 0,
    tracksMatched: 0,
    tracksSkippedTombstoned: 0,
    playlistsAdded: 0,
    playlistsMatched: 0,
    likedTracksAdded: 0,
    dedupDismissalsAdded: 0,
    filesUnreachable: 0,
  }

  const tx = db.transaction(() => {
    // Un chemin venu du backup d'un tiers pointe presque toujours vers SON
    // disque, pas celui-ci — vérifié avant d'être écrit, sinon un titre
    // "fusionné" se retrouverait marqué téléchargé pour un fichier absent
    // (aucun mécanisme de relink fantôme n'existe aujourd'hui, cf. Journal
    // des écarts de 06_MODULE_SAUVEGARDE.md).
    const checkPath = (path: string | null): string | null => {
      if (path === null) return null
      if (!existsSync(path)) {
        result.filesUnreachable++
        return null
      }
      return path
    }
    // file_path est en plus UNIQUE : un chemin par ailleurs valide (ex.
    // racine réseau partagée) mais déjà pris par un autre titre local doit
    // quand même laisser la ligne se créer, juste sans ce champ précis.
    const localFilePaths = new Set(
      (db.prepare('SELECT file_path FROM tracks WHERE file_path IS NOT NULL').all() as { file_path: string }[]).map(
        (r) => r.file_path,
      ),
    )
    const checkTrackFilePath = (path: string | null): string | null => {
      const checked = checkPath(path)
      if (checked === null) return null
      if (localFilePaths.has(checked)) {
        result.filesUnreachable++
        return null
      }
      localFilePaths.add(checked)
      return checked
    }

    // --- artists : identité par nom (comme upsertArtist) ---
    // Select-puis-insert plutôt qu'un ON CONFLICT(name) : artists.name n'est
    // plus UNIQUE depuis la migration v5 (module 04 — deux artistes
    // homonymes réels ne doivent plus fusionner), donc plus aucune contrainte
    // à cibler pour ON CONFLICT. Le backup n'exporte pas external_artist_id
    // (BackupData.artists ne porte que {id, name}) : la fusion reste donc
    // par nom ici, même limite qu'avant ce module — le rattrapage paresseux
    // (resolveExternalArtistId, artistAlbum.ts) reliera l'artiste à son id
    // externe au premier affichage de sa page, depuis external_metadata_json
    // déjà présent sur les tracks fusionnés.
    const artistIdMap = new Map<number, number>()
    const selectArtistByName = db.prepare('SELECT id FROM artists WHERE name = ?')
    const insertArtist = db.prepare('INSERT INTO artists (name) VALUES (?)')
    for (const a of data.artists) {
      const existing = selectArtistByName.get(a.name) as { id: number } | undefined
      let artistRowId: number
      if (existing) {
        artistRowId = existing.id
      } else {
        artistRowId = Number(insertArtist.run(a.name).lastInsertRowid)
        result.artistsAdded++
      }
      artistIdMap.set(a.id, artistRowId)
    }

    // --- albums : identité par (artist_id, title) (comme upsertAlbum) ---
    const albumIdMap = new Map<number, number>()
    const insertAlbum = db.prepare(
      'INSERT INTO albums (artist_id, title, cover_path) VALUES (?, ?, ?) ON CONFLICT(artist_id, title) DO NOTHING',
    )
    const selectAlbum = db.prepare('SELECT id FROM albums WHERE artist_id = ? AND title = ?')
    const enrichAlbumCover = db.prepare('UPDATE albums SET cover_path = COALESCE(cover_path, ?) WHERE id = ?')
    for (const al of data.albums) {
      const artistId = artistIdMap.get(al.artist_id)
      if (artistId === undefined) continue // backup incohérent (artiste absent) : ignoré défensivement
      const cover = checkPath(al.cover_path)
      const info = insertAlbum.run(artistId, al.title, cover)
      let albumRowId: number
      if (info.changes > 0) {
        albumRowId = Number(info.lastInsertRowid)
        result.albumsAdded++
      } else {
        albumRowId = (selectAlbum.get(artistId, al.title) as { id: number }).id
        enrichAlbumCover.run(cover, albumRowId)
      }
      albumIdMap.set(al.id, albumRowId)
    }

    // --- tracks : seule correspondance automatique = external_id exact ---
    const trackIdMap = new Map<number, number>()
    const isTombstoned = db.prepare('SELECT 1 FROM merged_external_ids WHERE external_id = ?')
    const insertTrack = db.prepare(
      `INSERT INTO tracks (album_id, artist_id, title, duration_seconds, file_path, lyrics_path, external_id, added_at, external_metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(external_id) DO NOTHING`,
    )
    const selectTrackByExternalId = db.prepare('SELECT id FROM tracks WHERE external_id = ?')
    const enrichTrack = db.prepare(
      `UPDATE tracks SET
         file_path = COALESCE(file_path, ?),
         lyrics_path = COALESCE(lyrics_path, ?),
         external_metadata_json = COALESCE(external_metadata_json, ?)
       WHERE id = ?`,
    )
    for (const t of data.tracks) {
      if (t.external_id !== null && isTombstoned.get(t.external_id)) {
        result.tracksSkippedTombstoned++
        continue // absorbé par une fusion de doublons locale : ne pas ressusciter
      }
      const albumId = t.album_id !== null ? albumIdMap.get(t.album_id) ?? null : null
      const artistId = artistIdMap.get(t.artist_id)
      if (artistId === undefined) continue // backup incohérent (artiste absent) : ignoré défensivement

      const filePath = checkTrackFilePath(t.file_path)
      const lyricsPath = filePath !== null ? checkPath(t.lyrics_path) : null

      const info = insertTrack.run(
        albumId,
        artistId,
        t.title,
        t.duration_seconds,
        filePath,
        lyricsPath,
        t.external_id,
        t.added_at,
        t.external_metadata_json,
      )
      let trackRowId: number
      if (info.changes > 0) {
        trackRowId = Number(info.lastInsertRowid)
        result.tracksAdded++
      } else {
        // Conflit possible seulement si external_id n'était pas null (SQLite
        // tolère plusieurs NULL sur une colonne UNIQUE) : même titre externe
        // déjà présent localement, identité non ambiguë.
        trackRowId = (selectTrackByExternalId.get(t.external_id) as { id: number }).id
        enrichTrack.run(filePath, lyricsPath, t.external_metadata_json, trackRowId)
        result.tracksMatched++
      }
      trackIdMap.set(t.id, trackRowId)
    }

    // --- playlists : identité par external_id exact (comme upsertPlaylist) ---
    const playlistIdMap = new Map<number, number>()
    // position dans data.playlist_tracks est relative à CETTE playlist telle
    // qu'indexée par le backup (0-based) — correcte telle quelle pour une
    // playlist nouvellement créée (rien à décaler), mais collisionnerait avec
    // l'ordre local existant d'une playlist déjà présente (matched) : décalage
    // = position locale la plus haute + 1 au moment de la fusion, jamais 0
    // pour ce cas. playlist_tracks.position n'a pas de contrainte UNIQUE (cf.
    // db/schema.ts) donc rien ne planterait sans ce décalage — seul l'ordre
    // affiché deviendrait incohérent (positions à égalité entre un titre
    // local et un titre fusionné).
    const positionOffset = new Map<number, number>()
    const maxLocalPosition = db.prepare(
      'SELECT COALESCE(MAX(position), -1) AS m FROM playlist_tracks WHERE playlist_id = ?',
    )
    const insertPlaylist = db.prepare(
      `INSERT INTO playlists (name, external_id, created_at, cover_path) VALUES (?, ?, ?, ?)
       ON CONFLICT(external_id) DO NOTHING`,
    )
    const selectPlaylistByExternalId = db.prepare('SELECT id FROM playlists WHERE external_id = ?')
    const enrichPlaylistCover = db.prepare('UPDATE playlists SET cover_path = COALESCE(cover_path, ?) WHERE id = ?')
    for (const p of data.playlists) {
      const cover = checkPath(p.cover_path)
      const info = insertPlaylist.run(p.name, p.external_id, p.created_at, cover)
      let playlistRowId: number
      if (info.changes > 0) {
        playlistRowId = Number(info.lastInsertRowid)
        result.playlistsAdded++
        positionOffset.set(playlistRowId, 0) // rien de local à décaler
      } else {
        playlistRowId = (selectPlaylistByExternalId.get(p.external_id) as { id: number }).id
        enrichPlaylistCover.run(cover, playlistRowId)
        result.playlistsMatched++
        positionOffset.set(playlistRowId, (maxLocalPosition.get(playlistRowId) as { m: number }).m + 1)
      }
      playlistIdMap.set(p.id, playlistRowId)
    }
    // Pas de dédup de playlists par nom (playlists.name n'est pas UNIQUE) :
    // deux playlists locales/backup homonymes coexisteront après fusion —
    // limitation connue, à afficher côté UI plutôt qu'à bricoler un
    // rapprochement flou par nom.

    // --- playlist_tracks : ré-application des liens, jamais l'ordre existant écrasé ---
    const insertPlaylistTrack = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?) ON CONFLICT(playlist_id, track_id) DO NOTHING',
    )
    for (const pt of data.playlist_tracks) {
      const playlistId = playlistIdMap.get(pt.playlist_id)
      const trackId = trackIdMap.get(pt.track_id)
      if (playlistId === undefined || trackId === undefined) continue // titre tombstoné ou backup incohérent
      insertPlaylistTrack.run(playlistId, trackId, pt.position + (positionOffset.get(playlistId) ?? 0))
    }

    // --- liked_tracks : garde la date de like locale si déjà liké ---
    const insertLiked = db.prepare(
      'INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?) ON CONFLICT(track_id) DO NOTHING',
    )
    for (const l of data.liked_tracks) {
      const trackId = trackIdMap.get(l.track_id)
      if (trackId === undefined) continue
      const info = insertLiked.run(trackId, l.added_at)
      if (info.changes > 0) result.likedTracksAdded++
    }

    // --- dedup_dismissals : remap puis même règle d'ordre que dismissPair ---
    const insertDismissal = db.prepare(
      'INSERT OR IGNORE INTO dedup_dismissals (track_a, track_b, dismissed_at) VALUES (?, ?, ?)',
    )
    for (const d of data.dedup_dismissals) {
      const a = trackIdMap.get(d.track_a)
      const b = trackIdMap.get(d.track_b)
      if (a === undefined || b === undefined || a === b) continue
      const info = insertDismissal.run(Math.min(a, b), Math.max(a, b), d.dismissed_at)
      if (info.changes > 0) result.dedupDismissalsAdded++
    }

    // --- merged_external_ids : union simple, pas de FK à remapper ---
    const insertMerged = db.prepare('INSERT OR IGNORE INTO merged_external_ids (external_id, merged_at) VALUES (?, ?)')
    for (const m of data.merged_external_ids) {
      insertMerged.run(m.external_id, m.merged_at)
    }

    // app_state : délibérément jamais touché en fusion — voir le commentaire
    // au-dessus de cette fonction.
  })
  tx()

  return result
}
