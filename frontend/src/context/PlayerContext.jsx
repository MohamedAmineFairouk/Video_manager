import { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { downloadForPlayer, isOnlyInCloud, isReadOnIpad, useRecoveredTick, useStorageJob, watchStorageJob } from '../storageJob'
import { toast } from '../toast'

// Numéro de ce lecteur pour le serveur : négatif, pour ne pas le confondre avec une playlist.
const PLAYER_ID = -1 - Math.floor(Math.random() * 2 ** 50)
const NO_IDS = new Set()

const PlayerContext = createContext(null)

export function PlayerProvider({ children }) {
  const [queue, setQueue] = useState([])
  const [index, setIndex] = useState(-1)
  const [isOpen, setIsOpen] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [onVideoUpdated, setOnVideoUpdated] = useState(null)
  const [onVideoDeleted, setOnVideoDeleted] = useState(null)
  // Ids des vidéos ajoutées automatiquement à "À suivre" (les N suivantes de la
  // bibliothèque). Celles mises en file par l'utilisateur passent toujours avant.
  const [autoIds, setAutoIds] = useState(() => new Set())
  // Playlist en cours de lecture ({ id, name }) : la liste du lecteur montre alors toute
  // la playlist (vidéo en cours en surbrillance) au lieu des seules vidéos à suivre.
  const [playlistInfo, setPlaylistInfo] = useState(null)

  // Une vidéo de la file revient sur le PC (lisible sans rien rouvrir) ou en repart.
  const recoveredTick = useRecoveredTick()
  const queueRef = useRef(queue)
  queueRef.current = queue
  useEffect(() => {
    if (!queueRef.current.some((v) => v.exported || v.cloud)) return
    api.get('/videos').then((all) => {
      const byId = new Map(all.map((v) => [v.id, v]))
      setQueue((prev) => prev.map((v) => {
        const fresh = byId.get(v.id)
        return fresh && (fresh.exported !== v.exported || fresh.temporary !== v.temporary || fresh.streamable !== v.streamable)
          ? { ...v, exported: fresh.exported, cloud: fresh.cloud, streamable: fresh.streamable, temporary: fresh.temporary } : v
      }))
    }).catch(() => {})
  }, [recoveredTick])

  // Vidéos du cloud ouvertes ou mises en file par l'utilisateur : téléchargées tout de suite, et retirées du
  // PC quand le lecteur se ferme ou quand elles quittent la liste. Celles d'un compte S3 se lisent sans téléchargement.
  const { job } = useStorageJob()
  const [waitingIds, setWaitingIds] = useState(NO_IDS) // demandées, téléchargement pas encore lancé
  const [loadingIds, setLoadingIds] = useState(NO_IDS)
  const [retry, setRetry] = useState(0)
  const sendingRef = useRef(false)
  const usedRef = useRef(false) // le serveur retient des vidéos pour ce lecteur

  const requestDownload = useCallback((videos) => {
    const ids = videos.filter((v) => (isOnlyInCloud(v) && !v.streamable) || v.temporary).map((v) => v.id)
    if (ids.length) setWaitingIds((prev) => new Set([...prev, ...ids]))
  }, [])

  // La vidéo ouverte, et la suivante si l'utilisateur l'a choisie (file ou playlist) : elle sera prête à temps.
  const current = isOpen ? queue[index] : null
  const next = isOpen && queue[index + 1] && !autoIds.has(queue[index + 1].id) ? queue[index + 1] : null
  // Copiée sur l'iPad : lue là-bas si son partage répond, sinon téléchargée depuis le cloud si elle y est aussi.
  const [ipadState, setIpadState] = useState({}) // { id : 'ready' | pourquoi elle ne peut pas être lue }
  const checkIpad = useCallback(async (v) => {
    const r = await api.get(`/ipad/videos/${v.id}`).catch(() => null)
    const ready = !!r?.ready
    setIpadState((prev) => ({ ...prev, [v.id]: ready ? 'ready' : r?.error || 'L’iPad ne répond pas.' }))
    return ready
  }, [])
  const bring = (v) => {
    if (!v) return undefined
    if (!isReadOnIpad(v)) { requestDownload([v]); return undefined }
    let left = false
    checkIpad(v).then((ready) => { if (!ready && !left) requestDownload([v]) })
    return () => { left = true }
  }
  useEffect(() => bring(current), [current?.id])
  useEffect(() => bring(next), [next?.id])
  // Seulement sur l'iPad et il ne répond pas : la lecture démarre dès que son partage est ouvert.
  const waitsIpad = !!current && isReadOnIpad(current) && !current.cloud && !!ipadState[current.id] && ipadState[current.id] !== 'ready'
  useEffect(() => {
    if (!waitsIpad) return undefined
    const timer = setInterval(() => checkIpad(current), 4000)
    return () => clearInterval(timer)
  }, [waitsIpad, current?.id])
  // Lue directement depuis le cloud : son début est demandé d'avance, une fois la vidéo actuelle bien lancée.
  const upcoming = isOpen ? queue[index + 1] : null
  useEffect(() => {
    if (!upcoming?.streamable || !upcoming.exported) return undefined
    const timer = setTimeout(() => api.post(`/videos/${upcoming.id}/prepare`).catch(() => {}), 10000)
    return () => clearTimeout(timer)
  }, [upcoming?.id])

  useEffect(() => {
    if (!isOpen || job || sendingRef.current || !waitingIds.size) return
    // Une à la fois, dans l'ordre de lecture : une vidéo ouverte entre-temps passe devant les autres.
    // Celles retirées de la file ne sont plus demandées.
    const ids = [...queue.slice(Math.max(0, index)), ...queue.slice(0, Math.max(0, index))].map((v) => v.id).filter((id) => waitingIds.has(id)).slice(0, 1)
    if (!ids.length) { setWaitingIds(NO_IDS); return }
    let again
    const sent = () => setWaitingIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))))
    sendingRef.current = true
    usedRef.current = true
    downloadForPlayer(PLAYER_ID, ids)
      .then(() => { setLoadingIds(new Set(ids)); sent() })
      .catch((e) => {
        if (e.status === 409) { again = true; return } // une autre opération est en cours : on attend
        sent()
        toast.error('Téléchargement impossible', { icon: '☁️', detail: e.message })
      })
      .finally(() => {
        sendingRef.current = false
        setTimeout(() => setRetry((n) => n + 1), again ? 3000 : 0)
      })
  }, [isOpen, job, waitingIds, queue, index, retry])

  useEffect(() => { if (!job) setLoadingIds(NO_IDS) }, [job])

  // Donne signe de vie au serveur avec la liste actuelle ; sans nouvelles, il retire les vidéos du PC.
  const queueIds = queue.map((v) => v.id).join()
  useEffect(() => {
    if (!isOpen) return
    const alive = () => {
      if (!usedRef.current || sendingRef.current) return
      api.post(`/player/${PLAYER_ID}/alive`, { ids: queueRef.current.map((v) => v.id) }).then(watchStorageJob).catch(() => {})
    }
    const soon = setTimeout(alive, 1500)
    const timer = setInterval(alive, 60000)
    return () => { clearTimeout(soon); clearInterval(timer) }
  }, [isOpen, queueIds])

  useEffect(() => {
    if (isOpen) return
    setWaitingIds(NO_IDS)
    if (!usedRef.current) return
    usedRef.current = false
    api.post(`/player/${PLAYER_ID}/close`).then(watchStorageJob).catch(() => {})
  }, [isOpen])

  useEffect(() => {
    const leave = () => { if (usedRef.current) navigator.sendBeacon(`/api/player/${PLAYER_ID}/close`) }
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [])

  const openPlayer = useCallback((videos, startIndex, handlers = {}) => {
    setQueue(videos)
    setIndex(startIndex)
    setAutoIds(new Set())
    setPlaylistInfo(handlers.playlist || null)
    setIsOpen(true)
    setMinimized(false)
    setOnVideoUpdated(() => handlers.onVideoUpdated || null)
    setOnVideoDeleted(() => handlers.onVideoDeleted || null)
  }, [])

  // Lecture depuis une liste (bibliothèque) : si l'utilisateur n'a rien mis en file
  // après la vidéo en cours, "À suivre" est rempli avec les `fillCount` vidéos qui
  // suivent `video` dans `list` ; sinon la vidéo est lue tout de suite et la file
  // de l'utilisateur est conservée derrière elle (les ajouts automatiques sont retirés).
  const playFromList = useCallback((video, list, handlers = {}, fillCount = 20) => {
    const userAhead = isOpen
      ? queue.slice(index + 1).filter((v) => !autoIds.has(v.id) && v.id !== video.id)
      : []
    setOnVideoUpdated(() => handlers.onVideoUpdated || null)
    setOnVideoDeleted(() => handlers.onVideoDeleted || null)
    setPlaylistInfo(null)
    if (userAhead.length) {
      const history = queue.slice(0, index + 1)
      setQueue([...history, video, ...userAhead])
      setIndex(history.length)
      setAutoIds(new Set())
      return
    }
    const at = list.findIndex((v) => v.id === video.id)
    const following = at >= 0 ? list.slice(at + 1, at + 1 + fillCount) : []
    setQueue([video, ...following])
    setIndex(0)
    setAutoIds(new Set(following.map((v) => v.id)))
    setIsOpen(true)
    setMinimized(false)
  }, [isOpen, queue, index, autoIds])

  const closePlayer = useCallback(() => {
    setIsOpen(false)
    setMinimized(false)
  }, [])

  const goTo = useCallback((newIndex) => {
    setIndex((prev) => {
      if (newIndex < 0 || newIndex >= queue.length) return prev
      return newIndex
    })
  }, [queue.length])

  // Sans lecteur ouvert, ajouter à la file démarre un mini-lecteur sur ces vidéos
  // (l'ancienne file d'un lecteur fermé est abandonnée).
  const openMiniPlayer = useCallback((videos) => {
    const unique = videos.filter((v, i) => videos.findIndex((o) => o.id === v.id) === i)
    if (!unique.length) return
    setQueue(unique)
    setIndex(0)
    setIsOpen(true)
    setMinimized(true)
    setOnVideoUpdated(null)
    setOnVideoDeleted(null)
    setAutoIds(new Set())
    setPlaylistInfo(null)
  }, [])

  // Une vidéo mise en file par l'utilisateur n'est plus considérée comme automatique.
  const markAsUser = useCallback((videos) => {
    setAutoIds((prev) => {
      if (!videos.some((v) => prev.has(v.id))) return prev
      const next = new Set(prev)
      videos.forEach((v) => next.delete(v.id))
      return next
    })
  }, [])

  // `addToQueue` et `playNext` acceptent une vidéo ou une liste de vidéos (ex. une playlist entière).
  const addToQueue = useCallback((videoOrList) => {
    const videos = Array.isArray(videoOrList) ? videoOrList : [videoOrList]
    requestDownload(videos.filter((v) => !isReadOnIpad(v))) // celles de l'iPad : vérifiées à leur tour
    if (!isOpen) { openMiniPlayer(videos); return }
    const addedIds = new Set(videos.map((v) => v.id))
    setQueue((prev) => {
      // Une vidéo automatique encore à venir est "promue" : retirée de sa place
      // puis réinsérée dans la file utilisateur.
      const base = prev.filter((v, i) => !(i > index && autoIds.has(v.id) && addedIds.has(v.id)))
      // Seules la vidéo en cours et celles à venir comptent : une vidéo déjà lue peut être remise en file.
      const ids = new Set(base.slice(Math.max(0, index)).map((v) => v.id))
      const added = videos.filter((v) => !ids.has(v.id) && ids.add(v.id))
      if (!added.length) return prev
      // Insertion après la file utilisateur, avant les vidéos ajoutées automatiquement.
      const firstAuto = base.findIndex((v, i) => i > index && autoIds.has(v.id) && !addedIds.has(v.id))
      const insertAt = firstAuto === -1 ? base.length : firstAuto
      return [...base.slice(0, insertAt), ...added, ...base.slice(insertAt)]
    })
    markAsUser(videos)
  }, [isOpen, openMiniPlayer, index, autoIds, markAsUser, requestDownload])

  const playNext = useCallback((videoOrList) => {
    const list = Array.isArray(videoOrList) ? videoOrList : [videoOrList]
    requestDownload(list.filter((v) => !isReadOnIpad(v)))
    if (!isOpen) { openMiniPlayer(list); return }
    // La vidéo en cours n'est pas remise juste après elle-même.
    const videos = list.filter((v) => v.id !== queue[index]?.id)
    const ids = new Set(videos.map((v) => v.id))
    setQueue((prev) => {
      // Only dedupe an occurrence ahead of the current index - removing one
      // at/before it would shift `index` off the currently playing item.
      const withoutDuplicateAhead = prev.filter((v, i) => !(ids.has(v.id) && i > index))
      const insertAt = Math.min(index + 1, withoutDuplicateAhead.length)
      return [...withoutDuplicateAhead.slice(0, insertAt), ...videos, ...withoutDuplicateAhead.slice(insertAt)]
    })
    markAsUser(videos)
  }, [queue, index, isOpen, openMiniPlayer, markAsUser, requestDownload])

  // Retire l'élément à la position `at` de la file (jamais la vidéo en cours).
  const removeFromQueue = useCallback((at) => {
    if (at === index || at < 0 || at >= queue.length) return
    setQueue((prev) => prev.filter((_, i) => i !== at))
    if (at < index) setIndex(index - 1)
  }, [index, queue.length])

  // Déplace l'élément de la position `from` vers `to`, en gardant `index`
  // pointé sur la vidéo en cours de lecture.
  const moveInQueue = useCallback((from, to) => {
    if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return
    setQueue((prev) => {
      const next = [...prev]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
    if (from === index) setIndex(to)
    else if (from < index && to >= index) setIndex(index - 1)
    else if (from > index && to <= index) setIndex(index + 1)
  }, [index, queue.length])

  const applyVideoUpdate = useCallback((updated) => {
    setQueue((prev) => prev.map((v) => (v.id === updated.id ? updated : v)))
    onVideoUpdated?.(updated)
  }, [onVideoUpdated])

  const applyVideoDeleted = useCallback((videoId) => {
    onVideoDeleted?.(videoId)
    setIsOpen(false)
  }, [onVideoDeleted])

  return (
    <PlayerContext.Provider value={{
      queue, index, isOpen, minimized, setMinimized, playlistInfo,
      openPlayer, playFromList, closePlayer, goTo, addToQueue, playNext, removeFromQueue, moveInQueue,
      applyVideoUpdate, applyVideoDeleted, waitingIds, loadingIds, ipadState, checkIpad,
    }}>
      {children}
    </PlayerContext.Provider>
  )
}

export function usePlayer() {
  const ctx = useContext(PlayerContext)
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider')
  return ctx
}
