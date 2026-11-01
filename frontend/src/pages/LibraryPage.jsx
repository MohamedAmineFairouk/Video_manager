import { useEffect, useRef, useState } from 'react'
import Sidebar from '../components/Sidebar'
import VideoGrid from '../components/VideoGrid'
import VideoCarousel from '../components/VideoCarousel'
import ViewToggle from '../components/ViewToggle'
import Pagination from '../components/Pagination'
import AddToPlaylistPopover from '../components/AddToPlaylistPopover'
import VideoFilterPanel from '../components/VideoFilterPanel'
import useVideoFilters from '../hooks/useVideoFilters'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { useViewPreferences } from '../context/ViewPreferencesContext'
import { useRouter } from '../router'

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
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [creatingPlaylist, setCreatingPlaylist] = useState(false)
  const [showBulkPlaylist, setShowBulkPlaylist] = useState(false)
  const bulkPlaylistBtnRef = useRef(null)

  const { playFromList, addToQueue, playNext } = usePlayer()
  const { viewMode, gridSize } = useViewPreferences()
  const { navigate } = useRouter()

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

  const toggleFavorite = async (video) => {
    await api.get(`/videos/favorite/toggle?id=${video.id}`)
    setVideos((prev) => prev.map((v) => (v.id === video.id ? { ...v, favorite: !v.favorite } : v)))
  }

  const toggleSelect = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const addSelectionToQueue = () => {
    addToQueue(videos.filter((v) => selected.has(v.id)))
    setStatus(`${selected.size} vidéo(s) ajoutée(s) à la file d'attente.`)
  }

  // Si toutes les vidéos sélectionnées sont déjà archivées, le bouton les désarchive ;
  // sinon il archive toute la sélection.
  const selectedVideos = videos.filter((v) => selected.has(v.id))
  const selectionAllArchived = selectedVideos.length > 0 && selectedVideos.every((v) => v.archived)

  const archiveSelection = async () => {
    const archived = !selectionAllArchived
    const ids = selectedVideos.map((v) => v.id)
    await api.post(`/videos/archive/set?archived=${archived}`, ids)
    const idSet = new Set(ids)
    setVideos((prev) => prev.map((v) => (idSet.has(v.id) ? { ...v, archived } : v)))
    setSelected(new Set())
    setStatus(`${ids.length} vidéo(s) ${archived ? 'archivée(s)' : 'désarchivée(s)'}.`)
  }

  const exportM3U = () => {
    const chosen = pageItems.filter((v) => selected.has(v.id))
    if (!chosen.length) { setStatus('Veuillez sélectionner au moins une vidéo.'); return }
    let content = '#EXTM3U\n'
    chosen.forEach((v) => {
      content += `#EXTINF:${Math.floor((v.durationMs || 0) / 1000)},${v.title || 'Vidéo'}\n${v.url}\n`
    })
    const blob = new Blob([content], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `arcad_playlist_${Date.now()}.m3u`
    a.click()
    URL.revokeObjectURL(url)
    setStatus(`Playlist M3U exportée (${chosen.length} vidéo(s)).`)
  }

  const createPlaylistFromSelection = async () => {
    const name = newPlaylistName.trim()
    if (!name || selected.size === 0) return
    setCreatingPlaylist(true)
    try {
      const playlist = await api.post('/playlists', { name })
      await Promise.all(
        Array.from(selected).map((videoId) => api.post(`/playlists/${playlist.id}/videos`, { videoId }))
      )
      navigate(`/playlists/${playlist.id}`)
    } finally {
      setCreatingPlaylist(false)
    }
  }

  return (
    <div className="app">
      <Sidebar>
        <VideoFilterPanel filters={filters} creators={creators} tags={tags} />

        {status && <div className="status">{status}</div>}

        <details className="accordion">
          <summary>Sélection {selected.size > 0 ? `(${selected.size})` : ''}</summary>
          <div className="accordion-body">
            <div className="compact-grid">
              <button className="btn-secondary" style={{ fontSize: 12, padding: '6px 8px', marginTop: 0 }}
                onClick={() => setSelected(new Set(pageItems.map((v) => v.id)))}>Tout sél.</button>
              <button className="btn-secondary" style={{ fontSize: 12, padding: '6px 8px', marginTop: 0 }}
                onClick={() => setSelected(new Set())}>Annuler</button>
            </div>
            <button className="btn" style={{ fontSize: 12, padding: '7px 8px', background: 'rgba(34,212,153,0.95)' }} onClick={exportM3U}>Exporter M3U</button>

            {selected.size > 0 && (
              <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid rgb(var(--c-muted) / 0.2)' }}>
                <input
                  className="host-input"
                  type="text"
                  placeholder="Nom de la playlist"
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') createPlaylistFromSelection() }}
                  style={{ fontSize: 12, padding: '7px 8px' }}
                />
                <button
                  className="btn"
                  style={{ fontSize: 12, padding: '7px 8px' }}
                  disabled={!newPlaylistName.trim() || creatingPlaylist}
                  onClick={createPlaylistFromSelection}
                >Créer une playlist avec la sélection</button>
              </div>
            )}
          </div>
        </details>
      </Sidebar>

      <main className="content">
        <div className="brand-row">
          <img src="/2938237.png" alt="icon" className="brand-logo" />
          <span className="brand-name" style={{ fontSize: '2.1rem' }}>Ar44</span>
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
        </div>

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
            onToggleFavorite={toggleFavorite}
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

      {selected.size > 0 && (
        <div className="bulk-toolbar">
          <span className="bulk-toolbar-count">{selected.size} vidéo{selected.size > 1 ? 's' : ''} sélectionnée{selected.size > 1 ? 's' : ''}</span>
          <button type="button" className="bulk-toolbar-btn" onClick={addSelectionToQueue}>📥 File d'attente</button>
          <button
            type="button"
            ref={bulkPlaylistBtnRef}
            className="bulk-toolbar-btn"
            onClick={() => setShowBulkPlaylist((s) => !s)}
          >➕ Playlist</button>
          {showBulkPlaylist && (
            <AddToPlaylistPopover
              videoIds={Array.from(selected)}
              anchorRef={bulkPlaylistBtnRef}
              onClose={() => setShowBulkPlaylist(false)}
            />
          )}
          <button
            type="button"
            className="bulk-toolbar-btn"
            title={selectionAllArchived ? 'Désarchiver la sélection' : 'Archiver la sélection'}
            onClick={archiveSelection}
          >{selectionAllArchived ? '📤' : '📦'}</button>
          <button type="button" className="bulk-toolbar-btn subtle" title="Annuler la sélection" onClick={() => setSelected(new Set())}>✕</button>
        </div>
      )}
    </div>
  )
}
