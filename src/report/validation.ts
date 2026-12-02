import type { MetricValue, ProfileResult } from '../types.js';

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
