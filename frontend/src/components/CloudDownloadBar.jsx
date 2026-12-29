import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import { downloadForPlaylist, isOnlyInCloud, keepOnPc, useStorageJob } from '../storageJob'
import { toast } from '../toast'
import DownloadTime from './DownloadTime'
import { formatSpeed } from './CloudQueue'
import { formatBytes } from './StorageSection'

/**
 * Bandeau « N vidéos de cette playlist sont dans le cloud » : les télécharger toutes d'un coup. Elles quittent
 * le PC quand la playlist est supprimée, sauf si on choisit de les garder.
 */
export default function CloudDownloadBar({ videos, playlistId }) {
  const { job, queue } = useStorageJob()
  const [sizes, setSizes] = useState({})
  const targets = useMemo(() => videos.filter((v) => isOnlyInCloud(v) && !v.streamable), [videos]) // un S3 se lit sans télécharger
  const temporary = useMemo(() => videos.filter((v) => v.temporary && !v.exported), [videos])
  const downloading = job?.kind === 'reintegrate'

  useEffect(() => {
    if (!targets.length) return
    api.get('/cloud/videos').then((l) => setSizes(Object.fromEntries(l.map((v) => [v.id, v.size])))).catch(() => {})
  }, [targets.length])

  const bytes = targets.reduce((a, v) => a + (sizes[v.id] || 0), 0)
  const pct = downloading && job.bytesTotal ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : 0
  const s = targets.length > 1 ? 's' : ''
  const t = temporary.length > 1 ? 's' : ''
  const speed = queue?.speed.down
  return (
    <>
      {targets.length > 0 && (
        <div className="cl-bar">
          <span className="cl-bar-icon">☁️</span>
          <div>
            <b>{downloading ? `Téléchargement ${job.done}/${job.total}` : `${targets.length} vidéo${s} dans un Drive`}</b>
            {downloading
              ? <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>
              : <span className="st-muted">{bytes > 0 && !job && <><DownloadTime ids={targets.map((v) => v.id)} job={null} /> · </>}téléchargée{s} pour cette playlist, puis retirée{s} du PC quand tu la supprimes</span>}
          </div>
          {downloading
            ? <span className="st-muted">{speed > 0 && `↓ ${formatSpeed(speed)} · `}{formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}</span>
            : <button type="button" className="btn st-btn" disabled={!!job} title={job ? 'Une autre opération est en cours' : undefined} onClick={() => downloadForPlaylist(targets, playlistId)}>📥 Tout télécharger</button>}
        </div>
      )}
      {temporary.length > 0 && (
        <div className="cl-bar temp">
          <span className="cl-bar-icon">⏳</span>
          <div>
            <b>{temporary.length} vidéo{t} temporaire{t} sur le PC</b>
            <span className="st-muted">Elle{t} partir{t ? 'ont' : 'a'} avec la playlist (ou à la fin de la lecture) et rester{t ? 'ont' : 'a'} dans le cloud</span>
          </div>
          <button type="button" className="btn-secondary st-btn" onClick={() => keepOnPc(temporary).catch((e) => toast.error(e.message || 'Opération impossible'))}>📌 Garder sur le PC</button>
        </div>
      )}
    </>
  )
}
