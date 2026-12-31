import { ndtr } from './probability.js';
import * as metricIds from './dictionary.js';
import type { MetricValue } from '../types.js';
import { number, undefinedValue } from './values.js';

export interface Series {
  name: string;
  type: string;
  role: string;
  values: unknown[];
}

type Emit = (metric: string, columns: string[], value: MetricValue) => void;
export const numericRole = (role: string) => role === 'numeric' || role === 'timeseries';
const categoricalRole = (role: string) => role === 'categorical' || role === 'boolean';
export function pairEligible(metric: string, role: string) {
  if (metric === metricIds.PHI_K) return role !== 'unknown';
  if (metric === metricIds.SPEARMAN_RHO || metric === metricIds.KENDALL_TAU) return numericRole(role);
  return categoricalRole(role) || (metric === metricIds.AUTO_CORRELATION && numericRole(role));
}

// Sort each column once. Group zero denotes a missing value. We can reuse the
// order of the groups across pairs, but their sizes depend on the other column.
function rankGroups(values: readonly (number | null)[]) {
  const sorted: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] !== null) sorted.push(i);
  sorted.sort((a, b) => values[a]! - values[b]!);
  const ids = new Uint32Array(values.length);
  let count = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (i === 0 || values[sorted[i]] !== values[sorted[i - 1]]) count++;
    ids[sorted[i]] = count;
  }
  return { ids, count };
}

function averageRanks(counts: Float64Array) {
  let start = 0;
  for (let i = 1; i < counts.length; i++) {
    const end = start + counts[i];
    counts[i] = (start + end + 1) / 2;
    start = end;
  }
}

type RankGroups = ReturnType<typeof rankGroups>;

function spearman(a: RankGroups, b: RankGroups) {
  const rx = new Float64Array(a.count + 1), ry = new Float64Array(b.count + 1);
  let n = 0;
  for (let i = 0; i < a.ids.length; i++) {
    const x = a.ids[i], y = b.ids[i];
    if (!x || !y) continue;
    rx[x]++;
    ry[y]++;
    n++;
  }
  averageRanks(rx);
  averageRanks(ry);
  const mid = (n + 1) / 2;
  let covariance = 0, xx = 0, yy = 0;
  for (let i = 0; i < a.ids.length; i++) {
    if (!a.ids[i] || !b.ids[i]) continue;
    const x = rx[a.ids[i]] - mid, y = ry[b.ids[i]] - mid;
    covariance += x * y;
    xx += x * x;
    yy += y * y;
  }
  return covariance / Math.sqrt(xx * yy);
}

const choose2 = (n: number) => n * (n - 1) / 2;
function kendall(a: readonly number[], b: readonly number[]) {
  const columns = [...new Set(b)].sort((x, y) => x - y);
  const indices = new Map(columns.map((value, index) => [value, index + 1]));
  const pairs = a.map((x, index) => ({ x, y: indices.get(b[index])! })).sort((p, q) => p.x - q.x || p.y - q.y);
  const tree = new Float64Array(columns.length + 1);
  const yCounts = new Float64Array(columns.length + 1);
  let tiedX = 0, tiedBoth = 0, discordant = 0;
  for (let start = 0; start < pairs.length;) {
    let end = start;
    // Compare rows only with earlier x groups, then add this x group to the tree.
    while (end < pairs.length && pairs[end].x === pairs[start].x) {
      const index = pairs[end].y;
      let lessOrEqual = 0;
      for (let i = index; i > 0; i -= i & -i) lessOrEqual += tree[i];
      discordant += start - lessOrEqual;
      yCounts[index]++;
      end++;
    }
    tiedX += choose2(end - start);
    let same = 0;
    for (let i = start; i < end; i++) {
      const index = pairs[i].y;
      same++;
      if (i + 1 === end || pairs[i + 1].y !== index) {
        tiedBoth += choose2(same);
        same = 0;
      }
      for (let j = index; j < tree.length; j += j & -j) tree[j]++;
    }
    start = end;
  }
  const total = choose2(pairs.length);
  const tiedY = yCounts.reduce((sum, count) => sum + choose2(count), 0);
  return (total - tiedX - tiedY + tiedBoth - 2 * discordant) / Math.sqrt((total - tiedX) * (total - tiedY));
}

