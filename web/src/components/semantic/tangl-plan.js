import { api } from '@/api'
import { loadTanglScene } from '@/components/tangl-viewer/load-scene'
import { buildTanglPlan, indexTanglPlan } from './tangl-plan-geometry.js'

// Multiple report leaves can be mounted during navigation. Keep just one
// headless scene per report and selection, without mounting a WebGL renderer.
const scenes = new Map()

async function loadScene(entry, reportId, setIds) {
  const { signal } = entry.controller
  const data = await api.tanglPlanElements({ reportId, setIds })
  const models = (data.models || []).filter((model) => model.items.length)
  if (!models.length) return null
  signal.throwIfAborted()
  const manager = await loadTanglScene(models.map((model) => model.versionId), { signal })
  entry.manager = manager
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

export function acquireTanglPlan(reportId, setIds, dataVersion, refreshRevision) {
  const key = JSON.stringify([reportId, setIds, dataVersion, refreshRevision])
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
