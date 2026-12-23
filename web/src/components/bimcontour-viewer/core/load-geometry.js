import { api } from '@/api'
import { apiState } from '@/api/state'

const bySet = new Map()
const maxCachedSets = 8

export async function loadBimContourGeometry(versionId, setId) {
  const mode = apiState.mode
  const key = JSON.stringify([mode, versionId, setId])
  if (setId && bySet.has(key)) return bySet.get(key)

  const items = []
  let total
  do {
    const page = await api.bimcontourGeometry({ versionId, offset: items.length, limit: 5000 })
    total = Number(page.total) || 0
    if (!page.items?.length && items.length < total) {
      throw new Error('BimContour вернул неполную геометрию модели')
    }
    for (const item of page.items || []) items.push({ ...item, modelVersionId: versionId })
  } while (items.length < total)

  if (setId && apiState.mode === mode) {
    bySet.set(key, items)
    if (bySet.size > maxCachedSets) bySet.delete(bySet.keys().next().value)
  }
  return items
}
