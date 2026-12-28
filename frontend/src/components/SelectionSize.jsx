import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { formatBytes } from './StorageSection'

// Tailles partagées entre les deux affichages de la sélection, relues au plus toutes les 10 s.
let cache = { at: 0, promise: null }
function loadSizes() {
  if (!cache.promise || Date.now() - cache.at > 10000) {
    cache = { at: Date.now(), promise: api.get('/storage/sizes').catch(() => { cache.promise = null; return {} }) }
  }
  return cache.promise
}

// Poids total des vidéos sélectionnées (rien tant qu'il est inconnu). À monter seulement quand il y a une sélection.
export default function SelectionSize({ videos, selected }) {
  const [sizes, setSizes] = useState(null)
  useEffect(() => {
    let alive = true
    loadSizes().then((s) => alive && setSizes(s || {}))
    return () => { alive = false }
  }, [])

  const total = sizes ? videos.reduce((sum, v) => sum + (selected.has(v.id) ? sizes[v.id] || 0 : 0), 0) : 0
  return total > 0 ? <small className="selection-size" title="Taille de la sélection">{formatBytes(total)}</small> : null
}
