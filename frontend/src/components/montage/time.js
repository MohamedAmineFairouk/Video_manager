export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00.0'
  const s = Math.max(0, seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const secText = sec.toFixed(1).padStart(4, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${secText}` : `${m}:${secText}`
}

// Accepte "75", "1:15", "1:15.5", "1:02:03"
export function parseTime(text) {
  const parts = String(text).trim().split(':').map((p) => Number(p.replace(',', '.')))
  if (!parts.length || parts.some((p) => !Number.isFinite(p) || p < 0)) return null
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}
