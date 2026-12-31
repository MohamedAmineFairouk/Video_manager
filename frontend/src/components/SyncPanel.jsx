import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { notifySystem } from './ClipJobsTray'
import { useStorageJob } from '../storageJob'
import { toast } from '../toast'
import { formatEta, formatSpeed } from './CloudQueue'
import { NoteBadge } from './VideoCard'
import { go } from '../utils'

const NONE = new Set()
const GROUPS = [
  { id: 'pc', icon: '💻', title: 'À mettre sur le PC', help: 'Tes mieux notées. Leurs copies sur l’iPad et Drive sont retirées après vérification.', of: (m) => m.goal === 'pc' },
  { id: 'saved', icon: '📱☁️', title: 'À mettre sur l’iPad, avec une copie dans Drive', help: 'Se lisent sur l’iPad ; Drive sert de secours. Retirées du PC.', of: (m) => m.goal === 'ipad' && m.backup },
  { id: 'alone', icon: '📱', title: 'À garder seulement sur l’iPad', help: 'Plus de place pour elles dans Drive. Comparées du début à la fin avant de retirer l’autre copie.', of: (m) => m.goal === 'ipad' && !m.backup },
  { id: 'drive', icon: '☁️', title: 'À mettre dans Drive', help: 'Les moins bien notées : à télécharger pour les regarder.', of: (m) => m.goal === 'drive' },
]
const videos = (n) => `${n} vidéo${n > 1 ? 's' : ''}`
const size = (list) => list.reduce((a, m) => a + m.size, 0)
const places = (pc, ipad, cloud) => [ipad && '📱', pc && '💻', cloud && '☁️'].filter(Boolean).join(' ')
const after = (m) => places(m.goal === 'pc', m.goal === 'ipad', m.goal === 'drive' || m.backup)

function seen(date) {
  if (!date) return 'jamais vue'
  const d = Math.floor((Date.now() - new Date(date).getTime()) / 86400000)
  return d < 1 ? 'vue aujourd’hui' : `vue il y a ${d} j`
}

