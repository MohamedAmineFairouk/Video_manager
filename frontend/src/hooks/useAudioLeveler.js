import { useCallback, useEffect, useRef, useState } from 'react'

// Régulateur de son en direct (Web Audio API) : mesure le niveau sonore de la vidéo
// pendant la lecture et ajuste un gain pour l'amener au niveau cible, sans toucher au fichier.
//
//   <video> ─► gain auto ─► limiteur ─► haut-parleurs
//         │                       └─► analyseur de sortie (animation)
//         └─► filtre de pondération ─► analyseur (mesure)
//
// Le niveau est une moyenne glissante (~3 s) de l'énergie pondérée, en dB (proche des LUFS) :
// les silences et passages très faibles sont ignorés, pour ne pas pomper le bruit de fond.

const STORAGE_KEY = 'ar44.player.leveler'
export const LEVELER_TARGET_MIN = -35
export const LEVELER_TARGET_MAX = -10
const DEFAULT_SETTINGS = { enabled: true, targetDb: -20 }

const TICK_MS = 100
const SILENCE_GATE_DB = -60 // en dessous : silence, ignoré
const RELATIVE_GATE_DB = 20 // passage 20 dB sous la moyenne : ignoré (pauses, fonds)
const WARMUP_SECONDS = 2 // début de vidéo : adaptation rapide
const TAU_WARMUP = 0.6
const TAU_STEADY = 3
const MAX_BOOST_DB = 24
const MAX_CUT_DB = 24
export const LEVELER_HISTORY_SIZE = 90 // 9 s d'historique avant / après pour l'animation
const DISPLAY_TAU = 0.25

const dbToLin = (db) => Math.pow(10, db / 20)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (saved && typeof saved === 'object') {
      return {
        enabled: saved.enabled !== false,
        targetDb: Number.isFinite(saved.targetDb)
          ? clamp(Math.round(saved.targetDb), LEVELER_TARGET_MIN, LEVELER_TARGET_MAX)
          : DEFAULT_SETTINGS.targetDb,
      }
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_SETTINGS }
}

function emptyStats() {
  return {
    measuredDb: null, gainDb: 0, momentaryDb: null, outputDb: null, active: false,
    displayInDb: null, displayOutDb: null,
    averageDb: null, averageSeconds: 0, // niveau moyen d'origine depuis le début de la vidéo (sans correction)
    history: [], // [{ inDb, outDb }] : niveau original et niveau régulé, un point par 100 ms
  }
}

