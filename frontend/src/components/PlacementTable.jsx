import { useEffect, useMemo, useState } from 'react'
import { api, thumbnailUrl } from '../api/client'
import { usePlayer } from '../context/PlayerContext'
import { startStorageJob } from '../storageJob'
import { toast } from '../toast'
import { formatDuration } from '../utils'
import ConfirmModal from './ConfirmModal'
import { ExportSelectionDialog } from './ExportDialog'
import { go } from './FreeTier'
import { TIERS } from './PlacementTiers'
import { NoteBadge } from './VideoCard'
import { Stars } from './StorageBits'

const PAGE = 50
const NONE = new Set()
const CLOUD = { drive: '☁ Drive', s3: '📡 S3' }
const normalize = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const plural = (n) => `${n} vidéo${n > 1 ? 's' : ''}`
const whereIs = (v) => [v.pc && '💻 PC', v.onIpad && '📱 iPad', v.place && CLOUD[v.place]].filter(Boolean)

/** Toutes les vidéos par note : où elles sont, où elles devraient être, et les actions à la main. */
export default function PlacementTable({ plan, tier, cloudReady, busy, onChanged }) {
  const [library, setLibrary] = useState(null)
  const [search, setSearch] = useState('')
  const [onlyMisplaced, setOnlyMisplaced] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState(NONE)
  const [exporting, setExporting] = useState(null)
  const [removing, setRemoving] = useState(null)
  const { openPlayer } = usePlayer()

  useEffect(() => {
    api.get('/videos').then((list) => setLibrary(new Map(list.map((v) => [v.id, v])))).catch((e) => toast.error('Vidéos non chargées', { detail: e.message }))
  }, [plan])
  useEffect(() => { setLimit(PAGE); setSelected(NONE) }, [tier, search, onlyMisplaced])

  // La fiche complète (pour le lecteur et l'export) plus la place : cloud y est déjà un booléen.
  const all = useMemo(() => (library ? plan.videos.filter((p) => library.has(p.id))
    .map((p) => ({ ...library.get(p.id), rank: p.rank, size: p.size, tier: p.tier, placed: p.placed, pc: p.pc, onIpad: p.ipad, place: p.cloud })) : []), [plan, library])
  const words = normalize(search).split(/\s+/).filter(Boolean)
  const rows = all.filter((v) => (!tier || v.tier === tier) && (!onlyMisplaced || !v.placed)
    && words.every((w) => normalize([v.title, ...(v.creators || []), ...(v.tags || [])].join(' ')).includes(w)))
  const picked = rows.filter((v) => selected.has(v.id))
  const ids = picked.map((v) => v.id)
  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const run = async (path, body, message) => {
    try {
      if (message) {
        await api.post(path, body)
        toast.success(message, { icon: '📱' })
        onChanged()
      } else await startStorageJob(path, body)
      setSelected(NONE)
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
  }
  const toFetch = picked.filter((v) => !v.pc && v.place)
  const inCloud = picked.filter((v) => v.pc && v.place)
  const allOnIpad = picked.length > 0 && picked.every((v) => v.onIpad)

  return (
    <div className="st-card">
      <div className="sp-tools">
        <div className="st-card-title" style={{ margin: 0 }}>{tier ? `${TIERS[tier].icon} Prévues sur ${TIERS[tier].name}` : '🏅 Toutes les vidéos par note'}<span className="st-count">{plural(rows.length)} · {go(rows.reduce((a, v) => a + v.size, 0))}</span></div>
        <div className="st-chips">
          <button type="button" className={`st-chip ${onlyMisplaced ? 'active' : ''}`} aria-pressed={onlyMisplaced} onClick={() => setOnlyMisplaced(!onlyMisplaced)}>Pas encore à leur place</button>
          <input type="search" className="host-input sp-search" placeholder="🔍 Titre, créateur ou tag…" aria-label="Rechercher dans le tableau" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      {!library ? <div className="st-loading"><span className="st-job-spinner" /> Chargement…</div> : rows.length === 0 ? <div className="st-empty">Aucune vidéo ici.</div> : (
        <div className="sp-scroll">
          <table className="sp-table">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Tout sélectionner" checked={picked.length === rows.length} onChange={() => setSelected(picked.length === rows.length ? NONE : new Set(rows.map((v) => v.id)))} /></th>
                <th>#</th><th>Note</th><th className="sp-title">Vidéo</th><th className="sp-stars">Étoiles</th><th className="sp-views">Vues</th><th className="sp-size">Taille</th><th>Maintenant</th><th>Prévue</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((v) => (
                <tr key={v.id} className={selected.has(v.id) ? 'selected' : ''} onClick={() => toggle(v.id)}>
                  <td><input type="checkbox" aria-label={`Sélectionner ${v.title}`} checked={selected.has(v.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(v.id)} /></td>
                  <td className="st-muted">{v.rank}</td>
                  <td><NoteBadge note={v.note} /></td>
                  <td className="sp-title">
                    <span className="sp-video">
                      <button type="button" className="pl-play" title="Regarder" aria-label={`Regarder ${v.title}`} onClick={(e) => { e.stopPropagation(); openPlayer([v], 0) }}><img src={thumbnailUrl(v.id)} alt="" loading="lazy" /></button>
                      <span>
                        <b className="st-ellipsis" title={v.title}>{v.title}</b>
                        <small className="st-ellipsis">{[formatDuration(v.durationMs), v.creators?.join(', ')].filter(Boolean).join(' · ')}</small>
                      </span>
                    </span>
                  </td>
                  <td className="sp-stars"><Stars level={v.sourceIndex} /></td>
                  <td className="sp-views">{v.viewCount}</td>
                  <td className="sp-size">{Math.round(v.size / 1e6)} Mo</td>
                  <td>{whereIs(v).join(' + ')}</td>
                  <td><span className={`pl-goal ${v.placed ? 'ok' : ''}`}>{v.placed ? '✔' : '→'} {TIERS[v.tier].name}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > limit && <button type="button" className="st-more" onClick={() => setLimit((l) => l + PAGE * 2)}>+ Afficher plus ({rows.length - limit} de plus)</button>}

      {picked.length > 0 && (
        <div className="st-footer show floating">
          <span><b>{plural(picked.length)}</b> · <b>{go(picked.reduce((a, v) => a + v.size, 0))}</b></span>
          {toFetch.length > 0 && <button type="button" className="btn-secondary st-btn" disabled={!cloudReady || busy} title="Télécharger et garder sur le PC" onClick={() => run('/storage/reintegrate', { ids: toFetch.map((v) => v.id) })}>📥 Sur le PC ({toFetch.length})</button>}
          {picked.some((v) => v.pc || v.place) && <button type="button" className="btn-secondary st-btn" disabled={!cloudReady} title="Choisir le cloud, avec ou sans copie sur le PC" onClick={() => setExporting(picked.filter((v) => v.pc || v.place))}>☁ Exporter</button>}
          <button type="button" className="btn-secondary st-btn" title={allOnIpad ? 'Je les ai supprimées de l’iPad' : 'Je les ai déjà copiées sur l’iPad'} onClick={() => run('/placement/ipad', { ids, on: !allOnIpad }, allOnIpad ? 'Notées hors de l’iPad' : 'Notées sur l’iPad')}>📱 {allOnIpad ? 'Plus sur l’iPad' : 'Sur l’iPad'}</button>
          {inCloud.length > 0 && <button type="button" className="btn-secondary st-btn danger-button" disabled={!cloudReady || busy} onClick={() => setRemoving(inCloud)}>🗑 Retirer du cloud ({inCloud.length})</button>}
          <button type="button" className="btn-secondary st-btn" aria-label="Désélectionner" onClick={() => setSelected(NONE)}>✕</button>
        </div>
      )}

      {exporting && <ExportSelectionDialog videos={exporting} onClose={() => setExporting(null)} onDone={() => { setExporting(null); setSelected(NONE) }} />}
      <ConfirmModal
        open={!!removing}
        text={removing ? `Retirer du cloud ${plural(removing.length)} ? Le fichier du PC est vérifié avant, et il restera la seule copie dans l’application.` : ''}
        onConfirm={() => { run('/cloud/remove', { ids: removing.map((v) => v.id) }); setRemoving(null) }}
        onCancel={() => setRemoving(null)}
      />
    </div>
  )
}
