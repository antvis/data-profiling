import { columnStatisticsSql } from './column-statistics.js';
import { nativeDistributions, planDistributions } from './distributions.js';
import {
  castToTextSql,
  columnKind,
  mergeAggregateQuery,
  nanAsNull,
  quoteIdentifier,
  readRows,
  readTableColumns,
  tableSource,
  temporalTextSql,
  validateTableSchema,
  type DuckDBColumn,
  type DuckDBConnection,
} from './duckdb.js';
import { decodeTopValues, frequencyStatistics, topValuesSql } from './frequencies.js';
import * as metricIds from './metrics.js';
import {
  assignedType,
  columnRole,
  metricParameters,
  profileTypeLabels,
  selectMetrics,
  validateColumnOptions,
  validateOptions,
  validateTimeSeriesOptions,
  type ColumnWithRole,
  type ProfileOptions,
  type ProfileSettings,
  type ProfilingOptions,
  type SelectedMetrics,
} from './options.js';
import { pearsonCorrelations, planPearson } from './pearson.js';
import {
  columnTypeCounts,
  duplicateGroupMetrics,
  duplicateGroupStatistics,
  tableMissingnessSql,
  tableSizeSql,
} from './table-statistics.js';
import {
  scalar,
  type MetricValue,
  type ProfileDiagnostics,
  type ProfileResult,
  type ProfileSkip,
} from './types.js';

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

