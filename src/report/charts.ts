import type { MetricValue, ProfileResult } from '../types.js';
import { escape, label, numeric, shortNumber, text } from './format.js';
import type { Translate } from './language.js';

const firstCharts = ['numeric_histogram', 'datetime_histogram', 'value_counts', 'top_values', 'length_histogram'];
const chartsByRole = new Map([
  ['Text', ['word_counts', 'length_histogram']],
  ['Image', ['image_dimension_counts', 'file_size_histogram']],
  ['File', ['file_size_histogram', 'value_counts']],
  ['TimeSeries', ['acf', 'pacf', 'numeric_histogram']],
]);

interface FrequencyItem { name: string; amount: number; detail: string }

export function barChart(items: FrequencyItem[], caption: string, note: string, t: Translate): string {
  const peak = items.reduce((max, item) => Math.max(max, item.amount), 0);
  const bars = items.map((item) => `<li>
    <span class="bar-label" title="${escape(item.name)}">${escape(item.name)}</span>
    <span class="track" title="${escape(item.detail)}"><span style="width:${peak ? item.amount / peak * 100 : 0}%"></span></span>
    <span class="bar-value">${escape(item.detail)}</span>
  </li>`).join('');
  return `<figure class="chart"><figcaption>${escape(caption)}</figcaption>${bars ? `<ul class="bars">${bars}</ul>` : `<p class="muted">${t('No supplied values to plot.')}</p>`}${note}</figure>`;
}

function wordCloud(items: FrequencyItem[], t: Translate): string {
  const words = items.filter((item) => item.amount > 0).sort((a, b) => b.amount - a.amount);
  const visible = words.slice(0, 24);
  if (!visible.length) return '';
  const peak = visible[0].amount;
  const cloud = visible.map(({ name, amount, detail }) =>
    `<li style="--word-size:${(0.8 + 1.8 * Math.sqrt(amount / peak)).toFixed(2)}rem" title="${escape(`${name} · ${detail}`)}"><span>${escape(name)}</span></li>`
  ).join('');
  const note = visible.length === words.length ? t('Text size shows frequency.') :
    t('Text size shows frequency. {shown} of {count} words.').replace('{shown}', String(visible.length)).replace('{count}', String(words.length));
  return `<figure class="chart word-cloud"><figcaption>${t('Word cloud')}</figcaption>
    <ul class="cloud-words">${cloud}</ul><p class="chart-note">${note}</p></figure>`;
}

function imageSizePlot(items: (FrequencyItem & { value: MetricValue })[], t: Translate): string {
  const points = items.flatMap((item) => {
    if (item.value.type !== 'list' || item.value.value.length !== 2 || item.amount <= 0) return [];
    const [width, height] = item.value.value.map(numeric);
    return width !== undefined && height !== undefined && width > 0 && height > 0 ? [{ ...item, width, height }] : [];
  });
  if (!points.length) return '';
  const maxWidth = points.reduce((max, point) => Math.max(max, point.width), 0);
  const maxHeight = points.reduce((max, point) => Math.max(max, point.height), 0);
  const maxCount = points.reduce((max, point) => Math.max(max, point.amount), 0);
  const dots = points.map(({ width, height, amount, detail }) => {
    const size = 7 + 17 * Math.sqrt(amount / maxCount);
    const title = `${shortNumber.format(width)} × ${shortNumber.format(height)} · ${detail}`;
    return `<span class="size-dot" style="left:${width / maxWidth * 100}%;bottom:${height / maxHeight * 100}%;--dot-size:${size}px" title="${escape(title)}"></span>`;
  }).join('');
  return `<figure class="chart image-sizes"><figcaption>${t('Image sizes')}</figcaption>
    <div class="size-axis-label">${t('Height (px)')}</div>
    <div class="histogram-layout size-layout"><div class="scale"><span>${shortNumber.format(maxHeight)}</span><span>0</span></div>
      <div class="size-plot" role="img" aria-label="${t('Image width and height by frequency')}">${dots}</div></div>
    <div class="axis"><span>${t('Width (px)')}</span><span>${shortNumber.format(maxWidth)}</span></div>
    <p class="chart-note">${t('Dot size shows frequency.')}</p></figure>`;
}

