// Déplacements de vidéos (disque d'export, Google Drive) : le serveur travaille en tâche de fond, ce
// module suit l'avancement quelle que soit la page affichée et notifie la fin.
import { useSyncExternalStore } from 'react'
import { api } from './api/client'
import { notifySystem } from './components/ClipJobsTray'
import { toast } from './toast'

const POLL_MS = 700
const DONE = {
  export: { icon: '📤', one: 'vidéo exportée', many: 'vidéos exportées' },
  queue: { one: 'vidéo envoyée dans le cloud', many: 'vidéos envoyées dans le cloud' },
  'cloud-remove': { icon: '🗑️', one: 'vidéo supprimée du cloud', many: 'vidéos supprimées du cloud' },
  reintegrate: { icon: '📥', one: 'vidéo récupérée', many: 'vidéos récupérées' },
}

let job = null // tâche en cours, sinon null
let queue = null // file des envois vers le cloud, null tant qu'elle n'a pas été lue
let timer = null
let polling = false
let version = 0 // change à chaque action : une réponse demandée avant est périmée
let finishedCount = 0
let sentCount = 0
let sentInARow = 0
let state = { job, finishedCount, queue, sentCount }
const listeners = new Set()

function publish() {
  state = { job, finishedCount, queue, sentCount }
  listeners.forEach((fn) => fn())
}

function notifyEnd(j) {
  const d = DONE[j.kind] || DONE.export
  if (j.ok) {
    const text = plural(j.ok, d)
    toast.success(text, { icon: d.icon, duration: 8000 })
    notifySystem('Terminé', text)
  }
  if (j.errors?.length) {
    toast.error(`${j.errors.length} échec${j.errors.length > 1 ? 's' : ''}`, { icon: '⚠️', detail: j.errors.join('\n'), duration: 12000 })
  }
  window.dispatchEvent(new Event('ar44:videos-changed'))
}

function plural(n, d) { return `${n} ${n > 1 ? d.many : d.one}` }

// File des envois vers le cloud : signale chaque vidéo partie, la fin, une pause et les échecs.
function followQueue(next) {
  const prev = queue
  queue = next
  if (!prev) return
  const sent = Math.max(0, next.sent - prev.sent) // le compteur repart à zéro si le serveur redémarre
  sentInARow += sent
  if (sent) {
    sentCount += sent
    window.dispatchEvent(new Event('ar44:videos-changed'))
  }
  const errors = (q) => q.items.filter((v) => v.status === 'error')
  const old = new Set(errors(prev).map((v) => v.id))
  const failed = errors(next).filter((v) => !old.has(v.id))
  if (failed.length) toast.error(`${failed.length} envoi${failed.length > 1 ? 's' : ''} en échec`, { icon: '⚠️', detail: failed.map((v) => `${v.title} : ${v.error}`).join('\n'), duration: 12000 })
  if (next.state !== prev.state && next.state === 'blocked') {
    toast.error('Envois en pause', { icon: '⏸️', detail: next.reason, duration: 12000 })
    notifySystem('Envois en pause', next.reason)
  }
  if (next.state === 'idle' && sentInARow) {
    const text = plural(sentInARow, DONE.queue)
    sentInARow = 0
    toast.success(text, { icon: '☁️', duration: 8000 })
    notifySystem('Terminé', text)
  }
}

async function poll() {
  timer = null
  polling = true
  const asked = version
  let next
  let nextQueue
  try {
    [next, nextQueue] = await Promise.all([api.get('/storage/job'), api.get('/cloud/queue')])
  } catch {
    polling = false
    if (job || queueActive()) schedule(5000)
    return
  }
  polling = false
  if (asked !== version) { poll(); return }
  const running = next && typeof next === 'object' && !next.finished
  const ended = !running && job
  if (running) job = next
  else if (ended) {
    job = null
    finishedCount += 1
  }
  followQueue(nextQueue)
  publish()
  if (ended && next && typeof next === 'object') notifyEnd(next)
  if (job || queue.state === 'running') schedule()
  else if (queue.state === 'waiting') schedule(3000)
}

const queueActive = () => queue?.state === 'running' || queue?.state === 'waiting'

function schedule(delay = POLL_MS) {
  if (!timer && !polling) timer = setTimeout(poll, delay)
}

export function watchStorageJob() {
  clearTimeout(timer)
  timer = null
  if (!polling) poll()
}

async function changeQueue(path, body) {
  const next = await api.post(path, body)
  version += 1
  followQueue(next)
  publish()
  watchStorageJob()
}

/** Ajoute des vidéos à la file d'envoi. keepLocal = false : supprimées du PC une fois envoyées. */
export const sendToCloudQueue = (ids, keepLocal) => changeQueue('/cloud/upload', { ids, keepLocal })
/** Reprend la file et relance les vidéos en échec (toutes si ids est vide). */
export const retryCloudQueue = (ids) => changeQueue('/cloud/queue/retry', { ids })
export const removeFromCloudQueue = (ids) => changeQueue('/cloud/queue/remove', { ids })

/** Lance une tâche (export, suppression du cloud, réintégration) et la suit. */
export async function startStorageJob(path, body) {
  job = await api.post(path, body)
  version += 1
  publish()
  watchStorageJob()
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

/** Change chaque fois qu'une vidéo est partie du PC ou y est revenue : signal pour rafraîchir une liste affichée. */
export function useRecoveredTick() {
  const { job: j, finishedCount: n, sentCount: s } = useStorageJob()
  return `${n}-${s}-${j?.kind === 'reintegrate' ? j.ok : 0}`
}

/** { job, finishedCount, queue, sentCount } : les compteurs changent quand une tâche ou un envoi se termine (pour recharger une liste). */
export function useStorageJob() {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => state)
}
