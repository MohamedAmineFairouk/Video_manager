import { useEffect } from 'react'
import { useStorageJob, watchStorageJob } from '../storageJob'

const load = (a) => (a.limit > 0 ? a.used / a.limit : 0)

/** Compte connecté le moins rempli : celui que le serveur choisit tant que la vidéo y tient. */
export function leastLoaded(accounts) {
  return accounts.filter((a) => a.connected && !a.error).reduce((best, a) => (!best || load(a) < load(best) ? a : best), null)
}

/** Vers quel compte partent ces vidéos. value : null = réglage habituel, 0 = le moins chargé, sinon le numéro du compte. */
export default function CloudTarget({ accounts = [], value, onChange }) {
  const { queue } = useStorageJob()
  useEffect(() => { if (!queue) watchStorageJob() }, [queue])
  const usable = accounts.filter((a) => a.connected && !a.error)
  if (usable.length < 2) return null
  const chosen = value ?? queue?.settings.target ?? 0
  return (
    <div className="ct-pick" role="group" aria-label="Compte de destination">
      <span className="st-label">Envoyer vers</span>
      <div className="st-chips">
        <button type="button" className={`st-chip ${chosen === 0 ? 'active' : ''}`} aria-pressed={chosen === 0} title="Chaque vidéo part vers le compte le moins rempli" onClick={() => onChange(0)}>⚖ Le moins chargé</button>
        {usable.map((a) => (
          <button key={a.slot} type="button" className={`st-chip ${chosen === a.slot ? 'active' : ''}`} aria-pressed={chosen === a.slot} onClick={() => onChange(a.slot)}>
            ☁ {a.label}{a.limit > 0 && ` · ${Math.round(load(a) * 100)} %`}
          </button>
        ))}
      </div>
    </div>
  )
}
