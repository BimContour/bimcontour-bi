/**
 * Клиентский кэш данных отчёта в IndexedDB (CR-2026-12-14-report-cache).
 *
 * Записи адресуются ключом (отчёт/лист/наборы/корпус/страница) и версией
 * данных отчёта (dataVersion из GET /api/reports/:id). getCachedReport отдаёт
 * payload только при совпадении версии: при пересчёте/смене исходных моделей
 * dataVersion меняется и запись считается промахом.
 *
 * Все операции «best effort»: при отсутствии IndexedDB, ошибках квоты или
 * повреждённых данных функции не бросают исключений (get → null, put → no-op).
 */
const DB_NAME = 'bimcontour-report-cache'
const DB_VERSION = 1
const STORE = 'entries'
/** Сколько записей храним; самые старые (по savedAt) вытесняются при переполнении. */
const MAX_ENTRIES = 80

let dbPromise = null

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function openDb() {
  if (!hasIndexedDb()) return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    let request
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      dbPromise = null
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      try {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'key' })
          store.createIndex('savedAt', 'savedAt')
        } else {
          const store = request.transaction.objectStore(STORE)
          if (!store.indexNames.contains('savedAt')) store.createIndex('savedAt', 'savedAt')
        }
      } catch {
        /* ошибка миграции — транзакция откатится, open завершится ошибкой */
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      dbPromise = null
      resolve(null)
    }
    request.onblocked = () => {
      dbPromise = null
      resolve(null)
    }
  })
  return dbPromise
}

async function idbGet(key) {
  try {
    const db = await openDb()
    if (!db) return null
    return await new Promise((resolve) => {
      let done = false
      const finish = (value) => {
        if (done) return
        done = true
        resolve(value)
      }
      try {
        const tx = db.transaction(STORE, 'readonly')
        const request = tx.objectStore(STORE).get(key)
        request.onsuccess = () => finish(request.result ?? null)
        request.onerror = () => finish(null)
        tx.onabort = () => finish(null)
        tx.onerror = () => finish(null)
      } catch {
        finish(null)
      }
    })
  } catch {
    return null
  }
}

async function idbPut(entry) {
  try {
    const db = await openDb()
    if (!db) return
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      try {
        const tx = db.transaction(STORE, 'readwrite')
        tx.oncomplete = () => finish()
        tx.onerror = () => finish()
        tx.onabort = () => finish()
        tx.objectStore(STORE).put(entry)
      } catch {
        finish()
      }
    })
  } catch {
    /* квота/IDB недоступны — кэш не обязателен */
  }
}

/** Удалить самые старые записи, если их больше MAX_ENTRIES. */
async function pruneOldEntries() {
  try {
    const db = await openDb()
    if (!db) return
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      try {
        const tx = db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        tx.oncomplete = () => finish()
        tx.onabort = () => finish()
        tx.onerror = () => finish()
        const countRequest = store.count()
        countRequest.onerror = () => finish()
        countRequest.onsuccess = () => {
          const total = Number(countRequest.result) || 0
          if (total <= MAX_ENTRIES) {
            finish()
            return
          }
          let toDelete = total - MAX_ENTRIES
          let deleted = 0
          let cursorRequest
          try {
            // Индекс savedAt: курсор идёт от старых к новым; значение записи не читаем,
            // чтобы не десериализовать тяжёлый payload.
            cursorRequest = store.index('savedAt').openCursor()
          } catch {
            finish()
            return
          }
          cursorRequest.onerror = () => finish()
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor || deleted >= toDelete) {
              finish()
              return
            }
            try {
              store.delete(cursor.primaryKey)
            } catch {
              finish()
              return
            }
            deleted += 1
            cursor.continue()
          }
        }
      } catch {
        finish()
      }
    })
  } catch {
    /* очистка не критична */
  }
}

function normalizeVersion(dataVersion) {
  if (dataVersion === undefined || dataVersion === null) return ''
  return String(dataVersion)
}

/**
 * Прочитать payload из кэша. Возвращает данные только если запись есть и её
 * dataVersion совпадает с текущей; иначе null. Никогда не reject.
 */
export async function getCachedReport(key, dataVersion) {
  const version = normalizeVersion(dataVersion)
  if (!key || !version || !hasIndexedDb()) return null
  try {
    const entry = await idbGet(String(key))
    if (!entry || typeof entry !== 'object') return null
    if (normalizeVersion(entry.dataVersion) !== version) return null
    const payload = entry.payload
    return payload === undefined || payload === null ? null : payload
  } catch {
    return null
  }
}

/**
 * Записать payload в кэш под ключом и версией данных. Без dataVersion не пишет;
 * ошибки квоты/IDB/structured clone глотаются. Никогда не reject.
 */
export async function putCachedReport(key, dataVersion, payload) {
  const version = normalizeVersion(dataVersion)
  if (!key || !version || payload === undefined || payload === null || !hasIndexedDb()) return
  try {
    await idbPut({
      key: String(key),
      dataVersion: version,
      payload,
      savedAt: Date.now(),
    })
    await pruneOldEntries()
  } catch {
    /* кэш не обязателен */
  }
}

/** Наборы из снимка отчёта: привести к строкам, убрать пустые и отсортировать. */
export function normalizeSetIds(setIds) {
  const list = Array.isArray(setIds) ? setIds : String(setIds ?? '').split(',')
  return list
    .map((id) => String(id ?? '').trim())
    .filter(Boolean)
    .sort((a, b) => {
      const na = Number(a)
      const nb = Number(b)
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
      return a.localeCompare(b)
    })
}

/** Ключ кэша матрицы «Общего»: general:${reportId}:${sheetId}:${setIds sorted}:${building}. */
export function generalCacheKey({ reportId, sheetId, setIds, building } = {}) {
  return `general:${reportId ?? ''}:${sheetId || 'general'}:${normalizeSetIds(setIds).join(',')}:${building || ''}`
}

/** Ключ кэша детального листа: page:${reportId}:${page}:${setIds sorted}. */
export function pageCacheKey({ reportId, page, setIds, source = 'tangl' } = {}) {
  return `page:${reportId ?? ''}:${page || ''}:${normalizeSetIds(setIds).join(',')}:${source}`
}

/** Ключ кэша индекса статей: selection-index:${reportId}:${sheetId}:${setIds sorted}:${building}. */
export function selectionIndexCacheKey({ reportId, sheetId, setIds, building } = {}) {
  return `selection-index:${reportId ?? ''}:${sheetId || 'general'}:${normalizeSetIds(setIds).join(',')}:${building || ''}`
}
