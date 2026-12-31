import { useCallback, useEffect, useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import { PageHero } from '../components/Dash'
import CloudCard from '../components/CloudCard'
import CloudQueue from '../components/CloudQueue'
import CloudSchedule from '../components/CloudSchedule'
import NewVideosButton from '../components/NewVideosModal'
import PlacementTable from '../components/PlacementTable'
import PlacementTiers from '../components/PlacementTiers'
import SyncPanel from '../components/SyncPanel'
import { CloudGauge, DiskGauge, JobBanner } from '../components/StorageBits'
import { api } from '../api/client'
import { useStorageJob } from '../storageJob'
import { formatBytes } from '../utils'

/** Où est rangée chaque vidéo (PC, iPad, Drive) d'après sa note, place libre et comptes cloud. */
export default function StoragePage() {
  const { job, finishedCount, sentCount } = useStorageJob()
  const [plan, setPlan] = useState(null)
  const [disk, setDisk] = useState(null)
  const [cloud, setCloud] = useState(null)
  const [tier, setTier] = useState(null) // place prévue affichée dans le tableau, null = toutes
  const [error, setError] = useState('')
  const [limitsTick, setLimitsTick] = useState(0) // tailles changées : la liste proposée aussi

  const load = useCallback(() => Promise.all([api.get('/placement'), api.get('/storage/overview')])
    .then(([p, d]) => { setPlan(p); setDisk(d); setError('') })
    .catch((e) => setError(e.message || 'Chargement impossible')), [])
  const loadCloud = useCallback(() => api.get('/cloud/status').then(setCloud).catch(() => {}), [])
  useEffect(() => { load(); loadCloud() }, [load, loadCloud, finishedCount, sentCount])

  const cloudReady = !!cloud?.connected && cloud.keySaved && !cloud.keyMissing && !cloud.error
  const accounts = (cloud?.accounts || []).filter((a) => a.connected && !a.error)
  const alerts = disk ? [
    disk.missing.count > 0 && `⚠ ${disk.missing.count} vidéo(s) sans fichier`,
    disk.orphans.count > 0 && `❔ ${disk.orphans.count} fichier(s) inconnu(s) dans le dossier des vidéos (${formatBytes(disk.orphans.bytes)})`,
    disk.trash.count > 0 && `🗑 ${formatBytes(disk.trash.bytes)} dans a_supprimer, à vider toi-même`,
  ].filter(Boolean) : []

  return (
    <div className="app">
      <Sidebar />
      <main className="content dash">
        <PageHeader />
        <PageHero icon="💾" title="Rangement" subtitle="Les mieux notées sur le PC, les suivantes sur l’iPad, le reste dans tes Drive">
          <NewVideosButton />
        </PageHero>

        {error && <div className="status">{error}</div>}
        {!plan && !error && <div className="st-loading"><span className="st-job-spinner" /> Calcul du rangement…</div>}
        {plan && disk && (
          <div className="st-root">
            <JobBanner job={job} />
            <CloudQueue />
            <PlacementTiers plan={plan} tier={tier} onTier={setTier} onPlan={setPlan} onLimits={() => setLimitsTick((n) => n + 1)} />

            <SyncPanel refresh={`${limitsTick}-${finishedCount}-${sentCount}`} onChanged={load} />
            {cloudReady && <CloudSchedule accounts={cloud.accounts} />}

            <div className="st-disks">
              <DiskGauge title="Ce PC" icon="💻" disk={disk.videosDisk} segments={[{ key: 'lib', label: 'Vidéos', bytes: disk.library.bytes, cls: 'lib' }]} />
              {cloudReady && accounts.map((a) => <CloudGauge key={a.slot} account={a} title="Google Drive" />)}
            </div>
            {alerts.length > 0 && <p className="st-muted pl-alerts" title={disk.trash.path}>{alerts.join(' · ')}</p>}

            <PlacementTable plan={plan} tier={tier} cloudReady={cloudReady} busy={!!job} />

            <details className="accordion pl-accounts" open={!!cloud && !cloudReady}>
              <summary>☁ Comptes Google Drive</summary>
              <div className="accordion-body">
                <CloudCard status={cloud} onStatus={setCloud} onRefresh={loadCloud} />
              </div>
            </details>
          </div>
        )}
      </main>
    </div>
  )
}
