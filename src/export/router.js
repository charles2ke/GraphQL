import express from 'express';

import { findAccessViolation } from '../auth/policy.js';
import { InvalidCursorError } from '../pagination/cursor.js';
import { datasets, loadDataset, datasetNames } from './datasets.js';
import { buildWorkbook, XLSX_CONTENT_TYPE } from './xlsx.js';

const ERROR_COLUMNS = [
  { key: 'source', header: 'Source' },
  { key: 'code', header: 'Code' },
  { key: 'category', header: 'Category' },
  { key: 'status', header: 'Status' },
  { key: 'retryable', header: 'Retryable' },
  { key: 'message', header: 'Message' },
];
const DEFAULT_MAX_EXPORT_ROWS = 10000;

/**
 * Express router exposing spreadsheet downloads.
 *
 * `GET /export` lists the datasets, `GET /export/:dataset(.xlsx)` streams the
 * workbook. Finance datasets accept the same filter/pagination query
 * parameters as their GraphQL counterparts.
 *
 * With `authRequired`, listing needs an authenticated `req.principal` and each
 * dataset needs its `scopes`.
 */
export function createExportRouter({
  store,
  finance,
  logger,
  maxExportRows = DEFAULT_MAX_EXPORT_ROWS,
  authRequired = false,
} = {}) {
  const router = express.Router();

  /** Answers 401/403 and returns false when the caller lacks `scopes`. */
  function authorize(req, res, scopes) {
    const violation = authRequired ? findAccessViolation(req.principal, scopes) : null;
    if (!violation) return true;
    res.status(violation.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: violation.message, code: violation.code });
    return false;
  }

  router.get('/', (req, res) => {
    if (!authorize(req, res, [])) return;
    res.json({ datasets: datasetNames, format: 'xlsx' });
  });

  router.get('/:dataset', async (req, res) => {
    // Accept both /export/users and /export/users.xlsx.
    const name = req.params.dataset.replace(/\.xlsx$/i, '');
    // Unknown names hold no data, so signed-in callers get the usual 404.
    if (!authorize(req, res, Object.hasOwn(datasets, name) ? datasets[name].scopes : [])) return;

    try {
      const { filename, sheets, errors = [] } = await loadDataset(name, req.query, { store, finance, maxExportRows });
      // Partial finance results carry upstream errors; surface them in the
      // workbook instead of silently shipping incomplete data.
      const allSheets = errors.length > 0 ? [...sheets, { name: 'Errors', columns: ERROR_COLUMNS, rows: errors }] : sheets;
      const workbook = buildWorkbook({ sheets: allSheets });

      res.set('content-type', XLSX_CONTENT_TYPE);
      res.set('content-disposition', `attachment; filename="${filename}.xlsx"`);
      res.set('content-length', String(workbook.length));
      res.send(workbook);
    } catch (error) {
      const statusCode = error instanceof InvalidCursorError ? 400 : error?.statusCode ?? 500;
      if (statusCode >= 500) {
        logger?.error('export failed', { requestId: req.requestId, dataset: name, error: error?.message ?? String(error) });
      }
      res.status(statusCode).json({
        error: statusCode >= 500 ? 'export failed' : error.message,
        ...(error?.datasets ? { datasets: error.datasets } : {}),
      });
    }
  });

  return router;
}
