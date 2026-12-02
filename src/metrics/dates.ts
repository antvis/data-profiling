import * as metricIds from './dictionary.js';
import { scalar, type MetricValue } from '../types.js';
import { addCount, histogram, histogramValue, integer, number, undefinedValue, type HistogramOptions } from './values.js';

const nanosecondsPerSecond = 1_000_000_000n;
const nanosecondsPerMillisecond = 1_000_000n;
const maxTimestamp = (1n << 63n) - 1n;

export function parseDate(raw: unknown): bigint | null {
  if (raw == null) return null;
  const value = String(raw).trim();
  if (!value || (/^[+-]?\d+$/.test(value) && !/^\d{4}$/.test(value))) return null;
  // Parse ISO fractions separately so Date's millisecond precision never rounds a timestamp.
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?\s*(Z|[+-]\d\d(?::?\d\d)?|UTC)?)?$/i.exec(value);
  let ticks: bigint;
  if (iso) {
    const [, year, month, day, hours = '00', minutes = '00', seconds = '00', fraction = '', zone = 'Z'] = iso;
    const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
    if (!Number.isFinite(+calendar) || calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}` || Number(hours) > 23) return null;
    const offset = zone.toUpperCase() === 'UTC' ? 'Z' : zone.length === 3 ? `${zone}:00` : zone.toUpperCase();
    const milliseconds = Date.parse(`${year}-${month}-${day}T${hours}:${minutes}:${seconds}${offset}`);
    if (!Number.isFinite(milliseconds)) return null;
    ticks = BigInt(milliseconds) * nanosecondsPerMillisecond + BigInt(fraction.slice(0, 9).padEnd(9, '0'));
  } else {
    // The named-month and slash/date forms accepted by Node are interpreted in UTC unless their own offset is present.
    const hasZone = /(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})$/i.test(value);
    const milliseconds = Date.parse(hasZone ? value : `${value} UTC`);
    if (!Number.isFinite(milliseconds) || !/\d/.test(value)) return null;
    ticks = BigInt(milliseconds) * nanosecondsPerMillisecond;
  }
  return ticks < -maxTimestamp || ticks > maxTimestamp ? null : ticks;
}

export function timestamp(ticks: bigint | null, type: 'timestamp' | 'timestamptz' = 'timestamptz'): MetricValue {
  if (ticks === null) return undefinedValue;
  const fraction = (ticks % nanosecondsPerSecond + nanosecondsPerSecond) % nanosecondsPerSecond;
  const instant = new Date(Number((ticks - fraction) / nanosecondsPerMillisecond)).toISOString().slice(0, -5);
  const fractional = fraction ? `.${fraction.toString().padStart(9, '0').slice(0, fraction % 1_000n ? 9 : 6)}` : '';
  return scalar(type, `${instant}${fractional}${type === 'timestamptz' ? 'Z' : ''}`);
}

export function dateStatistics(counts: ReadonlyMap<string, bigint>, total: bigint, wanted: ReadonlySet<string>,
  options: HistogramOptions, emit: (metric: string, value: MetricValue) => void) {
  let invalid = 0n, distinctInvalid = 0;
  let earliest: bigint | null = null, latest: bigint | null = null;
  const valid = new Map<number, bigint>();
  const needsHistogram = wanted.has(metricIds.DATETIME_HISTOGRAM) ||
    Object.keys(metricIds.dictionary.column.chiSquare).some((metric) => wanted.has(metric));
  for (const [value, count] of counts) {
    const ticks = parseDate(value);
    if (ticks === null) {
      invalid += count;
      distinctInvalid++;
      continue;
    }
    if (earliest === null || ticks < earliest) earliest = ticks;
    if (latest === null || ticks > latest) latest = ticks;
    if (needsHistogram) {
      // Matches timestamp binning at microsecond resolution; bounds retain the original nanoseconds.
      const microseconds = ticks - (ticks % 1000n + 1000n) % 1000n;
      addCount(valid, Number(microseconds / 1000n) / 1e6, count);
    }
  }
  emit(metricIds.INVALID_DATE_DISTINCT_COUNT, integer(distinctInvalid));
  emit(metricIds.INVALID_DATE_COUNT, integer(invalid));
  emit(metricIds.INVALID_DATE_RATE, number(total ? Number(invalid) / Number(total) : 0));
  for (const metric of [metricIds.MIN, metricIds.MIN_TIMESTAMP]) emit(metric, timestamp(earliest));
  for (const metric of [metricIds.MAX, metricIds.MAX_TIMESTAMP]) emit(metric, timestamp(latest));
  emit(metricIds.TIME_SPAN, scalar('duration', latest === null || earliest === null ? null : latest - earliest));
  if (wanted.has(metricIds.DATETIME_HISTOGRAM)) emit(metricIds.DATETIME_HISTOGRAM, histogramValue(histogram(valid, options), options.density,
    (edge) => timestamp(BigInt(Math.round(edge * 1e6)) * 1000n)));
  return valid;
}
