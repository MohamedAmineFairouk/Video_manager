import { useState } from 'react'
import { api } from '../api/client'
import { toast } from '../toast'
import { formatNote, go } from '../utils'
import { CountUp } from './Dash'

export const TIERS = {
  pc: { icon: '💻', name: 'PC', title: 'Les meilleures' },
  ipad: { icon: '📱', name: 'iPad', title: 'Les suivantes' },
  drive: { icon: '☁️', name: 'Drive', title: 'Le reste' },
}

/** Les trois places, ce que chacune doit contenir et ce qui y est déjà. Un clic filtre le tableau. */
export default function PlacementTiers({ plan, tier, onTier, onPlan, onLimits }) {
  const [editing, setEditing] = useState(null) // { pc, ipad } en cours de saisie

  const save = async (e) => {
    e.preventDefault()
    try {
      onPlan(await api.post('/placement/limits', { pc: Number(editing.pc), ipad: Number(editing.ipad) }))
      setEditing(null)
      onLimits()
      toast.success('Tailles enregistrées', { icon: '📐', detail: 'La liste de déplacements a été recalculée' })
    } catch (err) {
      toast.error(err.message || 'Tailles non enregistrées')
    }
  }

  return (
    <section>
      <div className="pl-tiers">
        {Object.entries(TIERS).map(([key, t]) => {
          const s = plan.tiers[key]
          const pct = s.bytes ? (s.placedBytes / s.bytes) * 100 : 100
          const left = s.count - s.placed
          return (
            <button key={key} type="button" className={`pl-tier ${key} ${tier === key ? 'active' : ''}`} aria-pressed={tier === key} onClick={() => onTier(tier === key ? null : key)}>
              <span className="pl-tier-head"><span aria-hidden="true">{t.icon}</span><b>{t.name}</b><small>{t.title}</small></span>
              <span className="pl-tier-size"><CountUp value={s.bytes} format={go} />{plan.limits[key] != null && <small> / {plan.limits[key]} Go</small>}</span>
              <span className="st-muted">{s.count} vidéos{s.minNote != null && ` · note ${formatNote(s.minNote)} et plus`}</span>
              <span className="pl-bar"><i style={{ width: `${pct}%` }} /></span>
              <span className="st-muted">{left ? `${left} pas encore à leur place (${go(s.bytes - s.placedBytes)})` : '✔ tout est à sa place'}</span>
            </button>
          )
        })}
      </div>
      {editing ? (
        <form className="pl-limits" onSubmit={save}>
          {['pc', 'ipad'].map((k) => (
            <label key={k}>{TIERS[k].icon} {TIERS[k].name}
              <input className="host-input" type="number" min="0" max="10000" required value={editing[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })} /> Go
            </label>
          ))}
          <button type="submit" className="btn st-btn">Enregistrer</button>
          <button type="button" className="btn-secondary st-btn" onClick={() => setEditing(null)}>Annuler</button>
        </form>
      ) : (
        <p className="st-muted pl-help">
          Note sur 10 = étoiles (1 à 5) + vues (0 à 5). Une vue compte moitié moins tous les {plan.halfLifeDays} jours : une vidéo oubliée descend.
          <button type="button" className="st-link" onClick={() => setEditing({ ...plan.limits })}>Changer les tailles</button>
        </p>
      )}
    </section>
  )
}
