// Petites notifications de confirmation (« toasts »), affichées par <Toaster /> dans un coin de l'écran.
// Utilisable partout, sans contexte React :  toast.success('Ajouté aux favoris', { icon: '♥' })

let nextId = 1
const listeners = new Set()

function emit(type, message, options = {}) {
  if (!message) return
  const item = {
    id: nextId++,
    type,
    message,
    icon: options.icon,
    detail: options.detail,
    duration: options.duration ?? (type === 'error' ? 5000 : 2800),
  }
  listeners.forEach((fn) => fn(item))
  return item.id
}

export const toast = {
  success: (message, options) => emit('success', message, options),
  info: (message, options) => emit('info', message, options),
  error: (message, options) => emit('error', message, options),
}

export function subscribeToasts(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
