import { ndtr, ndtri } from './probability.js';
import FFT from 'fft.js';
import { inverse, Matrix, QrDecomposition, SingularValueDecomposition } from 'ml-matrix';
import { Decimal } from 'decimal.js';
import { isDecimalType, isFloatingPointType, temporalKind } from '../duckdb.js';
import * as metricIds from './dictionary.js';
import { scalar, type MetricValue } from '../types.js';
import { numericRole, type Series } from './correlations.js';
import { parseDate, timestamp } from './dates.js';
import { boolean, integer, list, number, object } from './values.js';

interface TimeOptions {
  timeIndex?: string;
  lags?: number;
  significance?: number;
  maxlag?: number;
  autolag?: 'AIC' | 'BIC' | 't-stat' | null;
}

type Emit = (metric: string, columns: string[], value: MetricValue) => void;
const fftSize = (bins: number) => 2 ** Math.max(1, Math.ceil(Math.log2(bins)));
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function spectrumPower(values: readonly number[]) {
  const n = values.length, size = fftSize(n);
  if (size === n) {
    const fft = new FFT(size), spectrum = new Float64Array(2 * size);
    fft.realTransform(spectrum, values);
    return Array.from({ length: Math.ceil(n / 2) }, (_, i) => spectrum[2 * i] ** 2 + spectrum[2 * i + 1] ** 2);
  }
  // Bluestein's chirp convolution computes the DFT at the original sample length.
  const length = fftSize(2 * n - 1), fft = new FFT(length);
  const input = new Float64Array(2 * length), chirp = new Float64Array(2 * length);
  for (let i = 0; i < n; i++) {
    const angle = Math.PI * (i * i % (2 * n)) / n;
    const real = Math.cos(angle), imaginary = Math.sin(angle);
    input[2 * i] = values[i] * real;
    input[2 * i + 1] = -values[i] * imaginary;
    chirp[2 * i] = real;
    chirp[2 * i + 1] = imaginary;
    if (i) {
      chirp[2 * (length - i)] = real;
      chirp[2 * (length - i) + 1] = imaginary;
    }
  }
  const a = new Float64Array(2 * length), b = new Float64Array(2 * length);
  fft.transform(a, input);
  fft.transform(b, chirp);
  for (let i = 0; i < a.length; i += 2) {
    const re = a[i] * b[i] - a[i + 1] * b[i + 1];
    a[i + 1] = a[i] * b[i + 1] + a[i + 1] * b[i];
    a[i] = re;
  }
  fft.inverseTransform(input, a);
  return Array.from({ length: Math.ceil(n / 2) }, (_, i) => input[2 * i] ** 2 + input[2 * i + 1] ** 2);
}

function seasonalPeriods(values: readonly number[]) {
  if (values.length < 3 || values.some((value) => !Number.isFinite(value))) return [];
  const amplitudes = spectrumPower(values).slice(1).map((power) => 10 * Math.log10(power));
  const positive = amplitudes.filter((value) => value > 0).sort((a, b) => a - b);
  const count = positive.length;
  const median = (positive[Math.floor((count - 1) / 2)] + positive[Math.floor(count / 2)]) / 2;
  const upper = positive.filter((value) => value > median);
  const average = mean(upper);
  const threshold = median + mean(upper.map((value) => Math.abs(value - average))) * 6;
  const peaks: number[] = [];
  for (let i = 1; i < amplitudes.length - 1; i++) {
    if (!(amplitudes[i] > threshold && amplitudes[i] - Math.max(amplitudes[i - 1], amplitudes[i + 1]) >= 0.1)) continue;
    const frequency = i + 1;
    if (peaks.every((other) => frequency / other % 1 >= 0.01 && frequency / other % 1 <= 0.99)) peaks.push(frequency);
  }
  return peaks.map((frequency) => values.length / frequency);
}

function autocorrelations(values: readonly number[], lags: number) {
  const average = mean(values), size = fftSize(2 * values.length - 1);
  const fft = new FFT(size), data = new Float64Array(size);
  values.forEach((value, i) => data[i] = value - average);
  const spectrum = new Float64Array(2 * size), autocovariance = new Float64Array(2 * size);
  fft.realTransform(spectrum, data);
  fft.completeSpectrum(spectrum);
  for (let i = 0; i < spectrum.length; i += 2) {
    spectrum[i] = spectrum[i] ** 2 + spectrum[i + 1] ** 2;
    spectrum[i + 1] = 0;
  }
  fft.inverseTransform(autocovariance, spectrum);
  return Array.from({ length: lags + 1 }, (_, index) => autocovariance[2 * index] / autocovariance[0]);
}

