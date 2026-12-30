import { useEffect, useMemo, useState } from 'react'
import { api, thumbnailUrl } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { formatDuration, levelToFilledStars } from '../utils'
import { toast } from '../toast'
import { NoteBadge } from './VideoCard'

const MAX_RESULTS = 60
const MAX_TAGS = 10

// Sans accents ni majuscules : « ete » trouve « Été ».
const normalize = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Petit modal du plein écran : cherche dans la bibliothèque pour ajouter des vidéos à la lecture en
 * cours : les plus récentes d'abord, puis filtrées par titre, tag ou créateur (tous les mots tapés
 * doivent correspondre) et par les tags les plus utilisés, en bas. Toutes les vidéos y sont,
 * archivées ou exportées comprises (signalées par une icône). Chaque vidéo peut être lue juste après celle en cours ou mise en file.
 */
export default function QueueSearch({ onClose }) {
  const { queue, index, addToQueue, playNext } = usePlayer()
  const [library, setLibrary] = useState(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [activeTags, setActiveTags] = useState([])

  useEffect(() => {
    let cancelled = false
    api.get('/videos')
      .then((list) => { if (!cancelled) setLibrary(list) })
      .catch((e) => { if (!cancelled) setError(e.message || 'Erreur inconnue') })
    return () => { cancelled = true }
  }, [])

  const searchable = useMemo(() => [...(library || [])]
    .sort((a, b) => (b.id || 0) - (a.id || 0))
    .map((video) => ({
      video,
      text: normalize([video.title || video.fileName, ...(video.tags || []).map((t) => `#${t}`), ...(video.creators || [])].join('\n')),
    })), [library])

  // Les tags les plus utilisés de la bibliothèque.
  const topTags = useMemo(() => {
    const counts = new Map()
    for (const v of library || []) for (const t of v.tags || []) counts.set(t, (counts.get(t) || 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_TAGS).map(([t]) => t)
  }, [library])
  const toggleTag = (tag) => setActiveTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))

  const words = normalize(query).split(/\s+/).filter(Boolean)
  const currentId = queue[index]?.id
  const matches = searchable.filter(({ video, text }) => video.id !== currentId
    && words.every((w) => text.includes(w))
    && activeTags.every((t) => video.tags?.includes(t)))
  const aheadIds = new Set(queue.slice(index + 1).map((v) => v.id))

  const addNext = (v) => {
    playNext(v)
    toast.success('Lue juste après la vidéo en cours', { icon: '⏭', detail: v.title || undefined })
  }
  const addLast = (v) => {
    addToQueue(v)
    toast.success("Ajoutée à la file d'attente", { icon: '📥', detail: v.title || undefined })
  }

  // Les touches tapées ici ne doivent pas piloter le lecteur (flèches, espace...).
  const onKeyDown = (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') onClose()
  }

  return (
    <div className="queue-search-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }} onKeyDown={onKeyDown}>
      <div className="queue-search-box" role="dialog" aria-label="Chercher une vidéo">
        <div className="queue-search-head">
          <input
            type="text"
            className="queue-search-input"
            placeholder="🔍 Titre, tag ou créateur…"
            aria-label="Chercher une vidéo à ajouter"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="yt-btn yt-btn-icon" title="Fermer" onClick={onClose}>✕</button>
        </div>
        <div className="up-next-list queue-search-results">
          {error && <p className="up-next-empty">Bibliothèque indisponible : {error}</p>}
          {!error && !library && <p className="up-next-empty">Chargement de la bibliothèque…</p>}
          {library && matches.length === 0 && <p className="up-next-empty">Aucune vidéo trouvée.</p>}
          {matches.slice(0, MAX_RESULTS).map(({ video: v }) => (
            <div key={v.id} className="up-next-item queue-search-item">
              <span className="up-next-thumb-wrap">
                <img className="up-next-thumbnail" src={thumbnailUrl(v.id)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.opacity = 0.3 }} />
                {formatDuration(v.durationMs) && <span className="up-next-duration">{formatDuration(v.durationMs)}</span>}
              </span>
              <div className="up-next-details">
                <div className="up-next-video-title">{v.title || v.fileName || 'Vidéo sans titre'}</div>
                <div className="up-next-meta up-next-stats">
                  <NoteBadge note={v.note} />
                  <span className="up-next-stars">{'★'.repeat(levelToFilledStars(v.sourceIndex))}</span>
                  {v.archived && <span title="Archivée">📦</span>}
                  {v.exported && <span className="exported-badge" title={v.streamable ? 'Dans le S3 : lue directement' : v.cloud ? 'Dans un Google Drive : téléchargée dès que tu l’ajoutes' : 'Sur l’iPad : lue directement quand son partage est ouvert'}>{v.streamable ? '📡 S3' : v.cloud ? '☁ Drive' : '📱 iPad'}</span>}
                  {aheadIds.has(v.id) && <span className="queue-search-in">✓ Dans la liste</span>}
                </div>
                {v.tags?.length > 0 && (
                  <div className="up-next-meta up-next-tags-line" title={v.tags.join(', ')}>{v.tags.map((t) => `#${t}`).join(' ')}</div>
                )}
                <div className="queue-search-actions">
                  <button type="button" title="Lire juste après la vidéo en cours" onClick={() => addNext(v)}>⏭ Suivant</button>
                  <button type="button" title="Mettre en file d'attente" onClick={() => addLast(v)}>📥 File d'attente</button>
                </div>
              </div>
            </div>
          ))}
          {matches.length > MAX_RESULTS && <p className="up-next-empty">{matches.length - MAX_RESULTS} autres vidéos : précise la recherche.</p>}
        </div>
        {topTags.length > 0 && (
          <div className="queue-search-tags">
            {topTags.map((t) => (
              <button
                key={t}
                type="button"
                className={activeTags.includes(t) ? 'active' : ''}
                aria-pressed={activeTags.includes(t)}
                onClick={() => toggleTag(t)}
              >#{t}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
