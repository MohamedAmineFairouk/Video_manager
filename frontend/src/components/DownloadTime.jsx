import { useEffect, useState } from 'react'
import { downloadTime, durationText } from '../storageJob'
import { formatBytes } from './StorageSection'

/** Temps qu'il faut pour amener ces vidéos sur le PC, d'après la vitesse habituelle ; pendant le téléchargement, ce qu'il en reste. */
export default function DownloadTime({ ids, job, speed }) {
  const [estimate, setEstimate] = useState(null)
  const key = ids.join()
  useEffect(() => {
    let alive = true
    setEstimate(null)
    if (key) downloadTime(key.split(',')).then((e) => alive && setEstimate(e)).catch(() => {})
    return () => { alive = false }
  }, [key])
  if (job?.bytesTotal) {
    if (!(speed > 0) || job.bytesDone >= job.bytesTotal) return null
    return <>⏱ Encore {durationText((job.bytesTotal - job.bytesDone) / speed)}</>
  }
  if (!estimate?.bytes) return null
  return <>⏱ {estimate.seconds ? `${durationText(estimate.seconds)} pour ${formatBytes(estimate.bytes)}` : formatBytes(estimate.bytes)}</>
}
