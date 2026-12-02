import { columnJsonSql, columnKind, isDecimalType, readRows, tableSource } from '../duckdb.js';
import type { ColumnWithRole, SelectedMetrics } from '../options.js';
import type { MetricValue } from '../types.js';
import { dateStatistics } from './dates.js';
import * as metricIds from './dictionary.js';
import { chiSquareStatistic, usesExactQuantiles, type ChiSquareTest } from './distributions.js';
import type { EmitMetric, MetricContext } from './index.js';
import { resourceStatistics } from './resources.js';
import { pathStatistics, textLengthStatistics, textStatistics, urlStatistics } from './text.js';
import { histogram, number, preciseQuantiles } from './values.js';

const textMetrics = [
  metricIds.LENGTH_COUNTS,
  metricIds.LENGTH_HISTOGRAM,
  ...Object.keys(metricIds.dictionary.column.textContent),
];
const chiSquareMetrics = Object.keys(metricIds.dictionary.column.chiSquare);
const pathMetrics = Object.keys(metricIds.dictionary.column.path);
const dateMetrics = [
  metricIds.DATETIME_HISTOGRAM,
  metricIds.INVALID_DATE_DISTINCT_COUNT,
  metricIds.INVALID_DATE_COUNT,
  metricIds.INVALID_DATE_RATE,
] as const satisfies readonly (keyof typeof metricIds.dictionary.column.dateTime)[];
const textDateBounds = [
  metricIds.MIN,
  metricIds.MAX,
  metricIds.MIN_TIMESTAMP,
  metricIds.MAX_TIMESTAMP,
  metricIds.TIME_SPAN,
] as const satisfies readonly metricIds.MetricId[];

function groupedMetrics(column: ColumnWithRole, selected: SelectedMetrics) {
  const { role, type } = column;
  const text = ['categorical', 'text', 'url', 'path', 'file', 'image'].includes(role);
  const paths = ['path', 'file', 'image'].includes(role);
  const exactQuantiles = (role === 'numeric' || role === 'timeseries') && usesExactQuantiles(type);
  const candidates = [
    ...(exactQuantiles ? [metricIds.QUANTILES] : []),
    ...(['categorical', 'text', 'boolean', 'date'].includes(role) ? chiSquareMetrics : []),
    ...(text ? textMetrics : []),
    ...(paths ? pathMetrics : []),
    ...(['file', 'image'].includes(role) ? Object.keys(metricIds.dictionary.column.file) : []),
    ...(role === 'date' ? dateMetrics : []),
    ...(role === 'date' && columnKind(type) === 'string' ? textDateBounds : []),
    ...(role === 'url' ? Object.keys(metricIds.dictionary.column.url) : []),
    ...(role === 'image' ? Object.keys(metricIds.dictionary.column.image) : []),
  ];
  return new Set(candidates.filter((metric) => selected.has(metric)));
}

export async function groupedStatistics(
  { connection, table, columns, metrics, options }: MetricContext,
  chiTests: ChiSquareTest[],
  emit: EmitMetric,
) {
  const source = tableSource(table);
  const resources = resourceStatistics(options.fileRoot);
  for (const column of columns) {
    const wanted = groupedMetrics(column, metrics);
    if (!wanted.size) continue;
    const counts = new Map<string, bigint>();
    let total = 0n;
    const rows = await readRows(connection,
      `SELECT ${columnJsonSql(column)} AS value, count(*)::VARCHAR AS n FROM ${source} GROUP BY 1`);
    for (const { value, n } of rows) {
      const count = BigInt(String(n));
      total += count;
      if (value != null) counts.set(String(value), count);
    }
    const add = (metric: string, value: MetricValue) => {
      if (wanted.has(metric)) emit(metric, [column.name], value);
    };
    if (wanted.has(metricIds.QUANTILES)) {
      add(metricIds.QUANTILES, preciseQuantiles(
        counts,
        options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95],
        isDecimalType(column.type),
      ));
    }
    const dates = column.role === 'date' ? dateStatistics(counts, total, wanted, options, add) : undefined;
    if (chiSquareMetrics.some((metric) => wanted.has(metric))) {
      const frequencies = dates ? histogram(dates, options, true).counts : [...counts.values()];
      const { total: count, statistic, dof } = chiSquareStatistic(frequencies);
      add(metricIds.CHI_SQUARED_STATISTIC, number(statistic));
      if (wanted.has(metricIds.CHI_SQUARED_P_VALUE)) {
        if (count) chiTests.push({ column: column.name, statistic, dof });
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
}
