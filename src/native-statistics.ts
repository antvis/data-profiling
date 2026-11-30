import { identifier, nanAsNull, tableSource, type ProfileColumn, type ProfilingConnection } from './duckdb.js';
import { scalar, type MetricValue, type ProfileResult } from './types.js';

export const duplicateGroupMetrics = ['duplicate_group_count', 'duplicate_group_rate', 'duplicate_group_row_count'] as const;
type DuplicateGroupMetric = (typeof duplicateGroupMetrics)[number];

export async function duplicateGroupStatistics(
  connection: ProfilingConnection,
  tableName: string,
  columns: readonly ProfileColumn[],
  metrics: readonly DuplicateGroupMetric[],
): Promise<ProfileResult[]> {
  if (!metrics.length) return [];
  const source = tableSource(tableName);
  // Group the selected columns after treating floating NaN as NULL.
  const group = columns.length
    ? `SELECT count(*) AS n FROM ${source} GROUP BY ${columns.map(nanAsNull).join(', ')} HAVING count(*) > 1`
    : 'SELECT 0 AS n WHERE false';
  const aggregates = ['count(*)::VARCHAR AS n'];
  if (metrics.includes('duplicate_group_rate')) aggregates.push(`(SELECT count(*) FROM ${source}) AS total`);
  if (metrics.includes('duplicate_group_row_count')) aggregates.push('coalesce(list(n ORDER BY n DESC), []) AS groups');
  const [row] = (await connection.runAndReadAll(`SELECT ${aggregates.join(', ')} FROM (${group})`)).getRowObjectsJson();

  return metrics.map((metric) => {
    let value: MetricValue;
    switch (metric) {
      case 'duplicate_group_count':
        value = scalar('integer', row.n);
        break;
      case 'duplicate_group_rate': {
        const total = Number(row.total);
        value = scalar('number', total ? Number(row.n) / total : 0);
        break;
      }
      case 'duplicate_group_row_count':
        value = { type: 'list', value: (row.groups as unknown[]).map((count) => scalar('integer', count)) };
        break;
    }
    return { protocol_version: 1, table_name: tableName, columns: [], metric, parameters: {}, value };
  });
}

export async function pearsonCorrelations(
  connection: ProfilingConnection,
  tableName: string,
  numericColumns: readonly string[],
): Promise<ProfileResult[]> {
  const pairs = numericColumns.flatMap((a, i) => numericColumns.slice(i + 1).map((b) => [a, b]));
  if (!pairs.length) return [];
  // Both columns must be finite in each contributing row.
  const sql = pairs.map(([a, b], i) => {
    const left = identifier(a);
    const right = identifier(b);
    return `corr(${left}, ${right}) FILTER (WHERE isfinite(${left}) AND isfinite(${right})) AS p${i}`;
  }).join(', ');
  const [row] = (await connection.runAndReadAll(`SELECT ${sql} FROM ${tableSource(tableName)}`)).getRowObjectsJson();
  return pairs.map((columns, i) => ({
    protocol_version: 1,
    table_name: tableName,
    columns,
    metric: 'pearson_r',
    parameters: {},
    value: scalar('number', row[`p${i}`]),
  }));
}
