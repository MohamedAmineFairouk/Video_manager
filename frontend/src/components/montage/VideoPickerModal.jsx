import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, thumbnailUrl, storyboardUrl } from '../../api/client'
import { formatDuration, levelToFilledStars, STORYBOARD_COLS, STORYBOARD_ROWS, STORYBOARD_FRAME_COUNT } from '../../utils'
import { formatTime, parseTime } from './time'
import { previewUrl } from '../NewVideosModal'
import { formatBytes } from '../StorageSection'

const MIN_RANGE = 0.5
const MAX_RESULTS = 80

let libraryCache = null
// Une vidéo vient d'être créée ou remplacée : la liste sera rechargée à la prochaine ouverture.
if (typeof window !== 'undefined') window.addEventListener('ar44:videos-changed', () => { libraryCache = null })
export async function loadLibrary() {
  if (!libraryCache) libraryCache = api.get('/videos').catch((e) => { libraryCache = null; throw e })
  return libraryCache
}

function TimeField({ value, onCommit, label }) {
  const [draft, setDraft] = useState(formatTime(value))
  useEffect(() => { setDraft(formatTime(value)) }, [value])
  const commit = () => {
    const parsed = parseTime(draft)
    if (parsed == null) setDraft(formatTime(value)); else onCommit(parsed)
  }
  return (
    <label className="mt-time-field">
      <span>{label}</span>
      <input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
    </label>
  )
}

// Choix d'un passage (début / fin) dans la vidéo choisie.
function RangeStep({ video, actions, onBack, onPick }) {
  const videoRef = useRef(null)
  const trackRef = useRef(null)
  const dragRef = useRef(null)
  const [duration, setDuration] = useState(video.durationMs ? video.durationMs / 1000 : 0)
  const [range, setRange] = useState({ start: 0, end: video.durationMs ? video.durationMs / 1000 : 0 })
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)

  const pct = (t) => (duration ? `${(t / duration) * 100}%` : '0%')
  const timeAt = (clientX) => {
    const r = trackRef.current?.getBoundingClientRect()
    if (!r || !duration) return 0
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * duration
  }
  const seek = (t) => { const el = videoRef.current; if (el) { el.currentTime = Math.max(0, Math.min(duration, t)); setTime(el.currentTime) } }
  const setStart = (t) => setRange((r) => ({ start: Math.max(0, Math.min(t, r.end - MIN_RANGE)), end: r.end }))
  const setEnd = (t) => setRange((r) => ({ start: r.start, end: Math.min(duration, Math.max(t, r.start + MIN_RANGE)) }))

  const startDrag = (e, kind) => {
    e.preventDefault(); e.stopPropagation()
    dragRef.current = kind
    const move = (ev) => {
      const t = timeAt(ev.clientX)
      if (dragRef.current === 'start') setStart(t); else setEnd(t)
      seek(t)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', () => { dragRef.current = null; window.removeEventListener('pointermove', move) }, { once: true })
  }

  // Lecture limitée au passage choisi.
  const onTimeUpdate = () => {
    const el = videoRef.current
    if (!el) return
    setTime(el.currentTime)
    if (!el.paused && el.currentTime >= range.end) el.pause()
  }
  const playRange = () => { seek(range.start); videoRef.current?.play() }

  return (
    <div className="mt-picker-range">
      <div className="mt-picker-range-head">
        <button type="button" className="mt-ghost-btn" onClick={onBack}>← Autre vidéo</button>
        <span className="mt-picker-range-title" title={video.title}>{video.title || 'Vidéo'}</span>
      </div>
      <div className="mt-picker-preview">
        <video
          ref={videoRef}
          src={video.url}
          onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) { setDuration(e.currentTarget.duration); setRange((r) => ({ start: r.start, end: r.end || e.currentTarget.duration })) } }}
          onTimeUpdate={onTimeUpdate}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onClick={() => { const el = videoRef.current; if (el) { if (el.paused) el.play(); else el.pause() } }}
        />
      </div>
      <div className="mt-picker-transport">
        <button type="button" className="mt-icon-btn" onClick={() => { const el = videoRef.current; if (el) { if (el.paused) el.play(); else el.pause() } }}>{playing ? '⏸' : '▶'}</button>
        <span className="mt-clock">{formatTime(time)} / {formatTime(duration)}</span>
        <span className="mt-spacer" />
        <button type="button" className="mt-chip-btn" onClick={() => setStart(time)} title="Début du passage à la position actuelle">[ Début ici</button>
        <button type="button" className="mt-chip-btn" onClick={() => setEnd(time)} title="Fin du passage à la position actuelle">Fin ici ]</button>
        <button type="button" className="mt-chip-btn" onClick={() => setRange({ start: 0, end: duration })}>Vidéo entière</button>
        <button type="button" className="mt-chip-btn accent" onClick={playRange}>▶ Lire le passage</button>
      </div>
      <div className="mt-picker-track" ref={trackRef} onPointerDown={(e) => seek(timeAt(e.clientX))}>
        <div className="mt-filmstrip">
          {Array.from({ length: STORYBOARD_FRAME_COUNT }, (_, i) => (
            <div
              key={i}
              className="mt-frame"
              style={{
                backgroundImage: `url(${storyboardUrl(video.id)})`,
                backgroundSize: `${STORYBOARD_COLS * 100}% ${STORYBOARD_ROWS * 100}%`,
                backgroundPosition: `${((i % STORYBOARD_COLS) / (STORYBOARD_COLS - 1)) * 100}% ${(Math.floor(i / STORYBOARD_COLS) / (STORYBOARD_ROWS - 1)) * 100}%`,
              }}
            />
          ))}
        </div>
        <div className="mt-range-dim" style={{ left: 0, width: pct(range.start) }} />
        <div className="mt-range-dim" style={{ left: pct(range.end), right: 0 }} />
        <div className="mt-range-box" style={{ left: pct(range.start), width: pct(range.end - range.start) }}>
          <span className="mt-range-handle start" onPointerDown={(e) => startDrag(e, 'start')} />
          <span className="mt-range-handle end" onPointerDown={(e) => startDrag(e, 'end')} />
        </div>
        <div className="mt-playhead" style={{ left: pct(time) }} />
      </div>
      <div className="mt-picker-range-fields">
        <TimeField label="Début" value={range.start} onCommit={setStart} />
        <TimeField label="Fin" value={range.end} onCommit={setEnd} />
        <span className="mt-picker-range-dur">Durée <b>{formatTime(range.end - range.start)}</b></span>
      </div>
      <div className="mt-picker-actions">
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className={a.primary ? 'btn mt-action-btn' : 'btn-secondary mt-action-btn'}
            disabled={range.end - range.start < MIN_RANGE}
            onClick={() => { videoRef.current?.pause(); onPick({ video, start: range.start, end: range.end, action: a.id }) }}
          >{a.label}</button>
        ))}
      </div>
    </div>
  )
}

