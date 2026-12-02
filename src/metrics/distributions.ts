import {
  columnKind,
  integerByteWidth,
  isDecimalType,
  isWideIntegerType,
  quoteIdentifier,
  quoteLiteral,
  readRows,
  tableSource,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import type { ProfileOptions } from '../options.js';
import { scalar, type MetricValue, type ProfileResult } from '../types.js';
import { CHI_SQUARED_P_VALUE, CHI_SQUARED_STATISTIC, NUMERIC_HISTOGRAM, QUANTILES, dictionary } from './dictionary.js';
import { automaticBins, binDensity, histogramEdges, maxAutomaticChiBins } from './histogram.js';

const chiSquareMetrics = Object.keys(dictionary.column.chiSquare);

export interface ChiSquareTest {
  column: string;
  statistic: number;
  dof: number;
}

function usesExactQuantiles(type: string) {
  return isDecimalType(type) || isWideIntegerType(type);
}

export function chiSquareStatistic(counts: readonly (number | string | bigint)[]) {
  const total = counts.reduce<number>((sum, count) => sum + Number(count), 0);
  const expected = total / counts.length;
  const statistic = total
    ? counts.reduce<number>((sum, count) => sum + (Number(count) - expected) ** 2 / expected, 0)
    : 0;
  return { total, statistic, dof: counts.length - 1 };
}

export function planDistributions(
  columns: readonly DuckDBColumn[],
  requested: ReadonlyMap<string, unknown>,
  options: Pick<ProfileOptions, 'quantiles' | 'bins' | 'maxBins' | 'density'>,
) {
  const histogram = requested.has(NUMERIC_HISTOGRAM);
  const chi = chiSquareMetrics.some((metric) => requested.has(metric));
  const quantiles = requested.has(QUANTILES);
  const numeric = histogram || chi || quantiles
    ? columns.filter(({ type }) => columnKind(type) === 'numeric')
    : [];
  // Exact decimal and wide-integer interpolation uses grouped values from DuckDB.
  const quantileColumns = quantiles ? numeric.filter(({ type }) => !usesExactQuantiles(type)) : [];
  const exactQuantileColumns = quantiles ? numeric.filter(({ type }) => usesExactQuantiles(type)) : [];
  const histogramColumns = histogram || chi ? numeric : [];
  const points = options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95];
  const aggregates: Record<string, string> = {};
  quantileColumns.forEach(({ name, type }, index) => {
    const col = quoteIdentifier(name);
    const probabilities = points.map((point) => `${point}::DOUBLE`).join(',');
    aggregates[`q${index}`] = `quantile_cont(${col},[${probabilities}]) FILTER (WHERE NOT isnan(${col}::DOUBLE))`;
    if (integerByteWidth(type) === 8) {
      const safe = Number.MAX_SAFE_INTEGER;
      aggregates[`wideq${index}`] = `min(${col}) < -${safe} OR max(${col}) > ${safe}`;
    }
  });
  histogramColumns.forEach(({ name }, index) => {
    const col = quoteIdentifier(name);
    const filter = `FILTER (WHERE isfinite(${col}::DOUBLE))`;
    aggregates[`lo${index}`] = `min(${col}::DOUBLE) ${filter}`;
    aggregates[`hi${index}`] = `max(${col}::DOUBLE) ${filter}`;
    aggregates[`n${index}`] = `count(*) ${filter}`;
    if (histogram && options.bins !== 0) aggregates[`d${index}`] = `count(DISTINCT ${col}) ${filter}`;
    if (chi || options.bins === 0) aggregates[`quartiles${index}`] = `quantile_cont(${col}::DOUBLE,[.25,.75]) ${filter}`;
  });
  return { aggregates, quantileColumns, exactQuantileColumns, histogramColumns, points, histogram, chi, requested, options };
}

