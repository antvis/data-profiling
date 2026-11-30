import type { MetricValue, ProfileResult } from '../types.js';
import type { ReportRow, ReportRun, ReportTableData } from './data.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate nested values from callers. Track ancestors so shared objects can appear in separate branches. */
function validateValue(value: unknown, parents = new Set<object>()): asserts value is MetricValue {
  if (!isRecord(value) || parents.has(value) || parents.size > 100) throw new TypeError('Invalid or cyclic MetricValue');
  const raw = value.value;
  switch (value.type) {
    case 'null':
      if (raw === null) return;
      break;
    case 'number':
      if (typeof raw === 'number' || raw === 'NaN' || raw === 'Infinity' || raw === '-Infinity') return;
      break;
    case 'boolean':
      if (typeof raw === 'boolean') return;
      break;
    case 'integer':
    case 'decimal':
    case 'string':
    case 'date':
    case 'timestamp':
    case 'timestamptz':
      if (typeof raw === 'string') return;
      break;
    case 'duration':
      if (isRecord(raw) && typeof raw.amount === 'string' && raw.unit === 'nanosecond') return;
      break;
    case 'list':
    case 'object':
      if (value.type === 'list' ? Array.isArray(raw) : isRecord(raw)) {
        parents.add(value);
        for (const item of Object.values(raw as object)) validateValue(item, parents);
        parents.delete(value);
        return;
      }
  }
  throw new TypeError('Invalid MetricValue');
}

export function validateResult(row: unknown): asserts row is ProfileResult {
  if (!isRecord(row) || row.protocol_version !== 1 || typeof row.table_name !== 'string' ||
      !Array.isArray(row.columns) || row.columns.length > 2 || !row.columns.every((name) => typeof name === 'string') ||
      typeof row.metric !== 'string' || !isRecord(row.parameters)) throw new TypeError('Invalid protocol-v1 ProfileResult');
  validateValue(row.value);
}

/** Validate row context before charts use the column positions and matrix dimensions. */
export function indexTableData(input: unknown): Map<string, ReportTableData> {
  if (!Array.isArray(input)) throw new TypeError('Invalid report table data');
  const result = new Map<string, ReportTableData>();
  for (const data of input as readonly ReportTableData[]) {
    if (!data || typeof data.tableName !== 'string' || !data.tableName || result.has(data.tableName) ||
        !Array.isArray(data.columns) || !data.columns.every((name) => typeof name === 'string') ||
        new Set(data.columns).size !== data.columns.length || !Number.isSafeInteger(data.rowCount) || data.rowCount < 0 ||
        !Array.isArray(data.numericColumns) || !data.numericColumns.every((name) => data.columns.includes(name))) {
      throw new TypeError('Invalid report table data');
    }
    const cells = (values: unknown): boolean => Array.isArray(values) && values.length === data.columns.length &&
      values.every((value) => value === null || typeof value === 'string');
    for (const rows of [data.head, data.tail, data.plotRows]) {
      if (!Array.isArray(rows) || !rows.every((row: ReportRow) => row && Number.isSafeInteger(row.position) &&
          row.position >= 1 && row.position <= data.rowCount && cells(row.values))) throw new TypeError('Invalid report rows');
    }
    if (!Array.isArray(data.duplicates) || !data.duplicates.every((row) => row && typeof row.count === 'string' &&
        /^\d+$/.test(row.count) && cells(row.values))) throw new TypeError('Invalid report duplicate groups');
    const heatmap = data.missingCorrelation;
    if (!heatmap || !Array.isArray(heatmap.columns) || !heatmap.columns.every((name) => data.columns.includes(name)) ||
        !Number.isSafeInteger(heatmap.columnCount) || heatmap.columnCount < heatmap.columns.length ||
        !Array.isArray(heatmap.coefficients) || heatmap.coefficients.length !== heatmap.columns.length ||
        !heatmap.coefficients.every((row) => Array.isArray(row) && row.length === heatmap.columns.length &&
          row.every((value) => value === null || (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1)))) {
      throw new TypeError('Invalid report missingness correlations');
    }
    if (data.timeIndex !== undefined && (!data.timeIndex || !data.columns.includes(data.timeIndex.column) ||
        !['numeric', 'date'].includes(data.timeIndex.kind))) throw new TypeError('Invalid report time index');
    result.set(data.tableName, data);
  }
  return result;
}

export function validateRun(run: unknown): asserts run is ReportRun {
  if (!isRecord(run) || typeof run.generatedAt !== 'string' || !Number.isFinite(Date.parse(run.generatedAt)) ||
      typeof run.libraryVersion !== 'string' || !run.libraryVersion ||
      (run.durationMs !== undefined && (typeof run.durationMs !== 'number' || !Number.isFinite(run.durationMs) || run.durationMs < 0)) ||
      (run.configuration !== undefined && !isRecord(run.configuration))) throw new TypeError('Invalid report run');
}
