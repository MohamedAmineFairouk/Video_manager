import { useCallback, useEffect, useRef, useState } from 'react'
import { usePlayer } from '../context/PlayerContext'
import { api, anchorsApi, thumbnailUrl, storyboardUrl } from '../api/client'
import {
  formatDuration, formatClock, levelToFilledStars,
  storyboardFrameIndex, STORYBOARD_COLS, STORYBOARD_TILE_WIDTH, STORYBOARD_TILE_HEIGHT,
} from '../utils'
import AddToPlaylistPopover from './AddToPlaylistPopover'
import ConfirmModal from './ConfirmModal'
import QueueSearch from './QueueSearch'
import EntityPicker from './EntityPicker'
import MontageEditor from './montage/MontageEditor'
import AudioLevelerControl from './AudioLevelerControl'
import useAudioLeveler from '../hooks/useAudioLeveler'
import { toast } from '../toast'
import { formatBytes } from './StorageSection'
import { startStorageJob } from '../storageJob'

const VOLUME_STORAGE_KEY = 'ar44.player.volume'

// Volume et mode muet mémorisés dans le navigateur (le stockage peut être indisponible).
function loadVolumePrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(VOLUME_STORAGE_KEY))
    if (saved && Number.isFinite(saved.volume)) {
      return { volume: Math.max(0, Math.min(1, saved.volume)), muted: saved.muted === true }
    }
  } catch { /* ignore */ }
  return { volume: 1, muted: false }
}

function EditableEntityField({ icon, tooltip, items, editing, onToggleEdit, badgeClass, allItems, onSelect, onCreate, onRemove, placeholder }) {
  return (
    <div className={`player-inline-field ${editing ? 'editing' : ''}`}>
      {!editing ? (
        <button
          type="button"
          className={`entity-edit-toggle ${badgeClass === 'tag-badge' ? 'tag-variant' : ''}`}
          onClick={onToggleEdit}
          title={`Modifier : ${tooltip}`}
        >
          <span className="entity-edit-icon">{icon}</span>
          {items.length > 0 ? items.join(', ') : `Ajouter…`}
        </button>
      ) : (
        <>
          <span className="entity-edit-icon" title={tooltip}>{icon}</span>
          {items.map((name) => (
            <span key={name} className={`${badgeClass} selected`}>
              {name}
              <span className="remove-badge" onClick={() => onRemove(name)}>×</span>
            </span>
          ))}
          <EntityPicker
            items={allItems}
            excluded={items}
            onSelect={onSelect}
            onCreate={onCreate}
            placeholder={placeholder}
          />
        </>
      )}
    </div>
  )
}

