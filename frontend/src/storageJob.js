// Déplacements de vidéos (cloud, iPad) : le serveur travaille en tâche de fond, ce
// module suit l'avancement quelle que soit la page affichée et notifie la fin.
import { useSyncExternalStore } from 'react'
import { api } from './api/client'
import { notifySystem } from './components/ClipJobsTray'
import { toast } from './toast'

const POLL_MS = 700
const DONE = {
  'ipad-only': { icon: '📱', one: 'vidéo gardée seulement sur l’iPad', many: 'vidéos gardées seulement sur l’iPad' },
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
let forPlayer = false // la tâche en cours est un téléchargement du lecteur, qui le montre déjà
let state = { job, finishedCount, queue, sentCount }
const listeners = new Set()

function publish() {
  state = { job, finishedCount, queue, sentCount }
  listeners.forEach((fn) => fn())
}

function notifyEnd(j) {
  const d = DONE[j.kind]
  if (j.ok && !forPlayer) {
    const text = plural(j.ok, d)
    toast.success(text, { icon: d.icon, duration: 8000 })
    notifySystem('Terminé', text)
  }
  if (j.errors?.length) {
    toast.error(`${j.errors.length} échec${j.errors.length > 1 ? 's' : ''}`, { icon: '⚠️', detail: j.errors.join('\n'), duration: 12000 })
  }
  forPlayer = false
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
  if (next.cleaned > prev.cleaned) {
    const n = next.cleaned - prev.cleaned
    finishedCount += 1
    toast.info(`${n} vidéo${n > 1 ? 's' : ''} temporaire${n > 1 ? 's' : ''} retirée${n > 1 ? 's' : ''} du PC`, { icon: '⏳', detail: 'Toujours dans le cloud' })
    window.dispatchEvent(new Event('ar44:videos-changed'))
  }
  if (['idle', 'paused', 'scheduled'].includes(next.state) && sentInARow) {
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
  if (job || queue.state === 'running' || queue.state === 'stopping') schedule()
  else if (queue.state === 'waiting' || queue.toClean) schedule(3000)
  else if (queue.state === 'scheduled') schedule(20000) // pour voir partir les envois à l'heure prévue
}

const queueActive = () => !!queue && (!['idle', 'blocked', 'paused'].includes(queue.state) || queue.toClean > 0)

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
// account : numéro du compte (celui d'un S3 ou d'un Drive), 0 pour le Drive le moins chargé. Une vidéo déjà dans l'autre
// sorte de cloud y est déplacée. Sans account : celui des réglages, et rien ne change de cloud.
export const sendToCloudQueue = (ids, keepLocal, account = null) => changeQueue('/cloud/upload', { ids, keepLocal, account })
/** Reprend la file et relance les vidéos en échec (toutes si ids est vide). */
export const retryCloudQueue = (ids) => changeQueue('/cloud/queue/retry', { ids })
export const removeFromCloudQueue = (ids) => changeQueue('/cloud/queue/remove', { ids })

export const pauseCloudQueue = () => changeQueue('/cloud/queue/pause')
/** Envoie sans attendre l'heure prévue : ces vidéos, ou toute la file si ids est vide. */
export const sendCloudQueueNow = (ids) => changeQueue('/cloud/queue/now', { ids })
export const unpauseCloudQueue = () => changeQueue('/cloud/queue/unpause')
export const saveCloudSettings = (settings) => changeQueue('/cloud/settings', settings)

/** « partira à 02:00 »… quand un envoi ajouté maintenant n'est pas immédiat, sinon vide. */
export function queueDelayText() {
  if (queue?.state === 'scheduled') return `Partira à ${queue.settings.from}`
  if (queue?.state === 'paused') return 'La file est en pause : lance-la depuis la page Stockage'
  return undefined
}

/** Lance une tâche (retour sur le PC, suppression du cloud) et la suit. */
export async function startStorageJob(path, body) {
  job = await api.post(path, body)
  forPlayer = false
  version += 1
  publish()
  watchStorageJob()
}

/** « Drive » ou « S3 » : une vidéo n'est que dans un cloud, et seul un S3 se lit directement. */
export const cloudName = (v) => (v.streamable ? 'S3' : 'Drive')
export const cloudIcon = (v) => (v.streamable ? '📡' : '☁')

/** Le fichier n'est plus sur ce PC mais une copie est dans le cloud. */
/** Pas sur ce PC ni dans un S3, mais copiée sur l'iPad : lisible quand son partage est ouvert. */
export const isReadOnIpad = (v) => !!v.exported && !v.streamable && !!v.ipad

export const isOnlyInCloud = (v) => !!v.exported && !!v.cloud

/** Télécharge en tâche de fond les vidéos de la liste qui ne sont que dans le cloud. */
export function recoverVideos(videos) {
  return download(videos, '/storage/reintegrate')
}

/** Pareil, mais seulement jusqu'à la suppression de la playlist. */
export function downloadForPlaylist(videos, playlistId) {
  return download(videos, `/playlists/${playlistId}/download`)
}

/** Pareil, mais seulement tant que ce lecteur est ouvert. Lève une erreur (status 409) si une autre opération est en cours. */
export async function downloadForPlayer(player, ids) {
  const started = await api.post(`/player/${player}/download`, { ids })
  if (!started) return // déjà sur le PC
  job = started
  forPlayer = true
  version += 1
  publish()
  watchStorageJob()
  // Demandé maintenant : une fois la vidéo arrivée, il n'y a plus rien à estimer.
  const time = await downloadTime(ids).catch(() => null)
  toast.info('Vidéo en téléchargement', { icon: '⏳', detail: `${time?.seconds ? `Prête dans ${durationText(time.seconds)}. ` : ''}Retirée du PC à la fermeture du lecteur` })
}

/** { bytes, seconds } pour amener ces vidéos sur le PC ; seconds = 0 si la vitesse n'est pas encore connue. */
export const downloadTime = (ids) => api.get(`/cloud/download-time?ids=${ids.join()}`)

/** « environ 40 s », « environ 3 min », « environ 1 h 20 ». */
export function durationText(seconds) {
  if (seconds < 55) return `environ ${Math.max(5, Math.ceil(seconds / 5) * 5)} s`
  const min = Math.max(1, Math.round(seconds / 60))
  return min < 60 ? `environ ${min} min` : `environ ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

/** Des vidéos téléchargées pour une playlist restent finalement sur le PC. */
export async function keepOnPc(videos) {
  await api.post('/storage/keep', { ids: videos.map((v) => v.id) })
  finishedCount += 1
  publish()
  window.dispatchEvent(new Event('ar44:videos-changed'))
  toast.success(videos.length > 1 ? `${videos.length} vidéos gardées sur le PC` : 'Vidéo gardée sur le PC', { icon: '📌' })
}

async function download(videos, path) {
  const ids = [...new Set(videos.filter(isOnlyInCloud).map((v) => v.id))]
  if (!ids.length) return
  try {
    await startStorageJob(path, { ids })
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
