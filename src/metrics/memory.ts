import {
  floatingPointByteWidth,
  integerByteWidth,
  isDecimalType,
  isWideIntegerType,
  quoteIdentifier,
  readRows,
  temporalKind,
  type DuckDBColumn,
  type DuckDBConnection,
} from '../duckdb.js';
import { COLUMN_MEMORY_BYTES, MEAN_ROW_MEMORY_BYTES, TABLE_MEMORY_BYTES } from './dictionary.js';
import type { MetricValue } from '../types.js';
import type { Series } from './correlations.js';
import { integer, number } from './values.js';

function columnBytes(type: string, rows: bigint, nullable: boolean, values: readonly unknown[] = []): bigint {
  type = type.toUpperCase();
  const integerWidth = integerByteWidth(type);
  if (integerWidth !== undefined && integerWidth <= 8) return rows * BigInt(nullable ? 8 : integerWidth);
  const floatWidth = floatingPointByteWidth(type);
  if (floatWidth !== undefined) return rows * BigInt(floatWidth);
  const temporal = temporalKind(type);
  if (temporal === 'timestamp' || temporal === 'timestamptz') return rows * 8n;
  if (type === 'BOOLEAN' && !nullable) return rows;
  // An object-backed estimate uses 64-bit references and a deterministic per-value representation.
  let size = 8n * rows;
  for (const value of values) {
    if (value == null) size += 16n;
    else if (temporal === 'date') size += 32n;
    else if (isDecimalType(type)) size += 104n;
    else if (isWideIntegerType(type)) size += BigInt(24 + 4 * Math.max(1, Math.ceil(BigInt(String(value)).toString(2).replace('-', '').length / 30)));
    else if (typeof value === 'boolean') size += 28n;
    else if (typeof value === 'string') {
      let width = 1, length = 0, ascii = true;
      for (const character of value) {
        const code = character.codePointAt(0)!;
        length++;
        ascii &&= code < 128;
        width = Math.max(width, code > 0xffff ? 4 : code > 255 ? 2 : 1);
      }
      size += BigInt((ascii ? 49 : 73) + length * width + width - 1);
    } else {
      size += BigInt(Buffer.byteLength(JSON.stringify(value) ?? ''));
    }
  }
  return size;
}

export async function memoryStatistics(
  connection: DuckDBConnection,
  source: string,
  columns: readonly DuckDBColumn[],
  series: readonly Series[],
  deep: boolean,
  emit: (metric: string, columns: string[], value: MetricValue) => void,
) {
  let rows: bigint;
  let sizes: bigint[];
  if (series.length) {
    rows = BigInt(series[0].values.length);
    sizes = series.map(({ type, values }) =>
      columnBytes(type, rows, values.some((value) => value == null), deep ? values : undefined),
    );
  } else {
    // Shallow estimates need a null check only for fixed-width integers and booleans.
    const counts = ['count(*)::VARCHAR AS n'];
    columns.forEach(({ name, type }, index) => {
      const width = integerByteWidth(type);
      if (type.toUpperCase() === 'BOOLEAN' || (width !== undefined && width <= 8)) {
        counts.push(`count(${quoteIdentifier(name)})::VARCHAR AS n${index}`);
      }
    });
    const [stats] = await readRows(connection, `SELECT ${counts.join(', ')} FROM ${source}`);
    rows = BigInt(String(stats.n));
    sizes = columns.map(({ type }, index) => {
      const present = stats[`n${index}`];
      return columnBytes(type, rows, present !== undefined && BigInt(String(present)) !== rows);
    });
  }
  const indexBytes = 132n;
  let total = indexBytes;
  sizes.forEach((size, index) => {
    total += size;
    emit(COLUMN_MEMORY_BYTES, [columns[index].name], integer(size + indexBytes));
  });
  emit(TABLE_MEMORY_BYTES, [], integer(total));
  emit(MEAN_ROW_MEMORY_BYTES, [], number(rows ? Number(total) / Number(rows) : 0));
}
