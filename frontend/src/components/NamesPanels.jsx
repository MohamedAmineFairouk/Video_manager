import { useEffect, useMemo, useState } from 'react'
import ConfirmModal from './ConfirmModal'
import { CountUp } from './Dash'
import { api } from '../api/client'
import { toast } from '../toast'

const plural = (n) => `${n} vidéo${n > 1 ? 's' : ''}`

// Nombre de vidéos par nom, d'après la liste des vidéos.
function countBy(videos, key) {
  const m = new Map()
  videos?.forEach((v) => v[key]?.forEach((name) => m.set(name, (m.get(name) || 0) + 1)))
  return m
}

/** Créateurs ou tags : recherche, nombre de vidéos et suppression. Les plus utilisés en premier. */
function ManagePanel({ icon, title, help, items, counts, loading, empty, onDelete }) {
  const [search, setSearch] = useState('')
  const wanted = search.trim().toLowerCase()
  const list = useMemo(
    () => items.map((it) => ({ ...it, count: counts?.get(it.name) || 0 })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fr')),
    [items, counts],
  )
  const shown = list.filter((it) => it.name.toLowerCase().includes(wanted))
  const max = Math.max(1, ...list.map((it) => it.count))
  return (
    <section className="dash-panel org-panel">
      <div className="org-head">
        <span className="dash-tile-icon" aria-hidden="true">{icon}</span>
        <h2>{title}</h2>
        <b className="org-total"><CountUp value={items.length} /></b>
      </div>
      <p className="muted-note">{help}</p>
      <input className="host-input org-search" type="search" placeholder="Rechercher…" aria-label={`Rechercher : ${title}`} value={search} onChange={(e) => setSearch(e.target.value)} />
      {loading ? <div className="status">Chargement...</div> : !shown.length ? <div className="empty-state">{items.length ? 'Aucun résultat.' : empty}</div> : (
        <ul className="org-list">
          {shown.map((it, i) => (
            <li key={it.id} style={{ '--i': Math.min(i, 24), '--fill': `${(it.count / max) * 100}%` }}>
              <span className="org-avatar" aria-hidden="true">{[...it.name][0]?.toUpperCase()}</span>
              <div>
                <span className="st-ellipsis" title={it.name}>{it.name}</span>
                <small>{counts ? plural(it.count) : ' '}</small>
              </div>
              <button type="button" className="org-delete" title={`Supprimer ${it.name}`} aria-label={`Supprimer ${it.name}`} onClick={() => onDelete(it)}>✕</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const KINDS = {
  creators: { icon: '👤', one: 'le créateur', done: 'Créateur supprimé' },
  tags: { icon: '🏷️', one: 'le tag', done: 'Tag supprimé' },
}

/** Créateurs et tags : combien de vidéos chacun, et suppression. */
export default function NamesPanels() {
  const [lists, setLists] = useState({}) // { creators, tags }, absents tant qu'ils ne sont pas chargés
  const [videos, setVideos] = useState(null)
  const [target, setTarget] = useState(null) // { kind, id, name }

  useEffect(() => {
    Object.keys(KINDS).forEach((kind) => api.get(`/videos/${kind}/detailed`)
      .then((l) => setLists((p) => ({ ...p, [kind]: l })))
      .catch((e) => { setLists((p) => ({ ...p, [kind]: [] })); toast.error('Chargement impossible', { detail: e.message }) }))
    api.get('/videos').then(setVideos).catch(() => {})
  }, [])
  const counts = useMemo(() => (videos ? { creators: countBy(videos, 'creators'), tags: countBy(videos, 'tags') } : {}), [videos])

  const remove = async () => {
    const { kind, id, name } = target
    setTarget(null)
    try {
      await api.del(`/videos/${kind}/${id}`)
      setLists((p) => ({ ...p, [kind]: p[kind].filter((x) => x.id !== id) }))
      toast.success(KINDS[kind].done, { icon: KINDS[kind].icon, detail: name })
    } catch (e) {
      toast.error('Suppression impossible', { detail: e.message })
    }
  }
  const panel = (kind, title, help, empty) => (
    <ManagePanel icon={KINDS[kind].icon} title={title} help={help} items={lists[kind] || []} counts={counts[kind]} loading={!lists[kind]} empty={empty} onDelete={(x) => setTarget({ kind, id: x.id, name: x.name })} />
  )

  return (
    <div className="organize-grid">
      {panel('creators', 'Créateurs', 'Supprimer un créateur le retire de toutes ses vidéos.', 'Aucun créateur pour le moment.')}
      {panel('tags', 'Tags', 'Supprimer un tag le retire de toutes ses vidéos.', 'Aucun tag pour le moment.')}
      <ConfirmModal
        open={!!target}
        text={target ? `Supprimer ${KINDS[target.kind].one} « ${target.name} » ? Il sera retiré de toutes les vidéos.` : ''}
        onConfirm={remove}
        onCancel={() => setTarget(null)}
      />
    </div>
  )
}
