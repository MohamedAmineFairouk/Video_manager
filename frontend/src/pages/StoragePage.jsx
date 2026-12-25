import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import StorageSection from '../components/StorageSection'
import NewVideosButton from '../components/NewVideosModal'

/** Espace disque, cloud, exports et chargement des nouvelles vidéos. */
export default function StoragePage() {
  return (
    <div className="app">
      <Sidebar />
      <main className="content">
        <PageHeader />
        <div className="stats-page-header">
          <h1 className="page-title" style={{ margin: 0 }}>Stockage</h1>
          <NewVideosButton />
        </div>
        <p className="page-subtitle">Ton PC, le cloud et les nouvelles vidéos</p>

        <StorageSection />
      </main>
    </div>
  )
}
