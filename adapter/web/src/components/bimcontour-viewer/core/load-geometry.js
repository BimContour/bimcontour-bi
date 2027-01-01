import { apiState } from '@/api/state'
import { loadVersionGeometry } from './storage.js'

export async function loadBimContourGeometry(versionId, _setId, options = {}) {
  if (apiState.mode !== 'live') return []
  const url = '/api/viewer/bimcontour/geometry'
  const query = '?versionId=' + encodeURIComponent(versionId)
  const { items } = await loadVersionGeometry({
    ...options,
    versionId,
    assetUrl: part => url + '/v2/' + part + query,
    legacyPage: async (offset, limit, signal) => {
      const response = await fetch(url + query + '&offset=' + offset + '&limit=' + limit, { signal })
      if (!response.ok) throw Error('BimContour Storage HTTP ' + response.status)
      return response.json()
    },
  })
  return items
}
