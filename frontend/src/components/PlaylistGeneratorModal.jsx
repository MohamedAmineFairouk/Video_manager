import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, thumbnailUrl } from '../api/client'
import { formatDuration, levelToFilledStars } from '../utils'
import { toast } from '../toast'
import { downloadForPlaylist, isOnlyInCloud, recoverVideos } from '../storageJob'

// Générateur de playlist aléatoire : une suite ordonnée d'étapes (un tag + un nombre de vidéos),
// avec un tirage pondéré qui favorise les vidéos peu vues tout en gardant de bonnes étoiles.

const STORAGE_KEY = 'ar44.playlist-generator'
const ALL_TAGS = '' // étape « toutes les vidéos » (sans tag imposé)
const MAX_STEP_COUNT = 50

const ARCHIVE_OPTIONS = [
  { value: 'hide', icon: '🎬', label: 'Non archivées' },
  { value: 'show', icon: '🗂️', label: 'Toutes' },
  { value: 'only', icon: '📦', label: 'Archivées' },
]

const DISCOVERY_LEVELS = [
  { value: 0, label: 'Hasard pur' },
  { value: 35, label: 'Léger' },
  { value: 70, label: 'Découverte' },
  { value: 100, label: 'Priorité aux jamais vues' },
]

let stepUid = 1
const newStep = (tag = ALL_TAGS, count = 5) => ({ uid: stepUid++, tag, count })

function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (saved && Array.isArray(saved.steps) && saved.steps.length) {
      return {
        steps: saved.steps.map((s) => newStep(typeof s.tag === 'string' ? s.tag : ALL_TAGS, Math.max(1, Math.min(MAX_STEP_COUNT, Number(s.count) || 5)))),
        minStars: Math.max(1, Math.min(5, Number(saved.minStars) || 3)),
        discovery: Math.max(0, Math.min(100, Number.isFinite(saved.discovery) ? saved.discovery : 70)),
        includeCloud: saved.includeCloud !== false,
        archived: ['hide', 'show', 'only'].includes(saved.archived) ? saved.archived : saved.includeArchived === true ? 'show' : 'hide',
      }
    }
  } catch { /* ignore */ }
  return { steps: [newStep(ALL_TAGS, 10)], minStars: 3, discovery: 70, archived: 'hide', includeCloud: true }
}

function defaultName(steps) {
  const date = new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
  const tags = [...new Set(steps.map((s) => s.tag).filter(Boolean))].slice(0, 3)
  return `Mix ${date}${tags.length ? ` · ${tags.join(' → ')}` : ''}`
}

const starsOf = (v) => levelToFilledStars(v.sourceIndex)

// Poids d'une vidéo : plus d'étoiles = plus de chances ; moins de vues = plus de chances
// (d'autant plus que le curseur « Découverte » est haut).
function weightOf(video, minStars, discovery) {
  const starWeight = 1 + (starsOf(video) - minStars) * 0.6
  const k = (discovery / 100) * 1.6
  const viewWeight = 1 / Math.pow(1 + (video.viewCount || 0), k)
  return Math.max(1e-6, starWeight * viewWeight)
}

