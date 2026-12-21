import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, thumbnailUrl } from '../api/client'
import { formatDuration, levelToFilledStars } from '../utils'
import { toast } from '../toast'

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
const MONTH_OPTIONS = [
  { value: 0, label: 'Peu importe' },
  { value: 1, label: '1 mois' },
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
const LOCATION = {
  return: { label: 'Dans le dossier de retour', cls: 'ok', icon: '📥' },
  export: { label: 'Sur le disque d’export', cls: 'ok', icon: '💽' },
  library: { label: 'Déjà dans la bibliothèque', cls: 'ok', icon: '✔' },
  missing: { label: 'Disque non branché', cls: 'off', icon: '⏏' },
}

function loadCriteria() {
  try { return { ...DEFAULT_CRITERIA, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') } } catch { return DEFAULT_CRITERIA }
}

function daysSince(date) {
  if (!date) return null
  const t = new Date(date).getTime()
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : null
}

function lastSeenLabel(date) {
  const d = daysSince(date)
  if (d == null) return 'jamais vue'
  if (d < 1) return 'vue aujourd’hui'
  if (d < 31) return `vue il y a ${d} j`
  if (d < 365) return `vue il y a ${Math.round(d / 30)} mois`
  return `vue il y a ${(d / 365).toFixed(1).replace('.', ',')} an${d >= 730 ? 's' : ''}`
}

function Stars({ level }) {
  const n = levelToFilledStars(level)
  return <span className="st-stars" title={`${n} étoile${n > 1 ? 's' : ''}`}>{'★'.repeat(n)}<i>{'★'.repeat(5 - n)}</i></span>
}

function DiskGauge({ title, icon, disk, segments, note }) {
  if (!disk || disk.error || !disk.total) {
    return (
      <div className="st-disk off">
        <div className="st-disk-head"><span className="st-disk-icon">{icon}</span><b>{title}</b></div>
        <p className="st-muted">{disk?.error ? 'Disque inaccessible' : 'Non configuré ou non branché'}</p>
      </div>
    )
  }
  const used = disk.total - disk.free
  const usedPct = (used / disk.total) * 100
  let acc = 0
  return (
    <div className="st-disk">
      <div className="st-disk-head">
        <span className="st-disk-icon">{icon}</span>
        <div>
          <b>{title}</b>
          <span className="st-muted">{disk.root} · {formatBytes(disk.total)}</span>
        </div>
        <span className={`st-disk-free ${usedPct > 90 ? 'danger' : usedPct > 75 ? 'warn' : ''}`}><b>{formatBytes(disk.free)}</b> libres</span>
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

function JobBanner({ job }) {
  if (!job) return null
  const pct = job.bytesTotal ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : (job.total ? (job.done / job.total) * 100 : 0)
  return (
    <div className="st-job">
      <div className="st-job-head">
        <span className="st-job-spinner" />
        <b>{job.kind === 'export' ? '📤 Export en cours' : '📥 Réintégration en cours'}</b>
        <span className="st-muted">{job.done}/{job.total} · {formatBytes(job.bytesDone)} / {formatBytes(job.bytesTotal)}</span>
      </div>
      <div className="st-job-bar"><span style={{ width: `${pct}%` }} /></div>
      {job.current && <span className="st-muted st-ellipsis">{job.current}</span>}
    </div>
  )
}

/**
 * Espace disque : occupation des disques, répartition de la bibliothèque, vidéos peu regardées à
 * exporter sur un autre disque, vidéos exportées et réintégration.
 */
export default function StorageSection() {
  const [overview, setOverview] = useState(null)
  const [videos, setVideos] = useState(null)
  const [sizes, setSizes] = useState({})
  const [exported, setExported] = useState([])
  const [criteria, setCriteria] = useState(loadCriteria)
  const [selected, setSelected] = useState(() => new Set())
  const [exportedSel, setExportedSel] = useState(() => new Set())
  const [job, setJob] = useState(null)
  const [showSettings, setShowSettings] = useState(false)
  const [dirs, setDirs] = useState({ exportDir: '', returnDir: '' })
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(40)
  const pollRef = useRef(null)
  const jobRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const [ov, vids, sz, ex] = await Promise.all([
        api.get('/storage/overview'),
        api.get('/videos'),
        api.get('/storage/sizes'),
        api.get('/storage/exported'),
      ])
      setOverview(ov)
      setVideos(Array.isArray(vids) ? vids : [])
      setSizes(sz || {})
      setExported(Array.isArray(ex) ? ex : [])
      setDirs({ exportDir: ov.settings?.exportDir || '', returnDir: ov.settings?.returnDir || '' })
      if (!ov.settings?.exportDir) setShowSettings(true)
    } catch (e) {
      setError(e.message || 'Chargement impossible')
    }
  }, [])

  const poll = useCallback(async () => {
    clearTimeout(pollRef.current)
    let j = null
    try { j = await api.get('/storage/job') } catch { j = null }
    if (j && typeof j === 'object' && !j.finished) {
      jobRef.current = j
      setJob(j)
      pollRef.current = setTimeout(poll, 700)
      return
    }
    const prev = jobRef.current
    jobRef.current = null
    setJob(null)
    if (prev && j && j.finished) {
      const what = j.kind === 'export' ? 'exportée' : 'réintégrée'
      if (j.ok) toast.success(`${j.ok} vidéo${j.ok > 1 ? 's' : ''} ${what}${j.ok > 1 ? 's' : ''}`, { icon: j.kind === 'export' ? '📤' : '📥' })
      if (j.errors?.length) toast.error(`${j.errors.length} échec${j.errors.length > 1 ? 's' : ''}`, { detail: j.errors.join('\n') })
      window.dispatchEvent(new Event('ar44:videos-changed'))
      setSelected(new Set())
      setExportedSel(new Set())
      load()
    }
  }, [load])

  useEffect(() => { load(); poll(); return () => clearTimeout(pollRef.current) }, [load, poll])
  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify(criteria)) }, [criteria])
  useEffect(() => { setLimit(40) }, [criteria])

  const setC = (patch) => setCriteria((c) => ({ ...c, ...patch }))

  // ---------- Vidéos peu regardées : candidates à l'export ----------
  const candidates = useMemo(() => {
    if (!videos) return []
    const list = videos.filter((v) => {
      if (v.exported) return false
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
  }, [videos, sizes, criteria])

  const candidatesBytes = candidates.reduce((a, v) => a + (sizes[v.id] || 0), 0)
  const selectedBytes = [...selected].reduce((a, id) => a + (sizes[id] || 0), 0)
  const allSelected = candidates.length > 0 && candidates.every((v) => selected.has(v.id))

  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(candidates.map((v) => v.id)))

  // ---------- Actions ----------
  const saveDirs = async () => {
    try {
      const s = await api.post('/storage/settings', dirs)
      setDirs({ exportDir: s.exportDir || '', returnDir: s.returnDir || '' })
      toast.success('Dossiers enregistrés', { icon: '📁' })
      setShowSettings(false)
      load()
    } catch (e) {
      toast.error(e.message || 'Dossier invalide')
    }
  }

  const startJob = async (path, body) => {
    try {
      const j = await api.post(path, body)
      jobRef.current = j
      setJob(j)
      setTimeout(poll, 500)
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
  }

  const exportSelected = () => startJob('/storage/export', { ids: [...selected] })
  const reintegrateFromReturn = () => startJob('/storage/reintegrate', { ids: [] })
  const reintegrate = (ids) => startJob('/storage/reintegrate', { ids })

  if (error && !overview) return <div className="status">{error}</div>
  if (!overview) return <div className="st-loading"><span className="st-job-spinner" /> Analyse du disque…</div>

  const vd = overview.videosDisk
  const exportDisk = overview.exportDisk
  const exportFree = exportDisk?.free ?? null
  const notEnough = exportFree != null && selectedBytes > exportFree && exportDisk?.root !== vd?.root
  const returnCount = exported.filter((e) => e.location === 'return' || e.location === 'library').length
  const reachable = exported.filter((e) => e.location !== 'missing')
  const maxCreator = Math.max(1, ...overview.topCreators.map((c) => c.bytes))
  const busy = !!job

  return (
    <div className="st-root">
      <JobBanner job={job} />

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
          note={selectedBytes > 0 && vd?.total ? <p className="st-gain">Après export de la sélection : <b>{formatBytes(vd.free + selectedBytes)}</b> libres (+{formatBytes(selectedBytes)})</p> : null}
        />
        <DiskGauge
          title="Disque d’export"
          icon="💽"
          disk={exportDisk}
          segments={[{ key: 'exp', label: 'Vidéos exportées', bytes: overview.exported.bytes, cls: 'exp' }]}
          note={selectedBytes > 0 && exportFree != null ? <p className={`st-gain ${notEnough ? 'danger' : ''}`}>{notEnough ? `⚠ Pas assez de place pour la sélection (${formatBytes(selectedBytes)})` : `La sélection y prendra ${formatBytes(selectedBytes)}`}</p> : null}
        />
      </div>

      <div className="st-tiles">
        <div className="st-tile"><span>🎬</span><b>{formatBytes(overview.library.bytes)}</b><small>{overview.library.count} vidéos sur le disque</small></div>
        <div className="st-tile"><span>❤</span><b>{formatBytes(overview.favorites.bytes)}</b><small>{overview.favorites.count} favorites</small></div>
        <div className="st-tile"><span>📦</span><b>{formatBytes(overview.archived.bytes)}</b><small>{overview.archived.count} archivées</small></div>
        <div className="st-tile accent"><span>💤</span><b>{formatBytes(candidatesBytes)}</b><small>{candidates.length} peu regardées</small></div>
        <div className="st-tile"><span>📤</span><b>{formatBytes(overview.exported.bytes)}</b><small>{overview.exported.count} exportées (ailleurs)</small></div>
        <div className="st-tile" title={overview.trash.path}><span>🗑</span><b>{formatBytes(overview.trash.bytes)}</b><small>{overview.trash.count} fichiers dans a_supprimer</small></div>
        <div className="st-tile"><span>🖼</span><b>{formatBytes(overview.thumbnails.bytes)}</b><small>miniatures et aperçus</small></div>
        {overview.orphans.count > 0 && <div className="st-tile warn" title="Fichiers présents dans le dossier des vidéos mais inconnus de l'application"><span>❔</span><b>{formatBytes(overview.orphans.bytes)}</b><small>{overview.orphans.count} fichiers non importés</small></div>}
        {overview.missing.count > 0 && <div className="st-tile warn"><span>⚠</span><b>{overview.missing.count}</b><small>vidéos sans fichier</small></div>}
      </div>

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

      {/* ---------- Candidates à l'export ---------- */}
      <div className="st-card">
        <div className="st-card-title">
          💤 Peu regardées · à exporter
          <span className="st-count">{candidates.length} vidéos · {formatBytes(candidatesBytes)}</span>
          <button type="button" className="st-link" onClick={() => setShowSettings((s) => !s)}>📁 Dossiers</button>
        </div>
        <p className="st-muted" style={{ margin: '0 0 10px' }}>Les vidéos que tu gardes mais regardes peu et qui sont mal notées. Exporte-les sur l’autre disque : leur fiche reste dans l’application avec un badge « Exportée ».</p>

        {showSettings && (
          <div className="st-settings">
            <label>
              <span>💽 Dossier d’export <small>(sur l’autre disque dur)</small></span>
              <input value={dirs.exportDir} onChange={(e) => setDirs((d) => ({ ...d, exportDir: e.target.value }))} placeholder="ex. E:\Ar44_export" />
            </label>
            <label>
              <span>📥 Dossier de retour <small>(dépose ici les vidéos à réintégrer)</small></span>
              <input value={dirs.returnDir} onChange={(e) => setDirs((d) => ({ ...d, returnDir: e.target.value }))} placeholder={overview.settings?.defaultReturnDir} />
            </label>
            <div className="st-settings-actions">
              <span className="st-muted">Vidéos : {overview.settings?.videosDir}</span>
              <button type="button" className="btn st-btn" onClick={saveDirs}>Enregistrer</button>
            </div>
          </div>
        )}

        <div className="st-criteria">
          <div>
            <span className="st-label">Vues max</span>
            <div className="st-chips">
              {[0, 1, 2, 3, 5].map((n) => <button key={n} type="button" className={`st-chip ${criteria.maxViews === n ? 'active' : ''}`} onClick={() => setC({ maxViews: n })}>{n === 0 ? 'Jamais vues' : `≤ ${n}`}</button>)}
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

        <div className={`st-footer ${selected.size ? 'show' : ''}`}>
          <span><b>{selected.size}</b> sélectionnée{selected.size > 1 ? 's' : ''} · <b>{formatBytes(selectedBytes)}</b> libérés</span>
          <button type="button" className="btn-secondary st-btn" onClick={() => setSelected(new Set())}>Désélectionner</button>
          <button
            type="button"
            className="btn st-btn"
            disabled={busy || !selected.size || !overview.settings?.exportDir || notEnough}
            title={!overview.settings?.exportDir ? 'Choisis d’abord le dossier d’export' : undefined}
            onClick={exportSelected}
          >📤 Exporter vers l’autre disque</button>
        </div>
      </div>

      {/* ---------- Exportées ---------- */}
      <div className="st-card">
        <div className="st-card-title">
          📤 Vidéos exportées
          <span className="st-count">{exported.length} · {formatBytes(overview.exported.bytes)}</span>
        </div>
        <div className="st-return">
          <div>
            <b>📥 Réintégrer</b>
            <p className="st-muted">Copie les fichiers exportés dans <code>{overview.settings?.returnDir}</code>, puis clique ici : l’application les reconnaît et les remet dans la bibliothèque.</p>
          </div>
          <button type="button" className="btn st-btn" disabled={busy || !returnCount} onClick={reintegrateFromReturn}>
            {returnCount ? `Réintégrer ${returnCount} vidéo${returnCount > 1 ? 's' : ''} du dossier` : 'Rien dans le dossier de retour'}
          </button>
        </div>
        {exported.length === 0 ? (
          <div className="st-empty">Aucune vidéo exportée pour l’instant.</div>
        ) : (
          <>
            <div className="st-list compact">
              {exported.map((e) => {
                const loc = LOCATION[e.location] || LOCATION.missing
                return (
                  <label key={e.id} className={`st-row ${exportedSel.has(e.id) ? 'selected' : ''}`}>
                    <input type="checkbox" disabled={e.location === 'missing'} checked={exportedSel.has(e.id)} onChange={() => setExportedSel((s) => { const n = new Set(s); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n })} />
                    <img src={thumbnailUrl(e.id)} alt="" loading="lazy" />
                    <span className="st-row-main">
                      <span className="st-ellipsis" title={e.title}>{e.title}</span>
                      <span className="st-row-meta">
                        <span>exportée le {e.exportedAt ? new Date(e.exportedAt).toLocaleDateString('fr-FR') : '?'}</span>
                        <span className="st-ellipsis" title={e.exportedTo}>{e.exportedTo}</span>
                      </span>
                    </span>
                    <span className={`st-loc ${loc.cls}`} title={loc.label}>{loc.icon} {loc.label}</span>
                    <b className="st-size">{formatBytes(e.size)}</b>
                    <button type="button" className="st-row-btn" disabled={busy || e.location === 'missing'} onClick={(ev) => { ev.preventDefault(); reintegrate([e.id]) }} title="Remettre cette vidéo dans la bibliothèque">📥</button>
                  </label>
                )
              })}
            </div>
            <div className="st-list-actions">
              <span className="st-muted">{reachable.length} fichier{reachable.length > 1 ? 's' : ''} accessible{reachable.length > 1 ? 's' : ''} maintenant</span>
              <button type="button" className="btn-secondary st-btn" disabled={busy || !exportedSel.size} onClick={() => reintegrate([...exportedSel])}>📥 Réintégrer la sélection ({exportedSel.size})</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
