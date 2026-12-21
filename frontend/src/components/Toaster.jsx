import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { subscribeToasts } from '../toast'

const MAX_VISIBLE = 4
const EXIT_MS = 260
const DEFAULT_ICONS = { success: '✓', info: 'i', error: '!' }

function ToastItem({ item, onDone }) {
  const [leaving, setLeaving] = useState(false)
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(item.duration)
  const startRef = useRef(0)

  useEffect(() => {
    if (leaving || paused) return
    startRef.current = Date.now()
    const id = window.setTimeout(() => setLeaving(true), remainingRef.current)
    return () => {
      window.clearTimeout(id)
      remainingRef.current -= Date.now() - startRef.current
    }
  }, [leaving, paused])

  useEffect(() => {
    if (!leaving) return
    const id = window.setTimeout(() => onDone(item.id), EXIT_MS)
    return () => window.clearTimeout(id)
  }, [leaving, item.id, onDone])

  return (
    <div
      className={`toast toast-${item.type} ${leaving ? 'leaving' : ''}`}
      role={item.type === 'error' ? 'alert' : 'status'}
      aria-label={item.detail ? `${item.message} : ${item.detail}` : item.message}
      title={item.detail ? `${item.message} · ${item.detail}` : item.message}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onClick={() => setLeaving(true)}
    >
      <span className="toast-icon">{item.icon || DEFAULT_ICONS[item.type]}</span>
      {/* Anneau qui se vide pendant l'affichage. */}
      <svg className="toast-ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle
          cx="22" cy="22" r="20"
          style={{ animationDuration: `${item.duration}ms`, animationPlayState: paused || leaving ? 'paused' : 'running' }}
        />
      </svg>
    </div>
  )
}

// Pile de notifications en haut à droite (icône seule, le message est en infobulle). En plein écran (lecteur), elle s'affiche dans l'élément
// plein écran pour rester visible.
export default function Toaster() {
  const [items, setItems] = useState([])
  const [host, setHost] = useState(() => document.fullscreenElement || document.body)

  useEffect(() => subscribeToasts((item) => {
    setItems((prev) => {
      // Même message à la suite : on remplace plutôt que d'empiler.
      const rest = prev.filter((t) => !(t.message === item.message && t.type === item.type))
      return [...rest, item].slice(-MAX_VISIBLE)
    })
  }), [])

  useEffect(() => {
    const onChange = () => setHost(document.fullscreenElement || document.body)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const remove = useRef((id) => setItems((prev) => prev.filter((t) => t.id !== id))).current

  return createPortal(
    <div className="toaster" aria-live="polite">
      {items.map((item) => <ToastItem key={item.id} item={item} onDone={remove} />)}
    </div>,
    host
  )
}
