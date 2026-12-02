import { posix, win32 } from 'node:path';
import type { MetricValue } from '../types.js';
import { addCount, compare, frequencies, histogram, histogramValue, integer, object, string, type HistogramOptions } from './values.js';

type Emit = (metric: string, value: MetricValue) => void;

export async function textStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>,
  options: HistogramOptions & { stopWords?: readonly string[] }, emit: Emit) {
  if (wanted.has('length_counts') || wanted.has('length_histogram')) {
    const lengths = new Map<number, bigint>();
    for (const [value, count] of counts) addCount(lengths, [...value].length, count);
    emit('length_counts', frequencies(lengths, integer, compare, true));
    if (wanted.has('length_histogram')) emit('length_histogram', histogramValue(histogram(lengths, options), options.density));
  }
  if (wanted.has('word_counts')) {
    const words = new Map<string, bigint>();
    const stop = new Set(options.stopWords?.map((word) => word.toLowerCase()));
    for (const [value, count] of counts) {
      for (const token of value.toLowerCase().match(/[^\p{White_Space}\x1c-\x1f]+/gu) ?? []) {
        const word = token.replace(/^[!-/:-@\[-`{-~]+|[!-/:-@\[-`{-~]+$/g, '');
        if (!stop.has(word)) addCount(words, word, count);
      }
    }
    emit('word_counts', frequencies(words, string, compare));
  }
  const unicode = [...wanted].filter((name) => name.startsWith('unicode_'));
  if (!unicode.length && ![...wanted].some((name) => name.includes('character'))) return;
  const characters = new Map<string, bigint>();
  for (const [value, count] of counts) for (const character of value) addCount(characters, character, count);
  emit('character_count', integer([...characters.values()].reduce((sum, count) => sum + count, 0n)));
  emit('distinct_character_count', integer(characters.size));
  if (wanted.has('character_counts')) emit('character_counts', frequencies(characters, string, compare));
  if (!unicode.length) return;
  const { unicodeProperties } = await import('./unicode-data.js');
  for (const [family, ranges] of Object.entries(unicodeProperties)) {
    const prefix = `unicode_${family}_`;
    if (!unicode.some((name) => name.startsWith(prefix))) continue;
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
      if (wanted.has(`${prefix}character_counts`)) {
        if (!members.has(label)) members.set(label, new Map());
        members.get(label)!.set(character, count);
      }
    }
    emit(`${prefix}distinct_count`, integer(names.size));
    if (wanted.has(`${prefix}frequencies`)) emit(`${prefix}frequencies`, frequencies(names, string, compare));
    if (wanted.has(`${prefix}character_counts`)) emit(`${prefix}character_counts`, object(Object.fromEntries(
      [...members].map(([key, group]) => [key, frequencies(group, string, compare)]),
    )));
  }
}

export function pathStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, emit: Emit) {
  const windows = process.platform === 'win32';
  const platform = windows ? win32 : posix;
  const separator = windows ? /[/\\]/ : /\//;
  const trailingSeparators = windows ? /[/\\]+$/ : /\/+$/;
  let prefix: string[] | undefined;
  const parts = { stem: new Map<string, bigint>(), suffix: new Map<string, bigint>(), basename: new Map<string, bigint>(),
    parent: new Map<string, bigint>(), drive: new Map<string, bigint>() };
  for (const [value, count] of counts) {
    const chars = [...value];
    if (!prefix) prefix = chars;
    else {
      let length = 0;
      while (length < prefix.length && prefix[length] === chars[length]) length++;
      prefix.length = length;
    }
    const drive = windows ? (/^(?:[a-z]:|[/\\]{2}[^/\\]+[/\\][^/\\]+)/i.exec(value)?.[0] ?? '') : '';
    const tail = value.slice(drive.length);
    const last = Math.max(tail.lastIndexOf('/'), windows ? tail.lastIndexOf('\\') : -1) + 1;
    const base = tail.slice(last), head = tail.slice(0, last);
    const parent = drive + (head && [...head].every((character) => separator.test(character)) ? head : head.replace(trailingSeparators, ''));
    const suffix = base && !/^\.+[^.]*$/.test(base) ? platform.extname(base) : '';
    const values = { stem: value.slice(0, suffix ? -suffix.length : value.length), suffix, basename: base, parent, drive };
    for (const key of Object.keys(parts) as (keyof typeof parts)[]) {
      if (wanted.has(`path_${key}_counts`) || wanted.has(`path_${key}_distinct_count`)) addCount(parts[key], values[key], count);
    }
  }
  emit('path_common_prefix', prefix?.length ? string(prefix.join('')) : string('No common prefix'));
  for (const [name, partCounts] of Object.entries(parts)) {
    if (wanted.has(`path_${name}_counts`)) emit(`path_${name}_counts`, frequencies(partCounts, string, compare));
    emit(`path_${name}_distinct_count`, integer(partCounts.size));
  }
}

export function urlStatistics(counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, emit: Emit) {
  const names = ['scheme', 'netloc', 'path', 'query', 'fragment'];
  const parts = names.map(() => new Map<string, bigint>());
  for (const [value, count] of counts) {
    // Keep relative URLs and raw components, including empty values and percent escapes.
    const cleaned = value.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
    const [, scheme = '', netloc = '', path = '', query = '', fragment = ''] =
      /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(cleaned) ?? [];
    if (netloc.includes('[') !== netloc.includes(']')) throw new Error('Invalid URL authority');
    [scheme.toLowerCase(), netloc, path, query, fragment].forEach((part, i) => addCount(parts[i], part, count));
  }
  names.forEach((name, i) => {
    if (wanted.has(`url_${name}_counts`)) emit(`url_${name}_counts`, frequencies(parts[i], string, compare));
  });
}
