import { columnJsonSql, columnKind, quoteIdentifier, readRows, tableSource } from '../duckdb.js';
import type { Series } from './correlations.js';
import * as metricIds from './dictionary.js';
import type { EmitMetric, MetricContext } from './index.js';
import { memoryStatistics } from './memory.js';

const monotonicityMetrics = Object.keys(metricIds.dictionary.column.monotonicity);
const memoryMetrics = [
  ...Object.keys(metricIds.dictionary.table.memory),
  ...Object.keys(metricIds.dictionary.column.memory),
];
const pairMetrics = [
  metricIds.SPEARMAN_RHO,
  metricIds.KENDALL_TAU,
  metricIds.CRAMERS_V,
  metricIds.PHI_K,
  metricIds.AUTO_CORRELATION,
] as const satisfies readonly (keyof typeof metricIds.dictionary.columnPair.pairwiseAssociations)[];

const numeric = (role: string) => role === 'numeric' || role === 'timeseries';

export async function rowStatistics(
  { connection, table, columns, metrics, options }: MetricContext,
  emit: EmitMetric,
) {
  const ordered = monotonicityMetrics.some((metric) => metrics.has(metric));
  const time = options.timeIndex && metricIds.timeSeriesMetricIds.some((metric) => metrics.has(metric));
  const needsOrder = Boolean(time || (ordered && (options.orderBy?.length || options.timeIndex)
    && columns.some(({ role }) => numeric(role))));
  const memory = columns.length > 0 && memoryMetrics.some((metric) => metrics.has(metric));
  const candidates = pairMetrics.filter((metric) => metrics.has(metric));
  const pairColumns = new Set<string>();
  const pairs: string[] = [];
  const correlation = candidates.length && columns.length > 1 ? await import('./correlations.js') : undefined;
  if (correlation) {
    for (const metric of candidates) {
      const eligible = columns.filter(({ role }) => correlation.pairEligible(metric, role));
      if (eligible.length < 2) continue;
      pairs.push(metric);
      for (const { name } of eligible) pairColumns.add(name);
    }
  }
  const memoryDeep = options.memoryDeep ?? false;
  const projected = memory && memoryDeep ? columns : columns.filter(({ name, role }) =>
    pairColumns.has(name) || (needsOrder && (name === options.timeIndex || numeric(role))),
  );
  if (!projected.length && !memory) return;

  const source = tableSource(table);
  const index = columns.find(({ name }) => name === options.timeIndex);
  const sortParsedIndex = needsOrder && !options.orderBy?.length && index?.role === 'date' && columnKind(index.type) === 'string';
  const order = needsOrder && !sortParsedIndex
    ? (options.orderBy?.length ? options.orderBy : [options.timeIndex!])
    : [];
  const select = projected.map((column, i) => `${columnJsonSql(column)} AS c${i}`).join(', ');
  const rows = projected.length
    ? await readRows(connection, `SELECT ${select} FROM ${source}${order.length ? ` ORDER BY ${order.map(quoteIdentifier).join(', ')}` : ''}`)
    : [];
  const series: Series[] = projected.map((column, i) => ({
    ...column,
    values: rows.map((row) => row[`c${i}`]),
  }));
  if (correlation && pairs.length) {
    correlation.correlations(series.filter(({ name }) => pairColumns.has(name)), pairs, emit);
  }
  if (memory) await memoryStatistics(connection, source, columns, series, memoryDeep, emit);
  if (needsOrder) {
    const { orderedStatistics } = await import('./time-series.js');
    const wanted = new Set([...monotonicityMetrics, ...(time ? metricIds.timeSeriesMetricIds : [])]
      .filter((metric) => metrics.has(metric)));
    orderedStatistics(series, wanted, options, emit, sortParsedIndex);
  }
}
