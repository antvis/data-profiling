import {
  columnJsonSql,
  columnKind,
  isDecimalType,
  isWideIntegerType,
  quoteIdentifier,
  readRows,
  tableSource,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import { chiSquareStatistic } from '../distributions.js';
import * as metricIds from '../metrics.js';
import type { ProfileSettings } from '../profile.js';
import type { MetricValue, ProfileResult } from '../types.js';
import { memoryStatistics } from './memory.js';
import type { Series } from './correlations.js';
import { dateStatistics } from './dates.js';
import { resourceStatistics } from './resources.js';
import { pathStatistics, textLengthStatistics, textStatistics, urlStatistics } from './text.js';
import { addCount, histogram, number, preciseQuantiles } from './values.js';

type RoleColumn = DuckDBColumn & { role: string };
type ChiInput = { column: string; statistic: number; dof: number };
const numeric = (role: string) => role === 'numeric' || role === 'timeseries';
const textMetrics = [metricIds.LENGTH_COUNTS, metricIds.LENGTH_HISTOGRAM, ...Object.keys(metricIds.dictionary.column.textContent)];
const chiSquareMetrics = Object.keys(metricIds.dictionary.column.chiSquare);
const pathMetrics = Object.keys(metricIds.dictionary.column.path);
const monotonicityMetrics = Object.keys(metricIds.dictionary.column.monotonicity);
const memoryMetrics = [
  ...Object.keys(metricIds.dictionary.table.memory),
  ...Object.keys(metricIds.dictionary.column.memory),
];
const dateMetrics = [
  metricIds.DATETIME_HISTOGRAM,
  metricIds.INVALID_DATE_DISTINCT_COUNT,
  metricIds.INVALID_DATE_COUNT,
  metricIds.INVALID_DATE_RATE,
] as const satisfies readonly (keyof typeof metricIds.dictionary.column.dateTime)[];
const textDateBounds = [metricIds.MIN, metricIds.MAX, metricIds.MIN_TIMESTAMP, metricIds.MAX_TIMESTAMP, metricIds.TIME_SPAN] as const satisfies readonly metricIds.MetricId[];
const pairMetrics = [
  metricIds.SPEARMAN_RHO, metricIds.KENDALL_TAU, metricIds.CRAMERS_V, metricIds.PHI_K, metricIds.AUTO_CORRELATION,
] as const satisfies readonly (keyof typeof metricIds.dictionary.columnPair.pairwiseAssociations)[];

function groupedMetrics(column: RoleColumn, selected: ReadonlySet<string>, completed: ReadonlyMap<string, Set<string>>) {
  const { role } = column;
  const text = ['categorical', 'text', 'url', 'path', 'file', 'image'].includes(role);
  const paths = ['path', 'file', 'image'].includes(role);
  const candidates = [
    ...(numeric(role) ? Object.keys(metricIds.dictionary.column.numericDistribution) : []),
    ...(numeric(role) || ['categorical', 'text', 'boolean', 'date'].includes(role) ? chiSquareMetrics : []),
    ...(text ? textMetrics : []),
    ...(paths ? pathMetrics : []),
    ...(['file', 'image'].includes(role) ? Object.keys(metricIds.dictionary.column.file) : []),
    ...(role === 'date' ? dateMetrics : []),
    ...(role === 'date' && columnKind(column.type) === 'string' ? textDateBounds : []),
    ...(role === 'url' ? Object.keys(metricIds.dictionary.column.url) : []),
    ...(role === 'image' ? Object.keys(metricIds.dictionary.column.image) : []),
  ];
  return new Set<string>(candidates.filter((metric) => selected.has(metric) && !completed.get(column.name)?.has(metric)));
}

function formatParameters(metric: string, options: ProfileSettings) {
  if (metric === metricIds.QUANTILES) return { quantiles: options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95] };
  if (metric.endsWith('_histogram')) return { bins: options.bins ?? 50, maxBins: options.maxBins ?? 250, density: options.density ?? false };
  if (metric === metricIds.WORD_COUNTS) return { stopWords: options.stopWords ?? [] };
  if (memoryMetrics.includes(metric)) return { memoryDeep: options.memoryDeep ?? false, backend: 'node' };
  if (metricIds.timeSeriesMetricIds.includes(metric) || Object.hasOwn(metricIds.dictionary.column.monotonicity, metric)) {
    return Object.fromEntries(['timeIndex', 'orderBy', 'lags', 'significance', 'autolag', 'maxlag']
      .filter((key) => Object.hasOwn(options, key) && options[key as keyof ProfileSettings] !== undefined)
      .map((key) => [key, options[key as keyof ProfileSettings]]));
  }
  return {};
}

