import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { useStorageJob, watchStorageJob } from '../storageJob'
import { formatDollars, monthlyCost } from '../cloudCost'
import { ChartCard } from './BarChart'
import { leastLoaded } from './CloudTarget'
import { CountUp, Ring, Section, StatTile } from './Dash'
import FreeTier from './FreeTier'
import { formatSpeed } from './CloudQueue'
import Placement from './Placement'
import { formatBytes } from './StorageSection'

const UP = 'rgb(var(--c-a))'
const DOWN = '#338ced'
const round = (n) => Math.round(n * 10) / 10
const mo = (bytes) => round(bytes / 1024 ** 2)
const perSecond = (n) => (n > 0 ? formatSpeed(n) : '–')

// Une direction du flux : des points circulent sur le fil tant que des données passent, plus vite si le débit monte.
function Wire({ way, label, speed, note }) {
  const on = speed > 0
  return (
    <div className={`flow-wire ${way} ${on ? 'on' : ''}`} style={{ '--t': `${on ? Math.max(0.7, 2.6 - speed / (4 * 1024 ** 2)) : 0}s` }}>
      <span className="flow-label"><i />{way === 'up' ? '↑' : '↓'} {label}</span>
      <b>{on ? <CountUp value={speed} format={formatSpeed} /> : 'au repos'}</b>
      <div className="flow-line" aria-hidden="true">{on && [0, 1, 2, 3].map((i) => <i key={i} style={{ '--n': i }} />)}</div>
      <small className="st-muted">{note}</small>
    </div>
  )
}

