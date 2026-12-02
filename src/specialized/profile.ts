import { identifier, kind, nanAsNull, tableSource, type ProfileColumn, type ProfilingConnection } from '../duckdb.js';
import { metricFamilies } from '../metrics.js';
import type { ProfileOptions } from '../profile.js';
import type { MetricValue, ProfileResult } from '../types.js';
import type { Series } from './correlations.js';
import { dateStatistics } from './dates.js';
import { resourceStatistics } from './resources.js';
import { pathStatistics, textStatistics, urlStatistics } from './text.js';
import { addCount, histogram, integer, number, preciseQuantiles } from './values.js';

type RoleColumn = ProfileColumn & { role: string };
type ChiInput = { column: string; statistic: number; dof: number };
const numeric = (role: string) => role === 'numeric' || role === 'timeseries';
const dateBounds = ['min', 'max', 'min_timestamp', 'max_timestamp', 'time_span'];
const timeMetrics: readonly string[] = [...metricFamilies.timeseries, ...metricFamilies.table.filter((metric) => metric.startsWith('time_') || metric === 'mean_time_index_step')];
const memoryMetrics = ['table_memory_bytes', 'mean_row_memory_bytes', 'column_memory_bytes'];

function expression(column: ProfileColumn) {
  const field = identifier(column.name);
  // Decimals, wide integers and timestamps retain their precision in the JSON transport.
  return kind(column.type) === 'date' || /^(DECIMAL|NUMERIC|U?HUGEINT|BIGNUM)/i.test(column.type) ? `${field}::VARCHAR` : nanAsNull(column);
}

function groupedMetrics(column: RoleColumn, selected: ReadonlySet<string>, completed: ReadonlyMap<string, Set<string>>) {
  const { role } = column;
  const text = ['categorical', 'text', 'url', 'path', 'file', 'image'].includes(role);
  const paths = ['path', 'file', 'image'].includes(role);
  const candidates = [
    ...(numeric(role) ? metricFamilies.numeric : []),
    ...(numeric(role) || ['categorical', 'text', 'boolean', 'date'].includes(role) ? metricFamilies.distribution : []),
    ...(text ? metricFamilies.text : []),
    ...(paths ? metricFamilies.path : []),
    ...(['file', 'image'].includes(role) ? metricFamilies.file : []),
    ...(role === 'date' ? metricFamilies.date : []),
    ...(role === 'date' && kind(column.type) === 'string' ? dateBounds : []),
    ...(role === 'url' ? metricFamilies.url : []),
    ...(role === 'image' ? metricFamilies.image : []),
  ];
  return new Set(candidates.filter((metric) => selected.has(metric) && !completed.get(column.name)?.has(metric)));
}

function formatParameters(metric: string, options: ProfileOptions) {
  if (metric === 'quantiles') return { quantiles: options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95] };
  if (metric.endsWith('_histogram')) return { bins: options.bins ?? 50, maxBins: options.maxBins ?? 250, density: options.density ?? false };
  if (metric === 'word_counts') return { stopWords: options.stopWords ?? [] };
  if (memoryMetrics.includes(metric)) return { memoryDeep: options.memoryDeep ?? false, backend: 'node' };
  if (timeMetrics.includes(metric) || (metricFamilies.ordered as readonly string[]).includes(metric)) {
    return Object.fromEntries(['timeIndex', 'orderBy', 'lags', 'significance', 'autolag', 'maxlag']
      .filter((key) => Object.hasOwn(options, key) && options[key as keyof ProfileOptions] !== undefined)
      .map((key) => [key, options[key as keyof ProfileOptions]]));
  }
  return {};
}

function bytesPerValue(column: Series, deep: boolean) {
  const type = column.type.toUpperCase();
  const rows = column.values.length;
  const nullable = column.values.some((value) => value == null);
  if (/^(U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|INT[1248]?)$/.test(type)) {
    const width = type.includes('TINY') || type === 'INT1' ? 1 : type.includes('SMALL') || type === 'INT2' ? 2
      : type.includes('BIG') || type === 'INT8' ? 8 : 4;
    return BigInt(rows) * BigInt(nullable ? 8 : width);
  }
  if (/^(FLOAT|REAL|DOUBLE|TIMESTAMP)/.test(type)) return BigInt(rows) * BigInt(/^(FLOAT|REAL)$/.test(type) ? 4 : 8);
  if (type === 'BOOLEAN' && !nullable) return BigInt(rows);
  // An object-backed estimate uses 64-bit references and a deterministic per-value representation.
  let size = 8n * BigInt(rows);
  if (deep) for (const value of column.values) {
    if (value == null) size += 16n;
    else if (type === 'DATE') size += 32n;
    else if (/^(DECIMAL|NUMERIC)/.test(type)) size += 104n;
    else if (/^(U?HUGEINT|BIGNUM)$/.test(type)) size += BigInt(24 + 4 * Math.max(1, Math.ceil(BigInt(String(value)).toString(2).replace('-', '').length / 30)));
    else if (typeof value === 'boolean') size += 28n;
    else if (typeof value === 'string') {
      let width = 1, length = 0, ascii = true;
      for (const character of value) {
        const code = character.codePointAt(0)!;
        length++;
        ascii &&= code < 128;
        width = Math.max(width, code > 0xffff ? 4 : code > 255 ? 2 : 1);
      }
      size += BigInt((ascii ? 49 : 73) + length * width + width - 1);
    } else {
      size += BigInt(Buffer.byteLength(JSON.stringify(value) ?? ''));
    }
  }
  return size;
}

