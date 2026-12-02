import { Decimal } from 'decimal.js';
import { scalar, type MetricValue } from '../types.js';

export const integer = (value: bigint | string | number) => scalar('integer', value);
export const number = (value: number | null) => scalar('number', value);
export const string = (value: string) => scalar('string', value);
export const boolean = (value: boolean | null) => scalar('boolean', value);
export const list = (value: MetricValue[]): MetricValue => ({ type: 'list', value });
export const object = (value: Record<string, MetricValue>): MetricValue => ({ type: 'object', value });
export const undefinedValue: MetricValue = { type: 'null', value: null };

export function addCount<T>(counts: Map<T, bigint>, value: T, count: bigint) {
  counts.set(value, (counts.get(value) ?? 0n) + count);
}

export function compare(a: string | number | bigint, b: typeof a) {
  if (typeof a === 'string' && typeof b === 'string') return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return a < b ? -1 : a > b ? 1 : 0;
}

export function frequencies<T>(counts: ReadonlyMap<T, bigint>, encode: (value: T) => MetricValue,
  order: (a: T, b: T) => number, byValue = false): MetricValue {
  const entries = [...counts].sort(([a, countA], [b, countB]) =>
    (byValue ? 0 : compare(countB, countA)) || order(a, b)
  );
  return list(entries.map(([value, count]) => object({ value: encode(value), count: integer(count) })));
}

export function preciseQuantiles(counts: ReadonlyMap<string, bigint>, points: readonly number[], decimal: boolean) {
  let precision = 64;
  for (const raw of counts.keys()) precision = Math.max(precision, raw.length + 32);
  const Exact = Decimal.clone({ precision });
  const bins = [...counts].map(([raw, count]) => ({ raw, value: new Exact(raw), count })).sort((a, b) => a.value.cmp(b.value));
  let total = 0n;
  const cumulative = bins.map(({ count }) => total += count);
  function at(index: bigint) {
    let lo = 0, hi = bins.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cumulative[mid] <= index) lo = mid + 1;
      else hi = mid;
    }
    return bins[lo];
  }
  return object(Object.fromEntries(points.map((point) => {
    if (total === 0n) return [String(point), undefinedValue];
    // Match binary64 ranks where the population count is representable, then interpolate exact endpoints.
    const position = total <= BigInt(Number.MAX_SAFE_INTEGER) ? (Number(total) - 1) * point : undefined;
    const rank = position === undefined ? new Exact((total - 1n).toString()).mul(point) : new Exact(Math.floor(position));
    const index = BigInt(rank.floor().toFixed(0));
    const fraction = position === undefined ? rank.minus(rank.floor()) : new Exact(position - Math.floor(position));
    const a = at(index), b = fraction.isZero() ? a : at(index + 1n);
    const exact = decimal || a.value.abs().gt(2 ** 53) || b.value.abs().gt(2 ** 53);
    if (!exact) return [String(point), number(a.value.toNumber() + (b.value.toNumber() - a.value.toNumber()) * fraction.toNumber())];
    if (!decimal && fraction.isZero()) return [String(point), integer(a.raw)];
    const scale = Math.max(a.raw.split('.')[1]?.length ?? 0, b.raw.split('.')[1]?.length ?? 0) + Math.max(1, fraction.decimalPlaces());
    return [String(point), scalar('decimal', a.value.plus(b.value.minus(a.value).mul(fraction)).toFixed(scale))];
  })));
}

export interface HistogramOptions { bins?: number; maxBins?: number; density?: boolean }
export interface Histogram { counts: bigint[]; edges: number[] }

export function histogram(counts: ReadonlyMap<number, bigint>, options: HistogramOptions, auto = false): Histogram {
  const sorted = [...counts].filter(([value]) => Number.isFinite(value)).sort(([a], [b]) => a - b);
  if (!sorted.length) return { counts: [], edges: [] };
  const first = sorted[0][0], last = sorted.at(-1)![0];
  if (first === last) {
    const epsilon = first ? Math.abs(first) * 0.1 : 0.5;
    return { counts: [sorted[0][1]], edges: [first - epsilon, last + epsilon] };
  }
  const span = last - first;
  const maximum = options.maxBins ?? 250;
  let bins = Math.min(options.bins ?? 50, sorted.length, maximum);
  if (auto || bins === 0) {
    const size = sorted.reduce((sum, [, count]) => sum + Number(count), 0);
    const weighted = (p: number) => {
      const rank = (size - 1) * p;
      const at = (index: number) => {
        for (const [value, count] of sorted) {
          index -= Number(count);
          if (index < 0) return value;
        }
        return last;
      };
      const low = at(Math.floor(rank)), high = at(Math.ceil(rank));
      return low + (high - low) * (rank % 1);
    };
    const fd = 2 * (weighted(.75) - weighted(.25)) / Math.cbrt(size);
    const sturges = span / (Math.log2(size) + 1);
    bins = Math.max(1, Math.ceil(span / (fd > 0 ? Math.min(fd, sturges) : sturges)));
    if (!auto) bins = Math.min(bins, maximum);
  }
  if (!Number.isSafeInteger(bins) || bins > 100000) throw new Error('Automatic histogram exceeds 100000 bins');
  const edges = [...new Set(Array.from({ length: bins + 1 }, (_, i) => i === bins ? last : first + i * (span / bins)))];
  const frequencies = Array<bigint>(edges.length - 1).fill(0n);
  let index = 0;
  for (const [value, count] of sorted) {
    while (index < frequencies.length - 1 && value >= edges[index + 1]) index++;
    frequencies[index] += count;
  }
  return { counts: frequencies, edges };
}

export function histogramValue({ counts, edges }: Histogram, density = false, formatEdge: (value: number) => MetricValue = number): MetricValue {
  const total = density ? Number(counts.reduce((sum, count) => sum + count, 0n)) : 0;
  return object({
    counts: list(counts.map((count, i) => density ? number(Number(count) / (total * (edges[i + 1] - edges[i]))) : integer(count))),
    edges: list(edges.map(formatEdge)),
  });
}
