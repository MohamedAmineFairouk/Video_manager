import { useEffect, useMemo, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import VideoGrid from '../components/VideoGrid'
import ViewToggle from '../components/ViewToggle'
import Pagination from '../components/Pagination'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { useViewPreferences } from '../context/ViewPreferencesContext'
import { toast } from '../toast'

export default function FavoritesPage() {
  const [videos, setVideos] = useState([])
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [pageSize] = useState(50)
  const { openPlayer, addToQueue, playNext } = usePlayer()
  const { viewMode, gridSize } = useViewPreferences()

  const load = async () => {
    setLoading(true)
    try {
      setVideos(await api.get('/videos/favorites'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const totalPages = Math.max(1, Math.ceil(videos.length / pageSize))
  const clampedPage = Math.min(page, totalPages)
  const pageItems = useMemo(
    () => videos.slice((clampedPage - 1) * pageSize, clampedPage * pageSize),
    [videos, clampedPage, pageSize]
  )

  const handleOpen = (video) => {
    // Only a playlist's own videos should pre-fill "up next" - see PlaylistDetailPage.
    openPlayer([video], 0, {
      onVideoUpdated: (updated) => setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v))),
      onVideoDeleted: (id) => setVideos((prev) => prev.filter((v) => v.id !== id)),
    })
  }

  const toggleFavorite = async (video) => {
    await api.get(`/videos/favorite/toggle?id=${video.id}`)
    toast.info('Retirée des favoris', { icon: '♡' })
    // un-favoriting here removes it from this list entirely
    setVideos((prev) => prev.filter((v) => v.id !== video.id))
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="content">
        <PageHeader />
        <div className="list-controls">
          <div>
            <h1 className="page-title" style={{ marginBottom: 4 }}>Favoris</h1>
            <p className="page-subtitle" style={{ margin: 0 }}>{videos.length} vidéo(s) favorite(s)</p>
          </div>
          <ViewToggle />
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
            emptyMessage="Aucun favori pour le moment."
            viewMode={viewMode}
            gridSize={gridSize}
          />
        )}
        <Pagination page={clampedPage} totalPages={totalPages} onChange={setPage} scrollToTop />
      </main>
    </div>
  )
}
