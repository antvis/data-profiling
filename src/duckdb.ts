export type DuckDBColumn = { name: string; type: string };

type DuckDBRow = Record<string, unknown>;

export interface DuckDBConnection {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<{ getRowObjectsJson(): DuckDBRow[] }>;
}

/**
 * Quote text for a DuckDB string literal by doubling embedded single quotes.
 * For example, O'Reilly becomes 'O''Reilly'. Use this for values in SQL text.
 */
export function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Quote one identifier, such as a column name, by doubling embedded double quotes.
 * The quotes keep dots and spaces inside the identifier. Quote qualified names one part at a time.
 */
export function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Build a FROM source for reading rows from a table or view.
 * query_table resolves the quoted table reference in the current DuckDB session.
 */
export function tableSource(tableName: string): string {
  return `query_table(${quoteLiteral(tableName)})`;
}

/**
 * Merge groups of named SQL expressions into one global aggregate SELECT.
 * Pass a FROM fragment for a shared source, or undefined for source-free expressions.
 */
export function mergeAggregateQuery(
  source: string | undefined,
  ...groups: Readonly<Record<string, string>>[]
): string {
  const aliases = new Set<string>();
  const expressions = groups.flatMap((group) =>
    Object.entries(group).map(([alias, expression]) => {
      const key = alias.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
      if (aliases.has(key)) throw new Error(`Duplicate aggregate alias: ${alias}`);
      aliases.add(key);
      return `${expression} AS ${quoteIdentifier(alias)}`;
    }),
  );
  if (!expressions.length) return '';

  const select = `SELECT ${expressions.join(',\n')}`;
  // The empty grouping set returns one row even for constants over an empty source.
  return source === undefined ? select : `${select} FROM ${source} GROUP BY ()`;
}

/**
 * Build a FROM source for reading a table or view's column metadata.
 * Use the same reference as tableSource so schema queries and row queries target the same object.
 */
export function tableInfoSource(tableName: string): string {
  return `pragma_table_info(${quoteLiteral(tableName)})`;
}

/**
 * Read a table or view's column names and declared types in declaration order.
 * The caller's session resolves the reference, so temporary objects are visible here too.
 */
export async function readTableColumns(
  connection: Pick<DuckDBConnection, 'runAndReadAll'>,
  tableName: string,
): Promise<DuckDBColumn[]> {
  return (await readRows(
    connection,
    `SELECT name, type FROM ${tableInfoSource(tableName)} ORDER BY cid`,
  )) as DuckDBColumn[];
}

/**
 * Check the shape of a table name and its supplied column definitions before building SQL.
 * DuckDB treats ASCII case variants as the same identifier, including identifiers in quotes.
 */
export function validateTableSchema(
  tableName: string,
  columns: readonly DuckDBColumn[],
): void {
  if (typeof tableName !== 'string' || !tableName)
    throw new Error('tableName must be a non-empty string');
  const names = new Set<string>();
  for (const column of columns) {
    if (
      typeof column.name !== 'string' ||
      !column.name ||
      typeof column.type !== 'string' ||
      !column.type
    ) {
      throw new Error('Columns require non-empty names and types');
    }
    const key = column.name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    if (names.has(key)) throw new Error(`Duplicate column: ${column.name}`);
    names.add(key);
  }
}

const integerWidths = new Map<string, number>(
  Object.entries({
    TINYINT: 1,
    UTINYINT: 1,
    INT1: 1,
    SMALLINT: 2,
    USMALLINT: 2,
    INT2: 2,
    INTEGER: 4,
    UINTEGER: 4,
    INT: 4,
    INT4: 4,
    BIGINT: 8,
    UBIGINT: 8,
    INT8: 8,
    HUGEINT: 16,
    UHUGEINT: 16,
  }),
);

/**
 * Return the byte width of a recognized fixed-width integer type, including unsigned types and aliases.
 * BIGNUM has variable width and returns undefined, as do types outside this integer family.
 */
