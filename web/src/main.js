import { createApp } from 'vue'

import App from './App.vue'
import './styles/theme.css'
import './styles/base.css'

let checkingBuild = false
window.addEventListener('vite:preloadError', async () => {
  if (checkingBuild) return
  checkingBuild = true
  try {
    const entry = await fetch(import.meta.url, { method: 'HEAD', cache: 'no-store' })
    // Older servers return the SPA document for missing assets.
    if (entry.status === 404 || entry.headers.get('content-type')?.startsWith('text/html')) {
      window.location.reload()
    }
  } catch {
    // Let the caller handle the original import error if the server is unreachable.
  } finally {
    checkingBuild = false
  }
})

createApp(App).mount('#app')
