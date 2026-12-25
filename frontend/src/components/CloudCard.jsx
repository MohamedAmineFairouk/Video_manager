import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { watchStorageJob } from '../storageJob'
import { toast } from '../toast'
import ConfirmModal from './ConfirmModal'
import PinInput from './PinInput'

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

/** Mise en place de Google Drive, étape par étape, puis état du compte. */
export default function CloudCard({ status, onStatus, onRefresh }) {
  const [waiting, setWaiting] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [askDisconnect, setAskDisconnect] = useState(false)
  const refreshRef = useRef(onRefresh)
  refreshRef.current = onRefresh

  // Pendant l'autorisation (autre onglet), on guette la connexion.
  useEffect(() => {
    if (!waiting) return undefined
    if (status?.connected && !status.error) { setWaiting(false); watchStorageJob(); toast.success('Google Drive connecté', { icon: '☁️', detail: status.email }); return undefined }
    const id = setInterval(() => refreshRef.current(), 2000)
    const stop = setTimeout(() => setWaiting(false), 15 * 60000)
    return () => { clearInterval(id); clearTimeout(stop) }
  }, [waiting, status])

  const connect = async () => {
    // Ouvert tout de suite, pendant le clic : sinon le navigateur bloque l'onglet.
    const tab = window.open('', '_blank')
    try {
      const { url } = await api.post('/cloud/connect')
      if (tab) tab.location.href = url; else window.location.href = url
      setWaiting(true)
    } catch (e) {
      tab?.close()
      toast.error('Connexion impossible', { detail: e.message })
    }
  }

  const disconnect = async () => {
    setAskDisconnect(false)
    onStatus(await api.post('/cloud/disconnect'))
  }

  if (!status) return null
  const { hasClient, connected, keySaved, keyMissing, error } = status
  const ready = connected && keySaved && !error && !keyMissing

  return (
    <div className="st-card">
      <div className="st-card-title">
        ☁ Google Drive
        {ready && <span className="st-count">{status.email || 'connecté'}</span>}
        {connected && <button type="button" className="st-link" onClick={() => setAskDisconnect(true)}>Déconnecter</button>}
      </div>

      {keyMissing && <p className="cl-warn">⚠ La clé de chiffrement n’est plus là. Remets ta sauvegarde <code>ar44_cle_cloud.txt</code> dans <code>{status.dir}</code> pour pouvoir récupérer tes vidéos.</p>}
      {error && <p className="cl-warn">⚠ {error}{/reconnecte/.test(error) && <> <button type="button" className="cl-inline" onClick={connect}>Reconnecter</button></>}</p>}

      {ready ? (
        <>
          <p className="st-muted" style={{ margin: 0 }}>
            Les vidéos sont chiffrées sur ce PC avant l’envoi. Sélectionne-les ci-dessous puis choisis <b>☁ Copier</b> (gardée aussi sur le PC) ou <b>🚀 Expédier</b> (supprimée du PC).{' '}
            <button type="button" className="cl-inline" onClick={() => setShowKey((s) => !s)}>🔑 Sauvegarder la clé à nouveau</button>
          </p>
          {showKey && <KeyBackup onSaved={(s) => { setShowKey(false); onStatus(s) }} />}
        </>
      ) : !keyMissing && (
        <div className="cl-steps">
          <Step n={1} done={hasClient} active={!hasClient} title="Créer l’accès dans Google Cloud (une seule fois)">
            <ol className="cl-guide">
              <li>Avec ton compte Google dédié, ouvre <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> et crée un projet.</li>
              <li>Active l’<a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">API Google Drive</a>.</li>
              <li>Dans <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a> : type « Externe », puis dans « Audience », clique sur <b>Publier l’application</b> (sinon la connexion expire tous les 7 jours).</li>
              <li>Dans <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clients</a>, crée un client de type <b>Application de bureau</b> et télécharge le fichier JSON.</li>
              <li>Mets ce fichier <code>client_secret_….json</code> dans <code>{status.dir}</code> (crée le dossier s’il n’existe pas).</li>
            </ol>
            <button type="button" className="btn-secondary st-btn" onClick={onRefresh}>⟳ Vérifier</button>
          </Step>
          <Step n={2} done={connected} active={hasClient && !connected} title="Connecter Google Drive">
            <p className="st-muted">L’application ne verra que les fichiers qu’elle y met elle-même.</p>
            <button type="button" className="btn st-btn" onClick={connect}>{waiting ? 'En attente de Google… (rouvrir)' : 'Connecter Google Drive'}</button>
          </Step>
          <Step n={3} done={keySaved} active={connected && !keySaved} title="Sauvegarder la clé de chiffrement">
            <KeyBackup onSaved={onStatus} />
          </Step>
        </div>
      )}
      <ConfirmModal
        open={askDisconnect}
        title="Déconnecter Google Drive"
        confirmLabel="Déconnecter"
        text="Déconnecter Google Drive ? Les vidéos déjà envoyées y restent, mais tu devras te reconnecter pour les récupérer."
        onConfirm={disconnect}
        onCancel={() => setAskDisconnect(false)}
      />
    </div>
  )
}
