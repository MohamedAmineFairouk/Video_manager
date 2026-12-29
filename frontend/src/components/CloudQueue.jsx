import { useEffect, useState } from 'react'
import { pauseCloudQueue, removeFromCloudQueue, retryCloudQueue, sendCloudQueueNow, unpauseCloudQueue, useStorageJob, watchStorageJob } from '../storageJob'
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

/** Octets par seconde, avec une décimale : 3,4 Mo/s. */
export function formatSpeed(bps) {
  return bps >= 1024 ** 2 ? `${(bps / 1024 ** 2).toFixed(1).replace('.', ',')} Mo/s` : `${Math.round(bps / 1024)} Ko/s`
}

export function formatEta(seconds) {
  const min = Math.max(1, Math.round(seconds / 60))
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

/** File d'attente des envois vers le cloud : avancement, pause et reprise, vidéos en échec. */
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
  const resting = state === 'paused' || state === 'scheduled'
  const speed = queue.speed.up
  const eta = speed > 0 ? formatEta((queue.pendingBytes - bytesDone) / speed) : null
  const pct = current?.size ? Math.min(100, (bytesDone / current.size) * 100) : 0

  const act = async (fn, ids) => {
    setBusy(true)
    try { await fn(ids) } catch (e) { toast.error(e.message || 'Opération impossible') } finally { setBusy(false) }
  }

  const title = state === 'blocked' ? '⏸ Envois en pause' : state === 'waiting' ? '⏳ Envois en attente de connexion'
    : state === 'scheduled' ? `⏰ Envois programmés à ${queue.settings.from}` : state === 'paused' || state === 'stopping' ? '⏸ Envois en pause' : current || waiting.length ? '☁ Envois vers le cloud' : '⚠ Envois à relancer'
  const todo = waiting.length + (current ? 1 : 0)

  return (
    <div className={`st-card cq ${stopped ? 'stopped' : ''}`}>
      <div className="st-card-title">
        {title}
        <span className="st-count">{[todo && `${todo} à envoyer`, failed.length && `${failed.length} en échec`].filter(Boolean).join(' · ')}</span>
        {current && speed > 0 && <span className="st-muted cq-speed">↑ {formatSpeed(speed)}{eta && ` · encore ${eta}`}</span>}
        {(current || (waiting.length > 0 && !resting && !stopped)) && <button type="button" className="st-link" disabled={busy || state === 'stopping'} title="L’envoi en cours reprendra là où il s’est arrêté" onClick={() => act(pauseCloudQueue)}>{state === 'stopping' ? 'Arrêt…' : '⏸ Pause'}</button>}
      </div>

      {resting && (
        <div className="cq-stop cq-rest">
          <span>{state === 'scheduled' ? `Départ dans ${formatEta(queue.startsInMs / 1000)}, jusqu’à ${queue.settings.to}.` : queue.paused ? 'En pause : rien ne part tant que tu ne relances pas.' : 'Mode manuel : lance les envois quand tu veux.'}</span>
          <span className="cl-row-actions">
            {queue.paused && queue.settings.mode === 'window' && <button type="button" className="btn-secondary st-btn" disabled={busy} onClick={() => act(unpauseCloudQueue)}>⏰ Reprendre l’horaire</button>}
            <button type="button" className="btn st-btn" disabled={busy} onClick={() => act(sendCloudQueueNow, [])}>▶ {queue.paused ? 'Continuer' : 'Envoyer'} maintenant</button>
          </span>
        </div>
      )}

      {stopped && (
        <div className="cq-stop">
          <span>{reason}{state === 'waiting' && <small> Nouvel essai {left > 0 ? `dans ${left} s` : 'en cours…'}</small>}</span>
          <button type="button" className="btn st-btn" disabled={busy} onClick={() => act(retryCloudQueue, [])}>▶ Reprendre</button>
        </div>
      )}

      <div className="cq-list">
        {items.map((v) => (
          <div key={v.id} className={`cq-row ${v.status}`}>
            <span title={v.keepLocal ? 'Gardée aussi sur le PC' : 'Retirée du PC après vérification'}>{v.keepLocal ? '💻' : '🚀'}</span>
            <div className="cq-main">
              <span className="st-ellipsis" title={v.title}>{v.title}</span>
              {v.status === 'running' && <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>}
              {v.status === 'error' && <small className="cq-error">{v.error}</small>}
            </div>
            <span className="st-loc cloud" title={v.move ? 'Déplacée : retirée de son cloud actuel une fois arrivée' : undefined}>{v.move ? (v.to === 's3' ? '☁ Drive → 📡 S3' : '📡 S3 → ☁ Drive') : v.to === 's3' ? '📡 S3' : '☁ Drive'}</span>
            <span className="st-muted">{v.fetching && 'récupération · '}{v.status === 'running' ? `${Math.round(pct)} % · ` : v.status === 'pending' ? (v.sentBytes > 0 && v.size ? `reprendra à ${Math.floor((v.sentBytes / v.size) * 100)} % · ` : v.now ? 'juste après · ' : 'en attente · ') : ''}{formatBytes(v.size)}</span>
            {v.status === 'pending' && !v.now && <button type="button" className="st-row-btn" disabled={busy} title="Envoyer celle-ci sans attendre" onClick={() => act(sendCloudQueueNow, [v.id])}>▶</button>}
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