function chart(row: ProfileResult, t: Translate, role?: string): string {
  const value = row.value;
  if (row.metric === 'gap_endpoints') return gapChart(value, t);
  if (row.metric.endsWith('_histogram') && value.type === 'object') {
    const counts = value.value.counts, edges = value.value.edges;
    if (counts?.type !== 'list' || edges?.type !== 'list') return '';
    if (!counts.value.length && !edges.value.length) return `<p class="muted">${t('No observations to plot.')}</p>`;
    const heights = counts.value.map(numeric);
    const positions = edges.value.map((edge) => ['date', 'timestamp', 'timestamptz'].includes(edge.type) ? Date.parse(String(edge.value)) : numeric(edge));
    if (positions.length !== heights.length + 1 || heights.some((n) => n === undefined || n < 0) ||
        positions.some((n, i) => n === undefined || !Number.isFinite(n) || (i > 0 && n <= positions[i - 1]!))) return '';
    const peak = heights.reduce<number>((max, n) => Math.max(max, n!), 0);
    const low = positions[0]!, high = positions[positions.length - 1]!;
    const scale = Math.max(Math.abs(low), Math.abs(high), Number.MIN_VALUE);
    const span = high / scale - low / scale;
    const density = row.parameters.density === true;
    const bins = heights.map((height, i) => {
      const width = (positions[i + 1]! / scale - positions[i]! / scale) / span * 100;
      const detail = `${text(edges.value[i], t)} ${t('to')} ${text(edges.value[i + 1], t)}: ${text(counts.value[i], t)}`;
      return `<span style="height:${peak ? height! / peak * 100 : 0}%;width:${width}%" title="${escape(detail)}"></span>`;
    }).join('');
    return `<figure class="chart histogram">
      <figcaption>${escape(label(row.metric, t))}${density ? ` · ${t('Density')}` : ''}</figcaption>
      <div class="histogram-layout">
        <div class="scale"><span>${shortNumber.format(peak)}</span><span>0</span></div>
        <div class="histogram-plot" role="img" aria-label="${escape(label(row.metric, t))} · ${heights.length} ${t('histogram bins')}">${bins}</div>
      </div>
      <div class="axis"><span>${escape(text(edges.value[0], t))}</span><span>${escape(text(edges.value[edges.value.length - 1], t))}</span></div>
    </figure>`;
  }
  if ((row.metric === 'acf' || row.metric === 'pacf') && value.type === 'list') {
    const points = value.value.flatMap((item) => {
      if (item.type !== 'object') return [];
      const lag = numeric(item.value.lag), coefficient = numeric(item.value.coefficient);
      return lag === undefined || coefficient === undefined ? [] : [{ lag, coefficient }];
    });
    if (!points.length) return '';
    const maxLag = points.reduce((max, point) => Math.max(max, point.lag), 1);
    const scale = points.reduce((max, point) => Math.max(max, Math.abs(point.coefficient)), 1);
    const stems = points.map(({ lag, coefficient }) =>
      `<path class="stem" d="M${15 + lag / maxLag * 570} 100v${-coefficient / scale * 85}"><title>${escape(`${t('Lag')} ${lag}: ${coefficient}`)}</title></path>`
    ).join('');
    const caption = t(row.metric) === row.metric ? row.metric.toUpperCase() : t(row.metric);
    return `<figure class="chart"><figcaption>${caption}</figcaption>
      <svg class="lag-chart" viewBox="0 0 600 200" role="img" aria-label="${caption} ${t('by lag')}">
        <path class="baseline" d="M15 100H585"/>${stems}
      </svg>
      <div class="axis"><span>${t('Lag')} 0</span><span>${t('Lag')} ${maxLag}</span></div>
    </figure>`;
  }
  const entries = value.type === 'object' && row.metric === 'top_values' ? value.value.entries : value;
  if (!entries || entries.type !== 'list' ||
      (!entries.value.length && !/(?:counts|frequencies|top_values)$/.test(row.metric)) ||
      !entries.value.every((item) => item.type === 'object' && item.value.value && item.value.count)) return '';
  const items = entries.value.flatMap((entry) => {
    if (entry.type !== 'object') return [];
    const amount = numeric(entry.value.count);
    return amount === undefined || amount < 0 ? [] : [{ value: entry.value.value, name: text(entry.value.value, t), amount, detail: text(entry.value.count, t) }];
  });
  if (items.length !== entries.value.length) return '';
  if (row.metric === 'image_dimension_counts') return imageSizePlot(items, t);
  if (row.metric === 'word_counts' && (role === undefined || role === 'Text')) {
    const words = items.filter((item) => item.value.type === 'string' && item.value.value.trim());
    return wordCloud(words, t);
  }
  const note = items.length > 12 ? `<p class="muted">${t('Showing the first 12 of {count} supplied values. Full data below.').replace('{count}', String(items.length))}</p>` : '';
  const truncated = value.type === 'object' && value.value.truncated?.type === 'boolean' && value.value.truncated.value;
  return barChart(items.slice(0, 12), label(row.metric, t), note + (truncated ? `<p class="muted">${t('Source frequencies are truncated.')}</p>` : ''), t);
}

