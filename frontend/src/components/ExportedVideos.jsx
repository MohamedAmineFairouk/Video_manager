import { useEffect, useMemo, useState } from 'react'
import { thumbnailUrl } from '../api/client'
import ConfirmModal from './ConfirmModal'
import { keepOnPc } from '../storageJob'
import { toast } from '../toast'
import { formatBytes } from './StorageSection'

const FILTERS = [
  { key: 'all', label: 'Toutes', test: () => true },
  { key: 'drive', label: '☁ Drive seulement', test: (v) => !v.s3 && !v.local },
  { key: 'drivePc', label: '☁ Drive + PC', test: (v) => !v.s3 && v.local },
  { key: 's3', label: '📡 S3 seulement', test: (v) => v.s3 && !v.local },
  { key: 's3Pc', label: '📡 S3 + PC', test: (v) => v.s3 && v.local },
  { key: 'temp', label: '⏳ Temporaires', test: (v) => v.temporary && v.local },
]

/** Toutes les vidéos du cloud, encore sur le PC ou non : récupérer, expédier, supprimer du cloud. */
export default function ExportedVideos({ cloudVideos, busy, cloudReady, accounts, onRecover, onShip, onChange, onRemove }) {
  const list = useMemo(() => cloudVideos.map((v) => ({ ...v, s3: accounts.find((a) => a.slot === v.account)?.kind === 's3' })), [cloudVideos, accounts])
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState(() => new Set())
  const [toRemove, setToRemove] = useState(null) // ids à confirmer

  // La liste se recharge après chaque envoi : on garde la sélection des vidéos encore là.
  useEffect(() => { setSelected((s) => new Set(list.filter((v) => s.has(v.id)).map((v) => v.id))) }, [list])

  const shown = list.filter(FILTERS.find((f) => f.key === filter).test)
  const picked = shown.filter((v) => selected.has(v.id))
  const inDrive = picked.filter((v) => !v.s3)
  const recoverable = picked.filter((v) => !v.local)
  const removable = picked.filter((v) => v.local) // jamais la seule copie
  const allSelected = shown.length > 0 && picked.length === shown.length
  const recoverOff = busy || !cloudReady
  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const manyAccounts = accounts.length > 1
  const usable = accounts.filter((a) => a.connected && !a.error)
  const canChange = cloudReady && usable.some((a) => a.kind === 's3') && usable.some((a) => a.kind !== 's3')
  const accountLabel = (slot) => accounts.find((a) => a.slot === slot)?.label || `Compte ${slot}`
  const keep = (v) => keepOnPc([v]).catch((e) => toast.error(e.message || 'Opération impossible'))
  const act = (e, fn) => { e.preventDefault(); fn() }

  return (
    <div className="st-card">
      <div className="st-card-title">
        ☁ Vidéos dans le cloud
        <span className="st-count">{list.length} · {formatBytes(list.reduce((a, v) => a + (v.size || 0), 0))}</span>
      </div>

      {list.length === 0 ? <div className="st-empty">Aucune vidéo dans le cloud pour l’instant.</div> : (
        <>
          <div className="st-chips" style={{ marginBottom: 10 }}>
            {FILTERS.map((f) => (
              <button key={f.key} type="button" className={`st-chip ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>{f.label} ({list.filter(f.test).length})</button>
            ))}
            <label className="st-check" style={{ marginLeft: 'auto' }}>
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(shown.map((v) => v.id)))} /> Tout sélectionner
            </label>
          </div>
          <div className="st-list compact">
            {shown.map((v) => (
              <label key={v.id} className={`st-row ${selected.has(v.id) ? 'selected' : ''}`}>
                <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                <span className="st-row-main">
                  <span className="st-ellipsis" title={v.title}>{v.title}</span>
                  <span className="st-row-meta">
                    <span>envoyée le {v.sentAt ? new Date(v.sentAt).toLocaleDateString('fr-FR') : '?'}</span>
                    {manyAccounts && <span className="st-ellipsis" title="Compte cloud">{v.s3 ? '📡' : '☁'} {accountLabel(v.account)}</span>}
                    {v.temporary && v.local && <span title="Téléchargée pour une playlist : elle quittera le PC quand la playlist sera supprimée">⏳ temporaire</span>}
                    {v.outdated && <span title="La vidéo a été modifiée sur le PC depuis l’envoi : copie-la à nouveau">⚠ ancienne version</span>}
                  </span>
                </span>
                <span className={`st-loc ${v.local ? 'ok' : 'cloud'}`}>{v.s3 ? '📡 S3' : '☁ Drive'}{v.local ? ' + 💻 PC' : ' seulement'}</span>
                <b className="st-size">{formatBytes(v.size)}</b>
                <span className="cl-row-actions">
                  {v.temporary && v.local && <button type="button" className="st-row-btn" title="Garder sur le PC, même après la suppression de la playlist" onClick={(e) => act(e, () => keep(v))}>📌</button>}
                  {v.local
                    ? <button type="button" className="st-row-btn" disabled={!cloudReady} title="Expédier : supprimer du PC, garder dans le cloud" onClick={(e) => act(e, () => onShip([v.id]))}>🚀</button>
                    : <button type="button" className="st-row-btn" disabled={recoverOff} title="Récupérer sur le PC (la copie du cloud est gardée)" onClick={(e) => act(e, () => onRecover([v.id]))}>📥</button>}
                  {canChange && <button type="button" className="st-row-btn" disabled={v.outdated} title={v.s3 ? 'Passer sur un Drive' : 'Passer en streaming (S3)'} onClick={(e) => act(e, () => onChange([v.id]))}>{v.s3 ? '☁' : '📡'}</button>}
                  <button type="button" className="st-row-btn" disabled={busy || !cloudReady || !v.local} title={v.local ? 'Supprimer du cloud' : 'Elle n’existe que dans le cloud : récupère-la d’abord'} onClick={(e) => act(e, () => setToRemove([v.id]))}>🗑️</button>
                </span>
              </label>
            ))}
          </div>
          <div className="st-list-actions">
            <span className="st-muted">{picked.length} sélectionnée{picked.length > 1 ? 's' : ''}</span>
            <span className="cl-row-actions">
              {canChange && <button type="button" className="btn-secondary st-btn" disabled={!picked.length} title="Les passer du Drive au S3 (streaming), ou l’inverse" onClick={() => onChange((inDrive.length ? inDrive : picked).map((v) => v.id))}>{inDrive.length || !picked.length ? `📡 Passer en streaming (${inDrive.length})` : `☁ Passer sur Drive (${picked.length})`}</button>}
              <button type="button" className="btn-secondary st-btn" disabled={recoverOff || !recoverable.length} onClick={() => onRecover(recoverable.map((v) => v.id))}>📥 Récupérer ({recoverable.length})</button>
              <button type="button" className="btn-secondary st-btn" disabled={busy || !cloudReady || !removable.length} title="Seules les vidéos aussi sur le PC peuvent être supprimées du cloud" onClick={() => setToRemove(removable.map((v) => v.id))}>🗑️ Supprimer du cloud ({removable.length})</button>
            </span>
          </div>
        </>
      )}

      <ConfirmModal
        open={!!toRemove}
        title="Supprimer du cloud"
        confirmLabel="Supprimer du cloud"
        text={toRemove ? `Supprimer ${toRemove.length > 1 ? `${toRemove.length} vidéos` : 'cette vidéo'} du cloud ? Le fichier du PC est gardé, mais sans copie de secours.` : ''}
        onConfirm={() => { onRemove(toRemove); setToRemove(null) }}
        onCancel={() => setToRemove(null)}
      />
    </div>
  )
}
