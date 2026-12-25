import { useEffect, useMemo, useState } from 'react'
import { thumbnailUrl } from '../api/client'
import ConfirmModal from './ConfirmModal'
import { formatBytes } from './StorageSection'

// Réunit les vidéos du cloud et celles de l'autre disque : { id, title, size, date, local, cloud, outdated, disk }
// (disk : 'export' | 'return' | 'library' | 'missing', ou null si jamais mise sur l'autre disque).
function mergeLists(cloudVideos, exported) {
  const byId = new Map(cloudVideos.map((v) => [v.id, { id: v.id, title: v.title, size: v.size, date: v.sentAt, local: v.local, cloud: true, outdated: v.outdated, disk: null }]))
  exported.forEach((e) => {
    const known = byId.get(e.id)
    const disk = e.location === 'cloud' ? 'missing' : e.location
    byId.set(e.id, known ? { ...known, disk } : { id: e.id, title: e.title, size: e.size, date: e.exportedAt, local: false, cloud: false, disk })
  })
  return [...byId.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

const FILTERS = [
  { key: 'all', label: 'Toutes', test: () => true },
  { key: 'cloud', label: '☁ Cloud seulement', test: (v) => v.cloud && !v.local && !v.disk },
  { key: 'both', label: '🖥 PC + cloud', test: (v) => v.cloud && v.local },
  { key: 'disk', label: '💽 Autre disque', test: (v) => !!v.disk },
]

const diskReachable = (v) => !!v.disk && v.disk !== 'missing'
const canRecover = (v) => !v.local && (v.cloud || diskReachable(v))
const canRemove = (v) => v.cloud && (v.local || diskReachable(v)) // jamais la seule copie

function place(v) {
  if (v.local) return { cls: 'ok', text: '🖥 PC + ☁ cloud' }
  if (v.cloud && v.disk) return { cls: 'cloud', text: '☁ cloud + 💽 disque' }
  if (v.cloud) return { cls: 'cloud', text: '☁ Cloud seulement' }
  if (v.disk === 'missing') return { cls: 'off', text: '⏏ Disque non branché' }
  return { cls: 'ok', text: v.disk === 'return' ? '📥 Dossier de retour' : v.disk === 'library' ? '✔ Déjà sur le PC' : '💽 Autre disque' }
}

/** Toutes les vidéos exportées, dans le cloud ou sur l'autre disque : récupérer, expédier, supprimer du cloud. */
export default function ExportedVideos({ cloudVideos, exported, returnDir, busy, cloudReady, onRecover, onRecoverFolder, onShip, onRemove }) {
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState(() => new Set())
  const [toRemove, setToRemove] = useState(null) // ids à confirmer

  const list = useMemo(() => mergeLists(cloudVideos, exported), [cloudVideos, exported])
  // La liste se recharge après chaque envoi : on garde la sélection des vidéos encore là.
  useEffect(() => { setSelected((s) => new Set(list.filter((v) => s.has(v.id)).map((v) => v.id))) }, [list])

  const shown = list.filter(FILTERS.find((f) => f.key === filter).test)
  const picked = shown.filter((v) => selected.has(v.id))
  const recoverable = picked.filter(canRecover)
  const removable = picked.filter(canRemove)
  const allSelected = shown.length > 0 && picked.length === shown.length
  const inReturnFolder = exported.filter((e) => e.location === 'return' || e.location === 'library').length
  // Sans Google Drive connecté, seules les vidéos de l'autre disque peuvent revenir.
  const recoverOff = (v) => busy || !canRecover(v) || (!cloudReady && !diskReachable(v))
  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const act = (e, fn) => { e.preventDefault(); fn() }

  return (
    <div className="st-card">
      <div className="st-card-title">
        📤 Vidéos exportées
        <span className="st-count">{list.length} · {formatBytes(list.reduce((a, v) => a + (v.size || 0), 0))}</span>
      </div>

      {list.length === 0 ? <div className="st-empty">Aucune vidéo dans le cloud ou sur l’autre disque pour l’instant.</div> : (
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
            {shown.map((v) => {
              const p = place(v)
              return (
                <label key={v.id} className={`st-row ${selected.has(v.id) ? 'selected' : ''}`}>
                  <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                  <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
                  <span className="st-row-main">
                    <span className="st-ellipsis" title={v.title}>{v.title}</span>
                    <span className="st-row-meta">
                      <span>envoyée le {v.date ? new Date(v.date).toLocaleDateString('fr-FR') : '?'}</span>
                      {v.outdated && <span title="La vidéo a été modifiée sur le PC depuis l’envoi : copie-la à nouveau">⚠ ancienne version</span>}
                    </span>
                  </span>
                  <span className={`st-loc ${p.cls}`}>{p.text}</span>
                  <b className="st-size">{formatBytes(v.size)}</b>
                  <span className="cl-row-actions">
                    {v.local
                      ? <button type="button" className="st-row-btn" disabled={!cloudReady} title="Expédier : supprimer du PC, garder dans le cloud" onClick={(e) => act(e, () => onShip([v.id]))}>🚀</button>
                      : <button type="button" className="st-row-btn" disabled={recoverOff(v)} title={v.cloud ? 'Récupérer sur le PC (la copie du cloud est gardée)' : 'Remettre sur le PC'} onClick={(e) => act(e, () => onRecover([v.id]))}>📥</button>}
                    <button type="button" className="st-row-btn" disabled={busy || !cloudReady || !canRemove(v)} title={!v.cloud ? 'Pas dans le cloud' : canRemove(v) ? 'Supprimer du cloud' : 'Elle n’existe que dans le cloud : récupère-la d’abord'} onClick={(e) => act(e, () => setToRemove([v.id]))}>🗑️</button>
                  </span>
                </label>
              )
            })}
          </div>
          <div className="st-list-actions">
            <span className="st-muted">{picked.length} sélectionnée{picked.length > 1 ? 's' : ''}</span>
            <span className="cl-row-actions">
              <button type="button" className="btn-secondary st-btn" disabled={!recoverable.length || recoverable.some(recoverOff)} onClick={() => onRecover(recoverable.map((v) => v.id))}>📥 Récupérer ({recoverable.length})</button>
              <button type="button" className="btn-secondary st-btn" disabled={busy || !cloudReady || !removable.length} title="Seules les vidéos qui existent ailleurs peuvent être supprimées du cloud" onClick={() => setToRemove(removable.map((v) => v.id))}>🗑️ Supprimer du cloud ({removable.length})</button>
            </span>
          </div>
        </>
      )}

      {exported.length > 0 && (
        <div className="st-return" style={{ margin: '12px 0 0' }}>
          <div>
            <b>💽 Autre disque</b>
            <p className="st-muted">Disque non branché ? Copie ses fichiers dans <code>{returnDir}</code>, puis clique ici pour les remettre dans la bibliothèque.</p>
          </div>
          <button type="button" className="btn st-btn" disabled={busy || !inReturnFolder} onClick={onRecoverFolder}>
            {inReturnFolder ? `Réintégrer ${inReturnFolder} vidéo${inReturnFolder > 1 ? 's' : ''} du dossier` : 'Rien dans le dossier de retour'}
          </button>
        </div>
      )}

      <ConfirmModal
        open={!!toRemove}
        title="Supprimer du cloud"
        confirmLabel="Supprimer du cloud"
        text={toRemove ? `Supprimer ${toRemove.length > 1 ? `${toRemove.length} vidéos` : 'cette vidéo'} de Google Drive ? L’autre exemplaire (PC ou disque) est gardé, mais sans copie de secours.` : ''}
        onConfirm={() => { onRemove(toRemove); setToRemove(null) }}
        onCancel={() => setToRemove(null)}
      />
    </div>
  )
}
