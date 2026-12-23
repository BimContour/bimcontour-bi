import { api } from '@/api'

function waitForScene(manager, versions, signal) {
  return new Promise((resolve, reject) => {
    function done(error) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', aborted)
      if (error) reject(error)
      else resolve()
    }
    const aborted = () => done(signal.reason)
    const timer = setTimeout(() => done(new Error('Tangl не успел загрузить геометрию модели.')), 120_000)
    signal?.addEventListener('abort', aborted, { once: true })
    manager.onAllLoaded(() => done())
    manager.onNotFound(() => done(new Error('В Tangl не найдена выбранная версия модели.')))
    manager.onError(() => done(new Error('Tangl не смог загрузить геометрию выбранной модели.')))
    try {
      manager.load(versions)
    } catch (error) {
      done(error)
    }
  })
}

export async function loadTanglScene(versionIds, { signal } = {}) {
  const [session, { SceneManager }] = await Promise.all([
    api.viewerSession(versionIds[0]), import('tangl-viewer'),
  ])
  signal?.throwIfAborted()
  if (!session?.token) throw new Error('Для загрузки геометрии нужна действующая сессия Tangl.')
  const manager = new SceneManager()
  try {
    manager.setToken(session.token)
    if (session.server) manager.setServer(session.server)
    await waitForScene(manager, [...new Set(versionIds)], signal)
    signal?.throwIfAborted()
    return manager
  } catch (error) {
    manager.destroy()
    throw error
  }
}
