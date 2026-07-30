import { useEffect, useState } from 'react'
import { Music, Mic2, Clock, ListMusic, FileText, Calendar } from 'lucide-react'

interface PlaybackStats {
  fullListens: number
  totalPlays: number
  totalListeningSeconds: number
  distinctArtists: number
  lrcEdited: number
  firstListenAt: string | null
}

function formatHours(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  if (hours === 0) return `${minutes} min`
  if (minutes === 0) return `${hours} h`
  return `${hours} h ${minutes} min`
}

function formatFirstListen(iso: string | null): string {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
  } catch {
    return iso
  }
}

export default function AchievementsView() {
  const [stats, setStats] = useState<PlaybackStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.despote
      .getPlaybackStats()
      .then(setStats)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
  }, [])

  if (error) {
    return <div className="settings-section"><p className="small-text">Erreur : {error}</p></div>
  }

  if (!stats) {
    return (
      <div className="settings-section">
        <p className="small-text">Chargement…</p>
      </div>
    )
  }

  const cards = [
    { label: 'Écoutes complètes', value: stats.fullListens.toString(), icon: Music, hint: 'Titres écoutés ≥ 30 s' },
    { label: 'Lectures totales', value: stats.totalPlays.toString(), icon: ListMusic, hint: 'Tous les lancements' },
    { label: 'Temps d\'écoute', value: formatHours(stats.totalListeningSeconds), icon: Clock, hint: null },
    { label: 'Artistes distincts', value: stats.distinctArtists.toString(), icon: Mic2, hint: 'Artistes écoutés ≥ 30 s' },
    { label: 'Paroles éditées', value: stats.lrcEdited.toString(), icon: FileText, hint: 'Fichiers .lrc complétés' },
    { label: 'Première écoute', value: formatFirstListen(stats.firstListenAt), icon: Calendar, hint: null },
  ]

  return (
    <div style={{ padding: '2rem', maxWidth: 800 }}>
      <h2 style={{ marginBottom: '1.5rem' }}>Succès &amp; progression</h2>
      {stats.totalPlays === 0 ? (
        <p className="small-text">
          Aucune écoute enregistrée pour l'instant. Lance un titre et écoute-le jusqu'au bout pour commencer.
        </p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '1rem' }}>
          {cards.map(({ label, value, icon: Icon, hint }) => (
            <div key={label} className="card" style={{ padding: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <Icon size={18} style={{ opacity: 0.6 }} />
                <span className="small-text" style={{ margin: 0 }}>{label}</span>
              </div>
              <div style={{ fontSize: '1.6rem', fontWeight: 600 }}>{value}</div>
              {hint && <div className="small-text" style={{ marginTop: '0.25rem' }}>{hint}</div>}
            </div>
          ))}
        </div>
      )}
      <p className="small-text" style={{ marginTop: '2rem', opacity: 0.5 }}>
        Ces statistiques sont strictement locales — aucune donnée n'est envoyée ni comparée entre utilisateurs.
      </p>
    </div>
  )
}
