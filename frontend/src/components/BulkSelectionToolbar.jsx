import { useRef, useState } from 'react'
import AddToPlaylistPopover from './AddToPlaylistPopover'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'

// Barre d'actions affichée en bas quand des vidéos sont sélectionnées :
// file d'attente, ajout à une playlist, archivage. `onArchived(ids, archived)` met à jour la liste de la page.
export default function BulkSelectionToolbar({ videos, selected, setSelected, onArchived, onStatus }) {
  const [showBulkPlaylist, setShowBulkPlaylist] = useState(false)
  const bulkPlaylistBtnRef = useRef(null)
  const { addToQueue } = usePlayer()

  if (selected.size === 0) return null

  // Si toutes les vidéos sélectionnées sont déjà archivées, le bouton les désarchive ;
  // sinon il archive toute la sélection.
  const selectedVideos = videos.filter((v) => selected.has(v.id))
  const selectionAllArchived = selectedVideos.length > 0 && selectedVideos.every((v) => v.archived)

  const addSelectionToQueue = () => {
    addToQueue(selectedVideos)
    onStatus(`${selected.size} vidéo(s) ajoutée(s) à la file d'attente.`)
  }

  const archiveSelection = async () => {
    const archived = !selectionAllArchived
    const ids = selectedVideos.map((v) => v.id)
    await api.post(`/videos/archive/set?archived=${archived}`, ids)
    onArchived(new Set(ids), archived)
    setSelected(new Set())
    onStatus(`${ids.length} vidéo(s) ${archived ? 'archivée(s)' : 'désarchivée(s)'}.`)
  }

  return (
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
  )
}
