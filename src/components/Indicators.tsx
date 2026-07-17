export function ProgressBar({ percent }: { percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent))
  return (
    <div className="progress-track">
      <div className="progress-fill" style={{ width: `${clamped}%` }} />
    </div>
  )
}

// Roue de progression indéterminée : spotDL ne donne pas de pourcentage par
// titre, seulement "en cours" / "terminé" — un spinner honnête plutôt qu'une
// fausse barre de progression par titre qu'on ne sait pas calculer. Reste
// circulaire par exception : un carré qui tourne se lit mal comme rotation.
export function Spinner() {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '0.9em',
        height: '0.9em',
        border: '2px solid var(--border-dim)',
        borderTopColor: 'var(--accent)',
        borderRadius: '50%',
        animation: 'despote-spin 0.8s linear infinite',
        marginRight: '0.4em',
        verticalAlign: 'middle',
      }}
    />
  )
}
