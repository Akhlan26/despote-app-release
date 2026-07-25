import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Pause, Play, Trash2 } from 'lucide-react'
import { formatDuration } from '../lib/format'
import { toFileUrl } from '../hooks/usePlayback'

// Types dérivés du contrat d'API exposé (window.despote), pas importés depuis
// electron/ : le renderer ne doit jamais référencer un module du main process,
// même en type-only — selon le toolchain dev, un tel import peut tirer du code
// Node/Electron (better-sqlite3…) dans le bundle renderer. La source de vérité
// reste preload.ts (DespoteAPI), donc ces types suivent automatiquement.
type DedupCandidate = Awaited<ReturnType<typeof window.despote.findDuplicates>>[number]
type DedupSide = DedupCandidate['a']

// Durée de la pré-écoute (doc §2 : 30 s de chaque fichier).
const PREVIEW_SECONDS = 30

// Clé stable d'une paire (a<b garanti côté moteur) pour les listes React.
const pairKey = (p: DedupCandidate) => `${p.a.id}:${p.b.id}`

interface DuplicatesViewProps {
  // Un titre vient d'être absorbé (supprimé) par une fusion : App rafraîchit
  // ses listes/compteurs et retire l'id de la file de lecture, exactement
  // comme après une suppression de titre.
  onMerged: (droppedId: number) => void
  // Retour vers Réglages (d'où cette vue est ouverte).
  onBack: () => void
  // Volume courant du lecteur principal (0..1) : la pré-écoute démarre au même
  // niveau plutôt qu'à fond (1.0 par défaut d'un <audio> neuf).
  volume: number
  // Baisse en fondu puis met en pause le lecteur principal s'il joue (renvoie
  // true si une lecture a effectivement été interrompue) — pour ne jamais
  // superposer une pré-écoute à la lecture en cours. Symétrique de
  // onUnduckMainPlayer, appelé quand la pré-écoute s'arrête.
  onDuckMainPlayer: () => boolean
  onUnduckMainPlayer: () => void
}