export function columnCharts(metrics: ProfileResult[], stats: ReadonlyMap<string, MetricValue>, role: string | undefined,
    anchor: string, t: Translate): string {
  const order = new Map([...new Set([...(chartsByRole.get(role ?? '') ?? []), ...firstCharts])].map((key, index) => [key, index]));
  const cards = metrics
    .filter((row) => !(['top_values', 'value_counts_by_value'].includes(row.metric) && stats.has('value_counts')))
    .sort((a, b) => (order.get(a.metric) ?? order.size) - (order.get(b.metric) ?? order.size))
    .map((row) => chart(row, t, role)).filter(Boolean);
  if (!cards.length) return '';
  const limit = role === 'TimeSeries' ? 3 : 2;
  const more = cards.slice(limit);
  return `<div class="grid">${cards.slice(0, limit).join('')}</div>${more.length ?
    `<details class="raw more-charts" id="${anchor}-charts"><summary>${t('More charts ({count})').replace('{count}', String(more.length))}</summary><div class="grid">${more.join('')}</div></details>` : ''}`;
}

interface PlotPoint { x: number; xLabel: string; y?: number; yLabel?: string; position?: number }
interface PlotGap { from: number; to: number; fromLabel: string; toLabel: string }

export function coordinate(value: string | null | undefined, temporal = false): number | undefined {
  if (!value?.trim()) return undefined;
  if (!temporal) {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
  const date = value.trim();
  if (/^[+-]?\d+$/.test(date)) return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}/.test(date);
  let utc = iso ? date.replace(' ', 'T') : `${date} UTC`;
  if (iso && utc.includes('T') && !/Z$|[+-]\d{2}:\d{2}$/.test(utc)) utc += /[+-]\d{2}$/.test(utc) ? ':00' : 'Z';
  const parsed = Date.parse(utc);
  const number = Number.isFinite(parsed) ? parsed : Date.parse(date);
  return Number.isFinite(number) ? number : undefined;
}

function axisRatio(value: number, min: number, max: number): number {
  if (min === max) return 0.5;
  // Scale endpoints before subtracting so a range spanning extreme values can stay finite.
  const scale = Math.max(Math.abs(min), Math.abs(max), Number.MIN_VALUE);
  const fraction = (value / scale - min / scale) / (max / scale - min / scale);
  return Math.min(1, Math.max(0, fraction));
}

export function gapsFor(value: MetricValue | undefined, t: Translate): PlotGap[] {
  if (value?.type !== 'list') return [];
  return value.value.flatMap((pair) => {
    if (pair.type !== 'list' || pair.value.length !== 2) return [];
    const [a, b] = pair.value;
    const from = numeric(a) ?? coordinate(text(a, t), true);
    const to = numeric(b) ?? coordinate(text(b, t), true);
    if (from === undefined || to === undefined || from === to) return [];
    return from < to
      ? [{ from, to, fromLabel: text(a, t), toLabel: text(b, t) }]
      : [{ from: to, to: from, fromLabel: text(b, t), toLabel: text(a, t) }];
  }).sort((a, b) => a.from - b.from);
}

