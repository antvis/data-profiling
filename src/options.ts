import { columnKind, type DuckDBColumn, type DuckDBConnection } from './duckdb.js';
import * as metricIds from './metrics/dictionary.js';

export type MetricConfig = string | { id: string; limit?: number; quantiles?: readonly number[] };

export interface ProfileOptions {
  connection: DuckDBConnection;
  /** DuckDB table or view name, optionally qualified. */
  table: string;
  columns?: readonly DuckDBColumn[];
  /** Defaults to BASIC_METRICS. Pass ALL_METRICS for the full catalog. */
  metrics?: readonly MetricConfig[];
  types?: Readonly<Record<string, ProfileRole>>;
  timeIndex?: string;
  orderBy?: readonly string[];
  fileRoot?: string;
  bins?: number;
  maxBins?: number;
  /** Limit Pearson correlations to the first eligible numeric columns. */
  maxPearsonColumns?: number;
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
type MetricParameters = { limit: number } | { quantiles: readonly number[] };
export type SelectedMetrics = ReadonlyMap<string, MetricParameters | undefined>;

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
    'types',
    'timeIndex',
    'orderBy',
    'fileRoot',
    'bins',
    'maxBins',
    'maxPearsonColumns',
  ];
  for (const key of Object.keys(options))
    if (!optionNames.includes(key))
      throw new Error(`Unknown profiling option: ${key}`);
  for (const key of ['metrics', 'orderBy'] as const)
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
  for (const [key, value, min, max] of [
    ['bins', options.bins, 0, 100000],
    ['maxBins', options.maxBins, 1, 100000],
    [
      'maxPearsonColumns',
      options.maxPearsonColumns,
      0,
      Number.MAX_SAFE_INTEGER,
    ],
  ] as const) {
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || value < min || value > max)
    )
      throw new Error(`Invalid ${key}`);
  }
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
  configs: readonly MetricConfig[] = metricIds.BASIC_METRICS,
): SelectedMetrics {
  const lastConfigs = new Map(configs.map((config) => {
    const value = typeof config === 'string' ? { id: config } : config;
    return [value?.id, value];
  }));
  const selected = new Map<string, MetricParameters | undefined>();
  for (const [id, config] of lastConfigs) {
    if (!metricIds.ALL_METRICS.includes(id)) throw new Error(`Unknown metric: ${id}`);
    const option = id === metricIds.TOP_VALUES ? 'limit' : id === metricIds.QUANTILES ? 'quantiles' : undefined;
    for (const key of Object.keys(config)) {
      if (key !== 'id' && key !== option) {
        throw new Error(`Unknown option for ${id}: ${key}`);
      }
    }
    if (option === 'limit') selected.set(id, { limit: topValuesLimit(config.limit) });
    else if (option === 'quantiles') selected.set(id, { quantiles: quantilePoints(config.quantiles) });
    else selected.set(id, undefined);
  }
  return selected;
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

function topValuesLimit(value: unknown): number {
  const limit = value === undefined ? 3 : value;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)
    throw new Error('top_values.limit must be a non-negative safe integer');
  return limit;
}

function quantilePoints(value: unknown): readonly number[] {
  if (value === undefined) return [0.05, 0.25, 0.5, 0.75, 0.95];
  const points = Array.isArray(value) ? Array.from(value) : [];
  if (!points.length || points.some((point) => !Number.isFinite(point) || point < 0 || point > 1)) {
    throw new Error('quantiles.quantiles must be a non-empty array of numbers between 0 and 1');
  }
  return points;
}
