import { useState } from 'react'
import { api } from '../api/client'
import { startStorageJob } from '../storageJob'
import { toast } from '../toast'
import { go } from './FreeTier'
import { TIERS } from './PlacementTiers'
import { NoteBadge } from './VideoCard'

const NONE = new Set()
// Dans l'ordre où il vaut mieux les faire : libérer la place d'abord.
const ACTIONS = [
  { id: 'send', icon: '☁️', title: 'Sortir du PC', help: 'Envoyées dans ton cloud, vérifiées, puis retirées du PC.', button: 'Envoyer au cloud', cloud: true },
  { id: 'fetch', icon: '💻', title: 'Ramener sur le PC', help: 'Tu les regardes souvent. Leur copie dans le cloud est gardée.', button: 'Ramener', cloud: true },
  { id: 'copy', icon: '📱', title: 'Copier sur l’iPad', help: 'Prépare les fichiers avec « python reorganiser.py ipad », copie-les, puis coche ici.', button: 'C’est copié' },
  { id: 'unpad', icon: '🧹', title: 'Supprimer de l’iPad', help: 'Supprime-les dans VLC, puis coche ici. Une autre copie existe.', button: 'C’est supprimé' },
  { id: 'bring', icon: '⚠️', title: 'Rapporter de l’iPad', help: 'L’iPad a la seule copie : copie les fichiers sur le PC, puis « python reorganiser.py retour DOSSIER ».' },
]

function seen(date) {
  if (!date) return 'jamais vue'
  const d = Math.floor((Date.now() - new Date(date).getTime()) / 86400000)
  return d < 1 ? 'vue aujourd’hui' : `vue il y a ${d} j`
}

/** Vidéos à changer de place parce que leur note a changé, rangées par chose à faire. */
export default function PlacementRefresh({ plan, cloudReady, busy, onChanged }) {
  const [skipped, setSkipped] = useState(NONE) // décochées
  const [asked, setAsked] = useState(NONE) // déjà envoyées à la file
  const [open, setOpen] = useState(null)
  const todo = plan.videos.filter((v) => v.action && !asked.has(v.id))
  const groups = ACTIONS.map((a) => ({ ...a, videos: todo.filter((v) => v.action === a.id) })).filter((a) => a.videos.length)
  const toggle = (id) => setSkipped((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const run = async (action, videos) => {
    const ids = videos.map((v) => v.id)
    try {
      if (action === 'fetch') await startStorageJob('/storage/reintegrate', { ids })
      else if (action === 'send') {
        await api.post('/cloud/upload', { ids, keepLocal: false, account: null })
        setAsked((s) => new Set([...s, ...ids]))
        toast.success('Ajoutées à la file d’envoi', { icon: '☁️' })
      } else {
        await api.post('/placement/ipad', { ids, on: action === 'copy' })
        toast.success(action === 'copy' ? 'Notées sur l’iPad' : 'Notées hors de l’iPad', { icon: '📱' })
      }
      onChanged()
    } catch (e) {
      toast.error(e.message || 'Opération impossible')
    }
  }

  return (
    <section className="st-card">
      <div className="st-card-title">🔄 À rafraîchir<span className="st-count">{todo.length ? `${todo.length} vidéo${todo.length > 1 ? 's' : ''} · ${go(todo.reduce((a, v) => a + v.size, 0))}` : 'rien à faire'}</span></div>
      <p className="st-muted pl-refresh-help">Quand tu ne regardes plus une vidéo, sa note descend et elle apparaît ici pour changer de place. Rien ne part sans ton clic.</p>
      {!todo.length && <div className="st-empty">✔ Chaque vidéo est à sa place.</div>}
      {groups.map((g) => {
        const picked = g.videos.filter((v) => !skipped.has(v.id))
        return (
          <details key={g.id} className="pl-refresh" open={open === g.id}>
            <summary onClick={(e) => { e.preventDefault(); setOpen(open === g.id ? null : g.id) }}>
              <span aria-hidden="true">{g.icon}</span>
              <span className="pl-refresh-name"><b>{g.title}</b><small>{g.help}</small></span>
              <span className="st-count">{g.videos.length} · {go(g.videos.reduce((a, v) => a + v.size, 0))}</span>
            </summary>
            <div className="pl-refresh-list">
              {g.videos.map((v) => (
                <label key={v.id} className="pl-refresh-row">
                  <input type="checkbox" checked={!skipped.has(v.id)} onChange={() => toggle(v.id)} />
                  <NoteBadge note={v.note} />
                  <span className="st-ellipsis" title={v.title}>{v.title}</span>
                  <small>{seen(v.lastSeen)}</small>
                  <small>{v.home && v.home !== v.tier ? `${v.home === 'drive' && v.cloud === 's3' ? 'S3' : TIERS[v.home].name} → ` : ''}{TIERS[v.tier].name}</small>
                  <small>{Math.round(v.size / 1e6)} Mo</small>
                </label>
              ))}
            </div>
            {g.button && <button type="button" className="btn st-btn" disabled={!picked.length || (g.cloud && !cloudReady) || (g.id === 'fetch' && busy)} title={g.cloud && !cloudReady ? 'Aucun cloud connecté' : undefined} onClick={() => run(g.id, picked)}>{g.button} ({picked.length})</button>}
          </details>
        )
      })}
    </section>
  )
}
