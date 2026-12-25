import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import { isOnlyInCloud, recoverVideos, useStorageJob } from '../storageJob'
import { formatBytes } from './StorageSection'

/** Bandeau « N vidéos de cette liste sont dans le cloud » : les télécharger toutes d'un coup. */
export default function CloudDownloadBar({ videos }) {
  const { job } = useStorageJob()
  const [sizes, setSizes] = useState({})
  const targets = useMemo(() => videos.filter(isOnlyInCloud), [videos])
  const downloading = job?.kind === 'reintegrate'

  useEffect(() => {
    if (!targets.length) return
    api.get('/cloud/videos').then((l) => setSizes(Object.fromEntries(l.map((v) => [v.id, v.size])))).catch(() => {})
  }, [targets.length])

  if (!targets.length) return null
  const bytes = targets.reduce((a, v) => a + (sizes[v.id] || 0), 0)
  const pct = downloading && job.bytesTotal ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : 0
  const s = targets.length > 1 ? 's' : ''
  return (
    <div className="cl-bar">
      <span className="cl-bar-icon">☁️</span>
      <div>
        <b>{downloading ? `Téléchargement ${job.done}/${job.total}` : `${targets.length} vidéo${s} dans le cloud`}</b>
        {downloading
          ? <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>
          : <span className="st-muted">{bytes > 0 && `${formatBytes(bytes)} · `}à télécharger pour pouvoir {targets.length > 1 ? 'les' : 'la'} lire</span>}
      </div>
      {downloading
        ? <span className="st-muted">{formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}</span>
        : <button type="button" className="btn st-btn" disabled={!!job} title={job ? 'Une autre opération est en cours' : undefined} onClick={() => recoverVideos(targets)}>📥 Tout télécharger</button>}
    </div>
  )
}
