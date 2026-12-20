// Источники данных детальных листов, сохраняемые для отчёта.
//
// CSV-выгрузка Revit и экспликация продукта (Excel) больше не привязаны к
// одному пути на диске: файлы можно загрузить в «Настройках» отчёта, они
// сохраняются в data/reports/<reportId>/ и переиспользуются всеми запросами
// этого отчёта. Если файлы не загружены, как fallback используются пути из
// окружения (BIMCONTOUR_BI_REVIT_ROOMS_DIR / BIMCONTOUR_BI_PRODUCT_EXPLICATION).
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR, REVIT_ROOMS_DIR, PRODUCT_EXPLICATION_PATH } from './config.mjs';

const REPORTS_ROOT = path.join(DATA_DIR, 'reports');

function reportNumber(reportId) {
  const id = Number(reportId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function reportDataDir(reportId) {
  const id = reportNumber(reportId);
  return id ? path.join(REPORTS_ROOT, String(id)) : '';
}

export function reportRevitUploadDir(reportId) {
  const root = reportDataDir(reportId);
  return root ? path.join(root, 'revit-csv') : '';
}

export function reportProductUploadDir(reportId) {
  const root = reportDataDir(reportId);
  return root ? path.join(root, 'product-explication') : '';
}

function cleanFileName(raw) {
  let name = String(raw ?? '').replace(/\\/g, '/');
  name = name.slice(name.lastIndexOf('/') + 1).trim();
  name = name.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '');
  return name.slice(0, 180);
}

/** Имя CSV-файла: basename без путей и только .csv; пусто/не .csv → ошибка. */
export function normalizeCsvFileName(raw) {
  const name = cleanFileName(raw);
  if (!name || !/\.csv$/i.test(name)) {
    const error = new Error('Имя файла должно быть в формате .csv');
    error.code = 'bad_file_name';
    throw error;
  }
  return name;
}

export function normalizeXlsxFileName(raw) {
  const name = cleanFileName(raw);
  if (!name || !/\.(xlsx|xlsm)$/i.test(name)) {
    const error = new Error('Имя файла должно быть в формате .xlsx');
    error.code = 'bad_file_name';
    throw error;
  }
  return name;
}

function listUploaded(dir, predicate) {
  if (!dir) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !predicate(entry.name)) continue;
    try {
      const stat = fs.statSync(path.join(dir, entry.name));
      files.push({
        name: entry.name,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    } catch {
      /* файл мог исчезнуть между readdir и stat */
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
  return files;
}

/** Загруженные CSV отчёта: [{ name, size, updatedAt }]. */
export function listReportRevitFiles(reportId) {
  return listUploaded(reportRevitUploadDir(reportId), (name) => /\.csv$/i.test(name));
}

/** Загруженные файлы экспликации отчёта: [{ name, size, updatedAt }]. */
export function listReportProductFiles(reportId) {
  return listUploaded(reportProductUploadDir(reportId), (name) => /\.(xlsx|xlsm)$/i.test(name));
}

/** Папка CSV для отчёта: загруженные файлы, иначе env-fallback. */
export function getReportRevitDir(reportId) {
  if (listReportRevitFiles(reportId).length) return reportRevitUploadDir(reportId);
  return REVIT_ROOMS_DIR || '';
}

/** Файл экспликации для отчёта: загруженный, иначе env-fallback. */
export function getReportProductExplicationPath(reportId) {
  const files = listReportProductFiles(reportId);
  if (files.length) return path.join(reportProductUploadDir(reportId), files[0].name);
  return PRODUCT_EXPLICATION_PATH || '';
}

/** Текущее состояние источников для UI/API. */
export function getReportDataSources(reportId) {
  const revitFiles = listReportRevitFiles(reportId);
  const productFiles = listReportProductFiles(reportId);
  const revitDefaultDir = REVIT_ROOMS_DIR || '';
  const productDefaultPath = PRODUCT_EXPLICATION_PATH || '';
  return {
    revit: {
      source: revitFiles.length ? 'upload' : revitDefaultDir ? 'default' : 'none',
      dir: revitFiles.length ? reportRevitUploadDir(reportId) : revitDefaultDir,
      uploaded: revitFiles,
      defaultDir: revitDefaultDir,
    },
    productExplication: {
      source: productFiles.length ? 'upload' : productDefaultPath ? 'default' : 'none',
      path: productFiles.length
        ? path.join(reportProductUploadDir(reportId), productFiles[0].name)
        : productDefaultPath,
      uploaded: productFiles[0] || null,
      files: productFiles,
      defaultPath: productDefaultPath,
    },
  };
}

function writeFileAtomic(target, data) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temp, data);
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    // Windows иногда не заменяет существующий файл rename-ом.
    try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
    try {
      fs.renameSync(temp, target);
    } catch (retryError) {
      try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
      throw retryError || error;
    }
  }
}

