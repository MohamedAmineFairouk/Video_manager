import { useEffect, useState } from 'react'
import { saveCloudSettings, useStorageJob } from '../storageJob'
import { toast } from '../toast'
import CloudTarget, { useTarget } from './CloudTarget'

const MODES = [
  { value: 'now', icon: '⚡', label: 'Tout de suite', help: 'Tout part dès que tu valides.' },
  { value: 'window', icon: '⏰', label: 'Plage horaire', help: 'Tout part et s’arrête tout seul. Ce qui reste reprend la fois suivante.' },
  { value: 'manual', icon: '✋', label: 'Manuel', help: 'Rien ne part tant que tu ne cliques pas sur « Lancer maintenant ».' },
]
const MB = 1024 * 1024

// Champ enregistré quand on le quitte, pas à chaque touche.
function Field({ value, onSave, ...props }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const save = () => { if (String(draft) !== String(value)) onSave(draft) }
  return <input {...props} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}

const minutes = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }

// La journée de 0 h à 24 h : la plage d'envoi allumée, et l'heure qu'il est.
function DayBar({ from, to }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(id) }, [])
  const pct = (min) => (min / 1440) * 100
  const a = minutes(from)
  const b = minutes(to)
  const parts = a === b ? [[0, 1440]] : a < b ? [[a, b]] : [[a, 1440], [0, b]] // la plage peut passer minuit
  return (
    <div className="day-bar" role="img" aria-label={`Synchro de ${from} à ${to}`}>
      <div className="day-track">
        {parts.map(([x, y]) => <i key={x} style={{ left: `${pct(x)}%`, width: `${pct(y - x)}%` }} />)}
        <span className="day-now" style={{ left: `${pct(now.getHours() * 60 + now.getMinutes())}%` }} title="Maintenant" />
      </div>
      <div className="day-hours">{[0, 6, 12, 18, 24].map((h) => <span key={h} style={{ left: `${pct(h * 60)}%` }}>{h}h</span>)}</div>
    </div>
  )
}

/** Quand la synchro et les envois vers le cloud peuvent partir, à quelle vitesse et vers quel compte. */
export default function CloudSchedule({ accounts }) {
  const { queue } = useStorageJob()
  const target = useTarget(accounts, queue?.settings.target ?? 0)
  if (!queue) return null
  const s = queue.settings
  const save = async (patch) => {
    try { await saveCloudSettings({ ...s, ...patch }) } catch (e) { toast.error(e.message || 'Réglage refusé') }
  }
  const saveLimit = (text) => {
    const n = parseFloat(String(text).replace(',', '.'))
    save({ limit: n > 0 ? Math.round(n * MB) : 0 })
  }

  return (
    <div className="st-card">
      <div className="st-card-title">⏰ Heure de la synchro et des envois</div>
      <div className="mode-cards" role="group" aria-label="Départ de la synchro">
        {MODES.map((m) => (
          <button key={m.value} type="button" className={`mode-card ${s.mode === m.value ? 'active' : ''}`} aria-pressed={s.mode === m.value} onClick={() => save({ mode: m.value })}>
            <span aria-hidden="true">{m.icon}</span><b>{m.label}</b><small>{m.help}</small>
          </button>
        ))}
      </div>
      {s.mode === 'window' && (
        <div className="day">
          <span className="cs-window">
            de <Field type="time" aria-label="Début" value={s.from} onSave={(from) => save({ from })} />
            à <Field type="time" aria-label="Fin" value={s.to} onSave={(to) => save({ to })} />
          </span>
          <DayBar from={s.from} to={s.to} />
        </div>
      )}
      <div className="st-criteria" style={{ marginBottom: 0 }}>
        <CloudTarget accounts={accounts} slot={target} label="Google Drive habituel" onChange={(slot) => save({ target: slot || null })} />
        <div>
          <span className="st-label">Limite de débit</span>
          <label className={`st-num ${s.limit ? 'active' : ''}`} title="Pour garder de la connexion pour le reste. Vide : pas de limite.">
            <Field type="text" inputMode="decimal" placeholder="∞" value={s.limit ? String(Math.round((s.limit / MB) * 100) / 100).replace('.', ',') : ''} onSave={saveLimit} />
            Mo/s
          </label>
        </div>
      </div>
      {s.mode === 'window' && (
        <label className="st-check" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={s.auto} onChange={(e) => save({ auto: e.target.checked })} />
          Synchro automatique : chaque jour à {s.from}, l’application range tout toute seule d’après les notes
        </label>
      )}
      {s.mode === 'window' && (
        <label className="st-check" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={s.keepAwake} onChange={(e) => save({ keepAwake: e.target.checked })} />
          Empêcher le PC de se mettre en veille en attendant l’heure (l’application doit rester ouverte)
        </label>
      )}
    </div>
  )
}