export async function specializedProfile(connection: DuckDBConnection, tableName: string, columns: readonly RoleColumn[],
  selected: ReadonlySet<string>, options: ProfileSettings, completed: ReadonlyMap<string, Set<string>>, pendingChi: readonly ChiInput[]) {
  const source = tableSource(tableName);
  const results: ProfileResult[] = [];
  const emit = (metric: string, columns: string[], value: MetricValue) => {
    if (selected.has(metric)) results.push({ protocol_version: 1, table_name: tableName, columns, metric, value, parameters: formatParameters(metric, options) });
  };
  const chi = [...pendingChi];
  const resources = resourceStatistics(options.fileRoot);
  for (const column of columns) {
    const wanted = groupedMetrics(column, selected, completed);
    if (!wanted.size) continue;
    const counts = new Map<string, bigint>();
    let total = 0n;
    for (const { value, n } of await readRows(connection, `SELECT ${columnJsonSql(column)} AS value, count(*)::VARCHAR AS n FROM ${source} GROUP BY 1`)) {
      const count = BigInt(String(n));
      total += count;
      if (value != null) counts.set(String(value), count);
    }
    const add = (metric: string, value: MetricValue) => {
      if (wanted.has(metric)) emit(metric, [column.name], value);
    };
    if (numeric(column.role) && wanted.has(metricIds.QUANTILES)) {
      add(metricIds.QUANTILES, preciseQuantiles(counts, options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95], isDecimalType(column.type)));
    }
    const dates = column.role === 'date' ? dateStatistics(counts, total, wanted, options, add) : undefined;
    if (chiSquareMetrics.some((metric) => wanted.has(metric))) {
      const frequencies = dates ? histogram(dates, options, true).counts : [...counts.values()];
      const { total: count, statistic, dof } = chiSquareStatistic(frequencies);
      add(metricIds.CHI_SQUARED_STATISTIC, number(statistic));
      if (wanted.has(metricIds.CHI_SQUARED_P_VALUE)) {
        if (count) chi.push({ column: column.name, statistic, dof });
        else add(metricIds.CHI_SQUARED_P_VALUE, number(0));
      }
    }
    if (textMetrics.some((metric) => wanted.has(metric))) {
      textLengthStatistics(counts, wanted, options, add);
      await textStatistics(counts, wanted, options, add);
    }
    if (column.role === 'url') urlStatistics(counts, wanted, add);
    if (pathMetrics.some((metric) => wanted.has(metric))) pathStatistics(counts, wanted, add);
    if (column.role === 'file' || column.role === 'image') await resources(counts, wanted, options, add);
  }
  if (chi.length) {
    const { igamc } = await import('./probability.js');
    for (const { column, statistic, dof } of chi) emit(metricIds.CHI_SQUARED_P_VALUE, [column], number(dof === 0 ? NaN : igamc(dof / 2, statistic / 2)));
  }

  const ordered = monotonicityMetrics.some((metric) => selected.has(metric));
  const time = options.timeIndex && metricIds.timeSeriesMetricIds.some((metric) => selected.has(metric));
  const needsOrder = Boolean(time || (ordered && (options.orderBy?.length || options.timeIndex) && columns.some(({ role }) => numeric(role))));
  const memory = columns.length > 0 && memoryMetrics.some((metric) => selected.has(metric));
  const candidates = pairMetrics.filter((metric) => selected.has(metric));
  const pairColumns = new Set<string>();
  const pairs: string[] = [];
  if (candidates.length && columns.length > 1) {
    const { pairEligible } = await import('./correlations.js');
    for (const metric of candidates) {
      const eligible = columns.filter(({ role }) => pairEligible(metric, role));
      if (eligible.length < 2) continue;
      pairs.push(metric);
      for (const { name } of eligible) pairColumns.add(name);
    }
  }
  const projectMemoryRows = memory && (options.memoryDeep || needsOrder || pairs.length > 0);
  const projected = projectMemoryRows ? columns
    : columns.filter(({ name, role }) => pairColumns.has(name) || (needsOrder && (name === options.timeIndex || numeric(role))));
  if (!projected.length && !memory) return results;
  const order = needsOrder ? (options.orderBy?.length ? options.orderBy : [options.timeIndex!]) : [];
  const select = projected.map((column, i) => `${columnJsonSql(column)} AS c${i}`).join(', ');
  const rows = projected.length
    ? await readRows(connection, `SELECT ${select} FROM ${source}${order.length ? ` ORDER BY ${order.map(quoteIdentifier).join(', ')}` : ''}`)
    : [];
  const series: Series[] = projected.map((column, i) => ({ ...column, values: rows.map((row) => row[`c${i}`]) }));
  if (pairs.length) {
    const { correlations } = await import('./correlations.js');
    correlations(series.filter(({ name }) => pairColumns.has(name)), pairs, emit);
  }
  if (memory) await memoryStatistics(connection, source, columns, series, options.memoryDeep ?? false, emit);
  if (needsOrder) {
    const { orderedStatistics } = await import('./time-series.js');
    const wanted = new Set([...monotonicityMetrics, ...(time ? metricIds.timeSeriesMetricIds : [])].filter((metric) => selected.has(metric)));
    orderedStatistics(series, wanted, options, emit);
  }
  return results;
}