export async function specializedProfile(connection: ProfilingConnection, table: string, columns: readonly RoleColumn[],
  selected: ReadonlySet<string>, options: ProfileOptions, completed: ReadonlyMap<string, Set<string>>, pendingChi: readonly ChiInput[]) {
  const source = tableSource(table);
  const read = async (sql: string) => (await connection.runAndReadAll(sql)).getRowObjectsJson();
  const results: ProfileResult[] = [];
  const emit = (metric: string, columns: string[], value: MetricValue) => {
    if (selected.has(metric)) results.push({ protocol_version: 1, table_name: table, columns, metric, value, parameters: formatParameters(metric, options) });
  };
  const chi = [...pendingChi];
  const resources = resourceStatistics(options.fileRoot);
  for (const column of columns) {
    const wanted = groupedMetrics(column, selected, completed);
    if (!wanted.size) continue;
    const counts = new Map<string, bigint>();
    let total = 0n;
    for (const { value, n } of await read(`SELECT ${expression(column)} AS value, count(*)::VARCHAR AS n FROM ${source} GROUP BY 1`)) {
      const count = BigInt(String(n));
      total += count;
      if (value != null) counts.set(String(value), count);
    }
    const add = (metric: string, value: MetricValue) => {
      if (wanted.has(metric)) emit(metric, [column.name], value);
    };
    if (numeric(column.role) && wanted.has('quantiles')) {
      add('quantiles', preciseQuantiles(counts, options.quantiles ?? [0.05, 0.25, 0.5, 0.75, 0.95], /^(DECIMAL|NUMERIC)/i.test(column.type)));
    }
    const dates = column.role === 'date' ? dateStatistics(counts, total, wanted, options, add) : undefined;
    if (wanted.has('chi_squared_statistic') || wanted.has('chi_squared_p_value')) {
      const frequencies = dates ? histogram(dates, options, true).counts : [...counts.values()];
      const count = frequencies.reduce((sum, n) => sum + Number(n), 0);
      const expected = count / frequencies.length;
      const statistic = count ? frequencies.reduce((sum, n) => sum + (Number(n) - expected) ** 2 / expected, 0) : 0;
      add('chi_squared_statistic', number(statistic));
      if (wanted.has('chi_squared_p_value')) {
        if (count) chi.push({ column: column.name, statistic, dof: frequencies.length - 1 });
        else add('chi_squared_p_value', number(0));
      }
    }
    if (['categorical', 'text', 'url', 'path', 'file', 'image'].includes(column.role)) await textStatistics(counts, wanted, options, add);
    if (column.role === 'url') urlStatistics(counts, wanted, add);
    if (['path', 'file', 'image'].includes(column.role) && [...wanted].some((name) => name.startsWith('path_'))) pathStatistics(counts, wanted, add);
    if (column.role === 'file' || column.role === 'image') await resources(counts, wanted, options, add);
  }
  if (chi.length) {
    const { igamc } = await import('./probability.js');
    for (const { column, statistic, dof } of chi) emit('chi_squared_p_value', [column], number(dof === 0 ? NaN : igamc(dof / 2, statistic / 2)));
  }

  const ordered = metricFamilies.ordered.some((metric) => selected.has(metric));
  const time = options.timeIndex && timeMetrics.some((metric) => selected.has(metric));
  const needsOrder = Boolean(time || (ordered && (options.orderBy?.length || options.timeIndex) && columns.some(({ role }) => numeric(role))));
  const memory = columns.length > 0 && memoryMetrics.some((metric) => selected.has(metric));
  const candidates = metricFamilies.pair.filter((metric) => metric !== 'pearson_r' && selected.has(metric));
  const pairColumns = new Set<string>();
  const pairs: string[] = [];
  if (candidates.length && columns.length > 1) {
    const { pairEligible } = await import('./correlations.js');
    for (const metric of candidates) {
      const eligible = columns.filter(({ role }) => pairEligible(metric, role));
      if (eligible.length < 2) continue;
      pairs.push(metric);
      for (const { name } of eligible) pairColumns.add(name);
    }
  }
  const projected = memory ? columns : columns.filter(({ name, role }) => pairColumns.has(name) || (needsOrder && (name === options.timeIndex || numeric(role))));
  if (!projected.length) return results;
  const order = needsOrder ? (options.orderBy?.length ? options.orderBy : [options.timeIndex!]) : [];
  const select = projected.map((column, i) => `${expression(column)} AS c${i}`).join(', ');
  const rows = await read(`SELECT ${select} FROM ${source}${order.length ? ` ORDER BY ${order.map(identifier).join(', ')}` : ''}`);
  const series: Series[] = projected.map((column, i) => ({ ...column, values: rows.map((row) => row[`c${i}`]) }));
  if (pairs.length) {
    const { correlations } = await import('./correlations.js');
    correlations(series.filter(({ name }) => pairColumns.has(name)), pairs, emit);
  }
  if (memory) {
    let bytes = 132n;
    for (const column of series) {
      const columnBytes = bytesPerValue(column, options.memoryDeep ?? false);
      bytes += columnBytes;
      emit('column_memory_bytes', [column.name], integer(columnBytes + 132n));
    }
    emit('table_memory_bytes', [], integer(bytes));
    emit('mean_row_memory_bytes', [], number(rows.length ? Number(bytes) / rows.length : 0));
  }
  if (needsOrder) {
    const { orderedStatistics } = await import('./time-series.js');
    const wanted = new Set([...metricFamilies.ordered, ...(time ? timeMetrics : [])].filter((metric) => selected.has(metric)));
    orderedStatistics(series, wanted, options, emit);
  }
  return results;
}
