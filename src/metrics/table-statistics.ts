import {
  nanAsNull,
  readRows,
  tableInfoSource,
  tableSource,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import { scalar, type MetricValue, type ProfileResult } from '../types.js';
import * as metricIds from './dictionary.js';

export function tableSizeSql(
  tableName: string,
  metric: string,
): string | undefined {
  switch (metric) {
    case metricIds.ROW_COUNT:
      return 'count(*)';
    case metricIds.COLUMN_COUNT:
      return `(SELECT count(*) FROM ${tableInfoSource(tableName)})`;
    default:
      return undefined;
  }
}

export function tableMissingnessSql(
  metric: string,
  columns: readonly DuckDBColumn[],
  input: (column: DuckDBColumn) => string,
): string | undefined {
  if (!Object.hasOwn(metricIds.dictionary.table.missingness, metric)) return undefined;
  if (!columns.length) return '0';

  // Flat lists keep expression depth constant as the schema grows.
  const counts = columns.map((column) => `count(${input(column)})`);
  if (metric === metricIds.ALL_MISSING_COLUMN_COUNT) {
    const allMissing = counts.map((count) => `(${count} = 0)::BIGINT`);
    return `CASE WHEN count(*) > 0 THEN list_sum([${allMissing.join(', ')}]) ELSE 0 END`;
  }
  if (metric === metricIds.COLUMNS_WITH_MISSING_COUNT) {
    const incomplete = counts.map((count) => `(${count} < count(*))::BIGINT`);
    return `list_sum([${incomplete.join(', ')}])`;
  }

  const missing = `(count(*)::HUGEINT * ${columns.length} - list_sum([${counts.join(', ')}]))`;
  return metric === metricIds.MISSING_CELL_RATE
    ? `coalesce(${missing} / nullif(count(*)::DOUBLE * ${columns.length}, 0), 0)`
    : missing;
}

export function columnTypeCounts(tableName: string, types: readonly string[]): ProfileResult {
  const counts = new Map<string, number>();
  for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
  return {
    protocol_version: 1,
    table_name: tableName,
    columns: [],
    metric: metricIds.COLUMN_TYPE_COUNTS,
    parameters: {},
    value: {
      type: 'object',
      value: Object.fromEntries([...counts].map(([type, count]) => [type, scalar('integer', count)])),
    },
  };
}

type DuplicateGroupMetric = keyof typeof metricIds.dictionary.table.duplicateGroups;
export const duplicateGroupMetrics = Object.keys(metricIds.dictionary.table.duplicateGroups) as readonly DuplicateGroupMetric[];

export async function duplicateGroupStatistics(
  connection: DuckDBConnection,
  tableName: string,
  columns: readonly DuckDBColumn[],
  metrics: readonly DuplicateGroupMetric[],
): Promise<ProfileResult[]> {
  if (!metrics.length) return [];
  const source = tableSource(tableName);
  // Group the selected columns after treating floating NaN as NULL.
  const group = columns.length
    ? `SELECT count(*) AS n FROM ${source} GROUP BY ${columns.map(nanAsNull).join(', ')} HAVING count(*) > 1`
    : 'SELECT 0 AS n WHERE false';
  const aggregates = ['count(*)::VARCHAR AS n'];
  if (metrics.includes(metricIds.DUPLICATE_GROUP_RATE)) aggregates.push(`(SELECT count(*) FROM ${source}) AS total`);
  if (metrics.includes(metricIds.DUPLICATE_GROUP_ROW_COUNT)) aggregates.push('coalesce(list(n ORDER BY n DESC), []) AS groups');
  const [row] = await readRows(connection, `SELECT ${aggregates.join(', ')} FROM (${group})`);

  return metrics.map((metric) => {
    let value: MetricValue;
    switch (metric) {
      case metricIds.DUPLICATE_GROUP_COUNT:
        value = scalar('integer', row.n);
        break;
      case metricIds.DUPLICATE_GROUP_RATE: {
        const total = Number(row.total);
        value = scalar('number', total ? Number(row.n) / total : 0);
        break;
      }
      case metricIds.DUPLICATE_GROUP_ROW_COUNT:
        value = { type: 'list', value: (row.groups as unknown[]).map((count) => scalar('integer', count)) };
        break;
    }
    return { protocol_version: 1, table_name: tableName, columns: [], metric, parameters: {}, value };
  });
}
