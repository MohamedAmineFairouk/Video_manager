// Chargement des nouvelles vidéos (dossier new_videos) : le serveur travaille en tâche de fond, ce
// module suit l'avancement quelle que soit la page affichée et notifie la fin.
import { useSyncExternalStore } from 'react'
import { api } from './api/client'
import { notifySystem } from './components/ClipJobsTray'
import { toast } from './toast'

const POLL_MS = 1000

let job = null
let timer = null
const listeners = new Set()

export const isRunning = (j) => !!j && !j.finished

function setJob(next) {
  const wasRunning = isRunning(job)
  job = next
  listeners.forEach((fn) => fn())
  if (wasRunning && job?.finished) notifyEnd(job)
}

function notifyEnd({ done, failed, items }) {
  if (done > 0) {
    const text = `${done} vidéo${done > 1 ? 's' : ''} chargée${done > 1 ? 's' : ''}`
    toast.success('Chargement terminé', { icon: '📥', detail: text, duration: 8000 })
    window.dispatchEvent(new Event('ar44:videos-changed'))
    if (!failed) notifySystem('Chargement terminé', text)
  }
  if (failed > 0) {
    const text = `${failed} vidéo${failed > 1 ? 's' : ''} non chargée${failed > 1 ? 's' : ''} (original${failed > 1 ? 's' : ''} conservé${failed > 1 ? 's' : ''})`
    toast.error(text, { icon: '⚠️', detail: items.find((i) => i.status === 'error')?.error, duration: 12000 })
    notifySystem('Chargement terminé avec des erreurs', text)
  }
}

async function poll() {
  timer = null
  try {
    const next = await api.get('/new-videos/job')
    setJob(next && typeof next === 'object' ? next : null) // 204 : aucun chargement depuis le démarrage
  } catch { /* serveur momentanément injoignable : on réessaie */ }
  if (isRunning(job)) schedule()
}

function schedule() {
  if (!timer) timer = setTimeout(poll, POLL_MS)
}

/** À l'ouverture de l'appli : reprend le suivi d'un chargement déjà lancé. */
export function watchNewVideosJob() {
  if (!timer) poll()
}

export async function startNewVideosImport(names) {
  setJob(await api.post('/new-videos/import', { names }))
  schedule()
}

export function useNewVideosJob() {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => job)
}
