import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, thumbnailUrl } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { formatDuration, levelToFilledStars } from '../utils'
import { toast } from '../toast'
import { queueDelayText, sendCloudQueueNow, sendToCloudQueue, startStorageJob, useStorageJob } from '../storageJob'
import CloudQueue from './CloudQueue'
import CloudTarget, { useTarget } from './CloudTarget'
import { ExportSelectionDialog } from './ExportDialog'
import ConfirmModal from './ConfirmModal'
import { CloudGauge, DiskGauge, JobBanner, Stars, daysSince, formatBytes, lastSeenLabel } from './StorageSection'

const GB = 1024 ** 3
const GOALS = [5, 10, 20]
const PAGE = 60
const NONE = new Set()

const VIEWS = {
  pc: { icon: '💻', label: 'Sur le PC', places: [
    { key: 'all', label: 'Toutes', test: () => true },
    { key: 'both', label: '☁ Déjà dans un cloud', test: (v) => v.cloud },
    { key: 'only', label: '🔒 PC seulement', test: (v) => !v.cloud },
  ] },
  cloud: { icon: '☁️', label: 'Dans le cloud' },
}

// Colonnes triables. Le premier clic donne le sens le plus utile pour faire de la place.
const COLUMNS = [
  { key: 'title', label: 'Vidéo', dir: 1, value: (v) => (v.title || '').toLowerCase() },
  { key: 'views', label: 'Vues', dir: 1, value: (v) => v.viewCount ?? 0 },
  { key: 'seen', label: 'Dernière vue', dir: -1, value: (v) => daysSince(v.lastWatchedAt) ?? 1e9 },
  { key: 'stars', label: 'Étoiles', dir: 1, value: (v) => levelToFilledStars(v.sourceIndex) },
  { key: 'size', label: 'Taille', dir: -1, value: (v) => v.size },
  { key: 'place', label: 'Où', dir: 1, value: (v) => (v.cloud ? v.account : 0) },
]

const normalize = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const plural = (n, one = 'vidéo') => `${n} ${one}${n > 1 ? 's' : ''}`
const sum = (list) => list.reduce((a, v) => a + v.size, 0)

/** Place libre dans chaque compte, file d'attente déduite, remplie comme le fait le serveur (le moins chargé d'abord). */
function driveRoom(accounts, pendingBytes) {
  const room = accounts.map((a) => ({ used: a.used, limit: a.limit > 0 ? a.limit : Infinity }))
  const put = (bytes) => {
    const fits = room.filter((r) => r.limit - r.used >= bytes).sort((a, b) => a.used / a.limit - b.used / b.limit)[0]
    if (fits) fits.used += bytes
    return !!fits
  }
  // La répartition de la file n'est pas connue : on la compte sur les comptes les plus libres.
  for (let left = pendingBytes; left > 0;) {
    const r = room.sort((a, b) => (b.limit - b.used) - (a.limit - a.used))[0]
    const free = r ? r.limit - r.used : 0
    if (free <= 0) break
    const part = Math.min(left, free)
    r.used += part
    left -= part
  }
  return put
}

const KIND = { google: 'Google Drive', s3: 'S3' }

