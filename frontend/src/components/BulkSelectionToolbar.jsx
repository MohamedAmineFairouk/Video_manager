import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import AddToPlaylistPopover from './AddToPlaylistPopover'
import { ExportSelectionDialog } from './ExportDialog'
import SelectionSize from './SelectionSize'
import { api } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { toast } from '../toast'

// Barre d'actions affichée en bas quand des vidéos sont sélectionnées :
// lire ensuite, file d'attente, ajout à une playlist, export, archivage. `onArchived(ids, archived)` met à jour la liste de la page.
// `children` : actions propres à la page (ex. déplacer dans la playlist).
export default function BulkSelectionToolbar({ videos, selected, setSelected, onArchived, onStatus, children }) {
  const [showBulkPlaylist, setShowBulkPlaylist] = useState(false)
  const [exporting, setExporting] = useState(false)
  const bulkPlaylistBtnRef = useRef(null)
  const { addToQueue, playNext } = usePlayer()

  if (selected.size === 0) return null

  // Si toutes les vidéos sélectionnées sont déjà archivées, le bouton les désarchive ;
  // sinon il archive toute la sélection.
  const selectedVideos = videos.filter((v) => selected.has(v.id))
  const selectionAllArchived = selectedVideos.length > 0 && selectedVideos.every((v) => v.archived)

  const addSelectionToQueue = () => {
    addToQueue(selectedVideos)
    toast.success(`${selected.size} vidéo${selected.size > 1 ? 's' : ''} ajoutée${selected.size > 1 ? 's' : ''} à la file d'attente`, { icon: '📥' })
  }

  const playSelectionNext = () => {
    playNext(selectedVideos)
    const plural = selectedVideos.length > 1 ? 's' : ''
    toast.success(`${selectedVideos.length} vidéo${plural} lue${plural} juste après la vidéo en cours`, { icon: '⏭' })
  }

  const archiveSelection = async () => {
    const archived = !selectionAllArchived
    const ids = selectedVideos.map((v) => v.id)
    await api.post(`/videos/archive/set?archived=${archived}`, ids)
    onArchived(new Set(ids), archived)
    setSelected(new Set())
    toast.success(`${ids.length} vidéo${ids.length > 1 ? 's' : ''} ${archived ? 'archivée' : 'désarchivée'}${ids.length > 1 ? 's' : ''}`, { icon: '📦' })
  }

  return (
    <div className="bulk-toolbar">
      <span className="bulk-toolbar-count">{selected.size} vidéo{selected.size > 1 ? 's' : ''} sélectionnée{selected.size > 1 ? 's' : ''}<SelectionSize videos={videos} selected={selected} /></span>
      {children}
      <button type="button" className="bulk-toolbar-btn" title="Lire juste après la vidéo en cours" onClick={playSelectionNext}>⏭ Suivant</button>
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
      <button type="button" className="bulk-toolbar-btn" title="Expédier ou copier dans le cloud" onClick={() => setExporting(true)}>☁️ Exporter</button>
      {exporting && createPortal(<ExportSelectionDialog videos={selectedVideos} onClose={() => setExporting(false)} onDone={() => { setExporting(false); setSelected(new Set()) }} />, document.body)}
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
