import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import { PageHero } from '../components/Dash'
import StorageSection from '../components/StorageSection'
import NewVideosButton from '../components/NewVideosModal'

/** Espace disque, cloud, exports et chargement des nouvelles vidéos. */
export default function StoragePage() {
  return (
    <div className="app">
      <Sidebar />
      <main className="content dash">
        <PageHeader />
        <PageHero icon="💾" title="Stockage et cloud" subtitle="Ton PC, tes comptes Google Drive et les nouvelles vidéos">
          <NewVideosButton />
        </PageHero>

        <StorageSection />
      </main>
    </div>
  )
}
