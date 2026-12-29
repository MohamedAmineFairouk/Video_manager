import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, thumbnailUrl } from '../api/client'
import { formatDuration, levelToFilledStars } from '../utils'
import { toast } from '../toast'
import { cloudIcon, queueDelayText, sendToCloudQueue, startStorageJob, useStorageJob } from '../storageJob'
import { requestClipNotificationPermission } from './ClipJobsTray'
import CloudCard from './CloudCard'
import CloudQueue from './CloudQueue'
import CloudSchedule from './CloudSchedule'
import CloudTarget, { useTarget } from './CloudTarget'
import { CountUp, Ring } from './Dash'
import ExportedVideos from './ExportedVideos'
import FreeTier, { go } from './FreeTier'
import { ExportSelectionDialog } from './ExportDialog'
import Placement from './Placement'

export function formatBytes(bytes) {
  const b = Number(bytes) || 0
  if (b >= 1024 ** 4) return `${(b / 1024 ** 4).toFixed(2).replace('.', ',')} To`
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} Go`
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} Mo`
  if (b >= 1024) return `${Math.round(b / 1024)} Ko`
  return `${b} o`
}

const SETTINGS_KEY = 'ar44.storage.criteria'
const DEFAULT_CRITERIA = { maxViews: 1, maxStars: 2, months: 6, skipFavorites: true, sort: 'size' }
const ALL_VIEWS = 1e9
const VIEW_OPTIONS = [0, 1, 3, ALL_VIEWS]
const MONTH_OPTIONS = [
  { value: 0, label: 'Peu importe' },
  { value: 3, label: '3 mois' },
  { value: 6, label: '6 mois' },
  { value: 12, label: '1 an' },
]
const SORTS = [
  { value: 'size', label: 'Plus lourdes' },
  { value: 'views', label: 'Moins vues' },
  { value: 'stars', label: 'Moins bien notées' },
  { value: 'old', label: 'Pas vues depuis longtemps' },
]

function loadCriteria() {
  try { return { ...DEFAULT_CRITERIA, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') } } catch { return DEFAULT_CRITERIA }
}

export function daysSince(date) {
  if (!date) return null
  const t = new Date(date).getTime()
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : null
}

export function lastSeenLabel(date) {
  const d = daysSince(date)
  if (d == null) return 'jamais vue'
  if (d < 1) return 'vue aujourd’hui'
  if (d < 31) return `vue il y a ${d} j`
  if (d < 365) return `vue il y a ${Math.round(d / 30)} mois`
  return `vue il y a ${(d / 365).toFixed(1).replace('.', ',')} an${d >= 730 ? 's' : ''}`
}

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

// Nombre libre, à côté des choix tout prêts. Vide pendant la saisie : l'ancienne valeur reste appliquée.
function NumberChip({ value, custom, suffix, max, onChange }) {
  const [draft, setDraft] = useState(null)
  return (
    <label className={`st-num ${custom ? 'active' : ''}`} title="Tape le nombre que tu veux">
      <input
        type="number" min="0" max={max}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value)
          const n = parseInt(e.target.value, 10)
          if (n >= 0) onChange(Math.min(max, n))
        }}
        onBlur={() => setDraft(null)}
      />
      {suffix}
    </label>
  )
}

