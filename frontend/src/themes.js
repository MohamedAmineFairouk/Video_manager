// Thèmes disponibles (couleurs définies dans styles/themes.css).
export const DEFAULT_THEME = 'netflix'

// Noir et rouge par défaut, et uniquement des variantes proches du rouge.
// Un ancien thème mémorisé qui n'existe plus retombe sur le thème par défaut (applyTheme).
export const THEMES = [
  { id: 'netflix', name: 'Noir et rouge (défaut)', swatches: ['#000000', '#262626', '#e50914', '#ff3b30', '#b91c1c'] },
  { id: 'bordeaux', name: 'Bordeaux (noir et lie-de-vin)', swatches: ['#080204', '#2a2023', '#b0183e', '#e13c5f', '#801230'] },
  { id: 'cramoisi', name: 'Cramoisi (gris anthracite)', swatches: ['#0c0c0e', '#323234', '#dc143c', '#f43f5e', '#9f1239'] },
  { id: 'rubis', name: 'Rubis (rouge rosé)', swatches: ['#0a0306', '#30282b', '#e11d48', '#fb7185', '#be123c'] },
  { id: 'braise', name: 'Braise (rouge et orange)', swatches: ['#0c0603', '#322c28', '#dc2626', '#f97316', '#c2410c'] },
  { id: 'corail', name: 'Corail (rouge orangé)', swatches: ['#0a0606', '#302c2c', '#ef4444', '#fb715a', '#dc503c'] },
  { id: 'sang', name: 'Rouge sang (noir profond)', swatches: ['#000000', '#252323', '#9b0812', '#c81020', '#6e060e'] },
]

const STORAGE_KEY = 'ar44.theme'

// Applique un thème sur <html data-theme="..."> (le thème par défaut = pas d'attribut).
export function applyTheme(id) {
  const theme = THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME
  if (theme === DEFAULT_THEME) delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  try { localStorage.setItem(STORAGE_KEY, theme) } catch { /* stockage indisponible */ }
  return theme
}

// Thème mémorisé dans le navigateur : appliqué dès le démarrage, avant la réponse du serveur.
export function savedTheme() {
  try { return localStorage.getItem(STORAGE_KEY) || DEFAULT_THEME } catch { return DEFAULT_THEME }
}
