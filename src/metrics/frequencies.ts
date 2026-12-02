import {
  castToTextSql,
  columnKind,
  isDecimalType,
  isFloatingPointType,
  isIntegerType,
  quoteIdentifier,
  readRows,
  tableSource,
  temporalKind,
  temporalTextSql,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import type { ColumnWithRole } from '../options.js';
import { scalar, type MetricValue, type ProfileResult } from '../types.js';
import * as metricIds from './dictionary.js';

export function topValuesSql(source: string, column: string, limit: number, maxDistinctRatio: number) {
  const distinct = `count(DISTINCT ${column})`;
  return {
    distinct,
    expression: `CASE WHEN ${distinct} > count(*) * ${maxDistinctRatio} THEN NULL
      ELSE coalesce(first((SELECT list(struct_pack(value := v, count := n) ORDER BY n DESC, v ASC)
        FROM (SELECT ${column} AS v, count(*) AS n FROM ${source} WHERE ${column} IS NOT NULL
          GROUP BY ${column} ORDER BY n DESC, v ASC LIMIT ${limit}) AS ranked)), []) END`,
  };
}

export function decodeTopValues(raw: unknown, distinct: unknown, columnType: string, limit: number): MetricValue {
  if (!Array.isArray(raw)) throw new Error('Invalid top_values aggregate');
  return {
    type: 'object',
    value: {
      entries: {
        type: 'list',
        value: raw.map((entry) => {
          if (!entry || !Object.hasOwn(entry, 'value') || !Object.hasOwn(entry, 'count'))
            throw new Error('Invalid top_values entry');
          return {
            type: 'object',
            value: {
              value: scalar(columnKind(columnType) === 'boolean' ? 'boolean' : 'string', entry.value),
              count: scalar('integer', entry.count),
            },
          };
        }),
      },
      truncated: { type: 'boolean', value: Number(distinct) > limit },
    },
  };
}

const frequencyMetrics = [
  metricIds.VALUE_COUNTS,
  metricIds.VALUE_COUNTS_BY_VALUE,
  metricIds.SINGLETON_COUNT,
  metricIds.SINGLETON_RATE,
  metricIds.BOOLEAN_MODE,
  metricIds.BOOLEAN_MODE_COUNT,
  metricIds.CATEGORY_IMBALANCE_SCORE,
] as const satisfies readonly metricIds.MetricId[];
type FrequencyMetric = (typeof frequencyMetrics)[number];

/** One frequency table per column feeds the requested counts, modes and imbalance metrics. */
export async function frequencyStatistics(
  connection: DuckDBConnection,
  tableName: string,
  columns: readonly ColumnWithRole[],
  requested: ReadonlyMap<string, unknown>,
): Promise<ProfileResult[]> {
  const results: ProfileResult[] = [];
  for (const column of columns) {
    const { role } = column;
    if (role === 'unknown') continue;
    const metrics = frequencyMetrics.filter(
      (metric) =>
        requested.has(metric) &&
        (!metric.startsWith('boolean_') || role === 'boolean') &&
        (metric !== metricIds.CATEGORY_IMBALANCE_SCORE ||
          ['boolean', 'categorical', 'text'].includes(role)),
    );
    if (!metrics.length) continue;

    const sql = frequencySql(tableName, column, metrics);
    const [row] = await readRows(connection, sql);
    for (const metric of metrics) {
      results.push({
        protocol_version: 1,
        table_name: tableName,
        columns: [column.name],
        metric,
        parameters: {},
        value: decodeFrequency(metric, row[metric], column.type),
      });
    }
  }
  return results;
}

function frequencySql(
  tableName: string,
  column: DuckDBColumn,
  metrics: readonly FrequencyMetric[],
): string {
  const field = quoteIdentifier(column.name);
  const valid = isFloatingPointType(column.type)
    ? ` AND NOT isnan(${field})`
    : '';
  const value =
    isIntegerType(column.type) || isDecimalType(column.type)
      ? castToTextSql('v')
      : temporalTextSql('v', column.type);
  const expressions: Record<FrequencyMetric, string> = {
    [metricIds.VALUE_COUNTS]: `coalesce(list(struct_pack(value := ${value}, count := n) ORDER BY n DESC, v ASC), [])`,
    [metricIds.VALUE_COUNTS_BY_VALUE]: `coalesce(list(struct_pack(value := ${value}, count := n) ORDER BY v ASC), [])`,
    [metricIds.SINGLETON_COUNT]: 'count(*) FILTER (WHERE n = 1)',
    [metricIds.SINGLETON_RATE]:
      'coalesce(count(*) FILTER (WHERE n = 1) / nullif(sum(n), 0), 0)',
    [metricIds.BOOLEAN_MODE]: 'first(v ORDER BY n DESC, v ASC)',
    [metricIds.BOOLEAN_MODE_COUNT]: 'coalesce(max(n), 0)',
    [metricIds.CATEGORY_IMBALANCE_SCORE]:
      'CASE WHEN count(*) <= 1 THEN 0 ELSE 1 + (sum(n * log2(n)) / sum(n) - log2(sum(n))) / log2(count(*)) END',
  };
  const projection = metrics.map(
    (metric) => `${expressions[metric]} AS ${metric}`,
  );
  return `WITH grouped AS (
    SELECT ${field} AS v, count(*) AS n FROM ${tableSource(tableName)}
    WHERE ${field} IS NOT NULL${valid} GROUP BY ${field}
  ) SELECT ${projection.join(', ')} FROM grouped`;
}

function decodeFrequency(
  metric: FrequencyMetric,
  raw: unknown,
  columnType: string,
): MetricValue {
  if (metric === metricIds.VALUE_COUNTS || metric === metricIds.VALUE_COUNTS_BY_VALUE) {
    const entries = raw as { value: unknown; count: unknown }[];
    return {
      type: 'list',
      value: entries.map(({ value, count }) => ({
        type: 'object',
        value: {
          value: decodeFieldValue(value, columnType),
          count: scalar('integer', count),
        },
      })),
    };
  }
  if (metric === metricIds.BOOLEAN_MODE) return scalar('boolean', raw);
  if (metric.endsWith('_count')) return scalar('integer', raw);
  return scalar('number', Number(raw));
}

/** Counted values retain the source column's type. */
function decodeFieldValue(raw: unknown, type: string): MetricValue {
  if (isDecimalType(type)) return scalar('decimal', raw);
  if (isFloatingPointType(type)) return scalar('number', raw);
  if (isIntegerType(type)) return scalar('integer', raw);
  if (columnKind(type) === 'boolean') return scalar('boolean', raw);
  return scalar(temporalKind(type) ?? 'string', raw);
}
