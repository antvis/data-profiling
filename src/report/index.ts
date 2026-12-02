import type { MetricValue, ProfileResult } from '../types.js';
import { barChart, columnCharts, coordinate, gapsFor, xyChart } from './charts.js';
import type { ReportRow, ReportRun, ReportTableData } from './data.js';
import { escape, label, numeric, shortNumber, text } from './format.js';
import { chinese, type Translate } from './language.js';
import { css } from './styles.js';
import { indexTableData, isRecord, validateResult, validateRun } from './validation.js';
export { collectReportData } from './data.js';
export type { ReportDataOptions, ReportRow, ReportRun, ReportTableData } from './data.js';

export interface ReportOptions {
  title?: string;
  theme?: 'light' | 'dark' | 'auto';
  language?: 'zh-CN' | 'en-US';
  tableData?: readonly ReportTableData[];
  run?: ReportRun;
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

function typeDistribution(value: MetricValue | undefined, columns: Map<string, ProfileResult[]>, t: Translate): string {
  const inferred = new Map<string, number>();
  if (value?.type !== 'object') {
    for (const metrics of columns.values()) {
      const role = metrics.find((row) => row.metric === 'profiling_type')?.value;
      if (role?.type === 'string') inferred.set(role.value, (inferred.get(role.value) ?? 0) + 1);
    }
  }
  const counts = value?.type === 'object' ? Object.entries(value.value) :
    [...inferred].map(([role, count]): [string, MetricValue] => [role, { type: 'number', value: count }]);
  const types = counts.flatMap(([role, count], index) => {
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

function duplicateSizes(value: MetricValue | undefined, t: Translate): string {
  if (value?.type !== 'list') return '';
  const counts = new Map<string, number>();
  for (const size of value.value) {
    if ((numeric(size) ?? 0) < 2) continue;
    const key = text(size, t);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (!counts.size) return '';
  const items = [...counts].map(([size, amount]) => ({
    name: t('{count} rows').replace('{count}', size), amount, detail: String(amount),
  }));
  const note = items.length > 12 ? t('Row counts per group are in the table details.') : t('Bar length shows the number of groups.');
  return barChart(items.slice(0, 12), t('Duplicate groups by size'), `<p class="chart-note">${note}</p>`, t);
}

/** Surface statistical observations only when the supplied metrics support them. */
function observations(columns: Map<string, ProfileResult[]>, duplicates: MetricValue | undefined,
    pairs: readonly RankedPair[], columnLink: (name: string) => string, t: Translate): string {
  const rows: string[][] = [];
  if ((numeric(duplicates) ?? 0) > 0) rows.push([t('Whole table'), label('duplicate_group_count', t), markup(duplicates, t)]);
  for (const [name, metrics] of columns) {
    const values = new Map(metrics.map((row) => [row.metric, row.value]));
    const link = columnLink(name);
    for (const [metric, description] of [
      ['missing_count', 'Missing values'], ['infinity_count', 'Infinite values'],
      ['invalid_date_count', 'Invalid dates'], ['truncated_image_count', 'Truncated images'],
    ]) {
      const value = values.get(metric) ?? (metric === 'missing_count' ? values.get('null_count') : undefined);
      if ((numeric(value) ?? 0) > 0) rows.push([link, t(description), markup(value, t)]);
    }
    if (numeric(values.get('distinct_count')) === 1) rows.push([link, t('One distinct non-missing value'), markup(values.get('distinct_count'), t)]);
    const type = values.get('profiling_type');
    if (type?.type === 'string' && ['Categorical', 'Text'].includes(type.value) && (numeric(values.get('distinct_count')) ?? 0) > 50) {
      rows.push([link, t('High cardinality (>50 distinct values)'), markup(values.get('distinct_count'), t)]);
    }
    const skew = numeric(values.get('skewness'));
    if (skew !== undefined && Math.abs(skew) >= 1) rows.push([link, t('Skewed distribution (absolute skewness ≥1)'), shortNumber.format(skew)]);
    const imbalance = numeric(values.get('category_imbalance_score'));
    if (imbalance !== undefined && imbalance >= 0.5) rows.push([link, t('Category imbalance (score ≥0.5)'), shortNumber.format(imbalance)]);
  }
  for (const { row, amount } of pairs.slice(0, 8)) {
    if (Math.abs(amount) < 0.9) break;
    rows.push([row.columns.map(columnLink).join(' × '),
      `${t('Strong association (absolute coefficient ≥0.9)')} · ${escape(label(row.metric, t))}`,
      coefficient(row.value, amount, t)]);
  }
  return rows.length ? table([t('Target'), t('Observation'), t('Value')], rows) : `<p class="muted">${t('No quality observations available from the supplied metrics.')}</p>`;
}

function missingValues(columns: Map<string, ProfileResult[]>, rowCount: MetricValue | undefined,
    columnLink: (name: string) => string, t: Translate): string {
  const data: { name: string; count?: MetricValue; rate?: number }[] = [];
  for (const [name, metrics] of columns) {
    const values = new Map(metrics.map((row) => [row.metric, row.value]));
    const count = values.get('missing_count') ?? values.get('null_count');
    const total = numeric(values.get('observation_count') ?? rowCount);
    const missing = numeric(count);
    const rate = numeric(values.get('missing_rate')) ?? (missing !== undefined && total !== undefined && total > 0 ? missing / total : undefined);
    if (count || rate !== undefined) data.push({ name, count, rate });
  }
  if (!data.length) return `<p class="muted">${t('Missing-value metrics were not supplied.')}</p>`;
  data.sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  const rows = data.map(({ name, count, rate }) => [columnLink(name), markup(count, t), rate === undefined ? absent(t) : percentage.format(rate)]);
  const bars = data.flatMap(({ name, rate }) => rate !== undefined && rate >= 0 && rate <= 1 ?
    [`<li><span class="bar-label" title="${escape(name)}">${columnLink(name)}</span><span class="track"><span style="width:${rate * 100}%"></span></span><span>${percentage.format(rate)}</span></li>`] : []);
  return `${bars.length ? `<figure class="chart coverage"><figcaption>${t('Missing values by column')}</figcaption><ul class="bars">${bars.join('')}</ul></figure>` : ''}<details class="raw"><summary>${t('Column counts')}</summary>${table([t('Column'), t('Missing'), t('Missing rate')], rows)}</details>`;
}

function coefficient(value: MetricValue, amount: number, t: Translate): string {
  return `<span class="coefficient${amount < 0 ? ' negative' : ''}" style="--strength:${Math.min(1, Math.abs(amount))}" title="${escape(text(value, t))}">${shortNumber.format(amount)}</span>`;
}

interface RankedPair { row: ProfileResult; amount: number }

function rankPairs(rows: readonly ProfileResult[]): RankedPair[] {
  const pairs = new Map<string, RankedPair>();
  for (const row of rows) {
    const amount = numeric(row.value);
    if (!correlations.has(row.metric) || row.columns[0] === row.columns[1] || amount === undefined) continue;
    const key = JSON.stringify([...row.columns].sort());
    const previous = pairs.get(key);
    if (!previous || Math.abs(amount) > Math.abs(previous.amount)) pairs.set(key, { row, amount });
  }
  return [...pairs.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

function pairwise(rows: ProfileResult[], ranked: readonly RankedPair[], prefix: string, columnLink: (name: string) => string, t: Translate): string {
  if (!rows.length) return `<p class="muted">${t('Pairwise metrics were not supplied.')}</p>`;
  const methods = new Map<string, ProfileResult[]>();
  for (const row of rows) {
    if (!methods.has(row.metric)) methods.set(row.metric, []);
    methods.get(row.metric)!.push(row);
  }
  const strongest = ranked.slice(0, 8);
  const ranking = strongest.length ? `<div class="strongest-pairs"><h4>${t('Strongest pairs')}</h4>${table([t('Column pair'), t('Method'), t('Value')], strongest.map(({ row, amount }) => [
    row.columns.map(columnLink).join(' × '), escape(label(row.metric, t)), coefficient(row.value, amount, t),
  ]))}<p class="chart-note">${t('Each pair shows its highest absolute coefficient among the reported methods.')}</p></div>` : '';
  const ordered = [...methods].sort(([a], [b]) => Number(b === 'auto_correlation') - Number(a === 'auto_correlation'));
  const matrices = ordered.map(([method, metrics], index) => {
    const name = escape(label(method, t));
    const names = [...new Set(metrics.flatMap((row) => row.columns))];
    const cells = new Map<string, MetricValue>();
    for (const row of metrics) {
      cells.set(JSON.stringify(row.columns), row.value);
      cells.set(JSON.stringify([...row.columns].reverse()), row.value);
    }
    const matrix = table([t('Column'), ...names], names.map((name) => [columnLink(name), ...names.map((other) => {
      const value = cells.get(JSON.stringify([name, other]));
      const number = numeric(value);
      return value && number !== undefined && correlations.has(method)
        ? coefficient(value, number, t)
        : markup(value, t);
    })]));
    return `<details class="correlation-method" id="${prefix}-correlation-${index}" name="${prefix}-correlation"${index === 0 ? ' open' : ''}><summary title="${escape(method)}">${name}</summary>
      <figure class="chart matrix" aria-label="${name}">${matrix}<details class="raw" id="${prefix}-correlation-${index}-exact"><summary>${t('Exact pairwise values')}</summary>${table([t('Column pair'), t('Value'), t('Parameters')], metrics.map((row) => [escape(row.columns.join(' / ')), markup(row.value, t), parametersMarkup(row.parameters, t)]))}</details></figure></details>`;
  }).join('');
  return `${ranking}<div class="correlation-methods">${matrices}</div>`;
}

function previewCells(values: readonly (string | null)[], t: Translate): string[] {
  return values.map((value) => value === null ? `<span class="muted">${t('Missing cell')}</span>` :
    `<span class="value">${escape(value || t('(empty string)'))}</span>`);
}

function rowSamples(data: ReportTableData, prefix: string, t: Translate): string {
  if (!data.head.length) return `<p class="muted">${t('No rows to preview.')}</p>`;
  const headers = [t('Row'), ...data.columns];
  const rows = (sample: readonly ReportRow[]) => table(headers, sample.map(({ position, values }) =>
    [String(position), ...previewCells(values, t)]));
  return `<details class="sample-rows" id="${prefix}-sample-head" open><summary>${t('First {count} rows').replace('{count}', String(data.head.length))}</summary>${rows(data.head)}</details>
    ${data.tail.length ? `<details class="sample-rows" id="${prefix}-sample-tail"><summary>${t('Last {count} rows').replace('{count}', String(data.tail.length))}</summary>${rows(data.tail)}</details>` : ''}
    <p class="chart-note">${t('Long cell values are shortened to 240 characters.')}</p>`;
}

function duplicateRows(data: ReportTableData, t: Translate): string {
  if (!data.duplicates.length) return `<p class="muted">${t('No duplicate rows.')}</p>`;
  return `<h4>${t('Most frequent duplicate groups')}</h4>
    ${table([t('Occurrences'), ...data.columns], data.duplicates.map(({ count, values }) => [escape(count), ...previewCells(values, t)]))}
    <p class="chart-note">${t('Up to 10 groups, ordered by occurrence count. Long cell values are shortened to 240 characters.')}</p>`;
}

function plottedRows(data: ReportTableData, t: Translate): string {
  if (data.plotRows.length === data.rowCount) return t('Plot sample includes all {count} rows.').replace('{count}', String(data.rowCount));
  return t('{shown} of {count} rows plotted.').replace('{shown}', String(data.plotRows.length)).replace('{count}', String(data.rowCount));
}

function missingPatterns(data: ReportTableData, t: Translate): string {
  if (!data.plotRows.length || !data.columns.length) return '';
  const marks = data.plotRows.map(({ position, values }, i) => {
    const path = values.flatMap((value, col) => value === null ? [`M${col} ${i}h1v1h-1z`] : []).join('');
    return `<g><title>${t('Row')} ${position}</title><rect width="${data.columns.length}" height="1" y="${i}" fill="transparent"/><path d="${path}"/></g>`;
  }).join('');
  const names = data.columns.map((column) => `<span title="${escape(column)}">${escape(column)}</span>`).join('');
  const mask = `<figure class="chart missing-pattern"><figcaption>${t('Missing locations')}</figcaption>
    <div class="mask-scroll" tabindex="0" aria-label="${t('Missing locations')}">
      <div class="mask-grid" style="--mask-columns:${data.columns.length}"><div class="mask-names">${names}</div>
        <svg class="mask-rows" viewBox="0 0 ${data.columns.length} ${data.plotRows.length}" preserveAspectRatio="none" role="img" aria-label="${t('Missing cells by row and column')}">${marks}</svg>
      </div>
    </div>
    <p class="chart-note">${plottedRows(data, t)} <span class="missing-key">${t('Missing cell')}</span></p></figure>`;
  const heatmap = data.missingCorrelation;
  const values = heatmap.columns.length < 2 ? `<p class="muted">${t('At least two columns must contain both present and missing values.')}</p>` :
    `${table([t('Column'), ...heatmap.columns], heatmap.columns.map((name, i) => [
      escape(name), ...heatmap.coefficients[i].map((value) => value === null ? markup({ type: 'null', value }, t) : coefficient({ type: 'number', value }, value, t)),
    ]))}
    <p class="chart-note">${t('Calculated from all rows. Positive values indicate that columns tend to be missing together.')}</p>
    ${heatmap.columnCount > heatmap.columns.length ? `<p class="chart-note">${t('Showing {shown} of {count} columns with both present and missing values.').replace('{shown}', String(heatmap.columns.length)).replace('{count}', String(heatmap.columnCount))}</p>` : ''}`;
  return `${mask}<figure class="chart missing-correlation"><figcaption>${t('Missingness correlation')}</figcaption>${values}</figure>`;
}

function interactions(data: ReportTableData, ranked: readonly RankedPair[], prefix: string, t: Translate): string {
  const numeric = new Set(data.numericColumns);
  const indices = new Map(data.columns.map((name, i) => [name, i]));
  const seen = new Set<string>();
  const charts: { caption: string; chart: string }[] = [];
  const plot = (a: string, b: string) => {
    const key = JSON.stringify([a, b].sort());
    if (seen.has(key)) return;
    seen.add(key);
    const i = indices.get(a)!, j = indices.get(b)!;
    const points = data.plotRows.flatMap(({ position, values }) => {
      const x = coordinate(values[i]), y = coordinate(values[j]);
      return x === undefined || y === undefined ? [] : [{ x, y, xLabel: values[i]!, yLabel: values[j]!, position }];
    });
    const chart = xyChart(points, a, b, t);
    if (chart) charts.push({ caption: `${a} × ${b}`, chart });
  };
  for (const { row } of ranked) {
    if (charts.length >= 12) break;
    if (row.columns.every((name) => numeric.has(name))) plot(row.columns[0], row.columns[1]);
  }
  for (let i = 0; i < data.numericColumns.length && charts.length < 12; i++) {
    for (let j = i + 1; j < data.numericColumns.length && charts.length < 12; j++) plot(data.numericColumns[i], data.numericColumns[j]);
  }
  if (!charts.length) return '';
  return `<p class="section-note">${plottedRows(data, t)} ${t('Only rows with two finite values appear in each plot.')}</p>
    ${charts.map(({ caption, chart }, i) => `<details class="row-plot" id="${prefix}-interaction-${i}" name="${prefix}-interactions"${i === 0 ? ' open' : ''}><summary>${escape(caption)}</summary>${chart}</details>`).join('')}
    ${charts.length === 12 ? `<p class="chart-note">${t('Up to 12 pairs are shown, prioritizing stronger correlations.')}</p>` : ''}`;
}

function timeSeries(data: ReportTableData, columns: Map<string, ProfileResult[]>, prefix: string, t: Translate): string {
  if (!data.timeIndex) return '';
  const index = data.columns.indexOf(data.timeIndex.column);
  const candidates = data.numericColumns.filter((name) => name !== data.timeIndex!.column);
  const assigned = candidates.filter((name) => columns.get(name)?.some((row) => row.metric === 'profiling_type' && row.value.value === 'TimeSeries'));
  const charts = (assigned.length ? assigned : candidates).flatMap((name, i) => {
    const field = data.columns.indexOf(name);
    const points = data.plotRows.flatMap(({ values }) => {
      const x = coordinate(values[index], data.timeIndex!.kind === 'date');
      const y = coordinate(values[field]);
      return x === undefined ? [] : [{ x, y, xLabel: values[index]!, yLabel: values[field] ?? undefined }];
    }).sort((a, b) => a.x - b.x);
    const gaps = gapsFor(columns.get(name)?.find((row) => row.metric === 'gap_endpoints')?.value, t);
    const chart = xyChart(points, data.timeIndex!.column, name, t, gaps);
    return chart ? [{ name, chart, i }] : [];
  });
  if (!charts.length) return '';
  return `<p class="section-note">${plottedRows(data, t)}</p>${charts.map(({ name, chart, i }, index) => `<details class="row-plot" id="${prefix}-series-${i}" name="${prefix}-series"${index === 0 ? ' open' : ''}><summary>${escape(name)}</summary>${chart}</details>`).join('')}`;
}

function reproduce(run: ReportRun, t: Translate): string {
  const fields = [
    [t('Generated at'), `<time datetime="${escape(run.generatedAt)}">${escape(run.generatedAt)}</time>`],
    [t('Library version'), escape(run.libraryVersion)],
  ];
  if (run.durationMs !== undefined) fields.push([t('Duration'), `${shortNumber.format(run.durationMs)} ms`]);
  const configuration = run.configuration && JSON.stringify(run.configuration, null, 2);
  return `<section class="report-section reproduction" id="reproduction"><h2>${t('Reproduction')}</h2>
    ${table([t('Field'), t('Value')], fields)}
    ${configuration ? `<details class="raw" id="reproduction-config"><summary>${t('Profiling configuration')}</summary><pre>${escape(configuration)}</pre></details>` : ''}</section>`;
}

/** Render one table from validated records and optional row context. */
function renderTable(
  name: string, rows: readonly ProfileResult[], index: number, data: ReportTableData | undefined,
  run: ReportRun | undefined, t: Translate,
): string {
  const pairs = rows.filter((row) => row.columns.length === 2);
  const ranked = rankPairs(pairs);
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
  const missingRate = numeric(values.get('missing_cell_rate'));
  const missingPercent = missingRate === undefined ? undefined : percentage.format(missingRate);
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
  const duplicates = duplicateSizes(values.get('duplicate_group_row_count'), t) + (data ? duplicateRows(data, t) : '');
  // Row-based views require the optional context collected separately from the metric records.
  const scatter = data ? interactions(data, ranked, prefix, t) : '';
  const trends = data ? timeSeries(data, columns, prefix, t) : '';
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
        const rate = key === 'missing_rate' ? numeric(value) : undefined;
        return `<div><dt>${escape(label(key, t))}</dt><dd>${rate === undefined ? markup(value, t) : percentage.format(rate)}</dd></div>`;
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
    ['Observations', `${prefix}-section-0`], ['Variables', `${prefix}-section-1`],
    ...(scatter ? [['Interactions', `${prefix}-interactions`]] : []),
    ['Correlations', `${prefix}-section-2`],
    ...(trends ? [['Time series', `${prefix}-time-series`]] : []),
    ['Missing values', `${prefix}-section-3`],
    ...(data ? [['Sample rows', `${prefix}-samples`]] : []),
    ...(duplicates ? [['Duplicate data', `${prefix}-duplicates`]] : []),
    ['Table details', `${prefix}-section-4`], ...(run ? [['Reproduction', 'reproduction']] : []),
  ].map(([heading, id]) => `<a href="#${id}">${t(heading)}</a>`);
  return `<section id="${prefix}"><h2>${escape(name)}</h2>
<dl class="overview">${overview.map(([key, value, note]) => `<div><dt>${t(key)}</dt><dd>${value}${note ? `<span class="overview-note">${note}</span>` : ''}</dd></div>`).join('')}</dl>
${typeDistribution(values.get('column_type_counts'), columns, t)}
<nav class="index" aria-label="${escape(name)} ${t('report sections')}">${sectionIndex.join('')}</nav>
<div class="report-section" id="${prefix}-section-0"><h3>${t('Data quality observations')}</h3>${observations(columns, values.get('duplicate_group_count'), ranked, columnLink, t)}</div>
<div class="report-section" id="${prefix}-section-1"><h3>${t('Variables')} <span class="muted">· ${columns.size} ${t('profiled')}</span></h3>${columns.size ? `<nav aria-label="${escape(name)} ${t('columns')}">${[...columns.keys()].map((key, i) => `<a href="#${prefix}-column-${i}">${escape(key)}</a>`).join('')}</nav>${variables}` : `<p class="muted">${t('Single-column metrics were not supplied.')}</p>`}</div>
${scatter ? `<div class="report-section" id="${prefix}-interactions"><h3>${t('Interactions')}</h3>${scatter}</div>` : ''}
<div class="report-section" id="${prefix}-section-2"><h3>${t('Correlations and pairwise metrics')}</h3>${pairwise(pairs, ranked, prefix, columnLink, t)}</div>
${trends ? `<div class="report-section" id="${prefix}-time-series"><h3>${t('Time series')}</h3>${trends}</div>` : ''}
<div class="report-section" id="${prefix}-section-3"><h3>${t('Missing values')}</h3>${missingValues(columns, values.get('row_count'), columnLink, t)}${data ? missingPatterns(data, t) : ''}</div>
${data ? `<div class="report-section" id="${prefix}-samples"><h3>${t('Sample rows')}</h3>${rowSamples(data, prefix, t)}</div>` : ''}
${duplicates ? `<div class="report-section" id="${prefix}-duplicates"><h3>${t('Duplicate data')}</h3>${duplicates}</div>` : ''}
<div class="report-section" id="${prefix}-section-4"><h3>${t('Table details')}</h3>${tableRows.length ? metricTable(tableRows, t) : `<p class="muted">${t('Table-level metrics were not supplied.')}</p>`}</div></section>`;
}

/** Render protocol-v1 profiling results as a standalone, offline HTML document. */
export function renderReport(results: readonly ProfileResult[], options: ReportOptions = {}): string {
  // Validate the document inputs once before composing the table sections.
  if (!Array.isArray(results)) throw new TypeError('results must be an array of ProfileResult');
  if (!isRecord(options) || Object.keys(options).some((key) => !['title', 'theme', 'language', 'tableData', 'run'].includes(key)) ||
      (options.title !== undefined && typeof options.title !== 'string') ||
      (options.theme !== undefined && (typeof options.theme !== 'string' || !['light', 'dark', 'auto'].includes(options.theme))) ||
      (options.language !== undefined && (typeof options.language !== 'string' || !['zh-CN', 'en-US'].includes(options.language)))) throw new TypeError('Invalid report options');
  const run = options.run;
  if (run !== undefined) validateRun(run);
  const tableData = indexTableData(options.tableData === undefined ? [] : options.tableData);
  const language = options.language ?? 'zh-CN';
  const t: Translate = (value) => language === 'zh-CN' && Object.hasOwn(chinese, value) ? chinese[value as keyof typeof chinese] : value;
  const tables = new Map<string, ProfileResult[]>();
  for (const row of results) {
    validateResult(row);
    if (!tables.has(row.table_name)) tables.set(row.table_name, []);
    tables.get(row.table_name)!.push(row);
  }
  const sections = [...tables].map(([name, rows], index) => renderTable(name, rows, index, tableData.get(name), run, t)).join('');
  const title = options.title ?? t('Data profile');
  return `<!doctype html><html lang="${language}" data-theme="${options.theme ?? 'light'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><style>${css}</style></head>
<body><header>${title === t('Data profiling report') ? '' : `<div class="eyebrow">${t('Data profiling report')}</div>`}<h1>${escape(title)}</h1>
<p class="subtitle">${tables.size} ${t(tables.size === 1 ? 'table' : 'tables')} · ${new Set(results.map((row) => row.metric)).size} ${t('metric IDs')} · ${results.length} ${t('result records')} · ${t('Protocol v1')}</p>
${tables.size > 1 ? `<nav aria-label="${t('Tables')}">${[...tables.keys()].map((name, i) => `<a href="#table-${i}">${escape(name)}</a>`).join('')}</nav>` : ''}
</header><main>${sections || `<p class="muted">${t('No profiling results were supplied.')}</p>`}${run ? reproduce(run, t) : ''}</main>
<footer>${t('Rendered from supplied profiling results. “Not supplied” indicates an absent metric; “Undefined” indicates a computed null.')}
${t('Chart geometry uses approximate numbers; exact values and parameters are available in the detail tables.')}</footer>
</body></html>`;
}
