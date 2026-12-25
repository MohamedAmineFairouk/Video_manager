import { useEffect, useState } from 'react'
import { removeFromCloudQueue, retryCloudQueue, useStorageJob, watchStorageJob } from '../storageJob'
import { toast } from '../toast'
import { formatBytes } from './StorageSection'

// Secondes avant le prochain essai, décomptées à partir de la dernière réponse du serveur.
function useCountdown(ms) {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (ms == null) return undefined
    const end = Date.now() + ms
    const tick = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [ms])
  return left
}

/** File d'attente des envois vers Google Drive : avancement, pause et reprise, vidéos en échec. */
export default function CloudQueue() {
  const { queue } = useStorageJob()
  const [busy, setBusy] = useState(false)
  const left = useCountdown(queue?.retryInMs)
  useEffect(() => { watchStorageJob() }, [])

  if (!queue?.items.length) return null
  const { items, state, reason, bytesDone } = queue
  const current = items.find((v) => v.status === 'running')
  const failed = items.filter((v) => v.status === 'error')
  const waiting = items.filter((v) => v.status === 'pending')
  const stopped = state === 'waiting' || state === 'blocked'
  const pct = current?.size ? Math.min(100, (bytesDone / current.size) * 100) : 0

  const act = async (fn, ids) => {
    setBusy(true)
    try { await fn(ids) } catch (e) { toast.error(e.message || 'Opération impossible') } finally { setBusy(false) }
  }

  const title = state === 'blocked' ? '⏸ Envois en pause' : state === 'waiting' ? '⏳ Envois en attente de connexion' : current || waiting.length ? '☁ Envois vers le cloud' : '⚠ Envois à relancer'
  const todo = waiting.length + (current ? 1 : 0)

  return (
    <div className={`st-card cq ${stopped ? 'stopped' : ''}`}>
      <div className="st-card-title">
        {title}
        <span className="st-count">{[todo && `${todo} à envoyer`, failed.length && `${failed.length} en échec`].filter(Boolean).join(' · ')}</span>
      </div>

      {stopped && (
        <div className="cq-stop">
          <span>{reason}{state === 'waiting' && <small> Nouvel essai {left > 0 ? `dans ${left} s` : 'en cours…'}</small>}</span>
          <button type="button" className="btn st-btn" disabled={busy} onClick={() => act(retryCloudQueue, [])}>▶ Reprendre</button>
        </div>
      )}

      <div className="cq-list">
        {items.map((v) => (
          <div key={v.id} className={`cq-row ${v.status}`}>
            <span title={v.keepLocal ? 'Copier : gardée aussi sur le PC' : 'Expédier : supprimée du PC après vérification'}>{v.keepLocal ? '☁️' : '🚀'}</span>
            <div className="cq-main">
              <span className="st-ellipsis" title={v.title}>{v.title}</span>
              {v.status === 'running' && <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>}
              {v.status === 'error' && <small className="cq-error">{v.error}</small>}
            </div>
            <span className="st-muted">{v.status === 'running' ? `${Math.round(pct)} % · ` : v.status === 'pending' ? 'en attente · ' : ''}{formatBytes(v.size)}</span>
            {v.status === 'error' && <button type="button" className="st-row-btn" disabled={busy} title="Réessayer" onClick={() => act(retryCloudQueue, [v.id])}>↻</button>}
            <button type="button" className="st-row-btn" disabled={busy} title={v.status === 'running' ? 'Arrêter cet envoi (la vidéo reste sur le PC)' : 'Retirer de la file (la vidéo reste sur le PC)'} onClick={() => act(removeFromCloudQueue, [v.id])}>✕</button>
          </div>
        ))}
      </div>

      {(failed.length > 1 || waiting.length > 1) && (
        <div className="cq-actions">
          {failed.length > 1 && <button type="button" className="btn-secondary st-btn" disabled={busy} onClick={() => act(retryCloudQueue, [])}>↻ Réessayer les échecs ({failed.length})</button>}
          {waiting.length > 1 && <button type="button" className="btn-secondary st-btn" disabled={busy} title="Les vidéos restent sur le PC" onClick={() => act(removeFromCloudQueue, waiting.map((v) => v.id))}>Retirer celles en attente ({waiting.length})</button>}
        </div>
      )}
    </div>
  )
}
