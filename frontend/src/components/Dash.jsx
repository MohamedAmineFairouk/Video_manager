import { useEffect, useRef, useState } from 'react'
import { useRouter } from '../router'
import { PAGES } from './PageHeader'

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Nombre qui défile jusqu'à sa valeur, puis d'une valeur à la suivante. */
export function CountUp({ value, format = (n) => Math.round(n).toLocaleString('fr-FR') }) {
  const target = Number(value) || 0
  const [shown, setShown] = useState(() => (calm() ? target : 0))
  const from = useRef(shown)
  useEffect(() => {
    const start = from.current
    if (calm() || start === target) { from.current = target; setShown(target); return undefined }
    const t0 = performance.now()
    let id = requestAnimationFrame(function step(now) {
      const p = Math.min(1, Math.max(0, (now - t0) / 900))
      from.current = p === 1 ? target : start + (target - start) * (1 - (1 - p) ** 4)
      setShown(from.current)
      if (p < 1) id = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(id)
  }, [target])
  return format(shown)
}

/** Bandeau d'une page de gestion : titre, actions et passage d'une page à l'autre. */
export function PageHero({ icon, title, subtitle, children }) {
  const { path, navigate } = useRouter()
  return (
    <header className="dash-hero">
      <div className="dash-aurora" aria-hidden="true"><i /><i /><i /></div>
      <div className="dash-hero-top">
        <span className="dash-hero-icon" aria-hidden="true">{icon}</span>
        <div className="dash-hero-text">
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        {children && <div className="dash-hero-actions">{children}</div>}
      </div>
      <nav className="dash-tabs" aria-label="Pages de gestion">
        {PAGES.map((p) => (
          <button key={p.to} type="button" className={`dash-tab ${path === p.to ? 'active' : ''}`} aria-current={path === p.to ? 'page' : undefined} onClick={() => navigate(p.to)}>
            <span aria-hidden="true">{p.icon}</span>{p.title}
          </button>
        ))}
      </nav>
    </header>
  )
}

/** Partie d'une page : apparaît, et lance les animations de ses graphes, quand elle arrive à l'écran. */
export function Section({ icon, title, note, children }) {
  const ref = useRef(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect() } }, { rootMargin: '0px 0px -60px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [])
  return (
    <section ref={ref} className={`dash-section ${seen ? 'seen' : ''}`}>
      <h2 className="dash-title"><span aria-hidden="true">{icon}</span>{title}{note != null && <small>{note}</small>}</h2>
      {children}
    </section>
  )
}

function Spark({ values }) {
  const max = Math.max(1, ...values)
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - (v / max) * 25}`).join(' ')
  return (
    <svg className="dash-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,30 ${points} 100,30`} />
      <polyline points={points} />
    </svg>
  )
}

/** Chiffre clé. spark : les dernières valeurs, en petite courbe au fond de la tuile. */
export function StatTile({ icon, label, value, format, note, spark }) {
  return (
    <div className="dash-tile">
      <span className="dash-tile-icon" aria-hidden="true">{icon}</span>
      <span className="dash-tile-label">{label}</span>
      <b className="dash-tile-value"><CountUp value={value} format={format} /></b>
      {note && <small className="dash-tile-note">{note}</small>}
      {spark?.length > 1 && <Spark values={spark} />}
    </div>
  )
}

/** Anneau de remplissage. level : couleur selon l'état (warn, danger). */
export function Ring({ pct, level = '', size = 74, label = 'utilisé' }) {
  const p = Math.min(100, Math.max(0, pct))
  return (
    <div className={`dash-ring ${level}`} style={{ width: size, height: size }} role="img" aria-label={`${Math.round(p)} % ${label}`}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="34" />
        {p > 0 && <circle className="dash-ring-fill" cx="40" cy="40" r="34" pathLength="100" style={{ '--p': p }} />}
      </svg>
      <b><CountUp value={p} format={(n) => (n > 0 && n < 1 ? '<1' : Math.round(n))} /><small>%</small></b>
    </div>
  )
}