export function integerByteWidth(type: string): number | undefined {
  return integerWidths.get(type.toUpperCase());
}

/**
 * Recognize fixed-width integer types and BIGNUM in DuckDB column metadata.
 * These types contain whole numbers and may need text or BigInt for exact JavaScript transport.
 */
export function isIntegerType(type: string): boolean {
  return integerByteWidth(type) !== undefined || /^BIGNUM$/i.test(type);
}

/**
 * Identify DuckDB's 128-bit and variable-width integers.
 * These types can exceed even the range of a signed 64-bit integer.
 */
export function isWideIntegerType(type: string): boolean {
  return /^(U?HUGEINT|BIGNUM)$/i.test(type);
}

/**
 * Recognize a DuckDB fixed-point number, including the NUMERIC alias and precision/scale suffix.
 * Values of these types can lose digits when converted to binary floating point.
 */
export function isDecimalType(type: string): boolean {
  return /^(DECIMAL|NUMERIC)(?:\(\d+,\s*\d+\))?$/i.test(type);
}

/**
 * Return the storage width of the floating-point types in DuckDB column metadata.
 * FLOAT and REAL use four bytes. DOUBLE uses eight. Other types return undefined.
 */
export function floatingPointByteWidth(type: string): 4 | 8 | undefined {
  if (/^(FLOAT|REAL)$/i.test(type)) return 4;
  if (/^DOUBLE$/i.test(type)) return 8;
}

/**
 * Identify the DuckDB types that can represent NaN and positive or negative infinity.
 * Callers use this check before applying floating-point SQL predicates.
 */
export function isFloatingPointType(type: string): boolean {
  return floatingPointByteWidth(type) !== undefined;
}

/**
 * Distinguish a calendar date, a timezone-free timestamp, and a timestamp stored as an instant.
 * TIMESTAMP_S, TIMESTAMP_MS and TIMESTAMP_NS are timezone-free at different resolutions.
 */
export function temporalKind(
  type: string,
): 'date' | 'timestamp' | 'timestamptz' | undefined {
  if (/^DATE$/i.test(type)) return 'date';
  if (/^TIMESTAMP(TZ| WITH TIME ZONE)$/i.test(type)) return 'timestamptz';
  if (/^TIMESTAMP(_S|_MS|_NS)?$/i.test(type)) return 'timestamp';
}

/**
 * Group supported DuckDB declarations by how their values can be used.
 * The date group includes timestamps. UUID and ENUM are grouped with strings for textual operations.
 */
export function columnKind(
  type: string,
): 'numeric' | 'string' | 'boolean' | 'date' | 'unknown' {
  if (isIntegerType(type) || isDecimalType(type) || isFloatingPointType(type))
    return 'numeric';
  if (/^(VARCHAR|CHAR|BPCHAR|TEXT|STRING|UUID|ENUM\(.*\))$/i.test(type))
    return 'string';
  if (/^BOOLEAN$/i.test(type)) return 'boolean';
  if (temporalKind(type)) return 'date';
  return 'unknown';
}

/**
 * Build a column expression that returns SQL NULL for floating-point NaN.
 * Existing NULLs and infinities keep their values. Other types use the quoted column directly.
 */
export function nanAsNull(column: DuckDBColumn): string {
  const name = quoteIdentifier(column.name);
  return isFloatingPointType(column.type)
    ? `CASE WHEN isnan(${name}) THEN NULL ELSE ${name} END`
    : name;
}

/**
 * Render a temporal SQL expression as text before a client can round its fractional seconds.
 * Local timestamps keep their wall-clock time with a T separator. Zoned timestamps use UTC and Z.
 * DATE values use DuckDB's date text, and non-temporal expressions pass through unchanged.
 */
export function temporalTextSql(expression: string, type: string): string {
  switch (temporalKind(type)) {
    case 'date':
      return castToTextSql(expression);
    case 'timestamp':
      return `replace(${castToTextSql(expression)}, ' ', 'T')`;
    case 'timestamptz':
      return `strftime((${expression}) AT TIME ZONE 'UTC', '%Y-%m-%dT%H:%M:%S.%fZ')`;
    default:
      return expression;
  }
}

