import { formatBytes, levelToFilledStars } from '../utils'
import { CountUp, Ring } from './Dash'
import FreeTier, { go } from './FreeTier'

export function Stars({ level }) {
  const n = levelToFilledStars(level)
  return <span className="st-stars" title={`${n} étoile${n > 1 ? 's' : ''}`}>{'★'.repeat(n)}<i>{'★'.repeat(5 - n)}</i></span>
}

export function DiskGauge({ title, icon, disk, segments, note }) {
  if (!disk || disk.error || !disk.total) {
    return (
      <div className="st-disk off">
        <div className="st-disk-head"><span className="st-disk-icon">{icon}</span><b>{title}</b></div>
        <p className="st-muted">{disk?.error ? 'Disque inaccessible' : 'Taille inconnue'}</p>
      </div>
    )
  }
  const used = disk.total - disk.free
  const usedPct = (used / disk.total) * 100
  let acc = 0
  return (
    <div className="st-disk">
      <div className="st-disk-head">
        <Ring pct={usedPct} level={usedPct > 90 ? 'danger' : usedPct > 75 ? 'warn' : ''} />
        <div>
          <b>{icon} {title}</b>
          <span className="st-muted">{disk.root} · {formatBytes(disk.total)}</span>
        </div>
        <span className={`st-disk-free ${usedPct > 90 ? 'danger' : usedPct > 75 ? 'warn' : ''}`}><b><CountUp value={disk.free} format={formatBytes} /></b> libres</span>
      </div>
      <div className="st-bar">
        {segments.map((s) => {
          const w = Math.max(0, Math.min(100 - acc, (s.bytes / disk.total) * 100))
          acc += w
          return <span key={s.key} className={`st-bar-seg ${s.cls}`} style={{ width: `${w}%` }} title={`${s.label} : ${formatBytes(s.bytes)}`} />
        })}
        <span className="st-bar-seg other" style={{ width: `${Math.max(0, usedPct - acc)}%` }} title={`Autres fichiers : ${formatBytes(Math.max(0, used - segments.reduce((a, s) => a + s.bytes, 0)))}`} />
      </div>
      <div className="st-legend">
        {segments.map((s) => <span key={s.key}><i className={s.cls} />{s.label} <b>{formatBytes(s.bytes)}</b></span>)}
        <span><i className="other" />Autres fichiers</span>
        <span><i className="free" />Libre</span>
      </div>
      {note}
    </div>
  )
}

/** Un compte cloud : sa jauge, ou seulement ce qui est utilisé et son coût s'il n'a pas de limite. */
export function CloudGauge({ account: a, title, note }) {
  const icon = a.kind === 's3' ? '📡' : '☁'
  if (a.limit > 0) {
    return (
      <DiskGauge
        title={title} icon={icon} note={<><FreeTier account={a} />{note}</>}
        disk={{ root: a.label, total: a.limit, free: Math.max(0, a.limit - a.used) }}
        segments={[{ key: 'exp', label: 'Vidéos envoyées', bytes: a.bytes, cls: 'exp' }]}
      />
    )
  }
  return (
    <div className="st-disk">
      <div className="st-disk-head">
        <span className="st-disk-icon">{icon}</span>
        <div>
          <b>{title}</b>
          <span className="st-muted">{a.label} · sans limite</span>
        </div>
        <span className="st-disk-free"><b><CountUp value={a.used} format={(n) => (n < 1e9 ? formatBytes(n) : go(n))} /></b> utilisés</span>
      </div>
      <FreeTier account={a} />
      {note}
    </div>
  )
}

const JOB_TITLES = {
  'cloud-remove': '🗑 Suppression du cloud',
  'ipad-only': '📱 Gardées seulement sur l’iPad',
}

export function JobBanner({ job }) {
  if (!job) return null
  const pct = job.bytesTotal ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : (job.total ? (job.done / job.total) * 100 : 0)
  return (
    <div className="st-job">
      <div className="st-job-head">
        <span className="st-job-spinner" />
        <b>{JOB_TITLES[job.kind] || '📥 Récupération en cours'}</b>
        <span className="st-muted">{job.done}/{job.total}{job.bytesTotal > 0 && ` · ${formatBytes(job.bytesDone)} / ${formatBytes(job.bytesTotal)}`}</span>
      </div>
      <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>
      {!job.started && <span className="st-muted">Démarre dans un instant : l’envoi en cours se met de côté</span>}
      {job.current && <span className="st-muted st-ellipsis">{job.current}</span>}
    </div>
  )
}
