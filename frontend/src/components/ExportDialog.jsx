import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { queueDelayText, sendToCloudQueue } from '../storageJob'
import { toast } from '../toast'
import { requestClipNotificationPermission } from './ClipJobsTray'
import CloudTarget, { useTarget } from './CloudTarget'
import { formatBytes } from './StorageSection'

/**
 * Exporter une ou plusieurs vidéos : choisir le cloud (Drive ou S3), et si elles restent aussi sur le PC.
 * Une vidéo n'est que dans un cloud : celles de l'autre y sont déplacées.
 * `onSend(videos, keepLocal, account)` fait le travail puis ferme ; une erreur levée s'affiche ici.
 */
export default function ExportDialog({ videos, onSend, onClose }) {
  const [info, setInfo] = useState(null)
  const [account, setAccount] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    Promise.all([
      api.get('/storage/sizes'),
      api.get('/cloud/status').catch(() => null),
    ]).then(([sizes, cloud]) => alive && setInfo({
      sizes: sizes || {},
      accounts: cloud?.accounts || [],
      cloudReady: !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && !cloud.error,
    })).catch((e) => alive && setError(e.message || 'Impossible de lire les réglages'))
    return () => { alive = false }
  }, [])

  const many = videos.length > 1
  const target = useTarget(info?.accounts, account, videos.every((v) => v.cloud && !v.streamable))
  const there = (v) => !!v.cloud && !!v.streamable === target.s3
  const moves = videos.filter((v) => v.cloud && !there(v))
  const toSend = videos.filter((v) => !v.exported || moves.includes(v)) // seulement dans le cloud choisi, à la fin
  const toCopy = toSend.filter((v) => !there(v)) // dans le cloud choisi et sur le PC
  const away = videos.length - toSend.length
  const bytes = (list) => list.reduce((a, v) => a + (info?.sizes[v.id] || 0), 0)
  const size = (list) => (bytes(list) > 0 ? ` · ${formatBytes(bytes(list))}` : '') // vide si inconnue
  // « 3 vidéos · 1,2 Go · » devant chaque choix, seulement s'il y en a plusieurs.
  const count = (list) => (many ? `${list.length} vidéo${list.length > 1 ? 's' : ''}${size(list)} · ` : '')

  const run = async (fn) => {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(e.message || 'Export impossible'); setBusy(false) }
  }

  const noCloud = 'Connecte d’abord un compte cloud dans la page Stockage'

  return (
    <div className="modal-overlay" style={{ zIndex: 10500 }} onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="confirm-box export-confirm">
        <div className="export-confirm-icon">📤</div>
        <h3>{many ? `Exporter ${videos.length} vidéos` : 'Exporter la vidéo'}</h3>
        {!info ? !error && <p className="export-confirm-text">Chargement…</p> : (
          <>
            <p className="export-confirm-text">
              {!many && <>« {videos[0]?.title || 'cette vidéo'} »{size(videos)}. </>}{many ? 'Leur fiche reste' : 'Sa fiche reste'} toujours dans l’application.
              {away > 0 && <><br />{many ? away : 'Elle est'} déjà dans {target.s3 ? 'le S3' : 'un Drive'} et plus sur le PC{many && ` : laissée${away > 1 ? 's' : ''} de côté`}.</>}
            </p>
            {info.cloudReady && <CloudTarget accounts={info.accounts} target={target} onChange={setAccount} />}
            {info.cloudReady && moves.length > 0 && (
              <p className="export-confirm-text ct-move">↔ {many ? `${moves.length} ${moves.length > 1 ? 'seront déplacées' : 'sera déplacée'}` : 'Elle sera déplacée'} : {moves.length > 1 ? 'retirées' : 'retirée'} {target.s3 ? 'du Drive' : 'du S3'} une fois arrivée{moves.length > 1 ? 's' : ''} dans {target.s3 ? 'le S3' : 'le Drive'}.</p>
            )}
            <div className="export-choices">
              <button type="button" className="export-choice" disabled={busy || !info.cloudReady || !toSend.length} onClick={() => run(() => onSend(toSend, false, target.slot))}>
                <span>🚀</span><span>{target.name} seulement<small>{!info.cloudReady ? noCloud : !toSend.length ? 'Déjà fait' : `${count(toSend)}le PC est libéré une fois l’envoi vérifié`}</small></span>
              </button>
              <button type="button" className="export-choice" disabled={busy || !info.cloudReady || !toCopy.length} onClick={() => run(() => onSend(toCopy, true, target.slot))}>
                <span>💻</span><span>{target.name} + PC<small>{!info.cloudReady ? noCloud : !toCopy.length ? `Déjà dans ${target.s3 ? 'le S3' : 'un Drive'}` : `${count(toCopy)}${toCopy.length > 1 ? 'gardées' : 'gardée'} aussi sur le PC`}</small></span>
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
  const send = async (list, keepLocal, account) => {
    requestClipNotificationPermission()
    await sendToCloudQueue(list.map((v) => v.id), keepLocal, account)
    toast.info(`${plural(list.length)} dans la file d’envoi`, { icon: keepLocal ? '☁️' : '🚀', detail: queueDelayText() })
    onDone()
  }
  return <ExportDialog videos={videos} onSend={send} onClose={onClose} />
}