// Tirage pondéré sans remise (Efraimidis–Spirakis) : clé = u^(1/w), on garde les plus grandes.
function weightedPick(candidates, count, weight) {
  return candidates
    .map((v) => ({ v, key: Math.pow(Math.random(), 1 / weight(v)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, count)
    .map((x) => x.v)
}

function StarRow({ value }) {
  return (
    <span className="gen-stars" title={`${value} étoile${value > 1 ? 's' : ''}`}>
      {[1, 2, 3, 4, 5].map((i) => <span key={i} className={i <= value ? 'on' : ''}>★</span>)}
    </span>
  )
}

export default function PlaylistGeneratorModal({ onClose, onCreated, onPlay }) {
  const initial = useMemo(loadConfig, [])
  const [steps, setSteps] = useState(initial.steps)
  const [minStars, setMinStars] = useState(initial.minStars)
  const [discovery, setDiscovery] = useState(initial.discovery)
  const [archived, setArchived] = useState(initial.archived)
  const [includeCloud, setIncludeCloud] = useState(initial.includeCloud)
  const [download, setDownload] = useState(true) // télécharger les vidéos du cloud retenues
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)

  const [videos, setVideos] = useState(null)
  const [tags, setTags] = useState([])
  const [result, setResult] = useState(null) // [{ step, videos: [] }]
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    Promise.all([api.get('/videos'), api.get('/videos/tags')])
      .then(([v, t]) => { setVideos(v); setTags(t) })
      .catch((e) => { toast.error('Impossible de charger les vidéos', { detail: e.message }); setVideos([]) })
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        steps: steps.map(({ tag, count }) => ({ tag, count })), minStars, discovery, archived, includeCloud,
      }))
    } catch { /* ignore */ }
  }, [steps, minStars, discovery, archived, includeCloud])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !saving) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  // Vidéos éligibles : assez d'étoiles, et selon le choix archivées / non archivées / toutes.
  // Celles qui ne sont que dans le cloud sont proposées aussi : elles se téléchargent à la création.
  const usable = useCallback((v) => !v.exported || v.ipad || (includeCloud && isOnlyInCloud(v)), [includeCloud])
  const eligible = useMemo(() => (videos || []).filter((v) => usable(v) && starsOf(v) >= minStars
    && (archived === 'show' || (archived === 'only' ? v.archived : !v.archived))), [videos, minStars, archived, usable])

  const tagCounts = useMemo(() => {
    const m = new Map()
    eligible.forEach((v) => (v.tags || []).forEach((t) => m.set(t, (m.get(t) || 0) + 1)))
    return m
  }, [eligible])

  const sortedTags = useMemo(() => [...tags].sort((a, b) => (tagCounts.get(b) || 0) - (tagCounts.get(a) || 0) || a.localeCompare(b)), [tags, tagCounts])

  const weight = useCallback((v) => weightOf(v, minStars, discovery), [minStars, discovery])

  const generate = useCallback(() => {
    if (!videos) return
    const used = new Set()
    const sections = steps.map((step) => {
      const pool = eligible.filter((v) => !used.has(v.id) && (step.tag === ALL_TAGS || (v.tags || []).includes(step.tag)))
      const picked = weightedPick(pool, step.count, weight)
      picked.forEach((v) => used.add(v.id))
      return { step, videos: picked, available: pool.length }
    })
    setResult(sections)
  }, [videos, steps, eligible, weight])

  // Aperçu mis à jour automatiquement quand l'organisation ou les réglages changent.
  useEffect(() => {
    if (!videos) return
    const id = window.setTimeout(generate, 180)
    return () => window.clearTimeout(id)
  }, [generate, videos])

  const allPicked = useMemo(() => (result || []).flatMap((s) => s.videos), [result])

  // Remplace une vidéo de l'aperçu par une autre du même tag (non déjà prise).
  const swapVideo = (sectionIndex, videoId) => {
    setResult((prev) => {
      const used = new Set(prev.flatMap((s) => s.videos.map((v) => v.id)))
      return prev.map((s, i) => {
        if (i !== sectionIndex) return s
        const pool = eligible.filter((v) => !used.has(v.id) && (s.step.tag === ALL_TAGS || (v.tags || []).includes(s.step.tag)))
        if (!pool.length) { toast.info('Aucune autre vidéo disponible pour cette étape'); return s }
        const [replacement] = weightedPick(pool, 1, weight)
        return { ...s, videos: s.videos.map((v) => (v.id === videoId ? replacement : v)) }
      })
    })
  }

  const removeVideo = (sectionIndex, videoId) => {
    setResult((prev) => prev.map((s, i) => (i === sectionIndex ? { ...s, videos: s.videos.filter((v) => v.id !== videoId) } : s)))
  }

  const updateStep = (uid, patch) => setSteps((prev) => prev.map((s) => (s.uid === uid ? { ...s, ...patch } : s)))
  const moveStep = (index, delta) => setSteps((prev) => {
    const next = [...prev]
    const target = index + delta
    if (target < 0 || target >= next.length) return prev
    ;[next[index], next[target]] = [next[target], next[index]]
    return next
  })
  const removeStep = (uid) => setSteps((prev) => (prev.length > 1 ? prev.filter((s) => s.uid !== uid) : prev))
  const addStep = () => setSteps((prev) => [...prev, newStep(sortedTags.find((t) => !prev.some((s) => s.tag === t)) ?? ALL_TAGS, 5)])

  const finalName = (nameTouched ? name : defaultName(steps)).trim()
  const totalMs = allPicked.reduce((acc, v) => acc + (v.durationMs || 0), 0)
  const neverSeen = allPicked.filter((v) => !v.viewCount).length
  const avgStars = allPicked.length ? allPicked.reduce((a, v) => a + starsOf(v), 0) / allPicked.length : 0
  const cloudPicked = allPicked.filter(isOnlyInCloud)
  const cloudTotal = (videos || []).filter(isOnlyInCloud).length
  const requested = steps.reduce((a, s) => a + s.count, 0)

  const create = async () => {
    if (!allPicked.length || !finalName || saving) return
    setSaving(true)
    try {
      const created = await api.post('/playlists', { name: finalName })
      const ids = allPicked.map((v) => v.id)
      await Promise.all(ids.map((id) => api.post(`/playlists/${created.id}/videos`, { videoId: id })))
      await api.post(`/playlists/${created.id}/reorder`, ids) // ajouts en parallèle : on fixe l'ordre ensuite
      toast.success('Playlist générée', { icon: '🎲', detail: `« ${finalName} » · ${ids.length} vidéos` })
      if (download) downloadForPlaylist(allPicked, created.id)
      onCreated(created)
    } catch (e) {
      toast.error('La génération a échoué', { detail: e.message })
      setSaving(false)
    }
  }

  const playNow = () => {
    if (!allPicked.length) return
    if (download) recoverVideos(allPicked)
    // Celles du PC et de l'iPad d'abord, le temps que celles du cloud arrivent.
    onPlay([...allPicked.filter((v) => !isOnlyInCloud(v)), ...cloudPicked])
  }

  return createPortal(
    <div className="modal-overlay gen-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <div className="gen-modal" role="dialog" aria-label="Générer une playlist">
        <header className="gen-header">
          <div className="gen-header-icon">🎲</div>
          <div className="gen-header-text">
            <h2>Générer une playlist</h2>
            <p>Compose l’ordre des tags, le tirage favorise les vidéos peu vues mais bien notées.</p>
          </div>
          <button type="button" className="gen-close" title="Fermer" onClick={onClose} disabled={saving}>✕</button>
        </header>

        <div className="gen-body">
          {/* ---------- Réglages ---------- */}
          <section className="gen-config">
            <label className="gen-field">
              <span className="gen-label">Nom</span>
              <input
                className="gen-input"
                type="text"
                value={nameTouched ? name : defaultName(steps)}
                onChange={(e) => { setNameTouched(true); setName(e.target.value) }}
                placeholder="Nom de la playlist"
              />
            </label>

            <div className="gen-field">
              <div className="gen-label-row">
                <span className="gen-label">Organisation</span>
                <span className="gen-hint">{requested} vidéo{requested > 1 ? 's' : ''} demandée{requested > 1 ? 's' : ''}</span>
              </div>
              <ol className="gen-steps">
                {steps.map((s, i) => {
                  const available = s.tag === ALL_TAGS ? eligible.length : (tagCounts.get(s.tag) || 0)
                  return (
                    <li key={s.uid} className="gen-step">
                      <span className="gen-step-num">{i + 1}</span>
                      <select className="gen-select" value={s.tag} onChange={(e) => updateStep(s.uid, { tag: e.target.value })}>
                        <option value={ALL_TAGS}>✨ Toutes les vidéos ({eligible.length})</option>
                        {sortedTags.map((t) => <option key={t} value={t}>#{t} ({tagCounts.get(t) || 0})</option>)}
                      </select>
                      <div className="gen-stepper" title={`${available} vidéo(s) disponible(s)`}>
                        <button type="button" onClick={() => updateStep(s.uid, { count: Math.max(1, s.count - 1) })} disabled={s.count <= 1}>−</button>
                        <span className={s.count > available ? 'short' : ''}>{s.count}</span>
                        <button type="button" onClick={() => updateStep(s.uid, { count: Math.min(MAX_STEP_COUNT, s.count + 1) })} disabled={s.count >= MAX_STEP_COUNT}>+</button>
                      </div>
                      <div className="gen-step-actions">
                        <button type="button" title="Monter" onClick={() => moveStep(i, -1)} disabled={i === 0}>↑</button>
                        <button type="button" title="Descendre" onClick={() => moveStep(i, 1)} disabled={i === steps.length - 1}>↓</button>
                        <button type="button" title="Retirer l'étape" className="danger" onClick={() => removeStep(s.uid)} disabled={steps.length === 1}>✕</button>
                      </div>
                    </li>
                  )
                })}
              </ol>
              <button type="button" className="gen-add-step" onClick={addStep}><span>+</span> Ajouter une étape</button>
            </div>

            <div className="gen-field">
              <span className="gen-label">Étoiles minimum</span>
              <div className="gen-star-picker">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="button" className={n <= minStars ? 'on' : ''} onClick={() => setMinStars(n)} title={`${n} étoile${n > 1 ? 's' : ''} et plus`}>★</button>
                ))}
                <span className="gen-hint">{minStars}★ et plus · {eligible.length} vidéos</span>
              </div>
            </div>

            <div className="gen-field">
              <div className="gen-label-row">
                <span className="gen-label">Chance aux moins vues</span>
                <span className="gen-hint">{DISCOVERY_LEVELS.reduce((best, l) => (Math.abs(l.value - discovery) < Math.abs(best.value - discovery) ? l : best)).label}</span>
              </div>
              <input
                className="gen-range"
                type="range" min="0" max="100" step="5"
                value={discovery}
                style={{ '--fill': `${discovery}%` }}
                onChange={(e) => setDiscovery(Number(e.target.value))}
              />
              <div className="gen-range-scale"><span>Hasard</span><span>Jamais vues d’abord</span></div>
            </div>

            <div className="gen-field">
              <span className="gen-label">Vidéos archivées</span>
              <div className="gen-segment" role="radiogroup">
                {ARCHIVE_OPTIONS.map((o) => {
                  const count = (videos || []).filter((v) => usable(v) && starsOf(v) >= minStars
                    && (o.value === 'show' || (o.value === 'only' ? v.archived : !v.archived))).length
                  return (
                    <button
                      key={o.value}
                      type="button"
                      role="radio"
                      aria-checked={archived === o.value}
                      className={archived === o.value ? 'active' : ''}
                      onClick={() => setArchived(o.value)}
                    >
                      <span className="gen-segment-icon">{o.icon}</span>
                      <span>{o.label}</span>
                      <small>{count}</small>
                    </button>
                  )
                })}
              </div>
            </div>

            {cloudTotal > 0 && (
              <label className="st-check">
                <input type="checkbox" checked={includeCloud} onChange={(e) => setIncludeCloud(e.target.checked)} />
                ☁ Inclure les vidéos du cloud ({cloudTotal})
              </label>
            )}

            <button type="button" className="gen-generate" onClick={generate} disabled={!videos}>
              <span className="gen-dice">🎲</span> {result ? 'Regénérer' : 'Générer'}
            </button>
          </section>

          {/* ---------- Aperçu ---------- */}
          <section className="gen-preview">
            <div className="gen-summary">
              <div><b>{allPicked.length}</b><span>vidéos</span></div>
              <div><b>{formatDuration(totalMs) || '—'}</b><span>durée</span></div>
              <div><b>{neverSeen}</b><span>jamais vues</span></div>
              <div><b>{avgStars ? avgStars.toFixed(1) : '—'}★</b><span>moyenne</span></div>
            </div>

            <div className="gen-preview-list">
              {!videos && <div className="gen-empty"><span className="gen-spinner" />Chargement des vidéos…</div>}
              {videos && result && allPicked.length === 0 && (
                <div className="gen-empty">Aucune vidéo ne correspond. Baisse les étoiles minimum ou change les tags.</div>
              )}
              {result?.map((section, si) => (
                <div key={section.step.uid} className="gen-section" style={{ animationDelay: `${si * 0.05}s` }}>
                  <div className="gen-section-head">
                    <span className="gen-step-num small">{si + 1}</span>
                    <span className="gen-section-title">{section.step.tag ? `#${section.step.tag}` : 'Toutes les vidéos'}</span>
                    <span className={`gen-section-count ${section.videos.length < section.step.count ? 'short' : ''}`}>
                      {section.videos.length}/{section.step.count}
                    </span>
                  </div>
                  {section.videos.map((v, vi) => (
                    <div key={v.id} className="gen-row" style={{ animationDelay: `${si * 0.05 + vi * 0.02}s` }}>
                      <img className="gen-thumb" src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                      <div className="gen-row-info">
                        <span className="gen-row-title" title={v.title}>{v.title || v.fileName || 'Vidéo sans titre'}</span>
                        <span className="gen-row-meta">
                          <StarRow value={starsOf(v)} />
                          {isOnlyInCloud(v) && <span className="exported-badge" title="À télécharger depuis le cloud">☁ Cloud</span>}
                          {v.viewCount ? <span className="gen-views">👁 {v.viewCount}</span> : <span className="gen-new">Jamais vue</span>}
                          {formatDuration(v.durationMs) && <span className="gen-duration">{formatDuration(v.durationMs)}</span>}
                        </span>
                      </div>
                      <div className="gen-row-actions">
                        <button type="button" title="Remplacer par une autre" onClick={() => swapVideo(si, v.id)}>↻</button>
                        <button type="button" title="Retirer" className="danger" onClick={() => removeVideo(si, v.id)}>✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </div>

        <footer className="gen-footer">
          {cloudPicked.length > 0 && (
            <label className="st-check" style={{ marginRight: 'auto' }}>
              <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
              📥 Télécharger {cloudPicked.length > 1 ? `les ${cloudPicked.length} vidéos` : 'la vidéo'} du cloud
            </label>
          )}
          <button type="button" className="btn-secondary gen-footer-btn" onClick={onClose} disabled={saving}>Annuler</button>
          <button type="button" className="btn-secondary gen-footer-btn" onClick={playNow} disabled={!allPicked.length || saving}>▶ Lire sans enregistrer</button>
          <button type="button" className="btn gen-footer-btn" onClick={create} disabled={!allPicked.length || !finalName || saving}>
            {saving ? 'Création…' : `Créer la playlist (${allPicked.length})`}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
