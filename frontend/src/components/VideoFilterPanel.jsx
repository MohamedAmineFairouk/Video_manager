import { useEffect, useMemo, useRef, useState } from 'react'
import CreatorTiles from './CreatorTiles'
import TagFilterList from './TagFilterList'
import { levelToFilledStars } from '../utils'

// Tris par critère : recliquer sur le critère actif inverse le sens (quand il en a deux).
const SORTS = [
  { id: 'note', icon: '🏅', label: 'Note', options: [['note-desc', 'Meilleures notes d’abord', '↓'], ['note-asc', 'Moins bonnes notes d’abord', '↑']] },
  { id: 'level', icon: '★', label: 'Étoiles', options: [['level-desc', 'Meilleures d’abord', '↓'], ['level-asc', 'Moins bonnes d’abord', '↑']] },
  { id: 'name', icon: 'Az', label: 'Nom', options: [['name-asc', 'De A à Z', '↓'], ['name-desc', 'De Z à A', '↑']] },
  { id: 'date', icon: '🕘', label: 'Date', options: [['last-seen', 'Vues récemment', '👁'], ['recent', 'Ajoutées récemment', '↓'], ['oldest', 'Plus anciennes d’abord', '↑']] },
  { id: 'views', icon: '👁', label: 'Vues', options: [['most-viewed', 'Plus vues d’abord', '↓'], ['least-viewed', 'Moins vues d’abord', '↑']] },
  { id: 'duration', icon: '⏱', label: 'Durée', options: [['longest', 'Plus longues d’abord', '↓']] },
]

const STARS = [1, 2, 3, 4, 5]

const ARCHIVED_LABELS = { hide: 'Masquées', show: 'Incluses', only: 'Seules' }
const ARCHIVED_TITLES = {
  hide: 'Vidéos archivées masquées (cliquer pour les afficher)',
  show: 'Toutes les vidéos affichées, archivées incluses (cliquer pour n’afficher que les archivées)',
  only: 'Seulement les vidéos archivées (cliquer pour les masquer à nouveau)',
}

const LOCATIONS = [
  { group: 'cloud', id: 'drive', icon: '☁️', label: 'Google Drive', title: 'vidéos dans un Google Drive' },
  { group: 'cloud', id: 'none', icon: '🔒', label: 'Dans aucun cloud', title: 'vidéos sans copie dans un cloud' },
  { group: 'ipad', id: 'yes', icon: '📱', label: 'Sur l’iPad', title: 'à combiner avec Drive pour voir celles qui ont une copie de secours' },
  { group: 'pc', id: 'yes', icon: '💻', label: 'Sur le PC', title: 'à combiner avec Drive pour voir celles qui sont aux deux endroits' },
  { group: 'pc', id: 'no', icon: '📤', label: 'Pas sur le PC', title: 'à combiner avec Drive pour voir celles qui ne sont que là' },
]

function countByStars(videos) {
  const counts = [0, 0, 0, 0, 0]
  videos.forEach((v) => { counts[levelToFilledStars(v.sourceIndex) - 1]++ })
  return counts
}

