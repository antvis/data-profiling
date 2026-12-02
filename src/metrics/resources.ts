import type { BigIntStats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import * as metricIds from './dictionary.js';
import type { MetricValue } from '../types.js';
import { addCount, compare, frequencies, histogram, histogramValue, integer, list, number, object, string, undefinedValue, type HistogramOptions } from './values.js';

type Emit = (metric: string, value: MetricValue) => void;
type ImageInfo = { width?: number; height?: number; truncated?: boolean; exif?: Record<string, string>; hash?: string };

function perceptionHash(pixels: Buffer) {
  const coefficients: number[] = [];
  const size = 32, low = 8;
  const basis = Array.from({ length: low }, (_, k) => Array.from({ length: size }, (_, n) => Math.cos(Math.PI * k * (2 * n + 1) / (2 * size))));
  const rows = Array.from({ length: size }, (_, y) => basis.map((weights) =>
    weights.reduce((sum, weight, x) => sum + weight * pixels[y * size + x], 0),
  ));
  for (const weights of basis) {
    for (let x = 0; x < low; x++) {
      const coefficient = weights.reduce((sum, weight, y) => sum + weight * rows[y][x], 0);
      coefficients.push(Math.abs(coefficient) < 1e-9 ? 0 : coefficient);
    }
  }
  const sorted = [...coefficients].sort((a, b) => a - b);
  const midpoint = (sorted[31] + sorted[32]) / 2;
  return coefficients.map((value) => value > midpoint ? '1' : '0').join('');
}

async function readImage(path: string, exif: boolean, hash: boolean): Promise<ImageInfo> {
  const { default: sharp } = await import('sharp');
  const image = sharp(path, { failOn: 'warning' });
  let metadata;
  try {
    metadata = await image.metadata();
  } catch {
    return {};
  }
  let pixels: Buffer | undefined;
  try {
    if (hash) {
      pixels = await image.removeAlpha().greyscale().resize(32, 32, { fit: 'fill', kernel: 'lanczos3', fastShrinkOnLoad: false })
        .raw().toBuffer();
    } else {
      await image.stats();
    }
  } catch {
    return { truncated: true };
  }
  const data: ImageInfo = { width: metadata.width, height: metadata.pageHeight ?? metadata.height };
  if (pixels) data.hash = perceptionHash(pixels);
  if (exif && metadata.exif) {
    const { default: ExifReader } = await import('exifreader');
    const bytes = metadata.exif.subarray(0, 6).toString() === 'Exif\0\0' ? metadata.exif.subarray(6) : metadata.exif;
    try {
      const { exif: tags } = ExifReader.load(bytes, { expanded: true, includeUnknown: true });
      data.exif = Object.fromEntries(Object.entries(tags ?? {}).map(([key, tag]) => {
        const value = tag?.value;
        const label = key === 'ImageHeight' ? 'ImageLength' : key;
        const plain = Array.isArray(value) && value.length === 1 ? value[0] : value;
        return [label, Array.isArray(plain) ? `(${plain.join(', ')})` : String(plain ?? tag?.description ?? '')];
      }));
    } catch {
      // A malformed EXIF block does not invalidate an otherwise decodable image.
      data.exif = {};
    }
  }
  return data;
}

function localSecond(ms: bigint) {
  const date = new Date(Number(ms));
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const fileTimeMetrics = [
  ['mtimeMs', metricIds.FILE_MODIFIED_TIME_COUNTS],
  ['atimeMs', metricIds.FILE_ACCESS_TIME_COUNTS],
  ['ctimeMs', metricIds.FILE_METADATA_CHANGE_TIME_COUNTS],
] as const;

const imageSizeMetrics = [
  ['width', metricIds.MIN_IMAGE_WIDTH, metricIds.MAX_IMAGE_WIDTH, metricIds.MEAN_IMAGE_WIDTH, metricIds.MEDIAN_IMAGE_WIDTH],
  ['height', metricIds.MIN_IMAGE_HEIGHT, metricIds.MAX_IMAGE_HEIGHT, metricIds.MEAN_IMAGE_HEIGHT, metricIds.MEDIAN_IMAGE_HEIGHT],
  ['area', metricIds.MIN_IMAGE_AREA, metricIds.MAX_IMAGE_AREA, metricIds.MEAN_IMAGE_AREA, metricIds.MEDIAN_IMAGE_AREA],
] as const;

function imageSizeStatistics(dimensions: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, emit: Emit) {
  const size = (key: string) => key.split(',').map(Number);
  if (wanted.has(metricIds.IMAGE_DIMENSION_COUNTS)) emit(metricIds.IMAGE_DIMENSION_COUNTS, frequencies(dimensions,
    (key) => list(size(key).map(integer)), (a, b) => size(a)[0] - size(b)[0] || size(a)[1] - size(b)[1]));
  for (const [name, min, max, mean, median] of imageSizeMetrics) {
    if (![min, max, mean, median].some((metric) => wanted.has(metric))) continue;
    const values = new Map<number, bigint>();
    for (const [key, count] of dimensions) {
      const [w, h] = size(key);
      addCount(values, name === 'width' ? w : name === 'height' ? h : w * h, count);
    }
    let low = Infinity, high = -Infinity, sum = 0, total = 0n;
    const sorted = [...values].sort(([a], [b]) => a - b);
    for (const [value, count] of sorted) {
      low = Math.min(low, value); high = Math.max(high, value);
      total += count; sum += value * Number(count);
    }
    const at = (position: bigint) => {
      for (const [value, count] of sorted) {
        if (position < count) return value;
        position -= count;
      }
      return 0;
    };
    if (wanted.has(min)) emit(min, total ? integer(low) : undefinedValue);
    if (wanted.has(max)) emit(max, total ? integer(high) : undefinedValue);
    if (wanted.has(mean)) emit(mean, total ? number(sum / Number(total)) : undefinedValue);
    if (wanted.has(median)) emit(median, total ? number((at((total - 1n) / 2n) + at(total / 2n)) / 2) : undefinedValue);
  }
}

export function resourceStatistics(fileRoot: string | undefined) {
  let root: Promise<string> | undefined;
  const paths = new Map<string, Promise<string>>();
  const metadata = new Map<string, Promise<BigIntStats>>();
  const images = new Map<string, Promise<ImageInfo>>();
  function fileStat(path: string) {
    if (!metadata.has(path)) metadata.set(path, stat(path, { bigint: true }));
    return metadata.get(path)!;
  }
  async function canonical(path: string) {
    if (fileRoot === undefined) return path;
    if (!paths.has(path)) paths.set(path, (async () => {
      root ??= realpath(fileRoot).then(async (directory) => {
        if (!(await stat(directory)).isDirectory()) throw new Error('fileRoot must be a directory');
        return directory;
      });
      const directory = await root;
      const candidate = await realpath(resolve(directory, path));
      const inside = relative(directory, candidate);
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`File is outside fileRoot: ${path}`);
      if (!(await fileStat(candidate)).isFile()) throw new Error(`Cannot read a regular file: ${path}`);
      return candidate;
    })());
    return paths.get(path)!;
  }

  return async (counts: ReadonlyMap<string, bigint>, wanted: ReadonlySet<string>, options: HistogramOptions, emit: Emit) => {
    const fileMetrics = Object.keys(metricIds.dictionary.column.file).some((metric) => wanted.has(metric));
    const imageMetrics = Object.keys(metricIds.dictionary.column.image).some((metric) => wanted.has(metric));
    if (!fileMetrics && !imageMetrics) return;
    const sizes = new Map<number, bigint>();
    const files: MetricValue[] = [];
    const dates = fileTimeMetrics.filter(([, metric]) => wanted.has(metric))
      .map(([field, metric]) => ({ field, metric, counts: new Map<string, bigint>() }));
    const dimensions = new Map<string, bigint>();
    const hashes = new Map<string, bigint>();
    const tags = new Map<string, bigint>();
    const exifValues = new Map<string, Map<string, bigint>>();
    let truncated = 0n;
    const exif = wanted.has(metricIds.EXIF_TAG_COUNTS) || wanted.has(metricIds.EXIF_VALUE_COUNTS);
    const hash = wanted.has(metricIds.DUPLICATE_IMAGE_HASH_COUNT);
    for (const [raw, count] of [...counts].sort(([a], [b]) => compare(a, b))) {
      const path = await canonical(raw);
      if (fileMetrics) {
        const info = await fileStat(path);
        if (wanted.has(metricIds.FILE_SIZE_BYTES)) files.push(object({ path: string(raw), bytes: integer(info.size), count: integer(count) }));
        if (wanted.has(metricIds.FILE_SIZE_HISTOGRAM)) addCount(sizes, Number(info.size), count);
        for (const date of dates) addCount(date.counts, localSecond(info[date.field]), count);
      }
      if (imageMetrics) {
        const key = JSON.stringify([path, exif, hash]);
        if (!images.has(key)) images.set(key, readImage(path, exif, hash));
        const image = await images.get(key)!;
        if (image.truncated) truncated += count;
        if (image.width !== undefined && image.height !== undefined) addCount(dimensions, `${image.width},${image.height}`, count);
        if (image.hash) addCount(hashes, image.hash, count);
        for (const [name, value] of Object.entries(image.exif ?? {})) {
          addCount(tags, name, count);
          if (!exifValues.has(name)) exifValues.set(name, new Map());
          addCount(exifValues.get(name)!, value, count);
        }
      }
    }
    if (fileMetrics) {
      emit(metricIds.FILE_SIZE_BYTES, list(files));
      if (wanted.has(metricIds.FILE_SIZE_HISTOGRAM)) emit(metricIds.FILE_SIZE_HISTOGRAM, histogramValue(histogram(sizes, options), options.density));
      for (const date of dates) emit(date.metric, frequencies(date.counts, string, compare));
    }
    if (!imageMetrics) return;
    emit(metricIds.TRUNCATED_IMAGE_COUNT, integer(truncated));
    emit(metricIds.DUPLICATE_IMAGE_HASH_COUNT, integer([...hashes.values()].reduce((sum, count) => sum + count - 1n, 0n)));
    if (wanted.has(metricIds.EXIF_TAG_COUNTS)) emit(metricIds.EXIF_TAG_COUNTS, frequencies(tags, string, compare));
    if (wanted.has(metricIds.EXIF_VALUE_COUNTS)) emit(metricIds.EXIF_VALUE_COUNTS, object(Object.fromEntries([...exifValues]
      .map(([name, values]) => [name, frequencies(values, string, compare)]))));
    imageSizeStatistics(dimensions, wanted, emit);
  };
}