export default function SpaceSection() {
  const [data, setData] = useState(null) // { overview, videos }
  const [cloud, setCloud] = useState(null)
  const [error, setError] = useState('')
  const [view, setView] = useState('pc')
  const [place, setPlace] = useState('all') // clé de VIEWS.pc.places, ou numéro du compte
  const [skipFavorites, setSkipFavorites] = useState(true)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState({ key: 'views', dir: 1 })
  const [selected, setSelected] = useState(NONE)
  const [limit, setLimit] = useState(PAGE)
  const [goal, setGoal] = useState(10)
  const [toFree, setToFree] = useState(null) // vidéos à confirmer
  const { job, finishedCount, queue, sentCount } = useStorageJob()
  const { openPlayer, addToQueue } = usePlayer()

  const load = useCallback(async () => {
    try {
      const [overview, videos, sizes, inCloud] = await Promise.all([
        api.get('/storage/overview'), api.get('/videos'), api.get('/storage/sizes'), api.get('/cloud/videos'),
      ])
      const copies = new Map(inCloud.map((v) => [v.id, v]))
      setData({ overview, videos: videos.map((v) => ({ ...v, size: sizes[v.id] ?? copies.get(v.id)?.size ?? 0, onPc: !v.exported && sizes[v.id] != null, account: copies.get(v.id)?.account })) })
      setError('')
    } catch (e) {
      setError(e.message || 'Chargement impossible')
    }
    api.get('/cloud/status').then(setCloud).catch(() => {})
  }, [])
  useEffect(() => { load() }, [load, finishedCount, sentCount])
  useEffect(() => { setLimit(PAGE) }, [view, place, search, sort, skipFavorites])

  const queuedKey = (queue?.items || []).map((v) => v.id).join()
  const queued = useMemo(() => new Set(queuedKey.split(',').map(Number)), [queuedKey])
  const [changing, setChanging] = useState(null) // vidéos du cloud dont on choisit une autre place
  const accounts = (cloud?.accounts || []).filter((a) => a.connected && !a.error)
  const cloudReady = !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && accounts.length > 0
  const [dest, setDest] = useState(null) // cloud des vidéos qui n'en ont pas encore, voir CloudTarget
  const target = useTarget(cloud?.accounts, dest)
  const pending = (queue?.items || []).filter((v) => v.status !== 'error' && (v.to === 's3') === target.s3).reduce((a, v) => a + v.size, 0)
  const accountLabel = (slot) => cloud?.accounts.find((a) => a.slot === slot)?.label || `Compte ${slot}`

  // Sur le PC, prêtes à partir. Les temporaires s'en vont déjà toutes seules.
  const onPc = useMemo(() => (data?.videos || []).filter((v) => v.onPc && !v.temporary && !queued.has(v.id) && !(skipFavorites && v.favorite)), [data, queued, skipFavorites])
  const away = useMemo(() => (data?.videos || []).filter((v) => v.exported && v.cloud), [data])
  const ready = onPc.filter((v) => v.cloud) // copie à jour dans le cloud : rien à envoyer

  const base = view === 'pc' ? onPc : away
  const places = view === 'pc' ? VIEWS.pc.places
    : [{ key: 'all', label: 'Tous les comptes', test: () => true }, ...(cloud?.accounts || []).map((a) => ({ key: a.slot, label: `${a.kind === 's3' ? '📡' : '☁'} ${a.label}`, test: (v) => v.account === a.slot }))]
  const test = (places.find((p) => p.key === place) || places[0]).test
  const words = normalize(search).split(/\s+/).filter(Boolean)
  const column = COLUMNS.find((c) => c.key === sort.key)
  const rows = base
    .filter((v) => test(v) && (!words.length || words.every((w) => normalize([v.title, ...(v.creators || []), ...(v.tags || [])].join(' ')).includes(w))))
    .sort((a, b) => {
      const x = column.value(a), y = column.value(b)
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || (a.viewCount ?? 0) - (b.viewCount ?? 0) || b.size - a.size
    })
  const picked = rows.filter((v) => selected.has(v.id))
  const allPicked = rows.length > 0 && picked.length === rows.length

  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const show = (next) => { setView(next); setPlace('all'); setSelected(NONE) }
  const sortBy = (c) => setSort((s) => ({ key: c.key, dir: s.key === c.key ? -s.dir : c.dir }))

  // Coche les vidéos dans l'ordre du tableau jusqu'à l'objectif, en sautant celles qui ne tiennent dans aucun compte.
  const pickGoal = () => {
    const put = driveRoom(target.accounts, pending)
    const ids = new Set()
    let bytes = 0
    for (const v of rows) {
      if (bytes >= goal * GB) break
      if (!v.cloud && !put(v.size * 1.001)) continue
      ids.add(v.id)
      bytes += v.size
    }
    setSelected(ids)
    if (bytes < goal * GB) toast.info(`${formatBytes(bytes)} au maximum avec cette liste`, { icon: '⚖️', detail: `${target.s3 ? 'Le S3 n’a' : 'Tes Drive n’ont'} pas la place pour le reste : choisis une autre destination, ou change les filtres.`, duration: 9000 })
  }

  const free = async (list) => {
    setToFree(null)
    const ids = list.map((v) => v.id)
    const now = list.filter((v) => v.cloud).map((v) => v.id)
    try {
      const later = ids.filter((id) => !now.includes(id))
      if (now.length) await sendToCloudQueue(now, false) // elles restent dans leur cloud
      if (later.length) await sendToCloudQueue(later, false, target.slot)
      if (now.length) await sendCloudQueueNow(now) // rien à envoyer : inutile d'attendre l'heure des envois
      setSelected((s) => new Set([...s].filter((id) => !ids.includes(id))))
      toast.success(`${plural(ids.length)} en route`, { icon: '🧹', detail: [now.length && `${now.length} déjà dans le cloud : retirée${now.length > 1 ? 's' : ''} du PC maintenant`, later.length > 0 && `${later.length} à envoyer vers ${target.name}. ${queueDelayText() || ''}`].filter(Boolean).join('\n') })
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
  }

  const recover = async (list) => {
    try {
      await startStorageJob('/storage/reintegrate', { ids: list.map((v) => v.id) })
      setSelected(NONE)
    } catch (e) {
      toast.error(e.message || 'Récupération impossible')
    }
  }

  if (error && !data) return <div className="status">{error}</div>
  if (!data) return <div className="st-loading"><span className="st-job-spinner" /> Analyse du disque…</div>

  const { overview } = data
  const canChange = cloudReady && accounts.some((a) => a.kind === 's3') && accounts.some((a) => a.kind !== 's3')
  const inDrive = picked.filter((v) => v.cloud && !v.streamable)
  const pickedNew = picked.filter((v) => !v.cloud)
  const put = driveRoom(target.accounts, pending)
  const tooBig = view === 'pc' && pickedNew.length > 0 && !pickedNew.map((v) => put(v.size * 1.001)).every(Boolean)
  const why = !cloudReady ? 'Connecte d’abord un compte cloud dans la page Stockage et cloud' : undefined
  const freeing = toFree ? toFree.filter((v) => !v.cloud).length : 0

  return (
    <div className="st-root">
      <JobBanner job={job} />
      <CloudQueue />

      <div className="st-disks">
        <DiskGauge
          title="Ce PC" icon="💻" disk={overview.videosDisk}
          segments={[{ key: 'lib', label: 'Vidéos', bytes: overview.library.bytes, cls: 'lib' }]}
          note={view === 'pc' && picked.length > 0 && overview.videosDisk?.total ? <p className="st-gain">Avec la sélection : <b>{formatBytes(overview.videosDisk.free + sum(picked))}</b> libres (+{formatBytes(sum(picked))})</p> : null}
        />
        {accounts.map((a) => <CloudGauge key={a.slot} account={a} title={`${KIND[a.kind]} · ${plural(a.videos)}`} />)}
      </div>

      {ready.length > 0 && (
        <div className="cl-bar sp-ready">
          <span className="cl-bar-icon">⚡</span>
          <div>
            <b>{formatBytes(sum(ready))} à libérer tout de suite</b>
            <span className="st-muted">{plural(ready.length)} du PC {ready.length > 1 ? 'ont' : 'a'} déjà une copie dans le cloud : rien à envoyer{skipFavorites && ' (favorites non comptées)'}</span>
          </div>
          <button type="button" className="btn-secondary st-btn" onClick={() => { show('pc'); setPlace('both') }}>Voir</button>
          <button type="button" className="btn st-btn" disabled={!cloudReady} title={why} onClick={() => setToFree(ready)}>🧹 Libérer</button>
        </div>
      )}

      <div className="st-card">
        <div className="sp-tools">
          <div className="st-chips" role="group" aria-label="Emplacement">
            {Object.entries(VIEWS).map(([key, v]) => (
              <button key={key} type="button" className={`st-chip sp-view ${view === key ? 'active' : ''}`} aria-pressed={view === key} onClick={() => show(key)}>
                {v.icon} {v.label} ({(key === 'pc' ? onPc : away).length})
              </button>
            ))}
          </div>
          <input type="search" className="host-input sp-search" placeholder="🔍 Titre, créateur ou tag…" aria-label="Rechercher dans le tableau" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>

        <div className="sp-tools">
          <div className="st-chips">
            {places.map((p) => <button key={p.key} type="button" className={`st-chip ${place === p.key ? 'active' : ''}`} aria-pressed={place === p.key} onClick={() => setPlace(p.key)}>{p.label} ({base.filter(p.test).length})</button>)}
            {view === 'pc' && <button type="button" className={`st-chip ${skipFavorites ? 'active' : ''}`} aria-pressed={skipFavorites} title="Les favorites restent sur le PC et ne sont pas listées" onClick={() => setSkipFavorites(!skipFavorites)}>❤ Garder les favorites</button>}
          </div>
          {view === 'pc' && (
            <div className="st-chips sp-goal">
              <span className="st-muted">Objectif</span>
              {GOALS.map((n) => <button key={n} type="button" className={`st-chip ${goal === n ? 'active' : ''}`} aria-pressed={goal === n} onClick={() => setGoal(n)}>{n} Go</button>)}
              <label className="st-num"><input type="number" min="1" max="999" aria-label="Objectif en Go" value={goal || ''} onChange={(e) => setGoal(Math.max(0, Math.min(999, parseInt(e.target.value, 10) || 0)))} />Go</label>
              <button type="button" className="btn-secondary st-btn" disabled={!goal || !cloudReady} title={why || 'Coche les premières vidéos du tableau jusqu’à cet objectif'} onClick={pickGoal}>Choisir pour moi</button>
            </div>
          )}
        </div>

        {view === 'pc' && <CloudTarget accounts={cloud?.accounts} target={target} label="Envoyer celles sans cloud vers" onChange={setDest} />}

        {rows.length === 0 ? <div className="st-empty">Aucune vidéo ici.</div> : (
          <div className="sp-scroll">
            <table className="sp-table">
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Tout sélectionner" checked={allPicked} onChange={() => setSelected(allPicked ? NONE : new Set(rows.map((v) => v.id)))} /></th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className={`sp-${c.key}`} aria-sort={sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                      <button type="button" className={sort.key === c.key ? 'active' : ''} onClick={() => sortBy(c)}>{c.label}{sort.key === c.key && (sort.dir > 0 ? ' ↑' : ' ↓')}</button>
                    </th>
                  ))}
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((v) => (
                  <tr key={v.id} className={selected.has(v.id) ? 'selected' : ''} onClick={() => toggle(v.id)}>
                    <td><input type="checkbox" aria-label={`Sélectionner ${v.title}`} checked={selected.has(v.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(v.id)} /></td>
                    <td className="sp-title">
                      <span className="sp-video">
                        <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                        <span>
                          <b className="st-ellipsis" title={v.title}>{v.favorite && '❤ '}{v.title}</b>
                          <small className="st-ellipsis">{[formatDuration(v.durationMs), v.creators?.join(', '), v.archived && '📦 archivée'].filter(Boolean).join(' · ')}</small>
                        </span>
                      </span>
                    </td>
                    <td className="sp-views">{v.viewCount ?? 0}</td>
                    <td className="sp-seen">{lastSeenLabel(v.lastWatchedAt)}</td>
                    <td className="sp-stars"><Stars level={v.sourceIndex} /></td>
                    <td className="sp-size">{formatBytes(v.size)}</td>
                    <td className="sp-place"><span className={`st-loc ${v.cloud ? 'cloud' : 'off'}`} title={v.cloud ? accountLabel(v.account) : 'Aucune copie dans le cloud'}>{v.cloud ? `${view === 'pc' ? '💻 + ' : ''}${v.streamable ? '📡 S3' : `☁ Drive ${v.account}`}` : '💻 PC seulement'}</span></td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <span className="cl-row-actions">
                        <button type="button" className="st-row-btn" title={view === 'pc' || v.streamable ? 'Regarder' : 'Regarder : téléchargée puis retirée du PC à la fermeture du lecteur'} onClick={() => openPlayer([v], 0)}>▶</button>
                        <button type="button" className="st-row-btn" title="Ajouter à la liste de lecture actuelle" onClick={() => addToQueue(v)}>➕</button>
                        {view === 'pc'
                          ? <button type="button" className="st-row-btn" disabled={!cloudReady} title={why || (v.cloud ? 'Retirer du PC (elle reste dans le cloud)' : `Envoyer vers ${target.name} puis retirer du PC`)} onClick={() => setToFree([v])}>🧹</button>
                          : <>
                            {canChange && <button type="button" className="st-row-btn" title={v.streamable ? 'Passer sur un Drive' : 'Passer en streaming (S3), avec ou sans copie sur le PC'} onClick={() => setChanging([v])}>{v.streamable ? '☁' : '📡'}</button>}
                            <button type="button" className="st-row-btn" disabled={!cloudReady || !!job} title="Remettre sur le PC pour de bon" onClick={() => recover([v])}>📥</button>
                          </>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > limit && <button type="button" className="st-more" onClick={() => setLimit((l) => l + PAGE)}>+ Afficher plus ({rows.length - limit} de plus)</button>}

        {picked.length > 0 && (
          <div className="st-footer show">
            <span><b>{picked.length}</b> sélectionnée{picked.length > 1 ? 's' : ''} · <b>{formatBytes(sum(picked))}</b>{pickedNew.length > 0 && view === 'pc' && <span className={tooBig ? 'cl-error' : 'st-muted'}> · {tooBig ? `pas assez de place dans ${target.s3 ? 'le S3' : 'tes Drive'}` : `${formatBytes(sum(pickedNew))} à envoyer`}</span>}</span>
            <button type="button" className="btn-secondary st-btn" onClick={() => setSelected(NONE)}>Désélectionner</button>
            {view === 'pc'
              ? <button type="button" className="btn st-btn" disabled={!cloudReady || tooBig} title={why} onClick={() => setToFree(picked)}>🧹 Libérer</button>
              : <>
                {canChange && <button type="button" className="btn st-btn" title="Tu choisis ensuite si elles restent aussi sur le PC" onClick={() => setChanging(inDrive.length ? inDrive : picked)}>{inDrive.length ? `📡 Passer en streaming (${inDrive.length})` : `☁ Passer sur Drive (${picked.length})`}</button>}
                <button type="button" className="btn-secondary st-btn" disabled={!cloudReady || !!job} title="Remettre sur le PC pour de bon" onClick={() => recover(picked)}>📥 Récupérer</button>
              </>}
          </div>
        )}
      </div>

      {changing && <ExportSelectionDialog videos={changing} onClose={() => setChanging(null)} onDone={() => { setChanging(null); setSelected(NONE) }} />}
      <ConfirmModal
        open={!!toFree}
        title="Libérer de la place sur le PC"
        confirmLabel="🧹 Libérer"
        text={toFree ? `${plural(toFree.length)} (${formatBytes(sum(toFree))}) ${toFree.length > 1 ? 'vont quitter' : 'va quitter'} le PC et ${toFree.length > 1 ? 'resteront' : 'restera'} seulement dans le cloud. ${freeing ? `${freeing} ${freeing > 1 ? 'seront d’abord envoyées' : 'sera d’abord envoyée'} vers ${target.name} et vérifiée${freeing > 1 ? 's' : ''}. ` : ''}Si tu perds le compte cloud ou la clé de chiffrement, elles seront perdues.` : ''}
        onConfirm={() => free(toFree)}
        onCancel={() => setToFree(null)}
      />
    </div>
  )
}
