import { columnKind, type DuckDBColumn, type DuckDBConnection } from './duckdb.js';
import * as metricIds from './metrics/dictionary.js';
import type { ProfileSkip } from './types.js';

export type MetricConfig = string | { id: string; [option: string]: unknown };
export interface ProfilingOptions {
  metrics: readonly MetricConfig[];
  /** Extended mode treats NaN as missing and retains infinity in supported aggregates. */
  semantics?: 'finite' | 'extended';
}

export interface ProfileOptions {
  connection: DuckDBConnection;
  /** DuckDB table or view name, optionally qualified. */
  table: string;
  columns?: readonly DuckDBColumn[];
  metrics?: readonly MetricConfig[];
  /** Missingness and number semantics for single-query aggregates. Defaults to extended. */
  nativeSemantics?: ProfilingOptions['semantics'];
  /** Report a skipped single-query aggregate without changing the result array. */
  onSkip?: (skip: ProfileSkip) => void;
  types?: Readonly<Record<string, ProfileRole>>;
  timeIndex?: string;
  orderBy?: readonly string[];
  fileRoot?: string;
  quantiles?: readonly number[];
  bins?: number;
  maxBins?: number;
  /** Limit Pearson correlations to the first eligible numeric columns. */
  maxPearsonColumns?: number;
  density?: boolean;
  stopWords?: readonly string[];
  lags?: number;
  significance?: number;
  maxlag?: number;
  autolag?: 'AIC' | 'BIC' | 't-stat' | null;
  memoryDeep?: boolean;
}

export type ProfileSettings = Omit<
  ProfileOptions,
  'connection' | 'table' | 'columns'
>;

export const profileTypeLabels = {
  numeric: 'Numeric',
  categorical: 'Categorical',
  text: 'Text',
  boolean: 'Boolean',
  date: 'DateTime',
  url: 'URL',
  path: 'Path',
  file: 'File',
  image: 'Image',
  timeseries: 'TimeSeries',
};

type ProfileRole = keyof typeof profileTypeLabels;
type ColumnRole = ProfileRole | 'unknown';
export type ColumnWithRole = DuckDBColumn & { role: ColumnRole };
export type SelectedMetrics = ReadonlyMap<string, MetricConfig>;

export function columnRole(
  column: DuckDBColumn,
  options: ProfileSettings,
): ColumnRole {
  const type = columnKind(column.type);
  return (
    assignedType(column.name, options) ??
    (type === 'string' ? 'categorical' : type)
  );
}

export function assignedType(name: string, options: ProfileSettings) {
  // A column named after an Object prototype property needs an explicit role like any other column.
  return options.types && Object.hasOwn(options.types, name)
    ? options.types[name]
    : undefined;
}

export function validateOptions(options: ProfileSettings): void {
  const optionNames = [
    'metrics',
    'nativeSemantics',
    'onSkip',
    'types',
    'timeIndex',
    'orderBy',
    'fileRoot',
    'quantiles',
    'bins',
    'maxBins',
    'maxPearsonColumns',
    'density',
    'stopWords',
    'lags',
    'significance',
    'maxlag',
    'autolag',
    'memoryDeep',
  ];
  for (const key of Object.keys(options))
    if (!optionNames.includes(key))
      throw new Error(`Unknown profiling option: ${key}`);
  if (
    options.nativeSemantics !== undefined &&
    !['finite', 'extended'].includes(options.nativeSemantics)
  )
    throw new Error('Invalid nativeSemantics');
  if (options.onSkip !== undefined && typeof options.onSkip !== 'function')
    throw new Error('Invalid onSkip');
  for (const key of ['metrics', 'quantiles', 'stopWords', 'orderBy'] as const)
    if (options[key] !== undefined && !Array.isArray(options[key]))
      throw new Error(`Invalid ${key}`);
  for (const key of ['timeIndex', 'fileRoot'] as const)
    if (
      options[key] !== undefined &&
      (typeof options[key] !== 'string' || !options[key])
    )
      throw new Error(`Invalid ${key}`);
  for (const value of Object.values(options.types ?? {}))
    if (!Object.hasOwn(profileTypeLabels, value))
      throw new Error(`Unknown profile type: ${value}`);
  for (const key of ['density', 'memoryDeep'] as const)
    if (options[key] !== undefined && typeof options[key] !== 'boolean')
      throw new Error(`Invalid ${key}`);
  for (const [key, value, min, max] of [
    ['bins', options.bins, 0, 100000],
    ['maxBins', options.maxBins, 1, 100000],
    [
      'maxPearsonColumns',
      options.maxPearsonColumns,
      0,
      Number.MAX_SAFE_INTEGER,
    ],
    ['lags', options.lags, 0, 100000],
    ['maxlag', options.maxlag, 0, 100000],
  ] as const) {
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || value < min || value > max)
    )
      throw new Error(`Invalid ${key}`);
  }
  if (
    options.significance !== undefined &&
    (!Number.isFinite(options.significance) ||
      options.significance <= 0 ||
      options.significance >= 1)
  )
    throw new Error('Invalid significance');
  if (
    options.quantiles &&
    (!options.quantiles.length ||
      options.quantiles.some(
        (value) => !Number.isFinite(value) || value < 0 || value > 1,
      ))
  )
    throw new Error('Invalid quantiles');
  if (
    options.stopWords &&
    options.stopWords.some((value) => typeof value !== 'string')
  )
    throw new Error('Invalid stopWords');
  if (
    options.autolag !== undefined &&
    options.autolag !== null &&
    !['AIC', 'BIC', 't-stat'].includes(options.autolag)
  )
    throw new Error('Invalid autolag');
}