function partialAutocorrelations(acf: readonly number[]) {
  const values = [1];
  let coefficients: number[] = [], variance = 1;
  for (let lag = 1; lag < acf.length; lag++) {
    let covariance = acf[lag];
    for (let k = 1; k < lag; k++) covariance -= coefficients[k - 1] * acf[lag - k];
    const reflection = covariance / variance;
    coefficients = coefficients.map((coefficient, i) => coefficient - reflection * coefficients[lag - 2 - i]);
    coefficients.push(reflection);
    variance *= 1 - reflection ** 2;
    values.push(reflection);
  }
  return values;
}

function lagStatistics(values: readonly number[], acf: readonly number[], options: TimeOptions, partial: boolean): MetricValue {
  if (!values.length) return number(null);
  const lags = acf.length - 1;
  const constant = Number.isFinite(values[0]) && values.every((value) => value === values[0]);
  const coefficients = partial
    ? constant ? [1, ...Array<number>(lags).fill(0)] : partialAutocorrelations(acf)
    : acf;
  const scale = -ndtri((options.significance ?? 0.05) / 2) / Math.sqrt(values.length);
  let bartlett = 1;
  return list(coefficients.map((coefficient, lag) => {
    const width = lag === 0 ? 0 : scale * (partial ? 1 : Math.sqrt(bartlett));
    bartlett += lag > 0 ? 2 * coefficient ** 2 : 0;
    return object({ lag: integer(lag), coefficient: number(coefficient),
      confidence_interval: list([number(coefficient - width), number(coefficient + width)]) });
  }));
}

function fitAdf(values: readonly number[], differences: readonly number[], lag: number, start: number, term: number | undefined) {
  const count = differences.length - start, predictors = lag + 2;
  const design = new Matrix(count, predictors);
  const target = Matrix.columnVector(differences.slice(start));
  for (let i = 0; i < count; i++) {
    const t = i + start;
    design.set(i, 0, 1);
    design.set(i, 1, values[t]);
    for (let j = 1; j <= lag; j++) design.set(i, j + 1, differences[t - j]);
  }
  const qr = new QrDecomposition(design);
  const upper = qr.upperTriangularMatrix;
  const diagonal = upper.diagonal().map(Math.abs);
  let pinv: Matrix | undefined, rank = predictors;
  if (!qr.isFullRank() || Math.min(...diagonal) <= Math.max(...diagonal) * 1e-12) {
    const svd = new SingularValueDecomposition(design, { autoTranspose: true });
    const limit = svd.diagonal[0] * 1e-15;
    const reciprocal = svd.diagonal.map((value) => value > limit ? 1 / value : 0);
    rank = reciprocal.filter(Boolean).length;
    pinv = svd.rightSingularVectors.mmul(Matrix.diag(reciprocal)).mmul(svd.leftSingularVectors.transpose());
  }
  const parameters = pinv ? pinv.mmul(target) : qr.solve(target);
  const residuals = design.mmul(parameters).sub(target).getColumn(0);
  const rss = residuals.reduce((sum, value) => sum + value ** 2, 0);
  let statistic = NaN;
  if (term !== undefined) {
    const row = (pinv ?? inverse(upper)).getRow(term);
    const variance = row.reduce((sum, value) => sum + value ** 2, 0) * rss / (count - rank);
    statistic = parameters.get(term, 0) / Math.sqrt(variance);
  }
  return { rss, statistic, count, rank };
}

function adfProbability(values: readonly number[], options: TimeOptions) {
  const allowed = Math.floor(values.length / 2) - 2;
  const maxlag = options.maxlag ?? Math.min(allowed, Math.ceil(12 * (values.length / 100) ** 0.25));
  if (maxlag < 0 || maxlag > allowed || !values.some((value) => value !== values[0]) || values.some((value) => !Number.isFinite(value))) return null;
  const differences = values.slice(1).map((value, i) => value - values[i]);
  let lag = maxlag;
  const autolag = options.autolag === undefined ? 'AIC' : options.autolag;
  if (autolag === 't-stat') {
    while (lag > 0) {
      const { statistic } = fitAdf(values, differences, lag, maxlag, lag + 1);
      if (Math.abs(statistic) >= 1.6448536269514722) break;
      lag--;
    }
  } else if (autolag) {
    let best = Infinity;
    for (let candidate = 0; candidate <= maxlag; candidate++) {
      const { rss, count, rank } = fitAdf(values, differences, candidate, maxlag, undefined);
      const score = count * Math.log(rss / count) + (autolag === 'AIC' ? 2 : Math.log(count)) * rank;
      if (score < best) { best = score; lag = candidate; }
    }
  }
  const { rss, statistic } = fitAdf(values, differences, lag, lag, 1);
  const energy = differences.reduce((sum, value) => sum + value ** 2, 0);
  if (Number.isNaN(statistic) || rss <= 64 * Number.EPSILON ** 2 * energy) return null;
  if (statistic < -18.83) return 0;
  if (statistic > 2.74) return 1;
  // MacKinnon's response-surface coefficients for a constant and one unit-root series.
  const coefficients = statistic <= -1.61 ? [2.1659, 1.4412, 0.038269] : [1.7339, 0.93202, -0.12745, -0.010368];
  return ndtr(coefficients.reduceRight((sum, coefficient) => sum * statistic + coefficient, 0));
}

