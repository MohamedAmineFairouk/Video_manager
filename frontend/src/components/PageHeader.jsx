import { useRouter } from '../router'
import { useAuth } from '../context/AuthContext'

// En-tête commun des pages : logo, statistiques, déconnexion, puis le contenu propre à la page (ex. recherche).
export default function PageHeader({ children }) {
  const { navigate } = useRouter()
  const { logout } = useAuth()

  const handleLogout = async () => {
    if (!confirm('Êtes-vous sûr de vouloir vous déconnecter ?')) return
    await logout()
    navigate('/login')
  }

  return (
    <div className="brand-row">
      <img src="/2938237.png" alt="icon" className="brand-logo" />
      <span className="brand-name" style={{ fontSize: '2.1rem' }}>Ar44</span>
      <button type="button" className="icon-round-btn" title="Statistiques" onClick={() => navigate('/stats')}>📊</button>
      <button type="button" className="icon-round-btn danger" title="Déconnexion" onClick={handleLogout}>✕</button>
      {children}
    </div>
  )
}
