import type { BigIntStats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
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
    const fileMetrics = [...wanted].some((metric) => metric.startsWith('file_'));
    const imageMetrics = [...wanted].some((metric) => metric.includes('image') || metric.startsWith('exif_'));
    if (!fileMetrics && !imageMetrics) return;
    const sizes = new Map<number, bigint>();
    const files: MetricValue[] = [];
    const dates = { modified: new Map<string, bigint>(), access: new Map<string, bigint>(), metadata_change: new Map<string, bigint>() };
    const dimensions = new Map<string, bigint>();
    const hashes = new Map<string, bigint>();
    const tags = new Map<string, bigint>();
    const exifValues = new Map<string, Map<string, bigint>>();
    let truncated = 0n;
    const exif = wanted.has('exif_tag_counts') || wanted.has('exif_value_counts');
    const hash = wanted.has('duplicate_image_hash_count');
    for (const [raw, count] of [...counts].sort(([a], [b]) => compare(a, b))) {
      const path = await canonical(raw);
      if (fileMetrics) {
        const info = await fileStat(path);
        if (wanted.has('file_size_bytes')) files.push(object({ path: string(raw), bytes: integer(info.size), count: integer(count) }));
        if (wanted.has('file_size_histogram')) addCount(sizes, Number(info.size), count);
        for (const [key, time] of [['modified', info.mtimeMs], ['access', info.atimeMs], ['metadata_change', info.ctimeMs]] as const) {
          if (wanted.has(`file_${key}_time_counts`)) addCount(dates[key], localSecond(time), count);
        }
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
      emit('file_size_bytes', list(files));
      if (wanted.has('file_size_histogram')) emit('file_size_histogram', histogramValue(histogram(sizes, options), options.density));
      for (const [key, counts] of Object.entries(dates)) {
        if (wanted.has(`file_${key}_time_counts`)) emit(`file_${key}_time_counts`, frequencies(counts, string, compare));
      }
    }
    if (!imageMetrics) return;
    emit('truncated_image_count', integer(truncated));
    emit('duplicate_image_hash_count', integer([...hashes.values()].reduce((sum, count) => sum + count - 1n, 0n)));
    if (wanted.has('exif_tag_counts')) emit('exif_tag_counts', frequencies(tags, string, compare));
    if (wanted.has('exif_value_counts')) emit('exif_value_counts', object(Object.fromEntries([...exifValues]
      .map(([name, values]) => [name, frequencies(values, string, compare)]))));
    const size = (key: string) => key.split(',').map(Number);
    if (wanted.has('image_dimension_counts')) emit('image_dimension_counts', frequencies(dimensions,
      (key) => list(size(key).map(integer)), (a, b) => size(a)[0] - size(b)[0] || size(a)[1] - size(b)[1]));
    for (const name of ['width', 'height', 'area'] as const) {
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
      emit(`min_image_${name}`, total ? integer(low) : undefinedValue);
      emit(`max_image_${name}`, total ? integer(high) : undefinedValue);
      emit(`mean_image_${name}`, total ? number(sum / Number(total)) : undefinedValue);
      emit(`median_image_${name}`, total ? number((at((total - 1n) / 2n) + at(total / 2n)) / 2) : undefinedValue);
    }
  };
}
