import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { watchStorageJob } from '../storageJob'
import { toast } from '../toast'
import ConfirmModal from './ConfirmModal'
import { leastLoaded } from './CloudTarget'
import { Ring } from './Dash'
import FreeTier from './FreeTier'
import PinInput from './PinInput'
import S3Form from './S3Form'
import { formatBytes } from './StorageSection'

function Step({ n, done, active, title, children }) {
  return (
    <div className={`cl-step ${done ? 'done' : active ? 'active' : ''}`}>
      <span className="cl-step-n">{done ? '✔' : n}</span>
      <div>
        <b>{title}</b>
        {active && children}
      </div>
    </div>
  )
}

// Clé de chiffrement : téléchargée avec le code PIN, puis sauvegarde confirmée.
function KeyBackup({ onSaved }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  const [checked, setChecked] = useState(false)

  const download = async (value) => {
    setError('')
    try {
      const res = await fetch('/api/cloud/key', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: value }),
      })
      if (!res.ok) throw new Error(await res.text())
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = 'ar44_cle_cloud.txt'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
      setDownloaded(true)
    } catch (e) {
      setError(e.message || 'Téléchargement impossible')
    } finally {
      setPin('')
    }
  }

  const confirm = async () => {
    try { onSaved(await api.post('/cloud/key/saved')) } catch (e) { setError(e.message) }
  }

  return (
    <div className="cl-key">
      <p className="cl-warn">⚠ Sans cette clé, les vidéos envoyées sont <b>définitivement irrécupérables</b>. Garde-la ailleurs que sur ce PC (clé USB, téléphone, autre compte).</p>
      <span className="st-muted">Tape ton code PIN pour télécharger la clé :</span>
      <PinInput length={4} value={pin} onChange={setPin} onComplete={download} error={!!error} />
      {error && <span className="cl-error">{error}</span>}
      {downloaded && (
        <>
          <label className="st-check"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> J’ai copié <code>ar44_cle_cloud.txt</code> en lieu sûr, hors de ce PC</label>
          <button type="button" className="btn st-btn" disabled={!checked} onClick={confirm}>C’est sauvegardé</button>
        </>
      )}
    </div>
  )
}

