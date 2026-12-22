import { api } from '@/api'
import { buildTanglPlan, indexTanglPlan } from './tangl-plan-geometry.js'

// Multiple report leaves can be mounted during navigation. Keep just one
// headless scene per report and selection, without mounting a WebGL renderer.
const scenes = new Map()

function waitForScene(manager, versions, signal) {
  return new Promise((resolve, reject) => {
    function done(error) {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      if (error) reject(error)
      else resolve()
    }
    const aborted = () => done(signal.reason)
    const timer = setTimeout(() => done(new Error('Tangl не успел загрузить геометрию модели.')), 120_000)
    signal.addEventListener('abort', aborted, { once: true })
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

async function loadScene(entry, reportId, setIds) {
  const { signal } = entry.controller
  const data = await api.tanglPlanElements({ reportId, setIds })
  const models = (data.models || []).filter((model) => model.items.length)
  if (!models.length) return null
  signal.throwIfAborted()
  const [session, { SceneManager }] = await Promise.all([
    api.viewerSession(models[0].versionId), import('tangl-viewer'),
  ])
  signal.throwIfAborted()
  if (!session?.token) throw new Error('Для загрузки геометрии нужна действующая сессия Tangl.')
  const manager = new SceneManager()
  entry.manager = manager
  manager.setToken(session.token)
  if (session.server) manager.setServer(session.server)
  await waitForScene(manager, [...new Set(models.map((model) => model.versionId))], signal)
  signal.throwIfAborted()
  const index = indexTanglPlan(manager, models)
  const plans = new Map()
  return {
    floors: index.floors,
    plan(building, floor) {
      const key = JSON.stringify([building, floor])
      if (!plans.has(key)) {
        plans.set(key, buildTanglPlan(index, building, floor))
        if (plans.size > 16) plans.delete(plans.keys().next().value)
      }
      return plans.get(key)
    },
  }
}

export function acquireTanglPlan(reportId, setIds, dataVersion) {
  const key = JSON.stringify([reportId, setIds, dataVersion])
  let entry = scenes.get(key)
  if (!entry) {
    entry = { controller: new AbortController(), count: 0, manager: null }
    entry.result = loadScene(entry, reportId, setIds).catch((error) => {
      entry.manager?.destroy()
      entry.manager = null
      throw error
    })
    scenes.set(key, entry)
  }
  entry.count++
  return {
    result: entry.result,
    release() {
      if (--entry.count > 0) return
      scenes.delete(key)
      entry.controller.abort()
      entry.manager?.destroy()
      entry.manager = null
    },
  }
}
