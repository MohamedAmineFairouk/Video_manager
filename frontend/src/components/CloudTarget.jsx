import { useEffect } from 'react'
import { useStorageJob, watchStorageJob } from '../storageJob'

const load = (a) => (a.limit > 0 ? a.used / a.limit : 0)
const usable = (accounts) => (accounts || []).filter((a) => a.connected && !a.error)
const isS3 = (a) => a?.kind === 's3'

/** Google Drive connecté le moins rempli : celui que le serveur choisit tant que la vidéo y tient. */
export function leastLoaded(accounts) {
  return usable(accounts).filter((a) => !isS3(a)).reduce((best, a) => (!best || load(a) < load(best) ? a : best), null)
}

/**
 * Où partent les vidéos : { slot, s3, accounts, name }. slot 0 = le Drive le moins chargé.
 * value : choix fait à l'écran, null tant qu'il n'y en a pas ; preferS3 : proposer le S3 d'abord.
 */
export function useTarget(accounts, value, preferS3 = false) {
  const { queue } = useStorageJob()
  useEffect(() => { if (!queue) watchStorageJob() }, [queue])
  const all = usable(accounts)
  const drives = all.filter((a) => !isS3(a))
  const s3 = all.filter(isS3)
  let slot = value
  if (slot !== 0 && !all.some((a) => a.slot === slot)) {
    slot = s3.length && (preferS3 || !drives.length) ? s3[0].slot : (drives.find((a) => a.slot === queue?.settings.target)?.slot ?? 0)
  }
  const chosen = all.find((a) => a.slot === slot)
  return { slot, s3: isS3(chosen), accounts: chosen ? [chosen] : drives, name: isS3(chosen) ? 'S3' : 'Drive' }
}

/** Choix de la destination : Drive (archive) ou S3 (lecture directe), puis le compte s'il y en a plusieurs. target vient de useTarget. */
export default function CloudTarget({ accounts, target, onChange, label = 'Envoyer vers' }) {
  const all = usable(accounts)
  const drives = all.filter((a) => !isS3(a))
  const s3 = all.filter(isS3)
  const shown = target.s3 ? s3 : drives
  if (all.length < 2) return null
  const chip = (slot, text, title) => (
    <button key={slot} type="button" className={`st-chip ${target.slot === slot ? 'active' : ''}`} aria-pressed={target.slot === slot} title={title} onClick={() => onChange(slot)}>{text}</button>
  )
  const pct = (a) => (a.limit > 0 ? ` · ${Math.round(load(a) * 100)} %` : '')
  return (
    <div className="ct-pick" role="group" aria-label="Destination">
      <span className="st-label">{label}</span>
      {drives.length > 0 && s3.length > 0 && (
        <div className="ct-kinds">
          <button type="button" className={`ct-kind ${target.s3 ? '' : 'active'}`} aria-pressed={!target.s3} onClick={() => target.s3 && onChange(0)}>
            <b>☁️ Drive</b><small>à télécharger pour la regarder</small>
          </button>
          <button type="button" className={`ct-kind s3 ${target.s3 ? 'active' : ''}`} aria-pressed={target.s3} onClick={() => !target.s3 && onChange(s3[0].slot)}>
            <b>📡 S3</b><small>lue directement, en streaming{s3.length === 1 && pct(s3[0])}</small>
          </button>
        </div>
      )}
      {shown.length > 1 && (
        <div className="st-chips">
          {!target.s3 && chip(0, '⚖ Le moins chargé', 'Chaque vidéo part vers le Drive le moins rempli')}
          {shown.map((a) => chip(a.slot, `${target.s3 ? '📡' : '☁'} ${a.label}${pct(a)}`))}
        </div>
      )}
    </div>
  )
}
