import { useEffect, useRef, useState } from 'react'
import { LEVELER_TARGET_MIN, LEVELER_TARGET_MAX, LEVELER_HISTORY_SIZE } from '../hooks/useAudioLeveler'

// Modes pensés par usage : chacun fixe un niveau cible.
const MODES = [
  { id: 'night', icon: '🌙', label: 'Nuit', desc: 'Doux, sans surprise', db: -28 },
  { id: 'voice', icon: '💬', label: 'Dialogues', desc: 'Voix posées et claires', db: -23 },
  { id: 'balanced', icon: '🎬', label: 'Équilibré', desc: 'Le réglage du quotidien', db: -20 },
  { id: 'music', icon: '🎵', label: 'Musique', desc: 'Plus de présence', db: -16 },
  { id: 'loud', icon: '🔊', label: 'Puissant', desc: 'Pièce bruyante', db: -12 },
]

const GRAPH_MIN_DB = -55
const GRAPH_MAX_DB = 0
const EQ_BARS = 5

const fmtDb = (db) => (db == null ? '—' : `${Math.round(db)}`)
const fmtSpan = (sec) => {
  const s = Math.round(sec)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
}
const fmtGain = (db) => `${db >= 0 ? '+' : '−'}${Math.abs(Math.round(db))}`

function readRgb(el, name, fallback) {
  const v = el ? getComputedStyle(el).getPropertyValue(name).trim() : ''
  return v ? v.split(/\s+/).join(',') : fallback
}

