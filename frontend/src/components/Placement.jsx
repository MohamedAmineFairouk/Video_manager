import { CountUp } from './Dash'
import { formatBytes } from './StorageSection'

const PARTS = [
  { key: 'pc', label: '💻 PC seulement' },
  { key: 'drivePc', label: '☁ Drive + 💻 PC' },
  { key: 'drive', label: '☁ Drive seulement' },
  { key: 's3Pc', label: '📡 S3 + 💻 PC' },
  { key: 's3', label: '📡 S3 seulement' },
]

/** Où sont les vidéos : les cinq places possibles, une vidéo n'étant jamais dans deux clouds. */
export default function Placement({ places }) {
  const total = PARTS.reduce((a, p) => a + places[p.key].bytes, 0)
  const sum = (...keys) => formatBytes(keys.reduce((a, k) => a + places[k].bytes, 0))
  return (
    <div className="st-card">
      <div className="st-card-title">📍 Où sont mes vidéos</div>
      <div className="st-bar">
        {PARTS.map((p) => <span key={p.key} className={`st-bar-seg pl-${p.key}`} style={{ width: `${total ? (places[p.key].bytes / total) * 100 : 0}%` }} title={`${p.label} : ${formatBytes(places[p.key].bytes)}`} />)}
      </div>
      <div className="pl-parts">
        {PARTS.map((p) => (
          <div key={p.key} className={`pl-part pl-${p.key}`}>
            <span>{p.label}</span>
            <b><CountUp value={places[p.key].bytes} format={formatBytes} /></b>
            <small>{places[p.key].count} vidéo{places[p.key].count > 1 ? 's' : ''}</small>
          </div>
        ))}
      </div>
      <p className="st-muted" style={{ margin: '10px 0 0' }}>
        Sur le PC : <b>{sum('pc', 'drivePc', 's3Pc')}</b> · dans les Drive : <b>{sum('drivePc', 'drive')}</b> · dans le S3 : <b>{sum('s3Pc', 's3')}</b>
      </p>
    </div>
  )
}