export default function useAudioLeveler(videoRef, videoKey) {
  const [settings, setSettings] = useState(loadSettings)
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  const ctxRef = useRef(null)
  const graphRef = useRef(null) // { el, source, agc, limiter, analyser, buffer }
  const stateRef = useRef({ power: null, acceptedSeconds: 0, sumPower: 0 })
  const statsRef = useRef(emptyStats())

  const getContext = () => {
    if (ctxRef.current) return ctxRef.current
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return null
    ctxRef.current = new Ctx()
    return ctxRef.current
  }

  const teardown = () => {
    const g = graphRef.current
    if (!g) return
    try { g.source.disconnect() } catch { /* ignore */ }
    try { g.output.disconnect() } catch { /* ignore */ }
    try { g.agc.disconnect() } catch { /* ignore */ }
    try { g.limiter.disconnect() } catch { /* ignore */ }
    graphRef.current = null
  }

  // Branche le son direct (régulateur coupé) ou via le gain auto + limiteur.
  const route = (g, enabled) => {
    const ctx = ctxRef.current
    try { g.source.disconnect() } catch { /* ignore */ }
    g.source.connect(g.analysisInput)
    if (enabled) {
      g.source.connect(g.agc)
    } else {
      g.source.connect(ctx.destination)
      g.source.connect(g.output)
      g.agc.gain.cancelScheduledValues(ctx.currentTime)
      g.agc.gain.value = 1
    }
  }

  const build = (el) => {
    const ctx = getContext()
    if (!ctx) return null
    try {
      const source = ctx.createMediaElementSource(el)

      const agc = ctx.createGain()
      const limiter = ctx.createDynamicsCompressor()
      limiter.threshold.value = -2
      limiter.knee.value = 1
      limiter.ratio.value = 20
      limiter.attack.value = 0.002
      limiter.release.value = 0.15
      agc.connect(limiter).connect(ctx.destination)
      const output = ctx.createAnalyser()
      output.fftSize = 512
      output.smoothingTimeConstant = 0.75
      limiter.connect(output)

      // Pondération proche de la norme K (ITU-R BS.1770) : coupe les graves, relève les aigus.
      const highpass = ctx.createBiquadFilter()
      highpass.type = 'highpass'
      highpass.frequency.value = 60
      highpass.Q.value = 0.5
      const shelf = ctx.createBiquadFilter()
      shelf.type = 'highshelf'
      shelf.frequency.value = 1500
      shelf.gain.value = 4
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 4096
      highpass.connect(shelf).connect(analyser)

      const g = { el, source, agc, limiter, output, analysisInput: highpass, analyser, buffer: new Float32Array(analyser.fftSize) }
      route(g, settingsRef.current.enabled)
      return g
    } catch {
      return null
    }
  }

  // Nouvelle vidéo : le <video> est recréé, on reconstruit le circuit audio et on repart de zéro.
  useEffect(() => {
    teardown()
    stateRef.current = { power: null, acceptedSeconds: 0, sumPower: 0 }
    statsRef.current = emptyStats()
    const el = videoRef.current
    if (!el || !settingsRef.current.enabled) return
    graphRef.current = build(el)
    ctxRef.current?.resume?.().catch(() => {})
  }, [videoKey])

  // Activation / désactivation.
  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    let g = graphRef.current
    if (!g || g.el !== el) {
      if (!settings.enabled) return // jamais branché : on laisse le son natif
      g = graphRef.current = build(el)
      if (!g) return
    } else {
      route(g, settings.enabled)
    }
    ctxRef.current?.resume?.().catch(() => {})
  }, [settings.enabled])

  // Boucle de mesure et de régulation.
  useEffect(() => {
    const id = window.setInterval(() => {
      const g = graphRef.current
      const ctx = ctxRef.current
      if (!g || !ctx || ctx.state !== 'running') return
      const el = g.el
      const stats = statsRef.current
      const { enabled, targetDb } = settingsRef.current
      stats.active = enabled
      if (el.paused || el.ended) { stats.momentaryDb = null; stats.outputDb = null; stats.displayInDb = null; stats.displayOutDb = null; return }

      // Le volume du lecteur est appliqué avant la mesure : on le compense pour mesurer la vidéo elle-même.
      const userVolume = el.muted ? 0 : el.volume
      if (userVolume < 0.02) return

      g.analyser.getFloatTimeDomainData(g.buffer)
      let sum = 0
      for (let i = 0; i < g.buffer.length; i++) sum += g.buffer[i] * g.buffer[i]
      const power = sum / g.buffer.length / (userVolume * userVolume)
      const blockDb = power > 0 ? 10 * Math.log10(power) : -Infinity
      stats.momentaryDb = Number.isFinite(blockDb) ? blockDb : null

      const st = stateRef.current
      const avgDb = st.power ? 10 * Math.log10(st.power) : null
      const audible = blockDb > SILENCE_GATE_DB && (avgDb == null || blockDb > avgDb - RELATIVE_GATE_DB)
      if (audible) {
        const dt = TICK_MS / 1000
        const tau = st.acceptedSeconds < WARMUP_SECONDS ? TAU_WARMUP : TAU_STEADY
        st.power = st.power == null ? power : st.power + (1 - Math.exp(-dt / tau)) * (power - st.power)
        st.acceptedSeconds += dt
        // Moyenne d'énergie sur toute la lecture (passages audibles seulement), comme une mesure « intégrée ».
        st.sumPower += power * dt
        stats.averageDb = 10 * Math.log10(st.sumPower / st.acceptedSeconds)
        stats.averageSeconds = st.acceptedSeconds
      }

      if (st.power != null) {
        const measuredDb = 10 * Math.log10(st.power)
        stats.measuredDb = measuredDb
        if (enabled) {
          const gainDb = clamp(targetDb - measuredDb, -MAX_CUT_DB, MAX_BOOST_DB)
          stats.gainDb = gainDb
          const smoothing = st.acceptedSeconds < WARMUP_SECONDS ? 0.1 : 0.4
          g.agc.gain.setTargetAtTime(dbToLin(gainDb), ctx.currentTime, smoothing)
        } else {
          stats.gainDb = 0
        }
      }
      stats.outputDb = stats.momentaryDb == null ? null : stats.momentaryDb + (enabled ? stats.gainDb : 0)

      // Valeurs lissées pour l'animation (le niveau instantané est trop nerveux à l'écran).
      const k = 1 - Math.exp(-(TICK_MS / 1000) / DISPLAY_TAU)
      const smooth = (prev, next) => (next == null ? prev : prev == null ? next : prev + k * (next - prev))
      const inDb = stats.momentaryDb == null ? null : Math.max(stats.momentaryDb, -70)
      stats.displayInDb = smooth(stats.displayInDb, inDb)
      stats.displayOutDb = stats.displayInDb == null ? null : stats.displayInDb + (enabled ? stats.gainDb : 0)
      stats.history.push({ inDb: stats.displayInDb, outDb: stats.displayOutDb })
      if (stats.history.length > LEVELER_HISTORY_SIZE) stats.history.shift()
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => () => {
    teardown()
    ctxRef.current?.close?.().catch(() => {})
    ctxRef.current = null
  }, [])

  const updateSettings = useCallback((patch) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      next.targetDb = clamp(Math.round(next.targetDb), LEVELER_TARGET_MIN, LEVELER_TARGET_MAX)
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }, [])

  // À appeler à la lecture : le navigateur peut suspendre le contexte audio.
  const resume = useCallback(() => {
    const ctx = ctxRef.current
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
  }, [])

  // Analyseur placé après la correction : spectre du son réellement entendu (pour l'animation).
  const getOutputAnalyser = useCallback(() => graphRef.current?.output || null, [])

  return { settings, updateSettings, statsRef, resume, getOutputAnalyser }
}
