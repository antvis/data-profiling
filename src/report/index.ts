import type { MetricValue, ProfileResult } from '../types.js';
import { columnCharts } from './charts.js';
import { escape, label, numeric, shortNumber, text } from './format.js';
import { chinese, type Translate } from './language.js';
import { css } from './styles.js';
import { isRecord, validateResult } from './validation.js';

export interface ReportOptions {
  title?: string;
  theme?: 'light' | 'dark' | 'auto';
  language?: 'zh-CN' | 'en-US';
}

const absent = (t: Translate) => `<span class="muted">${t('Not supplied')}</span>`;
const percentage = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
const correlations = new Set(['pearson_r', 'spearman_rho', 'kendall_tau', 'cramers_v', 'phi_k', 'auto_correlation']);
const summariesByRole = new Map([
  ['Text', ['mean_length', 'max_length']],
  ['Image', ['mean_image_width', 'mean_image_height', 'truncated_image_count']],
  ['File', ['path_suffix_distinct_count']],
  ['DateTime', ['min_timestamp', 'max_timestamp', 'invalid_date_count']],
]);

function table(headers: string[], rows: string[][]): string {
  const head = headers.map((item) => `<th scope="col">${escape(item)}</th>`).join('');
  const body = rows.map(([first, ...rest]) =>
    `<tr><th scope="row">${first}</th>${rest.map((item) => `<td>${item}</td>`).join('')}</tr>`
  ).join('');
  return `<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Keep absent metrics distinct from computed nulls and retain exact values in detail tables. */
function markup(value: MetricValue | undefined, t: Translate): string {
  if (!value) return absent(t);
  if (value.type === 'null') return `<span class="muted" title="${t('Computed result is undefined')}">${t('Undefined')}</span>`;
  if (value.type === 'object') {
    const items = Object.entries(value.value);
    return items.length ? table([t('Field'), t('Value')], items.map(([key, item]) => [escape(t(key)), markup(item, t)])) : `<span class="muted">${t('No values')}</span>`;
  }
  if (value.type === 'list') {
    if (!value.value.length) return `<span class="muted">${t('No values')}</span>`;
    if (value.value.every((item) => item.type === 'object')) {
      const keys = [...new Set(value.value.flatMap((item) => Object.keys(item.value)))];
      if (keys.length) return table(keys.map(t), value.value.map((item) => keys.map((key) => markup(Object.hasOwn(item.value, key) ? item.value[key] : undefined, t))));
    }
    return `<ol class="value-list">${value.value.map((item) => `<li>${markup(item, t)}</li>`).join('')}</ol>`;
  }
  return `<span class="value" title="${t(value.type)}">${escape(text(value, t))}</span>`;
}

function rateMarkup(value: MetricValue | undefined, t: Translate): string {
  const rate = numeric(value);
  return rate === undefined ? markup(value, t) : percentage.format(rate);
}

function parametersMarkup(parameters: Record<string, unknown>, t: Translate): string {
  return Object.entries(parameters).map(([key, value]) =>
    `<span title="${escape(key)}">${escape(t(key))}</span>: <code>${escape(typeof value === 'boolean' ? t(String(value)) : JSON.stringify(value) ?? String(value))}</code>`
  ).join('<br>') || '—';
}

function metricTable(rows: readonly ProfileResult[], t: Translate): string {
  return table([t('Metric'), t('Value'), t('Parameters')], rows.map((row) => [
    `<span title="${escape(row.metric)}">${escape(label(row.metric, t))}</span>`,
    row.metric === 'profiling_type' && row.value.type === 'string' ? escape(t(row.value.value)) : markup(row.value, t),
    parametersMarkup(row.parameters, t),
  ]));
}

function typeDistribution(value: MetricValue | undefined, t: Translate): string {
  if (value?.type !== 'object') return '';
  const types = Object.entries(value.value).flatMap(([role, count], index) => {
    const size = numeric(count);
    const hue = (206 + index * 137) % 360;
    return size !== undefined && size > 0 ? [{ role, count, size, hue }] : [];
  });
  if (!types.length) return '';
  const peak = types.reduce((max, type) => Math.max(max, type.size), 0);
  return `<div class="type-distribution"><span class="type-heading">${t('Column types')}</span>
    <div class="type-track" aria-hidden="true">${types.map(({ size, hue }) => `<span style="--share:${size / peak};--type-hue:${hue}"></span>`).join('')}</div>
    <ul class="type-legend">${types.map(({ role, count, hue }) => `<li style="--type-hue:${hue}"><span>${escape(t(role))}</span> ${markup(count, t)}</li>`).join('')}</ul></div>`;
}

function missingValues(columns: Map<string, ProfileResult[]>, columnLink: (name: string) => string, t: Translate): string {
  const data = [...columns].flatMap(([name, metrics]) => {
    const values = new Map(metrics.map((row) => [row.metric, row.value]));
    const count = values.get('missing_count') ?? values.get('null_count');
    const rate = values.get('missing_rate');
    return count || rate ? [{ name, count, rate, ratio: numeric(rate) }] : [];
  });
  if (!data.length) return `<p class="muted">${t('Missing-value metrics were not supplied.')}</p>`;
  data.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1));
  const rows = data.map(({ name, count, rate }) => [columnLink(name), markup(count, t), rateMarkup(rate, t)]);
  const bars = data.flatMap(({ name, ratio }) => ratio !== undefined && ratio >= 0 && ratio <= 1 ?
    [`<li><span class="bar-label" title="${escape(name)}">${columnLink(name)}</span><span class="track"><span style="width:${ratio * 100}%"></span></span><span>${percentage.format(ratio)}</span></li>`] : []);
  return `${bars.length ? `<figure class="chart coverage"><figcaption>${t('Missing values by column')}</figcaption><ul class="bars">${bars.join('')}</ul></figure>` : ''}<details class="raw"><summary>${t('Column counts')}</summary>${table([t('Column'), t('Missing'), t('Missing rate')], rows)}</details>`;
}

function coefficient(value: MetricValue, amount: number, t: Translate): string {
  return `<span class="coefficient${amount < 0 ? ' negative' : ''}" style="--strength:${Math.min(1, Math.abs(amount))}" title="${escape(text(value, t))}">${shortNumber.format(amount)}</span>`;
}

function pairwise(rows: ProfileResult[], prefix: string, columnLink: (name: string) => string, t: Translate): string {
  if (!rows.length) return `<p class="muted">${t('Pairwise metrics were not supplied.')}</p>`;
  const methods = new Map<string, ProfileResult[]>();
  for (const row of rows) {
    if (!methods.has(row.metric)) methods.set(row.metric, []);
    methods.get(row.metric)!.push(row);
  }
  const ordered = [...methods].sort(([a], [b]) => Number(b === 'auto_correlation') - Number(a === 'auto_correlation'));
  const matrices = ordered.map(([method, metrics], index) => {
    const name = escape(label(method, t));
    const symmetric = correlations.has(method);
    const names = [...new Set(metrics.flatMap((row) => row.columns))];
    const cells = new Map(metrics.map((row) => [JSON.stringify(row.columns), row.value]));
    const matrix = table([t('Column'), ...names], names.map((name) => [columnLink(name), ...names.map((other) => {
      const value = cells.get(JSON.stringify([name, other])) ?? (symmetric ? cells.get(JSON.stringify([other, name])) : undefined);
      const number = numeric(value);
      return value && number !== undefined && symmetric
        ? coefficient(value, number, t)
        : markup(value, t);
    })]));
    return `<details class="correlation-method" id="${prefix}-correlation-${index}" name="${prefix}-correlation"${index === 0 ? ' open' : ''}><summary title="${escape(method)}">${name}</summary>
      <figure class="chart matrix" aria-label="${name}">${matrix}<details class="raw" id="${prefix}-correlation-${index}-exact"><summary>${t('Exact pairwise values')}</summary>${table([t('Column pair'), t('Value'), t('Parameters')], metrics.map((row) => [escape(row.columns.join(' / ')), markup(row.value, t), parametersMarkup(row.parameters, t)]))}</details></figure></details>`;
  }).join('');
  return `<div class="correlation-methods">${matrices}</div>`;
}

function renderTable(name: string, rows: readonly ProfileResult[], index: number, t: Translate): string {
  const pairs = rows.filter((row) => row.columns.length === 2);
  const tableRows = rows.filter((row) => !row.columns.length);
  const values = new Map(tableRows.map((row) => [row.metric, row.value]));
  const columns = new Map<string, ProfileResult[]>();
  for (const row of rows.filter((row) => row.columns.length === 1)) {
    if (!columns.has(row.columns[0])) columns.set(row.columns[0], []);
    columns.get(row.columns[0])!.push(row);
  }
  // Positional anchors are safe and unique even when source names contain punctuation or markup.
  const prefix = `table-${index}`;
  const columnIndexes = new Map([...columns.keys()].map((column, i) => [column, i]));
  const columnLink = (column: string) => {
    const i = columnIndexes.get(column);
    return i === undefined ? escape(column) : `<a class="column-link" href="#${prefix}-column-${i}">${escape(column)}</a>`;
  };
  const missingCount = values.get('missing_cell_count');
  const missingRate = values.get('missing_cell_rate');
  const missingPercent = missingRate && rateMarkup(missingRate, t);
  const overview: [key: string, value: string, note?: string][] = [
    ['Rows', markup(values.get('row_count'), t)], ['Columns', markup(values.get('column_count'), t)],
    missingCount || !missingPercent
      ? ['Missing cells', markup(missingCount, t), missingPercent]
      : ['Missing-cell rate', missingPercent],
    ['Duplicate groups', markup(values.get('duplicate_group_count'), t)],
  ];
  const columnsWithMissing = values.get('columns_with_missing_count');
  if (columnsWithMissing) overview.push(['Columns with missing values', markup(columnsWithMissing, t)]);
  const memory = values.get('table_memory_bytes');
  if (memory) overview.push(['Table memory (bytes)', markup(memory, t)]);
  const variables = [...columns].map(([columnName, metrics], columnIndex) => {
    const anchor = `${prefix}-column-${columnIndex}`;
    const stats = new Map(metrics.map((row) => [row.metric, row.value]));
    const profilingType = stats.get('profiling_type');
    const role = profilingType?.type === 'string' ? profilingType.value : undefined;
    const missingKey = stats.has('missing_count') ? 'missing_count' : 'null_count';
    const specific = summariesByRole.get(role ?? '') ?? ['min', 'max', 'mean', 'median'];
    const summary = ['observation_count', 'present_count', missingKey, 'missing_rate', 'distinct_count', ...specific]
      .filter((key) => stats.has(key))
      .map((key) => {
        const value = stats.get(key);
        return `<div><dt>${escape(label(key, t))}</dt><dd>${key === 'missing_rate' ? rateMarkup(value, t) : markup(value, t)}</dd></div>`;
      }).join('');
    const type = profilingType ?? stats.get('declared_type');
    return `<details class="column" id="${anchor}">
        <summary>${escape(columnName)} <span class="type">${type ? escape(t(text(type, t))) : t('Type not supplied')}</span></summary>
        ${summary ? `<dl class="column-stats">${summary}</dl>` : ''}
        ${columnCharts(metrics, stats, role, anchor, t)}
        <details class="raw" id="${anchor}-exact"><summary>${t('All {count} column metrics · exact values and parameters').replace('{count}', String(metrics.length))}</summary>${metricTable(metrics, t)}</details>
      </details>`;
  }).join('');
  const sectionIndex = [
    ['Variables', `${prefix}-section-1`], ['Correlations', `${prefix}-section-2`],
    ['Missing values', `${prefix}-section-3`], ['Table details', `${prefix}-section-4`],
  ].map(([heading, id]) => `<a href="#${id}">${t(heading)}</a>`);
  return `<section id="${prefix}"><h2>${escape(name)}</h2>
<dl class="overview">${overview.map(([key, value, note]) => `<div><dt>${t(key)}</dt><dd>${value}${note ? `<span class="overview-note">${note}</span>` : ''}</dd></div>`).join('')}</dl>
${typeDistribution(values.get('column_type_counts'), t)}
<nav class="index" aria-label="${escape(name)} ${t('report sections')}">${sectionIndex.join('')}</nav>
<div class="report-section" id="${prefix}-section-1"><h3>${t('Variables')} <span class="muted">· ${columns.size} ${t('profiled')}</span></h3>${columns.size ? `<nav aria-label="${escape(name)} ${t('columns')}">${[...columns.keys()].map((key, i) => `<a href="#${prefix}-column-${i}">${escape(key)}</a>`).join('')}</nav>${variables}` : `<p class="muted">${t('Single-column metrics were not supplied.')}</p>`}</div>
<div class="report-section" id="${prefix}-section-2"><h3>${t('Correlations and pairwise metrics')}</h3>${pairwise(pairs, prefix, columnLink, t)}</div>
<div class="report-section" id="${prefix}-section-3"><h3>${t('Missing values')}</h3>${missingValues(columns, columnLink, t)}</div>
<div class="report-section" id="${prefix}-section-4"><h3>${t('Table details')}</h3>${tableRows.length ? metricTable(tableRows, t) : `<p class="muted">${t('Table-level metrics were not supplied.')}</p>`}</div></section>`;
}

/** Render protocol-v1 profiling results as a standalone, offline HTML document. */
export function renderReport(results: readonly ProfileResult[], options: ReportOptions = {}): string {
  // Validate the document inputs once before composing the table sections.
  if (!Array.isArray(results)) throw new TypeError('results must be an array of ProfileResult');
  if (!isRecord(options) || Object.keys(options).some((key) => !['title', 'theme', 'language'].includes(key)) ||
      (options.title !== undefined && typeof options.title !== 'string') ||
      (options.theme !== undefined && (typeof options.theme !== 'string' || !['light', 'dark', 'auto'].includes(options.theme))) ||
      (options.language !== undefined && (typeof options.language !== 'string' || !['zh-CN', 'en-US'].includes(options.language)))) throw new TypeError('Invalid report options');
  const language = options.language ?? 'zh-CN';
  const t: Translate = (value) => language === 'zh-CN' && Object.hasOwn(chinese, value) ? chinese[value as keyof typeof chinese] : value;
  const tables = new Map<string, ProfileResult[]>();
  for (const row of results) {
    validateResult(row);
    if (!tables.has(row.table_name)) tables.set(row.table_name, []);
    tables.get(row.table_name)!.push(row);
  }
  const sections = [...tables].map(([name, rows], index) => renderTable(name, rows, index, t)).join('');
  const title = options.title ?? t('Data profile');
  return `<!doctype html><html lang="${language}" data-theme="${options.theme ?? 'light'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><style>${css}</style></head>
<body><header>${title === t('Data profiling report') ? '' : `<div class="eyebrow">${t('Data profiling report')}</div>`}<h1>${escape(title)}</h1>
<p class="subtitle">${tables.size} ${t(tables.size === 1 ? 'table' : 'tables')} · ${new Set(results.map((row) => row.metric)).size} ${t('metric IDs')} · ${results.length} ${t('result records')} · ${t('Protocol v1')}</p>
${tables.size > 1 ? `<nav aria-label="${t('Tables')}">${[...tables.keys()].map((name, i) => `<a href="#table-${i}">${escape(name)}</a>`).join('')}</nav>` : ''}
</header><main>${sections || `<p class="muted">${t('No profiling results were supplied.')}</p>`}</main>
<footer>${t('Rendered from supplied profiling results. “Not supplied” indicates an absent metric; “Undefined” indicates a computed null.')}
${t('Chart geometry uses approximate numbers; exact values and parameters are available in the detail tables.')}</footer>
</body></html>`;
}
