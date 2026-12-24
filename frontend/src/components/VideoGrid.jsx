import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import VideoCard from './VideoCard'

const DRAG_THRESHOLD = 4

// Étiquette « N vidéos » qui suit la souris pendant le déplacement d'une sélection.
function setGroupDragImage(e, count) {
  const el = document.createElement('div')
  el.className = 'drag-group-ghost'
  el.textContent = `🎞️ ${count} vidéos`
  document.body.appendChild(el)
  e.dataTransfer.setDragImage(el, 16, 16)
  setTimeout(() => el.remove(), 0)
}

export default function VideoGrid({
  videos, onOpen, onToggleFavorite, emptyMessage = 'Aucune vidéo trouvée.',
  extraAction, onPlayNext, onAddToQueue, viewMode = 'grid', gridSize = 'medium',
  selectable, selectedIds, onToggleSelect, onMarqueeSelect, onClearSelection,
  reorderable, onReorder,
}) {
  const [dragId, setDragId] = useState(null)
  const [dragIds, setDragIds] = useState(() => new Set()) // la carte saisie, ou toute la sélection si elle en fait partie
  const [overId, setOverId] = useState(null)
  const [marqueeRect, setMarqueeRect] = useState(null)
  const cardRefs = useRef(new Map())
  const marqueeStateRef = useRef(null)
  const containerRef = useRef(null)
  const startMarqueeRef = useRef(null)
  const rangeAnchorRef = useRef(null) // dernière vidéo cochée, départ d'une plage Maj+clic

  const registerCardRef = useCallback((id) => (el) => {
    if (el) cardRefs.current.set(id, el)
    else cardRefs.current.delete(id)
  }, [])

  // Le rectangle de sélection peut aussi partir du vide autour de la grille.
  const hasVideos = videos.length > 0
  useEffect(() => {
    const area = containerRef.current?.closest('.content')
    if (!selectable || !area) return
    const onDown = (e) => {
      if (e.target !== area) return
      const box = area.getBoundingClientRect()
      if (e.clientX > box.left + area.clientWidth) return // barre de défilement
      startMarqueeRef.current?.(e)
    }
    area.addEventListener('mousedown', onDown)
    return () => area.removeEventListener('mousedown', onDown)
  }, [selectable, hasVideos])

  if (!videos.length) {
    return <div className="empty-state">{emptyMessage}</div>
  }

  const containerClass = viewMode === 'list' ? 'video-list' : 'video-grid'
  const containerProps = viewMode === 'grid' ? { 'data-size': gridSize } : {}

  const handleDragStart = (video) => (e) => {
    const group = selectedIds?.has(video.id) ? videos.filter((v) => selectedIds.has(v.id)).map((v) => v.id) : [video.id]
    setDragId(video.id)
    setDragIds(new Set(group))
    if (group.length > 1) setGroupDragImage(e, group.length)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', String(video.id))
  }

  const handleDragOver = (video) => (e) => {
    e.preventDefault()
    if (video.id !== overId) setOverId(video.id)
  }

  const clearDragState = () => { setDragId(null); setDragIds(new Set()); setOverId(null) }

  const handleDrop = (video) => (e) => {
    e.preventDefault()
    if (dragId == null || dragIds.has(video.id)) { clearDragState(); return }
    const fromIndex = videos.findIndex((v) => v.id === dragId)
    const toIndex = videos.findIndex((v) => v.id === video.id)
    clearDragState()
    if (fromIndex === -1 || toIndex === -1) return
    // Le groupe garde son ordre ; il se place après la cible si on descend, avant si on monte.
    const moved = videos.filter((v) => dragIds.has(v.id))
    const next = videos.filter((v) => !dragIds.has(v.id))
    const targetIndex = next.findIndex((v) => v.id === video.id)
    next.splice(fromIndex < toIndex ? targetIndex + 1 : targetIndex, 0, ...moved)
    onReorder?.(next)
  }

  const rectsIntersect = (a, b) => (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  )

  const computeIntersecting = (rect) => {
    const ids = []
    cardRefs.current.forEach((el, id) => {
      const r = el.getBoundingClientRect()
      if (rectsIntersect(rect, r)) ids.push(id)
    })
    return ids
  }

  const toggleSelect = (video) => {
    rangeAnchorRef.current = video.id
    onToggleSelect?.(video)
  }

  // Ctrl+clic : ajoute/retire une vidéo ; Maj+clic : ajoute toute la plage depuis la dernière cochée.
  const isSelectClick = (e) => selectable && (e.ctrlKey || e.metaKey || e.shiftKey)
    && !e.target.closest('input, button, .favorite-icon')

  const handleClickCapture = (e) => {
    if (!isSelectClick(e)) return
    const index = videos.findIndex((v) => cardRefs.current.get(v.id)?.contains(e.target))
    if (index === -1) return
    e.preventDefault()
    e.stopPropagation()
    const anchor = videos.findIndex((v) => v.id === rangeAnchorRef.current)
    if (e.shiftKey && anchor !== -1 && onMarqueeSelect) {
      const range = videos.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).map((v) => v.id)
      onMarqueeSelect([...(selectedIds || []), ...range])
    } else {
      toggleSelect(videos[index])
    }
  }

  // Évite que Maj+clic surligne le texte des cartes.
  const handleMouseDownCapture = (e) => { if (e.shiftKey && isSelectClick(e)) e.preventDefault() }

  const startMarquee = (e) => {
    if (!selectable || e.button !== 0) return
    e.preventDefault() // pas de surlignage de texte pendant le tracé...
    document.activeElement?.blur?.() // ...mais un champ en cours de saisie doit quand même se valider
    const start = { x: e.clientX, y: e.clientY }
    marqueeStateRef.current = { start, dragged: false }

    const onMove = (ev) => {
      const state = marqueeStateRef.current
      if (!state) return
      const dx = ev.clientX - state.start.x
      const dy = ev.clientY - state.start.y
      if (!state.dragged && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      state.dragged = true
      const rect = {
        left: Math.min(state.start.x, ev.clientX),
        right: Math.max(state.start.x, ev.clientX),
        top: Math.min(state.start.y, ev.clientY),
        bottom: Math.max(state.start.y, ev.clientY),
      }
      setMarqueeRect(rect)
      onMarqueeSelect?.(computeIntersecting(rect))
    }

    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      const wasDragged = marqueeStateRef.current?.dragged
      marqueeStateRef.current = null
      setMarqueeRect(null)
      if (!wasDragged) onClearSelection?.()
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }
  startMarqueeRef.current = startMarquee

  // Only start a marquee when pressing directly on the grid's empty background -
  // any click that lands on a card (or one of its buttons/checkbox) must keep
  // behaving normally (open video, toggle favorite, toggle its own checkbox...).
  const handleContainerMouseDown = (e) => { if (e.target === e.currentTarget) startMarquee(e) }

  return (
    <>
      <div
        ref={containerRef}
        className={containerClass}
        {...containerProps}
        onMouseDown={handleContainerMouseDown}
        onMouseDownCapture={handleMouseDownCapture}
        onClickCapture={handleClickCapture}
      >
        {videos.map((video) => (
          <VideoCard
            key={video.id}
            ref={registerCardRef(video.id)}
            video={video}
            layout={viewMode}
            onOpen={() => onOpen(video)}
            onToggleFavorite={onToggleFavorite}
            extraAction={extraAction}
            onPlayNext={onPlayNext}
            onAddToQueue={onAddToQueue}
            selectable={selectable}
            selected={selectedIds?.has(video.id)}
            onToggleSelect={toggleSelect}
            draggable={reorderable}
            isDragging={dragIds.has(video.id)}
            isDragOver={overId === video.id && !dragIds.has(video.id)}
            onDragStart={reorderable ? handleDragStart(video) : undefined}
            onDragOver={reorderable ? handleDragOver(video) : undefined}
            onDrop={reorderable ? handleDrop(video) : undefined}
            onDragEnd={reorderable ? clearDragState : undefined}
          />
        ))}
      </div>
      {marqueeRect && createPortal(
        <div
          className="marquee-select-box"
          style={{
            left: marqueeRect.left,
            top: marqueeRect.top,
            width: marqueeRect.right - marqueeRect.left,
            height: marqueeRect.bottom - marqueeRect.top,
          }}
        />,
        document.body
      )}
    </>
  )
}
