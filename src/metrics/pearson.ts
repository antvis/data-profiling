import { quoteIdentifier } from '../duckdb.js';
import type { ColumnWithRole } from '../options.js';
import { scalar, type ProfileResult } from '../types.js';
import { PEARSON_R } from './dictionary.js';

export function planPearson(
  columns: readonly ColumnWithRole[],
  maxColumns?: number,
) {
  const numericColumns = columns
    .filter(({ role }) => role === 'numeric' || role === 'timeseries')
    .slice(0, maxColumns)
    .map(({ name }) => name);
  const pairs = numericColumns.flatMap((a, i) =>
    numericColumns.slice(i + 1).map((b) => [a, b]),
  );
  // Both columns must be finite in each contributing row.
  const aggregates = Object.fromEntries(
    pairs.map(([a, b], i) => {
      const left = quoteIdentifier(a);
      const right = quoteIdentifier(b);
      return [
        `p${i}`,
        `corr(${left}, ${right}) FILTER (WHERE isfinite(${left}) AND isfinite(${right}))`,
      ];
    }),
  );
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