// Liste de revue des doublons potentiels (module 01). Toutes les paires sont
// affichées d'un coup pour une gestion rapide ; rien n'est fusionné sans une
// action explicite de l'utilisateur (doc §1).
export default function DuplicatesView({
  onMerged,
  onBack,
  volume,
  onDuckMainPlayer,
  onUnduckMainPlayer,
}: DuplicatesViewProps) {
  const [pairs, setPairs] = useState<DedupCandidate[] | null>(null) // null = pas encore analysé
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  // Que faire du fichier du titre NON conservé : corbeille (récupérable) par
  // défaut, ou conserver l'orphelin. Global à toute la liste pour aller vite.
  const [fileAction, setFileAction] = useState<'trash' | 'keep'>('trash')

  const previewRef = useRef<HTMLAudioElement>(null)
  const [previewingId, setPreviewingId] = useState<number | null>(null)
  // true si la pré-écoute en cours a mis le lecteur principal en pause (donc
  // doit le reprendre en s'arrêtant) — false si rien ne jouait à ce moment-là.
  const duckedRef = useRef(false)

  // Fonction volontairement PAS mémoïsée (useCallback) : elle n'est jamais
  // passée à un enfant memo, seulement appelée en interne. La mémoïser avait
  // provoqué un vrai bug (cf. Journal du module) — sa dépendance à
  // onUnduckMainPlayer (recréé à chaque rendu de usePlayback, ~4x/s pendant
  // la lecture) rendait analyze() instable, ce qui relançait l'effet de
  // montage en boucle.
  function stopPreview() {
    previewRef.current?.pause()
    setPreviewingId(null)
    if (duckedRef.current) {
      duckedRef.current = false
      onUnduckMainPlayer()
    }
  }

  // Si l'utilisateur quitte cette vue (bouton Retour) pendant qu'une
  // pré-écoute joue, le lecteur principal doit quand même reprendre — sans ce
  // nettoyage il resterait en pause indéfiniment (stopPreview n'aurait jamais
  // été appelé).
  useEffect(() => {
    return () => {
      previewRef.current?.pause()
      if (duckedRef.current) onUnduckMainPlayer()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Même raison : pas de useCallback, appelée uniquement en interne (bouton
  // "Relancer l'analyse" et l'effet de montage juste en dessous).
  function analyze() {
    stopPreview()
    setAnalyzing(true)
    setError(null)
    window.despote
      .findDuplicates()
      .then((found) => setPairs(found))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setAnalyzing(false))
  }

  // Analyse au premier affichage de la vue UNIQUEMENT (comme les autres vues
  // chargent leurs données au montage) : deps [] intentionnel, pas [analyze] —
  // analyze n'est plus mémoïsée (cf. commentaire ci-dessus), la relier ici
  // relancerait l'analyse en boucle à chaque re-rendu du parent.
  useEffect(() => {
    analyze()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pré-écoute d'un côté : un seul <audio> local, coupé à 30 s. Reclic sur le
  // même titre = pause. Distinct du lecteur principal (App), mais le duck ne
  // se déclenche qu'à la transition "rien ne joue -> une pré-écoute démarre" :
  // passer d'un côté à l'autre pendant qu'une pré-écoute joue déjà ne redécoupe
  // pas le lecteur principal une deuxième fois.
  function togglePreview(side: DedupSide) {
    const audio = previewRef.current
    if (!audio || !side.filePath) return
    if (previewingId === side.id) {
      stopPreview()
      return
    }
    if (previewingId === null) {
      duckedRef.current = onDuckMainPlayer()
    }
    audio.src = toFileUrl(side.filePath)
    audio.currentTime = 0
    audio.volume = volume // même niveau que le lecteur principal, pas à fond
    // .catch : si le fichier a disparu depuis le dernier scan, ne pas laisser
    // previewingId figé sur "Pause" alors que rien ne joue (cf. audit qualité).
    audio.play().catch(() => setPreviewingId(null))
    setPreviewingId(side.id)
  }

  async function handleDismiss(p: DedupCandidate) {
    if (busyKey) return
    setBusyKey(pairKey(p))
    try {
      await window.despote.dismissDuplicate(p.a.id, p.b.id)
      // Refus persisté (dedup_dismissals) : retirer juste cette paire.
      setPairs((list) => list?.filter((x) => pairKey(x) !== pairKey(p)) ?? list)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyKey(null)
    }
  }

  async function handleMerge(p: DedupCandidate, keep: DedupSide, drop: DedupSide) {
    if (busyKey) return
    setBusyKey(pairKey(p))
    if (previewingId === drop.id || previewingId === keep.id) stopPreview()
    try {
      await window.despote.mergeDuplicate(keep.id, drop.id, fileAction)
      // Le titre absorbé n'existe plus : retirer cette paire ET toute autre
      // paire en attente qui le référençait (elle pointerait un id mort).
      setPairs((list) => list?.filter((x) => x.a.id !== drop.id && x.b.id !== drop.id) ?? list)
      onMerged(drop.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyKey(null)
    }
  }

  const remaining = pairs?.length ?? 0

  return (
    <>
      <button className="view-back" onClick={onBack}>
        <ArrowLeft size={16} /> Réglages
      </button>
      <h2>Doublons</h2>
      <p className="small-text">
        Titres probablement identiques, détectés par similarité (titre, artiste, durée).{' '}
        <strong>Double-cliquez</strong> sur la version à <strong>garder</strong> : l'autre est fusionnée dedans. Rien
        n'est fusionné sans votre action.
      </p>

      <div className="dedup-toolbar">
        <button onClick={analyze} disabled={analyzing || busyKey !== null}>
          {analyzing ? 'Analyse…' : 'Relancer l’analyse'}
        </button>
        {pairs !== null && !analyzing && (
          <span className="small-text">
            {remaining} paire{remaining > 1 ? 's' : ''} à examiner
          </span>
        )}
        <span className="dedup-toolbar-spacer" />
        <span className="dedup-toolbar-label" id="dedup-fileaction-label">
          Fichier non conservé
        </span>
        <div className="segmented" role="group" aria-labelledby="dedup-fileaction-label">
          <button
            aria-pressed={fileAction === 'trash'}
            onClick={() => setFileAction('trash')}
            title="Récupérable depuis la corbeille Windows"
          >
            <Trash2 size={14} /> Corbeille
          </button>
          <button
            aria-pressed={fileAction === 'keep'}
            onClick={() => setFileAction('keep')}
            title="Le fichier reste sur le disque"
          >
            Conserver
          </button>
        </div>
      </div>

      {error && <p className="error-text">{error}</p>}
      {analyzing && pairs === null && <p className="small-text">Analyse de la bibliothèque…</p>}

      {pairs !== null && !analyzing && remaining === 0 && (
        <div className="card">
          <p>Aucun doublon potentiel à examiner. 🎉</p>
          <p className="small-text">Les paires marquées « pas un doublon » ne réapparaissent pas.</p>
        </div>
      )}

      <div className="dedup-list">
        {pairs?.map((p, index) => (
          <div key={pairKey(p)} className={`dedup-row${busyKey === pairKey(p) ? ' busy' : ''}`}>
            <div className="dedup-row-index">{String(index + 1).padStart(2, '0')}</div>
            <div className="dedup-row-body">
              <div className="dedup-row-head">
                <span className={`dedup-badge${p.band === 'likely' ? ' likely' : ''}`}>
                  {p.band === 'likely' ? 'Doublon très probable' : 'À vérifier'}
                </span>
                <span className="small-text">Similarité {Math.round(p.score * 100)} %</span>
              </div>

              <div className="dedup-pair">
                <DedupSideView
                  side={p.a}
                  previewing={previewingId === p.a.id}
                  onTogglePreview={() => togglePreview(p.a)}
                  onKeep={() => handleMerge(p, p.a, p.b)}
                />
                <DedupSideView
                  side={p.b}
                  previewing={previewingId === p.b.id}
                  onTogglePreview={() => togglePreview(p.b)}
                  onKeep={() => handleMerge(p, p.b, p.a)}
                />
              </div>

              <div className="dedup-actions">
                <button disabled={busyKey !== null} onClick={() => handleDismiss(p)}>
                  Ce n’est pas un doublon
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      <audio
        ref={previewRef}
        onTimeUpdate={(e) => {
          if (e.currentTarget.currentTime >= PREVIEW_SECONDS) stopPreview()
        }}
        onEnded={stopPreview}
      />
    </>
  )
}

function DedupSideView({
  side,
  previewing,
  onTogglePreview,
  onKeep,
}: {
  side: DedupSide
  previewing: boolean
  onTogglePreview: () => void
  onKeep: () => void
}) {
  // Toute la tuile est le bouton "garder cette version". Fusion sur DOUBLE-clic
  // (pas simple clic) : garde-fou contre une fusion accidentelle, l'opération
  // étant destructrice et permanente (pierre tombale). Au clavier, focus + Entrée
  // reste une action déjà délibérée, donc suffit. Le bouton de pré-écoute
  // interne stoppe la propagation (simple ET double clic) pour ne pas fusionner
  // quand on veut seulement écouter.
  return (
    <div
      className={`dedup-side${side.downloaded ? ' downloaded' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`Garder « ${side.title} » (double-clic)`}
      onDoubleClick={onKeep}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onKeep()
        }
      }}
    >
      {/* Titre BRUT, jamais normalisé : c'est ce qui rend visible un faux ami
          Live/Remaster que la détection a rapprochés (doc §2/§4). */}
      <div className="dedup-side-title">{side.title}</div>
      <div className="small-text">{side.artist}</div>
      <div className="small-text">{side.album ?? 'Album inconnu'}</div>
      <div className="dedup-side-meta">
        <span className="small-text">{formatDuration(side.duration)}</span>
        {side.downloaded ? (
          <span className="dedup-dl yes">
            <Check size={13} /> Téléchargé
          </span>
        ) : (
          <span className="dedup-dl no">Non téléchargé</span>
        )}
      </div>
      {side.downloaded && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onTogglePreview()
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title="Pré-écoute (30 s)"
          className="duplicates-preview-btn"
        >
          {previewing ? <Pause size={14} /> : <Play size={14} />} {previewing ? 'Pause' : 'Écouter'}
        </button>
      )}
      <div className="dedup-keep-hint">✓ Double-cliquer pour garder cette version</div>
    </div>
  )
}
