import { nanAsNull, quoteIdentifier, readRows, tableSource, type DuckDBColumn, type DuckDBConnection } from './duckdb.js';
import { DUPLICATE_GROUP_COUNT, DUPLICATE_GROUP_RATE, DUPLICATE_GROUP_ROW_COUNT, PEARSON_R, dictionary } from './metrics.js';
import { scalar, type MetricValue, type ProfileResult } from './types.js';

type DuplicateGroupMetric = keyof typeof dictionary.table.duplicateGroups;
export const duplicateGroupMetrics = Object.keys(dictionary.table.duplicateGroups) as readonly DuplicateGroupMetric[];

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
  if (metrics.includes(DUPLICATE_GROUP_RATE)) aggregates.push(`(SELECT count(*) FROM ${source}) AS total`);
  if (metrics.includes(DUPLICATE_GROUP_ROW_COUNT)) aggregates.push('coalesce(list(n ORDER BY n DESC), []) AS groups');
  const [row] = await readRows(connection, `SELECT ${aggregates.join(', ')} FROM (${group})`);

  return metrics.map((metric) => {
    let value: MetricValue;
    switch (metric) {
      case DUPLICATE_GROUP_COUNT:
        value = scalar('integer', row.n);
        break;
      case DUPLICATE_GROUP_RATE: {
        const total = Number(row.total);
        value = scalar('number', total ? Number(row.n) / total : 0);
        break;
      }
      case DUPLICATE_GROUP_ROW_COUNT:
        value = { type: 'list', value: (row.groups as unknown[]).map((count) => scalar('integer', count)) };
        break;
    }
    return { protocol_version: 1, table_name: tableName, columns: [], metric, parameters: {}, value };
  });
}

export function planPearson(numericColumns: readonly string[]) {
  const pairs = numericColumns.flatMap((a, i) => numericColumns.slice(i + 1).map((b) => [a, b]));
  // Both columns must be finite in each contributing row.
  const aggregates = Object.fromEntries(pairs.map(([a, b], i) => {
    const left = quoteIdentifier(a);
    const right = quoteIdentifier(b);
    return [`p${i}`, `corr(${left}, ${right}) FILTER (WHERE isfinite(${left}) AND isfinite(${right}))`];
  }));
  return { pairs, aggregates };
}

export function pearsonCorrelations(
  tableName: string,
  pairs: ReturnType<typeof planPearson>['pairs'],
  row: Record<string, unknown>,
): ProfileResult[] {
  return pairs.map((columns, i) => ({
    protocol_version: 1,
    table_name: tableName,
    columns,
    metric: PEARSON_R,
    parameters: {},
    value: scalar('number', row[`p${i}`]),
  }));
}
