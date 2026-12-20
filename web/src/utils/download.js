/**
 * Скачивание Blob из браузера: временная ссылка + клик по <a download>.
 * Ссылку освобождаем после клика; в Safari/Chrome этого достаточно, повторный
 * объект-URL не нужен.
 */
export function downloadBlob(blob, filename) {
  if (!blob) return false
  const name = String(filename || 'download.bin').trim() || 'download.bin'
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Даём браузеру начать загрузку, затем освобождаем URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return true
}