function contingency(x: readonly unknown[], y: readonly unknown[]) {
  const rows = new Map<unknown, Map<unknown, number>>();
  const columns = new Map<unknown, number>();
  let n = 0;
  for (let i = 0; i < x.length; i++) {
    if (x[i] == null || y[i] == null) continue;
    if (!rows.has(x[i])) rows.set(x[i], new Map());
    const row = rows.get(x[i])!;
    row.set(y[i], (row.get(y[i]) ?? 0) + 1);
    columns.set(y[i], (columns.get(y[i]) ?? 0) + 1);
    n++;
  }
  const r = rows.size, c = columns.size;
  let chi = 0;
  for (const row of rows.values()) {
    const total = [...row.values()].reduce((sum, count) => sum + count, 0);
    for (const [key, count] of columns) {
      const expected = total * count / n;
      const distance = Math.abs((row.get(key) ?? 0) - expected);
      chi += (r === 2 && c === 2 ? Math.max(0, distance - 0.5) : distance) ** 2 / expected;
    }
  }
  return { n, r, c, chi };
}

function cramers(x: readonly unknown[], y: readonly unknown[]) {
  const { n, r, c, chi } = contingency(x, y);
  if (n <= 1) return undefinedValue;
  const corrected = Math.max(0, chi / n - (c - 1) * (r - 1) / (n - 1));
  const denominator = Math.min(c - 1 - (c - 1) ** 2 / (n - 1), r - 1 - (r - 1) ** 2 / (n - 1));
  return number(denominator ? Math.sqrt(corrected / denominator) : 1);
}

function equalWidthBins(values: (number | null)[], phi: boolean) {
  let min = Infinity, max = -Infinity;
  for (const value of values) {
    if (value == null) continue;
    min = Math.min(min, value); max = Math.max(max, value);
  }
  if (!(min < max)) return values.map((value) => value === null ? null : 0);
  const left = phi ? min - Math.max(1e-14 * Math.abs(min), 2.2250738585072014e-308) : min;
  const width = (max - left) / 10;
  const edges = Array.from({ length: 9 }, (_, i) => left + (i + 1) * width);
  return values.map((value) => {
    if (value === null) return null;
    const index = edges.findIndex((edge) => value <= edge);
    return index === -1 ? 9 : index;
  });
}

// Positive nodes and weights of the 16-point Gauss-Legendre rule.
const nodes = [0.0950125098376374, 0.281603550779259, 0.458016777657227, 0.617876244402644,
  0.755404408355003, 0.865631202387832, 0.944575023073233, 0.98940093499165];
const weights = [0.189450610455069, 0.182603415044924, 0.169156519395003, 0.149595988816577,
  0.124628971255534, 0.095158511682493, 0.062253523938648, 0.027152459411754];

function phiCalibration(rows: number, columns: number) {
  const grid = (count: number) => Array.from({ length: count + 1 }, (_, i) => -5 + 10 * i / count);
  const x = grid(rows), y = grid(columns);
  const xCdf = x.map(ndtr), yCdf = y.map(ndtr);
  const width = columns + 1;
  const baseline = new Float64Array(rows * columns);
  let limit = 0;
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const independent = (xCdf[i + 1] - xCdf[i]) * (yCdf[j + 1] - yCdf[j]);
    const perfect = Math.max(0, Math.min(xCdf[i + 1], yCdf[j + 1]) - Math.max(xCdf[i], yCdf[j]));
    baseline[i * columns + j] = independent;
    limit += (perfect - independent) ** 2 / independent;
  }
  const evaluations = new Map<number, number>();
  return (rho: number) => {
    const previous = evaluations.get(rho);
    if (previous !== undefined) return previous;
    // Integrate the derivative of the bivariate normal CDF in theta = asin(rho).
    // Adjacent CDF differences give each cell's departure from independence.
    const half = Math.asin(rho) / 2;
    const quadrature = nodes.flatMap((node, i) => [-node, node].map((signed) => {
      const theta = half * (1 + signed);
      return { sin: Math.sin(theta), factor: 0.5 / Math.cos(theta) ** 2, weight: weights[i] * half / (2 * Math.PI) };
    }));
    const cumulative = new Float64Array((rows + 1) * width);
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) {
      const a = x[i], b = y[j];
      cumulative[i * width + j] = quadrature.reduce((sum, { sin, factor, weight }) =>
        sum + weight * Math.exp(-((a - b) ** 2 + 2 * (1 - sin) * a * b) * factor), 0);
    }
    let chi = 0;
    for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
      const k = i * width + j;
      const delta = cumulative[k + width + 1] - cumulative[k + width] - cumulative[k + 1] + cumulative[k];
      chi += delta ** 2 / baseline[i * columns + j];
    }
    const ratio = chi / limit;
    // Reuse evaluations for repeated table shapes within a profile and bound retained values.
    if (evaluations.size < 256) evaluations.set(rho, ratio);
    return ratio;
  };
}

