import { posix, win32 } from 'node:path';
import * as metricIds from './dictionary.js';
import type { MetricValue } from '../types.js';
import { addCount, compare, frequencies, histogram, histogramValue, integer, object, string, type HistogramOptions } from './values.js';

type Emit = (metric: string, value: MetricValue) => void;

const unicodeMetrics = [
  ['category', metricIds.UNICODE_CATEGORY_DISTINCT_COUNT, metricIds.UNICODE_CATEGORY_FREQUENCIES, metricIds.UNICODE_CATEGORY_CHARACTER_COUNTS],
  ['block', metricIds.UNICODE_BLOCK_DISTINCT_COUNT, metricIds.UNICODE_BLOCK_FREQUENCIES, metricIds.UNICODE_BLOCK_CHARACTER_COUNTS],
  ['script', metricIds.UNICODE_SCRIPT_DISTINCT_COUNT, metricIds.UNICODE_SCRIPT_FREQUENCIES, metricIds.UNICODE_SCRIPT_CHARACTER_COUNTS],
] as const;

export function textLengthStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, options: HistogramOptions, emit: Emit) {
  const lengthCounts = wanted.has(metricIds.LENGTH_COUNTS);
  const lengthHistogram = wanted.has(metricIds.LENGTH_HISTOGRAM);
  if (!lengthCounts && !lengthHistogram) return;

  const lengths = new Map<number, bigint>();
  for (const [value, count] of counts) addCount(lengths, [...value].length, count);
  if (lengthCounts) emit(metricIds.LENGTH_COUNTS, frequencies(lengths, integer, compare, true));
  if (lengthHistogram) emit(metricIds.LENGTH_HISTOGRAM, histogramValue(histogram(lengths, options), options.density));
}