export function saveReportRevitCsv(reportId, rawName, data) {
  const id = reportNumber(reportId);
  if (!id) throw new Error('Некорректный отчёт');
  const name = normalizeCsvFileName(rawName);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  if (!buffer.length) {
    const error = new Error('Файл CSV пустой');
    error.code = 'empty_file';
    throw error;
  }
  const dir = reportRevitUploadDir(id);
  const target = path.join(dir, name);
  writeFileAtomic(target, buffer);
  const stat = fs.statSync(target);
  return { name, size: stat.size, updatedAt: stat.mtime.toISOString() };
}

export function deleteReportRevitCsv(reportId, rawName) {
  const id = reportNumber(reportId);
  if (!id) return false;
  const name = normalizeCsvFileName(rawName);
  const target = path.join(reportRevitUploadDir(id), name);
  try {
    fs.unlinkSync(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export function clearReportRevitCsv(reportId) {
  const id = reportNumber(reportId);
  if (!id) return 0;
  const files = listReportRevitFiles(id);
  let removed = 0;
  for (const file of files) {
    try {
      fs.unlinkSync(path.join(reportRevitUploadDir(id), file.name));
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

export function saveReportProductExplication(reportId, rawName, data) {
  const id = reportNumber(reportId);
  if (!id) throw new Error('Некорректный отчёт');
  const name = normalizeXlsxFileName(rawName);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  if (!buffer.length) {
    const error = new Error('Файл Excel пустой');
    error.code = 'empty_file';
    throw error;
  }
  const dir = reportProductUploadDir(id);
  fs.mkdirSync(dir, { recursive: true });
  // В отчёте храним одну актуальную экспликацию — заменяем загруженную.
  for (const file of listReportProductFiles(id)) {
    try { fs.unlinkSync(path.join(dir, file.name)); } catch { /* ignore */ }
  }
  const target = path.join(dir, name);
  writeFileAtomic(target, buffer);
  const stat = fs.statSync(target);
  return { name, size: stat.size, updatedAt: stat.mtime.toISOString() };
}

export function deleteReportProductExplication(reportId) {
  const id = reportNumber(reportId);
  if (!id) return 0;
  const files = listReportProductFiles(id);
  let removed = 0;
  for (const file of files) {
    try {
      fs.unlinkSync(path.join(reportProductUploadDir(id), file.name));
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

/** Скопировать сохранённые источники при копировании отчёта. */
export function copyReportDataSources(sourceReportId, targetReportId) {
  const sourceId = reportNumber(sourceReportId);
  const targetId = reportNumber(targetReportId);
  if (!sourceId || !targetId || sourceId === targetId) return;
  for (const [sourceDir, targetDir, predicate] of [
    [reportRevitUploadDir(sourceId), reportRevitUploadDir(targetId), (name) => /\.csv$/i.test(name)],
    [reportProductUploadDir(sourceId), reportProductUploadDir(targetId), (name) => /\.(xlsx|xlsm)$/i.test(name)],
  ]) {
    if (!sourceDir || !fs.existsSync(sourceDir)) continue;
    let entries;
    try { entries = fs.readdirSync(sourceDir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !predicate(entry.name)) continue;
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(path.join(sourceDir, entry.name), path.join(targetDir, entry.name));
    }
  }
}

/** Удалить сохранённые файлы отчёта (например, при удалении временного отчёта/теста). */
export function removeReportDataSources(reportId) {
  const id = reportNumber(reportId);
  if (!id) return;
  const dir = reportDataDir(id);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