function gapChart(value: MetricValue, t: Translate): string {
  const gaps = gapsFor(value, t);
  if (!gaps.length) return '';
  const first = gaps[0], last = gaps.reduce((end, gap) => gap.to > end.to ? gap : end);
  const bands = gaps.map((gap) => {
    const x = axisRatio(gap.from, first.from, last.to) * 620;
    const end = axisRatio(gap.to, first.from, last.to) * 620;
    return `<rect class="series-gap" x="${10 + x}" width="${Math.max(1, end - x)}" y="6" height="22"><title>${escape(`${gap.fromLabel} – ${gap.toLabel}`)}</title></rect>`;
  }).join('');
  return `<figure class="chart time-gaps"><figcaption>${t('Time gaps')}</figcaption>
    <svg viewBox="0 0 640 34" preserveAspectRatio="none" role="img" aria-label="${t('Time gaps')}"><path class="plot-grid" d="M10 28H630"/>${bands}</svg>
    <div class="axis"><span>${escape(first.fromLabel)}</span><span>${escape(last.toLabel)}</span></div></figure>`;
}

export function xyChart(points: readonly PlotPoint[], xName: string, yName: string, t: Translate, gaps?: readonly PlotGap[]): string {
  const measured = points.filter((point) => point.y !== undefined);
  if (!measured.length) return '';
  const lowY = measured.reduce((low, point) => point.y! < low.y! ? point : low);
  const highY = measured.reduce((high, point) => point.y! > high.y! ? point : high);
  const lowX = points.reduce((low, point) => point.x < low.x ? point : low);
  const highX = points.reduce((high, point) => point.x > high.x ? point : high);
  const x = (value: number) => (10 + axisRatio(value, lowX.x, highX.x) * 620).toFixed(2);
  const y = (value: number) => (175 - axisRatio(value, lowY.y!, highY.y!) * 165).toFixed(2);
  const grid = '<path class="plot-grid" d="M10 10V175H630M10 51H630M10 92H630M10 133H630"/>';
  let drawings = '';
  if (gaps) {
    const shading = gaps.flatMap((gap) => {
      if (gap.to < lowX.x || gap.from > highX.x) return [];
      const begin = x(gap.from), end = x(gap.to);
      return [`<rect class="series-gap" x="${begin}" y="10" width="${Math.max(1, Number(end) - Number(begin))}" height="165"><title>${escape(`${gap.fromLabel} – ${gap.toLabel}`)}</title></rect>`];
    }).join('');
    let previous: PlotPoint | undefined;
    let gapIndex = 0;
    const path: string[] = [];
    for (const point of points) {
      if (point.y === undefined) { previous = undefined; continue; }
      while (previous && gapIndex < gaps.length && gaps[gapIndex].to <= previous.x) gapIndex++;
      const gap = gaps[gapIndex];
      const connects = previous && !(gap && gap.from >= previous.x && gap.to <= point.x);
      path.push(`${connects ? 'L' : 'M'}${x(point.x)} ${y(point.y)}`);
      previous = point;
    }
    drawings = `${shading}<path class="series-line" d="${path.join(' ')}"/>`;
    if (measured.length === 1) drawings += `<circle class="scatter-dot" cx="${x(measured[0].x)}" cy="${y(measured[0].y!)}" r="3.5"/>`;
  } else {
    drawings = measured.map((point) => `<circle class="scatter-dot" cx="${x(point.x)}" cy="${y(point.y!)}" r="3.5"><title>${escape(`${t('Row')} ${point.position} · ${xName} ${point.xLabel} · ${yName} ${point.yLabel}`)}</title></circle>`).join('');
  }
  const caption = gaps ? yName : `${xName} × ${yName}`;
  return `<figure class="chart ${gaps ? 'series-chart' : 'scatter-chart'}">
    <div class="plot-axis-name">${escape(yName)}</div>
    <div class="plot-layout">
      <div class="scale"><span title="${escape(highY.yLabel!)}">${shortNumber.format(highY.y!)}</span><span title="${escape(lowY.yLabel!)}">${shortNumber.format(lowY.y!)}</span></div>
      <svg class="xy-plot" viewBox="0 0 640 185" preserveAspectRatio="none" role="img" aria-label="${escape(caption)}">${grid}${drawings}</svg>
      <div class="axis plot-range"><span>${escape(lowX.xLabel)}</span><span>${escape(highX.xLabel)}</span></div>
      <div class="plot-axis-name plot-x-name">${escape(xName)}</div>
    </div>
    ${gaps?.length ? `<p class="chart-note"><span class="missing-key">${t('Time gaps')}</span></p>` : ''}</figure>`;
}
