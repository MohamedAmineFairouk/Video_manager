import { useEffect, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import ConfirmModal from '../components/ConfirmModal'
import { api } from '../api/client'
import { toast } from '../toast'

function ManageList({ items, loading, empty, onDelete }) {
  if (loading) return <div className="status">Chargement...</div>
  if (!items.length) return <div className="empty-state">{empty}</div>
  return (
    <div className="creator-manage-list">
      {items.map((it) => (
        <div key={it.id} className="creator-manage-item">
          <span>{it.name}</span>
          <button className="creator-manage-delete" title="Supprimer" onClick={() => onDelete(it)}>✕</button>
        </div>
      ))}
    </div>
  )
}

/** Gestion des créateurs, des tags et des vidéos archivées. */
export default function OrganizePage() {
  const [creators, setCreators] = useState([])
  const [creatorsLoading, setCreatorsLoading] = useState(true)
  const [tags, setTags] = useState([])
  const [tagsLoading, setTagsLoading] = useState(true)
  const [deleteTarget, setDeleteTarget] = useState(null) // { type: 'creator'|'tag', id, name }
  const [clearTagsOpen, setClearTagsOpen] = useState(false)
  const [unarchiveOpen, setUnarchiveOpen] = useState(false)

  useEffect(() => {
    api.get('/videos/creators/detailed').then(setCreators).finally(() => setCreatorsLoading(false))
    api.get('/videos/tags/detailed').then(setTags).finally(() => setTagsLoading(false))
  }, [])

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
  }

  const confirmUnarchiveAll = async () => {
    const result = await api.post('/videos/archive/unarchive-all')
    toast.success('Vidéos désarchivées', { icon: '📦', detail: `${result.videosUpdated} vidéo(s)` })
    setUnarchiveOpen(false)
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="content">
        <PageHeader />
        <div className="stats-page-header">
          <h1 className="page-title" style={{ margin: 0 }}>Créateurs et tags</h1>
          <div className="page-actions">
            <button className="btn-secondary" onClick={() => setUnarchiveOpen(true)}>Désarchiver toutes les vidéos</button>
            <button className="btn-secondary danger-button" onClick={() => setClearTagsOpen(true)}>Retirer tous les tags des vidéos</button>
          </div>
        </div>
        <p className="page-subtitle">Range ta bibliothèque</p>

        <div className="organize-grid">
          <div className="stats-section">
            <h2 className="stats-section-title">👤 Créateurs ({creators.length})</h2>
            <p className="muted-note" style={{ marginBottom: 12 }}>Supprimer un créateur le retire de toutes les vidéos associées.</p>
            <ManageList items={creators} loading={creatorsLoading} empty="Aucun créateur pour le moment." onDelete={(c) => setDeleteTarget({ type: 'creator', id: c.id, name: c.name })} />
          </div>
          <div className="stats-section">
            <h2 className="stats-section-title">🏷️ Tags ({tags.length})</h2>
            <p className="muted-note" style={{ marginBottom: 12 }}>Supprimer un tag le retire de toutes les vidéos associées. « Retirer tous les tags » les détache des vidéos sans vider cette liste.</p>
            <ManageList items={tags} loading={tagsLoading} empty="Aucun tag pour le moment." onDelete={(t) => setDeleteTarget({ type: 'tag', id: t.id, name: t.name })} />
          </div>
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