// Mini égaliseur animé du bouton : suit le spectre du son réellement entendu.
function EqBars({ getOutputAnalyser, enabled }) {
  const barsRef = useRef([])
  useEffect(() => {
    let raf
    let data = null
    const loop = () => {
      const an = getOutputAnalyser()
      if (an) {
        if (!data || data.length !== an.frequencyBinCount) data = new Uint8Array(an.frequencyBinCount)
        an.getByteFrequencyData(data)
      }
      for (let i = 0; i < EQ_BARS; i++) {
        const bar = barsRef.current[i]
        if (!bar) continue
        let v = 0
        if (an && data) {
          // Bandes réparties de façon logarithmique (graves à gauche, aigus à droite).
          const from = Math.floor(Math.pow(data.length * 0.6, i / EQ_BARS))
          const to = Math.max(from + 1, Math.floor(Math.pow(data.length * 0.6, (i + 1) / EQ_BARS)))
          let max = 0
          for (let j = from; j < to && j < data.length; j++) max = Math.max(max, data[j])
          v = max / 255
        }
        bar.style.transform = `scaleY(${Math.max(0.14, v)})`
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [getOutputAnalyser])
  return (
    <span className={`leveler-eq ${enabled ? 'on' : ''}`} aria-hidden="true">
      {Array.from({ length: EQ_BARS }, (_, i) => (
        <span key={i} ref={(el) => { barsRef.current[i] = el }} />
      ))}
    </span>
  )
}

// Animation principale : courbe du son d'origine (gris) et du son régulé (couleur) autour de la cible,
// avec le spectre en direct en fond.
function LevelGraph({ statsRef, getOutputAnalyser, enabled, targetDb }) {
  const canvasRef = useRef(null)
  const targetRef = useRef(targetDb)
  const enabledRef = useRef(enabled)
  targetRef.current = targetDb
  enabledRef.current = enabled

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    const accent = readRgb(canvas, '--c-a', '255,59,48')
    const accentPale = readRgb(canvas, '--c-a-pale', '255,228,228')
    let raf
    let spectrum = null
    let phase = 0

    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      phase += 0.06

      const left = 30
      const right = w - 8
      const top = 10
      const bottom = h - 10
      const y = (db) => {
        const c = Math.max(GRAPH_MIN_DB, Math.min(GRAPH_MAX_DB, db))
        return bottom - ((c - GRAPH_MIN_DB) / (GRAPH_MAX_DB - GRAPH_MIN_DB)) * (bottom - top)
      }

      // Spectre en fond.
      const an = getOutputAnalyser()
      if (an) {
        if (!spectrum || spectrum.length !== an.frequencyBinCount) spectrum = new Uint8Array(an.frequencyBinCount)
        an.getByteFrequencyData(spectrum)
        const bars = 40
        const bw = (right - left) / bars
        const usable = spectrum.length * 0.7
        for (let i = 0; i < bars; i++) {
          const from = Math.floor(Math.pow(usable, i / bars))
          const to = Math.max(from + 1, Math.floor(Math.pow(usable, (i + 1) / bars)))
          let max = 0
          for (let j = from; j < to && j < spectrum.length; j++) max = Math.max(max, spectrum[j])
          const bh = (max / 255) * (bottom - top) * 0.55
          if (bh < 1) continue
          const grad = ctx.createLinearGradient(0, bottom - bh, 0, bottom)
          grad.addColorStop(0, `rgba(${accent},0.22)`)
          grad.addColorStop(1, `rgba(${accent},0.04)`)
          ctx.fillStyle = grad
          ctx.fillRect(left + i * bw + 1, bottom - bh, Math.max(1, bw - 2), bh)
        }
      }

      // Grille.
      ctx.font = '10px system-ui, sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      for (let db = -50; db <= -10; db += 10) {
        ctx.strokeStyle = 'rgba(255,255,255,0.06)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(left, y(db))
        ctx.lineTo(right, y(db))
        ctx.stroke()
        ctx.fillStyle = 'rgba(255,255,255,0.35)'
        ctx.fillText(`${db}`, left - 6, y(db))
      }

      // Zone cible.
      const tgt = targetRef.current
      const on = enabledRef.current
      if (on) {
        ctx.fillStyle = `rgba(${accent},0.10)`
        ctx.fillRect(left, y(tgt + 2), right - left, y(tgt - 2) - y(tgt + 2))
        ctx.setLineDash([5, 4])
        ctx.strokeStyle = `rgba(${accentPale},0.75)`
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(left, y(tgt))
        ctx.lineTo(right, y(tgt))
        ctx.stroke()
        ctx.setLineDash([])
      }

      // Niveau moyen d'origine (sans correction).
      const avg = statsRef.current.averageDb
      if (avg != null) {
        ctx.setLineDash([1, 3])
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(left, y(avg))
        ctx.lineTo(right, y(avg))
        ctx.stroke()
        ctx.setLineDash([])
      }

      const history = statsRef.current.history
      const step = (right - left) / (LEVELER_HISTORY_SIZE - 1)
      const x0 = right - (history.length - 1) * step
      const path = (key) => {
        const pts = []
        history.forEach((p, i) => { if (p[key] != null) pts.push([x0 + i * step, y(p[key])]) })
        return pts
      }
      const line = (pts) => {
        ctx.beginPath()
        pts.forEach(([px, py], i) => {
          if (i === 0) { ctx.moveTo(px, py); return }
          const [qx, qy] = pts[i - 1]
          ctx.quadraticCurveTo(qx, qy, (qx + px) / 2, (qy + py) / 2)
        })
        if (pts.length) ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1])
      }

      // Son d'origine.
      const inPts = path('inDb')
      if (inPts.length > 1) {
        line(inPts)
        ctx.strokeStyle = on ? 'rgba(255,255,255,0.38)' : `rgba(${accent},0.95)`
        ctx.lineWidth = on ? 1.5 : 2.2
        if (on) ctx.setLineDash([3, 3])
        ctx.stroke()
        ctx.setLineDash([])
      }

      // Son régulé.
      const outPts = on ? path('outDb') : []
      if (outPts.length > 1) {
        line(outPts)
        ctx.lineTo(outPts[outPts.length - 1][0], bottom)
        ctx.lineTo(outPts[0][0], bottom)
        ctx.closePath()
        const fill = ctx.createLinearGradient(0, top, 0, bottom)
        fill.addColorStop(0, `rgba(${accent},0.35)`)
        fill.addColorStop(1, `rgba(${accent},0)`)
        ctx.fillStyle = fill
        ctx.fill()

        line(outPts)
        ctx.strokeStyle = `rgba(${accent},1)`
        ctx.lineWidth = 2.4
        ctx.shadowColor = `rgba(${accent},0.8)`
        ctx.shadowBlur = 8
        ctx.stroke()
        ctx.shadowBlur = 0
      }

      // Point « en direct » au bout de la courbe.
      const livePts = on ? outPts : inPts
      const last = history[history.length - 1]
      const live = last && (on ? last.outDb : last.inDb) != null
      if (live && livePts.length) {
        const [lx, ly] = livePts[livePts.length - 1]
        const pulse = 3 + Math.sin(phase * 2) * 1.2
        ctx.fillStyle = `rgba(${accent},0.25)`
        ctx.beginPath(); ctx.arc(lx, ly, pulse + 4, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#fff'
        ctx.beginPath(); ctx.arc(lx, ly, 3, 0, Math.PI * 2); ctx.fill()
      }

      if (!live) {
        ctx.textAlign = 'center'
        ctx.fillStyle = 'rgba(255,255,255,0.55)'
        ctx.font = '12px system-ui, sans-serif'
        ctx.fillText('▶  Lancez la lecture pour voir le son', (left + right) / 2, (top + bottom) / 2)
      }

      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [statsRef, getOutputAnalyser])

  return <canvas ref={canvasRef} className="leveler-graph" />
}

