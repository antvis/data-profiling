import { columnStatisticsSql } from './column-statistics.js';
import { decodeTopValues, topValuesSql } from './frequencies.js';
import * as metricIds from './dictionary.js';
import {
  castToTextSql,
  columnKind,
  mergeAggregateQuery,
  nanAsNull,
  quoteIdentifier,
  tableSource,
  temporalTextSql,
  validateTableSchema,
  type DuckDBColumn,
} from '../duckdb.js';
import { metricParameters, type ProfilingOptions } from '../options.js';
import {
  scalar,
  type MetricValue,
  type ProfileDiagnostics,
  type ProfileResult,
  type ProfileSkip,
} from '../types.js';
import { tableMissingnessSql, tableSizeSql } from './table-statistics.js';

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
