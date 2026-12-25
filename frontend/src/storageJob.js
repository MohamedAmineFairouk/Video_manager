// Déplacements de vidéos (disque d'export, Google Drive) : le serveur travaille en tâche de fond, ce
// module suit l'avancement quelle que soit la page affichée et notifie la fin.
import { useSyncExternalStore } from 'react'
import { api } from './api/client'
import { notifySystem } from './components/ClipJobsTray'
import { toast } from './toast'

const POLL_MS = 700
const DONE = {
  export: { icon: '📤', one: 'vidéo exportée', many: 'vidéos exportées' },
  backup: { icon: '☁️', one: 'vidéo copiée dans le cloud', many: 'vidéos copiées dans le cloud' },
  cloud: { icon: '🚀', one: 'vidéo expédiée dans le cloud', many: 'vidéos expédiées dans le cloud' },
  'cloud-remove': { icon: '🗑️', one: 'vidéo supprimée du cloud', many: 'vidéos supprimées du cloud' },
  reintegrate: { icon: '📥', one: 'vidéo récupérée', many: 'vidéos récupérées' },
}

let job = null // tâche en cours, sinon null
let timer = null
let finishedCount = 0
let state = { job, finishedCount }
const listeners = new Set()

function publish() {
  state = { job, finishedCount }
  listeners.forEach((fn) => fn())
}

function notifyEnd(j) {
  const d = DONE[j.kind] || DONE.export
  if (j.ok) {
    const text = `${j.ok} ${j.ok > 1 ? d.many : d.one}`
    toast.success(text, { icon: d.icon, duration: 8000 })
    notifySystem('Terminé', text)
  }
  if (j.errors?.length) {
    toast.error(`${j.errors.length} échec${j.errors.length > 1 ? 's' : ''}`, { icon: '⚠️', detail: j.errors.join('\n'), duration: 12000 })
  }
  window.dispatchEvent(new Event('ar44:videos-changed'))
}

async function poll() {
  timer = null
  let next
  try { next = await api.get('/storage/job') } catch { if (job) schedule(); return }
  const running = next && typeof next === 'object' && !next.finished
  if (running) {
    job = next
    publish()
    schedule()
  } else if (job) {
    job = null
    finishedCount += 1
    publish()
    if (next && typeof next === 'object') notifyEnd(next)
  }
}

function schedule() {
  if (!timer) timer = setTimeout(poll, POLL_MS)
}

export function watchStorageJob() {
  if (!timer) poll()
}

/** Lance une tâche (export, cloud, réintégration) et la suit. */
export async function startStorageJob(path, body) {
  job = await api.post(path, body)
  publish()
  schedule()
}

/** Le fichier n'est plus sur ce PC mais une copie est dans le cloud. */
export const isOnlyInCloud = (v) => !!v.exported && !!v.cloud

/** Télécharge en tâche de fond les vidéos de la liste qui ne sont que dans le cloud. */
export async function recoverVideos(videos) {
  const ids = [...new Set(videos.filter(isOnlyInCloud).map((v) => v.id))]
  if (!ids.length) return
  try {
    await startStorageJob('/storage/reintegrate', { ids })
    toast.info(`${ids.length} vidéo${ids.length > 1 ? 's' : ''} en téléchargement`, { icon: '☁️' })
  } catch (e) {
    toast.error('Téléchargement impossible', { icon: '☁️', detail: e.message })
  }
}

/** Change chaque fois qu'une vidéo est revenue sur le PC : signal pour rafraîchir une liste affichée. */
export function useRecoveredTick() {
  const { job: j, finishedCount: n } = useStorageJob()
  return `${n}-${j?.kind === 'reintegrate' ? j.ok : 0}`
}

/** { job, finishedCount } : finishedCount change à chaque tâche terminée (pour recharger une liste). */
export function useStorageJob() {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => state)
}