export async function textStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>,
  options: { stopWords?: readonly string[] }, emit: Emit) {
  if (wanted.has(metricIds.WORD_COUNTS)) {
    const words = new Map<string, bigint>();
    const stop = new Set(options.stopWords?.map((word) => word.toLowerCase()));
    for (const [value, count] of counts) {
      for (const token of value.toLowerCase().match(/[^\p{White_Space}\x1c-\x1f]+/gu) ?? []) {
        const word = token.replace(/^[!-/:-@\[-`{-~]+|[!-/:-@\[-`{-~]+$/g, '');
        if (!stop.has(word)) addCount(words, word, count);
      }
    }
    emit(metricIds.WORD_COUNTS, frequencies(words, string, compare));
  }
  const unicode = unicodeMetrics.filter(([, distinct, frequencies, members]) =>
    wanted.has(distinct) || wanted.has(frequencies) || wanted.has(members),
  );
  if (!unicode.length && ![metricIds.CHARACTER_COUNT, metricIds.DISTINCT_CHARACTER_COUNT, metricIds.CHARACTER_COUNTS]
    .some((metric) => wanted.has(metric))) return;
  const characters = new Map<string, bigint>();
  for (const [value, count] of counts) for (const character of value) addCount(characters, character, count);
  emit(metricIds.CHARACTER_COUNT, integer([...characters.values()].reduce((sum, count) => sum + count, 0n)));
  emit(metricIds.DISTINCT_CHARACTER_COUNT, integer(characters.size));
  if (wanted.has(metricIds.CHARACTER_COUNTS)) emit(metricIds.CHARACTER_COUNTS, frequencies(characters, string, compare));
  if (!unicode.length) return;
  const { unicodeProperties } = await import('./unicode-data.js');
  for (const [family, distinctMetric, frequencyMetric, memberMetric] of unicode) {
    const ranges = unicodeProperties[family];
    const includeMembers = wanted.has(memberMetric);
    const names = new Map<string, bigint>();
    const members = new Map<string, Map<string, bigint>>();
    for (const [character, count] of characters) {
      const point = character.codePointAt(0)!;
      let lo = 0, hi = ranges.length;
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1;
        if (ranges[mid][0] <= point) lo = mid;
        else hi = mid;
      }
      const label = ranges[lo][1];
      addCount(names, label, count);
      if (includeMembers) {
        if (!members.has(label)) members.set(label, new Map());
        members.get(label)!.set(character, count);
      }
    }
    emit(distinctMetric, integer(names.size));
    if (wanted.has(frequencyMetric)) emit(frequencyMetric, frequencies(names, string, compare));
    if (includeMembers) emit(memberMetric, object(Object.fromEntries(
      [...members].map(([key, group]) => [key, frequencies(group, string, compare)]),
    )));
  }
}

const pathPartMetrics = [
  ['stem', metricIds.PATH_STEM_COUNTS, metricIds.PATH_STEM_DISTINCT_COUNT],
  ['suffix', metricIds.PATH_SUFFIX_COUNTS, metricIds.PATH_SUFFIX_DISTINCT_COUNT],
  ['basename', metricIds.PATH_BASENAME_COUNTS, metricIds.PATH_BASENAME_DISTINCT_COUNT],
  ['parent', metricIds.PATH_PARENT_COUNTS, metricIds.PATH_PARENT_DISTINCT_COUNT],
  ['drive', metricIds.PATH_DRIVE_COUNTS, metricIds.PATH_DRIVE_DISTINCT_COUNT],
] as const;

export function pathStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, emit: Emit) {
  const windows = process.platform === 'win32';
  const platform = windows ? win32 : posix;
  const separator = windows ? /[/\\]/ : /\//;
  const trailingSeparators = windows ? /[/\\]+$/ : /\/+$/;
  let prefix: string[] | undefined;
  const includePrefix = wanted.has(metricIds.PATH_COMMON_PREFIX);
  const parts = pathPartMetrics.filter(([, frequency, distinct]) => wanted.has(frequency) || wanted.has(distinct))
    .map(([name, frequency, distinct]) => ({ name, frequency, distinct, counts: new Map<string, bigint>() }));
  for (const [value, count] of counts) {
    if (includePrefix) {
      const chars = [...value];
      if (!prefix) prefix = chars;
      else {
        let length = 0;
        while (length < prefix.length && prefix[length] === chars[length]) length++;
        prefix.length = length;
      }
    }
    if (!parts.length) continue;
    const drive = windows ? (/^(?:[a-z]:|[/\\]{2}[^/\\]+[/\\][^/\\]+)/i.exec(value)?.[0] ?? '') : '';
    const tail = value.slice(drive.length);
    const last = Math.max(tail.lastIndexOf('/'), windows ? tail.lastIndexOf('\\') : -1) + 1;
    const base = tail.slice(last), head = tail.slice(0, last);
    const parent = drive + (head && [...head].every((character) => separator.test(character)) ? head : head.replace(trailingSeparators, ''));
    const suffix = base && !/^\.+[^.]*$/.test(base) ? platform.extname(base) : '';
    const values = { stem: value.slice(0, suffix ? -suffix.length : value.length), suffix, basename: base, parent, drive };
    for (const part of parts) addCount(part.counts, values[part.name], count);
  }
  if (includePrefix) emit(metricIds.PATH_COMMON_PREFIX, prefix?.length ? string(prefix.join('')) : string('No common prefix'));
  for (const part of parts) {
    if (wanted.has(part.frequency)) emit(part.frequency, frequencies(part.counts, string, compare));
    if (wanted.has(part.distinct)) emit(part.distinct, integer(part.counts.size));
  }
}

export function urlStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, emit: Emit) {
  const metrics = [metricIds.URL_SCHEME_COUNTS, metricIds.URL_NETLOC_COUNTS, metricIds.URL_PATH_COUNTS,
    metricIds.URL_QUERY_COUNTS, metricIds.URL_FRAGMENT_COUNTS];
  const parts = metrics.map(() => new Map<string, bigint>());
  for (const [value, count] of counts) {
    // Keep relative URLs and raw components, including empty values and percent escapes.
    const cleaned = value.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
    const [, scheme = '', netloc = '', path = '', query = '', fragment = ''] =
      /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(cleaned) ?? [];
    if (netloc.includes('[') !== netloc.includes(']')) throw new Error('Invalid URL authority');
    [scheme.toLowerCase(), netloc, path, query, fragment].forEach((part, i) => addCount(parts[i], part, count));
  }
  metrics.forEach((metric, i) => {
    if (wanted.has(metric)) emit(metric, frequencies(parts[i], string, compare));
  });
}