export async function numericDistributions(
  connection: DuckDBConnection,
  tableName: string,
  plan: ReturnType<typeof planDistributions>,
  meta: Record<string, unknown>,
) {
  const { quantileColumns, exactQuantileColumns, histogramColumns, points, histogram, chi, requested, options } = plan;
  const results: ProfileResult[] = [];
  const chiTests: ChiSquareTest[] = [];
  const emit = (column: string, metric: string, value: MetricValue, parameters: Record<string, unknown> = {}) => {
    results.push({ protocol_version: 1, table_name: tableName, columns: [column], metric, parameters, value });
  };
  const groupedQuantiles = [...exactQuantileColumns];
  quantileColumns.forEach((column, index) => {
    if (meta[`wideq${index}`] === true) {
      groupedQuantiles.push(column);
      return;
    }
    const values = meta[`q${index}`] as (number | string)[] | null;
    emit(column.name, QUANTILES, {
      type: 'object',
      value: Object.fromEntries(points.map((point, i) => [String(point), scalar('number', values?.[i])])),
    }, { quantiles: points });
  });
  // Histogram boundaries depend on the aggregates returned by the first query.
  const jobs: { column: DuckDBColumn; edges: number[]; chi: boolean; alias: string }[] = [];
  for (const [index, column] of histogramColumns.entries()) {
    const low = Number(meta[`lo${index}`]),
      high = Number(meta[`hi${index}`]),
      n = Number(meta[`n${index}`]);
    for (const test of [...(histogram ? [false] : []), ...(chi ? [true] : [])]) {
      let edges: number[] = [];
      if (n) {
        let bins = 1;
        if (low !== high) {
          if (test || options.bins === 0) {
            const [q1, q3] = meta[`quartiles${index}`] as number[];
            bins = automaticBins(low, high, q1, q3, n, test ? maxAutomaticChiBins : options.maxBins ?? 250);
          } else {
            bins = Math.min(options.bins ?? 50, options.maxBins ?? 250, Number(meta[`d${index}`]));
          }
        }
        edges = histogramEdges(low, high, bins);
      }
      jobs.push({ column, edges, chi: test, alias: `h${jobs.length}` });
    }
  }
  const active = jobs.filter((job) => job.edges.length);
  const histograms = active.length
    ? (await readRows(connection, `SELECT ${active
        .map((job) => {
          const col = quoteIdentifier(job.column.name);
          const bounds = job.edges.slice(1);
          // A single list literal keeps large bin counts from generating thousands of SQL expressions.
          const upper = `list_transform(${quoteLiteral(JSON.stringify(bounds))}::DOUBLE[], lambda bound, i:
            CASE WHEN i = ${bounds.length} THEN bound ELSE nextafter(bound, '-Infinity'::DOUBLE) END)`;
          return `map_values(histogram(${col}::DOUBLE, ${upper}) FILTER (WHERE isfinite(${col}::DOUBLE))) AS ${job.alias}`;
        })
        .join(', ')} FROM ${tableSource(tableName)}`))[0]
    : {};
  for (const job of jobs) {
    const counts = (histograms[job.alias] ?? []) as string[];
    if (counts.length !== Math.max(0, job.edges.length - 1)) throw new Error('Invalid native histogram boundaries');
    if (job.chi) {
      const { total, statistic, dof } = chiSquareStatistic(counts);
      if (requested.has(CHI_SQUARED_STATISTIC))
        emit(job.column.name, CHI_SQUARED_STATISTIC, { type: 'number', value: statistic });
      if (requested.has(CHI_SQUARED_P_VALUE)) {
        if (total) chiTests.push({ column: job.column.name, statistic, dof });
        else emit(job.column.name, CHI_SQUARED_P_VALUE, { type: 'number', value: 0 });
      }
    } else {
      const total = counts.reduce((sum, count) => sum + Number(count), 0);
      emit(
        job.column.name,
        NUMERIC_HISTOGRAM,
        {
          type: 'object',
          value: {
            counts: {
              type: 'list',
              value: counts.map((count, i) =>
                options.density
                  ? scalar('number', binDensity(Number(count), total, job.edges[i], job.edges[i + 1]))
                  : scalar('integer', count)
              ),
            },
            edges: { type: 'list', value: job.edges.map((value) => ({ type: 'number', value })) },
          },
        },
        { bins: options.bins ?? 50, maxBins: options.maxBins ?? 250, density: options.density ?? false }
      );
    }
  }
  if (groupedQuantiles.length) {
    const { preciseQuantiles } = await import('./values.js');
    const source = tableSource(tableName);
    for (const column of groupedQuantiles) {
      const field = quoteIdentifier(column.name);
      const rows = await readRows(connection,
        `SELECT ${field}::VARCHAR AS value, count(*)::VARCHAR AS n FROM ${source} WHERE ${field} IS NOT NULL GROUP BY 1`);
      const counts = new Map(rows.map(({ value, n }) => [String(value), BigInt(String(n))]));
      emit(column.name, QUANTILES, preciseQuantiles(counts, points, isDecimalType(column.type)), { quantiles: points });
    }
  }
  return { results, chiTests };
}
