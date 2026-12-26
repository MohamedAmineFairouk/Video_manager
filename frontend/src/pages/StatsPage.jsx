import { useEffect, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import BarChart from '../components/BarChart'
import VideoProgressChart from '../components/VideoProgressChart'
import PinInput from '../components/PinInput'
import { api } from '../api/client'
import { formatClock } from '../utils'
import { toast } from '../toast'

function StatCard({ label, value }) {
  return (
    <div className="video-card" style={{ padding: 14 }}>
      <div className="section-title" style={{ marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color: 'rgb(var(--c-p-pale))' }}>{value}</div>
    </div>
  )
}

function sum(data) {
  return data.reduce((acc, d) => acc + (Number(d.value) || 0), 0)
}

export default function StatsPage() {
  const [stats, setStats] = useState(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetPin, setResetPin] = useState('')
  const [resetStatus, setResetStatus] = useState('')
  const [resetting, setResetting] = useState(false)

  const reload = () => api.get('/stats/overview').then(setStats).catch(() => {})
  useEffect(() => { reload() }, [])

  const confirmReset = async (pinValue) => {
    setResetting(true)
    setResetStatus('')
    try {
      await api.post('/stats/reset', { pin: pinValue })
      setResetStatus('Statistiques réinitialisées ✔')
      toast.success('Statistiques réinitialisées', { icon: '📊' })
      setResetPin('')
      setResetOpen(false)
      reload()
    } catch (err) {
      setResetStatus(err.message || 'Code incorrect')
      setResetPin('')
    } finally {
      setResetting(false)
    }
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="content">
        <PageHeader />
        <div className="stats-page-header">
          <h1 className="page-title" style={{ margin: 0 }}>Statistiques</h1>
          <button className="btn-secondary danger-button" style={{ width: 'auto' }} onClick={() => setResetOpen((o) => !o)}>
            Réinitialiser les compteurs
          </button>
        </div>
        <p className="page-subtitle">Ton activité et tes habitudes de visionnage</p>

        {resetOpen && (
          <div className="host-box" style={{ maxWidth: 420, marginBottom: 20, borderColor: 'rgba(239,68,68,0.4)' }}>
            <p className="muted-note" style={{ marginTop: 0 }}>
              Cette action supprime définitivement l'historique des vues et des accès. Confirme avec ton code PIN.
            </p>
            <PinInput length={4} value={resetPin} onChange={setResetPin} onComplete={confirmReset} error={resetStatus && !resetStatus.includes('✔')} />
            {resetting && <div className="status">...</div>}
            {resetStatus && (
              <div className="status" style={{ color: resetStatus.includes('✔') ? '#4ade80' : '#f87171' }}>{resetStatus}</div>
            )}
          </div>
        )}

        {!stats && <div className="status">Chargement...</div>}

        {stats && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 28 }}>
              <StatCard label="Temps total regardé" value={formatClock(stats.totalWatchSeconds ?? 0)} />
              <StatCard label="Durée moyenne / vue" value={formatClock(stats.averageWatchSeconds ?? 0)} />
              <StatCard label="Vues aujourd'hui" value={stats.todayVideoViews ?? 0} />
              <StatCard label="Connexions aujourd'hui" value={stats.todayAppAccesses ?? 0} />
            </div>

            <div className="stats-section">
              <h2 className="stats-section-title">📈 Progression du nombre de vidéos</h2>
              <div className="stats-chart-card">
                <VideoProgressChart data={stats.videoProgress} />
              </div>
            </div>

            <div className="stats-section">
              <h2 className="stats-section-title">🕒 Quand je me connecte (par heure, historique complet)</h2>
              <div className="stats-chart-card">
                <BarChart data={stats.connectionsByHour} color="rgb(var(--c-s))" height={130} />
              </div>
            </div>

            <div className="stats-section">
              <h2 className="stats-section-title">🔌 Connexions</h2>
              <div className="stats-grid">
                <div className="stats-chart-card">
                  <div className="stats-chart-card-header">
                    <span className="stats-chart-card-title">Par jour (30j)</span>
                    <span className="stats-chart-card-total">{sum(stats.connectionsByDay ?? [])} total</span>
                  </div>
                  <BarChart data={stats.connectionsByDay} color="rgb(var(--c-a))" />
                </div>
                <div className="stats-chart-card">
                  <div className="stats-chart-card-header">
                    <span className="stats-chart-card-title">Par semaine (12s)</span>
                    <span className="stats-chart-card-total">{sum(stats.connectionsByWeek ?? [])} total</span>
                  </div>
                  <BarChart data={stats.connectionsByWeek} color="rgb(var(--c-a))" />
                </div>
                <div className="stats-chart-card">
                  <div className="stats-chart-card-header">
                    <span className="stats-chart-card-title">Par mois (12m)</span>
                    <span className="stats-chart-card-total">{sum(stats.connectionsByMonth ?? [])} total</span>
                  </div>
                  <BarChart data={stats.connectionsByMonth} color="rgb(var(--c-a))" />
                </div>
              </div>
            </div>

            <div className="stats-section">
              <h2 className="stats-section-title">▶️ Minutes regardées</h2>
              <div className="stats-grid">
                <div className="stats-chart-card">
                  <div className="stats-chart-card-header">
                    <span className="stats-chart-card-title">Par jour (30j)</span>
                    <span className="stats-chart-card-total">{sum(stats.watchMinutesByDay ?? [])} min</span>
                  </div>
                  <BarChart data={stats.watchMinutesByDay} color="#22d493" valueSuffix=" min" />
                </div>
                <div className="stats-chart-card">
                  <div className="stats-chart-card-header">
                    <span className="stats-chart-card-title">Par semaine (12s)</span>
                    <span className="stats-chart-card-total">{sum(stats.watchMinutesByWeek ?? [])} min</span>
                  </div>
                  <BarChart data={stats.watchMinutesByWeek} color="#22d493" valueSuffix=" min" />
                </div>
              </div>
            </div>

            {Array.isArray(stats.topVideosByWatchTime) && stats.topVideosByWatchTime.length > 0 && (
              <div className="stats-section">
                <h2 className="stats-section-title">🏆 Top vidéos (minutes regardées)</h2>
                <div className="stats-chart-card">
                  <BarChart data={stats.topVideosByWatchTime} color="#facc15" valueSuffix=" min" height={160} />
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