/**
 * Choix d'une vidéo de la bibliothèque. mode 'range' : on choisit ensuite un passage et une
 * action (actions = [{ id, label, primary }]) ; mode 'video' : la vidéo choisie est renvoyée
 * directement. Avec newVideos, un onglet propose aussi celles du dossier « Nouvelles vidéos »
 * (renvoyées sous la forme { newFile }).
 */
export default function VideoPickerModal({ title, mode = 'range', excludeId, actions = [], newVideos = false, onPick, onClose }) {
  const [library, setLibrary] = useState(null)
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState(null)
  const [tab, setTab] = useState('library') // library | new
  const [folder, setFolder] = useState(null)
  const [folderError, setFolderError] = useState('')
  const inputRef = useRef(null)

  useEffect(() => {
    loadLibrary().then(setLibrary).catch(() => setLibrary([]))
    inputRef.current?.focus()
  }, [])

  const loadFolder = useCallback(() => {
    setFolderError('')
    api.get('/new-videos').then(setFolder).catch((e) => setFolderError(e.message || 'Lecture du dossier impossible'))
  }, [])
  useEffect(() => { if (newVideos) loadFolder() }, [newVideos, loadFolder])

  const newFiles = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (folder?.files || []).filter((f) => !q || f.name.toLowerCase().includes(q))
  }, [folder, query])
  const readyCount = (folder?.files || []).filter((f) => !f.problem).length

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (library || []).filter((v) => v.id !== excludeId && v.fileName !== null && !v.exported)
    const matching = q
      ? list.filter((v) => (v.title || '').toLowerCase().includes(q)
        || (v.creators || []).some((c) => c.toLowerCase().includes(q))
        || (v.tags || []).some((t) => t.toLowerCase().includes(q)))
      : [...list].sort((a, b) => (b.id || 0) - (a.id || 0))
    return matching.slice(0, MAX_RESULTS)
  }, [library, query, excludeId])

  const choose = (v) => { if (mode === 'video') onPick({ video: v }); else setChosen(v) }

  return createPortal(
    <div className="modal-overlay mt-picker-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="mt-picker">
        <header className="mt-picker-header">
          <h3>{title}</h3>
          <button type="button" className="mt-round-btn" title="Fermer" onClick={onClose}>✕</button>
        </header>

        {chosen ? (
          <RangeStep video={chosen} actions={actions} onBack={() => setChosen(null)} onPick={onPick} />
        ) : (
          <>
            {newVideos && (
              <div className="mt-picker-tabs">
                <button type="button" className={tab === 'library' ? 'active' : ''} onClick={() => setTab('library')}>📚 Bibliothèque</button>
                <button type="button" className={tab === 'new' ? 'active' : ''} onClick={() => { setTab('new'); loadFolder() }}>
                  📥 Nouvelles vidéos{readyCount > 0 && <span className="nv-badge">{readyCount}</span>}
                </button>
              </div>
            )}
            <div className="mt-picker-search">
              <span>🔍</span>
              <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tab === 'new' ? 'Nom du fichier…' : 'Titre, créateur ou tag…'} />
            </div>
            {tab === 'new' ? (
              <div className="mt-picker-list">
                {folderError && <div className="mt-empty">{folderError}</div>}
                {!folder && !folderError && <div className="mt-empty">Lecture du dossier…</div>}
                {folder && newFiles.length === 0 && (
                  <div className="mt-empty">
                    {folder.files.length ? 'Aucune vidéo trouvée.' : <>Dépose ta vidéo dans <code>{folder.dir}</code> puis reclique sur « Nouvelles vidéos ».</>}
                  </div>
                )}
                {newFiles.map((f) => (
                  <button key={f.name} type="button" className="mt-picker-item" disabled={!!f.problem} title={f.name} onClick={() => onPick({ newFile: f })}>
                    <span className="mt-picker-thumb">
                      {f.problem
                        ? <img alt="" />
                        : <img src={previewUrl(f)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />}
                      {formatDuration(f.durationMs) && <span>{formatDuration(f.durationMs)}</span>}
                    </span>
                    <span className="mt-picker-info">
                      <span className="mt-picker-title">{f.name}</span>
                      <span className="mt-picker-meta">{formatBytes(f.size)} · {new Date(f.modifiedAt).toLocaleDateString('fr-FR')}</span>
                    </span>
                    <span className="mt-picker-go">{f.problem || 'Choisir'}</span>
                  </button>
                ))}
              </div>
            ) : (
            <div className="mt-picker-list">
              {!library && <div className="mt-empty">Chargement de la bibliothèque…</div>}
              {library && results.length === 0 && <div className="mt-empty">Aucune vidéo trouvée.</div>}
              {results.map((v) => (
                <button key={v.id} type="button" className="mt-picker-item" onClick={() => choose(v)}>
                  <span className="mt-picker-thumb">
                    <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                    {formatDuration(v.durationMs) && <span>{formatDuration(v.durationMs)}</span>}
                  </span>
                  <span className="mt-picker-info">
                    <span className="mt-picker-title">{v.title || 'Vidéo sans titre'}</span>
                    <span className="mt-picker-meta">
                      <span className="mt-stars">{'★'.repeat(levelToFilledStars(v.sourceIndex))}</span>
                      {v.creators?.length > 0 && <span>{v.creators.join(', ')}</span>}
                      {v.tags?.length > 0 && <span className="mt-picker-tags">{v.tags.map((t) => `#${t}`).join(' ')}</span>}
                    </span>
                  </span>
                  <span className="mt-picker-go">{mode === 'video' ? 'Choisir' : 'Choisir un passage →'}</span>
                </button>
              ))}
            </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