type IndexValue = number | bigint;
type IndexFormat = (value: IndexValue) => MetricValue;
type DurationFormat = (value: IndexValue | null) => MetricValue;
type EmitValue = (metric: string, value: MetricValue) => void;

function indexDifference(a: IndexValue, b: IndexValue): IndexValue {
  return typeof a === 'bigint' && typeof b === 'bigint' ? a - b : Number(a) - Number(b);
}

function timeIndexStatistics(index: readonly IndexValue[], seriesCount: number, asIndex: IndexFormat,
  duration: DurationFormat, emit: EmitValue) {
  let low = index[0]!, high = index[0]!, step = 0;
  for (let i = 0; i < index.length; i++) {
    const value = index[i]!;
    if (value < low) low = value;
    if (value > high) high = value;
    if (i) step += Math.abs(Number(indexDifference(value, index[i - 1]!)));
  }
  emit(metricIds.TIME_SERIES_COUNT, integer(seriesCount));
  emit(metricIds.TIME_INDEX_OBSERVATION_COUNT, integer(index.length));
  emit(metricIds.TIME_INDEX_START, index.length ? asIndex(low) : number(null));
  emit(metricIds.TIME_INDEX_END, index.length ? asIndex(high) : number(null));
  emit(metricIds.MEAN_TIME_INDEX_STEP, duration(index.length > 1 ? step / (index.length - 1) : null));
}

function monotonicityStatistics(present: readonly unknown[], emit: EmitValue) {
  let up = true, down = true, tied = false;
  for (let i = 1; i < present.length; i++) {
    const a = present[i - 1], b = present[i];
    const order = typeof a === 'string' && typeof b === 'string' ? new Decimal(a).cmp(b) : Number(a) < Number(b) ? -1 : Number(a) > Number(b) ? 1 : 0;
    up &&= order <= 0;
    down &&= order >= 0;
    tied ||= order === 0;
  }
  emit(metricIds.IS_NONDECREASING, boolean(up));
  emit(metricIds.IS_NONINCREASING, boolean(down));
  emit(metricIds.IS_STRICTLY_INCREASING, boolean(up && !tied));
  emit(metricIds.IS_STRICTLY_DECREASING, boolean(down && !tied));
}

function gapStatistics(times: readonly IndexValue[], asIndex: IndexFormat, duration: DurationFormat,
  zero: MetricValue, emit: EmitValue) {
  const steps = times.slice(1).map((time, i) => indexDifference(time, times[i]));
  const positive = steps.filter((step) => step > 0);
  const threshold = 2 * mean(positive.map(Number));
  const gaps = steps.flatMap((step, i) => Number(step) > threshold ? [{ step, endpoints: list([asIndex(times[i]), asIndex(times[i + 1])]) }] : []);
  const lengths = gaps.map(({ step }) => Number(step));
  const average = lengths.length ? mean(lengths) : 0;
  const variance = lengths.length > 1 ? lengths.reduce((sum, length) => sum + (length - average) ** 2, 0) / (lengths.length - 1) : 0;
  let low = gaps[0]?.step ?? 0, high = low;
  for (const { step } of gaps) {
    if (step < low) low = step;
    if (step > high) high = step;
  }
  emit(metricIds.GAP_COUNT, integer(gaps.length));
  emit(metricIds.GAP_ENDPOINTS, list(gaps.map(({ endpoints }) => endpoints)));
  emit(metricIds.MIN_GAP, gaps.length ? duration(low) : zero);
  emit(metricIds.MAX_GAP, gaps.length ? duration(high) : zero);
  emit(metricIds.MEAN_GAP, gaps.length ? duration(average) : zero);
  emit(metricIds.STDDEV_GAP_SAMP, gaps.length > 1 ? duration(Math.sqrt(variance)) : zero);
}

