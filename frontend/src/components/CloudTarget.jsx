import { useEffect } from 'react'
import { useStorageJob, watchStorageJob } from '../storageJob'

const load = (a) => (a.limit > 0 ? a.used / a.limit : 0)
const usable = (accounts) => (accounts || []).filter((a) => a.connected && !a.error)

/** Google Drive connecté le moins rempli : celui que le serveur choisit tant que la vidéo y tient. */
export function leastLoaded(accounts) {
  return usable(accounts).reduce((best, a) => (!best || load(a) < load(best) ? a : best), null)
}

/** Drive où partent les vidéos : le choix fait à l'écran (value), sinon celui des réglages. 0 = le moins chargé. */
export function useTarget(accounts, value) {
  const { queue } = useStorageJob()
  useEffect(() => { if (!queue) watchStorageJob() }, [queue])
  const drives = usable(accounts)
  if (value === 0 || drives.some((a) => a.slot === value)) return value
  return drives.find((a) => a.slot === queue?.settings.target)?.slot ?? 0
}

/** Choix du Drive, s'il y en a plusieurs. slot vient de useTarget. */
export default function CloudTarget({ accounts, slot, onChange, label = 'Envoyer vers' }) {
  const drives = usable(accounts)
  if (drives.length < 2) return null
  const chip = (id, text, title) => (
    <button key={id} type="button" className={`st-chip ${slot === id ? 'active' : ''}`} aria-pressed={slot === id} title={title} onClick={() => onChange(id)}>{text}</button>
  )
  return (
    <div className="ct-pick" role="group" aria-label="Destination">
      <span className="st-label">{label}</span>
      <div className="st-chips">
        {chip(0, '⚖ Le moins chargé', 'Chaque vidéo part vers le Drive le moins rempli')}
        {drives.map((a) => chip(a.slot, `☁ ${a.label}${a.limit > 0 ? ` · ${Math.round(load(a) * 100)} %` : ''}`))}
      </div>
    </div>
  )
}
