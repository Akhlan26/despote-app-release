export function ProgressBar({ percent }: { percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent))
  return (
    <div style={{ background: 'var(--border)', borderRadius: 4, height: 6, width: '100%', margin: '0.3em 0' }}>
      <div
        style={{
          background: 'var(--accent)',
          borderRadius: 4,
          height: '100%',
          width: `${clamped}%`,
          transition: 'width 0.3s',
        }}
      />
    </div>
  )
}

// Roue de progression indéterminée : spotDL ne donne pas de pourcentage par
// titre, seulement "en cours" / "terminé" — un spinner honnête plutôt qu'une
// fausse barre de progression par titre qu'on ne sait pas calculer.
export function Spinner() {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '0.9em',
        height: '0.9em',
        border: '2px solid #555',
        borderTopColor: 'var(--accent)',
        borderRadius: '50%',
        animation: 'despote-spin 0.8s linear infinite',
        marginRight: '0.4em',
        verticalAlign: 'middle',
      }}
    />
  )
}