const JOB_TITLES = {
  'cloud-remove': '🗑 Suppression du cloud',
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

/**
 * Stockage : occupation du disque et des comptes cloud, vidéos peu regardées à envoyer dans le cloud,
 * vidéos déjà envoyées et récupération.
 */
export default function StorageSection() {
  const [overview, setOverview] = useState(null)
  const [videos, setVideos] = useState(null)
  const [sizes, setSizes] = useState({})
  const [criteria, setCriteria] = useState(loadCriteria)
  const [selected, setSelected] = useState(() => new Set())
  const { job, finishedCount, queue, sentCount } = useStorageJob()
  const [cloud, setCloud] = useState(null)
  const [cloudVideos, setCloudVideos] = useState([])
  const [account, setAccount] = useState(null) // destination choisie pour la sélection, voir CloudTarget
  const target = useTarget(cloud?.accounts, account)
  const [changing, setChanging] = useState(null) // vidéos du cloud dont on choisit une autre place
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(40)

  const load = useCallback(async () => {
    try {
      const [ov, vids, sz, cl] = await Promise.all([
        api.get('/storage/overview'),
        api.get('/videos'),
        api.get('/storage/sizes'),
        api.get('/cloud/videos'),
      ])
      setOverview(ov)
      setCloudVideos(Array.isArray(cl) ? cl : [])
      setVideos(Array.isArray(vids) ? vids : [])
      setSizes(sz || {})
    } catch (e) {
      setError(e.message || 'Chargement impossible')
    }
  }, [])

  const loadCloud = useCallback(() => api.get('/cloud/status').then(setCloud).catch(() => {}), [])

  // Au chargement, puis à chaque tâche terminée.
  useEffect(() => { setSelected(new Set()) }, [finishedCount])
  // Un envoi terminé recharge les listes sans perdre la sélection en cours.
  useEffect(() => {
    load()
    loadCloud()
  }, [load, loadCloud, finishedCount, sentCount])
  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify(criteria)) }, [criteria])
  useEffect(() => { setLimit(40) }, [criteria])

  const setC = (patch) => setCriteria((c) => ({ ...c, ...patch }))

  // ---------- Vidéos peu regardées : candidates à l'export ----------
  const queuedKey = (queue?.items || []).map((v) => v.id).join()
  const queued = useMemo(() => new Set(queuedKey.split(',').map(Number)), [queuedKey])
  const candidates = useMemo(() => {
    if (!videos) return []
    const list = videos.filter((v) => {
      if (v.exported || queued.has(v.id)) return false
      if (sizes[v.id] == null) return false
      if (criteria.skipFavorites && v.favorite) return false
      if ((v.viewCount ?? 0) > criteria.maxViews) return false
      if (levelToFilledStars(v.sourceIndex) > criteria.maxStars) return false
      if (criteria.months > 0) {
        const d = daysSince(v.lastWatchedAt)
        if (d != null && d < criteria.months * 30) return false
      }
      return true
    })
    const cmp = {
      size: (a, b) => (sizes[b.id] || 0) - (sizes[a.id] || 0),
      views: (a, b) => (a.viewCount ?? 0) - (b.viewCount ?? 0) || (sizes[b.id] || 0) - (sizes[a.id] || 0),
      stars: (a, b) => levelToFilledStars(a.sourceIndex) - levelToFilledStars(b.sourceIndex) || (sizes[b.id] || 0) - (sizes[a.id] || 0),
      old: (a, b) => (daysSince(b.lastWatchedAt) ?? 1e9) - (daysSince(a.lastWatchedAt) ?? 1e9) || (sizes[b.id] || 0) - (sizes[a.id] || 0),
    }[criteria.sort] || (() => 0)
    return list.sort(cmp)
  }, [videos, sizes, criteria, queued])

  const candidatesBytes = candidates.reduce((a, v) => a + (sizes[v.id] || 0), 0)
  const selectedBytes = [...selected].reduce((a, id) => a + (sizes[id] || 0), 0)
  const allSelected = candidates.length > 0 && candidates.every((v) => selected.has(v.id))

  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(candidates.map((v) => v.id)))

  // ---------- Actions ----------
  const startJob = async (path, body) => {
    try {
      requestClipNotificationPermission()
      await startStorageJob(path, body)
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
  }

  const sendToCloud = async (ids, keepLocal, slot) => {
    try {
      requestClipNotificationPermission()
      await sendToCloudQueue(ids, keepLocal, slot)
      setSelected((s) => new Set([...s].filter((id) => !ids.includes(id))))
      toast.info(`${ids.length} vidéo${ids.length > 1 ? 's ajoutées' : ' ajoutée'} à la file d’envoi`, { icon: keepLocal ? '☁️' : '🚀', detail: queueDelayText() })
    } catch (e) {
      toast.error(e.message || 'Envoi impossible')
    }
  }
  const copyToCloud = () => sendToCloud([...selected], true, target.slot)
  const shipToCloud = () => sendToCloud([...selected], false, target.slot)
  const leavePc = (ids) => sendToCloud(ids, false) // déjà dans un cloud, où elle reste
  const removeFromCloud = (ids) => startJob('/cloud/remove', { ids })
  const reintegrate = (ids) => startJob('/storage/reintegrate', { ids })

  if (error && !overview) return <div className="status">{error}</div>
  if (!overview) return <div className="st-loading"><span className="st-job-spinner" /> Analyse du disque…</div>

  const vd = overview.videosDisk
  const maxCreator = Math.max(1, ...overview.topCreators.map((c) => c.bytes))
  const busy = !!job
  const cloudReady = !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && !cloud.error
  // Place dans la destination choisie, une fois partie la file qui y va.
  const pending = (queue?.items || []).filter((v) => v.status !== 'error' && (v.to === 's3') === target.s3).reduce((a, v) => a + v.size, 0)
  const cloudFree = cloudReady && target.accounts.every((a) => a.limit > 0) ? target.accounts.reduce((a, c) => a + c.limit - c.used, 0) - pending : null
  const inCloud = new Set((videos || []).filter((v) => v.cloud && !!v.streamable === target.s3).map((v) => v.id))
  const toUpload = [...selected].filter((id) => !inCloud.has(id)).reduce((a, id) => a + (sizes[id] || 0), 0)
  const cloudFull = cloudFree != null && toUpload > cloudFree

  return (
    <div className="st-root">
      <JobBanner job={job} />
      <CloudQueue />

      {/* ---------- Disques ---------- */}
      <div className="st-disks">
        <DiskGauge
          title="Disque des vidéos"
          icon="🖴"
          disk={vd}
          segments={[
            { key: 'lib', label: 'Bibliothèque', bytes: overview.library.bytes - overview.archived.bytes, cls: 'lib' },
            { key: 'arch', label: 'Archivées', bytes: overview.archived.bytes, cls: 'arch' },
            { key: 'trash', label: 'Corbeille', bytes: overview.trash.bytes, cls: 'trash' },
          ]}
          note={selectedBytes > 0 && vd?.total ? <p className="st-gain">Après expédition de la sélection : <b>{formatBytes(vd.free + selectedBytes)}</b> libres (+{formatBytes(selectedBytes)})</p> : null}
        />
        {cloudReady && cloud.accounts.filter((a) => a.connected && !a.error).map((a) => (
          <CloudGauge
            key={a.slot}
            account={a}
            title={a.kind === 's3' ? 'S3' : 'Google Drive'}
            note={a.slot === target.accounts[0]?.slot && toUpload > 0 ? <p className={`st-gain ${cloudFull ? 'danger' : ''}`}>{cloudFull ? `⚠ Pas assez de place pour la sélection (${formatBytes(toUpload)})` : `La sélection prendra ${formatBytes(toUpload)} dans ${target.s3 ? 'le S3' : 'les Drive'}`}</p> : null}
          />
        ))}
      </div>

      <div className="st-tiles">
        <div className="st-tile"><span>🎬</span><b><CountUp value={overview.library.bytes} format={formatBytes} /></b><small>{overview.library.count} vidéos sur le disque</small></div>
        <div className="st-tile"><span>❤</span><b><CountUp value={overview.favorites.bytes} format={formatBytes} /></b><small>{overview.favorites.count} favorites</small></div>
        <div className="st-tile"><span>📦</span><b><CountUp value={overview.archived.bytes} format={formatBytes} /></b><small>{overview.archived.count} archivées</small></div>
        <div className="st-tile accent"><span>💤</span><b><CountUp value={candidatesBytes} format={formatBytes} /></b><small>{candidates.length} peu regardées</small></div>
        <div className="st-tile" title={overview.trash.path}><span>🗑</span><b><CountUp value={overview.trash.bytes} format={formatBytes} /></b><small>{overview.trash.count} fichiers dans a_supprimer</small></div>
        <div className="st-tile"><span>🖼</span><b><CountUp value={overview.thumbnails.bytes} format={formatBytes} /></b><small>miniatures et aperçus</small></div>
        {overview.orphans.count > 0 && <div className="st-tile warn" title="Fichiers présents dans le dossier des vidéos mais inconnus de l'application"><span>❔</span><b><CountUp value={overview.orphans.bytes} format={formatBytes} /></b><small>{overview.orphans.count} fichiers non importés</small></div>}
        {overview.missing.count > 0 && <div className="st-tile warn"><span>⚠</span><b>{overview.missing.count}</b><small>vidéos sans fichier</small></div>}
      </div>

      <Placement places={overview.places} />

      {/* ---------- Répartition ---------- */}
      <div className="st-split">
        <div className="st-card">
          <div className="st-card-title">👤 Espace par créateur</div>
          <div className="st-creators">
            {overview.topCreators.map((c) => (
              <div key={c.name} className="st-creator">
                <span className="st-creator-name" title={c.name}>{c.name}</span>
                <span className="st-creator-bar"><i style={{ width: `${(c.bytes / maxCreator) * 100}%` }} /></span>
                <span className="st-creator-val">{formatBytes(c.bytes)} <small>· {c.count}</small></span>
              </div>
            ))}
          </div>
        </div>
        <div className="st-card">
          <div className="st-card-title">🐘 Les plus gros fichiers</div>
          <div className="st-biggest">
            {overview.biggest.map((v, i) => (
              <div key={v.id} className="st-big-row">
                <span className="st-rank">{i + 1}</span>
                <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                <span className="st-ellipsis" title={v.title}>{v.title}</span>
                <span className="st-muted">{formatDuration(v.durationMs)}</span>
                <b>{formatBytes(v.size)}</b>
              </div>
            ))}
          </div>
        </div>
      </div>

      <CloudCard status={cloud} onStatus={setCloud} onRefresh={loadCloud} />
      {cloudReady && <CloudSchedule accounts={cloud.accounts} />}

      {/* ---------- Candidates à l'export ---------- */}
      <div className="st-card">
        <div className="st-card-title">
          💤 Peu regardées · à envoyer
          <span className="st-count">{candidates.length} vidéos · {formatBytes(candidatesBytes)}</span>
        </div>
        <p className="st-muted" style={{ margin: '0 0 10px' }}>Les vidéos que tu gardes mais regardes peu et qui sont mal notées. Choisis Drive ou S3, puis si elles restent aussi sur le PC. Leur fiche reste toujours dans l’application.</p>

        <div className="st-criteria">
          <div>
            <span className="st-label">Vues max</span>
            <div className="st-chips">
              {VIEW_OPTIONS.map((n) => <button key={n} type="button" className={`st-chip ${criteria.maxViews === n ? 'active' : ''}`} onClick={() => setC({ maxViews: n })}>{n === 0 ? 'Jamais vues' : n === ALL_VIEWS ? 'Toutes' : `≤ ${n}`}</button>)}
              <NumberChip value={criteria.maxViews === ALL_VIEWS ? '' : criteria.maxViews} custom={!VIEW_OPTIONS.includes(criteria.maxViews)} suffix="vues" max={9999} onChange={(n) => setC({ maxViews: n })} />
            </div>
          </div>
          <div>
            <span className="st-label">Étoiles max</span>
            <div className="st-chips">
              {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={`st-chip ${criteria.maxStars === n ? 'active' : ''}`} onClick={() => setC({ maxStars: n })}>{'★'.repeat(n)}</button>)}
            </div>
          </div>
          <div>
            <span className="st-label">Pas vues depuis</span>
            <div className="st-chips">
              {MONTH_OPTIONS.map((o) => <button key={o.value} type="button" className={`st-chip ${criteria.months === o.value ? 'active' : ''}`} onClick={() => setC({ months: o.value })}>{o.label}</button>)}
              <NumberChip value={criteria.months} custom={!MONTH_OPTIONS.some((o) => o.value === criteria.months)} suffix="mois" max={240} onChange={(n) => setC({ months: n })} />
            </div>
          </div>
          <div>
            <span className="st-label">Options</span>
            <div className="st-chips">
              <button type="button" className={`st-chip ${criteria.skipFavorites ? 'active' : ''}`} onClick={() => setC({ skipFavorites: !criteria.skipFavorites })}>❤ Garder les favorites</button>
              <select className="st-select" value={criteria.sort} onChange={(e) => setC({ sort: e.target.value })}>
                {SORTS.map((s) => <option key={s.value} value={s.value}>Tri : {s.label}</option>)}
              </select>
            </div>
          </div>
        </div>

        {candidates.length === 0 ? (
          <div className="st-empty">🎉 Aucune vidéo ne correspond : ta bibliothèque est bien utilisée.</div>
        ) : (
          <>
            <div className="st-list-head">
              <label className="st-check"><input type="checkbox" checked={allSelected} onChange={toggleAll} /> Tout sélectionner</label>
            </div>
            <div className="st-list">
              {candidates.slice(0, limit).map((v, i) => (
                <label key={v.id} className={`st-row ${selected.has(v.id) ? 'selected' : ''}`} style={{ animationDelay: `${Math.min(i, 20) * 18}ms` }}>
                  <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                  <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                  <span className="st-row-main">
                    <span className="st-ellipsis" title={v.title}>{v.title}</span>
                    <span className="st-row-meta">
                      <Stars level={v.sourceIndex} />
                      <span>👁 {v.viewCount ?? 0}</span>
                      <span>{lastSeenLabel(v.lastWatchedAt)}</span>
                      {v.archived && <span>📦 archivée</span>}
                      {v.cloud && <span title="Une vidéo n’est que dans un cloud : choisir l’autre la déplace">{cloudIcon(v)} déjà dans {v.streamable ? 'le S3' : 'un Drive'}</span>}
                      {v.creators?.length > 0 && <span className="st-ellipsis">{v.creators.join(', ')}</span>}
                    </span>
                  </span>
                  <span className="st-muted">{formatDuration(v.durationMs)}</span>
                  <b className="st-size">{formatBytes(sizes[v.id])}</b>
                </label>
              ))}
            </div>
            {candidates.length > limit && <button type="button" className="st-more" onClick={() => setLimit((l) => l + 60)}>+ Afficher plus ({candidates.length - limit} de plus)</button>}
          </>
        )}

        {cloudReady && selected.size > 0 && <CloudTarget accounts={cloud.accounts} target={target} onChange={setAccount} />}
        <div className={`st-footer ${selected.size ? 'show' : ''}`}>
          <span><b>{selected.size}</b> sélectionnée{selected.size > 1 ? 's' : ''} · <b>{formatBytes(selectedBytes)}</b></span>
          <button type="button" className="btn-secondary st-btn" onClick={() => setSelected(new Set())}>Désélectionner</button>
          <button
            type="button"
            className="btn st-btn"
            disabled={!selected.size || !cloudReady || cloudFull}
            title={!cloudReady ? 'Termine d’abord la mise en place du cloud, au-dessus' : cloudFull ? 'Pas assez de place dans le cloud (file d’attente comprise)' : 'Envoyer et garder aussi sur le PC'}
            onClick={copyToCloud}
          >💻 {target.name} + PC</button>
          <button
            type="button"
            className="btn st-btn"
            disabled={!selected.size || !cloudReady || cloudFull}
            title={!cloudReady ? 'Termine d’abord la mise en place du cloud, au-dessus' : cloudFull ? 'Pas assez de place dans le cloud (file d’attente comprise)' : 'Envoyer, vérifier, puis retirer du PC'}
            onClick={shipToCloud}
          >🚀 {target.name} seulement</button>
        </div>
      </div>

      <ExportedVideos
        cloudVideos={cloudVideos}
        busy={busy}
        cloudReady={cloudReady}
        accounts={cloud?.accounts || []}
        onRecover={reintegrate}
        onShip={leavePc}
        onChange={(ids) => setChanging(videos.filter((v) => ids.includes(v.id)))}
        onRemove={removeFromCloud}
      />
      {changing && <ExportSelectionDialog videos={changing} onClose={() => setChanging(null)} onDone={() => setChanging(null)} />}
    </div>
  )
}