export function validateColumnOptions(
  columns: readonly DuckDBColumn[],
  options: ProfileSettings,
): void {
  const names = new Set(columns.map((column) => column.name));
  for (const name of [
    ...Object.keys(options.types ?? {}),
    ...(options.orderBy ?? []),
    ...(options.timeIndex ? [options.timeIndex] : []),
  ]) {
    if (!names.has(name)) throw new Error(`Unknown column: ${name}`);
  }
  for (const column of columns) {
    const type = assignedType(column.name, options);
    const inferred = columnRole(column, {});
    if (
      type &&
      ((['numeric', 'timeseries'].includes(type) && inferred !== 'numeric') ||
        (type === 'boolean' && inferred !== 'boolean') ||
        (['categorical', 'text', 'url', 'path', 'file', 'image'].includes(
          type,
        ) &&
          inferred !== 'categorical') ||
        (type === 'date' && !['date', 'categorical'].includes(inferred)))
    )
      throw new Error(`Incompatible profile type for ${column.name}: ${type}`);
  }
  if (
    options.timeIndex &&
    !['numeric', 'date'].includes(
      columnRole(
        columns.find((column) => column.name === options.timeIndex)!,
        options,
      ),
    )
  )
    throw new Error('timeIndex must be numeric or temporal');
}

export function selectMetrics(
  configs: readonly MetricConfig[] = metricIds.ALL_METRICS,
): SelectedMetrics {
  const metrics = new Map(
    configs.map((config) => [typeof config === 'string' ? config : config.id, config]),
  );
  for (const [name, config] of metrics) {
    if (!metricIds.ALL_METRICS.includes(name)) throw new Error(`Unknown metric: ${name}`);
    if (
      typeof config !== 'string' &&
      name !== metricIds.TOP_VALUES &&
      Object.keys(config).some((key) => key !== 'id')
    ) {
      throw new Error(`Unknown option for ${name}`);
    }
  }
  return metrics;
}

export function validateTimeSeriesOptions(
  columns: readonly ColumnWithRole[],
  metrics: SelectedMetrics,
  timeIndex: string | undefined,
): void {
  if (
    !timeIndex &&
    columns.some(({ role }) => role === 'timeseries') &&
    metricIds.timeSeriesMetricIds.some((metric) => metrics.has(metric))
  ) {
    throw new Error('TimeSeries columns require timeIndex');
  }
}

export function metricParameters(config: MetricConfig): {
  id: string;
  limit?: number;
  maxDistinctRatio?: number;
} {
  const value = typeof config === 'string' ? { id: config } : config;
  if (!value || !metricIds.ALL_METRICS.includes(value.id))
    throw new Error(`Unknown metric: ${value?.id}`);
  for (const name of Object.keys(value)) {
    if (
      name !== 'id' &&
      (value.id !== metricIds.TOP_VALUES ||
        !['limit', 'maxDistinctRatio'].includes(name))
    ) {
      throw new Error(`Unknown option for ${value.id}: ${name}`);
    }
  }
  if (value.id !== metricIds.TOP_VALUES) return { id: value.id };
  const limit = value.limit === undefined ? 3 : value.limit;
  const ratio =
    value.maxDistinctRatio === undefined ? 0.5 : value.maxDistinctRatio;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)
    throw new Error('top_values.limit must be a non-negative safe integer');
  if (
    typeof ratio !== 'number' ||
    !Number.isFinite(ratio) ||
    ratio < 0 ||
    ratio > 1
  ) {
    throw new Error('top_values.maxDistinctRatio must be between 0 and 1');
  }
  return { id: value.id, limit, maxDistinctRatio: ratio };
}
