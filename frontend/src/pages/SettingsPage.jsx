import { useState } from 'react'
import Sidebar from '../components/Sidebar'
import PageHeader from '../components/PageHeader'
import NamesPanels from '../components/NamesPanels'
import IpadLink from '../components/IpadLink'
import PinInput from '../components/PinInput'
import { PageHero } from '../components/Dash'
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
    <div className="theme-grid">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`theme-card ${t.id === current ? 'active' : ''}`}
            onClick={() => choose(t.id)}
          >
            {/* Aperçu de l'application dans ces couleurs. */}
            <span className="theme-preview" aria-hidden="true" style={{ '--t0': t.swatches[0], '--t1': t.swatches[1], '--t2': t.swatches[2], '--t3': t.swatches[3], '--t4': t.swatches[4] }}>
              <i /><span><b /><u /><u /><u /></span>
            </span>
            <span className="theme-name">{t.name}</span>
            {t.id === current && <span className="theme-check">✔</span>}
          </button>
        ))}
    </div>
  )
}

const PIN_STEPS = [
  { key: 'current', label: 'Actuel', help: 'Entre ton code PIN actuel.' },
  { key: 'new', label: 'Nouveau', help: 'Choisis un nouveau code à 4 chiffres.' },
  { key: 'confirm', label: 'Confirmer', help: 'Confirme le nouveau code.' },
]

/** Créateurs et tags, iPad, thème, code PIN. */
export default function SettingsPage() {
  const [pinChangeStep, setPinChangeStep] = useState('current') // 'current' | 'new' | 'confirm'
  const [pinChangeValue, setPinChangeValue] = useState('')
  const [oldPinValue, setOldPinValue] = useState('')
  const [newPinValue, setNewPinValue] = useState('')
  const [pinChangeStatus, setPinChangeStatus] = useState('')
  const [pinChangeBusy, setPinChangeBusy] = useState(false)

  const stepIndex = PIN_STEPS.findIndex((p) => p.key === pinChangeStep)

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
      <main className="content dash">
        <PageHeader />
        <PageHero icon="⚙️" title="Réglages" subtitle="Créateurs, tags, apparence et code" />

        <NamesPanels />

        <section className="dash-panel">
          <div className="org-head"><span className="dash-tile-icon" aria-hidden="true">📱</span><h2>iPad</h2></div>
          <IpadLink />
        </section>

        <div className="set-grid">
          <section className="dash-panel">
            <div className="org-head"><span className="dash-tile-icon" aria-hidden="true">🎨</span><h2>Thème</h2></div>
            <p className="muted-note">Appliqué tout de suite, sur toutes les pages.</p>
            <ThemePicker />
          </section>

          <section className="dash-panel set-pin">
            <div className="org-head"><span className="dash-tile-icon" aria-hidden="true">🔒</span><h2>Code PIN</h2></div>
            <ol className="set-steps">
              {PIN_STEPS.map((p, i) => <li key={p.key} className={i < stepIndex ? 'done' : i === stepIndex ? 'active' : ''}>{p.label}</li>)}
            </ol>
            <p className="muted-note">{PIN_STEPS[stepIndex].help}</p>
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
            {pinChangeStatus && <div className="status" style={{ color: pinChangeStatus.includes('✔') ? '#4ade80' : '#f87171' }}>{pinChangeStatus}</div>}
          </section>
        </div>
      </main>
    </div>
  )
}
