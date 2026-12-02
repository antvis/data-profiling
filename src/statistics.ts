import {
  columnKind,
  isDecimalType,
  isFloatingPointType,
  quoteLiteral,
  tableInfoSource,
  temporalKind,
  timestampNanosecondsSql,
  type DuckDBColumn,
} from './duckdb.js';
import * as metricIds from './metrics.js';
import { scalar, type MetricValue, type ProfileResult } from './types.js';

export function tableSizeSql(
  tableName: string,
  metric: string,
): string | undefined {
  switch (metric) {
    case metricIds.ROW_COUNT:
      return 'count(*)';
    case metricIds.COLUMN_COUNT:
      return `(SELECT count(*) FROM ${tableInfoSource(tableName)})`;
    default:
      return undefined;
  }
}

export function tableMissingnessSql(
  metric: string,
  columns: readonly DuckDBColumn[],
  input: (column: DuckDBColumn) => string,
): string | undefined {
  if (!Object.hasOwn(metricIds.dictionary.table.missingness, metric)) return undefined;
  if (!columns.length) return '0';

  // Flat lists keep expression depth constant as the schema grows.
  const counts = columns.map((column) => `count(${input(column)})`);
  if (metric === metricIds.ALL_MISSING_COLUMN_COUNT) {
    const allMissing = counts.map((count) => `(${count} = 0)::BIGINT`);
    return `CASE WHEN count(*) > 0 THEN list_sum([${allMissing.join(', ')}]) ELSE 0 END`;
  }
  if (metric === metricIds.COLUMNS_WITH_MISSING_COUNT) {
    const incomplete = counts.map((count) => `(${count} < count(*))::BIGINT`);
    return `list_sum([${incomplete.join(', ')}])`;
  }

  const missing = `(count(*)::HUGEINT * ${columns.length} - list_sum([${counts.join(', ')}]))`;
  return metric === metricIds.MISSING_CELL_RATE
    ? `coalesce(${missing} / nullif(count(*)::DOUBLE * ${columns.length}, 0), 0)`
    : missing;
}

type ColumnInput = {
  value: string;
  type: string;
  kind: ReturnType<typeof columnKind>;
  extended: boolean;
};

type ColumnSql = { expression: string; type: MetricValue['type'] };
type ColumnSqlBuilder = (column: ColumnInput) => ColumnSql | undefined;

const typeLabels = {
  numeric: 'Numeric',
  string: 'Categorical',
  boolean: 'Boolean',
  date: 'DateTime',
  unknown: 'Unsupported',
};

export function columnTypeCounts(tableName: string, types: readonly string[]): ProfileResult {
  const counts = new Map<string, number>();
  for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
  return {
    protocol_version: 1,
    table_name: tableName,
    columns: [],
    metric: metricIds.COLUMN_TYPE_COUNTS,
    parameters: {},
    value: {
      type: 'object',
      value: Object.fromEntries([...counts].map(([type, count]) => [type, scalar('integer', count)])),
    },
  };
}

function scalarColumnType(type: string): MetricValue['type'] {
  if (isDecimalType(type)) return 'decimal';
  if (isFloatingPointType(type)) return 'number';
  return temporalKind(type) ?? 'integer';
}

function interpolatedColumnType(type: string): MetricValue['type'] {
  return isDecimalType(type) || /^BIGNUM$/i.test(type)
    ? scalarColumnType(type)
    : 'number';
}

function finiteInputFilter({ value, type, kind }: ColumnInput): string {
  return kind === 'date' || isFloatingPointType(type)
    ? ` FILTER (WHERE isfinite(${value}))`
    : '';
}

function summaryFilter(column: ColumnInput): string {
  return column.kind === 'date' || !column.extended
    ? finiteInputFilter(column)
    : '';
}

function dispersionResult(
  { value, type, extended }: ColumnInput,
  expression: string,
): ColumnSql {
  return {
    expression:
      extended && isFloatingPointType(type)
        ? `CASE WHEN count(*) FILTER (WHERE isinf(${value})) > 0 THEN 'NaN'::DOUBLE ELSE ${expression} END`
        : expression,
    type: 'number',
  };
}

function zeroForConstantSamples(
  { value, extended }: ColumnInput,
  filter: string,
  expression: string,
  minimum: number,
): string {
  return extended
    ? `CASE WHEN count(${value})${filter} >= ${minimum} AND min(${value})${filter} = max(${value})${filter} THEN 0 ELSE ${expression} END`
    : expression;
}

export const columnStatisticsSql: Readonly<
  Partial<Record<string, ColumnSqlBuilder>> &
    Record<
      | keyof typeof metricIds.dictionary.column.missingness
      | keyof typeof metricIds.dictionary.column.numericSummary
      | keyof typeof metricIds.dictionary.column.columnTypes,
      ColumnSqlBuilder
    >
