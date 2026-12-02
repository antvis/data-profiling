import { readRows, type DuckDBConnection } from '../duckdb.js';
import {
  assignedType,
  profileTypeLabels,
  type ColumnWithRole,
  type ProfileSettings,
  type SelectedMetrics,
} from '../options.js';
import type { MetricValue, ProfileResult } from '../types.js';
import { createProfilingPlan } from './aggregates.js';
import * as metricIds from './dictionary.js';
import { numericDistributions, planDistributions } from './distributions.js';
import { frequencyStatistics } from './frequencies.js';
import { pearsonCorrelations, planPearson } from './pearson.js';
import {
  columnTypeCounts,
  duplicateGroupMetrics,
  duplicateGroupStatistics,
} from './table-statistics.js';

export interface MetricContext {
  connection: DuckDBConnection;
  table: string;
  columns: readonly ColumnWithRole[];
  metrics: SelectedMetrics;
  options: ProfileSettings;
}

export type EmitMetric = (metric: string, columns: string[], value: MetricValue) => void;

export async function calculateMetrics(context: MetricContext): Promise<ProfileResult[]> {
  const { connection, table, columns, metrics, options } = context;
  const distributionPlan = planDistributions(columns, metrics, options);
  const pearson = planPearson(
    metrics.has(metricIds.PEARSON_R) ? columns : [],
    options.maxPearsonColumns,
  );
  const plan = createProfilingPlan(
    table,
    columns,
    { metrics: [...metrics.values()], semantics: options.nativeSemantics ?? 'extended' },
    distributionPlan.aggregates,
    pearson.aggregates,
  );
  const row = plan.sql ? (await readRows(connection, plan.sql))[0] : {};
  const { onSkip } = options;
  const diagnostics = onSkip && plan.decodeWithDiagnostics(row);
  const aggregates = diagnostics?.results ?? plan.decode(row);
  for (const skip of diagnostics?.skipped ?? []) onSkip?.(skip);
  for (const result of aggregates) {
    if (result.metric !== metricIds.PROFILING_TYPE) continue;
    const assigned = assignedType(result.columns[0], options);
    if (assigned) result.value = { type: 'string', value: profileTypeLabels[assigned] };
  }
  if (metrics.has(metricIds.COLUMN_TYPE_COUNTS)) {
    const types = columns.map(({ role }) =>
      role === 'unknown' ? 'Unsupported' : profileTypeLabels[role],
    );
    aggregates.push(columnTypeCounts(table, types));
  }

  const distributions = await numericDistributions(connection, table, distributionPlan, row);
  const frequencies = await frequencyStatistics(connection, table, columns, metrics);
  const duplicateGroups = await duplicateGroupStatistics(
    connection,
    table,
    columns,
    duplicateGroupMetrics.filter((metric) => metrics.has(metric)),
  );
  const results = aggregates.concat(
    distributions.results,
    frequencies,
    duplicateGroups,
    pearsonCorrelations(table, pearson.pairs, row),
  );

  const runtime: Partial<typeof import('./node.js')> = await import('#metric-runtime');
  const emit: EmitMetric = (metric, columns, value) => {
    if (!metrics.has(metric)) return;
    results.push({
      protocol_version: 1,
      table_name: table,
      columns,
      metric,
      value,
      parameters: resultParameters(metric, options),
    });
  };
  await runtime.groupedStatistics?.(context, distributions.chiTests, emit);
  await runtime.chiSquarePValues?.(distributions.chiTests, emit);
  await runtime.rowStatistics?.(context, emit);
  return results;
}

function resultParameters(metric: string, options: ProfileSettings) {
  if (metric === metricIds.QUANTILES) {
    return { quantiles: options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95] };
  }
  if (metric.endsWith('_histogram')) {
    return { bins: options.bins ?? 50, maxBins: options.maxBins ?? 250, density: options.density ?? false };
  }
  if (metric === metricIds.WORD_COUNTS) return { stopWords: options.stopWords ?? [] };
  if (Object.hasOwn(metricIds.dictionary.table.memory, metric) ||
      Object.hasOwn(metricIds.dictionary.column.memory, metric)) {
    return { memoryDeep: options.memoryDeep ?? false, backend: 'node' };
  }
  if (metricIds.timeSeriesMetricIds.includes(metric) ||
      Object.hasOwn(metricIds.dictionary.column.monotonicity, metric)) {
    return Object.fromEntries(
      (['timeIndex', 'orderBy', 'lags', 'significance', 'autolag', 'maxlag'] as const)
        .filter((key) => Object.hasOwn(options, key) && options[key] !== undefined)
        .map((key) => [key, options[key]]),
    );
  }
  return {};
}
