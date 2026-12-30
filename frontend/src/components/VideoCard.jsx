import { forwardRef, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatDuration, formatNote, levelToFilledStars, NOTE_HELP, STORYBOARD_COLS, STORYBOARD_ROWS, STORYBOARD_FRAME_COUNT } from '../utils'
import { thumbnailUrl, storyboardUrl } from '../api/client'
import AddToPlaylistPopover from './AddToPlaylistPopover'

export function LevelStars({ level, size = 15 }) {
  const filled = levelToFilledStars(level)
  return (
    <span className="level-stars">
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className="star" style={{ fontSize: size, color: i <= filled ? '#facc15' : 'rgb(var(--c-surf-4))' }}>★</span>
      ))}
    </span>
  )
}

function CreatorBadges({ creators }) {
  if (!creators?.length) return null
  return creators.map((c) => <span key={c} className="creator-badge">{c}</span>)
}

function TagBadges({ tags, max = 2 }) {
  if (!tags?.length) return null
  const shown = tags.slice(0, max)
  const rest = tags.length - shown.length
  return (
    <>
      {shown.map((t) => <span key={t} className="tag-badge">{t}</span>)}
      {rest > 0 && <span className="tag-badge">+{rest}</span>}
    </>
  )
}

function TagsText({ tags }) {
  if (!tags?.length) return null
  return <span className="tag-text">{tags.join(', ')}</span>
}

function ArchivedBadge({ archived }) {
  if (!archived) return null
  return <span className="archived-badge" title="Vidéo archivée">📦</span>
}

// Où est la vidéo. Rien à dire si elle n'est que sur le PC.
function PlaceBadge({ video: v }) {
  if (v.temporary && !v.exported) return <span className="exported-badge" title="Téléchargée pour une playlist ou une lecture : elle quittera le PC quand la playlist sera supprimée ou le lecteur fermé">⏳ Temporaire</span>
  const away = [v.cloud && (v.streamable ? '📡 S3' : '☁ Drive'), v.ipad && '📱 iPad'].filter(Boolean)
  if (!away.length) return null
  const title = !v.exported ? 'Sur ce PC, avec une copie ailleurs' : v.streamable ? 'Dans le S3 : lue directement' : v.cloud ? 'Dans un Google Drive : téléchargée le temps de la regarder' : 'Sur l’iPad : lue directement quand son partage est ouvert'
  return <span className="exported-badge" title={title}>{away.join(' + ')}{!v.exported && ' + PC'}</span>
}

export function NoteBadge({ note, className = '' }) {
  return <span className={`note-badge ${note >= 8 ? 'top' : note >= 5 ? 'mid' : ''} ${className}`} title={NOTE_HELP}>{formatNote(note)}</span>
}

function ViewCount({ count }) {
  return <span className="view-count" title="Nombre de vues">👁 {count ?? 0}</span>
}

function DurationText({ durationMs }) {
  const text = formatDuration(durationMs)
  if (!text) return null
  return <span className="view-count" title="Durée">⏱ {text}</span>
}

function DragHandle() {
  return <span className="drag-handle" title="Glisser pour réordonner">⠿</span>
}

function HoverStoryboard({ videoId, active }) {
  const [frame, setFrame] = useState(0)
  const intervalRef = useRef(null)

  useEffect(() => {
    if (!active) {
      clearInterval(intervalRef.current)
      setFrame(0)
      return
    }
    intervalRef.current = setInterval(() => {
      setFrame((f) => (f + 1) % STORYBOARD_FRAME_COUNT)
    }, 350)
    return () => clearInterval(intervalRef.current)
  }, [active])

  if (!active) return null

  const col = frame % STORYBOARD_COLS
  const row = Math.floor(frame / STORYBOARD_COLS)

  return (
    <div
      className="video-thumb-hover-preview"
      style={{
        backgroundImage: `url(${storyboardUrl(videoId)})`,
        backgroundSize: `${STORYBOARD_COLS * 100}% ${STORYBOARD_ROWS * 100}%`,
        backgroundPosition: `${(col / (STORYBOARD_COLS - 1)) * 100}% ${(row / (STORYBOARD_ROWS - 1)) * 100}%`,
      }}
    />
  )
}

