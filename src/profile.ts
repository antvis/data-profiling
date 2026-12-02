import {
  columnKind,
  readRows,
  readTableColumns,
  validateTableSchema,
  type DuckDBColumn,
  type DuckDBConnection,
} from './duckdb.js';
import {
  createProfilingPlan,
  type MetricConfig,
  type ProfilingOptions,
} from './plan.js';
import { ALL_METRICS, COLUMN_TYPE_COUNTS, PEARSON_R, PROFILING_TYPE, TOP_VALUES, timeSeriesMetricIds } from './metrics.js';
import { nativeDistributions, planDistributions } from './distributions.js';
import { frequencyStatistics } from './frequencies.js';
import {
  duplicateGroupMetrics,
  duplicateGroupStatistics,
  pearsonCorrelations,
  planPearson,
} from './native-statistics.js';
import { columnTypeCounts } from './statistics.js';
import {
  type ProfileResult,
  type ProfileSkip,
} from './types.js';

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
  types?: Readonly<
    Record<
      string,
      | 'numeric'
      | 'categorical'
      | 'text'
      | 'boolean'
      | 'date'
      | 'url'
      | 'path'
      | 'file'
      | 'image'
      | 'timeseries'
    >
  >;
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

const metricId = (value: MetricConfig) =>
  typeof value === 'string' ? value : value.id;
const labels = {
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

type ColumnRole = keyof typeof labels | 'unknown';
type ColumnWithRole = DuckDBColumn & { role: ColumnRole };
type SelectedMetrics = ReadonlyMap<string, MetricConfig>;

type ProfileContext = {
  connection: DuckDBConnection;
  table: string;
  columns: readonly ColumnWithRole[];
  metrics: SelectedMetrics;
  options: ProfileSettings;
};

/**
 * Compute the requested statistics for a DuckDB table.
 */
export async function profile({
  connection,
  table,
  columns: suppliedColumns,
  ...options
}: ProfileOptions): Promise<ProfileResult[]> {
  if (typeof connection?.runAndReadAll !== 'function') {
    throw new Error('connection must be a DuckDB connection');
  }
  validateTableSchema(table, suppliedColumns ?? []);
  validateOptions(options);
  if (suppliedColumns) validateColumnOptions(suppliedColumns, options);

  const metrics = selectMetrics(options.metrics);
  if (!metrics.size) return [];

  const columns = await resolveProfileColumns(
    connection,
    table,
    suppliedColumns,
    options,
  );
  validateTimeSeriesOptions(columns, metrics, options.timeIndex);

  const context = { connection, table, columns, metrics, options };
  const duckdb = await calculateDuckDBMetrics(context);
  const specialized = await calculateSpecializedMetrics(context, duckdb);
  return duckdb.results.concat(specialized);
}

function columnRole(
  column: DuckDBColumn,
  options: ProfileSettings,
): ColumnRole {
  const type = columnKind(column.type);
  return (
    assignedType(column.name, options) ??
    (type === 'string' ? 'categorical' : type)
  );
}

function assignedType(name: string, options: ProfileSettings) {
  // A column named after an Object prototype property needs an explicit role like any other column.
  return options.types && Object.hasOwn(options.types, name)
    ? options.types[name]
    : undefined;
}

function validateOptions(options: ProfileSettings): void {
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
    if (!Object.hasOwn(labels, value))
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

function validateColumnOptions(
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

function selectMetrics(
  configs: readonly MetricConfig[] = ALL_METRICS,
): SelectedMetrics {
  const metrics = new Map(configs.map((config) => [metricId(config), config]));
  for (const [name, config] of metrics) {
    if (!ALL_METRICS.includes(name)) throw new Error(`Unknown metric: ${name}`);
    if (
      typeof config !== 'string' &&
      name !== TOP_VALUES &&
      Object.keys(config).some((key) => key !== 'id')
    ) {
      throw new Error(`Unknown option for ${name}`);
    }
  }
  return metrics;
}

async function resolveProfileColumns(
  connection: DuckDBConnection,
  table: string,
  suppliedColumns: readonly DuckDBColumn[] | undefined,
  options: ProfileSettings,
): Promise<ColumnWithRole[]> {
  const columns =
    suppliedColumns ?? (await readTableColumns(connection, table));
  if (!suppliedColumns) {
    validateTableSchema(table, columns);
    validateColumnOptions(columns, options);
  }
  return columns.map((column) => ({
    ...column,
    role: columnRole(column, options),
  }));
}

function validateTimeSeriesOptions(
  columns: readonly ColumnWithRole[],
  metrics: SelectedMetrics,
  timeIndex: string | undefined,
): void {
  if (
    !timeIndex &&
    columns.some(({ role }) => role === 'timeseries') &&
    timeSeriesMetricIds.some((metric) => metrics.has(metric))
  ) {
    throw new Error('TimeSeries columns require timeIndex');
  }
}

async function calculateDuckDBMetrics(context: ProfileContext) {
  const { connection, table, columns, metrics, options } = context;
  const distributionPlan = planDistributions(columns, metrics, options);
  const pearson = planPearson(metrics.has(PEARSON_R)
    ? columns.filter(({ role }) => role === 'numeric' || role === 'timeseries')
      .slice(0, options.maxPearsonColumns).map(({ name }) => name)
    : []);
  const { results: aggregates, row } = await calculateAggregates(context, {
    ...distributionPlan.aggregates,
    ...pearson.aggregates,
  });
  if (metrics.has(COLUMN_TYPE_COUNTS)) {
    const types = columns.map(({ role }) => role === 'unknown' ? 'Unsupported' : labels[role]);
    aggregates.push(columnTypeCounts(table, types));
  }

  const distributions = await nativeDistributions(connection, table, distributionPlan, row);
  const frequencies = await frequencyStatistics(
    connection,
    table,
    columns,
    metrics,
  );
  const duplicateGroups = await duplicateGroupStatistics(
    connection,
    table,
    columns,
    duplicateGroupMetrics.filter((metric) => metrics.has(metric)),
  );
  const correlations = pearsonCorrelations(table, pearson.pairs, row);

  return {
    ...distributions,
    results: aggregates.concat(
      distributions.results,
      frequencies,
      duplicateGroups,
      correlations,
    ),
  };
}

async function calculateAggregates({
  connection,
  table,
  columns,
  metrics,
  options,
}: ProfileContext, extraAggregates: Readonly<Record<string, string>>) {
  const plan = createProfilingPlan(table, columns, {
    metrics: [...metrics.values()],
    semantics: options.nativeSemantics ?? 'extended',
  }, extraAggregates);
  const row = plan.sql ? (await readRows(connection, plan.sql))[0] : {};
  const { onSkip } = options;
  const diagnostics = onSkip && plan.decodeWithDiagnostics(row);
  const results = diagnostics?.results ?? plan.decode(row);
  for (const skip of diagnostics?.skipped ?? []) onSkip?.(skip);
  for (const result of results) {
    if (result.metric !== PROFILING_TYPE) continue;
    const assigned = assignedType(result.columns[0], options);
    if (assigned) result.value = { type: 'string', value: labels[assigned] };
  }
  return { results, row };
}

async function calculateSpecializedMetrics(
  { connection, table, columns, metrics, options }: ProfileContext,
  distributions: Awaited<ReturnType<typeof nativeDistributions>>,
): Promise<ProfileResult[]> {
  const { specializedProfile } = await import('#specialized');
  return specializedProfile(
    connection,
    table,
    columns,
    new Set(metrics.keys()),
    options,
    distributions.completed,
    distributions.chiTests,
  );
}
