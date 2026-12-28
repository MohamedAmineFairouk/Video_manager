// Halo qui suit la souris sur les cartes des pages de gestion : on ne fait que placer deux variables CSS,
// le dessin est dans styles/dash.css.
const CARDS = '.stats-chart-card, .st-card, .st-disk, .st-tile, .dash-tile, .dash-panel, .theme-card'

export function followPointer() {
  if (!window.matchMedia('(hover: hover)').matches) return
  let last = null
  let frame = 0
  document.addEventListener('pointermove', (e) => {
    last = e
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const card = last.target.closest?.(CARDS)
      if (!card) return
      const box = card.getBoundingClientRect()
      card.style.setProperty('--mx', `${last.clientX - box.left}px`)
      card.style.setProperty('--my', `${last.clientY - box.top}px`)
    })
  }, { passive: true })
}
