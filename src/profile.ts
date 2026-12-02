import {
  readTableColumns,
  validateTableSchema,
  type DuckDBColumn,
  type DuckDBConnection,
} from './duckdb.js';
import { calculateMetrics } from './metrics/index.js';
import {
  columnRole,
  selectMetrics,
  validateColumnOptions,
  validateOptions,
  validateTimeSeriesOptions,
  type ColumnWithRole,
  type ProfileOptions,
  type ProfileSettings,
} from './options.js';
import type { ProfileResult } from './types.js';

/**
 * Compute the requested statistics for a DuckDB table.
 */
export async function profile({
  connection,
  table,
  columns: suppliedColumns,
  ...options
}: ProfileOptions): Promise<ProfileResult[]> {
  if (typeof connection?.runAndReadAll !== 'function') {
    throw new Error('connection must be a DuckDB connection');
  }
  validateTableSchema(table, suppliedColumns ?? []);
  validateOptions(options);
  if (suppliedColumns) validateColumnOptions(suppliedColumns, options);

  const metrics = selectMetrics(options.metrics);
  if (!metrics.size) return [];

  const columns = await resolveProfileColumns(
    connection,
    table,
    suppliedColumns,
    options,
  );
  validateTimeSeriesOptions(columns, metrics, options.timeIndex);

  return calculateMetrics({ connection, table, columns, metrics, options });
}

async function resolveProfileColumns(
  connection: DuckDBConnection,
  table: string,
  suppliedColumns: readonly DuckDBColumn[] | undefined,
  options: ProfileSettings,
): Promise<ColumnWithRole[]> {
  const columns =
    suppliedColumns ?? (await readTableColumns(connection, table));
  if (!suppliedColumns) {
    validateTableSchema(table, columns);
    validateColumnOptions(columns, options);
  }
  return columns.map((column) => ({
    ...column,
    role: columnRole(column, options),
  }));
}
