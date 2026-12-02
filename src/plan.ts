import {
  castToTextSql,
  columnKind,
  nanAsNull,
  quoteIdentifier,
  tableSource,
  temporalTextSql,
  validateTableSchema,
  type DuckDBColumn,
} from './duckdb.js';
import { decodeTopValues, topValuesSql } from './frequencies.js';
import * as metricIds from './metrics.js';
import {
  columnStatisticsSql,
  tableMissingnessSql,
  tableSizeSql,
} from './statistics.js';
import {
  scalar,
  type MetricValue,
  type ProfileResult,
  type ProfileSkip,
  type ProfileDiagnostics,
} from './types.js';

export type MetricConfig = string | { id: string; [option: string]: unknown };
export interface ProfilingOptions {
  metrics: readonly MetricConfig[];
  /** Extended mode treats NaN as missing and retains infinity in supported aggregates. */
  semantics?: 'finite' | 'extended';
}

function parameters(config: MetricConfig): {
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

/** Compile one native aggregate query from the schema; decode only the resulting statistics. */
export function createProfilingPlan(
  tableName: string,
  columns: readonly DuckDBColumn[],
  options: ProfilingOptions,
  extraAggregates: Readonly<Record<string, string>> = {},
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
      const metric = parameters(config);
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
  const extraAliases = Object.keys(extraAggregates);
  const expressions = [
    ...[...aggregates].map(
      ([expression, alias]) => `${expression} AS ${alias}`,
    ),
    ...extraAliases.map((alias) => `${extraAggregates[alias]} AS ${alias}`),
  ];
  const metadataOnly =
    !extraAliases.length &&
    planned.every(
      ({ metric }) =>
        metric === metricIds.COLUMN_COUNT ||
        Object.hasOwn(metricIds.dictionary.column.columnTypes, metric),
    );
  const query = metadataOnly
    ? `SELECT ${expressions.join(',\n')}`
    : `SELECT count(*) AS __rows${expressions.length ? ', ' + expressions.join(',\n') : ''} FROM ${source}`;
  // Text carries exact numbers and timestamps across DuckDB clients.
  const textProjections = new Map<string, string>();
  for (const { alias, type } of planned) {
    const value = ['integer', 'decimal', 'duration'].includes(type)
      ? castToTextSql(alias)
      : temporalTextSql(alias, type);
    if (value !== alias) textProjections.set(alias, `${value} AS ${alias}`);
  }
  const aliases = new Set(
    planned.flatMap(({ alias, distinctAlias }) =>
      distinctAlias ? [alias, distinctAlias] : [alias],
    ),
  );
  const projected = [
    ...[...aliases].map((alias) => textProjections.get(alias) ?? alias),
    ...extraAliases,
  ];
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
    sql: projected.length
      ? `SELECT ${projected.join(', ')} FROM (${query})`
      : '',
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
