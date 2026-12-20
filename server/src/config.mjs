// Global configuration for the BimContour BI server.
import path from 'node:path';
import fs from 'node:fs';

// server/src/config.mjs -> repo root is ../..
export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const DATA_DIR = process.env.BIMCONTOUR_DATA_DIR || path.join(ROOT, 'data');
export const RAW_DIR = path.join(DATA_DIR, 'raw');
export const DB_PATH = path.join(DATA_DIR, 'bimcontour-bi.sqlite');
export const LOG_PATH = path.join(DATA_DIR, 'server.log');
export const SEED_DIR = path.join(ROOT, 'server', 'seed');
export const SEMANTIC_DIR = path.join(SEED_DIR, 'semantic');
export const WEB_DIST = process.env.WEB_DIST || path.join(ROOT, 'web', 'dist');

// Fallback-пути для Revit CSV и экспликации продукта. Основной способ задания
// источников — загрузка файлов в «Настройках» отчёта (они сохраняются в
// data/reports/<reportId>/); env-переменные нужны только как запасной вариант.
export const REVIT_ROOMS_DIR = process.env.BIMCONTOUR_BI_REVIT_ROOMS_DIR || '';

export const PRODUCT_EXPLICATION_PATH = process.env.BIMCONTOUR_BI_PRODUCT_EXPLICATION || '';

// Внешний сервис «Квартальный расчет» — источник довносов и значений листа «ТЭП».
export const EXTERNAL_DOVNOS_URL = process.env.BIMCONTOUR_BI_DOVNOS_URL || 'http://127.0.0.1:8770/';

export const PORT = Number(process.env.PORT || 8790);
export const HOST = process.env.HOST || '127.0.0.1';

export const APP = { name: 'BimContour BI', version: '0.1.0', port: PORT };

export const TANGL = {
  platform: 'https://platform.tangl.cloud',
  cache: 'https://cache.tangl.cloud',
  auth: 'https://auth.tangl.cloud',
  // Необязательный запасной ID компании. Рабочий ID берётся из JWT или
  // Auth.SelectedCompanyId; в публичном репозитории значение не задано.
  companyIdFallback: process.env.BIMCONTOUR_TANGL_COMPANY_ID || '',
};

// Второй источник данных — BimContour Storage (отдельный открытый сервис
// BimContour/bimcontour-storage, по умолчанию http://127.0.0.1:8788).
// BI читает из него каталог моделей, поля и строки; Revit-плагин пишет туда выгрузки.
export const BIMCONTOUR_STORAGE_URL = String(
  process.env.BIMCONTOUR_STORAGE_URL || 'http://127.0.0.1:8788',
).replace(/\/+$/, '');

// Network timings: first getTable for a new column batch may build Tangl cache for minutes.
export const HTTP = {
  timeoutMs: 15 * 60 * 1000,
  metaTimeoutMs: 2 * 60 * 1000,
  columnsTimeoutMs: 2 * 60 * 1000,
  retries: 3,
  retryDelaysMs: [2000, 5000, 10000],
  batchSize: 20,
};

// Basic columns always present in getTable response; they do not consume the 20-property limit.
export const BASE_COLUMNS = [
  'Id', 'Guid', 'Name', 'Type', 'ElementGuid', 'Category',
  'ElNum', 'ModelId', 'ModelName', 'ModelVersionId', 'IsRef',
];
export const BASE_COLUMN_SET = new Set(BASE_COLUMNS);
export const GUID_COLUMN = 'Guid';

// Extra display fields required by the v1 report (in addition to seed.meta.showFields).
export const EXTRA_SHOW_FIELDS = [
  'Materials.0.Volume',
  'Pars.Ширина',
  "Pars.Тип.Pars['Код по классификатору']",
  'Pars.ADSK_Количество',
];

// Fields used for building / floor slices in reports.
export const BUILDING_FIELD = "Pars['KS_Номер корпуса']";
export const FLOOR_FIELD = "Pars['KS_Номер этажа']";

export const TOKEN_CFG_PATH = process.env.TANGL_CFG_PATH
  || path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), 'Tangl', 'Revit', 'TanglExportRevit.cfg');

export function ensureDirs() {
  for (const dir of [DATA_DIR, RAW_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