> = {
  // Missingness
  [metricIds.MISSING_COUNT]: ({ value }) => ({
    expression: `count(*) - count(${value})`,
    type: 'integer',
  }),
  [metricIds.NULL_COUNT]: ({ value }) => ({
    expression: `count(*) - count(${value})`,
    type: 'integer',
  }),
  [metricIds.OBSERVATION_COUNT]: () => ({
    expression: 'count(*)',
    type: 'integer',
  }),
  [metricIds.PRESENT_COUNT]: ({ value }) => ({
    expression: `count(${value})`,
    type: 'integer',
  }),
  [metricIds.MISSING_RATE]: ({ value }) => ({
    expression: `coalesce((count(*) - count(${value})) / nullif(count(*), 0), 0)`,
    type: 'number',
  }),

  // Cardinality
  [metricIds.DISTINCT_COUNT]: ({ value, kind }) =>
    kind === 'unknown'
      ? undefined
      : {
          expression: `count(DISTINCT ${value})`,
          type: 'integer',
        },
  [metricIds.DUPLICATE_COUNT]: ({ value }) => ({
    expression: `count(${value}) - count(DISTINCT ${value})`,
    type: 'integer',
  }),
  [metricIds.DISTINCT_RATE]: ({ value, kind }) =>
    kind === 'unknown'
      ? undefined
      : {
          expression: `coalesce(count(DISTINCT ${value}) / nullif(count(${value}), 0), 0)`,
          type: 'number',
        },
  [metricIds.IS_UNIQUE]: ({ value }) => ({
    expression: `count(${value}) > 0 AND count(${value}) = count(DISTINCT ${value})`,
    type: 'boolean',
  }),

  // Bounds
  [metricIds.MIN]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'numeric' && kind !== 'date') return undefined;
    return {
      expression: `min(${value})${summaryFilter(column)}`,
      type: scalarColumnType(type),
    };
  },
  [metricIds.MAX]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'numeric' && kind !== 'date') return undefined;
    return {
      expression: `max(${value})${summaryFilter(column)}`,
      type: scalarColumnType(type),
    };
  },

  // Text length
  [metricIds.MIN_LENGTH]: ({ value, kind }) =>
    kind === 'string'
      ? { expression: `min(length(${value}::VARCHAR))`, type: 'integer' }
      : undefined,
  [metricIds.MAX_LENGTH]: ({ value, kind }) =>
    kind === 'string'
      ? { expression: `max(length(${value}::VARCHAR))`, type: 'integer' }
      : undefined,
  [metricIds.MEAN_LENGTH]: ({ value, kind }) =>
    kind === 'string'
      ? { expression: `avg(length(${value}::VARCHAR))`, type: 'number' }
      : undefined,
  [metricIds.MEDIAN_LENGTH]: ({ value, kind }) =>
    kind === 'string'
      ? { expression: `median(length(${value}::VARCHAR))`, type: 'number' }
      : undefined,

  // Numeric summaries
  [metricIds.MEAN]: (column) =>
    column.kind === 'numeric'
      ? {
          expression: `avg(${column.value})${summaryFilter(column)}`,
          type: 'number',
        }
      : undefined,
  [metricIds.SUM]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'numeric') return undefined;
    return {
      expression: `sum(${value})${summaryFilter(column)}`,
      type: /^UHUGEINT$/i.test(type) ? 'number' : scalarColumnType(type),
    };
  },
  [metricIds.STDDEV]: (column) =>
    column.kind === 'numeric'
      ? dispersionResult(
          column,
          `stddev_samp(${column.value})${finiteInputFilter(column)}`,
        )
      : undefined,
  [metricIds.MEDIAN]: (column) =>
    column.kind === 'numeric'
      ? {
          expression: `median(${column.value})${summaryFilter(column)}`,
          type: interpolatedColumnType(column.type),
        }
      : undefined,
  [metricIds.VARIANCE_SAMP]: (column) =>
    column.kind === 'numeric'
      ? dispersionResult(
          column,
          `var_samp(${column.value})${finiteInputFilter(column)}`,
        )
      : undefined,
  [metricIds.STDDEV_SAMP]: (column) =>
    column.kind === 'numeric'
      ? dispersionResult(
          column,
          `stddev_samp(${column.value})${finiteInputFilter(column)}`,
        )
      : undefined,
  [metricIds.CV]: (column) => {
    const { value, kind } = column;
    if (kind !== 'numeric') return undefined;
    const filter = finiteInputFilter(column);
    return dispersionResult(
      column,
      `stddev_samp(${value})${filter} / nullif(avg(${value})${filter}, 0)`,
    );
  },
  [metricIds.SKEWNESS]: (column) => {
    const { value, kind } = column;
    if (kind !== 'numeric') return undefined;
    const filter = finiteInputFilter(column);
    const expression = zeroForConstantSamples(
      column,
      filter,
      `skewness(${value})${filter}`,
      3,
    );
    return dispersionResult(column, expression);
  },
  [metricIds.EXCESS_KURTOSIS]: (column) => {
    const { value, kind } = column;
    if (kind !== 'numeric') return undefined;
    const filter = finiteInputFilter(column);
    const expression = zeroForConstantSamples(
      column,
      filter,
      `kurtosis(${value})${filter}`,
      4,
    );
    return dispersionResult(column, expression);
  },
  [metricIds.RANGE]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'numeric') return undefined;
    const filter = summaryFilter(column);
    return {
      expression: `max(${value})${filter} - min(${value})${filter}`,
      type: scalarColumnType(type),
    };
  },
  [metricIds.IQR]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'numeric') return undefined;
    const filter = summaryFilter(column);
    return {
      expression: `quantile_cont(${value}, 0.75)${filter} - quantile_cont(${value}, 0.25)${filter}`,
      type: interpolatedColumnType(type),
    };
  },
  [metricIds.MAD]: (column) =>
    column.kind === 'numeric'
      ? {
          expression: `mad(${column.value})${summaryFilter(column)}`,
          type: interpolatedColumnType(column.type),
        }
      : undefined,

  // Column types
  [metricIds.PROFILING_TYPE]: ({ kind }) => ({
    expression: quoteLiteral(typeLabels[kind]),
    type: 'string',
  }),
  [metricIds.DECLARED_TYPE]: ({ type }) => ({
    expression: quoteLiteral(type),
    type: 'string',
  }),
  [metricIds.IS_GROUPABLE]: () => ({ expression: 'true', type: 'boolean' }),
  [metricIds.IS_ORDERABLE]: ({ kind }) => ({
    expression: kind === 'unknown' ? 'false' : 'true',
    type: 'boolean',
  }),

  // Numeric special values
  [metricIds.NEGATIVE_COUNT]: ({ value, kind }) =>
    kind === 'numeric'
      ? { expression: `count(*) FILTER (WHERE ${value} < 0)`, type: 'integer' }
      : undefined,
  [metricIds.NEGATIVE_RATE]: ({ value, kind }) =>
    kind === 'numeric'
      ? {
          expression: `coalesce(count(*) FILTER (WHERE ${value} < 0) / nullif(count(*), 0), 0)`,
          type: 'number',
        }
      : undefined,
  [metricIds.ZERO_COUNT]: ({ value, kind }) =>
    kind === 'numeric'
      ? { expression: `count(*) FILTER (WHERE ${value} = 0)`, type: 'integer' }
      : undefined,
  [metricIds.ZERO_RATE]: ({ value, kind }) =>
    kind === 'numeric'
      ? {
          expression: `coalesce(count(*) FILTER (WHERE ${value} = 0) / nullif(count(*), 0), 0)`,
          type: 'number',
        }
      : undefined,
  [metricIds.INFINITY_COUNT]: ({ value, type, kind }) => {
    if (kind !== 'numeric') return undefined;
    const predicate = isFloatingPointType(type) ? `isinf(${value})` : 'false';
    return {
      expression: `count(*) FILTER (WHERE ${predicate})`,
      type: 'integer',
    };
  },
  [metricIds.INFINITY_RATE]: ({ value, type, kind }) => {
    if (kind !== 'numeric') return undefined;
    const predicate = isFloatingPointType(type) ? `isinf(${value})` : 'false';
    return {
      expression: `coalesce(count(*) FILTER (WHERE ${predicate}) / nullif(count(*), 0), 0)`,
      type: 'number',
    };
  },

  // Date and time
  [metricIds.MIN_TIMESTAMP]: (column) =>
    column.kind === 'date'
      ? {
          expression: `min(${column.value})${finiteInputFilter(column)}`,
          type: scalarColumnType(column.type),
        }
      : undefined,
  [metricIds.MAX_TIMESTAMP]: (column) =>
    column.kind === 'date'
      ? {
          expression: `max(${column.value})${finiteInputFilter(column)}`,
          type: scalarColumnType(column.type),
        }
      : undefined,
  [metricIds.TIME_SPAN]: (column) => {
    const { value, type, kind } = column;
    if (kind !== 'date') return undefined;
    const date = temporalKind(type) === 'date';
    const ticks = date ? value : timestampNanosecondsSql(value, type);
    const filter = finiteInputFilter(column);
    return {
      expression: `(max(${ticks})${filter} - min(${ticks})${filter})${date ? '::HUGEINT * 86400000000000' : ''}`,
      type: 'duration',
    };
  },
};