export default function VideoPlayerModal() {
  const { queue, index, isOpen, minimized, setMinimized, playlistInfo, closePlayer, goTo, removeFromQueue, moveInQueue, applyVideoUpdate, applyVideoDeleted } = usePlayer()
  const [dragFrom, setDragFrom] = useState(null)
  const [dragOver, setDragOver] = useState(null)
  const video = isOpen && index >= 0 ? queue[index] : null

  const videoRef = useRef(null)
  const seekRef = useRef(null)
  const pulseTimeoutRef = useRef(null)
  const playlistBtnRef = useRef(null)
  const fullscreenWrapRef = useRef(null)

  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffering, setBuffering] = useState(false)
  const [seekPreview, setSeekPreview] = useState(null)
  const [pulse, setPulse] = useState(false)
  const [playbackRate, setPlaybackRate] = useState(1)
  // Le <video> est recréé à chaque vidéo (key={video.id}) : volume, muet et vitesse
  // sont gardés ici puis réappliqués au nouvel élément.
  const [volumePrefs, setVolumePrefs] = useState(loadVolumePrefs)

  // Vidéo exportée sur un autre disque : pas de fichier à lire tant qu'elle n'est pas réintégrée.
  const [reintegration, setReintegration] = useState(null) // null | 'running' | 'done' | message d'erreur
  const [recoverPct, setRecoverPct] = useState(null)
  const currentIdRef = useRef(null)
  currentIdRef.current = video?.id ?? null
  useEffect(() => { setReintegration(null); setRecoverPct(null) }, [video?.id])
  const isExported = !!video?.exported && reintegration !== 'done'
  const leveler = useAudioLeveler(videoRef, video ? `${video.id}-${isExported ? 'x' : 'ok'}` : null)
  const reintegrateNow = async () => {
    if (!video) return
    setReintegration('running')
    setRecoverPct(null)
    // L'utilisateur peut passer à une autre vidéo pendant ce temps.
    const stillHere = () => currentIdRef.current === video.id
    try {
      await api.post('/storage/reintegrate', { ids: [video.id] })
      while (true) {
        await new Promise((r) => setTimeout(r, 700))
        const job = await api.get('/storage/job').catch(() => null)
        if (!job || typeof job !== 'object' || job.finished) {
          if (job?.errors?.length) throw new Error(job.errors[0])
          break
        }
        if (stillHere() && job.bytesTotal) setRecoverPct(Math.min(100, Math.round((job.bytesDone / job.bytesTotal) * 100)))
      }
      if (stillHere()) setReintegration('done')
      applyVideoUpdate({ ...video, exported: false, cloud: false })
      toast.success('Vidéo réintégrée', { icon: '📥', detail: video.title || undefined })
      window.dispatchEvent(new Event('ar44:videos-changed'))
    } catch (e) {
      if (stillHere()) setReintegration(e.message || 'Fichier introuvable : branche le disque ou dépose le fichier dans le dossier de retour.')
    }
  }

  const [draftTitle, setDraftTitle] = useState('')
  const [editingTitle, setEditingTitle] = useState(false)
  const [anchors, setAnchors] = useState([])
  const [selectedAnchorIds, setSelectedAnchorIds] = useState(new Set())

  const [allCreators, setAllCreators] = useState([])
  const [draftCreators, setDraftCreators] = useState([])
  const [editingCreators, setEditingCreators] = useState(false)
  const [allTags, setAllTags] = useState([])
  const [draftTags, setDraftTags] = useState([])
  const [editingTags, setEditingTags] = useState(false)
  const [draftLevel, setDraftLevel] = useState(1)
  const [showPlaylistPopover, setShowPlaylistPopover] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [saveStatus, setSaveStatus] = useState('')
  const [isFullscreenActive, setIsFullscreenActive] = useState(false)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [fsUpNextOpen, setFsUpNextOpen] = useState(false)
  const [fsSearchOpen, setFsSearchOpen] = useState(false)
  const [editor, setEditor] = useState(null) // { startTime } quand l'éditeur ✂ est ouvert
  const hideControlsTimeoutRef = useRef(null)
  const [savingQueue, setSavingQueue] = useState(false)
  const [queuePlaylistName, setQueuePlaylistName] = useState('')
  const [savingQueueBusy, setSavingQueueBusy] = useState(false)

  useEffect(() => {
    api.get('/videos/creators').then(setAllCreators).catch(() => {})
    api.get('/videos/tags').then(setAllTags).catch(() => {})
  }, [])

  useEffect(() => {
    if (!video) return
    setDraftTitle(video.title || '')
    setEditingTitle(false)
    setDraftCreators(video.creators || [])
    setEditingCreators(false)
    setDraftTags(video.tags || [])
    setEditingTags(false)
    setDraftLevel(video.sourceIndex && video.sourceIndex >= 1 && video.sourceIndex <= 5 ? video.sourceIndex : 1)
    setShowPlaylistPopover(false)
    setSaveStatus('')
    setCurrentTime(0)
    setDuration(0)
    setSavingQueue(false)
    setQueuePlaylistName('')
    setConfirmDeleteOpen(false)
    setDeleteError('')
    setAnchors([])
    setSelectedAnchorIds(new Set())
    anchorsApi.list(video.id).then(setAnchors).catch(() => {})
    api.post(`/videos/${video.id}/watched`).catch(() => {})
  }, [video?.id])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    el.volume = volumePrefs.volume
    el.muted = volumePrefs.muted
    el.playbackRate = playbackRate
  }, [video?.id])

  const onVolumeChange = () => {
    const el = videoRef.current
    if (!el) return
    const next = { volume: el.volume, muted: el.muted }
    setVolumePrefs(next)
    try { localStorage.setItem(VOLUME_STORAGE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  }

  // Playlist : garde la vidéo en cours visible dans la liste (sans faire défiler le reste de la page).
  useEffect(() => {
    if (!playlistInfo) return
    document.querySelectorAll('.up-next-item.current').forEach((el) => {
      const panel = el.closest('.up-next-panel, .fs-up-next-panel')
      if (!panel) return
      const itemRect = el.getBoundingClientRect()
      const panelRect = panel.getBoundingClientRect()
      if (itemRect.top < panelRect.top || itemRect.bottom > panelRect.bottom) {
        panel.scrollTop += itemRect.top - panelRect.top - 60
      }
    })
  }, [index, playlistInfo, fsUpNextOpen, isOpen, minimized])

  const reportSession = useCallback(() => {
    if (!video || !videoRef.current) return
    const seconds = Math.floor(videoRef.current.currentTime || 0)
    api.post(`/videos/${video.id}/watch-session?watchedSeconds=${seconds}&page=player`).catch(() => {})
  }, [video])

  const handleClose = useCallback(() => {
    reportSession()
    closePlayer()
  }, [reportSession, closePlayer])

  const toggleMinimize = useCallback(() => {
    setMinimized((m) => !m)
  }, [setMinimized])

  const saveQueueAsPlaylist = async () => {
    const name = queuePlaylistName.trim()
    if (!name || queue.length === 0 || savingQueueBusy) return
    setSavingQueueBusy(true)
    try {
      const created = await api.post('/playlists', { name })
      await Promise.all(queue.map((v) => api.post(`/playlists/${created.id}/videos`, { videoId: v.id })))
      setQueuePlaylistName('')
      setSavingQueue(false)
      toast.success('Playlist créée', { icon: '🎞️', detail: `« ${name} » · ${queue.length} vidéo${queue.length > 1 ? 's' : ''}` })
    } catch (e) {
      toast.error('Impossible de créer la playlist', { detail: e.message })
    } finally {
      setSavingQueueBusy(false)
    }
  }

  const handleGoTo = useCallback((newIndex) => {
    reportSession()
    goTo(newIndex)
  }, [reportSession, goTo])

  const playOrPause = () => {
    const el = videoRef.current
    if (!el) return
    if (el.paused || el.ended) el.play()
    else el.pause()
  }

  const triggerPulse = () => {
    setPulse(false)
    window.clearTimeout(pulseTimeoutRef.current)
    // force reflow via rAF to restart animation
    requestAnimationFrame(() => setPulse(true))
  }

  const updateTimeline = () => {
    const el = videoRef.current
    if (!el) return
    setDuration(Number.isFinite(el.duration) ? el.duration : 0)
    setCurrentTime(Number.isFinite(el.currentTime) ? el.currentTime : 0)
  }

  const onSeekBarInput = (value) => {
    const el = videoRef.current
    if (!el || !Number.isFinite(el.duration)) return
    el.currentTime = (Number(value) / 100) * el.duration
  }

  const onSeekMouseMove = (e) => {
    const el = videoRef.current
    const seekEl = seekRef.current
    if (!el || !seekEl || !Number.isFinite(el.duration)) return
    const rect = seekEl.getBoundingClientRect()
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
    const ratio = rect.width > 0 ? x / rect.width : 0
    const frame = storyboardFrameIndex(ratio)
    setSeekPreview({
      x,
      text: formatClock(el.duration * ratio),
      col: frame % STORYBOARD_COLS,
      row: Math.floor(frame / STORYBOARD_COLS),
    })
  }

  const seekBy = (seconds) => {
    const el = videoRef.current
    if (!el || Number.isNaN(el.currentTime)) return
    el.currentTime = Math.max(0, Math.min(el.duration || Infinity, el.currentTime + seconds))
  }

  const setVolume = (value) => {
    const el = videoRef.current
    if (!el) return
    el.volume = Math.max(0, Math.min(1, Number(value)))
    el.muted = el.volume === 0
  }

  const toggleMute = () => {
    const el = videoRef.current
    if (!el) return
    el.muted = !el.muted
  }

  const changeSpeed = (value) => {
    const el = videoRef.current
    if (!el) return
    el.playbackRate = Number(value) || 1
    setPlaybackRate(Number(value) || 1)
  }

  const toggleFullScreen = () => {
    const el = fullscreenWrapRef.current
    if (!el) return
    if (!document.fullscreenElement) el.requestFullscreen?.()
    else document.exitFullscreen?.()
  }

  const resetControlsTimer = useCallback(() => {
    setControlsVisible(true)
    clearTimeout(hideControlsTimeoutRef.current)
    hideControlsTimeoutRef.current = setTimeout(() => setControlsVisible(false), 3000)
  }, [])

  // Chrome renvoie un mousemove sans vrai déplacement quand l'affichage change sous le curseur :
  // on l'ignore, sinon la barre et le curseur réapparaissent tout seuls.
  const lastMouseRef = useRef({ x: null, y: null })
  const onFullscreenMouseMove = (e) => {
    const last = lastMouseRef.current
    if (e.screenX === last.x && e.screenY === last.y) return
    lastMouseRef.current = { x: e.screenX, y: e.screenY }
    resetControlsTimer()
  }

  useEffect(() => {
    function onFullscreenChange() {
      const active = document.fullscreenElement === fullscreenWrapRef.current
      setIsFullscreenActive(active)
      if (active) resetControlsTimer()
      else {
        clearTimeout(hideControlsTimeoutRef.current)
        setControlsVisible(true)
        setFsUpNextOpen(false)
        setFsSearchOpen(false)
      }
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      clearTimeout(hideControlsTimeoutRef.current)
    }
  }, [resetControlsTimer])

  const handleEnded = () => {
    if (index < queue.length - 1) handleGoTo(index + 1)
  }

  const toggleFavorite = async () => {
    await api.get(`/videos/favorite/toggle?id=${video.id}`)
    applyVideoUpdate({ ...video, favorite: !video.favorite })
    if (video.favorite) toast.info('Retirée des favoris', { icon: '♡' })
    else toast.success('Ajoutée aux favoris', { icon: '♥' })
  }

  // ---------- Export : cloud ou autre disque ----------
  const [exportDialog, setExportDialog] = useState(null) // { loading, size, exportDir, free, cloudReady, error, busy }
  const openExport = async () => {
    setExportDialog({ loading: true })
    try {
      const [settings, sizes, overview, cloud] = await Promise.all([
        api.get('/storage/settings'),
        api.get('/storage/sizes'),
        api.get('/storage/overview').catch(() => null),
        api.get('/cloud/status').catch(() => null),
      ])
      setExportDialog({ size: sizes?.[video.id] ?? null, exportDir: settings?.exportDir || '', free: overview?.exportDisk?.free ?? null, cloudReady: !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && !cloud.error })
    } catch (e) {
      setExportDialog({ error: e.message || 'Impossible de lire les réglages' })
    }
  }
  // Vers le cloud : en tâche de fond, la notification arrive à la fin. Expédier ferme le lecteur,
  // sinon Windows garde le fichier verrouillé et il ne peut pas être supprimé.
  const sendToCloud = async (keepLocal) => {
    setExportDialog((d) => ({ ...d, busy: true, error: '' }))
    const el = videoRef.current
    const cut = !keepLocal && el
    if (cut) { el.pause(); el.removeAttribute('src'); el.load() }
    try {
      await startStorageJob('/cloud/upload', { ids: [video.id], keepLocal })
      setExportDialog(null)
      toast.info(keepLocal ? 'Copie dans le cloud en cours' : 'Expédition dans le cloud en cours', { icon: keepLocal ? '☁️' : '🚀', detail: video.title || undefined })
      if (!keepLocal) handleClose()
    } catch (e) {
      setExportDialog((d) => ({ ...d, busy: false, error: e.message || 'Envoi impossible' }))
      if (cut) { el.src = video.url; el.load() }
    }
  }
  const confirmExport = async () => {
    setExportDialog((d) => ({ ...d, busy: true, error: '' }))
    // Coupe le flux : Windows garde sinon le fichier verrouillé et il ne peut pas être déplacé.
    const el = videoRef.current
    if (el) { el.pause(); el.removeAttribute('src'); el.load() }
    try {
      await api.post('/storage/export', { ids: [video.id] })
      let job = null
      for (let i = 0; i < 4000; i++) {
        await new Promise((r) => setTimeout(r, 700))
        job = await api.get('/storage/job').catch(() => null)
        if (!job || typeof job !== 'object' || job.finished) break
      }
      if (job?.errors?.length) throw new Error(job.errors[0])
      applyVideoUpdate({ ...video, exported: true })
      setReintegration(null)
      setExportDialog(null)
      toast.success('Vidéo exportée', { icon: '📤', detail: video.title || undefined })
      window.dispatchEvent(new Event('ar44:videos-changed'))
    } catch (e) {
      setExportDialog((d) => ({ ...d, busy: false, error: e.message || 'Export impossible' }))
      if (el && !video.exported) { el.src = video.url; el.load() }
    }
  }

  const toggleArchived = async () => {
    await api.get(`/videos/archive/toggle?id=${video.id}`)
    applyVideoUpdate({ ...video, archived: !video.archived })
    toast.success(video.archived ? 'Vidéo désarchivée' : 'Vidéo archivée', { icon: '📦' })
  }

  const addCreatorByName = (name) => {
    if (!name || draftCreators.includes(name)) return
    setDraftCreators((prev) => [...prev, name])
  }

  const createAndAddCreator = async (name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const res = await api.post(`/videos/creators?name=${encodeURIComponent(trimmed)}`)
    setAllCreators((prev) => [...prev, res].sort())
    addCreatorByName(res)
    toast.success('Créateur ajouté', { icon: '👤', detail: res })
  }

  const removeCreator = (name) => {
    setDraftCreators((prev) => prev.filter((c) => c !== name))
  }

  const addTagByName = (name) => {
    if (!name || draftTags.includes(name)) return
    setDraftTags((prev) => [...prev, name])
  }

  const createAndAddTag = async (name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const res = await api.post(`/videos/tags?name=${encodeURIComponent(trimmed)}`)
    setAllTags((prev) => [...prev, res].sort())
    addTagByName(res)
    toast.success('Tag ajouté', { icon: '🏷️', detail: `#${res}` })
  }

  const removeTag = (name) => {
    setDraftTags((prev) => prev.filter((t) => t !== name))
  }

  const saveEdits = async () => {
    const updated = await api.put(`/videos/${video.id}`, {
      title: draftTitle.trim() || video.title,
      creatorNames: draftCreators,
      tags: draftTags,
      sourceIndex: Math.max(0, Math.min(5, draftLevel)),
    })
    applyVideoUpdate(updated)
    toast.success('Modifications enregistrées', { icon: '💾' })
    setSaveStatus('Enregistré ✔')
    setTimeout(() => setSaveStatus(''), 1500)
  }

  const seekToTime = (seconds) => {
    const el = videoRef.current
    if (!el) return
    el.currentTime = seconds
    el.play()
  }

  const addAnchorHere = async () => {
    const el = videoRef.current
    if (!el || !video) return
    const seconds = Math.floor(el.currentTime || 0)
    const created = await anchorsApi.create(video.id, seconds)
    setAnchors((prev) => [...prev, created].sort((a, b) => a.seconds - b.seconds))
    toast.success('Ancre ajoutée', { icon: '📍', detail: `à ${formatClock(seconds)}` })
  }

  const toggleAnchorSelect = (id) => {
    setSelectedAnchorIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const deleteSelectedAnchors = async () => {
    if (!video || selectedAnchorIds.size === 0) return
    const ids = Array.from(selectedAnchorIds)
    await anchorsApi.removeBatch(video.id, ids)
    setAnchors((prev) => prev.filter((a) => !selectedAnchorIds.has(a.id)))
    setSelectedAnchorIds(new Set())
    toast.success(`${ids.length} ancre${ids.length > 1 ? 's' : ''} supprimée${ids.length > 1 ? 's' : ''}`, { icon: '📍' })
  }

  const deleteAllAnchors = async () => {
    if (!video || anchors.length === 0) return
    await anchorsApi.removeAll(video.id)
    setAnchors([])
    setSelectedAnchorIds(new Set())
    toast.success('Toutes les ancres ont été supprimées', { icon: '📍' })
  }

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError('')
    try {
      // Coupe le flux vidéo avant de supprimer : tant que le <video> est en train de streamer
      // le fichier, le serveur (Windows) garde un handle dessus et ne peut pas le déplacer
      // vers la corbeille (fichier "utilisé par un autre processus").
      const el = videoRef.current
      if (el) {
        el.pause()
        el.removeAttribute('src')
        el.load()
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
      await api.get(`/videos/delete?id=${video.id}`)
      setConfirmDeleteOpen(false)
      toast.success('Vidéo supprimée', { icon: '🗑️', detail: video.title || undefined })
      applyVideoDeleted(video.id)
    } catch (e) {
      setDeleteError(e.message || 'La suppression a échoué.')
    } finally {
      setDeleting(false)
    }
  }

  const openEditor = () => {
    const el = videoRef.current
    if (document.fullscreenElement) document.exitFullscreen?.()
    el?.pause()
    setEditor({ startTime: el?.currentTime || 0 })
  }

  useEffect(() => {
    if (!isOpen || editor) return
    function onKeyDown(e) {
      const activeTag = document.activeElement?.tagName
      const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || document.activeElement?.isContentEditable
      if (e.key === 'PageDown') handleGoTo(index + 1)
      else if (e.key === 'PageUp') handleGoTo(index - 1)
      else if (e.key === 'ArrowRight') seekBy(10)
      else if (e.key === 'ArrowLeft') seekBy(-10)
      else if (e.key === 'Escape') handleClose()
      else if (e.key === ' ' && !isTyping) { e.preventDefault(); playOrPause() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, editor, index, queue.length, handleGoTo, handleClose])

  if (!video) return null

  // Playlist : toute la file est affichée (vidéo en cours en surbrillance) ;
  // sinon seulement les vidéos à suivre.
  const listStart = playlistInfo ? 0 : index + 1
  const upNext = playlistInfo ? queue : queue.slice(index + 1, index + 51)
  const listTitle = playlistInfo ? `${playlistInfo.name} · ${index + 1}/${queue.length}` : 'À suivre'
  const filledStars = levelToFilledStars(draftLevel)

  // Liste "À suivre", partagée entre le panneau latéral et le panneau plein écran.
  const upNextList = (
      <div className="up-next-list">
        {upNext.length === 0 && !playlistInfo && <p className="up-next-empty">Aucune autre vidéo dans cette liste.</p>}
        {upNext.map((v, offset) => {
          const targetIndex = listStart + offset
          const isCurrent = targetIndex === index
          const stop = (fn) => (e) => { e.stopPropagation(); fn() }
          return (
            <div
              // Une vidéo déjà lue peut être remise en file : l'id seul n'est pas toujours unique.
              key={queue.findIndex((o) => o.id === v.id) === targetIndex ? v.id : `${v.id}-${targetIndex}`}
              role="button"
              tabIndex={0}
              className={`up-next-item ${isCurrent ? 'current' : ''} ${dragFrom === targetIndex ? 'dragging' : ''} ${dragOver === targetIndex && dragFrom !== targetIndex ? 'drag-over' : ''}`}
              onClick={() => handleGoTo(targetIndex)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleGoTo(targetIndex) }}
              draggable
              onDragStart={(e) => { setDragFrom(targetIndex); e.dataTransfer.effectAllowed = 'move' }}
              onDragOver={(e) => { e.preventDefault(); setDragOver(targetIndex) }}
              onDrop={(e) => { e.preventDefault(); if (dragFrom != null) moveInQueue(dragFrom, targetIndex); setDragFrom(null); setDragOver(null) }}
              onDragEnd={() => { setDragFrom(null); setDragOver(null) }}
            >
              <div className="up-next-actions">
                <button type="button" title="Monter" disabled={playlistInfo ? targetIndex === 0 : offset === 0} onClick={stop(() => moveInQueue(targetIndex, targetIndex - 1))}>↑</button>
                <button type="button" title="Descendre" disabled={targetIndex >= queue.length - 1} onClick={stop(() => moveInQueue(targetIndex, targetIndex + 1))}>↓</button>
                <button type="button" title="Retirer de la file d'attente" className="danger" disabled={isCurrent} onClick={stop(() => removeFromQueue(targetIndex))}>✕</button>
              </div>
              <span className="up-next-thumb-wrap">
                <img className="up-next-thumbnail" src={thumbnailUrl(v.id)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.opacity = 0.3 }} />
                {formatDuration(v.durationMs) && <span className="up-next-duration">{formatDuration(v.durationMs)}</span>}
              </span>
              <div className="up-next-details">
                <div className="up-next-video-title">{v.title || v.fileName || 'Vidéo sans titre'}</div>
                {v.creators?.length > 0 && <div className="up-next-meta">{v.creators.join(', ')}</div>}
                <div className="up-next-meta up-next-stats">
                  <span className="up-next-stars">{'★'.repeat(levelToFilledStars(v.sourceIndex))}</span>
                  <span>{v.viewCount || 0} vue{(v.viewCount || 0) > 1 ? 's' : ''}</span>
                  {v.favorite && <span className="up-next-fav" title="Favori">♥</span>}
                  {v.archived && <span title="Archivée">📦</span>}
                </div>
                {v.tags?.length > 0 && (
                  <div className="up-next-meta up-next-tags-line" title={v.tags.join(', ')}>
                    {v.tags.map((t) => `#${t}`).join(' ')}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
  )

  return (
    <>
      <div
        className={`player-modal ${minimized ? 'minimized' : ''}`}
        onClick={(e) => { if (!minimized && e.target === e.currentTarget) handleClose() }}
      >
        <button className="player-close-btn" title="Fermer" onClick={handleClose}>✕</button>
        <div className="player-shell">
          {minimized && (
            <div className="mini-player-header">
              <span className="mini-player-title" title={video.title}>{video.title || 'Lecture vidéo'}</span>
              <button className="yt-btn yt-btn-icon" title="Agrandir" onClick={toggleMinimize}>🗖</button>
              <button className="yt-btn yt-btn-icon" title="Fermer" onClick={handleClose}>✕</button>
            </div>
          )}
          <div className="player-layout">
            <div className="player-main-column">
              <div
                className={`player-fullscreen-wrap ${isFullscreenActive && !controlsVisible ? 'cursor-hidden' : ''}`}
                ref={fullscreenWrapRef}
                onMouseMove={isFullscreenActive ? onFullscreenMouseMove : undefined}
              >
              <div className="player-video-wrap">
                {isExported && (
                  <div className="exported-overlay">
                    <div className="exported-overlay-icon">{video.cloud ? '☁️' : '📤'}</div>
                    <b>{video.cloud ? 'Vidéo dans Google Drive' : 'Vidéo exportée sur un autre disque'}</b>
                    <span>{video.cloud ? 'Récupère-la pour la regarder : elle est téléchargée, déchiffrée et vérifiée.' : 'Branche le disque d’export ou dépose son fichier dans le dossier de retour, puis réintègre-la.'}</span>
                    <button type="button" className="btn" disabled={reintegration === 'running'} onClick={reintegrateNow}>
                      {reintegration === 'running' ? `Récupération…${recoverPct != null ? ` ${recoverPct} %` : ''}` : video.cloud ? '📥 Récupérer maintenant' : '📥 Réintégrer maintenant'}
                    </button>
                    {reintegration && reintegration !== 'running' && <small className="exported-overlay-error">{reintegration}</small>}
                  </div>
                )}
                <video
                  key={`${video.id}-${isExported ? 'x' : 'ok'}`}
                  ref={videoRef}
                  src={isExported ? undefined : video.url}
                  autoPlay
                  onClick={playOrPause}
                  onPlay={() => { setIsPlaying(true); triggerPulse(); leveler.resume() }}
                  onPause={() => { setIsPlaying(false); triggerPulse() }}
                  onTimeUpdate={updateTimeline}
                  onLoadedMetadata={updateTimeline}
                  onVolumeChange={onVolumeChange}
                  onWaiting={() => setBuffering(true)}
                  onStalled={() => setBuffering(true)}
                  onSeeking={() => setBuffering(true)}
                  onPlaying={() => setBuffering(false)}
                  onCanPlay={() => setBuffering(false)}
                  onSeeked={() => setBuffering(false)}
                  onEnded={handleEnded}
                />
                <div className={`center-play-button ${pulse ? 'pulse' : ''}`} onAnimationEnd={() => setPulse(false)}>
                  {isPlaying ? '⏸' : '▶'}
                </div>
                <div className={`buffering-indicator ${buffering ? 'show' : ''}`} />
              </div>

              <div className={`yt-controls ${isFullscreenActive && !controlsVisible ? 'controls-hidden' : ''}`}>
                <div className="yt-progress-row">
                  <span className="yt-time">{formatClock(currentTime)}</span>
                  <div className="yt-seek-wrap" ref={seekRef} onMouseMove={onSeekMouseMove} onMouseLeave={() => setSeekPreview(null)}>
                    <input
                      className="yt-seek"
                      type="range" min="0" max="100" step="0.1"
                      value={duration > 0 ? (currentTime / duration) * 100 : 0}
                      onInput={(e) => onSeekBarInput(e.target.value)}
                      onChange={() => {}}
                    />
                    {seekPreview && (
                      <div className="seek-preview visible" style={{ left: seekPreview.x }}>
                        <div
                          className="seek-preview-thumb"
                          style={{
                            backgroundImage: `url(${storyboardUrl(video.id)})`,
                            backgroundPosition: `-${seekPreview.col * STORYBOARD_TILE_WIDTH}px -${seekPreview.row * STORYBOARD_TILE_HEIGHT}px`,
                          }}
                        />
                        <span className="seek-preview-time">{seekPreview.text}</span>
                      </div>
                    )}
                    {duration > 0 && anchors.map((a) => (
                      <div
                        key={a.id}
                        className="anchor-tick"
                        style={{ left: `${Math.min(100, (a.seconds / duration) * 100)}%` }}
                        title={`Ancre à ${formatClock(a.seconds)}`}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => { e.stopPropagation(); seekToTime(a.seconds) }}
                      />
                    ))}
                  </div>
                  <span className="yt-time">{formatClock(duration)}</span>
                </div>
                <div className="yt-actions">
                  <div className="yt-actions-left">
                    <button className="yt-btn yt-btn-icon" title={isPlaying ? 'Pause' : 'Lecture'} onClick={playOrPause}>{isPlaying ? '⏸' : '▶'}</button>
                    <button className="yt-btn yt-btn-icon" title="Vidéo précédente" disabled={index <= 0} onClick={() => handleGoTo(index - 1)}>⏮</button>
                    <button className="yt-btn yt-btn-icon" title="Vidéo suivante" disabled={index >= queue.length - 1} onClick={() => handleGoTo(index + 1)}>⏭</button>
                    <button className="yt-btn yt-btn-icon" title={volumePrefs.muted ? 'Activer le son' : 'Couper le son'} onClick={toggleMute}>{volumePrefs.muted ? '🔇' : '🔊'}</button>
                    <input className="yt-range" type="range" min="0" max="1" step="0.01" value={volumePrefs.muted ? 0 : volumePrefs.volume} onChange={(e) => setVolume(e.target.value)} />
                    {isFullscreenActive && <AudioLevelerControl leveler={leveler} />}
                    <button className="yt-btn yt-btn-icon" title="Ajouter une ancre à la position actuelle" onClick={addAnchorHere}>📍</button>
                  </div>
                  <div className="yt-actions-right">
                    {isFullscreenActive && <select className="yt-select" title="Vitesse de lecture" value={playbackRate} onChange={(e) => changeSpeed(e.target.value)}>
                      <option value="0.5">0.5x</option>
                      <option value="0.75">0.75x</option>
                      <option value="1">1x</option>
                      <option value="1.25">1.25x</option>
                      <option value="1.5">1.5x</option>
                      <option value="2">2x</option>
                    </select>}
                    <button className="yt-btn yt-btn-icon hide-in-fullscreen" title="Réduire" onClick={toggleMinimize}>🗕</button>
                    <button className={`yt-btn yt-btn-icon ${video.favorite ? 'active' : ''}`} title="Favori" onClick={toggleFavorite}>♥</button>
                    <button className={`yt-btn yt-btn-icon ${video.archived ? 'active' : ''}`} title={video.archived ? 'Désarchiver' : 'Archiver'} onClick={toggleArchived}>📦</button>
                    <button ref={playlistBtnRef} className="yt-btn yt-btn-icon hide-in-fullscreen" title="Ajouter à une playlist" onClick={() => setShowPlaylistPopover((s) => !s)}>➕</button>
                    {showPlaylistPopover && (
                      <AddToPlaylistPopover videoId={video.id} anchorRef={playlistBtnRef} onClose={() => setShowPlaylistPopover(false)} />
                    )}
                    {!isExported && <button className="yt-btn yt-btn-icon hide-in-fullscreen" title="Exporter : cloud ou autre disque" onClick={openExport}>📤</button>}
                    <button className="yt-btn yt-btn-icon hide-in-fullscreen" title="Montage : couper, assembler avec d'autres vidéos, fondus, remplacer le fichier" onClick={openEditor}>🎬</button>
                    <button className="yt-btn yt-btn-icon hide-in-fullscreen" title="Supprimer" onClick={() => { setDeleteError(''); setConfirmDeleteOpen(true) }}>🗑️</button>
                    {isFullscreenActive && (
                      <button
                        className={`yt-btn yt-btn-icon ${fsSearchOpen ? 'active' : ''}`}
                        title="Chercher une vidéo à ajouter à la lecture"
                        onClick={() => { setFsSearchOpen((o) => !o); setFsUpNextOpen(false) }}
                      >🔍</button>
                    )}
                    {isFullscreenActive && (
                      <button
                        className={`yt-btn yt-btn-icon ${fsUpNextOpen ? 'active' : ''}`}
                        title={fsUpNextOpen ? 'Masquer la liste À suivre' : 'Afficher la liste À suivre'}
                        onClick={() => { setFsUpNextOpen((o) => !o); setFsSearchOpen(false) }}
                      >☰</button>
                    )}
                    <button className="yt-btn yt-btn-icon" title="Plein écran" onClick={toggleFullScreen}>⛶</button>
                    <button className="yt-btn yt-btn-icon" title="Fermer" onClick={handleClose}>✕</button>
                  </div>
                </div>
              </div>
              {isFullscreenActive && (
                <div className={`fs-top-bar ${controlsVisible ? '' : 'controls-hidden'}`}>
                  <div className="fs-top-main">
                    <span className="fs-top-title" title={video.title}>{video.title || video.fileName || 'Vidéo sans titre'}</span>
                    {draftTags.length > 0 && (
                      <div className="fs-top-tags">
                        {draftTags.map((t) => <span key={t} className="fs-top-tag">#{t}</span>)}
                      </div>
                    )}
                  </div>
                  <span className="fs-top-stars" title={`${filledStars} étoile${filledStars > 1 ? 's' : ''}`}>
                    {[1, 2, 3, 4, 5].map((i) => (
                      <span key={i} className={i <= filledStars ? 'filled' : ''}>★</span>
                    ))}
                  </span>
                </div>
              )}
              {isFullscreenActive && fsUpNextOpen && (
                <aside className="fs-up-next-panel">
                  <div className="up-next-header-row">
                    <h3 className="up-next-title" title={listTitle}>{listTitle}</h3>
                    <button className="yt-btn yt-btn-icon" title="Fermer" onClick={() => setFsUpNextOpen(false)}>✕</button>
                  </div>
                  {upNextList}
                </aside>
              )}
              {isFullscreenActive && fsSearchOpen && <QueueSearch onClose={() => setFsSearchOpen(false)} />}
              </div>

              <section className="player-info-panel">
                <div className="player-info-main">
                <div className="player-info-row">
                  <EditableEntityField
                    icon="👤"
                    tooltip="Créateurs"
                    items={draftCreators}
                    editing={editingCreators}
                    onToggleEdit={() => setEditingCreators(true)}
                    badgeClass="creator-badge"
                    allItems={allCreators}
                    onSelect={addCreatorByName}
                    onCreate={createAndAddCreator}
                    onRemove={removeCreator}
                    placeholder="Ajouter un créateur..."
                  />

                  <EditableEntityField
                    icon="🏷️"
                    tooltip="Tags"
                    items={draftTags}
                    editing={editingTags}
                    onToggleEdit={() => setEditingTags(true)}
                    badgeClass="tag-badge"
                    allItems={allTags}
                    onSelect={addTagByName}
                    onCreate={createAndAddTag}
                    onRemove={removeTag}
                    placeholder="Ajouter un tag..."
                  />

                  <div className="player-inline-field">
                    <span className="entity-edit-icon" title="Niveau">⭐</span>
                    <div className="player-level-stars">
                      {[1, 2, 3, 4, 5].map((i) => {
                        const levelValue = 6 - i
                        return (
                          <span
                            key={i}
                            className="star"
                            style={{ color: i <= filledStars ? '#facc15' : 'rgb(var(--c-surf-4))' }}
                            title={`${levelValue} étoile(s)`}
                            onClick={() => setDraftLevel(levelValue)}
                          >★</span>
                        )
                      })}
                    </div>
                    <span className="player-level-value">{draftLevel}</span>
                    <button className="player-save-btn" title="Enregistrer" onClick={saveEdits}>💾</button>
                    {saveStatus && <span className="muted-note">{saveStatus}</span>}
                  </div>
                </div>

                <div className="player-meta-row">
                  {!editingTitle ? (
                    <h2
                      className="player-title-inline editable"
                      title="Cliquer pour modifier le titre"
                      onClick={() => setEditingTitle(true)}
                    >{draftTitle || 'Lecture vidéo'}</h2>
                  ) : (
                    <input
                      type="text"
                      className="player-title-input"
                      value={draftTitle}
                      autoFocus
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onFocus={(e) => e.target.select()}
                      onBlur={() => { setEditingTitle(false); saveEdits() }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                        if (e.key === 'Escape') { setDraftTitle(video.title || ''); setEditingTitle(false) }
                      }}
                    />
                  )}

                  <div className="player-stat-list">
                    <div className="player-stat" title="Favori">{video.favorite ? '❤️' : '🤍'}</div>
                    <div className="player-stat" title="Durée">⏱ {formatDuration(video.durationMs)}</div>
                    <div className="player-stat" title="Vues">👁 {video.viewCount ?? 0}</div>
                  </div>
                </div>
                </div>

                <div className="player-anchors-row">
                  <div className="player-anchors-header">
                    <span className="entity-edit-icon" title="Ancres">📍</span>
                    {anchors.length > 0 && (
                      <span className="player-anchors-hint">
                        {`${anchors.length} ancre${anchors.length > 1 ? 's' : ''} enregistrée${anchors.length > 1 ? 's' : ''}`}
                      </span>
                    )}
                    <div className="player-anchors-actions">
                      <button
                        type="button"
                        className="btn-secondary player-anchors-btn"
                        disabled={selectedAnchorIds.size === 0}
                        onClick={deleteSelectedAnchors}
                      >Supprimer la sélection</button>
                      <button
                        type="button"
                        className="btn-secondary player-anchors-btn danger"
                        disabled={anchors.length === 0}
                        onClick={deleteAllAnchors}
                      >Tout supprimer</button>
                    </div>
                  </div>
                  {anchors.length > 0 && (
                    <div className="anchor-list">
                      {anchors.map((a) => (
                        <label key={a.id} className={`anchor-chip ${selectedAnchorIds.has(a.id) ? 'selected' : ''}`}>
                          <input
                            type="checkbox"
                            checked={selectedAnchorIds.has(a.id)}
                            onChange={() => toggleAnchorSelect(a.id)}
                          />
                          <span className="anchor-chip-time" onClick={() => seekToTime(a.seconds)}>⏱ {formatClock(a.seconds)}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>

            <aside className="up-next-panel">
              <div className="up-next-header-row">
                <h3 className="up-next-title" title={listTitle}>{listTitle}</h3>
                <button
                  className="yt-btn yt-btn-icon"
                  title="Enregistrer la liste de lecture actuelle comme playlist"
                  onClick={() => setSavingQueue((s) => !s)}
                >💾</button>
              </div>
              {savingQueue && (
                <div className="save-queue-form">
                  <input
                    type="text"
                    placeholder="Nom de la playlist"
                    value={queuePlaylistName}
                    autoFocus
                    onChange={(e) => setQueuePlaylistName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveQueueAsPlaylist() }}
                  />
                  <button
                    type="button"
                    className="btn"
                    style={{ width: 'auto', margin: 0, padding: '6px 10px' }}
                    disabled={!queuePlaylistName.trim() || savingQueueBusy}
                    onClick={saveQueueAsPlaylist}
                  >{savingQueueBusy ? '...' : 'Créer'}</button>
                </div>
              )}
              {upNextList}
            </aside>
          </div>
        </div>
      </div>

      {editor && (
        <MontageEditor
          video={video}
          startTime={editor.startTime}
          onClose={() => setEditor(null)}
          onReleaseSource={() => {
            // Le fichier de cette vidéo va être remplacé : on coupe le flux (sinon Windows le garde
            // verrouillé et il ne peut pas partir à la corbeille), puis on ferme le lecteur.
            const el = videoRef.current
            if (el) { el.pause(); el.removeAttribute('src'); el.load() }
            handleClose()
          }}
        />
      )}

      {exportDialog && (
        <div className="modal-overlay" style={{ zIndex: 10500 }} onClick={(e) => { if (e.target === e.currentTarget && !exportDialog.busy) setExportDialog(null) }}>
          <div className="confirm-box export-confirm">
            <div className="export-confirm-icon">📤</div>
            <h3>Exporter la vidéo</h3>
            {exportDialog.loading ? <p className="export-confirm-text">Chargement…</p> : (
              <>
                <p className="export-confirm-text">« {video.title || 'cette vidéo'} »{exportDialog.size != null && <> · <b>{formatBytes(exportDialog.size)}</b></>}. Sa fiche reste toujours dans l’application.</p>
                <div className="export-choices">
                  <button type="button" className="export-choice" disabled={exportDialog.busy || !exportDialog.cloudReady} onClick={() => sendToCloud(false)}>
                    <span>🚀</span><span>Expédier dans le cloud<small>{exportDialog.cloudReady ? 'Envoyée, vérifiée, puis supprimée du PC' : 'Connecte d’abord Google Drive dans la page Stockage'}</small></span>
                  </button>
                  <button type="button" className="export-choice" disabled={exportDialog.busy || !exportDialog.cloudReady || video.cloud} onClick={() => sendToCloud(true)}>
                    <span>☁️</span><span>Copier dans le cloud<small>{video.cloud ? 'Déjà copiée' : 'Gardée aussi sur le PC'}</small></span>
                  </button>
                  <button type="button" className="export-choice" disabled={exportDialog.busy || !exportDialog.exportDir || exportDialog.free == null || (exportDialog.size != null && exportDialog.size > exportDialog.free)} onClick={confirmExport}>
                    <span>💽</span><span>Déplacer sur l’autre disque<small>{!exportDialog.exportDir ? 'Dossier à régler dans Stockage › 📁 Dossiers' : exportDialog.free == null ? 'Disque non branché' : exportDialog.size > exportDialog.free ? `Pas assez de place (${formatBytes(exportDialog.free)} libres)` : exportDialog.exportDir}</small></span>
                  </button>
                </div>
              </>
            )}
            {exportDialog.error && <p className="export-confirm-error">{exportDialog.error}</p>}
            {exportDialog.busy && <div className="export-confirm-progress"><span /></div>}
            <div className="confirm-actions">
              <button className="btn-secondary" style={{ width: 'auto' }} onClick={() => setExportDialog(null)} disabled={exportDialog.busy}>Annuler</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmDeleteOpen}
        text={`Voulez-vous vraiment supprimer "${video.title || 'cette vidéo'}" ?`}
        error={deleteError}
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => { setConfirmDeleteOpen(false); setDeleteError('') }}
      />
    </>
  )
}