/** Flux avec le cloud : vitesse du moment, volumes par jour, vitesse selon l'heure, état de chaque compte. */
export default function CloudStats() {
  const { queue, finishedCount, sentCount } = useStorageJob()
  const [stats, setStats] = useState(null)
  const [accounts, setAccounts] = useState([])
  const [places, setPlaces] = useState(null)
  const active = !!queue && (queue.speed.up > 0 || queue.speed.down > 0)

  useEffect(() => { watchStorageJob() }, [])
  useEffect(() => {
    const load = () => api.get('/cloud/stats').then(setStats).catch(() => {})
    load()
    if (!active) return undefined
    const id = setInterval(load, 10000)
    return () => clearInterval(id)
  }, [active, finishedCount, sentCount])
  useEffect(() => { api.get('/storage/overview').then((o) => setPlaces(o.places)).catch(() => {}) }, [finishedCount, sentCount])
  useEffect(() => { api.get('/cloud/status').then((s) => setAccounts(s.accounts || [])).catch(() => {}) }, [finishedCount, sentCount])

  if (!stats || (!accounts.length && !stats.up.bytes && !stats.down.bytes)) return null
  const { up, down, today } = stats
  const days = (way) => stats.days.map((d) => ({ label: `${d.date.slice(8)}/${d.date.slice(5, 7)}`, value: mo(d[way]) }))
  const hours = (way) => stats.hours.map((h) => ({ label: `${h.hour}h`, value: mo(h[way]) }))
  const total = (way) => formatBytes(stats.days.reduce((a, d) => a + d[way], 0))
  const best = stats.hours.reduce((a, h) => (h.up > a.up ? h : a), stats.hours[0])
  const flow = Object.fromEntries(stats.accounts.map((a) => [a.slot, a]))
  const failures = up.failures + down.failures

  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`
  const usable = accounts.filter((a) => a.connected && !a.error)
  const lightest = usable.filter((a) => a.kind !== 's3').length > 1 ? leastLoaded(accounts) : null

  return (
    <>
    {places && <Placement places={places} />}
    <Section icon="☁️" title="Flux avec le cloud" note={failures ? `⚠ ${plural(failures, 'échec')}` : null}>
      <div className={`stats-chart-card flow ${active ? 'live' : ''}`}>
        <div className="flow-end"><span aria-hidden="true">🖥</span><b>Ce PC</b></div>
        <div className="flow-wires">
          <Wire way="up" label="Envoi" speed={queue?.speed.up ?? 0} note={`moyenne ${perSecond(up.speed)} · max ${perSecond(up.peak)}`} />
          <Wire way="down" label="Réception" speed={queue?.speed.down ?? 0} note={`moyenne ${perSecond(down.speed)} · max ${perSecond(down.peak)}`} />
        </div>
        <div className="flow-end cloud"><span aria-hidden="true">☁</span><b>{usable.length ? plural(usable.length, 'compte') : 'Déconnecté'}</b></div>
      </div>
      <div className="dash-tiles">
        <StatTile icon="📤" label="Envoyé aujourd’hui" value={today.up.bytes} format={formatBytes} spark={stats.days.map((d) => d.up)} />
        <StatTile icon="📥" label="Reçu aujourd’hui" value={today.down.bytes} format={formatBytes} spark={stats.days.map((d) => d.down)} />
        <StatTile icon="🚀" label="Envoyé depuis le début" value={up.bytes} format={formatBytes} note={plural(up.files, 'vidéo')} />
        <StatTile icon="📦" label="Reçu depuis le début" value={down.bytes} format={formatBytes} note={plural(down.files, 'vidéo')} />
      </div>
      <div className="cs-charts">
        <ChartCard title="Envoyé par jour (30 j)" total={total('up')} data={days('up')} color={UP} valueSuffix=" Mo" />
        <ChartCard title="Reçu par jour (30 j)" total={total('down')} data={days('down')} color={DOWN} valueSuffix=" Mo" />
        <ChartCard title="Vitesse d’envoi selon l’heure" total={best.up > 0 ? `meilleure à ${best.hour}h` : ''} data={hours('up')} color={UP} valueSuffix=" Mo/s" />
        <ChartCard title="Vitesse de réception selon l’heure" total="" data={hours('down')} color={DOWN} valueSuffix=" Mo/s" />
      </div>
      {accounts.length > 0 && (
        <div className="dash-accounts">
          {accounts.map((a) => {
            const cost = monthlyCost(a, flow[a.slot]?.monthDown)
            const pct = a.limit > 0 ? (a.used / a.limit) * 100 : null
            return (
              <div key={a.slot} className={`stats-chart-card dash-account ${a.error || !a.connected ? 'off' : ''}`}>
                {pct != null ? <Ring pct={pct} level={pct > 90 ? 'danger' : pct > 75 ? 'warn' : ''} size={84} /> : <span className="dash-hero-icon" aria-hidden="true">{a.kind === 's3' ? '📡' : '☁'}</span>}
                <div>
                  <b className="st-ellipsis" title={a.label}>{a.label}</b>
                  {a.kind === 's3' && <span className="st-loc cloud cl-lightest">📡 S3 · streaming</span>}
                  {a === lightest && <span className="st-loc ok cl-lightest">⚖ le moins chargé</span>}
                  {a.limit > 0 && <small>{formatBytes(a.used)} utilisés sur {formatBytes(a.limit)}</small>}
                  <small>{plural(a.videos, 'vidéo')} · {formatBytes(a.bytes)}</small>
                  <small>↑ {formatBytes(flow[a.slot]?.up.bytes)} · ↓ {formatBytes(flow[a.slot]?.down.bytes)}</small>
                  {a.kind === 's3' && <small title="Ce que B2 compte comme téléchargement : lectures et récupérations">Lu ce mois-ci : {formatBytes(flow[a.slot]?.monthDown)}{cost && ` · gratuit jusqu’à ${formatBytes(cost.freeReading)}`}</small>}
                  <FreeTier account={a} />
                  {cost && <small title="Estimation au prix public de B2, hors taxes. La facture de Backblaze fait foi.">Coût estimé : <b>{formatDollars(cost.storage + cost.reading)}</b> par mois</small>}
                  {(a.error || !a.connected) && <small className="cl-error">{a.error || 'Déconnecté'}</small>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Section>
    </>
  )
}
