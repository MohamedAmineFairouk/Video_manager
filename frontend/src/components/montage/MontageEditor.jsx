import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, storyboardUrl, thumbnailUrl } from '../../api/client'
import { STORYBOARD_COLS, STORYBOARD_ROWS, STORYBOARD_FRAME_COUNT } from '../../utils'
import { requestClipNotificationPermission } from '../ClipJobsTray'
import { toast } from '../../toast'
import { previewUrl } from '../NewVideosModal'
import VideoPickerModal from './VideoPickerModal'
import { formatTime, parseTime } from './time'

const MIN_CLIP = 0.5 // secondes, même minimum que le backend (VideoClipService)
const VOLUME_MIN = 0.1
const VOLUME_MAX = 3
const VOLUME_PRESETS = [0.5, 1, 1.5, 2]
const FADE_PRESETS = [0, 0.5, 1, 2, 3]
const TRANSITION_PRESETS = [0.5, 1, 2]
const HISTORY_MAX = 60
const SOURCE_COLORS = ['var(--mt-src-0)', '#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb923c']

let uidSeq = 1
const makeClip = (videoId, start, end, transition = 'cut', transitionDuration = 1) => ({ uid: uidSeq++, videoId, start, end, transition, transitionDuration })
const lengthOf = (c) => c.end - c.start

function frameStyle(videoId, ratio) {
  const i = Math.max(0, Math.min(STORYBOARD_FRAME_COUNT - 1, Math.floor(ratio * STORYBOARD_FRAME_COUNT)))
  return {
    backgroundImage: `url(${storyboardUrl(videoId)})`,
    backgroundSize: `${STORYBOARD_COLS * 100}% ${STORYBOARD_ROWS * 100}%`,
    backgroundPosition: `${((i % STORYBOARD_COLS) / (STORYBOARD_COLS - 1)) * 100}% ${(Math.floor(i / STORYBOARD_COLS) / (STORYBOARD_ROWS - 1)) * 100}%`,
  }
}

function TimeInput({ value, onCommit }) {
  const [draft, setDraft] = useState(formatTime(value))
  useEffect(() => { setDraft(formatTime(value)) }, [value])
  const commit = () => {
    const parsed = parseTime(draft)
    if (parsed == null) setDraft(formatTime(value)); else onCommit(parsed)
  }
  return <input className="mt-time-input" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}

// Durée finale réelle (les fondus enchaînés font se chevaucher deux clips), même règle que le serveur.
function effectiveTransitions(clips) {
  return clips.map((c, i) => {
    if (i === 0 || c.transition !== 'fade') return 0
    const limit = Math.min(lengthOf(clips[i - 1]), lengthOf(c)) * 0.45
    const t = Math.min(3, Math.max(0.2, c.transitionDuration || 1), limit)
    return t >= 0.2 ? t : 0
  })
}

/**
 * Éditeur de montage façon logiciel de montage : une timeline de clips pris dans une ou plusieurs
 * vidéos (couper, supprimer, dupliquer, réordonner, rogner, insérer ou remplacer par un passage
 * d'une autre vidéo), transitions (coupe / fondu enchaîné), fondu au noir et son. Le résultat est
 * calculé côté serveur : nouvelle vidéo, ou remplacement de la vidéo d'origine.
 */