async function calculateDuckDBMetrics(context: ProfileContext) {
  const { connection, table, columns, metrics, options } = context;
  const distributionPlan = planDistributions(columns, metrics, options);
  const pearson = planPearson(
    metrics.has(metricIds.PEARSON_R) ? columns : [],
    options.maxPearsonColumns,
  );
  const { results: aggregates, row } = await calculateAggregates(
    context,
    distributionPlan.aggregates,
    pearson.aggregates,
  );
  if (metrics.has(metricIds.COLUMN_TYPE_COUNTS)) {
    const types = columns.map(({ role }) =>
      role === 'unknown' ? 'Unsupported' : profileTypeLabels[role],
    );
    aggregates.push(columnTypeCounts(table, types));
  }

  const distributions = await nativeDistributions(
    connection,
    table,
    distributionPlan,
    row,
  );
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

async function calculateAggregates(
  { connection, table, columns, metrics, options }: ProfileContext,
  ...extraAggregateGroups: Readonly<Record<string, string>>[]
) {
  const plan = createProfilingPlan(
    table,
    columns,
    {
      metrics: [...metrics.values()],
      semantics: options.nativeSemantics ?? 'extended',
    },
    ...extraAggregateGroups,
  );
  const row = plan.sql ? (await readRows(connection, plan.sql))[0] : {};
  const { onSkip } = options;
  const diagnostics = onSkip && plan.decodeWithDiagnostics(row);
  const results = diagnostics?.results ?? plan.decode(row);
  for (const skip of diagnostics?.skipped ?? []) onSkip?.(skip);
  for (const result of results) {
    if (result.metric !== metricIds.PROFILING_TYPE) continue;
    const assigned = assignedType(result.columns[0], options);
    if (assigned)
      result.value = { type: 'string', value: profileTypeLabels[assigned] };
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

interface PlannedMetric {
  metric: string;
  column?: DuckDBColumn;
  alias: string;
  type: MetricValue['type'];
  parameters: Record<string, number>;
  distinctAlias?: string;
}

export interface ProfilingPlan {
  sql: string;
  metrics: readonly PlannedMetric[];
  decode(row: Record<string, unknown>): ProfileResult[];
  decodeWithDiagnostics(row: Record<string, unknown>): ProfileDiagnostics;
}

/** Plan the selected aggregates and decode their result row. */
export function createProfilingPlan(
  tableName: string,
  columns: readonly DuckDBColumn[],
  options: ProfilingOptions,
  ...extraAggregateGroups: Readonly<Record<string, string>>[]
): ProfilingPlan {
  if (
    options.semantics !== undefined &&
    !['finite', 'extended'].includes(options.semantics)
  )
    throw new Error('Unknown profiling semantics');
  validateTableSchema(tableName, columns);
  // The last configuration wins, including configurations that skip a metric.
  const metrics = new Map(
    options.metrics.map((config) => {
      const metric = metricParameters(config);
      return [metric.id, metric];
    }),
  );
  const source = tableSource(tableName);
  const input = (field: DuckDBColumn) =>
    options.semantics === 'extended'
      ? nanAsNull(field)
      : quoteIdentifier(field.name);
  const aggregates = new Map<string, string>();
  const planned: PlannedMetric[] = [];
  const omitted: ProfileSkip[] = [];
  // Multiple metrics can decode the same SQL expression, such as null_count and missing_count.
  const aggregate = (expression: string): string => {
    if (!aggregates.has(expression))
      aggregates.set(expression, `m${aggregates.size}`);
    return aggregates.get(expression)!;
  };
  const result = (
    metric: string,
    column: DuckDBColumn | undefined,
    alias: string,
    type: MetricValue['type'],
    params: Record<string, number> = {},
    distinctAlias?: string,
  ) => {
    planned.push({
      metric,
      column: column && { ...column },
      alias,
      type,
      parameters: params,
      distinctAlias,
    });
  };

  for (const { id, limit, maxDistinctRatio } of metrics.values()) {
    const tableSizeExpression = tableSizeSql(tableName, id);
    if (tableSizeExpression !== undefined) {
      result(id, undefined, aggregate(tableSizeExpression), 'integer');
      continue;
    }
    const tableMissingnessExpression = tableMissingnessSql(id, columns, input);
    if (tableMissingnessExpression !== undefined) {
      result(
        id,
        undefined,
        aggregate(tableMissingnessExpression),
        id === metricIds.MISSING_CELL_RATE ? 'number' : 'integer',
      );
      continue;
    }
    const build = columnStatisticsSql[id];
    if (!build && id !== metricIds.TOP_VALUES) continue;
    for (const field of columns) {
      const value = input(field);
      const kind = columnKind(field.type);
      if (
        id === metricIds.TOP_VALUES &&
        (kind === 'string' || kind === 'boolean')
      ) {
        const top = topValuesSql(source, value, limit!, maxDistinctRatio!);
        const distinct = aggregate(top.distinct);
        result(
          id,
          field,
          aggregate(top.expression),
          'object',
          { limit: limit!, maxDistinctRatio: maxDistinctRatio! },
          distinct,
        );
        continue;
      }
      const statistic = build?.({
        value,
        type: field.type,
        kind,
        extended: options.semantics === 'extended',
      });
      if (statistic) {
        result(id, field, aggregate(statistic.expression), statistic.type);
      } else {
        omitted.push({
          table_name: tableName,
          columns: [field.name],
          metric: id,
          reason: 'unsupported_type',
        });
      }
    }
  }
  const metadataOnly =
    extraAggregateGroups.every((group) => Object.keys(group).length === 0) &&
    planned.every(
      ({ metric }) =>
        metric === metricIds.COLUMN_COUNT ||
        Object.hasOwn(metricIds.dictionary.column.columnTypes, metric),
    );
  // Text carries exact numbers and timestamps across DuckDB clients.
  const outputTypes = new Map(planned.map(({ alias, type }) => [alias, type]));
  const expressions = Object.fromEntries(
    [...aggregates].map(([expression, alias]) => {
      const type = outputTypes.get(alias);
      if (type === 'integer' || type === 'decimal' || type === 'duration') {
        return [alias, castToTextSql(expression)];
      }
      return [alias, type ? temporalTextSql(expression, type) : expression];
    }),
  );
  const decode = (
    row: Record<string, unknown>,
    skipped?: ProfileSkip[],
  ): ProfileResult[] => {
    // Missing aliases indicate invalid transport. SQL NULL represents an undefined result or a documented skip.
    const results: ProfileResult[] = [];
    for (const metric of planned) {
      if (!Object.hasOwn(row, metric.alias))
        throw new Error(`Missing aggregate: ${metric.alias}`);
      const raw = row[metric.alias];
      let value: MetricValue;
      if (metric.metric === metricIds.TOP_VALUES) {
        if (raw == null) {
          skipped?.push({
            table_name: tableName,
            columns: [metric.column!.name],
            metric: metric.metric,
            reason: 'cardinality_limit',
          });
          continue;
        }
        if (!Object.hasOwn(row, metric.distinctAlias!))
          throw new Error('Invalid top_values aggregate');
        value = decodeTopValues(
          raw,
          row[metric.distinctAlias!],
          metric.column!.type,
          metric.parameters.limit,
        );
      } else value = scalar(metric.type, raw);
      results.push({
        protocol_version: 1,
        table_name: tableName,
        columns: metric.column ? [metric.column.name] : [],
        metric: metric.metric,
        parameters: { ...metric.parameters },
        value,
      });
    }
    return results;
  };
  return {
    sql: mergeAggregateQuery(
      metadataOnly ? undefined : source,
      expressions,
      ...extraAggregateGroups,
    ),
    metrics: planned,
    decode,
    decodeWithDiagnostics(row) {
      const skipped = omitted.map((item) => ({
        ...item,
        columns: [...item.columns],
      }));
      return { results: decode(row, skipped), skipped };
    },
  };
}
