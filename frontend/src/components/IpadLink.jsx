import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { toast } from '../toast'

/** Le partage de l'iPad : joignable ou non, et son adresse. Ses vidéos se lisent ici quand il est ouvert. */
export default function IpadLink() {
  const [state, setState] = useState(null) // { url, online, count, cable }
  const [address, setAddress] = useState(null) // en cours de saisie

  useEffect(() => {
    const load = () => api.get('/ipad').then(setState).catch(() => {})
    load()
    const timer = setInterval(load, 15000)
    return () => clearInterval(timer)
  }, [])

  const save = async (e) => {
    e.preventDefault()
    try {
      setState(await api.post('/ipad', { url: address }))
      setAddress(null)
    } catch (err) {
      toast.error(err.message || 'Adresse non enregistrée')
    }
  }

  if (!state) return null
  if (address !== null) {
    return (
      <form className="pl-limits" onSubmit={save}>
        <label>📱 Adresse de l’iPad
          <input className="host-input pl-address" autoFocus placeholder="192.168.1.20:8989" value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        <button type="submit" className="btn st-btn">Enregistrer</button>
        <button type="button" className="btn-secondary st-btn" onClick={() => setAddress(null)}>Annuler</button>
      </form>
    )
  }
  return (
    <p className="st-muted pl-help">
      <span className={`pl-dot ${state.online ? 'on' : ''}`} aria-hidden="true" />
      {!state.url ? 'iPad : donne son adresse pour lire ses vidéos ici.'
        : state.online ? `iPad connecté par ${state.cable ? 'câble' : 'Wi-Fi'} : ${state.count} vidéo${state.count > 1 ? 's' : ''} à lire directement ici.`
          : 'iPad non connecté : ouvre l’application de partage sur l’iPad (branché en USB, c’est plus rapide) pour lire ses vidéos ici.'}
      <button type="button" className="st-link" onClick={() => setAddress((state.url || '').replace('http://', ''))}>{state.url ? 'Changer l’adresse' : 'Ajouter l’adresse'}</button>
    </p>
  )
}