export function VideoCardMenu({ video, pos, onPlayNext, onAddToQueue, onClose }) {
  const [showPlaylist, setShowPlaylist] = useState(false)
  const menuRef = useRef(null)
  const virtualAnchorRef = useRef({
    getBoundingClientRect: () => ({ top: pos.y, bottom: pos.y, left: pos.x, right: pos.x, width: 0, height: 0 }),
    contains: () => false,
  })

  useEffect(() => {
    if (showPlaylist) return undefined
    function handleClick(e) {
      if (menuRef.current?.contains(e.target)) return
      onClose()
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [onClose, showPlaylist])

  if (showPlaylist) {
    return <AddToPlaylistPopover videoId={video.id} anchorRef={virtualAnchorRef} onClose={onClose} />
  }

  return createPortal(
    <div className="video-context-menu" ref={menuRef} style={{ top: pos.y, left: pos.x }}>
      <button type="button" onClick={() => setShowPlaylist(true)}>➕ Ajouter à une playlist</button>
      {onPlayNext && <button type="button" onClick={() => { onPlayNext(video); onClose() }}>▶ Lire ensuite</button>}
      {onAddToQueue && <button type="button" onClick={() => { onAddToQueue(video); onClose() }}>📥 Mettre en file d'attente</button>}
    </div>,
    document.body
  )
}

const VideoCard = forwardRef(function VideoCard({
  video, layout = 'grid', onOpen, extraAction,
  onPlayNext, onAddToQueue,
  selectable, selected, onToggleSelect,
  draggable, isDragging, isDragOver, onDragStart, onDragOver, onDrop, onDragEnd,
}, ref) {
  const [hovering, setHovering] = useState(false)
  const [pulseExtra, setPulseExtra] = useState(false)
  const [menuPos, setMenuPos] = useState(null)
  const handleThumbError = (e) => { e.currentTarget.style.opacity = 0.3 }

  const handleExtraAction = (e) => {
    e.stopPropagation()
    extraAction.onClick(video)
    setPulseExtra(false)
    requestAnimationFrame(() => setPulseExtra(true))
  }

  const handleContextMenu = (e) => {
    if (!onPlayNext && !onAddToQueue) return
    e.preventDefault()
    e.stopPropagation()
    setMenuPos({ x: e.clientX, y: e.clientY })
  }

  const menuNode = menuPos && (
    <VideoCardMenu
      video={video}
      pos={menuPos}
      onPlayNext={onPlayNext}
      onAddToQueue={onAddToQueue}
      onClose={() => setMenuPos(null)}
    />
  )

  const dragProps = draggable
    ? { draggable: true, onDragStart, onDragOver, onDrop, onDragEnd }
    : {}
  const dragStateClass = `${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''} ${selected ? 'selected' : ''}`.trim()

  if (layout === 'list') {
    return (
      <div ref={ref} className={`video-list-item ${dragStateClass} ${video.exported && !video.streamable ? `is-exported ${video.cloud ? '' : 'ipad-only'}` : ''}`} onContextMenu={handleContextMenu} {...dragProps}>
        {menuNode}
        {draggable && <DragHandle />}
        {selectable && (
          <input
            type="checkbox"
            checked={!!selected}
            onChange={() => onToggleSelect(video)}
            style={{ width: 18, height: 18, cursor: 'pointer', flexShrink: 0 }}
          />
        )}
        <div
          className="video-list-thumb-wrap"
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          <img
            src={thumbnailUrl(video.id)}
            className="video-list-thumb"
            loading="lazy"
            alt=""
            onClick={() => onOpen(video)}
            onError={handleThumbError}
          />
          <HoverStoryboard videoId={video.id} active={hovering} />
          <div className="video-list-duration">{formatDuration(video.durationMs)}</div>
        </div>
        <div className="video-list-info" onClick={() => onOpen(video)}>
          <div className="video-list-title" title={video.title}>{video.title}</div>
          <div className="video-list-meta">
            <CreatorBadges creators={video.creators} />
            <TagBadges tags={video.tags} max={4} />
            <LevelStars level={video.sourceIndex} />
            <DurationText durationMs={video.durationMs} />
            <ViewCount count={video.viewCount} />
            <ArchivedBadge archived={video.archived} />
            <PlaceBadge video={video} />
          </div>
        </div>
        <NoteBadge note={video.note} />
        <div className="video-list-actions">
          {extraAction && (
            <div
              className={`favorite-icon ${pulseExtra ? 'pulse-once' : ''}`}
              style={{ position: 'static' }}
              onClick={handleExtraAction}
              onAnimationEnd={() => setPulseExtra(false)}
              title={extraAction.title}
            >{extraAction.icon}</div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div ref={ref} className={`video-card ${dragStateClass} ${video.exported && !video.streamable ? `is-exported ${video.cloud ? '' : 'ipad-only'}` : ''}`} onContextMenu={handleContextMenu} {...dragProps}>
      {menuNode}
      {draggable && (
        <div className="drag-handle drag-handle-grid" title="Glisser pour réordonner">⠿</div>
      )}
      {selectable && (
        <input type="checkbox" className="card-check" checked={!!selected} onChange={() => onToggleSelect(video)} />
      )}
      {extraAction && (
        <div
          className={`favorite-icon ${pulseExtra ? 'pulse-once' : ''}`}
          style={{ left: 'auto', right: 8 }}
          onClick={handleExtraAction}
          onAnimationEnd={() => setPulseExtra(false)}
          title={extraAction.title}
        >{extraAction.icon}</div>
      )}
      <div
        className="video-thumb-wrap"
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        <img
          src={thumbnailUrl(video.id)}
          className="video-thumb"
          loading="lazy"
          alt=""
          onClick={() => onOpen(video)}
          onError={handleThumbError}
        />
        <HoverStoryboard videoId={video.id} active={hovering} />
      </div>
      <div className="video-overlay">
        {video.exported && video.streamable && <span className="s3-mark" title="Dans le S3 : lue directement, sans téléchargement">📡</span>}
        <div className="video-title-row">
          <div className="video-title" title={video.title}>{video.title}</div>
          <NoteBadge note={video.note} />
        </div>
        <div className="video-meta">
          <CreatorBadges creators={video.creators} />
          <TagsText tags={video.tags} />
          <LevelStars level={video.sourceIndex} />
          <ViewCount count={video.viewCount} />
          <ArchivedBadge archived={video.archived} />
          <PlaceBadge video={video} />
        </div>
      </div>
      <div className="video-duration" style={extraAction ? { top: 14, right: 50 } : undefined}>{formatDuration(video.durationMs)}</div>
    </div>
  )
})

export default VideoCard
