import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api/client'
import { formatDuration } from '../utils'
import { toast } from '../toast'
import { formatBytes } from './StorageSection'
import { requestClipNotificationPermission } from './ClipJobsTray'
import { isRunning, startNewVideosImport, useNewVideosJob } from '../newVideosJob'

export const previewUrl = (f) => `/api/new-videos/preview?name=${encodeURIComponent(f.name)}&v=${f.modifiedAt}`
const plural = (n) => (n > 1 ? 's' : '')

function JobItem({ item }) {
  const pct = Math.round((item.progress || 0) * 100)
  return (
    <div className={`nv-job-item ${item.status}`}>
      <div className="nv-job-row">
        <span className="nv-name" title={item.name}>{item.name}</span>
        <span className="nv-job-state">
          {item.status === 'waiting' && '⏳ En attente'}
          {item.status === 'running' && `${item.step || 'Préparation'}… ${pct} %`}
          {item.status === 'done' && `✔ ${item.title}`}
          {item.status === 'error' && '✕ Non chargée'}
        </span>
      </div>
      {item.status === 'running' && <div className="nv-bar"><span style={{ width: `${pct}%` }} /></div>}
      {item.error && <span className="nv-note err">{item.error}. L’original est toujours dans le dossier.</span>}
      {item.warning && <span className="nv-note">⚠ {item.warning}</span>}
    </div>
  )
}

