import MultiFilterSelect from './MultiFilterSelect'

// Panneau de filtres de la sidebar, piloté par useVideoFilters.
// `extraSortOptions` ajoute des tris en tête de liste (ex. ordre de la playlist) ;
// `showArchivedToggle` masque le bouton 📦 (le filtre garde alors sa valeur par défaut).
export default function VideoFilterPanel({ filters, creators, tags, extraSortOptions = [], showArchivedToggle = true }) {
  const {
    sort, setSort, creatorFilter, setCreatorFilter, creatorMatch, setCreatorMatch, creatorCounts, creatorExtraOptions,
    tagFilter, toggleTagFilter, levelFilter, setLevelFilter, favoriteOnly, setFavoriteOnly,
    archivedFilter, cycleArchivedFilter, resetFilters,
  } = filters

  return (
    <div className="filter-panel">
      <div className="filter-select-row">
        <select className="selector-compact sort-select" value={sort} onChange={(e) => setSort(e.target.value)}>
          {extraSortOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          <option value="level-desc" title="Meilleur → moins bon">★ ↓</option>
          <option value="level-asc" title="Moins bon → meilleur">★ ↑</option>
          <option value="name-asc">Nom (A-Z)</option>
          <option value="name-desc">Nom (Z-A)</option>
          <option value="recent">Plus récent</option>
          <option value="oldest">Plus ancien</option>
          <option value="most-viewed">Plus vues</option>
          <option value="least-viewed">Moins vues</option>
          <option value="longest">Plus longues</option>
        </select>

        <MultiFilterSelect
          values={creatorFilter}
          onChange={setCreatorFilter}
          items={creators}
          counts={creatorCounts}
          extraOptions={creatorExtraOptions}
          matchMode={creatorMatch}
          onMatchModeChange={setCreatorMatch}
          minCount={5}
          noun="créateur"
          searchPlaceholder="Rechercher un créateur..."
        />
      </div>

      <div className="filter-row-split">
        <div className="filter-stars-compact">
          {[1, 2, 3, 4, 5].map((i) => {
            const levelValue = 6 - i
            const filled = levelFilter && i <= 6 - levelFilter
            return (
              <span
                key={i}
                className="star"
                style={{ color: filled ? '#facc15' : 'rgb(var(--c-surf-4))' }}
                onClick={() => setLevelFilter(levelFilter === levelValue ? null : levelValue)}
              >★</span>
            )
          })}
          {showArchivedToggle && (
            <button
              type="button"
              className={`filter-favorite-toggle filter-archived-toggle ${archivedFilter !== 'hide' ? 'active' : ''}`}
              title={
                archivedFilter === 'hide' ? 'Vidéos archivées masquées (cliquer pour les afficher)'
                  : archivedFilter === 'show' ? 'Toutes les vidéos affichées, archivées incluses (cliquer pour n\'afficher que les archivées)'
                  : 'Seulement les vidéos archivées (cliquer pour les masquer à nouveau)'
              }
              onClick={cycleArchivedFilter}
            >
              📦{archivedFilter === 'only' ? '!' : ''}
            </button>
          )}
        </div>
        <div className="filter-favorite-reset-group">
          <label className={`filter-favorite-toggle ${favoriteOnly ? 'active' : ''}`}>
            <input type="checkbox" checked={favoriteOnly} onChange={(e) => setFavoriteOnly(e.target.checked)} />
            ♥
          </label>
          <button className="filter-reset-btn" title="Réinitialiser les filtres" onClick={resetFilters}>↺</button>
        </div>
      </div>

      {tags.length > 0 && (
        <div className="tag-filter-list">
          {tags.map((t) => (
            <button
              key={t}
              type="button"
              className={`tag-filter-chip ${tagFilter.includes(t) ? 'active' : ''}`}
              onClick={() => toggleTagFilter(t)}
            >{t}</button>
          ))}
        </div>
      )}
    </div>
  )
}
