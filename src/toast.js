let toastTimer = null

export function showToast(message, isError = false) {
  const toast = document.getElementById('toast')
  if (!toast) return
  toast.textContent = message
  toast.className = `toast show${isError ? ' error' : ''}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.className = 'toast'
    toastTimer = null
  }, 2500)
}