/** Liste des déplacements conseillés, à valider ; ils partent ensuite à l'heure de la synchro. */
export default function SyncPanel({ refresh, onChanged }) {
  const { queue } = useStorageJob()
  const [sync, setSync] = useState(null)
  const [plan, setPlan] = useState(null)
  const [failed, setFailed] = useState('')
  const [skipped, setSkipped] = useState(NONE) // décochées
  const [open, setOpen] = useState(null)
  const [busy, setBusy] = useState(false)
  const active = !!sync && sync.left > 0

  const last = useRef(null)
  const show = useCallback((next) => {
    const prev = last.current
    last.current = next
    setSync(next)
    if (!prev || prev.done === next.done && prev.left === next.left) return
    onChanged()
    window.dispatchEvent(new Event('ar44:videos-changed'))
    if (prev.left && !next.left && next.total) {
      const text = `${next.done} sur ${videos(next.total)} à leur place`
      toast.success('Synchro terminée', { icon: '🔄', detail: text, duration: 10000 })
      notifySystem('Synchro terminée', text)
    }
  }, [onChanged])

  useEffect(() => {
    let timer
    let left = false
    const poll = () => api.get('/sync').then((s) => { if (!left) show(s) }).catch(() => {})
      .finally(() => { if (!left) timer = setTimeout(poll, last.current?.state === 'running' ? 1500 : 10000) })
    poll()
    return () => { left = true; clearTimeout(timer) }
  }, [show, busy, refresh])

  // La liste proposée, recalculée quand une note, une taille ou un emplacement a changé.
  useEffect(() => {
    if (!sync || active) return undefined
    let left = false
    api.get('/sync/proposal').then((p) => { if (!left) { setPlan(p); setFailed('') } }).catch((e) => { if (!left) setFailed(e.message || 'Liste non calculée') })
    return () => { left = true }
  }, [!sync, active, sync?.done, refresh])

  const act = async (call) => {
    setBusy(true)
    try { show(await call()) } catch (e) { toast.error(e.message || 'Opération impossible') } finally { setBusy(false) }
  }
  const toggle = (id) => setSkipped((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const s = queue?.settings
  const auto = s?.mode === 'window' && s.auto
  const gone = sync?.removing
  const removing = gone && gone.ipad + gone.drive > 0 && (
    <p className="st-muted">🗑 Copies de vidéos supprimées encore à effacer : {[gone.ipad > 0 && `${gone.ipad} sur l’iPad`, gone.drive > 0 && `${gone.drive} dans Drive`].filter(Boolean).join(', ')}. Fait tout seul dès qu’ils répondent.</p>
  )
  const errors = sync?.errors.length > 0 && (
    <details>
      <summary className="sy-warn">⚠ {videos(sync.errors.length)} {sync.errors.length > 1 ? 'laissées' : 'laissée'} où {sync.errors.length > 1 ? 'elles sont' : 'elle est'}</summary>
      <ul className="sy-errors">{sync.errors.map((e) => <li key={e.id}><b>{e.title}</b> : {e.error}</li>)}</ul>
    </details>
  )

  if (active) {
    const c = sync.current
    const title = sync.state === 'running' ? '🔄 Synchro en cours' : sync.state === 'waiting' ? '⏳ Synchro en attente' : '⏰ Synchro programmée'
    return (
      <section className="st-card sy-run">
        <div className="st-card-title" style={{ marginBottom: 0 }}>{title}<span className="st-count">{videos(sync.left)} · {go(sync.leftBytes)}</span></div>
        {(sync.done > 0 || c) && (
          <>
            <div className="sy-run-line">
              <span className="sy-pct">{sync.pct.toFixed(1).replace('.', ',')} %</span>
              <span className="st-muted">{sync.done} faites sur {sync.total}{sync.state === 'running' && sync.etaMs != null && ` · encore ${formatEta(sync.etaMs / 1000)}`}</span>
            </div>
            <div className="st-job-bar"><span style={{ width: `${sync.pct}%` }} /></div>
          </>
        )}
        {c?.title && (
          <div className="sy-run-line">
            <b>{c.title}</b>
            <span className="st-muted">{[c.doing, c.size > 0 && `${Math.min(100, Math.round((c.bytes / c.size) * 100))} %`, c.speed > 0 && formatSpeed(c.speed)].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        {sync.state === 'scheduled' && <span>{sync.startsInMs != null ? <>Départ à <b>{s?.from}</b>, dans {formatEta(sync.startsInMs / 1000)}.</> : 'Mode manuel : lance-la quand tu veux.'}</span>}
        {sync.state === 'waiting' && <span className="sy-warn">{sync.reason} Nouvel essai chaque minute.</span>}
        <span className="st-muted">Ar44 doit rester ouvert, et l’iPad allumé avec son partage ouvert. Changer les tailles annule cette liste et en propose une autre.</span>
        {removing}
        {errors}
        <div className="sy-go" style={{ marginTop: 0 }}>
          {sync.state === 'scheduled' && <button type="button" className="btn st-btn" disabled={busy} onClick={() => act(() => api.post('/sync/now'))}>▶ Lancer maintenant</button>}
          <button type="button" className="btn-secondary st-btn" disabled={busy} title="Ce qui est déjà déplacé le reste" onClick={() => act(() => api.del('/sync'))}>✕ Annuler le reste</button>
        </div>
      </section>
    )
  }

  const moves = plan?.moves || []
  const picked = moves.filter((m) => !skipped.has(m.id))
  const groups = GROUPS.map((g) => ({ ...g, moves: moves.filter(g.of) })).filter((g) => g.moves.length)
  const start = !s || s.mode === 'now' ? 'Valider et lancer' : s.mode === 'window' ? `Valider pour ${s.from}` : 'Valider'
  return (
    <section className="st-card">
      <div className="st-card-title">🔄 Déplacements proposés<span className="st-count">{!plan ? '…' : moves.length ? `${videos(moves.length)} · ${go(size(moves))}` : 'rien à faire'}</span></div>
      <p className="st-muted pl-refresh-help">Recalculés quand tes notes ou les tailles changent. {auto ? `Sans rien faire, la liste du moment part seule à ${s.from}. Pour choisir toi-même, décoche puis valide : seule ta liste partira cette fois-là.` : 'Rien ne bouge tant que tu n’as pas validé.'}</p>
      {removing}
      {failed && <p className="sy-warn">⚠ {failed}</p>}
      {plan && (
        <div className="sy-after">
          <span>📱☁️ {videos(plan.saved.count)} de l’iPad avec secours dans Drive ({go(plan.saved.bytes)})</span>
          {plan.alone.count > 0 && <span className="warn" title="Perdues si l’iPad casse ou si son application de partage est supprimée. Un compte Google de plus leur donnerait une copie.">⚠ {videos(plan.alone.count)} seulement sur l’iPad ({go(plan.alone.bytes)})</span>}
        </div>
      )}
      {plan?.warnings.map((w) => <p key={w} className="sy-warn">⚠ {w}</p>)}
      {errors}
      {plan && !moves.length && <div className="st-empty">✔ Chaque vidéo est à sa place.</div>}
      {groups.map((g) => (
        <details key={g.id} className="pl-refresh" open={open === g.id}>
          <summary onClick={(e) => { e.preventDefault(); setOpen(open === g.id ? null : g.id) }}>
            <span aria-hidden="true">{g.icon}</span>
            <span className="pl-refresh-name"><b>{g.title}</b><small>{g.help}</small></span>
            <span className="st-count">{g.moves.length} · {go(size(g.moves))}</span>
          </summary>
          {open === g.id && (
            <div className="pl-refresh-list">
              {g.moves.map((m) => (
                <label key={m.id} className="pl-refresh-row">
                  <input type="checkbox" checked={!skipped.has(m.id)} onChange={() => toggle(m.id)} />
                  <NoteBadge note={m.note} />
                  <span className="st-ellipsis" title={m.title}>{m.title}</span>
                  <small>{seen(m.lastSeen)}</small>
                  <small className="sy-places" title="Maintenant → après">{places(m.pc, m.ipad, m.cloud)} → {after(m)}</small>
                  <small>{Math.round(m.size / 1e6)} Mo</small>
                </label>
              ))}
            </div>
          )}
        </details>
      ))}
      {moves.length > 0 && (
        <div className="sy-go">
          <button type="button" className="btn st-btn" disabled={busy || !picked.length} onClick={() => act(() => api.post('/sync', { ids: picked.map((m) => m.id) }))}>✔ {start} ({picked.length})</button>
          <span className="st-muted">Environ {formatEta(picked.reduce((a, m) => a + m.seconds, 0))}{picked.some((m) => m.needsIpad) && ' · l’iPad devra être allumé, son partage ouvert'}</span>
        </div>
      )}
    </section>
  )
}
