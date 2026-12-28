import { useEffect, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import { ChartCard } from '../components/BarChart'
import VideoProgressChart from '../components/VideoProgressChart'
import CloudStats from '../components/CloudStats'
import PinInput from '../components/PinInput'
import { CountUp, PageHero, Section, StatTile } from '../components/Dash'
import { api, thumbnailUrl } from '../api/client'
import { formatClock } from '../utils'
import { toast } from '../toast'

const WATCH = '#00a888'
const sum = (data = []) => data.reduce((acc, d) => acc + (Number(d.value) || 0), 0)
const values = (data = []) => data.map((d) => Number(d.value) || 0)
const number = (n) => Math.round(n).toLocaleString('fr-FR')
const longTime = (seconds) => {
  const min = Math.floor(seconds / 60)
  return min < 60 ? `${min} min` : `${number(Math.floor(min / 60))} h ${String(min % 60).padStart(2, '0')}`
}

// Classement : miniature, titre et barre proportionnelle ; les trois premières ont une médaille.
function TopVideos({ videos }) {
  const max = Math.max(1, ...values(videos))
  return (
    <ol className="dash-top">
      {videos.map((v, i) => (
        <li key={v.id ?? v.label} className={i < 3 ? `rank-${i + 1}` : ''} style={{ '--i': i }}>
          <span className="dash-rank">{['🥇', '🥈', '🥉'][i] || i + 1}</span>
          {v.id ? <img src={thumbnailUrl(v.id)} alt="" loading="lazy" /> : <span className="dash-top-gone">🎬</span>}
          <div>
            <span className="st-ellipsis" title={v.label}>{v.label}</span>
            <span className="dash-track"><i style={{ width: `${(v.value / max) * 100}%` }} /></span>
          </div>
          <b><CountUp value={v.value} /> <small>min</small></b>
        </li>
      ))}
    </ol>
  )
}

export default function StatsPage() {
  const [stats, setStats] = useState(null)
  const [error, setError] = useState('')
  const [resetOpen, setResetOpen] = useState(false)
  const [resetPin, setResetPin] = useState('')
  const [resetStatus, setResetStatus] = useState('')
  const [resetting, setResetting] = useState(false)

  const reload = () => api.get('/stats/overview').then(setStats).catch((e) => setError(e.message || 'Chargement impossible'))
  useEffect(() => { reload() }, [])

  const confirmReset = async (pinValue) => {
    setResetting(true)
    setResetStatus('')
    try {
      await api.post('/stats/reset', { pin: pinValue })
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

  const hours = stats?.connectionsByHour ?? []
  const busiest = hours.reduce((a, h) => (h.value > (a?.value ?? 0) ? h : a), null)

  return (
    <div className="app">
      <Sidebar />
      <main className="content dash">
        <PageHeader />
        <PageHero icon="📊" title="Statistiques" subtitle="Ton activité et tes habitudes de visionnage">
          <button className="btn-secondary danger-button" onClick={() => { setResetOpen((o) => !o); setResetStatus('') }}>↺ Réinitialiser</button>
        </PageHero>

        {resetOpen && (
          <div className="dash-panel dash-reset">
            <p className="muted-note">Cette action supprime définitivement l’historique des vues et des accès. Confirme avec ton code PIN.</p>
            <PinInput length={4} value={resetPin} onChange={setResetPin} onComplete={confirmReset} error={!!resetStatus} />
            {resetting && <div className="status">...</div>}
            {resetStatus && <div className="cl-error">{resetStatus}</div>}
          </div>
        )}

        {!stats && (error ? <div className="status">{error}</div> : <div className="dash-tiles" aria-label="Chargement">{[0, 1, 2, 3].map((i) => <div key={i} className="dash-skeleton" />)}</div>)}

        {stats && (
          <>
            <div className="dash-tiles">
              <StatTile icon="⏱" label="Temps total regardé" value={stats.totalWatchSeconds} format={longTime} note={`${formatClock(stats.averageWatchSeconds ?? 0)} en moyenne par vue`} spark={values(stats.watchMinutesByDay)} />
              <StatTile icon="👁" label="Vues au total" value={stats.totalVideoViews} note={`${number(stats.todayVideoViews ?? 0)} aujourd’hui`} />
              <StatTile icon="🔌" label="Connexions au total" value={stats.totalAppAccesses} note={`${number(stats.todayAppAccesses ?? 0)} aujourd’hui`} spark={values(stats.connectionsByDay)} />
              <StatTile icon="🎬" label="Vidéos dans la bibliothèque" value={stats.videoProgress?.at(-1)?.total} note={`${number(stats.videoProgress?.at(-1)?.local ?? 0)} sur le PC`} spark={stats.videoProgress?.map((p) => p.total)} />
            </div>

            <Section icon="📈" title="Progression du nombre de vidéos">
              <div className="stats-chart-card"><VideoProgressChart data={stats.videoProgress} /></div>
            </Section>

            <CloudStats />

            {stats.topVideosByWatchTime?.length > 0 && (
              <Section icon="🏆" title="Vidéos les plus regardées" note="en minutes">
                <div className="stats-chart-card"><TopVideos videos={stats.topVideosByWatchTime} /></div>
              </Section>
            )}

            <Section icon="▶️" title="Minutes regardées">
              <div className="stats-grid">
                <ChartCard title="Par jour (30 j)" total={`${number(sum(stats.watchMinutesByDay))} min`} data={stats.watchMinutesByDay} color={WATCH} valueSuffix=" min" />
                <ChartCard title="Par semaine (12 s)" total={`${number(sum(stats.watchMinutesByWeek))} min`} data={stats.watchMinutesByWeek} color={WATCH} valueSuffix=" min" />
              </div>
            </Section>

            <Section icon="🔌" title="Connexions">
              <div className="stats-grid">
                <ChartCard title="Par jour (30 j)" total={number(sum(stats.connectionsByDay))} data={stats.connectionsByDay} />
                <ChartCard title="Par semaine (12 s)" total={number(sum(stats.connectionsByWeek))} data={stats.connectionsByWeek} />
                <ChartCard title="Par mois (12 m)" total={number(sum(stats.connectionsByMonth))} data={stats.connectionsByMonth} />
              </div>
              <div style={{ marginTop: 16 }}>
                <ChartCard title="Selon l’heure (tout l’historique)" total={busiest ? `surtout vers ${busiest.label}` : ''} data={hours} />
              </div>
            </Section>
          </>
        )}
      </main>
    </div>
  )
}
