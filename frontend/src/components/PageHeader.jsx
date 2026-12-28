import { useRouter } from '../router'
import { useAuth } from '../context/AuthContext'

export const PAGES = [
  { to: '/stats', icon: '📊', title: 'Statistiques' },
  { to: '/storage', icon: '💾', title: 'Stockage et cloud' },
  { to: '/space', icon: '🧹', title: 'Libérer le PC' },
  { to: '/organize', icon: '🏷️', title: 'Créateurs et tags' },
  { to: '/settings', icon: '⚙️', title: 'Réglages' },
]

// En-tête commun des pages : logo, pages de gestion, déconnexion, puis le contenu propre à la page (ex. recherche).
export default function PageHeader({ children }) {
  const { path, navigate } = useRouter()
  const { logout } = useAuth()

  const handleLogout = async () => {
    if (!confirm('Êtes-vous sûr de vouloir vous déconnecter ?')) return
    await logout()
    navigate('/login')
  }

  return (
    <div className="brand-row">
      {/* Les icônes sortent du logo vers la droite au survol (ou au clavier, en y entrant avec Tab). */}
      <div className="brand-menu">
        <img src="/2938237.png" alt="icon" className="brand-logo" />
        <span className="brand-name" style={{ fontSize: '2.1rem' }}>Ar44</span>
        <nav className="header-nav">
          {PAGES.map((p) => (
            <button key={p.to} type="button" className={`icon-round-btn ${path === p.to ? 'active' : ''}`} title={p.title} aria-label={p.title} aria-current={path === p.to ? 'page' : undefined} onClick={() => navigate(p.to)}>{p.icon}</button>
          ))}
          <button type="button" className="icon-round-btn danger" title="Déconnexion" onClick={handleLogout}>✕</button>
        </nav>
      </div>
      {children}
    </div>
  )
}
