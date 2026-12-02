import type { DuckDBConnection } from 'data_profiling/duckdb';

/**
 * Keep DuckDB-Wasm's Arrow output from narrowing large numbers or rounding timestamps to milliseconds.
 * Apply these options when opening the database, before creating the connection used by the adapter.
 */
export const wasmQueryOptions = {
  castBigIntToDouble: false,
  castDecimalToDouble: false,
  castTimestampToDate: false,
} as const;

/**
 * Unwrap Arrow rows and vectors as plain JavaScript objects and arrays.
 * Convert bigint values to exact decimal text and preserve numeric values such as NaN for the caller.
 */
function arrowValue(value: unknown): unknown {
  if (typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return value.map(arrowValue);
  if (value !== null && typeof value === 'object') {
    // Arrow's row iterator preserves fields whose names also exist on the row object.
    if (Object.prototype.toString.call(value) === '[object Row]') {
      return Object.fromEntries(Array.from(value as Iterable<[string, unknown]>, ([key, item]) => [key, arrowValue(item)]));
    }
    const object = value as {
      toArray?: () => Iterable<unknown>;
      toJSON?: () => unknown;
    };
    if (typeof object.toJSON === 'function') return arrowValue(object.toJSON());
    if (typeof object.toArray === 'function')
      return Array.from(object.toArray(), arrowValue);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, arrowValue(item)]),
    );
  }
  return value;
}

/**
 * Adapt a DuckDB-Wasm connection to the shared DuckDB row interface.
 * Reads convert Arrow rows on demand. Execution forwards the query directly.
 */
export function adaptWasmConnection(connection: {
  query(sql: string): Promise<{ toArray(): unknown[] }>;
}): DuckDBConnection {
  return {
    run: (sql) => connection.query(sql),
    async runAndReadAll(sql) {
      const rows = (await connection.query(sql))
        .toArray()
        .map((row) => arrowValue(row) as Record<string, unknown>);
      return { getRowObjectsJson: () => rows };
    },
  };
}
