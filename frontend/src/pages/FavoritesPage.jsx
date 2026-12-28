import { useEffect, useMemo, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import VideoGrid from '../components/VideoGrid'
import ViewToggle from '../components/ViewToggle'
import Pagination from '../components/Pagination'
import VideoFilterPanel from '../components/VideoFilterPanel'
import SelectionAccordion from '../components/SelectionAccordion'
import BulkSelectionToolbar from '../components/BulkSelectionToolbar'
import useVideoFilters from '../hooks/useVideoFilters'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { useViewPreferences } from '../context/ViewPreferencesContext'
import { toast } from '../toast'

export default function FavoritesPage() {
  const [videos, setVideos] = useState([])
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState(new Set())
  const { openPlayer, addToQueue, playNext } = usePlayer()
  const { viewMode, gridSize } = useViewPreferences()

  useEffect(() => {
    const load = () => api.get('/videos/favorites').then(setVideos)
    load().catch(() => setStatus('Erreur chargement favoris')).finally(() => setLoading(false))
    // Vidéo modifiée ailleurs, partie dans le cloud ou revenue sur le PC.
    const reload = () => load().catch(() => {})
    window.addEventListener('ar44:videos-changed', reload)
    return () => window.removeEventListener('ar44:videos-changed', reload)
  }, [])

  // Mêmes filtres que la bibliothèque, mais par défaut dans l'ordre des favoris et archivées comprises.
  const filters = useVideoFilters(videos, { defaultSort: 'none', defaultArchived: 'show', onFilterChange: () => setPage(1) })
  const { filtered, search, setSearch } = filters
  const creators = useMemo(() => [...new Set(videos.flatMap((v) => v.creators || []))].sort((a, b) => a.localeCompare(b)), [videos])
  const tags = useMemo(() => [...new Set(videos.flatMap((v) => v.tags || []))].sort((a, b) => a.localeCompare(b)), [videos])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const clampedPage = Math.min(page, totalPages)
  const pageItems = pageSize === Infinity ? filtered : filtered.slice((clampedPage - 1) * pageSize, clampedPage * pageSize)

  const forget = (id) => {
    setVideos((prev) => prev.filter((v) => v.id !== id))
    setSelected((prev) => { const next = new Set(prev); next.delete(id); return next })
  }

  const handleOpen = (video) => {
    // Only a playlist's own videos should pre-fill "up next" - see PlaylistDetailPage.
    openPlayer([video], 0, {
      onVideoUpdated: (updated) => setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v))),
      onVideoDeleted: forget,
    })
  }

  const toggleFavorite = async (video) => {
    await api.get(`/videos/favorite/toggle?id=${video.id}`)
    toast.info('Retirée des favoris', { icon: '♡' })
    // un-favoriting here removes it from this list entirely
    forget(video.id)
  }

  const toggleSelect = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  return (
    <div className="app">
      <Sidebar>
        <VideoFilterPanel
          filters={filters} creators={creators} tags={tags} showFavoriteToggle={false}
          extraSortOptions={[{ value: 'none', icon: '♥', label: 'Ordre des favoris' }]}
        />
        {status && <div className="status">{status}</div>}
        <SelectionAccordion videos={videos} selected={selected} setSelected={setSelected} visibleVideos={pageItems} onStatus={setStatus} />
      </Sidebar>
      <main className="content">
        <PageHeader>
          <div className="nav-search-wrap">
            <span className="nav-search-icon">🔍</span>
            <input
              type="text"
              className="nav-search-input"
              placeholder="Rechercher dans les favoris..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && <button type="button" className="nav-search-clear" onClick={() => setSearch('')}>✕</button>}
          </div>
        </PageHeader>
        <div className="list-controls">
          <div>
            <h1 className="page-title" style={{ marginBottom: 4 }}>Favoris</h1>
            <p className="page-subtitle" style={{ margin: 0 }}>{filtered.length === videos.length ? videos.length : `${filtered.length} / ${videos.length}`} vidéo(s) favorite(s)</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <ViewToggle />
            <label style={{ fontSize: 13, color: 'rgb(var(--c-text-2))', display: 'flex', alignItems: 'center', gap: 8 }}>
              Afficher
              <select
                className="page-size-select"
                value={pageSize === Infinity ? 'all' : pageSize}
                onChange={(e) => { setPageSize(e.target.value === 'all' ? Infinity : Number(e.target.value)); setPage(1) }}
              >
                {[20, 50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}
                <option value="all">Tout</option>
              </select>
            </label>
          </div>
        </div>
        <Pagination page={clampedPage} totalPages={totalPages} onChange={setPage} />
        {!loading && (
          <VideoGrid
            videos={pageItems}
            onOpen={handleOpen}
            onToggleFavorite={toggleFavorite}
            onPlayNext={playNext}
            onAddToQueue={addToQueue}
            extraAction={{
              icon: '➕',
              title: 'Ajouter à la liste de lecture actuelle',
              onClick: addToQueue,
            }}
            emptyMessage={videos.length ? 'Aucun favori ne correspond aux filtres.' : 'Aucun favori pour le moment.'}
            viewMode={viewMode}
            gridSize={gridSize}
            selectable
            selectedIds={selected}
            onToggleSelect={(video) => toggleSelect(video.id)}
            onMarqueeSelect={(ids) => setSelected(new Set(ids))}
            onClearSelection={() => setSelected(new Set())}
          />
        )}
        <Pagination page={clampedPage} totalPages={totalPages} onChange={setPage} scrollToTop />
      </main>

      <BulkSelectionToolbar
        videos={videos}
        selected={selected}
        setSelected={setSelected}
        onArchived={(ids, archived) => setVideos((prev) => prev.map((v) => (ids.has(v.id) ? { ...v, archived } : v)))}
        onStatus={setStatus}
      />
    </div>
  )
}
