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

// Petit voyant : vert si la base de données répond.
function DbStatus() {
  const [state, setState] = useState('wait')
  const [tries, setTries] = useState(0)

  useEffect(() => {
    let left = false
    let timer
    const check = async () => {
      let next
      try {
        const slow = new Promise((_, no) => { setTimeout(() => no(new Error('trop long')), 6000) })
        next = (await Promise.race([api.get('/health'), slow])).db ? 'on' : 'off'
      } catch { next = 'off' }
      if (left) return
      setState(next)
      timer = setTimeout(check, next === 'on' ? 20000 : 5000)
    }
    check()
    return () => { left = true; clearTimeout(timer) }
  }, [tries])

  const text = { wait: 'Vérification…', on: 'Base connectée', off: 'Base non connectée' }[state]
  return (
    <button type="button" className={`db-status ${state}`} title={`${text} : cliquer pour revérifier`} onClick={() => { setState('wait'); setTries((n) => n + 1) }}>
      <i aria-hidden="true" /><span role="status">{text}</span>
    </button>
  )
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

      <DbStatus />

      {children}

      <RecentPlaylists />
    </div>
  )
}
