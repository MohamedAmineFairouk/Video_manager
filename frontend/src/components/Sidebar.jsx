import { useEffect, useState } from 'react'
import { Link, useRouter } from '../router'
import { api } from '../api/client'

const TILE_ITEMS = [
  { to: '/', label: 'Bibliothèque', icon: '🎬' },
  { to: '/playlists', label: 'Playlists', icon: '🎞️' },
]

// Pages secondaires, sur une ligne repliable sous les tuiles.
const MORE_ITEMS = [
  { to: '/favorites', label: 'Favoris', icon: '♥' },
  { to: '/recently', label: 'Récents', title: 'Récemment vus', icon: '🕘' },
]
const MORE_OPEN_KEY = 'ar44.sidebar.moreOpen'

function MoreLinks({ path }) {
  // Mémorisé : la barre latérale est recréée à chaque changement de page.
  const [open, setOpen] = useState(() => localStorage.getItem(MORE_OPEN_KEY) === '1')
  const hasActive = MORE_ITEMS.some((item) => item.to === path)

  const toggle = () => {
    localStorage.setItem(MORE_OPEN_KEY, open ? '0' : '1')
    setOpen(!open)
  }

  return (
    <div className={`nav-more ${open ? 'open' : ''}`}>
      <div className="nav-more-body">
        <div className="nav-more-row">
          {MORE_ITEMS.map((item) => (
            <Link key={item.to} to={item.to} title={item.title} className={`nav-more-link ${path === item.to ? 'active' : ''}`}>
              <span>{item.icon}</span>{item.label}
            </Link>
          ))}
        </div>
      </div>
      <button
        type="button"
        className={`nav-more-toggle ${hasActive && !open ? 'has-active' : ''}`}
        aria-expanded={open}
        aria-label={open ? 'Réduire' : 'Afficher Favoris et Récemment vus'}
        title={open ? 'Réduire' : 'Afficher Favoris et Récemment vus'}
        onClick={toggle}
      >
        <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true"><path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </div>
  )
}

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
      <MoreLinks path={path} />

      {children}

      <RecentPlaylists />
    </div>
  )
}
