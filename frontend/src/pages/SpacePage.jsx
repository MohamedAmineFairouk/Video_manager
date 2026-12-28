import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import { PageHero } from '../components/Dash'
import SpaceSection from '../components/SpaceSection'

/** Garder le moins de vidéos possible sur le PC : les moins vues partent dans les Drive. */
export default function SpacePage() {
  return (
    <div className="app">
      <Sidebar />
      <main className="content dash">
        <PageHeader />
        <PageHero icon="🧹" title="Libérer le PC" subtitle="Les vidéos les moins vues vont dans tes Drive, et reviennent le temps de les regarder" />
        <SpaceSection />
      </main>
    </div>
  )
}