export function orderedStatistics(series: readonly Series[], wanted: ReadonlySet<string>, options: TimeOptions, emit: Emit, sortParsedIndex: boolean) {
  const indexColumn = series.find(({ name }) => name === options.timeIndex);
  const temporal = indexColumn?.role === 'date';
  const index = indexColumn?.values.map((raw) => {
    const value = temporal ? parseDate(raw) : raw == null ? null
      : /^-?\d+$/.test(String(raw)) && !isFloatingPointType(indexColumn.type) && !isDecimalType(indexColumn.type)
        ? BigInt(String(raw)) : Number(raw);
    if (value == null || Number.isNaN(value)) throw new Error('timeIndex must not contain missing values');
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('timeIndex must not contain infinite values');
    return value;
  }) ?? [];
  const order = sortParsedIndex
    ? index.map((_, i) => i).sort((a, b) => index[a] < index[b] ? -1 : index[a] > index[b] ? 1 : 0)
    : undefined;
  const usable = series.filter(({ name, role }) => name !== options.timeIndex && numericRole(role));
  const timeSeries = usable.filter(({ role }) => role === 'timeseries');
  const selected = new Set(timeSeries.length ? timeSeries : usable);
  const asIndex = (value: number | bigint): MetricValue => temporal ? timestamp(BigInt(value), temporalKind(indexColumn!.type) === 'timestamptz' ? 'timestamptz' : 'timestamp') : typeof value === 'bigint' ? integer(value) : number(value);
  const duration = (ns: number | bigint | null) => temporal ? scalar('duration', ns === null ? null : typeof ns === 'bigint' ? ns : BigInt(Math.trunc(ns))) : number(ns === null ? null : Number(ns));
  if (indexColumn && Object.keys(metricIds.dictionary.table.timeIndex).some((metric) => wanted.has(metric))) {
    timeIndexStatistics(order ? order.map((i) => index[i]) : index, selected.size, asIndex, duration, (metric, value) => emit(metric, [], value));
  }
  const monotonic = Object.keys(metricIds.dictionary.column.monotonicity).some((metric) => wanted.has(metric));
  const gapsWanted = Object.keys(metricIds.dictionary.column.timeSeriesGaps).some((metric) => wanted.has(metric));
  const stationarityWanted = Object.keys(metricIds.dictionary.column.timeSeriesStationarity).some((metric) => wanted.has(metric));
  const periodsWanted = wanted.has(metricIds.IS_STATIONARY) ||
    Object.keys(metricIds.dictionary.column.timeSeriesSeasonality).some((metric) => wanted.has(metric));
  const acfWanted = wanted.has(metricIds.ACF);
  const pacfWanted = wanted.has(metricIds.PACF);
  const valueStatistics = periodsWanted || stationarityWanted || acfWanted || pacfWanted;
  if (!monotonic && !gapsWanted && !valueStatistics) return;
  const gapZero = temporal ? duration(0n) : integer(0);
  for (const column of usable) {
    const target = [column.name];
    const present: unknown[] = [], times: (number | bigint)[] = [];
    for (let row = 0; row < column.values.length; row++) {
      const i = order?.[row] ?? row;
      const value = column.values[i];
      if (value == null || Number.isNaN(Number(value))) continue;
      present.push(value);
      if (indexColumn && gapsWanted) times.push(index[i]!);
    }
    const add = (metric: string, value: MetricValue) => emit(metric, target, value);
    if (monotonic) monotonicityStatistics(present, add);
    if (!indexColumn || !selected.has(column)) continue;
    if (gapsWanted) gapStatistics(times, asIndex, duration, gapZero, add);
    if (!valueStatistics) continue;
    const values = present.map(Number);
    const periods = periodsWanted ? seasonalPeriods(values) : [];
    if (periodsWanted) {
      emit(metricIds.IS_SEASONAL, target, boolean(periods.length > 0));
      emit(metricIds.SEASONAL_PERIODS, target, list(periods.map(number)));
    }
    if (stationarityWanted) {
      const probability = adfProbability(values, options);
      emit(metricIds.ADF_P_VALUE, target, number(probability));
      emit(metricIds.IS_STATIONARY, target, boolean(probability === null ? null : probability < (options.significance ?? 0.05) && !periods.length));
    }
    if (acfWanted || pacfWanted) {
      const lags = Math.min(options.lags ?? 100, Math.max(0, Math.floor(values.length / 2) - 1));
      const acf = values.length ? autocorrelations(values, lags) : [];
      if (acfWanted) add(metricIds.ACF, lagStatistics(values, acf, options, false));
      if (pacfWanted) add(metricIds.PACF, lagStatistics(values, acf, options, true));
    }
  }
}