// Bouton du lecteur (mini égaliseur + correction en cours) et panneau du régulateur de son.
export default function AudioLevelerControl({ leveler }) {
  const { settings, updateSettings, statsRef, resume, getOutputAnalyser } = leveler
  const [open, setOpen] = useState(false)
  const [stats, setStats] = useState(() => ({ ...statsRef.current }))
  const wrapRef = useRef(null)

  useEffect(() => {
    const id = window.setInterval(() => setStats({ ...statsRef.current }), open ? 200 : 500)
    return () => window.clearInterval(id)
  }, [open, statsRef])

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const { enabled, targetDb } = settings
  const hasMeasure = stats.measuredDb != null
  const showGain = enabled && hasMeasure
  const resultDb = hasMeasure ? stats.measuredDb + (enabled ? stats.gainDb : 0) : null
  const reached = showGain && Math.abs(resultDb - targetDb) <= 1.5
  const activeMode = MODES.find((m) => m.db === targetDb)
  const setTarget = (db) => { updateSettings({ targetDb: db }); resume() }

  let status = 'Son d’origine'
  if (enabled) status = !hasMeasure ? 'En attente de son…' : reached ? 'Cible atteinte' : 'Ajustement en cours…'

  return (
    <span className="leveler-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`yt-btn leveler-btn ${enabled ? 'on' : ''} ${open ? 'open' : ''}`}
        title={enabled ? `Régulateur de son : cible ${targetDb} dB` : 'Régulateur de son désactivé'}
        onClick={() => setOpen((o) => !o)}
      >
        <EqBars getOutputAnalyser={getOutputAnalyser} enabled={enabled} />
        <span className="leveler-btn-text">
          {enabled ? (showGain ? `${fmtGain(stats.gainDb)} dB` : 'Auto') : 'Off'}
        </span>
      </button>

      {open && (
        <div className="leveler-panel" onClick={(e) => e.stopPropagation()}>
          <div className="leveler-head">
            <div className="leveler-head-text">
              <span className="leveler-title">Régulateur de son</span>
              <span className={`leveler-status ${enabled ? (reached ? 'ok' : 'busy') : ''}`}>
                <i />{status}
              </span>
            </div>
            <button
              type="button"
              className={`leveler-power ${enabled ? 'on' : ''}`}
              title={enabled ? 'Désactiver la régulation' : 'Activer la régulation'}
              onClick={() => { updateSettings({ enabled: !enabled }); resume() }}
            >⏻</button>
          </div>

          <div className="leveler-graph-wrap">
            <LevelGraph statsRef={statsRef} getOutputAnalyser={getOutputAnalyser} enabled={enabled} targetDb={targetDb} />
            <div className="leveler-legend">
              <span><i className="orig" />Son d’origine</span>
              {enabled && <span><i className="fixed" />Son régulé</span>}
              {enabled && <span><i className="target" />Cible</span>}
              {stats.averageDb != null && <span><i className="avg" />Moyenne d’origine</span>}
            </div>
          </div>

          <div className="leveler-average">
            <div className="leveler-average-main">
              <span className="leveler-average-label">Niveau moyen d’origine</span>
              <span className="leveler-average-sub">
                {stats.averageDb != null ? `avant correction · mesuré sur ${fmtSpan(stats.averageSeconds)} de son` : 'avant correction · en attente de son…'}
              </span>
            </div>
            <span className="leveler-average-value">{fmtDb(stats.averageDb)}<small> dB</small></span>
            {enabled && stats.averageDb != null && (
              <span className={`leveler-average-delta ${targetDb - stats.averageDb >= 0 ? 'up' : 'down'}`} title="Correction moyenne nécessaire pour atteindre la cible">
                {fmtGain(targetDb - stats.averageDb)} dB
              </span>
            )}
          </div>

          <div className="leveler-readout">
            <div className="leveler-tile">
              <span className="leveler-tile-label">Actuel</span>
              <span className="leveler-tile-value">{fmtDb(stats.measuredDb)}<small>dB</small></span>
            </div>
            <div className={`leveler-gain-chip ${showGain ? (stats.gainDb >= 0 ? 'up' : 'down') : ''}`}>
              <span className="leveler-gain-arrow">{showGain ? (stats.gainDb >= 0.5 ? '▲' : stats.gainDb <= -0.5 ? '▼' : '●') : '→'}</span>
              <span>{showGain ? `${fmtGain(stats.gainDb)} dB` : '—'}</span>
            </div>
            <div className={`leveler-tile result ${reached ? 'reached' : ''}`}>
              <span className="leveler-tile-label">Résultat</span>
              <span className="leveler-tile-value">{fmtDb(resultDb)}<small>dB</small></span>
            </div>
          </div>

          <div className={`leveler-section ${enabled ? '' : 'disabled'}`}>
            <span className="leveler-section-title">Mode</span>
            <div className="leveler-modes">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`leveler-mode ${activeMode?.id === m.id ? 'active' : ''}`}
                  disabled={!enabled}
                  onClick={() => setTarget(m.db)}
                  title={`${m.desc} (${m.db} dB)`}
                >
                  <span className="leveler-mode-icon">{m.icon}</span>
                  <span className="leveler-mode-label">{m.label}</span>
                  <span className="leveler-mode-db">{m.db} dB</span>
                </button>
              ))}
            </div>
            <span className="leveler-mode-desc">{activeMode ? activeMode.desc : 'Réglage personnalisé'}</span>
          </div>

          <div className={`leveler-section ${enabled ? '' : 'disabled'}`}>
            <span className="leveler-section-title">Niveau cible</span>
            <div className="leveler-fine">
              <button type="button" className="leveler-step" disabled={!enabled || targetDb <= LEVELER_TARGET_MIN} onClick={() => setTarget(targetDb - 1)} title="Plus doux (−1 dB)">−</button>
              <div className="leveler-fine-center">
                <span className="leveler-target-value">{targetDb}<small> dB</small></span>
                <input
                  className="leveler-range"
                  type="range"
                  min={LEVELER_TARGET_MIN}
                  max={LEVELER_TARGET_MAX}
                  step="1"
                  value={targetDb}
                  disabled={!enabled}
                  style={{ '--fill': `${((targetDb - LEVELER_TARGET_MIN) / (LEVELER_TARGET_MAX - LEVELER_TARGET_MIN)) * 100}%` }}
                  onChange={(e) => setTarget(Number(e.target.value))}
                />
                <div className="leveler-range-scale"><span>Doux</span><span>Fort</span></div>
              </div>
              <button type="button" className="leveler-step" disabled={!enabled || targetDb >= LEVELER_TARGET_MAX} onClick={() => setTarget(targetDb + 1)} title="Plus fort (+1 dB)">+</button>
            </div>
          </div>
        </div>
      )}
    </span>
  )
}
