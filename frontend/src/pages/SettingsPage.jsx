import { useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import PinInput from '../components/PinInput'
import { api } from '../api/client'
import { THEMES, applyTheme, savedTheme } from '../themes'
import { toast } from '../toast'

function ThemePicker() {
  const [current, setCurrent] = useState(savedTheme)

  const choose = async (id) => {
    setCurrent(applyTheme(id))
    try {
      await api.put(`/config/theme?name=${encodeURIComponent(id)}`)
      toast.success('Thème appliqué', { icon: '🎨', detail: THEMES.find((t) => t.id === id)?.name })
    } catch {
      toast.error("Thème appliqué, mais pas enregistré sur le serveur")
    }
  }

  return (
    <div className="host-box theme-picker">
      <div className="theme-grid">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`theme-card ${t.id === current ? 'active' : ''}`}
            onClick={() => choose(t.id)}
          >
            <span className="theme-swatches">
              {t.swatches.map((c, i) => <span key={i} style={{ background: c }} />)}
            </span>
            <span className="theme-name">{t.name}</span>
            {t.id === current && <span className="theme-check">✔</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Thème et code PIN. */
export default function SettingsPage() {
  const [pinChangeStep, setPinChangeStep] = useState('current') // 'current' | 'new' | 'confirm'
  const [pinChangeValue, setPinChangeValue] = useState('')
  const [oldPinValue, setOldPinValue] = useState('')
  const [newPinValue, setNewPinValue] = useState('')
  const [pinChangeStatus, setPinChangeStatus] = useState('')
  const [pinChangeBusy, setPinChangeBusy] = useState(false)

  const resetPinChangeFlow = () => {
    setPinChangeStep('current')
    setPinChangeValue('')
    setOldPinValue('')
    setNewPinValue('')
  }

  const handleOldPinComplete = (value) => {
    setOldPinValue(value)
    setPinChangeValue('')
    setPinChangeStep('new')
  }

  const handleNewPinComplete = (value) => {
    setNewPinValue(value)
    setPinChangeValue('')
    setPinChangeStep('confirm')
  }

  const handleConfirmPinComplete = async (value) => {
    if (value !== newPinValue) {
      setPinChangeStatus('Les nouveaux codes ne correspondent pas')
      setPinChangeValue('')
      setNewPinValue('')
      setPinChangeStep('new')
      return
    }
    setPinChangeBusy(true)
    setPinChangeStatus('')
    try {
      await api.post('/config/pin/change', { oldPin: oldPinValue, newPin: value })
      setPinChangeStatus('Code PIN mis à jour ✔')
      toast.success('Code PIN mis à jour', { icon: '🔒' })
      resetPinChangeFlow()
    } catch (err) {
      setPinChangeStatus(err.message || 'Erreur')
      resetPinChangeFlow()
    } finally {
      setPinChangeBusy(false)
    }
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="content">
        <PageHeader />
        <div className="stats-page-header">
          <h1 className="page-title" style={{ margin: 0 }}>Réglages</h1>
        </div>
        <p className="page-subtitle">Apparence et sécurité</p>

        <div className="stats-section">
          <h2 className="stats-section-title">🎨 Thème</h2>
          <ThemePicker />
        </div>

        <div className="stats-section">
          <h2 className="stats-section-title">🔒 Changer le code PIN</h2>
          <div className="host-box" style={{ maxWidth: 420 }}>
            <p className="muted-note" style={{ marginTop: 0 }}>
              {pinChangeStep === 'current' && "Entre ton code PIN actuel."}
              {pinChangeStep === 'new' && "Choisis un nouveau code à 4 chiffres."}
              {pinChangeStep === 'confirm' && "Confirme le nouveau code."}
            </p>
            {pinChangeStep === 'current' && (
              <PinInput autoFocus={false} key="current" length={4} value={pinChangeValue} onChange={setPinChangeValue} onComplete={handleOldPinComplete} />
            )}
            {pinChangeStep === 'new' && (
              <PinInput key="new" length={4} value={pinChangeValue} onChange={setPinChangeValue} onComplete={handleNewPinComplete} />
            )}
            {pinChangeStep === 'confirm' && (
              <PinInput key="confirm" length={4} value={pinChangeValue} onChange={setPinChangeValue} onComplete={handleConfirmPinComplete} />
            )}
            {pinChangeBusy && <div className="status">...</div>}
          </div>
          {pinChangeStatus && (
            <div className="status" style={{ color: pinChangeStatus.includes('✔') ? '#4ade80' : '#f87171', marginBottom: 12 }}>{pinChangeStatus}</div>
          )}
        </div>
      </main>
    </div>
  )
}