// Compteur qui défile jusqu'à sa nouvelle valeur.
function AnimatedNumber({ value }) {
  const [shown, setShown] = useState(value)
  const shownRef = useRef(value)
  useEffect(() => {
    const from = shownRef.current
    if (from === value) return
    const start = performance.now()
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 400
    let raf
    const step = (now) => {
      const t = duration ? Math.max(0, Math.min(1, (now - start) / duration)) : 1
      shownRef.current = Math.round(from + (value - from) * (1 - (1 - t) ** 3))
      setShown(shownRef.current)
      if (t < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

// Panneau de filtres de la sidebar, piloté par useVideoFilters (même style que le régulateur de son).
// `extraSortOptions` ajoute des tris en tête de liste (ex. ordre de la playlist) ;
// `showArchivedToggle` masque le bouton 📦 (le filtre garde alors sa valeur par défaut).
export default function VideoFilterPanel({ filters, creators, tags, extraSortOptions = [], showArchivedToggle = true, onUnarchiveAll }) {
  const {
    videos, filtered, activeCount, canReset,
    sort, setSort, creatorFilter, setCreatorFilter, creatorMatch, setCreatorMatch, creatorCounts, creatorExtraOptions,
    tagFilter, toggleTagFilter, levelFilter, setLevelFilter,
    archivedFilter, cycleArchivedFilter, locationFilter, setLocationFilter, locationCounts, resetFilters,
  } = filters
  const [resetTurns, setResetTurns] = useState(0)
  const archivedCount = onUnarchiveAll ? videos.filter((v) => v.archived).length : 0

  const totals = useMemo(() => countByStars(videos), [videos])
  const visible = useMemo(() => countByStars(filtered), [filtered])
  const maxCount = Math.max(1, ...totals)
  const maxStars = levelFilter ? 6 - levelFilter : null

  const sorts = [
    ...extraSortOptions.map((o) => ({ id: o.value, icon: o.icon || '☰', label: o.label, options: [[o.value, o.label, '']] })),
    ...SORTS,
  ]
  const sortOption = sorts.flatMap((s) => s.options).find(([value]) => value === sort)

  const pickSort = (s) => {
    const current = s.options.findIndex(([value]) => value === sort)
    setSort(s.options[(current + 1) % s.options.length][0])
  }

  return (
    <div className={`filter-panel ${activeCount > 0 ? 'has-filters' : ''}`}>
      <div className="fp-head">
        <span className="fp-eq" aria-hidden="true"><i /><i /><i /><i /></span>
        <div className="fp-head-text">
          <span className="fp-title">Filtres</span>
          <span className="fp-status">
            <i />{activeCount === 0 ? 'Aucun filtre' : activeCount === 1 ? '1 filtre actif' : `${activeCount} filtres actifs`}
          </span>
        </div>
        <button
          type="button"
          className={`fp-reset ${canReset ? 'on' : ''}`}
          title="Réinitialiser les filtres"
          onClick={() => { resetFilters(); setResetTurns((n) => n + 1) }}
        ><span style={{ transform: `rotate(${resetTurns * -360}deg)` }}>↺</span></button>
      </div>

      <div className="fp-graph">
        <div className="fp-count">
          <strong><AnimatedNumber value={filtered.length} /></strong>
          <span>/ {videos.length} vidéos</span>
        </div>
        <div className="fp-bars">
          {STARS.map((n) => {
            const on = maxStars != null && n <= maxStars
            const range = n === 1 ? '1 étoile' : `1 à ${n} étoiles`
            return (
              <button
                key={n}
                type="button"
                className={`fp-bar ${on ? 'on' : ''}`}
                aria-pressed={maxStars === n}
                title={maxStars === n ? 'Retirer le filtre par étoiles' : `Vidéos de ${range} (${n}★ : ${visible[n - 1]} sur ${totals[n - 1]})`}
                onClick={() => setLevelFilter(maxStars === n ? null : 6 - n)}
              >
                <span className="fp-bar-track">
                  <span className="fp-bar-total" style={{ transform: `scaleY(${totals[n - 1] / maxCount})` }} />
                  <span className="fp-bar-fill" style={{ transform: `scaleY(${visible[n - 1] / maxCount})`, transitionDelay: `${n * 35}ms` }} />
                </span>
                <span className="fp-bar-star">{n}★</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="fp-section">
        <span className="fp-section-title">Trier par</span>
        <div className="fp-sorts" style={{ '--cols': sorts.length }}>
          {sorts.map((s) => {
            const active = s.options.find(([value]) => value === sort)
            return (
              <button
                key={s.id}
                type="button"
                className={`fp-sort ${active ? 'active' : ''}`}
                aria-pressed={!!active}
                aria-label={s.label}
                title={active && s.options.length > 1 ? `${s.label} : cliquer pour inverser` : s.label}
                onClick={() => pickSort(s)}
              >
                <span className="fp-sort-icon">{s.icon}</span>
                {active?.[2] && <span key={sort} className="fp-sort-dir">{active[2]}</span>}
              </button>
            )
          })}
        </div>
        <span key={sort} className="fp-sort-desc">{sortOption?.[1]}</span>
      </div>

      <div className="fp-section">
        <span className="fp-section-title">Emplacement</span>
        <div className="fp-places">
          {LOCATIONS.map((l) => {
            const active = locationFilter[l.group] === l.id
            const count = locationCounts[l.group][l.id]
            return (
              <button
                key={`${l.group}-${l.id}`}
                type="button"
                className={`fp-place ${l.group} ${active ? 'active' : ''}`}
                aria-pressed={active}
                aria-label={`${l.label} : ${count}`}
                title={active ? `${l.label} (cliquer pour retirer ce filtre)` : `${l.label} : ${l.title}`}
                onClick={() => setLocationFilter({ ...locationFilter, [l.group]: active ? null : l.id })}
              >
                <span aria-hidden="true">{l.icon}</span>
                <b>{count}</b>
              </button>
            )
          })}
        </div>
      </div>

      <div className="fp-section">
        <span className="fp-section-title">Créateurs</span>
        <CreatorTiles
          values={creatorFilter}
          onChange={setCreatorFilter}
          items={creators}
          counts={creatorCounts}
          extraOptions={creatorExtraOptions}
          matchMode={creatorMatch}
          onMatchModeChange={setCreatorMatch}
        />
      </div>

      {tags.length > 0 && (
        <div className="fp-section">
          <span className="fp-section-title">Tags</span>
          <TagFilterList tags={tags} selected={tagFilter} onToggle={toggleTagFilter} />
        </div>
      )}

      <div className="fp-toggles">
        {showArchivedToggle && (
          <button
            type="button"
            className={`fp-toggle ${archivedFilter !== 'show' ? 'active' : ''}`}
            title={ARCHIVED_TITLES[archivedFilter]}
            onClick={cycleArchivedFilter}
          >
            <span className="fp-toggle-icon">📦</span>
            <span className="fp-toggle-label">Archivées</span>
            <span key={archivedFilter} className="fp-toggle-state">{ARCHIVED_LABELS[archivedFilter]}</span>
          </button>
        )}
        {archivedCount > 0 && (
          <button type="button" className="fp-toggle" title="Remettre toutes les vidéos archivées dans la bibliothèque" onClick={onUnarchiveAll}>
            <span className="fp-toggle-icon">📤</span>
            <span className="fp-toggle-label">Tout désarchiver</span>
            <span className="fp-toggle-state">{archivedCount}</span>
          </button>
        )}
      </div>
    </div>
  )
}