/** Mise en place du cloud (Google Drive ou S3), étape par étape, puis état des comptes. */
export default function CloudCard({ status, onStatus, onRefresh }) {
  const [waiting, setWaiting] = useState(null) // comptes qui marchaient déjà quand la connexion a été demandée
  const [showKey, setShowKey] = useState(false)
  const [askDisconnect, setAskDisconnect] = useState(null) // compte à déconnecter
  const [s3, setS3] = useState(null) // formulaire S3 ouvert : {} pour un compte de plus, { account } pour en modifier un
  const refreshRef = useRef(onRefresh)
  refreshRef.current = onRefresh

  // Pendant l'autorisation (autre onglet), on guette la connexion.
  useEffect(() => {
    if (!waiting) return undefined
    const added = status?.accounts?.find((a) => a.kind === 'google' && a.connected && !a.error && !waiting.includes(a.slot))
    if (added) { setWaiting(null); watchStorageJob(); toast.success('Google Drive connecté', { icon: '☁️', detail: added.label }); return undefined }
    const id = setInterval(() => refreshRef.current(), 2000)
    const stop = setTimeout(() => setWaiting(null), 15 * 60000)
    return () => { clearInterval(id); clearTimeout(stop) }
  }, [waiting, status])

  // slot : compte à reconnecter ; sans slot, un compte de plus.
  const connect = async (slot) => {
    // Ouvert tout de suite, pendant le clic : sinon le navigateur bloque l'onglet.
    const tab = window.open('', '_blank')
    try {
      const { url } = await api.post(`/cloud/connect${slot ? `?slot=${slot}` : ''}`)
      if (tab) tab.location.href = url; else window.location.href = url
      setWaiting((status.accounts || []).filter((a) => a.connected && !a.error).map((a) => a.slot))
    } catch (e) {
      tab?.close()
      toast.error('Connexion impossible', { detail: e.message })
    }
  }

  const reconnect = (a) => (a.kind === 's3' ? setS3({ account: a }) : connect(a.slot))

  const savedS3 = (next, form) => {
    toast.success(s3.account ? 'Compte S3 enregistré' : 'Compte S3 connecté', { icon: '☁️', detail: form.name || form.bucket })
    setS3(null)
    watchStorageJob()
    onStatus(next)
  }

  const disconnect = async () => {
    setAskDisconnect(null)
    onStatus(await api.post(`/cloud/disconnect?slot=${askDisconnect.slot}`))
  }

  if (!status) return null
  const { hasClient, connected, keySaved, keyMissing, accounts } = status
  const ready = connected && keySaved && !keyMissing
  const lightest = accounts.filter((a) => a.kind !== 's3' && a.connected && !a.error).length > 1 ? leastLoaded(accounts) : null

  return (
    <div className="st-card">
      <div className="st-card-title">
        ☁ Comptes cloud
        {accounts.length > 1 && <span className="st-count">{accounts.length} comptes</span>}
        {connected && (
          <span className="cl-row-actions cl-add">
            {hasClient && <button type="button" className="st-link" onClick={() => connect()}>{waiting ? 'En attente de Google… (rouvrir)' : '＋ Google Drive'}</button>}
            <button type="button" className="st-link" onClick={() => setS3({})}>＋ S3</button>
          </span>
        )}
      </div>

      {keyMissing && <p className="cl-warn">⚠ La clé de chiffrement n’est plus là. Remets ta sauvegarde <code>ar44_cle_cloud.txt</code> dans <code>{status.dir}</code> pour pouvoir récupérer tes vidéos.</p>}
      {accounts.length > 0 && (
        <div className="cl-accounts">
          {accounts.map((a) => (
            <div key={a.slot} className={`cl-account ${a.error || !a.connected ? 'off' : ''}`}>
              {a.limit > 0 ? <Ring pct={(a.used / a.limit) * 100} level={a.used / a.limit > 0.9 ? 'danger' : a.used / a.limit > 0.75 ? 'warn' : ''} size={54} /> : <span className="dash-tile-icon" aria-hidden="true">{a.kind === 's3' ? '📡' : '☁'}</span>}
              <div>
                <b className="st-ellipsis">{a.label}{a.kind === 's3' && <span className="st-loc cloud cl-lightest">📡 S3 · streaming</span>}{a === lightest && <span className="st-loc ok cl-lightest">⚖ le moins chargé</span>}</b>
                <small className="st-muted">
                  {a.videos} vidéo{a.videos > 1 ? 's' : ''} · {formatBytes(a.bytes)}
                  {a.limit > 0 && ` · ${formatBytes(Math.max(0, a.limit - a.used))} libres sur ${formatBytes(a.limit)}`}
                  {a.kind === 's3' && !(a.limit > 0) && ' · sans limite'}
                </small>
                <FreeTier account={a} />
                {(a.error || !a.connected) && <small className="cl-error">{a.error || 'Déconnecté : reconnecte-le pour récupérer ses vidéos'}</small>}
              </div>
              {(a.error || !a.connected) && <button type="button" className="btn st-btn" onClick={() => reconnect(a)}>Reconnecter</button>}
              {a.kind === 's3' && a.connected && !a.error && <button type="button" className="st-link" onClick={() => setS3({ account: a })}>Modifier</button>}
              {a.connected && <button type="button" className="st-link" onClick={() => setAskDisconnect(a)}>Déconnecter</button>}
            </div>
          ))}
        </div>
      )}

      {s3 && <S3Form key={s3.account?.slot ?? 'new'} account={s3.account} onSaved={savedS3} onClose={() => setS3(null)} />}

      {ready ? (
        <>
          <p className="st-muted" style={{ margin: 0 }}>
            Les vidéos sont chiffrées sur ce PC avant l’envoi. Chaque vidéo va dans <b>un seul cloud</b>, celui que tu choisis : <b>☁ Drive</b> (à télécharger pour la regarder) ou <b>📡 S3</b> (lue directement). À toi de dire si elle reste aussi sur le PC.{' '}
            <button type="button" className="cl-inline" onClick={() => setShowKey((s) => !s)}>🔑 Sauvegarder la clé à nouveau</button>
          </p>
          {showKey && <KeyBackup onSaved={(s) => { setShowKey(false); onStatus(s) }} />}
        </>
      ) : !keyMissing && (
        <div className="cl-steps">
          {!connected && !s3 && <p className="st-muted" style={{ margin: 0 }}>Suis les étapes pour Google Drive, ou <button type="button" className="cl-inline" onClick={() => setS3({})}>connecte un espace S3</button> (AWS, Cloudflare R2, Backblaze B2…).</p>}
          <Step n={1} done={hasClient || connected} active={!hasClient && !connected} title="Créer l’accès dans Google Cloud (une seule fois)">
            <ol className="cl-guide">
              <li>Avec ton compte Google dédié, ouvre <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> et crée un projet.</li>
              <li>Active l’<a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">API Google Drive</a>.</li>
              <li>Dans <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a> : type « Externe », puis dans « Audience », clique sur <b>Publier l’application</b> (sinon la connexion expire tous les 7 jours).</li>
              <li>Dans <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clients</a>, crée un client de type <b>Application de bureau</b> et télécharge le fichier JSON.</li>
              <li>Mets ce fichier <code>client_secret_….json</code> dans <code>{status.dir}</code> (crée le dossier s’il n’existe pas).</li>
            </ol>
            <button type="button" className="btn-secondary st-btn" onClick={onRefresh}>⟳ Vérifier</button>
          </Step>
          <Step n={2} done={connected} active={hasClient && !connected} title={connected ? 'Compte cloud connecté' : 'Connecter Google Drive'}>
            <p className="st-muted">L’application ne verra que les fichiers qu’elle y met elle-même.</p>
            <button type="button" className="btn st-btn" onClick={() => connect()}>{waiting ? 'En attente de Google… (rouvrir)' : 'Connecter Google Drive'}</button>
          </Step>
          <Step n={3} done={keySaved} active={connected && !keySaved} title="Sauvegarder la clé de chiffrement">
            <KeyBackup onSaved={onStatus} />
          </Step>
        </div>
      )}
      <ConfirmModal
        open={!!askDisconnect}
        title="Déconnecter le compte cloud"
        confirmLabel="Déconnecter"
        text={`Déconnecter ${askDisconnect?.label} ? Les vidéos déjà envoyées y restent, mais tu devras te reconnecter pour les récupérer.`}
        onConfirm={disconnect}
        onCancel={() => setAskDisconnect(null)}
      />
    </div>
  )
}
