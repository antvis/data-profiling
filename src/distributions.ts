import {
  columnKind,
  histogramUpperBoundsSql,
  isDecimalType,
  isWideIntegerType,
  quoteIdentifier,
  readRows,
  tableSource,
  type DuckDBColumn,
  type DuckDBConnection,
} from './duckdb.js';
import { CHI_SQUARED_P_VALUE, CHI_SQUARED_STATISTIC, NUMERIC_HISTOGRAM, QUANTILES, dictionary } from './metrics.js';
import type { ProfileOptions } from './profile.js';
import { scalar, type MetricValue, type ProfileResult } from './types.js';

const chiSquareMetrics = Object.keys(dictionary.column.chiSquare);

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
  // Exact decimal and wide-integer interpolation uses grouped values in Node.js.
  const quantileColumns = quantiles ? numeric.filter(({ type }) => !isDecimalType(type) && !isWideIntegerType(type)) : [];
  const histogramColumns = histogram || chi ? numeric : [];
  const points = options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95];
  const aggregates: Record<string, string> = {};
  quantileColumns.forEach(({ name }, index) => {
    const col = quoteIdentifier(name);
    const probabilities = points.map((point) => `${point}::DOUBLE`).join(',');
    aggregates[`q${index}`] = `quantile_cont(${col},[${probabilities}]) FILTER (WHERE NOT isnan(${col}::DOUBLE))`;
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
  return { aggregates, quantileColumns, histogramColumns, points, histogram, chi, requested, options };
}

/** Return native results and chi-square inputs for the specialized stage. */
export async function nativeDistributions(
  connection: DuckDBConnection,
  tableName: string,
  plan: ReturnType<typeof planDistributions>,
  meta: Record<string, unknown>,
) {
  const { quantileColumns, histogramColumns, points, histogram, chi, requested, options } = plan;
  const results: ProfileResult[] = [];
  const completed = new Map<string, Set<string>>();
  const chiTests: { column: string; statistic: number; dof: number }[] = [];
  const emit = (column: string, metric: string, value: MetricValue, parameters: Record<string, unknown> = {}) => {
    results.push({ protocol_version: 1, table_name: tableName, columns: [column], metric, parameters, value });
    if (!completed.has(column)) completed.set(column, new Set());
    completed.get(column)!.add(metric);
  };
  quantileColumns.forEach(({ name }, index) => {
    const values = meta[`q${index}`] as (number | string)[] | null;
    emit(name, QUANTILES, {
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
        if (low === high) {
          const epsilon = low === 0 ? 0.5 : Math.abs(low) * 0.1;
          edges = [low - epsilon, high + epsilon];
        } else {
          let bins: number;
          if (test || options.bins === 0) {
            const quartiles = meta[`quartiles${index}`] as number[];
            const fd = (2 * (quartiles[1] - quartiles[0])) / Math.cbrt(n),
              sturges = (high - low) / (Math.log2(n) + 1);
            bins = Math.max(1, Math.ceil((high - low) / (fd > 0 ? Math.min(fd, sturges) : sturges)));
            if (!test) bins = Math.min(bins, options.maxBins ?? 250);
          } else {
            bins = Math.min(options.bins ?? 50, options.maxBins ?? 250, Number(meta[`d${index}`]));
          }
          if (!Number.isSafeInteger(bins) || bins > 100000) throw new Error('Automatic histogram exceeds 100000 bins');
          const step = (high - low) / bins;
          edges = Array.from({ length: bins + 1 }, (_, i) => (i === bins ? high : low + i * step));
          // Floating-point rounding can collapse adjacent bin edges.
          edges = [...new Set(edges)];
        }
      }
      jobs.push({ column, edges, chi: test, alias: `h${jobs.length}` });
    }
  }
  const active = jobs.filter((job) => job.edges.length);
  const histograms = active.length
    ? (await readRows(connection, `SELECT ${active
        .map((job) => {
          const col = quoteIdentifier(job.column.name);
          const upper = histogramUpperBoundsSql(job.edges);
          return `map_values(histogram(${col}::DOUBLE,[${upper}]) FILTER (WHERE isfinite(${col}::DOUBLE))) AS ${job.alias}`;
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
      // The specialized stage computes the p-value from the statistic and degrees of freedom alone.
      if (requested.has(CHI_SQUARED_P_VALUE)) {
        if (total) chiTests.push({ column: job.column.name, statistic, dof });
        else emit(job.column.name, CHI_SQUARED_P_VALUE, { type: 'number', value: 0 });
      }
      if (!completed.has(job.column.name)) completed.set(job.column.name, new Set());
      for (const metric of chiSquareMetrics)
        completed.get(job.column.name)!.add(metric);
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
                  ? scalar('number', Number(count) / (total * (job.edges[i + 1] - job.edges[i])))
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
  return { results, completed, chiTests };
}
