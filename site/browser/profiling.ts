import {
  fileFormatFromName,
  type DuckDBColumn,
  type DuckDBConnection,
  type DuckDBFileFormat,
} from 'data_profiling/duckdb';
import {
  profile,
  type MetricConfig,
  type ProfileOptions,
  type ProfileResult,
} from 'data_profiling';
import type { ReportTableData } from 'data_profiling/report';

export interface PlaygroundOptions {
  mode: 'overview' | 'detailed';
  bins: number;
  correlations: boolean;
}

export type FullProfileOptions = Pick<ProfileOptions, 'types' | 'timeIndex' | 'orderBy' | 'bins'>;

export async function profileFullDataset(file: File | undefined, options: FullProfileOptions): Promise<{
  results: ProfileResult[];
  tableData?: ReportTableData;
}> {
  const form = new FormData();
  form.set('options', JSON.stringify(options));
  if (file) form.set('dataset', file);
  const request: RequestInit & { targetAddressSpace: 'loopback' } = {
    method: 'POST',
    headers: { 'X-Data-Profiling': '1' },
    body: form,
    credentials: 'omit',
    redirect: 'error',
    targetAddressSpace: 'loopback',
  };
  let response: Response;
  try {
    response = await fetch('http://127.0.0.1:5174/api/full-profile', request);
  } catch {
    throw new Error('无法连接本机引擎。请在 site 目录运行 npm run full，再允许浏览器访问本机，或打开本机体验页。');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.results)) {
    throw new Error(typeof data?.error === 'string' ? data.error : '本机引擎返回了无法读取的结果。');
  }
  return { results: data.results, tableData: data.tableData };
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function fileFormat(file: { name: string; size: number }): DuckDBFileFormat {
  if (!file.size) throw new Error('文件为空，请选择包含数据的文件。');
  if (file.size > MAX_FILE_BYTES) throw new Error('文件超过 20 MB，请选择更小的文件。');
  const format = fileFormatFromName(file.name);
  if (!format) {
    throw new Error('支持 CSV、JSON 和 Parquet 文件。');
  }
  return format;
}

/**
 * Translate the playground settings into a profile request.
 * Pearson runs on the first 20 numeric columns to bound the browser's query size.
 */
export async function profileDataset(
  connection: DuckDBConnection,
  table: string,
  columns: readonly DuckDBColumn[],
  options: PlaygroundOptions,
): Promise<ProfileResult[]> {
  if (!columns.length) throw new Error('没有可分析的列。');
  if (!['overview', 'detailed'].includes(options.mode) || ![0, 10, 20, 30, 50].includes(options.bins) ||
      typeof options.correlations !== 'boolean') throw new Error('无效的统计配置。');
  const metrics: MetricConfig[] = [
    'row_count', 'column_count', 'missing_cell_count', 'missing_cell_rate', 'profiling_type', 'declared_type',
    'observation_count', 'present_count', 'missing_count', 'missing_rate', 'distinct_count',
    'min', 'max', 'mean', 'median', 'stddev_samp',
    { id: 'top_values', limit: 12, maxDistinctRatio: 1 },
    'numeric_histogram', 'duplicate_group_count',
  ];
  if (options.mode === 'detailed') {
    metrics.push(
      'sum', 'duplicate_count', 'min_length', 'max_length', 'quantiles',
      'distinct_rate', 'is_unique', 'columns_with_missing_count', 'all_missing_column_count',
      'is_groupable', 'is_orderable', 'variance_samp', 'cv', 'skewness', 'excess_kurtosis',
      'range', 'iqr', 'mad', 'negative_count', 'negative_rate', 'zero_count', 'zero_rate',
      'infinity_count', 'infinity_rate', 'mean_length', 'median_length',
      'min_timestamp', 'max_timestamp', 'time_span',
    );
  }
  if (options.correlations) metrics.push('pearson_r');
  return profile({ connection, table, columns, metrics, bins: options.bins, maxBins: 50, maxPearsonColumns: 20 });
}
