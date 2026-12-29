import { useState } from 'react'
import { api } from '../api/client'

const FIELDS = { name: '', endpoint: '', region: '', bucket: '', limitGb: '' }

/** Ajouter un compte S3, ou modifier / reconnecter `account`. Le serveur essaie l'accès avant de l'enregistrer. */
export default function S3Form({ account, onSaved, onClose }) {
  const [form, setForm] = useState({ ...FIELDS, ...account?.s3, limitGb: account?.s3?.limitGb || '', accessKey: '', secretKey: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const keepKeys = !!account?.connected
  const field = (key, props) => <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} spellCheck={false} autoComplete="off" {...props} />

  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onSaved(await api.post('/cloud/s3', { ...form, limitGb: Number(form.limitGb) || null, slot: account?.slot ?? null }), form)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <form className="st-settings s3-form" onSubmit={save}>
      <label>Adresse S3 (endpoint){field('endpoint', { required: true, placeholder: 's3.eu-west-3.amazonaws.com' })}<small>Donnée par ton fournisseur : AWS, Cloudflare R2, Backblaze B2, Scaleway, OVH…</small></label>
      <label>Bucket{field('bucket', { required: true, placeholder: 'mes-videos' })}<small>Crée-le avant chez ton fournisseur, en privé</small></label>
      <label>Clé d’accès{field('accessKey', { required: !keepKeys, placeholder: keepKeys ? 'inchangée' : '' })}</label>
      <label>Clé secrète{field('secretKey', { type: 'password', autoComplete: 'new-password', required: !keepKeys || !!form.accessKey, placeholder: keepKeys ? 'inchangée' : '' })}</label>
      <label>Place maximum (Go){field('limitGb', { type: 'number', min: 1, step: 'any', placeholder: 'illimitée' })}<small>Facultative : vide, tu paies seulement la place utilisée. Un nombre bloque les envois au-delà</small></label>
      <label>Nom{field('name', { maxLength: 60, placeholder: 'S3 · mes-videos' })}<small>Facultatif</small></label>
      <label>Région{field('region', { placeholder: 'trouvée avec l’adresse' })}<small>Facultative ; à remplir si la connexion est refusée</small></label>
      <div className="st-settings-actions">
        <span className={error ? 'cl-error' : 'st-muted'}>{error || (busy ? 'Essai de connexion : un petit fichier est envoyé, relu puis supprimé…' : 'Donne une clé limitée à ce seul bucket.')}</span>
        <span className="cl-row-actions">
          <button type="button" className="btn-secondary st-btn" disabled={busy} onClick={onClose}>Annuler</button>
          <button type="submit" className="btn st-btn" disabled={busy}>{busy ? 'Essai…' : account ? 'Enregistrer' : 'Connecter'}</button>
        </span>
      </div>
    </form>
  )
}
