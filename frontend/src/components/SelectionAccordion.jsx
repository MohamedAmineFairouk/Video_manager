import { useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api/client'
import { useRouter } from '../router'
import { toast } from '../toast'
import { ExportSelectionDialog } from './ExportDialog'
import SelectionSize from './SelectionSize'

// Accordéon "Sélection" de la sidebar : tout sélectionner / annuler sur les vidéos affichées,
// export et création d'une playlist à partir de la sélection (`videos` : toutes les vidéos de la page).
export default function SelectionAccordion({ videos, selected, setSelected, visibleVideos, onStatus }) {
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [creatingPlaylist, setCreatingPlaylist] = useState(false)
  const [exporting, setExporting] = useState(false)
  const { navigate } = useRouter()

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
      <summary>Sélection {selected.size > 0 ? `(${selected.size})` : ''}{selected.size > 0 && <SelectionSize videos={videos} selected={selected} />}</summary>
      <div className="accordion-body">
        <div className="compact-grid">
          <button className="btn-secondary" style={{ fontSize: 12, padding: '6px 8px', marginTop: 0 }}
            onClick={() => setSelected(new Set(visibleVideos.map((v) => v.id)))}>Tout sél.</button>
          <button className="btn-secondary" style={{ fontSize: 12, padding: '6px 8px', marginTop: 0 }}
            onClick={() => setSelected(new Set())}>Annuler</button>
        </div>

        <button className="btn" style={{ fontSize: 12, padding: '7px 8px' }} disabled={selected.size === 0}
          title={selected.size === 0 ? 'Sélectionne d’abord des vidéos' : 'Expédier ou copier dans le cloud'}
          onClick={() => setExporting(true)}>☁️ Exporter{selected.size > 0 ? ` (${selected.size})` : ''}</button>
        {exporting && createPortal(<ExportSelectionDialog videos={videos.filter((v) => selected.has(v.id))} onClose={() => setExporting(false)} onDone={() => { setExporting(false); setSelected(new Set()) }} />, document.body)}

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
