import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { sendToCloudQueue, startStorageJob } from '../storageJob'
import { toast } from '../toast'
import { requestClipNotificationPermission } from './ClipJobsTray'
import { formatBytes } from './StorageSection'

/**
 * Exporter une ou plusieurs vidéos : expédier ou copier dans le cloud, déplacer sur l'autre disque.
 * `onSend(videos, keepLocal)` et `onMove(videos)` font le travail puis ferment ; une erreur levée s'affiche ici.
 */
export default function ExportDialog({ videos, onSend, onMove, onClose }) {
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    Promise.all([
      api.get('/storage/settings'),
      api.get('/storage/sizes'),
      api.get('/storage/overview').catch(() => null),
      api.get('/cloud/status').catch(() => null),
    ]).then(([settings, sizes, overview, cloud]) => alive && setInfo({
      sizes: sizes || {},
      exportDir: settings?.exportDir || '',
      free: overview?.exportDisk?.free ?? null,
      cloudReady: !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && !cloud.error,
    })).catch((e) => alive && setError(e.message || 'Impossible de lire les réglages'))
    return () => { alive = false }
  }, [])

  const many = videos.length > 1
  const local = videos.filter((v) => !v.exported)
  const toCopy = local.filter((v) => !v.cloud)
  const away = videos.length - local.length
  const bytes = (list) => list.reduce((a, v) => a + (info?.sizes[v.id] || 0), 0)
  const size = (list) => (bytes(list) > 0 ? ` · ${formatBytes(bytes(list))}` : '') // vide si inconnue
  // « 3 vidéos · 1,2 Go · » devant chaque choix, seulement s'il y en a plusieurs.
  const count = (list) => (many ? `${list.length} vidéo${list.length > 1 ? 's' : ''}${size(list)} · ` : '')

  const run = async (fn) => {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(e.message || 'Export impossible'); setBusy(false) }
  }

  const noCloud = 'Connecte d’abord Google Drive dans la page Stockage'
  const noDisk = info && (!info.exportDir ? 'Dossier à régler dans Stockage › 📁 Dossiers'
    : info.free == null ? 'Disque non branché'
      : bytes(local) > info.free ? `Pas assez de place (${formatBytes(info.free)} libres)` : null)

  return (
    <div className="modal-overlay" style={{ zIndex: 10500 }} onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="confirm-box export-confirm">
        <div className="export-confirm-icon">📤</div>
        <h3>{many ? `Exporter ${videos.length} vidéos` : 'Exporter la vidéo'}</h3>
        {!info ? !error && <p className="export-confirm-text">Chargement…</p> : (
          <>
            <p className="export-confirm-text">
              {!many && <>« {videos[0]?.title || 'cette vidéo'} »{size(videos)}. </>}{many ? 'Leur fiche reste' : 'Sa fiche reste'} toujours dans l’application.
              {many && away > 0 && <><br />{away} déjà exportée{away > 1 ? 's' : ''}, laissée{away > 1 ? 's' : ''} de côté.</>}
            </p>
            <div className="export-choices">
              <button type="button" className="export-choice" disabled={busy || !info.cloudReady || !local.length} onClick={() => run(() => onSend(local, false))}>
                <span>🚀</span><span>Expédier dans le cloud<small>{!info.cloudReady ? noCloud : !local.length ? 'Déjà exportée' + (many ? 's' : '') : `${count(local)}${local.length > 1 ? 'vérifiées puis supprimées' : 'vérifiée puis supprimée'} du PC`}</small></span>
              </button>
              <button type="button" className="export-choice" disabled={busy || !info.cloudReady || !toCopy.length} onClick={() => run(() => onSend(toCopy, true))}>
                <span>☁️</span><span>Copier dans le cloud<small>{!info.cloudReady ? noCloud : !toCopy.length ? `Déjà dans le cloud ou exportée${many ? 's' : ''}` : `${count(toCopy)}${toCopy.length > 1 ? 'gardées' : 'gardée'} aussi sur le PC`}</small></span>
              </button>
              <button type="button" className="export-choice" disabled={busy || !!noDisk || !local.length} onClick={() => run(() => onMove(local))}>
                <span>💽</span><span>Déplacer sur l’autre disque<small>{noDisk || (!local.length ? 'Déjà exportée' + (many ? 's' : '') : `${count(local)}${info.exportDir}`)}</small></span>
              </button>
            </div>
          </>
        )}
        {error && <p className="export-confirm-error">{error}</p>}
        {busy && <div className="export-confirm-progress"><span /></div>}
        <div className="confirm-actions">
          <button className="btn-secondary" style={{ width: 'auto' }} onClick={onClose} disabled={busy}>Annuler</button>
        </div>
      </div>
    </div>
  )
}

/** Fenêtre d'export pour une sélection : tout se fait en tâche de fond. `onDone` vide la sélection. */
export function ExportSelectionDialog({ videos, onClose, onDone }) {
  const plural = (n) => `${n} vidéo${n > 1 ? 's' : ''}`
  const send = async (list, keepLocal) => {
    requestClipNotificationPermission()
    await sendToCloudQueue(list.map((v) => v.id), keepLocal)
    toast.info(`${plural(list.length)} dans la file d’envoi`, { icon: keepLocal ? '☁️' : '🚀' })
    onDone()
  }
  const move = async (list) => {
    requestClipNotificationPermission()
    await startStorageJob('/storage/export', { ids: list.map((v) => v.id) })
    toast.info(`${plural(list.length)} vers l’autre disque`, { icon: '💽' })
    onDone()
  }
  return <ExportDialog videos={videos} onSend={send} onMove={move} onClose={onClose} />
}