/**
 * Project a column for JSON transport when decimals, wide integers, or temporal values need exact text.
 * Floating-point NaN is projected as NULL. Ordinary values keep their SQL types.
 */
export function columnJsonSql(column: DuckDBColumn): string {
  return temporalKind(column.type) ||
    isDecimalType(column.type) ||
    isWideIntegerType(column.type)
    ? castToTextSql(quoteIdentifier(column.name))
    : nanAsNull(column);
}

/**
 * Express a timestamp as nanoseconds since the Unix epoch, using HUGEINT for arithmetic.
 * TIMESTAMP_NS supplies its native resolution. Other timestamps widen their microseconds before scaling.
 */
export function timestampNanosecondsSql(
  expression: string,
  type: string,
): string {
  return /^TIMESTAMP_NS$/i.test(type)
    ? `epoch_ns(${expression})::HUGEINT`
    : `epoch_us(${expression})::HUGEINT * 1000`;
}

/**
 * Supply DuckDB's histogram with inclusive upper bounds for a set of DOUBLE bin edges.
 * Move each interior bound down one representable value so a shared edge goes into the bin on its right.
 * Pass sorted, finite edges that span the input. DuckDB receives upper bounds and the final edge stays inclusive.
 */
export function histogramUpperBoundsSql(edges: readonly number[]): string {
  return edges
    .slice(1)
    .map((edge, index) =>
      index === edges.length - 2
        ? `${edge}::DOUBLE`
        : `nextafter(${edge}::DOUBLE,'-Infinity'::DOUBLE)`,
    )
    .join(',');
}

/**
 * Cast the whole SQL expression to text inside DuckDB, keeping NULL as NULL.
 * Exact numeric values then reach the client as text before its driver can round them.
 */
export function castToTextSql(expression: string): string {
  return `(${expression})::VARCHAR`;
}

const fileReaders = {
  csv: 'read_csv_auto',
  json: 'read_json_auto',
  parquet: 'read_parquet',
};
export type DuckDBFileFormat = keyof typeof fileReaders;

/**
 * Pick the CSV, JSON, or Parquet reader from a case-insensitive filename suffix.
 * This only selects a reader. The reader validates the actual file contents when executed.
 */
export function fileFormatFromName(name: string): DuckDBFileFormat | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase();
  return extension && Object.hasOwn(fileReaders, extension)
    ? (extension as DuckDBFileFormat)
    : undefined;
}

/**
 * Build a FROM source for a CSV, JSON, or Parquet file. CSV imports treat the first row as headers.
 * Pass a path to quote it in SQL, or omit it and bind the path as a query parameter.
 */
export function fileSource(format: DuckDBFileFormat, path?: string): string {
  const argument = path === undefined ? '?' : quoteLiteral(path);
  const options = format === 'csv' ? ', header = true' : '';
  return `${fileReaders[format]}(${argument}${options})`;
}

/**
 * Execute SQL through the connection's JSON row reader.
 * The driver can represent exact numbers as strings before JavaScript would have to round them.
 */
export async function readRows(
  connection: Pick<DuckDBConnection, 'runAndReadAll'>,
  sql: string,
): Promise<DuckDBRow[]> {
  return (await connection.runAndReadAll(sql)).getRowObjectsJson();
}

/**
 * Run work in one transaction on the supplied connection. Use that connection for every statement in the callback.
 * Commit only after the callback succeeds, and roll back if the callback or commit fails.
 */
export async function withTransaction<T>(
  connection: DuckDBConnection,
  work: () => Promise<T>,
): Promise<T> {
  await connection.run('BEGIN TRANSACTION');
  try {
    const result = await work();
    await connection.run('COMMIT');
    return result;
  } catch (error) {
    await connection.run('ROLLBACK');
    throw error;
  }
}
