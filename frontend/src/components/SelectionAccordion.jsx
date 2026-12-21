import { useState } from 'react'
import { api } from '../api/client'
import { useRouter } from '../router'
import { toast } from '../toast'

// Accordéon "Sélection" de la sidebar : tout sélectionner / annuler sur les vidéos affichées,
// export M3U et création d'une playlist à partir de la sélection.
export default function SelectionAccordion({ selected, setSelected, visibleVideos, onStatus }) {
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [creatingPlaylist, setCreatingPlaylist] = useState(false)
  const { navigate } = useRouter()

  const exportM3U = () => {
    const chosen = visibleVideos.filter((v) => selected.has(v.id))
    if (!chosen.length) { toast.info('Sélectionne au moins une vidéo'); return }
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
    toast.success('Playlist M3U exportée', { icon: '⬇', detail: `${chosen.length} vidéo${chosen.length > 1 ? 's' : ''}` })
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
      setNewPlaylistName('')
      setSelected(new Set())
      toast.success('Playlist créée', { icon: '🎞️', detail: `« ${name} » · ${selected.size} vidéo${selected.size > 1 ? 's' : ''}` })
      navigate(`/playlists/${playlist.id}`)
    } catch (e) {
      toast.error('Impossible de créer la playlist', { detail: e.message })
    } finally {
      setCreatingPlaylist(false)
    }
  }

  return (
    <details className="accordion">
      <summary>Sélection {selected.size > 0 ? `(${selected.size})` : ''}</summary>
      <div className="accordion-body">
        <div className="compact-grid">
          <button className="btn-secondary" style={{ fontSize: 12, padding: '6px 8px', marginTop: 0 }}
            onClick={() => setSelected(new Set(visibleVideos.map((v) => v.id)))}>Tout sél.</button>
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
  )
}