// Gestion des vidéos déposées dans new_videos, dans le style du régulateur de son.
function NewVideosModal({ onClose }) {
  const job = useNewVideosJob()
  const running = isRunning(job)
  const [folder, setFolder] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [starting, setStarting] = useState(false)
  const boxRef = useRef(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await api.get('/new-videos')
      setFolder(next)
      setError('')
      const ready = new Set(next.files.filter((f) => !f.problem).map((f) => f.name))
      setSelected((prev) => new Set([...prev].filter((n) => ready.has(n))))
    } catch (e) {
      setError(e.message || 'Lecture du dossier impossible')
    } finally {
      setLoading(false)
    }
  }, [])

  // À l'ouverture, puis à chaque vidéo terminée (elle quitte le dossier).
  const finishedCount = job ? job.done + job.failed : 0
  useEffect(() => { load() }, [load, finishedCount, job?.id])

  useEffect(() => {
    boxRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const files = folder?.files || []
  const ready = files.filter((f) => !f.problem)
  const chosen = ready.filter((f) => selected.has(f.name))
  const chosenBytes = chosen.reduce((a, f) => a + f.size, 0)
  const allSelected = ready.length > 0 && chosen.length === ready.length
  const toggle = (name) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(name)) next.delete(name); else next.add(name)
    return next
  })

  const start = async () => {
    setStarting(true)
    requestClipNotificationPermission()
    try {
      await startNewVideosImport(chosen.map((f) => f.name))
      setSelected(new Set())
      load()
    } catch (e) {
      toast.error('Chargement impossible', { detail: e.message })
      setError(e.message)
    } finally {
      setStarting(false)
    }
  }

  let status = 'Lecture du dossier…'
  if (running) status = `Chargement ${finishedCount + 1}/${job.total} en arrière-plan`
  else if (folder) status = !folder.available ? 'Dossier introuvable' : ready.length ? `${ready.length} vidéo${plural(ready.length)} à charger` : 'Aucune nouvelle vidéo'

  return createPortal(
    <div className="modal-overlay nv-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="leveler-panel nv-panel" role="dialog" aria-label="Nouvelles vidéos" tabIndex={-1} ref={boxRef}>
        <div className="leveler-head">
          <div className="leveler-head-text">
            <span className="leveler-title">📥 Nouvelles vidéos</span>
            <span className={`leveler-status ${running ? 'busy' : ready.length ? 'ok' : ''}`}><i />{status}</span>
          </div>
          <div className="nv-head-actions">
            <button type="button" className={`leveler-power ${loading ? 'on' : ''}`} title="Actualiser la liste" disabled={loading} onClick={load}>⟳</button>
            <button type="button" className="leveler-power" title={running ? 'Fermer (le chargement continue)' : 'Fermer'} onClick={onClose}>✕</button>
          </div>
        </div>

        <div className="leveler-readout nv-tiles">
          <div className="leveler-tile">
            <span className="leveler-tile-label">Dans le dossier</span>
            <span className="leveler-tile-value">{folder ? ready.length : '—'}</span>
          </div>
          <div className={`leveler-tile result ${chosen.length ? 'reached' : ''}`}>
            <span className="leveler-tile-label">Sélection</span>
            <span className="leveler-tile-value">{chosen.length}<small>{chosen.length > 0 && formatBytes(chosenBytes)}</small></span>
          </div>
          <div className="leveler-tile">
            <span className="leveler-tile-label">Place libre</span>
            <span className="leveler-tile-value nv-free">{folder && folder.free >= 0 ? formatBytes(folder.free) : '—'}</span>
          </div>
        </div>

        {job && (
          <div className="leveler-section">
            <span className="leveler-section-title">{running ? 'Chargement en cours' : 'Dernier chargement'}</span>
            <div className="nv-job">{job.items.map((i, k) => <JobItem key={`${k}-${i.name}`} item={i} />)}</div>
          </div>
        )}

        <div className="leveler-section nv-files-section">
          <div className="nv-section-head">
            <span className="leveler-section-title">Vidéos du dossier</span>
            {ready.length > 0 && (
              <button type="button" className="nv-link" onClick={() => setSelected(allSelected ? new Set() : new Set(ready.map((f) => f.name)))}>
                {allSelected ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
            )}
          </div>
          {error && <p className="nv-note err">{error}</p>}
          {folder && files.length === 0 && (
            <p className="nv-empty">Dépose tes vidéos dans<br /><code>{folder.dir}</code><br />puis clique sur ⟳.</p>
          )}
          <div className="nv-files">
            {files.map((f) => {
              const on = selected.has(f.name)
              return (
                <button
                  key={f.name}
                  type="button"
                  className={`leveler-mode nv-file ${on ? 'active' : ''}`}
                  disabled={!!f.problem}
                  aria-pressed={on}
                  title={f.name}
                  onClick={() => toggle(f.name)}
                >
                  <span className="nv-check">{on ? '✔' : ''}</span>
                  <span className="nv-thumb">
                    {!f.problem && <img src={previewUrl(f)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} />}
                  </span>
                  <span className="nv-file-text">
                    <span className="nv-name">{f.name}</span>
                    <span className="nv-meta">
                      {formatBytes(f.size)}
                      {f.durationMs ? ` · ${formatDuration(f.durationMs)}` : ''}
                      {` · ${new Date(f.modifiedAt).toLocaleDateString('fr-FR')}`}
                    </span>
                  </span>
                  {f.problem && <span className="nv-problem">{f.problem}</span>}
                </button>
              )
            })}
          </div>
        </div>

        <button type="button" className="nv-start" disabled={!chosen.length || starting} onClick={start}>
          {chosen.length ? `📥 Charger ${chosen.length} vidéo${plural(chosen.length)}` : 'Choisis les vidéos à charger'}
        </button>
        <span className="leveler-mode-desc">L’original est supprimé du dossier seulement après vérification de la copie.</span>
      </div>
    </div>,
    document.body
  )
}

/** Bouton de la page Stockage : nombre de vidéos en attente, ou avancement du chargement. */
export default function NewVideosButton() {
  const job = useNewVideosJob()
  const running = isRunning(job)
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (open) return
    api.get('/new-videos/count').then((r) => setCount(r.count)).catch(() => {})
  }, [open, running])

  const close = useCallback(() => setOpen(false), [])

  return (
    <>
      <button className="btn-secondary" style={{ width: 'auto' }} onClick={() => setOpen(true)}>
        📥 Nouvelles vidéos
        {running
          ? <span className="nv-badge busy">{job.done + job.failed}/{job.total}</span>
          : count > 0 && <span className="nv-badge">{count}</span>}
      </button>
      {open && <NewVideosModal onClose={close} />}
    </>
  )
}
