import { useEffect, useMemo, useState } from 'react'
import Sidebar from '../components/Sidebar'
import VideoGrid from '../components/VideoGrid'
import ViewToggle from '../components/ViewToggle'
import ConfirmModal from '../components/ConfirmModal'
import VideoFilterPanel from '../components/VideoFilterPanel'
import SelectionAccordion from '../components/SelectionAccordion'
import BulkSelectionToolbar from '../components/BulkSelectionToolbar'
import useVideoFilters from '../hooks/useVideoFilters'
import { api } from '../api/client'
import { useRouter } from '../router'
import { usePlayer } from '../context/PlayerContext'
import { useViewPreferences } from '../context/ViewPreferencesContext'
import { toast } from '../toast'

export default function PlaylistDetailPage({ playlistId }) {
  const [playlist, setPlaylist] = useState(null)
  const [loading, setLoading] = useState(true)
  const [renaming, setRenaming] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [selected, setSelected] = useState(new Set())
  const [status, setStatus] = useState('')
  const { navigate } = useRouter()
  const { openPlayer, addToQueue, playNext } = usePlayer()
  const { viewMode, gridSize } = useViewPreferences()

  // Mêmes filtres que la bibliothèque, mais par défaut dans l'ordre de la playlist
  // et avec les vidéos archivées toujours affichées (elles y ont été ajoutées volontairement,
  // le bouton 📦 n'y est pas proposé).
  const playlistVideos = playlist?.videos || []
  const filters = useVideoFilters(playlistVideos, { defaultSort: 'none', defaultArchived: 'show' })
  // Réordonner n'a de sens que sur la liste complète, dans l'ordre de la playlist.
  const { filtered, isUnfiltered, search, setSearch } = filters
  const creators = useMemo(
    () => [...new Set(playlistVideos.flatMap((v) => v.creators || []))].sort((a, b) => a.localeCompare(b)),
    [playlistVideos]
  )
  const tags = useMemo(
    () => [...new Set(playlistVideos.flatMap((v) => v.tags || []))].sort((a, b) => a.localeCompare(b)),
    [playlistVideos]
  )

  const load = async () => {
    setLoading(true)
    try {
      const data = await api.get(`/playlists/${playlistId}`)
      setPlaylist(data)
      setNameDraft(data.name)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load(); setSelected(new Set()) }, [playlistId])

  const saveRename = async () => {
    const name = nameDraft.trim()
    if (!name || name === playlist.name) { setRenaming(false); return }
    const updated = await api.put(`/playlists/${playlistId}`, { name })
    setPlaylist((p) => ({ ...p, name: updated.name }))
    setRenaming(false)
    toast.success('Playlist renommée', { icon: '✏️', detail: updated.name })
  }

  const deletePlaylist = async () => {
    await api.del(`/playlists/${playlistId}`)
    setConfirmDeleteOpen(false)
    toast.success('Playlist supprimée', { icon: '🗑️', detail: playlist?.name })
    navigate('/playlists')
  }

  const removeVideo = async (video) => {
    await api.del(`/playlists/${playlistId}/videos/${video.id}`)
    setPlaylist((p) => ({ ...p, videos: p.videos.filter((v) => v.id !== video.id), videoCount: p.videoCount - 1 }))
    setSelected((prev) => { const next = new Set(prev); next.delete(video.id); return next })
    toast.info('Retirée de la playlist', { icon: '🎞️', detail: video.title || undefined })
  }

  const toggleSelect = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const reorder = async (newVideos) => {
    setPlaylist((p) => ({ ...p, videos: newVideos }))
    await api.post(`/playlists/${playlistId}/reorder`, newVideos.map((v) => v.id))
  }

  // Le lecteur enchaîne les vidéos telles qu'affichées (filtrées et triées).
  const handleOpen = (video) => {
    const videos = filtered
    const startIndex = videos.findIndex((v) => v.id === video.id)
    openPlayer(videos, startIndex, {
      playlist: { id: playlist.id, name: playlist.name },
      onVideoUpdated: (updated) => setPlaylist((p) => ({ ...p, videos: p.videos.map((v) => (v.id === updated.id ? updated : v)) })),
      onVideoDeleted: (id) => setPlaylist((p) => ({ ...p, videos: p.videos.filter((v) => v.id !== id), videoCount: p.videoCount - 1 })),
    })
  }

  return (
    <div className="app">
      <Sidebar>
        {playlist && <VideoFilterPanel filters={filters} creators={creators} tags={tags} extraSortOptions={[{ value: 'none', label: 'Ordre playlist' }]} showArchivedToggle={false} />}

        {status && <div className="status">{status}</div>}

        {playlist && <SelectionAccordion selected={selected} setSelected={setSelected} visibleVideos={filtered} onStatus={setStatus} />}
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
              placeholder="Rechercher dans la playlist..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button type="button" className="nav-search-clear" onClick={() => setSearch('')}>✕</button>
            )}
          </div>
        </div>

        <button className="btn-secondary" style={{ width: 'auto', marginBottom: 14 }} onClick={() => navigate('/playlists')}>← Playlists</button>

        {!loading && playlist && (
          <>
            <div className="playlist-header">
              <div>
                {renaming ? (
                  <input
                    className="host-input"
                    style={{ fontSize: 22, fontWeight: 700 }}
                    value={nameDraft}
                    autoFocus
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveRename() }}
                    onBlur={saveRename}
                  />
                ) : (
                  <h1 className="page-title">{playlist.name}</h1>
                )}
                <p className="page-subtitle">
                  {filtered.length === playlist.videoCount ? `${playlist.videoCount} vidéo(s)` : `${filtered.length} / ${playlist.videoCount} vidéo(s)`}
                </p>
              </div>
              <div className="playlist-management">
                <button className="btn-secondary" onClick={() => setRenaming(true)}>Renommer</button>
                <button className="btn-secondary danger-button" onClick={() => setConfirmDeleteOpen(true)}>Supprimer</button>
              </div>
            </div>

            <div className="list-controls">
              <div />
              <ViewToggle />
            </div>

            <VideoGrid
              videos={filtered}
              onOpen={handleOpen}
              onPlayNext={playNext}
              onAddToQueue={addToQueue}
              emptyMessage="Cette playlist est vide. Ajoute des vidéos depuis le lecteur (bouton + Playlist)."
              extraAction={{ icon: '✕', title: 'Retirer de la playlist', onClick: removeVideo }}
              viewMode={viewMode}
              gridSize={gridSize}
              reorderable={isUnfiltered}
              onReorder={reorder}
              selectable
              selectedIds={selected}
              onToggleSelect={(video) => toggleSelect(video.id)}
              onMarqueeSelect={(ids) => setSelected(new Set(ids))}
              onClearSelection={() => setSelected(new Set())}
            />
          </>
        )}
      </main>

      <BulkSelectionToolbar
        videos={playlistVideos}
        selected={selected}
        setSelected={setSelected}
        onArchived={(ids, archived) => setPlaylist((p) => ({ ...p, videos: p.videos.map((v) => (ids.has(v.id) ? { ...v, archived } : v)) }))}
        onStatus={setStatus}
      />

      <ConfirmModal
        open={confirmDeleteOpen}
        text={`Supprimer la playlist "${playlist?.name}" ? Les vidéos ne seront pas supprimées.`}
        onConfirm={deletePlaylist}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  )
}
