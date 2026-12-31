import { useEffect, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import VideoGrid from '../components/VideoGrid'
import VideoCarousel from '../components/VideoCarousel'
import ViewToggle from '../components/ViewToggle'
import Pagination from '../components/Pagination'
import VideoFilterPanel from '../components/VideoFilterPanel'
import SelectionAccordion from '../components/SelectionAccordion'
import BulkSelectionToolbar from '../components/BulkSelectionToolbar'
import ConfirmModal from '../components/ConfirmModal'
import useVideoFilters from '../hooks/useVideoFilters'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { useViewPreferences } from '../context/ViewPreferencesContext'
import { toast } from '../toast'

export default function LibraryPage() {
  const [videos, setVideos] = useState([])
  const [carouselVideos, setCarouselVideos] = useState([])
  const [creators, setCreators] = useState([])
  const [tags, setTags] = useState([])
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')

  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState(new Set())
  const [unarchiving, setUnarchiving] = useState(false) // confirmation demandée

  const { playFromList, addToQueue, playNext } = usePlayer()
  const { viewMode, gridSize } = useViewPreferences()

  const loadAll = async () => {
    setLoading(true)
    setStatus('Chargement des vidéos...')
    try {
      const [videoList, creatorList, tagList, discoverList] = await Promise.all([
        api.get('/videos'),
        api.get('/videos/creators'),
        api.get('/videos/tags'),
        api.get('/videos/discover?limit=18'),
      ])
      setVideos(videoList)
      setCarouselVideos(discoverList)
      setCreators(creatorList)
      setTags(tagList)
      setStatus('')
    } catch {
      setStatus('Erreur chargement vidéos')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadAll() }, [])

  // Une vidéo a été créée ailleurs (éditeur ✂ du lecteur) : on recharge la liste.
  useEffect(() => {
    const reload = () => api.get('/videos').then(setVideos).catch(() => {})
    window.addEventListener('ar44:videos-changed', reload)
    return () => window.removeEventListener('ar44:videos-changed', reload)
  }, [])

  const filters = useVideoFilters(videos, { onFilterChange: () => setPage(1) })
  const { filtered, search, setSearch } = filters

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const clampedPage = Math.min(page, totalPages)
  const pageItems = filtered.slice((clampedPage - 1) * pageSize, clampedPage * pageSize)

  // Ouvre la vidéo depuis la bibliothèque : "À suivre" reprend les 20 vidéos suivantes
  // de la liste filtrée/triée, sauf si l'utilisateur a déjà une file en cours.
  const handleOpen = (video, list = filtered) => {
    playFromList(video, list, {
      onVideoUpdated: (updated) => setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v))),
      onVideoDeleted: (id) => setVideos((prev) => prev.filter((v) => v.id !== id)),
    })
  }

  const unarchiveAll = async () => {
    setUnarchiving(false)
    const ids = videos.filter((v) => v.archived).map((v) => v.id)
    try {
      await api.post('/videos/archive/set?archived=false', ids)
      setVideos((prev) => prev.map((v) => (v.archived ? { ...v, archived: false } : v)))
      toast.success(`${ids.length} vidéo${ids.length > 1 ? 's' : ''} désarchivée${ids.length > 1 ? 's' : ''}`, { icon: '📤' })
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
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
        <VideoFilterPanel filters={filters} creators={creators} tags={tags} onUnarchiveAll={() => setUnarchiving(true)} />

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
              placeholder="Rechercher dans les vidéos filtrées..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button type="button" className="nav-search-clear" onClick={() => setSearch('')}>✕</button>
            )}
          </div>
        </PageHeader>

        <VideoCarousel videos={carouselVideos} onOpen={(v) => handleOpen(v, carouselVideos)} onPlayNext={playNext} onAddToQueue={addToQueue} />

        <div className="list-controls">
          <div className="count-box">{filtered.length} vidéo(s)</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <ViewToggle />
            <label style={{ fontSize: 13, color: 'rgb(var(--c-text-2))', display: 'flex', alignItems: 'center', gap: 8 }}>
              Afficher
              <select
                className="page-size-select"
                value={pageSize === Infinity ? 'all' : pageSize}
                onChange={(e) => { setPageSize(e.target.value === 'all' ? Infinity : Number(e.target.value)); setPage(1) }}
              >
                <option value="20">20</option>
                <option value="50">50</option>
                <option value="100">100</option>
                <option value="200">200</option>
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
            extraAction={{
              icon: '➕',
              title: 'Ajouter à la liste de lecture actuelle',
              onClick: addToQueue,
            }}
            onPlayNext={playNext}
            onAddToQueue={addToQueue}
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
      <ConfirmModal
        open={unarchiving}
        title="Tout désarchiver"
        confirmLabel="Désarchiver"
        text="Remettre toutes les vidéos archivées dans la bibliothèque ?"
        onConfirm={unarchiveAll}
        onCancel={() => setUnarchiving(false)}
      />
    </div>
  )
}
