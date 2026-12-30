import { useMemo, useState } from 'react'

export const UNKNOWN_CREATOR = '__unknown__'

// Où se trouve la vidéo : deux questions qui se combinent. Dans quel cloud (un seul au plus : Drive, S3 ou aucun),
// et son fichier est-il sur ce PC. exported = plus sur ce PC ; streamable = son cloud est un S3.
const LOCATIONS = {
  cloud: {
    drive: (v) => !!v.cloud && !v.streamable,
    s3: (v) => !!v.cloud && !!v.streamable,
    none: (v) => !v.cloud,
  },
  pc: {
    yes: (v) => !v.exported,
    no: (v) => !!v.exported,
  },
  ipad: {
    yes: (v) => !!v.ipad,
  },
}
const ANYWHERE = { cloud: null, pc: null, ipad: null }
const isAt = (v, where) => Object.entries(where).every(([group, key]) => !key || LOCATIONS[group][key](v))

// Filtres partagés (bibliothèque, playlists) : tri, créateurs, tags, étoiles,
// archivées et recherche texte. `onFilterChange` est appelé à chaque changement de filtre
// (ex. revenir à la page 1). Le tri 'none' conserve l'ordre d'origine de la liste.
export default function useVideoFilters(videos, { defaultSort = 'note-desc', defaultArchived = 'show', onFilterChange } = {}) {
  const [sort, setSort] = useState(defaultSort)
  // Créateurs à choix multiple ("au moins un" par défaut). Tags : une vidéo doit les avoir tous.
  const [creatorFilter, setCreatorFilter] = useState([])
  const [creatorMatch, setCreatorMatch] = useState('any')
  const [tagFilter, setTagFilter] = useState([])
  const [levelFilter, setLevelFilter] = useState(null) // 1..5, inverted scale like the star UI
  // 'hide' = masque les archivées, 'show' = affiche toutes (archivées incluses),
  // 'only' = n'affiche que les archivées. Le bouton 📦 fait défiler ces 3 états au clic.
  const [archivedFilter, setArchivedFilter] = useState(defaultArchived)
  const [locationFilter, setLocationFilter] = useState(ANYWHERE) // un choix par groupe de LOCATIONS, null = peu importe
  const [search, setSearch] = useState('')

  const changed = (setter) => (value) => { setter(value); onFilterChange?.() }

  // Nombre de vidéos par créateur (compté sur l'ensemble des vidéos, indépendamment
  // des filtres actifs). Sans recherche, le menu ne liste que ceux ayant plus de 5 vidéos.
  const { creatorCounts, unknownCreatorCount } = useMemo(() => {
    const counts = new Map()
    let unknown = 0
    videos.forEach((v) => {
      if (!v.creators?.length) unknown++
      ;(v.creators || []).forEach((c) => counts.set(c, (counts.get(c) || 0) + 1))
    })
    return { creatorCounts: counts, unknownCreatorCount: unknown }
  }, [videos])

  const creatorExtraOptions = useMemo(
    () => [{ value: UNKNOWN_CREATOR, label: 'UKWN', count: unknownCreatorCount }],
    [unknownCreatorCount]
  )

  // Tous les filtres sauf l'emplacement, pour compter ce que donnerait chacun de ses choix.
  const beforeLocation = useMemo(() => {
    let list = videos
    if (creatorFilter.length > 0) {
      // UKWN = vidéo sans créateur
      const hasCreator = (v, c) => (c === UNKNOWN_CREATOR ? !v.creators?.length : !!v.creators?.includes(c))
      list = list.filter((v) => (creatorMatch === 'all'
        ? creatorFilter.every((c) => hasCreator(v, c))
        : creatorFilter.some((c) => hasCreator(v, c))))
    }
    if (tagFilter.length > 0) {
      list = list.filter((v) => {
        const videoTags = v.tags || []
        return tagFilter.every((t) => videoTags.includes(t))
      })
    }
    // Filtre "jusqu'à N étoiles" : N étoiles choisies = vidéos de 1 à N étoiles.
    // sourceIndex est inversé (1 = 5 étoiles ... 5 = 1 étoile) ; une valeur absente compte
    // comme 5 étoiles, comme à l'affichage (levelToFilledStars).
    if (levelFilter) {
      list = list.filter((v) => {
        const level = v.sourceIndex >= 1 && v.sourceIndex <= 5 ? v.sourceIndex : 1
        return level >= levelFilter
      })
    }
    if (archivedFilter === 'hide') list = list.filter((v) => !v.archived)
    else if (archivedFilter === 'only') list = list.filter((v) => v.archived)

    const query = search.trim().toLowerCase()
    if (query) {
      list = list.filter((v) => {
        const title = (v.title || '').toLowerCase()
        const inCreators = (v.creators || []).some((c) => c.toLowerCase().includes(query))
        const inTags = (v.tags || []).some((t) => t.toLowerCase().includes(query))
        return title.includes(query) || inCreators || inTags
      })
    }

    const sorted = [...list]
    switch (sort) {
      case 'note-desc': sorted.sort((a, b) => b.note - a.note || b.viewCount - a.viewCount); break
      case 'note-asc': sorted.sort((a, b) => a.note - b.note || a.viewCount - b.viewCount); break
      case 'last-seen': sorted.sort((a, b) => (b.lastWatchedAt || '').localeCompare(a.lastWatchedAt || '')); break
      case 'name-asc': sorted.sort((a, b) => (a.title || '').localeCompare(b.title || '')); break
      case 'name-desc': sorted.sort((a, b) => (b.title || '').localeCompare(a.title || '')); break
      case 'recent': sorted.sort((a, b) => (b.id || 0) - (a.id || 0)); break
      case 'oldest': sorted.sort((a, b) => (a.id || 0) - (b.id || 0)); break
      // À nombre de vues égal, les meilleures étoiles d'abord (sourceIndex inversé).
      case 'longest': sorted.sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0)); break
      case 'most-viewed': sorted.sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0) || (a.sourceIndex || 0) - (b.sourceIndex || 0)); break
      case 'least-viewed': sorted.sort((a, b) => (a.viewCount || 0) - (b.viewCount || 0) || (a.sourceIndex || 0) - (b.sourceIndex || 0)); break
      // sourceIndex is stored inverted (1 = 5 stars/best ... 5 = 1 star/worst), see utils.js levelToFilledStars
      case 'level-desc': sorted.sort((a, b) => (a.sourceIndex || 0) - (b.sourceIndex || 0)); break
      case 'level-asc': sorted.sort((a, b) => (b.sourceIndex || 0) - (a.sourceIndex || 0)); break
      default: break
    }
    return sorted
  }, [videos, creatorFilter, creatorMatch, tagFilter, levelFilter, archivedFilter, search, sort])

  const locationCounts = useMemo(
    () => Object.fromEntries(Object.entries(LOCATIONS).map(([group, choices]) => [group, Object.fromEntries(
      Object.keys(choices).map((key) => [key, beforeLocation.filter((v) => isAt(v, { ...locationFilter, [group]: key })).length])
    )])),
    [beforeLocation, locationFilter]
  )
  const filtered = useMemo(
    () => beforeLocation.filter((v) => isAt(v, locationFilter)),
    [beforeLocation, locationFilter]
  )

  // Vrai quand la liste affichée est exactement la liste d'origine (aucun filtre, tri d'origine).
  const isUnfiltered = sort === 'none' && creatorFilter.length === 0 && tagFilter.length === 0
    && !levelFilter && archivedFilter === 'show' && !Object.values(locationFilter).some(Boolean) && !search.trim()

  // Nombre de filtres actifs (hors tri et recherche) et présence d'un réglage à réinitialiser.
  const activeCount = (creatorFilter.length > 0) + (tagFilter.length > 0) + !!levelFilter
    + (archivedFilter !== defaultArchived) + Object.values(locationFilter).filter(Boolean).length
  const canReset = activeCount > 0 || sort !== defaultSort

  const resetFilters = () => {
    setCreatorFilter([]); setCreatorMatch('any'); setTagFilter([]); setLevelFilter(null)
    setArchivedFilter(defaultArchived); setLocationFilter(ANYWHERE); setSort(defaultSort); onFilterChange?.()
  }

  const toggleTagFilter = (tag) => {
    setTagFilter((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
    onFilterChange?.()
  }

  const cycleArchivedFilter = () => {
    setArchivedFilter((prev) => (prev === 'hide' ? 'show' : prev === 'show' ? 'only' : 'hide'))
    onFilterChange?.()
  }

  return {
    videos, filtered, isUnfiltered, activeCount, canReset, creatorCounts, creatorExtraOptions,
    sort, setSort,
    creatorFilter, setCreatorFilter: changed(setCreatorFilter),
    creatorMatch, setCreatorMatch: changed(setCreatorMatch),
    tagFilter, toggleTagFilter,
    levelFilter, setLevelFilter: changed(setLevelFilter),
    archivedFilter, cycleArchivedFilter,
    locationFilter, setLocationFilter: changed(setLocationFilter), locationCounts,
    search, setSearch: changed(setSearch),
    resetFilters,
  }
}
