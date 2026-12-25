import { useLayoutEffect, useRef, useState } from 'react'

const LINES = 2

/** Tags sur deux lignes ; la flèche déplie le reste avec une animation. */
export default function TagFilterList({ tags, selected, onToggle }) {
  const listRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState({ closed: null, full: null, hidden: new Set() })

  useLayoutEffect(() => {
    const el = listRef.current
    const measure = () => {
      const chips = [...el.children]
      const rows = [...new Set(chips.map((c) => c.offsetTop))].sort((a, b) => a - b)
      const nextRow = rows[LINES]
      const lastShown = chips.filter((c) => nextRow == null || c.offsetTop < nextRow)
      setSize({
        closed: Math.max(0, ...lastShown.map((c) => c.offsetTop + c.offsetHeight)) + 3,
        full: el.scrollHeight + 3,
        hidden: new Set(chips.filter((c) => nextRow != null && c.offsetTop >= nextRow).map((c) => c.textContent)),
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [tags])

  const hiddenActive = selected.filter((t) => size.hidden.has(t)).length

  return (
    <>
      <div className={`tf-clip ${open ? 'open' : ''} ${size.hidden.size ? 'more' : ''}`} style={{ maxHeight: (open ? size.full : size.closed) ?? undefined }}>
        <div className="tag-filter-list" ref={listRef}>
          {tags.map((t) => {
            const active = selected.includes(t)
            return (
              <button
                key={t}
                type="button"
                className={`tag-filter-chip ${active ? 'active' : ''} ${size.hidden.has(t) ? 'tf-extra' : ''}`}
                aria-pressed={active}
                tabIndex={!open && size.hidden.has(t) ? -1 : undefined}
                onClick={() => onToggle(t)}
              >{t}</button>
            )
          })}
        </div>
      </div>
      {size.hidden.size > 0 && (
        <button
          type="button"
          className={`nav-more-toggle tf-toggle ${open ? 'open' : ''} ${hiddenActive > 0 && !open ? 'has-active' : ''}`}
          aria-expanded={open}
          aria-label={open ? 'Réduire' : 'Afficher tous les tags'}
          title={open ? 'Réduire' : `Afficher tous les tags (${size.hidden.size} de plus${hiddenActive ? `, dont ${hiddenActive} actif${hiddenActive > 1 ? 's' : ''}` : ''})`}
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true"><path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      )}
    </>
  )
}
