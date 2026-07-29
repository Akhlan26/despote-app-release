import { getDb } from '../db/connection'

export interface ArtistSummary {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
}

export function listArtists(): ArtistSummary[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT
         a.id AS id, a.name AS name,
         count(t.id) AS trackCount,
         count(CASE WHEN t.file_path IS NOT NULL THEN 1 END) AS downloadedCount
       FROM artists a
       JOIN tracks t ON t.artist_id = a.id
       GROUP BY a.id
       ORDER BY a.name`,
    )
    .all() as ArtistSummary[]
}

export {
  getArtistImageFile,
  getArtistImageFileFast,
  getArtistImageCredit,
  getArtistCustomImage,
  setArtistCustomImage,
  removeArtistCustomImage,
  refreshArtistImage,
  syncAllArtistImages,
  isArtistImageSyncing,
  requestArtistImageSyncStop,
  fetchCoverArtArchive,
  artistPortraitFallbackForAlbum,
  ensureArtistMbid,
  getUserArtistOverride,
  setUserArtistOverride,
  removeUserArtistOverride,
  getUserAlbumOverride,
  setUserAlbumOverride,
  removeUserAlbumOverride,
} from './coreMetadata'

export type {
  ArtistImageAttribution,
  ArtistImageSource,
  ArtistImageSyncProgress,
  ArtistImageSyncResult,
} from './coreMetadata'
