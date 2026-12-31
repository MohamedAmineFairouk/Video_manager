import { useEffect, useState } from 'react'
import { Link, useRouter } from '../router'
import { api } from '../api/client'

const TILE_ITEMS = [
  { to: '/', label: 'Bibliothèque', icon: '🎬' },
  { to: '/playlists', label: 'Playlists', icon: '🎞️' },
]

function RecentPlaylists() {
  const [playlists, setPlaylists] = useState([])

  useEffect(() => {
    api.get('/playlists').then((all) => setPlaylists(all.slice(0, 5))).catch(() => {})
  }, [])

  if (playlists.length === 0) return null

  return (
    <div className="sidebar-playlists">
      <div className="sidebar-playlists-header">
        <span className="section-title" style={{ margin: 0 }}>Playlists récentes</span>
        <Link to="/playlists" className="sidebar-playlists-more">Voir tout</Link>
      </div>
      <div className="sidebar-playlists-list">
        {playlists.map((p) => (
          <Link key={p.id} to={`/playlists/${p.id}`} className="sidebar-playlist-item">
            <span className="sidebar-playlist-thumb">
              {p.thumbnailUrls?.[0]
                ? <img src={p.thumbnailUrls[0]} alt="" />
                : <span>🎞️</span>}
            </span>
            <span className="sidebar-playlist-info">
              <span className="sidebar-playlist-name">{p.name}</span>
              <span className="sidebar-playlist-count">{p.videoCount} vidéo(s)</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  )
}

// Petit voyant : vert ou rouge selon check ({ ok, text }, ou null pour ne rien montrer), revérifié tout seul.
function Light({ check, every, waiting, failed }) {
  const [state, setState] = useState({ on: 'wait', text: waiting })
  const [tries, setTries] = useState(0)

  useEffect(() => {
    let left = false
    let timer
    const run = async () => {
      let next
      try {
        const slow = new Promise((_, no) => { setTimeout(() => no(new Error('trop long')), 6000) })
        const r = await Promise.race([check(), slow])
        next = r && { on: r.ok ? 'on' : 'off', text: r.text }
      } catch { next = { on: 'off', text: failed } }
      if (left) return
      setState(next)
      timer = setTimeout(run, next?.on === 'on' ? every : 5000)
    }
    run()
    return () => { left = true; clearTimeout(timer) }
  }, [tries, check, every, failed])

  if (!state) return null
  return (
    <button type="button" className={`db-status ${state.on}`} title={`${state.text} : cliquer pour revérifier`} onClick={() => { setState({ on: 'wait', text: waiting }); setTries((n) => n + 1) }}>
      <i aria-hidden="true" /><span role="status">{state.text}</span>
    </button>
  )
}

const checkDb = async () => {
  const ok = (await api.get('/health')).db
  return { ok, text: ok ? 'Base connectée' : 'Base non connectée' }
}

// Pas de voyant tant que l'adresse de l'iPad n'est pas renseignée.
const checkIpad = async () => {
  const s = await api.get('/ipad/link')
  return s.known ? { ok: s.online, text: s.online ? `iPad connecté (${s.cable ? 'câble' : 'Wi-Fi'})` : 'iPad non connecté' } : null
}

export default function Sidebar({ children }) {
  const { path } = useRouter()

  return (
    <div className="sidebar">
      <div className="nav-tile-grid">
        {TILE_ITEMS.map((item) => (
          <Link key={item.to} to={item.to} className={`nav-tile ${path === item.to ? 'active' : ''}`}>
            <span className="nav-tile-bubble">{item.icon}</span>
            <span className="nav-tile-label">{item.label}</span>
          </Link>
        ))}
      </div>

      <div className="db-lights">
        <Light check={checkDb} every={20000} waiting="Base…" failed="Base non connectée" />
        <Light check={checkIpad} every={5000} waiting="iPad…" failed="iPad non connecté" />
      </div>

      {children}

      <RecentPlaylists />
    </div>
  )
}
