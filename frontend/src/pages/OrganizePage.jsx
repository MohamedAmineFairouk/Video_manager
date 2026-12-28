import { useEffect, useMemo, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import ConfirmModal from '../components/ConfirmModal'
import { CountUp, PageHero } from '../components/Dash'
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

/** Gestion des créateurs, des tags et des vidéos archivées. */
export default function OrganizePage() {
  const [creators, setCreators] = useState([])
  const [creatorsLoading, setCreatorsLoading] = useState(true)
  const [tags, setTags] = useState([])
  const [tagsLoading, setTagsLoading] = useState(true)
  const [videos, setVideos] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null) // { type: 'creator'|'tag', id, name }
  const [clearTagsOpen, setClearTagsOpen] = useState(false)
  const [unarchiveOpen, setUnarchiveOpen] = useState(false)

  const loadVideos = () => api.get('/videos').then((v) => setVideos(Array.isArray(v) ? v : null)).catch(() => {})
  useEffect(() => {
    api.get('/videos/creators/detailed').then(setCreators).finally(() => setCreatorsLoading(false))
    api.get('/videos/tags/detailed').then(setTags).finally(() => setTagsLoading(false))
    loadVideos()
  }, [])
  const creatorCounts = useMemo(() => videos && countBy(videos, 'creators'), [videos])
  const tagCounts = useMemo(() => videos && countBy(videos, 'tags'), [videos])

  const confirmDeleteTarget = async () => {
    if (!deleteTarget) return
    if (deleteTarget.type === 'creator') {
      await api.del(`/videos/creators/${deleteTarget.id}`)
      setCreators((prev) => prev.filter((c) => c.id !== deleteTarget.id))
      toast.success('Créateur supprimé', { icon: '👤', detail: deleteTarget.name })
    } else {
      await api.del(`/videos/tags/${deleteTarget.id}`)
      setTags((prev) => prev.filter((t) => t.id !== deleteTarget.id))
      toast.success('Tag supprimé', { icon: '🏷️', detail: deleteTarget.name })
    }
    setDeleteTarget(null)
  }

  const confirmClearTagAssignments = async () => {
    const result = await api.post('/videos/tags/clear-assignments')
    toast.success('Tags retirés des vidéos', { icon: '🏷️', detail: `${result.videosUpdated} vidéo(s) mise(s) à jour` })
    setClearTagsOpen(false)
    loadVideos()
  }

  const confirmUnarchiveAll = async () => {
    const result = await api.post('/videos/archive/unarchive-all')
    toast.success('Vidéos désarchivées', { icon: '📦', detail: `${result.videosUpdated} vidéo(s)` })
    setUnarchiveOpen(false)
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="content dash">
        <PageHeader />
        <PageHero icon="🏷️" title="Créateurs et tags" subtitle="Range ta bibliothèque">
          <button className="btn-secondary" onClick={() => setUnarchiveOpen(true)}>📦 Tout désarchiver</button>
          <button className="btn-secondary danger-button" onClick={() => setClearTagsOpen(true)}>Retirer tous les tags</button>
        </PageHero>

        <div className="organize-grid">
          <ManagePanel icon="👤" title="Créateurs" help="Supprimer un créateur le retire de toutes les vidéos associées." items={creators} counts={creatorCounts} loading={creatorsLoading} empty="Aucun créateur pour le moment." onDelete={(c) => setDeleteTarget({ type: 'creator', id: c.id, name: c.name })} />
          <ManagePanel icon="🏷️" title="Tags" help="Supprimer un tag le retire des vidéos. « Retirer tous les tags » les détache sans vider cette liste." items={tags} counts={tagCounts} loading={tagsLoading} empty="Aucun tag pour le moment." onDelete={(t) => setDeleteTarget({ type: 'tag', id: t.id, name: t.name })} />
        </div>
      </main>

      <ConfirmModal
        open={!!deleteTarget}
        text={`Supprimer ${deleteTarget?.type === 'tag' ? 'le tag' : 'le créateur'} "${deleteTarget?.name}" ? Il sera retiré de toutes les vidéos.`}
        onConfirm={confirmDeleteTarget}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmModal
        open={clearTagsOpen}
        text="Retirer tous les tags de toutes les vidéos ? La liste des tags sera conservée, seules les associations avec les vidéos seront supprimées."
        onConfirm={confirmClearTagAssignments}
        onCancel={() => setClearTagsOpen(false)}
      />

      <ConfirmModal
        open={unarchiveOpen}
        text="Désarchiver toutes les vidéos actuellement archivées ? Elles redeviendront visibles dans la bibliothèque."
        onConfirm={confirmUnarchiveAll}
        onCancel={() => setUnarchiveOpen(false)}
      />
    </div>
  )
}