export default function MontageEditor({ video, startTime = 0, onClose, onReleaseSource }) {
  const mainDuration = video.durationMs ? video.durationMs / 1000 : 0
  const videoRef = useRef(null)
  const innerRef = useRef(null)
  const playheadRef = useRef(null)
  const fadeOverlayRef = useRef(null)
  const audioRef = useRef(null)

  const [sources, setSources] = useState(() => ({ [video.id]: video }))
  const [clips, setClips] = useState(() => [makeClip(video.id, 0, mainDuration)])
  const [past, setPast] = useState([])
  const [future, setFuture] = useState([])
  const [sel, setSel] = useState(0)
  const [time, setTime] = useState(0) // position sur la timeline
  const [playing, setPlaying] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [hover, setHover] = useState(null)
  const [dragOver, setDragOver] = useState(null) // { index, after }

  const [mode, setMode] = useState('new') // new | replace
  const [title, setTitle] = useState(`${video.title || 'Vidéo'}_montage`)
  const [fadeIn, setFadeIn] = useState(0)
  const [fadeOut, setFadeOut] = useState(0)
  const [volume, setVolume] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [picker, setPicker] = useState(null) // { kind: 'insert' | 'replace' | 'swap' }
  const [confirm, setConfirm] = useState(null) // { kind: 'replace' | 'swap' | 'close', video? | newFile? }

  // ---------- Dérivés ----------
  const starts = useMemo(() => {
    let acc = 0
    return clips.map((c) => { const s = acc; acc += lengthOf(c); return s })
  }, [clips])
  const total = useMemo(() => clips.reduce((a, c) => a + lengthOf(c), 0), [clips])
  const transitions = useMemo(() => effectiveTransitions(clips), [clips])
  const finalDuration = total - transitions.reduce((a, t) => a + t, 0)
  const sourceOrder = useMemo(() => [...new Set(clips.map((c) => c.videoId))], [clips])
  const colorOf = (videoId) => SOURCE_COLORS[Math.max(0, [video.id, ...sourceOrder.filter((id) => id !== video.id)].indexOf(videoId)) % SOURCE_COLORS.length]
  const dirty = past.length > 0
  const selClip = clips[sel] || null

  const clipsRef = useRef(clips); clipsRef.current = clips
  const startsRef = useRef(starts); startsRef.current = starts
  const sourcesRef = useRef(sources); sourcesRef.current = sources
  const activeRef = useRef(0)
  const pendingRef = useRef(null) // { time, play } à appliquer quand la nouvelle source est chargée
  const fadesRef = useRef({ fadeIn, fadeOut, total }); fadesRef.current = { fadeIn, fadeOut, total }

  // ---------- Historique ----------
  const commit = useCallback((next, nextSel) => {
    setPast((p) => [...p.slice(-HISTORY_MAX + 1), clipsRef.current])
    setFuture([])
    setClips(next)
    if (nextSel != null) setSel(Math.max(0, Math.min(next.length - 1, nextSel)))
  }, [])
  const undo = () => {
    if (!past.length) return
    setFuture((f) => [clips, ...f])
    setClips(past[past.length - 1])
    setPast((p) => p.slice(0, -1))
  }
  const redo = () => {
    if (!future.length) return
    setPast((p) => [...p, clips])
    setClips(future[0])
    setFuture((f) => f.slice(1))
  }
  useEffect(() => { if (sel > clips.length - 1) setSel(Math.max(0, clips.length - 1)) }, [clips.length, sel])

  // ---------- Lecture de la timeline ----------
  const locate = useCallback((t) => {
    const cs = clipsRef.current
    const st = startsRef.current
    let i = cs.length - 1
    for (let k = 0; k < cs.length; k++) { if (t < st[k] + lengthOf(cs[k])) { i = k; break } }
    return { index: Math.max(0, i), local: cs[Math.max(0, i)] ? cs[Math.max(0, i)].start + Math.max(0, t - st[Math.max(0, i)]) : 0 }
  }, [])

  const loadClip = useCallback((index, local, play) => {
    const el = videoRef.current
    const clip = clipsRef.current[index]
    if (!el || !clip) return
    activeRef.current = index
    const url = sourcesRef.current[clip.videoId]?.url
    if (!url) return
    if (el.dataset.src !== url) {
      el.dataset.src = url
      pendingRef.current = { time: local, play }
      el.src = url
    } else {
      el.currentTime = local
      if (play) el.play().catch(() => {})
    }
  }, [])

  const seekTimeline = useCallback((t, play) => {
    const clamped = Math.max(0, Math.min(t, Math.max(0, total - 0.01)))
    const { index, local } = locate(clamped)
    const el = videoRef.current
    loadClip(index, local, play ?? (el ? !el.paused : false))
    setTime(clamped)
  }, [locate, loadClip, total])

  const onLoadedMetadata = () => {
    const el = videoRef.current
    const p = pendingRef.current
    if (!el || !p) return
    pendingRef.current = null
    el.currentTime = p.time
    if (p.play) el.play().catch(() => {})
  }

  // Boucle d'animation : enchaîne les clips, déplace la tête de lecture, simule les fondus au noir.
  useEffect(() => {
    let raf
    let lastState = 0
    const loop = (now) => {
      const el = videoRef.current
      const cs = clipsRef.current
      const st = startsRef.current
      const i = activeRef.current
      const clip = cs[i]
      if (el && clip && !pendingRef.current) {
        let t = st[i] + Math.max(0, el.currentTime - clip.start)
        if (!el.paused && el.currentTime >= clip.end - 0.03) {
          const next = cs[i + 1]
          if (next) {
            const contiguous = next.videoId === clip.videoId && Math.abs(next.start - clip.end) < 0.05
            if (contiguous) activeRef.current = i + 1
            else loadClip(i + 1, next.start, true)
            t = st[i + 1]
          } else {
            el.pause()
            t = st[i] + lengthOf(clip)
          }
        }
        const { fadeIn: fi, fadeOut: fo, total: tot } = fadesRef.current
        if (playheadRef.current && tot > 0) playheadRef.current.style.left = `${(Math.min(t, tot) / tot) * 100}%`
        if (fadeOverlayRef.current) {
          let o = 0
          if (fi > 0 && t < fi) o = 1 - t / fi
          if (fo > 0 && t > tot - fo) o = Math.max(o, (t - (tot - fo)) / fo)
          fadeOverlayRef.current.style.opacity = String(Math.max(0, Math.min(1, o)))
        }
        if (now - lastState > 120) { lastState = now; setTime(t) }
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [loadClip])

  // Position de départ : là où l'utilisateur en était dans le lecteur.
  useEffect(() => { seekTimeline(Math.min(startTime || 0, Math.max(0, mainDuration - 0.1)), false) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // La timeline a changé (coupe, suppression, rognage…) : l'aperçu se recale sur la même position.
  const firstClipsRef = useRef(true)
  useEffect(() => {
    if (firstClipsRef.current) { firstClipsRef.current = false; return }
    const el = videoRef.current
    seekTimeline(time, el ? !el.paused : false)
  }, [clips]) // eslint-disable-line react-hooks/exhaustive-deps

  const togglePlay = () => {
    const el = videoRef.current
    if (!el) return
    audioRef.current?.ctx.resume?.()
    if (el.paused) {
      if (time >= total - 0.05) seekTimeline(0, true); else el.play().catch(() => {})
    } else el.pause()
  }

  // Son de l'aperçu (au-dessus de 100 % : passage par Web Audio, comme l'ancien éditeur).
  const changeVolume = (value) => {
    const v = Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, Number(value) || 1))
    setVolume(v)
    const el = videoRef.current
    if (!el) return
    if (!audioRef.current) {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (Ctx) {
        try {
          const ctx = new Ctx()
          const gain = ctx.createGain()
          ctx.createMediaElementSource(el).connect(gain).connect(ctx.destination)
          audioRef.current = { ctx, gain }
        } catch { audioRef.current = null }
      }
    }
    if (audioRef.current) { audioRef.current.gain.gain.value = v; audioRef.current.ctx.resume?.() }
  }
  useEffect(() => () => { audioRef.current?.ctx.close?.() }, [])

  // ---------- Opérations sur les clips ----------
  const playheadClip = () => locate(Math.min(time, Math.max(0, total - 0.01)))

  const splitAtPlayhead = () => {
    const { index, local } = playheadClip()
    const c = clips[index]
    if (!c || local - c.start < MIN_CLIP || c.end - local < MIN_CLIP) { toast.info('Trop près du bord du clip pour couper', { icon: '✂' }); return }
    const next = [...clips]
    next.splice(index, 1, { ...c, end: local }, makeClip(c.videoId, local, c.end))
    commit(next, index + 1)
  }

  const deleteClip = (index = sel) => {
    if (clips.length <= 1) { toast.info('La timeline doit garder au moins un clip'); return }
    const next = clips.filter((_, i) => i !== index)
    if (next[0]) next[0] = { ...next[0], transition: 'cut' }
    commit(next, Math.min(index, next.length - 1))
  }

  const duplicateClip = (index = sel) => {
    const c = clips[index]
    if (!c) return
    const next = [...clips]
    next.splice(index + 1, 0, makeClip(c.videoId, c.start, c.end))
    commit(next, index + 1)
  }

  const moveClip = (from, to) => {
    if (from === to || to < 0 || to >= clips.length) return
    const next = [...clips]
    const [c] = next.splice(from, 1)
    next.splice(to, 0, c)
    if (next[0].transition !== 'cut') next[0] = { ...next[0], transition: 'cut' }
    commit(next, to)
  }

  const trimHere = (side) => {
    const { index, local } = playheadClip()
    const c = clips[index]
    if (!c) return
    if (side === 'start' && c.end - local < MIN_CLIP) return
    if (side === 'end' && local - c.start < MIN_CLIP) return
    commit(clips.map((x, i) => (i === index ? { ...x, [side]: local } : x)), index)
  }

  const updateClip = (index, patch) => {
    commit(clips.map((c, i) => {
      if (i !== index) return c
      const n = { ...c, ...patch }
      const max = (sources[n.videoId]?.durationMs || 0) / 1000 || Infinity
      n.start = Math.max(0, Math.min(n.start, max - MIN_CLIP))
      n.end = Math.min(max, Math.max(n.end, n.start + MIN_CLIP))
      return n
    }), index)
  }

  const resetTimeline = () => commit([makeClip(video.id, 0, mainDuration)], 0)

  const onPicked = ({ video: v, start, end, action }) => {
    setSources((s) => ({ ...s, [v.id]: v }))
    sourcesRef.current = { ...sourcesRef.current, [v.id]: v }
    const clip = makeClip(v.id, start, end)
    const next = [...clips]
    let at
    if (action === 'replace' && clips[sel]) { next.splice(sel, 1, { ...clip, transition: clips[sel].transition, transitionDuration: clips[sel].transitionDuration }); at = sel }
    else if (action === 'start') { next.unshift(clip); at = 0 }
    else if (action === 'after' && clips.length) { next.splice(sel + 1, 0, clip); at = sel + 1 }
    else { next.push(clip); at = next.length - 1 }
    if (next[0].transition !== 'cut') next[0] = { ...next[0], transition: 'cut' }
    commit(next, at)
    setPicker(null)
    toast.success(action === 'replace' ? 'Clip remplacé' : 'Passage ajouté', { icon: '🎬', detail: v.title })
  }

  // ---------- Timeline : glisser ----------
  const timeFromClientX = useCallback((clientX) => {
    const r = innerRef.current?.getBoundingClientRect()
    if (!r || !total) return 0
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * total
  }, [total])

  const startTrim = (e, index, side) => {
    e.preventDefault(); e.stopPropagation()
    setSel(index)
    const origin = clipsRef.current
    const c = origin[index]
    const x0 = e.clientX
    const width = innerRef.current?.getBoundingClientRect().width || 1
    const secPerPx = total / width
    const max = (sources[c.videoId]?.durationMs || 0) / 1000 || Infinity
    let committed = false
    const move = (ev) => {
      const dt = (ev.clientX - x0) * secPerPx
      const n = { ...c }
      if (side === 'start') n.start = Math.max(0, Math.min(c.start + dt, c.end - MIN_CLIP))
      else n.end = Math.min(max, Math.max(c.end + dt, c.start + MIN_CLIP))
      if (!committed) { setPast((p) => [...p.slice(-HISTORY_MAX + 1), origin]); setFuture([]); committed = true }
      setClips(origin.map((x, i) => (i === index ? n : x)))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true })
  }

  const onTrackPointerDown = (e) => {
    if (e.button !== 0) return
    const t = timeFromClientX(e.clientX)
    seekTimeline(t)
    setSel(locate(Math.min(t, total - 0.01)).index)
  }

  // ---------- Export ----------
  const submit = async () => {
    setConfirm(null)
    if (busy || !clips.length) return
    setBusy(true)
    setError('')
    requestClipNotificationPermission()
    try {
      const payload = {
        title: title.trim(),
        mode,
        volume,
        fadeIn,
        fadeOut,
        clips: clips.map((c) => ({ videoId: c.videoId, start: c.start, end: c.end, transition: c.transition, transitionDuration: c.transitionDuration })),
      }
      videoRef.current?.pause()
      const job = await api.post(`/videos/${video.id}/montage`, payload)
      window.dispatchEvent(new CustomEvent('ar44:clip-job-started', { detail: job }))
      toast.info(mode === 'replace' ? 'Remplacement de la vidéo lancé' : 'Création du montage lancée', { icon: '🎬', detail: 'Suivi en bas à gauche' })
      if (mode === 'replace') onReleaseSource?.()
      onClose()
    } catch (e) {
      setError(e.message || 'Le montage a échoué.')
      setBusy(false)
    }
  }

  // from : { video } de la bibliothèque, ou { newFile } du dossier « Nouvelles vidéos »
  const submitSwap = async ({ video: from, newFile }) => {
    setConfirm(null)
    setBusy(true)
    try {
      videoRef.current?.pause()
      const job = newFile
        ? await api.post(`/videos/${video.id}/replace-file/new`, { name: newFile.name })
        : await api.post(`/videos/${video.id}/replace-file?fromVideoId=${from.id}`)
      window.dispatchEvent(new CustomEvent('ar44:clip-job-started', { detail: job }))
      toast.info('Remplacement du fichier lancé', { icon: '⇄', detail: newFile ? newFile.name : from.title })
      onReleaseSource?.()
      onClose()
    } catch (e) {
      setError(e.message || 'Le remplacement a échoué.')
      setBusy(false)
    }
  }

  const requestClose = () => { if (busy) return; if (dirty) setConfirm({ kind: 'close' }); else onClose() }

  // ---------- Clavier (prioritaire sur celui du lecteur) ----------
  useEffect(() => {
    function onKeyDown(e) {
      if (picker) return
      const tag = document.activeElement?.tagName
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      if (e.key === 'Escape') { e.stopImmediatePropagation(); if (confirm) setConfirm(null); else requestClose(); return }
      if (typing) return
      const ctrl = e.ctrlKey || e.metaKey
      if (e.key === ' ') { e.preventDefault(); togglePlay() }
      else if (e.key === 'ArrowLeft') seekTimeline(time - (e.shiftKey ? 1 : 5))
      else if (e.key === 'ArrowRight') seekTimeline(time + (e.shiftKey ? 1 : 5))
      else if (ctrl && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) { e.preventDefault(); undo() }
      else if (ctrl && (e.key === 'y' || e.key === 'Y' || ((e.key === 'z' || e.key === 'Z') && e.shiftKey))) { e.preventDefault(); redo() }
      else if (e.key === 's' || e.key === 'S') splitAtPlayhead()
      else if (e.key === 'Delete' || e.key === 'Backspace') deleteClip()
      else if (e.key === 'd' || e.key === 'D') duplicateClip()
      else if (e.key === 'i' || e.key === 'I') trimHere('start')
      else if (e.key === 'o' || e.key === 'O') trimHere('end')
      else return
      e.stopImmediatePropagation()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })

  const pct = (t) => (total ? `${(t / total) * 100}%` : '0%')
  const rulerStep = (() => {
    const visible = total / zoom
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]
    return steps.find((s) => visible / s <= 12) || 3600
  })()
  const selSource = selClip ? sources[selClip.videoId] : null

  return (
    <div className="modal-overlay mt-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div className="mt-editor" style={{ '--mt-src-0': 'rgb(var(--c-a))' }}>
        {/* ---------- En-tête ---------- */}
        <header className="mt-header">
          <div className="mt-header-icon">🎬</div>
          <div className="mt-header-text">
            <h2>Montage</h2>
            <span title={video.title}>{video.title || 'Vidéo'}</span>
          </div>
          <div className="mt-header-actions">
            <button type="button" className="mt-ghost-btn" disabled={!past.length} onClick={undo} title="Annuler (Ctrl+Z)">↶ Annuler</button>
            <button type="button" className="mt-ghost-btn" disabled={!future.length} onClick={redo} title="Rétablir (Ctrl+Y)">↷ Rétablir</button>
            <button type="button" className="mt-ghost-btn" onClick={() => setPicker({ kind: 'swap' })} disabled={busy} title="Remplacer le fichier de cette vidéo par celui d'une autre vidéo de la bibliothèque ou par une nouvelle vidéo">⇄ Remplacer le fichier…</button>
            <button type="button" className="mt-round-btn" title="Fermer (Échap)" onClick={requestClose} disabled={busy}>✕</button>
          </div>
        </header>

        <div className="mt-main">
          {/* ---------- Aperçu ---------- */}
          <section className="mt-preview-col">
            <div className="mt-preview">
              <video
                ref={videoRef}
                onLoadedMetadata={onLoadedMetadata}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onClick={togglePlay}
              />
              <div className="mt-fade-overlay" ref={fadeOverlayRef} />
              {selClip && <span className="mt-preview-badge" style={{ '--c': colorOf(clips[locate(Math.min(time, total - 0.01)).index]?.videoId) }}>Clip {locate(Math.min(time, total - 0.01)).index + 1}/{clips.length}</span>}
            </div>
            <div className="mt-transport">
              <button type="button" className="mt-icon-btn" title="Début" onClick={() => seekTimeline(0)}>⏮</button>
              <button type="button" className="mt-icon-btn" title="Reculer de 5 s (←)" onClick={() => seekTimeline(time - 5)}>⏪</button>
              <button type="button" className="mt-icon-btn" title="−1 s (Maj+←)" onClick={() => seekTimeline(time - 1)}>−1s</button>
              <button type="button" className="mt-play-btn" title="Lecture / pause (Espace)" onClick={togglePlay}>{playing ? '⏸' : '▶'}</button>
              <button type="button" className="mt-icon-btn" title="+1 s (Maj+→)" onClick={() => seekTimeline(time + 1)}>+1s</button>
              <button type="button" className="mt-icon-btn" title="Avancer de 5 s (→)" onClick={() => seekTimeline(time + 5)}>⏩</button>
              <span className="mt-clock big">{formatTime(time)} <small>/ {formatTime(total)}</small></span>
            </div>
            <p className="mt-hint">Aperçu en coupes franches : les fondus enchaînés sont appliqués au rendu final.</p>
          </section>

          {/* ---------- Panneau latéral ---------- */}
          <aside className="mt-side">
            <div className="mt-card">
              <div className="mt-card-title">Clip sélectionné {selClip && <span className="mt-num" style={{ '--c': colorOf(selClip.videoId) }}>{sel + 1}</span>}</div>
              {selClip && selSource ? (
                <>
                  <div className="mt-clip-source">
                    <img src={thumbnailUrl(selSource.id)} alt="" />
                    <div>
                      <span className="mt-clip-source-title" title={selSource.title}>{selSource.title || 'Vidéo'}</span>
                      <span className="mt-muted">{selSource.id === video.id ? 'Vidéo éditée' : 'Autre vidéo'} · {formatTime((selSource.durationMs || 0) / 1000)}</span>
                    </div>
                  </div>
                  <div className="mt-clip-times">
                    <label><span>Début</span><TimeInput value={selClip.start} onCommit={(t) => updateClip(sel, { start: Math.min(t, selClip.end - MIN_CLIP) })} /></label>
                    <span className="mt-arrow">→</span>
                    <label><span>Fin</span><TimeInput value={selClip.end} onCommit={(t) => updateClip(sel, { end: Math.max(t, selClip.start + MIN_CLIP) })} /></label>
                    <span className="mt-clip-dur">{formatTime(lengthOf(selClip))}</span>
                  </div>

                  {sel > 0 && (
                    <div className="mt-transition">
                      <span className="mt-label">Transition avant ce clip</span>
                      <div className="mt-segment">
                        <button type="button" className={selClip.transition === 'cut' ? 'active' : ''} onClick={() => updateClip(sel, { transition: 'cut' })}>✂ Coupe</button>
                        <button type="button" className={selClip.transition === 'fade' ? 'active' : ''} onClick={() => updateClip(sel, { transition: 'fade' })}>◐ Fondu enchaîné</button>
                      </div>
                      {selClip.transition === 'fade' && (
                        <div className="mt-chips">
                          {TRANSITION_PRESETS.map((d) => (
                            <button key={d} type="button" className={`mt-chip ${selClip.transitionDuration === d ? 'active' : ''}`} onClick={() => updateClip(sel, { transitionDuration: d })}>{d} s</button>
                          ))}
                          {transitions[sel] > 0 && transitions[sel] < selClip.transitionDuration - 0.01 && <span className="mt-muted">réduit à {transitions[sel].toFixed(1)} s (clip court)</span>}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-clip-actions">
                    <button type="button" onClick={() => seekTimeline(starts[sel], true)} title="Lire depuis le début du clip">▶ Lire</button>
                    <button type="button" onClick={() => setPicker({ kind: 'replace' })} title="Remplacer ce clip par un passage d'une autre vidéo">⇄ Remplacer par…</button>
                    <button type="button" onClick={() => duplicateClip()} title="Dupliquer (D)">⧉ Dupliquer</button>
                    <button type="button" onClick={() => moveClip(sel, sel - 1)} disabled={sel === 0} title="Déplacer vers la gauche">◀</button>
                    <button type="button" onClick={() => moveClip(sel, sel + 1)} disabled={sel >= clips.length - 1} title="Déplacer vers la droite">▶</button>
                    <button type="button" className="danger" onClick={() => deleteClip()} disabled={clips.length <= 1} title="Supprimer (Suppr)">🗑 Supprimer</button>
                  </div>
                </>
              ) : <p className="mt-muted">Clique sur un clip de la timeline.</p>}
            </div>

            <div className="mt-card">
              <div className="mt-card-title">Exporter</div>
              <div className="mt-segment big">
                <button type="button" className={mode === 'new' ? 'active' : ''} onClick={() => { setMode('new'); if (title === (video.title || '')) setTitle(`${video.title || 'Vidéo'}_montage`) }}>
                  <b>✨ Nouvelle vidéo</b><small>l’originale reste intacte</small>
                </button>
                <button type="button" className={mode === 'replace' ? 'active' : ''} onClick={() => { setMode('replace'); setTitle(video.title || '') }}>
                  <b>♻ Remplacer l’original</b><small>même fiche, vues, playlists</small>
                </button>
              </div>

              <label className="mt-label">Titre</label>
              <input className="mt-input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />

              <div className="mt-fades">
                <div>
                  <span className="mt-label">Fondu au noir · début</span>
                  <div className="mt-chips">
                    {FADE_PRESETS.map((d) => <button key={d} type="button" className={`mt-chip ${fadeIn === d ? 'active' : ''}`} onClick={() => setFadeIn(d)}>{d ? `${d} s` : 'Aucun'}</button>)}
                  </div>
                </div>
                <div>
                  <span className="mt-label">Fondu au noir · fin</span>
                  <div className="mt-chips">
                    {FADE_PRESETS.map((d) => <button key={d} type="button" className={`mt-chip ${fadeOut === d ? 'active' : ''}`} onClick={() => setFadeOut(d)}>{d ? `${d} s` : 'Aucun'}</button>)}
                  </div>
                </div>
              </div>

              <span className="mt-label">Son</span>
              <div className="mt-volume">
                <span>{volume < 0.6 ? '🔈' : volume <= 1.2 ? '🔉' : '🔊'}</span>
                <input type="range" min={VOLUME_MIN} max={VOLUME_MAX} step="0.05" value={volume} onChange={(e) => changeVolume(e.target.value)} style={{ '--fill': `${((volume - VOLUME_MIN) / (VOLUME_MAX - VOLUME_MIN)) * 100}%` }} />
                <b className={Math.abs(volume - 1) > 0.005 ? 'changed' : ''}>{Math.round(volume * 100)} %</b>
              </div>
              <div className="mt-chips">
                {VOLUME_PRESETS.map((p) => <button key={p} type="button" className={`mt-chip ${Math.abs(volume - p) < 0.005 ? 'active' : ''}`} onClick={() => changeVolume(p)}>{p === 1 ? 'Original' : `${Math.round(p * 100)} %`}</button>)}
              </div>

              <div className="mt-summary">
                <div><b>{formatTime(finalDuration)}</b><span>durée finale</span></div>
                <div><b>{clips.length}</b><span>clip{clips.length > 1 ? 's' : ''}</span></div>
                <div><b>{sourceOrder.length}</b><span>vidéo{sourceOrder.length > 1 ? 's' : ''}</span></div>
              </div>

              {error && <p className="mt-error">{error}</p>}
              <button
                type="button"
                className={`btn mt-export ${mode === 'replace' ? 'danger' : ''}`}
                disabled={busy || !clips.length || (mode === 'new' && !title.trim())}
                onClick={() => (mode === 'replace' ? setConfirm({ kind: 'replace' }) : submit())}
              >{busy ? 'Envoi…' : mode === 'replace' ? '♻ Remplacer la vidéo' : '✨ Créer la vidéo'}</button>
              <p className="mt-hint">Le rendu se fait en arrière-plan ; une notification signale la fin.</p>
            </div>
          </aside>
        </div>

        {/* ---------- Timeline ---------- */}
        <section className="mt-timeline">
          <div className="mt-toolbar">
            <button type="button" className="mt-tool" onClick={splitAtPlayhead} title="Couper le clip à la tête de lecture (S)"><span>✂</span>Couper</button>
            <button type="button" className="mt-tool" onClick={() => trimHere('start')} title="Supprimer le début du clip jusqu'à la tête de lecture (I)"><span>⇤</span>Rogner début</button>
            <button type="button" className="mt-tool" onClick={() => trimHere('end')} title="Supprimer la fin du clip depuis la tête de lecture (O)"><span>⇥</span>Rogner fin</button>
            <button type="button" className="mt-tool" onClick={() => deleteClip()} disabled={clips.length <= 1} title="Supprimer le clip sélectionné (Suppr)"><span>🗑</span>Supprimer</button>
            <span className="mt-tool-sep" />
            <button type="button" className="mt-tool accent" onClick={() => setPicker({ kind: 'insert' })} title="Ajouter un passage d'une autre vidéo"><span>＋</span>Ajouter un passage</button>
            <button type="button" className="mt-tool" onClick={() => setPicker({ kind: 'replace' })} disabled={!selClip} title="Remplacer le clip sélectionné par un passage d'une autre vidéo"><span>⇄</span>Remplacer le clip</button>
            <span className="mt-spacer" />
            <button type="button" className="mt-tool subtle" onClick={resetTimeline} title="Revenir à la vidéo d'origine entière"><span>↺</span>Réinitialiser</button>
            <label className="mt-zoom" title="Zoom de la timeline">
              <span>🔍</span>
              <input type="range" min="1" max="12" step="0.5" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ '--fill': `${((zoom - 1) / 11) * 100}%` }} />
            </label>
          </div>

          <div className="mt-track-scroll">
            <div className="mt-track-inner" ref={innerRef} style={{ width: `${zoom * 100}%` }}>
              <div className="mt-ruler" onPointerDown={onTrackPointerDown}>
                {Array.from({ length: Math.floor(total / rulerStep) + 1 }, (_, k) => (
                  <span key={k} className="mt-tick" style={{ left: pct(k * rulerStep) }}>{formatTime(k * rulerStep).replace(/\.0$/, '')}</span>
                ))}
              </div>
              <div
                className="mt-track"
                onPointerDown={onTrackPointerDown}
                onMouseMove={(e) => { const r = innerRef.current?.getBoundingClientRect(); if (r) setHover({ x: e.clientX - r.left, t: timeFromClientX(e.clientX) }) }}
                onMouseLeave={() => setHover(null)}
              >
                {clips.map((c, i) => {
                  const src = sources[c.videoId]
                  const srcDur = (src?.durationMs || 0) / 1000 || lengthOf(c)
                  const frames = Math.max(1, Math.min(24, Math.round((lengthOf(c) / (total || 1)) * 24 * zoom)))
                  return (
                    <div
                      key={c.uid}
                      className={`mt-clip ${i === sel ? 'selected' : ''} ${dragOver?.index === i ? (dragOver.after ? 'drop-after' : 'drop-before') : ''}`}
                      style={{ width: pct(lengthOf(c)), '--c': colorOf(c.videoId) }}
                      draggable
                      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)) }}
                      onDragOver={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setDragOver({ index: i, after: e.clientX > r.left + r.width / 2 }) }}
                      onDragLeave={() => setDragOver(null)}
                      onDrop={(e) => {
                        e.preventDefault()
                        const from = Number(e.dataTransfer.getData('text/plain'))
                        const after = dragOver?.after
                        setDragOver(null)
                        if (!Number.isFinite(from)) return
                        let to = after ? i + 1 : i
                        if (from < to) to -= 1
                        moveClip(from, to)
                      }}
                      onDragEnd={() => setDragOver(null)}
                      title={`${src?.title || 'Vidéo'} · ${formatTime(c.start)} → ${formatTime(c.end)}`}
                    >
                      <div className="mt-clip-frames">
                        {Array.from({ length: frames }, (_, j) => (
                          <span key={j} style={frameStyle(c.videoId, (c.start + ((j + 0.5) / frames) * lengthOf(c)) / srcDur)} />
                        ))}
                      </div>
                      <div className="mt-clip-label">
                        <span className="mt-clip-num">{i + 1}</span>
                        <span className="mt-clip-name">{src?.title || 'Vidéo'}</span>
                        <span className="mt-clip-len">{formatTime(lengthOf(c))}</span>
                      </div>
                      <span className="mt-trim start" onPointerDown={(e) => startTrim(e, i, 'start')} />
                      <span className="mt-trim end" onPointerDown={(e) => startTrim(e, i, 'end')} />
                      {i > 0 && (
                        <button
                          type="button"
                          className={`mt-junction ${c.transition === 'fade' ? 'fade' : ''}`}
                          title={c.transition === 'fade' ? `Fondu enchaîné ${transitions[i].toFixed(1)} s (clic : coupe franche)` : 'Coupe franche (clic : fondu enchaîné)'}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => { e.stopPropagation(); updateClip(i, { transition: c.transition === 'fade' ? 'cut' : 'fade' }) }}
                        >{c.transition === 'fade' ? '◐' : '│'}</button>
                      )}
                    </div>
                  )
                })}
                {fadeIn > 0 && <div className="mt-fade-mark start" style={{ width: pct(Math.min(fadeIn, total / 3)) }} title={`Fondu au noir ${fadeIn} s`} />}
                {fadeOut > 0 && <div className="mt-fade-mark end" style={{ width: pct(Math.min(fadeOut, total / 3)) }} title={`Fondu au noir ${fadeOut} s`} />}
                <div className="mt-timeline-playhead" ref={playheadRef} style={{ left: pct(time) }} />
                {hover && <div className="mt-hover-time" style={{ left: hover.x }}>{formatTime(hover.t)}</div>}
              </div>
            </div>
          </div>
          <div className="mt-shortcuts">
            <span><kbd>Espace</kbd> lecture</span>
            <span><kbd>S</kbd> couper</span>
            <span><kbd>I</kbd>/<kbd>O</kbd> rogner</span>
            <span><kbd>D</kbd> dupliquer</span>
            <span><kbd>Suppr</kbd> supprimer</span>
            <span><kbd>Ctrl+Z</kbd> annuler</span>
            <span>Glisse un clip pour le déplacer, ses bords pour le rogner, clique entre deux clips pour un fondu.</span>
          </div>
        </section>

        {/* ---------- Confirmations ---------- */}
        {confirm && (
          <div className="mt-confirm-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirm(null) }}>
            <div className="mt-confirm">
              {confirm.kind === 'close' && (
                <>
                  <h4>Quitter le montage ?</h4>
                  <p>Les modifications de la timeline seront perdues.</p>
                  <div className="mt-confirm-actions">
                    <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>Continuer le montage</button>
                    <button type="button" className="btn danger" onClick={onClose}>Quitter</button>
                  </div>
                </>
              )}
              {confirm.kind === 'replace' && (
                <>
                  <h4>♻ Remplacer « {video.title} » ?</h4>
                  <p>Le fichier de la vidéo sera remplacé par le montage ({formatTime(finalDuration)}). Sa fiche est conservée : titre, tags, étoiles, vues et playlists. L’ancien fichier est déplacé dans le dossier <b>a_supprimer</b>.</p>
                  <div className="mt-confirm-actions">
                    <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>Annuler</button>
                    <button type="button" className="btn danger" onClick={submit}>Remplacer</button>
                  </div>
                </>
              )}
              {confirm.kind === 'swap' && confirm.newFile && (
                <>
                  <h4>⇄ Remplacer par une nouvelle vidéo ?</h4>
                  <div className="mt-swap-preview">
                    <div><img src={previewUrl(confirm.newFile)} alt="" /><span title={confirm.newFile.name}>{confirm.newFile.name}</span><small>nouvelle vidéo</small></div>
                    <span className="mt-swap-arrow">→</span>
                    <div><img src={thumbnailUrl(video.id)} alt="" /><span>{video.title}</span><small>fiche conservée</small></div>
                  </div>
                  <p>« {confirm.newFile.name} » devient le fichier de « {video.title} ». La fiche (titre, tags, étoiles, vues, playlists) est conservée, sauf les ancres 📍 de l’ancienne vidéo, qui sont effacées. L’ancien fichier part dans <b>a_supprimer</b>. La nouvelle vidéo quitte le dossier une fois sa copie vérifiée.</p>
                  <div className="mt-confirm-actions">
                    <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>Annuler</button>
                    <button type="button" className="btn danger" onClick={() => submitSwap(confirm)}>Remplacer le fichier</button>
                  </div>
                </>
              )}
              {confirm.kind === 'swap' && confirm.video && (
                <>
                  <h4>⇄ Remplacer le fichier ?</h4>
                  <div className="mt-swap-preview">
                    <div><img src={thumbnailUrl(confirm.video.id)} alt="" /><span>{confirm.video.title}</span><small>nouveau fichier</small></div>
                    <span className="mt-swap-arrow">→</span>
                    <div><img src={thumbnailUrl(video.id)} alt="" /><span>{video.title}</span><small>fiche conservée</small></div>
                  </div>
                  <p>Le fichier de « {video.title} » sera remplacé par une copie de celui de « {confirm.video.title} ». La fiche (titre, tags, étoiles, vues, playlists) est conservée, l’ancien fichier part dans <b>a_supprimer</b>. L’autre vidéo n’est pas modifiée.</p>
                  <div className="mt-confirm-actions">
                    <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>Annuler</button>
                    <button type="button" className="btn danger" onClick={() => submitSwap(confirm)}>Remplacer le fichier</button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {picker && (
          <VideoPickerModal
            title={picker.kind === 'swap' ? 'Choisir la vidéo dont le fichier remplacera celui-ci' : picker.kind === 'replace' ? `Remplacer le clip ${sel + 1} par…` : 'Ajouter un passage'}
            mode={picker.kind === 'swap' ? 'video' : 'range'}
            newVideos={picker.kind === 'swap'}
            excludeId={picker.kind === 'swap' ? video.id : undefined}
            actions={picker.kind === 'replace'
              ? [{ id: 'replace', label: `⇄ Remplacer le clip ${sel + 1}`, primary: true }]
              : [
                { id: 'start', label: '⇤ Au début' },
                ...(clips.length ? [{ id: 'after', label: `Après le clip ${sel + 1}` }] : []),
                { id: 'end', label: '＋ À la fin', primary: true },
              ]}
            onPick={(p) => {
              if (picker.kind === 'swap') { setPicker(null); setConfirm({ kind: 'swap', ...p }) }
              else onPicked(p)
            }}
            onClose={() => setPicker(null)}
          />
        )}
      </div>
    </div>
  )
}
