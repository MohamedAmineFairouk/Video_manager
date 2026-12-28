import { useState } from 'react'

const SERIES = [
  { key: 'total', label: 'Total', color: '#338ced' },
  { key: 'local', label: 'Sur le PC', color: '#e76624' },
  { key: 'exported', label: 'Exportées', color: '#00a888' },
]

const RANGES = [
  { key: '30', label: '30 jours', days: 30 },
  { key: '90', label: '3 mois', days: 90 },
  { key: 'all', label: 'Tout', days: Infinity },
]

const formatDate = (iso, options) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', options)
const shortDate = (iso) => formatDate(iso, { day: '2-digit', month: '2-digit', year: '2-digit' })
const longDate = (iso) => formatDate(iso, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })

// Pas « rond » (1, 2 ou 5 × 10ⁿ) donnant environ `count` graduations.
export function gridStep(max, count = 4) {
  const raw = max / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)
}

/** Courbe du nombre de vidéos par jour : total, sur le PC, exportées (cloud ou autre disque). */
export default function VideoProgressChart({ data }) {
  const [range, setRange] = useState('all')
  const [active, setActive] = useState(null)

  if (!data || data.length === 0) {
    return <div className="empty-state" style={{ padding: '12px 0' }}>Pas encore de données.</div>
  }

  const { days } = RANGES.find((r) => r.key === range)
  const points = days === Infinity ? data : data.slice(-days)
  const last = points.length - 1
  const latest = points[last]

  const highest = Math.max(1, ...points.map((p) => p.total))
  const step = Math.max(1, gridStep(highest))
  const max = Math.ceil(highest / step) * step
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step)

  const x = (i) => (last === 0 ? 100 : (i / last) * 100)
  const y = (value) => 100 - (value / max) * 100

  const dateTicks = [...new Set([0, 1, 2, 3, 4].map((i) => Math.round((i / 4) * last)))]
  // Dernier jour de chaque mois (et aujourd'hui) pour le tableau.
  const months = data.filter((p, i) => i === data.length - 1 || data[i + 1].date.slice(0, 7) !== p.date.slice(0, 7)).reverse()

  const onPointerMove = (e) => {
    const box = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
    setActive(Math.round(ratio * last))
  }

  const onKeyDown = (e) => {
    const moves = { ArrowLeft: (i) => i - 1, ArrowRight: (i) => i + 1, Home: () => 0, End: () => last }
    if (!moves[e.key]) return
    e.preventDefault()
    setActive((i) => Math.min(last, Math.max(0, moves[e.key](i ?? last))))
  }

  const hovered = active == null ? null : points[active]

  return (
    <div>
      <div className="line-chart-top">
        <div className="line-chart-legend">
          {SERIES.map((s) => (
            <span key={s.key}><i className="line-chart-key" style={{ background: s.color }} />{s.label} <b>{latest[s.key]}</b></span>
          ))}
        </div>
        <div className="view-toggle-group">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={`view-toggle-btn ${range === r.key ? 'active' : ''}`}
              style={{ width: 'auto', padding: '5px 10px', fontSize: 12 }}
              aria-pressed={range === r.key}
              onClick={() => { setRange(r.key); setActive(null) }}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div
        className="line-chart-plot"
        tabIndex={0}
        role="group"
        aria-label="Courbe du nombre de vidéos par jour, flèches gauche et droite pour parcourir"
        onPointerMove={onPointerMove}
        onPointerDown={onPointerMove}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((i) => i ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {ticks.map((t) => (
          <div key={t} className="line-chart-grid" style={{ top: `${y(t)}%` }}><span>{t}</span></div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {SERIES.map((s) => (
            <polygon key={`${s.key}-${range}`} style={{ fill: s.color }} points={`0,100 ${points.map((p, i) => `${x(i)},${y(p[s.key])}`).join(' ')} 100,100`} />
          ))}
          {SERIES.map((s) => (
            <polyline key={`${s.key}-${range}`} style={{ stroke: s.color }} points={points.map((p, i) => `${x(i)},${y(p[s.key])}`).join(' ')} />
          ))}
        </svg>
        {hovered && (
          <>
            <div className="line-chart-cross" style={{ left: `${x(active)}%` }} />
            {SERIES.map((s) => (
              <div key={s.key} className="line-chart-dot" style={{ left: `${x(active)}%`, top: `${y(hovered[s.key])}%`, background: s.color }} />
            ))}
            <div
              className="line-chart-tip"
              role="status"
              style={x(active) > 50 ? { right: `calc(${100 - x(active)}% + 12px)` } : { left: `calc(${x(active)}% + 12px)` }}
            >
              <div>{longDate(hovered.date)}</div>
              {SERIES.map((s) => (
                <div key={s.key}><i className="line-chart-key" style={{ background: s.color }} /><b>{hovered[s.key]}</b> {s.label}</div>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="line-chart-dates">
        {dateTicks.map((i) => <span key={i} style={{ left: `${x(i)}%` }}>{shortDate(points[i].date)}</span>)}
      </div>

      <details className="line-chart-table">
        <summary>Voir les chiffres par mois</summary>
        <table>
          <thead><tr><th>Mois</th>{SERIES.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
          <tbody>
            {months.map((p) => (
              <tr key={p.date}>
                <td>{formatDate(p.date, { month: 'long', year: 'numeric' })}</td>
                {SERIES.map((s) => <td key={s.key}>{p[s.key]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}
