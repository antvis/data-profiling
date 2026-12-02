import {
  floatingPointByteWidth,
  integerByteWidth,
  quoteIdentifier,
  readRows,
  temporalKind,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import { COLUMN_MEMORY_BYTES, MEAN_ROW_MEMORY_BYTES, TABLE_MEMORY_BYTES } from './dictionary.js';
import type { MetricValue } from '../types.js';
import { integer, number } from './values.js';

function columnBytes(type: string, rows: bigint, nullable: boolean): bigint {
  type = type.toUpperCase();
  const integerWidth = integerByteWidth(type);
  if (integerWidth !== undefined && integerWidth <= 8) return rows * BigInt(nullable ? 8 : integerWidth);
  const floatWidth = floatingPointByteWidth(type);
  if (floatWidth !== undefined) return rows * BigInt(floatWidth);
  const temporal = temporalKind(type);
  if (temporal === 'timestamp' || temporal === 'timestamptz') return rows * 8n;
  if (type === 'BOOLEAN' && !nullable) return rows;
  // Object-backed columns use one 64-bit reference per row.
  return 8n * rows;
}

export async function memoryStatistics(
  connection: DuckDBConnection,
  source: string,
  columns: readonly DuckDBColumn[],
  emit: (metric: string, columns: string[], value: MetricValue) => void,
) {
  // Only fixed-width integers and booleans use different estimates when nullable.
  const counts = ['count(*)::VARCHAR AS n'];
  columns.forEach(({ name, type }, index) => {
    const width = integerByteWidth(type);
    if (type.toUpperCase() === 'BOOLEAN' || (width !== undefined && width <= 8)) {
      counts.push(`count(${quoteIdentifier(name)})::VARCHAR AS n${index}`);
    }
  });
  const [stats] = await readRows(connection, `SELECT ${counts.join(', ')} FROM ${source}`);
  const rows = BigInt(String(stats.n));
  const sizes = columns.map(({ type }, index) => {
    const present = stats[`n${index}`];
    return columnBytes(type, rows, present !== undefined && BigInt(String(present)) !== rows);
  });
  const indexBytes = 132n;
  let total = indexBytes;
  sizes.forEach((size, index) => {
    total += size;
    emit(COLUMN_MEMORY_BYTES, [columns[index].name], integer(size + indexBytes));
  });
  emit(TABLE_MEMORY_BYTES, [], integer(total));
  emit(MEAN_ROW_MEMORY_BYTES, [], number(rows ? Number(total) / Number(rows) : 0));
}