export function correlations(series: readonly Series[], metrics: readonly string[], emit: Emit) {
  const names = new Set(metrics);
  const numeric = new Map(series.filter(({ role }) => numericRole(role)).map(({ name, values }) =>
    [name, values.map((raw) => raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null)] as const));
  const distinct = new Map(series.map(({ name, values }) =>
    [name, new Set((numeric.get(name) ?? values).filter((value) => value != null)).size] as const));
  const category = (column: Series) => categoricalRole(column.role) && distinct.get(column.name)! > 1 && distinct.get(column.name)! <= 100;
  const phi = (column: Series) => column.role !== 'unknown' && distinct.get(column.name)! > 1 && (numeric.has(column.name) || distinct.get(column.name)! <= 100);
  const autoBins = new Map<string, (number | null)[]>(), phiBins = new Map<string, (number | null)[]>();
  const calibrations = new Map<string, ReturnType<typeof phiCalibration>>();
  const bin = (column: Series, usePhi: boolean) => {
    const values = numeric.get(column.name);
    if (!values) return column.values;
    const cache = usePhi ? phiBins : autoBins;
    if (!cache.has(column.name)) cache.set(column.name, equalWidthBins(values, usePhi));
    return cache.get(column.name)!;
  };
  const phiK = (a: Series, b: Series) => {
    const { n, r, c, chi } = contingency(bin(a, true), bin(b, true));
    if (r <= 1 || c <= 1) return number(NaN);
    const pedestal = (r - 1) * (c - 1), max = n * Math.min(r - 1, c - 1);
    if (chi <= pedestal) return number(0);
    if (chi >= max - 32 * Number.EPSILON * max) return number(1);
    const key = `${Math.min(r, c)}:${Math.max(r, c)}`;
    if (!calibrations.has(key)) calibrations.set(key, phiCalibration(r, c));
    const calibration = calibrations.get(key)!;
    const target = (chi - pedestal) / (max - pedestal);
    let left = 0, right = 1;
    while (right - left > 1e-6) {
      const mid = (left + right) / 2;
      if (calibration(mid) < target) left = mid;
      else right = mid;
    }
    return number((left + right) / 2);
  };
  const ranks = new Map<string, RankGroups>();
  const groups = (name: string) => {
    if (!ranks.has(name)) ranks.set(name, rankGroups(numeric.get(name)!));
    return ranks.get(name)!;
  };
  for (let i = 0; i < series.length; i++) for (let j = i + 1; j < series.length; j++) {
    const a = series[i], b = series[j], pair = [a.name, b.name];
    const av = numeric.get(a.name), bv = numeric.get(b.name);
    const auto = names.has(metricIds.AUTO_CORRELATION) && (av ? distinct.get(a.name)! > 1 : category(a)) && (bv ? distinct.get(b.name)! > 1 : category(b));
    if (av && bv && (names.has(metricIds.SPEARMAN_RHO) || names.has(metricIds.KENDALL_TAU) || auto)) {
      if (names.has(metricIds.SPEARMAN_RHO) || auto) {
        const value = number(spearman(groups(a.name), groups(b.name)));
        if (names.has(metricIds.SPEARMAN_RHO)) emit(metricIds.SPEARMAN_RHO, pair, value);
        if (auto) emit(metricIds.AUTO_CORRELATION, pair, value);
      }
      if (names.has(metricIds.KENDALL_TAU)) {
        const x: number[] = [], y: number[] = [];
        for (let k = 0; k < av.length; k++) {
          const first = av[k], second = bv[k];
          if (first !== null && second !== null) { x.push(first); y.push(second); }
        }
        emit(metricIds.KENDALL_TAU, pair, number(kendall(x, y)));
      }
    } else if (auto) {
      emit(metricIds.AUTO_CORRELATION, av || !bv ? pair : [...pair].reverse(), cramers(bin(a, false), bin(b, false)));
    }
    if (names.has(metricIds.CRAMERS_V) && category(a) && category(b)) emit(metricIds.CRAMERS_V, pair, cramers(a.values, b.values));
    if (names.has(metricIds.PHI_K) && phi(a) && phi(b)) emit(metricIds.PHI_K, pair, phiK(a, b));
  }
}
