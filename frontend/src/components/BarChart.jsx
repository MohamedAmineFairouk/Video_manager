import { useState } from 'react'
import { gridStep } from './VideoProgressChart'

const text = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })

/** Colonnes, avec info-bulle à la souris ou aux flèches. color : teinte de la série. title : pour les lecteurs d'écran. */
export default function BarChart({ data, height = 150, color = 'rgb(var(--c-a))', valueSuffix = '', title = 'Graphe' }) {
  const [active, setActive] = useState(null)
  const values = (data || []).map((d) => Number(d.value) || 0)
  const highest = Math.max(0, ...values)
  if (!highest) return <div className="bc-empty" style={{ height }}>Pas encore de données</div>

  const step = gridStep(highest, 3)
  const max = Math.ceil(highest / step - 1e-9) * step
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step)
  const last = data.length - 1
  const stride = Math.max(1, Math.ceil(data.length / 7))
  const best = values.indexOf(highest)
  const at = (i) => ((i + 0.5) / data.length) * 100

  const onKeyDown = (e) => {
    const moves = { ArrowLeft: (i) => i - 1, ArrowRight: (i) => i + 1, Home: () => 0, End: () => last }
    if (!moves[e.key]) return
    e.preventDefault()
    setActive((i) => Math.min(last, Math.max(0, moves[e.key](i ?? last))))
  }

  return (
    <div className="bc" style={{ '--bar': color }}>
      <div
        className="bc-plot"
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${title}, flèches gauche et droite pour parcourir`}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((i) => i ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {ticks.map((t) => <div key={t} className="bc-grid" style={{ bottom: `${(t / max) * 100}%` }}><span>{text(t)}</span></div>)}
        <div className="bc-cols">
          {values.map((v, i) => (
            <div key={i} className={`bc-col ${active === i ? 'on' : ''} ${i === best ? 'best' : ''}`} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
              {v > 0 && <i style={{ height: `max(2px, ${(v / max) * 100}%)`, animationDelay: `${(i / data.length) * 350}ms` }} />}
            </div>
          ))}
        </div>
        {active != null && data[active] && (
          <div className="bc-tip" role="status" style={{ left: `${at(active)}%`, transform: `translateX(-${at(active)}%)` }}>
            <b>{text(values[active])}{valueSuffix}</b> {data[active].label}
          </div>
        )}
      </div>
      <div className="bc-labels">
        {data.map((d, i) => (i % stride === 0 ? <span key={i} style={{ left: `${at(i)}%` }}>{d.label}</span> : null))}
      </div>
      <details className="line-chart-table bc-table">
        <summary>Chiffres</summary>
        <div>
          <table>
            <tbody>{data.map((d, i) => <tr key={i}><td>{d.label}</td><td>{text(values[i])}{valueSuffix}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

export function ChartCard({ title, total, children, ...props }) {
  return (
    <div className="stats-chart-card">
      <div className="stats-chart-card-header">
        <span className="stats-chart-card-title">{title}</span>
        <span className="stats-chart-card-total">{total}</span>
      </div>
      {children || <BarChart title={title} {...props} />}
    </div>
  )
}
