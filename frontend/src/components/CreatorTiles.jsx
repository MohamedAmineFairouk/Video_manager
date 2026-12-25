import { useEffect, useMemo, useRef, useState } from 'react'

const SEARCH_FROM = 15 // en dessous, la liste se parcourt sans recherche

/**
 * Filtre créateurs, replié comme une liste déroulante. Ouvert : un carreau par créateur (nom, nombre de vidéos), trois par ligne, dans une zone qui
 * défile. Choix multiple ; « Tout » vide la sélection.
 */
export default function CreatorTiles({ values, onChange, items, counts, extraOptions = [], matchMode, onMatchModeChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const tiles = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = items
      .map((c) => ({ value: c, label: c, count: counts.get(c) || 0 }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' }))
    return q ? list.filter((o) => o.label.toLowerCase().includes(q)) : [...list, ...extraOptions]
  }, [items, counts, extraOptions, query])

  const toggle = (v) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])

  const labelOf = (v) => extraOptions.find((o) => o.value === v)?.label ?? v
  const summary = values.length === 0 ? 'Tout' : values.length === 1 ? labelOf(values[0]) : `${values.length} créateurs`

  return (
    <div className={`ct-root ${open ? 'open' : ''}`} ref={rootRef}>
      <button type="button" className={`ct-trigger ${values.length ? 'has-value' : ''}`} aria-expanded={open} title={values.length ? values.map(labelOf).join(', ') : 'Choisir un créateur'} onClick={() => { setQuery(''); setOpen((o) => !o) }}>
        <span>{summary}</span>
        <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true"><path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <div className="ct-body"><div className="ct-panel">
      {items.length > SEARCH_FROM && (
        <input type="search" className="ct-search" placeholder="Rechercher un créateur..." value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      <div className="ct-grid">
        {!query.trim() && (
          <button type="button" className={`ct-tile ${values.length === 0 ? 'active' : ''}`} aria-pressed={values.length === 0} onClick={() => onChange([])}>
            <span>Tout</span><b>✱</b>
          </button>
        )}
        {tiles.map((o) => {
          const active = values.includes(o.value)
          return (
            <button key={o.value} type="button" className={`ct-tile ${active ? 'active' : ''}`} aria-pressed={active} title={`${o.label} : ${o.count} vidéo${o.count > 1 ? 's' : ''}`} onClick={() => toggle(o.value)}>
              <span>{o.label}</span><b>{o.count}</b>
            </button>
          )
        })}
        {tiles.length === 0 && <span className="ct-empty">Aucun créateur</span>}
      </div>
      {values.length > 1 && (
        <div className="multi-filter-mode">
          <button type="button" className={matchMode === 'any' ? 'active' : ''} title="Vidéos ayant au moins un des créateurs choisis" onClick={() => onMatchModeChange('any')}>Au moins un</button>
          <button type="button" className={matchMode === 'all' ? 'active' : ''} title="Vidéos ayant tous les créateurs choisis" onClick={() => onMatchModeChange('all')}>Tous</button>
        </div>
      )}
      </div></div>
    </div>
  )
}
