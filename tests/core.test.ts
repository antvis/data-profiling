import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { profile, type ProfileResult } from 'data_profiling';
import { renderReport } from 'data_profiling/report';

async function setup(t: TestContext, sql: string) {
  const database = await DuckDBInstance.create(':memory:', { threads: '1' });
  let connection: DuckDBConnection | undefined;
  t.after(() => {
    connection?.closeSync();
    database.closeSync();
  });
  connection = await database.connect();
  await connection.run(sql);
  return connection;
}

function valueOf(results: readonly ProfileResult[], metric: string, ...columns: string[]) {
  const result = results.find((row) => row.metric === metric &&
    row.columns.length === columns.length && row.columns.every((name, i) => name === columns[i]));
  assert.ok(result, `Missing ${metric} for ${columns.join(', ') || 'the table'}`);
  return result.value;
}

const integer = (value: string) => ({ type: 'integer', value });
const number = (value: number) => ({ type: 'number', value });

function assertNear(value: ProfileResult['value'], expected: number) {
  assert.ok(value.type === 'number' && typeof value.value === 'number');
  assert.ok(Math.abs(value.value - expected) < 1e-10, `Expected ${expected}, got ${value.value}`);
}

test('Spearman ranks ties within each pair of observed columns', async (t) => {
  const connection = await setup(t, `
    CREATE TABLE scores AS SELECT * FROM (VALUES
      (1, 10, NULL, NULL), (1, 20, 10, 5), (4, NULL, 9, NULL),
      (7, 30, NULL, 5), (8, NULL, 6, NULL), (10, 40, 4, 5)
    ) AS scores(a, b, c, d)
  `);
  const results = await profile({
    connection, table: 'scores',
    metrics: ['spearman_rho', 'auto_correlation', 'kendall_tau'],
  });

  for (const metric of ['spearman_rho', 'auto_correlation']) {
    // a paired with b has ranks [1.5, 1.5, 3, 4]. For c only one 1 survives.
    assertNear(valueOf(results, metric, 'a', 'b'), Math.sqrt(0.9));
    assertNear(valueOf(results, metric, 'a', 'c'), -1);
    assertNear(valueOf(results, metric, 'b', 'c'), -1);
  }
  assert.deepEqual(valueOf(results, 'spearman_rho', 'a', 'd'), { type: 'number', value: 'NaN' });
  assertNear(valueOf(results, 'kendall_tau', 'a', 'b'), Math.sqrt(5 / 6));
});

test('the default profile resolves a qualified table and its columns in the supplied session', async (t) => {
  const connection = await setup(t, `
    CREATE SCHEMA sales;
    CREATE TABLE main."order's" AS SELECT 999 AS unrelated;
    CREATE TABLE sales."order's" AS SELECT * FROM (VALUES
      (1, 'web'), (3, 'store'), (NULL, 'web'), (2, NULL)
    ) AS orders("gross total", channel);
  `);
  const table = `sales."order's"`;
  const results = await profile({ connection, table });

  assert.deepEqual(new Set(results.map((row) => row.metric)), new Set([
    'row_count', 'null_count', 'distinct_count', 'top_values', 'min', 'max', 'mean',
  ]));
  assert.deepEqual(results.find((row) => row.metric === 'row_count'), {
    protocol_version: 1, table_name: table, columns: [], metric: 'row_count', parameters: {}, value: integer('4'),
  });
  assert.deepEqual(valueOf(results, 'null_count', 'gross total'), integer('1'));
  assert.deepEqual(valueOf(results, 'distinct_count', 'channel'), integer('2'));
  assert.deepEqual(valueOf(results, 'min', 'gross total'), integer('1'));
  assert.deepEqual(valueOf(results, 'max', 'gross total'), integer('3'));
  assert.deepEqual(valueOf(results, 'mean', 'gross total'), number(2));
  assert.deepEqual(valueOf(results, 'top_values', 'channel'), {
    type: 'object', value: {
      entries: { type: 'list', value: [
        { type: 'object', value: { value: { type: 'string', value: 'web' }, count: integer('2') } },
        { type: 'object', value: { value: { type: 'string', value: 'store' }, count: integer('1') } },
      ] },
      truncated: { type: 'boolean', value: false },
    },
  });
});

test('column selection returns top values for high-cardinality columns and typed nulls for undefined metrics', async (t) => {
  const connection = await setup(t, `CREATE TABLE orders AS SELECT * FROM
    (VALUES (NULL::DOUBLE, 'web', 10), (NULL, 'store', 20)) AS orders(amount, channel, id)`);
  const options = {
    connection, table: 'orders',
    columns: [{ name: 'amount', type: 'DOUBLE' }, { name: 'channel', type: 'VARCHAR' }],
    metrics: ['column_count', 'missing_cell_rate', 'all_missing_column_count', 'mean', { id: 'top_values', limit: 1 }],
  };
  const results = await profile(options);

  assert.equal(results.length, 5);
  assert.deepEqual(valueOf(results, 'column_count'), integer('3'));
  assert.deepEqual(valueOf(results, 'missing_cell_rate'), number(0.5));
  assert.deepEqual(valueOf(results, 'all_missing_column_count'), integer('1'));
  assert.deepEqual(valueOf(results, 'mean', 'amount'), { type: 'null', value: null });
  assert.deepEqual(valueOf(results, 'top_values', 'channel'), {
    type: 'object', value: {
      entries: { type: 'list', value: [
        { type: 'object', value: { value: { type: 'string', value: 'store' }, count: integer('1') } },
      ] },
      truncated: { type: 'boolean', value: true },
    },
  });

  await connection.run('DELETE FROM orders');
  const empty = await profile(options);
  assert.deepEqual(valueOf(empty, 'all_missing_column_count'), integer('0'));
  assert.deepEqual(valueOf(empty, 'missing_cell_rate'), number(0));
  assert.deepEqual(valueOf(empty, 'top_values', 'channel'), {
    type: 'object', value: {
      entries: { type: 'list', value: [] },
      truncated: { type: 'boolean', value: false },
    },
  });
});

test('invalid and empty metric selections return before querying DuckDB', async () => {
  const query = async () => assert.fail('No query should run for this selection');
  const options = { connection: { run: query, runAndReadAll: query }, table: 'orders' };
  await assert.rejects(profile({ ...options, metrics: ['unknown_metric'] }), /Unknown metric: unknown_metric/);
  await assert.rejects(profile({ ...options, metrics: [{ id: 'top_values', limit: -1 }] }), /top_values\.limit/);
  await assert.rejects(profile({ ...options, metrics: [{ id: 'quantiles', quantiles: [1.5] }] }), /quantiles\.quantiles/);
  const obsoleteTopValues = { id: 'top_values', maxDistinctRatio: 1 };
  await assert.rejects(profile({ ...options, metrics: [obsoleteTopValues] }), /Unknown option for top_values: maxDistinctRatio/);
  for (const key of ['onSkip', 'density', 'stopWords', 'lags', 'significance', 'maxlag', 'autolag', 'memoryDeep', 'quantiles']) {
    await assert.rejects(profile({ ...options, [key]: undefined }), { message: `Unknown profiling option: ${key}` });
  }
  assert.deepEqual(await profile({ ...options, metrics: [] }), []);
});

test('sums, interpolated quantiles, and frequency keys retain exact numeric values', async (t) => {
  const connection = await setup(t, `CREATE TABLE invoices AS SELECT * FROM (VALUES
    (9007199254740996::BIGINT, 2.123456789::DECIMAL(30,9), 6::DOUBLE),
    (9007199254740995, 1.123456789, 4)
  ) AS invoices(id, amount, weight)`);
  const results = await profile({
    connection, table: 'invoices',
    metrics: ['sum', { id: 'quantiles', quantiles: [0.5] }, 'value_counts'],
  });

  assert.deepEqual(valueOf(results, 'sum', 'id'), integer('18014398509481991'));
  assert.deepEqual(valueOf(results, 'sum', 'amount'), { type: 'decimal', value: '3.246913578' });
  assert.deepEqual(valueOf(results, 'quantiles', 'id'), {
    type: 'object', value: { '0.5': { type: 'decimal', value: '9007199254740995.5' } },
  });
  assert.deepEqual(valueOf(results, 'quantiles', 'amount'), {
    type: 'object', value: { '0.5': { type: 'decimal', value: '1.6234567890' } },
  });
  assert.deepEqual(valueOf(results, 'quantiles', 'weight'), {
    type: 'object', value: { '0.5': number(5) },
  });
  assert.deepEqual(valueOf(results, 'value_counts', 'id'), {
    type: 'list', value: ['9007199254740995', '9007199254740996'].map((id) => ({
      type: 'object', value: { value: integer(id), count: integer('1') },
    })),
  });
});

test('profiling treats NaN as missing and reports infinity while using finite samples for histograms and Pearson', async (t) => {
  const connection = await setup(t, `CREATE TABLE samples AS SELECT x, y, 2 * y AS z FROM (VALUES
    (0::DOUBLE, 0::DOUBLE), (2, 4), (2, 4), (4, 8),
    (1, 'Infinity'::DOUBLE), ('Infinity'::DOUBLE, 10), ('NaN'::DOUBLE, 11), (NULL, 12)
  ) AS samples(x, y)`);
  const results = await profile({
    connection, table: 'samples', bins: 0, maxBins: 2, maxPearsonColumns: 2,
    metrics: ['missing_cell_count', 'missing_count', 'max', 'mean', 'infinity_count', 'numeric_histogram', 'pearson_r'],
  });

  assert.deepEqual(valueOf(results, 'missing_cell_count'), integer('2'));
  assert.deepEqual(valueOf(results, 'missing_count', 'x'), integer('2'));
  assert.deepEqual(valueOf(results, 'infinity_count', 'x'), integer('1'));
  assert.deepEqual(valueOf(results, 'max', 'x'), { type: 'number', value: 'Infinity' });
  assert.deepEqual(valueOf(results, 'mean', 'x'), { type: 'number', value: 'Infinity' });
  assert.deepEqual(valueOf(results, 'numeric_histogram', 'x'), {
    type: 'object', value: {
      edges: { type: 'list', value: [0, 2, 4].map(number) },
      counts: { type: 'list', value: [integer('2'), integer('3')] },
    },
  });
  const correlation = valueOf(results, 'pearson_r', 'x', 'y');
  assert.ok(correlation.type === 'number' && typeof correlation.value === 'number');
  assert.ok(Math.abs(correlation.value - 1) < 1e-12, `Expected perfect correlation, got ${correlation.value}`);
  assert.deepEqual(results.filter(({ metric }) => metric === 'pearson_r').map(({ columns }) => columns), [['x', 'y']]);
});

test('duplicate groups use the complete row and group NaN with NULL', async (t) => {
  const connection = await setup(t, `CREATE TABLE samples AS SELECT * FROM (VALUES
    (NULL::DOUBLE, 'a'), ('NaN'::DOUBLE, 'a'), (NULL, 'a'), (NULL, 'b'), (1, 'a'), (1, 'a')
  ) AS samples(value, category)`);
  const results = await profile({
    connection, table: 'samples', metrics: ['duplicate_group_count', 'duplicate_group_row_count', 'duplicate_group_rate'],
  });

  assert.deepEqual(valueOf(results, 'duplicate_group_count'), integer('2'));
  assert.deepEqual(valueOf(results, 'duplicate_group_row_count'), { type: 'list', value: [integer('3'), integer('2')] });
  assert.deepEqual(valueOf(results, 'duplicate_group_rate'), number(2 / 6));
});

test('time-series analysis orders date strings by their parsed time and locates gaps', async (t) => {
  const connection = await setup(t, `CREATE TABLE samples AS SELECT * FROM (VALUES
    ('2025-01-10T00:00:00Z', 40), ('2025-01-02T00:00:00+01:00', 10),
    ('2025-01-03T00:00:00Z', 30), ('2025-01-01T23:30:00-00:30', 20)
  ) AS samples(observed_at, amount)`);
  const results = await profile({
    connection, table: 'samples', types: { observed_at: 'date', amount: 'timeseries' }, timeIndex: 'observed_at',
    metrics: ['is_strictly_increasing', 'gap_count', 'gap_endpoints'],
  });

  assert.deepEqual(valueOf(results, 'is_strictly_increasing', 'amount'), { type: 'boolean', value: true });
  assert.deepEqual(valueOf(results, 'gap_count', 'amount'), integer('1'));
  assert.deepEqual(valueOf(results, 'gap_endpoints', 'amount'), {
    type: 'list', value: [{ type: 'list', value: [
      { type: 'timestamp', value: '2025-01-03T00:00:00' },
      { type: 'timestamp', value: '2025-01-10T00:00:00' },
    ] }],
  });
  const orderedByText = await profile({
    connection, table: 'samples', orderBy: ['observed_at'], metrics: ['is_strictly_increasing'],
  });
  assert.deepEqual(valueOf(orderedByText, 'is_strictly_increasing', 'amount'), { type: 'boolean', value: false });
});

test('word frequencies and memory estimates use the fixed counting rules', async (t) => {
  const connection = await setup(t, `CREATE TABLE samples AS SELECT id::TINYINT AS id, note FROM
    (VALUES (1, 'Hello, hello!'), (2, '... World!'), (3, NULL)) AS samples(id, note)`);
  const results = await profile({
    connection, table: 'samples',
    metrics: ['word_counts', 'column_memory_bytes', 'table_memory_bytes', 'mean_row_memory_bytes'],
  });

  assert.deepEqual(valueOf(results, 'word_counts', 'note'), {
    type: 'list', value: [
      { type: 'object', value: { value: { type: 'string', value: 'hello' }, count: integer('2') } },
      { type: 'object', value: { value: { type: 'string', value: 'world' }, count: integer('1') } },
    ],
  });
  assert.deepEqual(valueOf(results, 'column_memory_bytes', 'id'), integer('135'));
  assert.deepEqual(valueOf(results, 'column_memory_bytes', 'note'), integer('156'));
  assert.deepEqual(valueOf(results, 'table_memory_bytes'), integer('159'));
  assert.deepEqual(valueOf(results, 'mean_row_memory_bytes'), number(53));
});

test('ADF uses AIC and autocorrelation uses 95% intervals with the fixed defaults', async (t) => {
  const readings = [
    40, 39, 43, 41, 39, 41, 42, 39, 42, 39, 42, 38, 41, 44, 47, 48,
    48, 50, 48, 51, 52, 52, 52, 53, 49, 46, 44, 41, 40, 42, 43, 43,
  ];
  const connection = await setup(t, `CREATE TABLE samples AS SELECT * FROM
    (VALUES ${readings.map((value, i) => `(${i}, ${value})`).join(',')}) AS samples(idx, reading)`);
  const results = await profile({
    connection, table: 'samples', timeIndex: 'idx', metrics: ['adf_p_value', 'is_stationary', 'acf', 'pacf'],
  });

  // An independent least-squares calculation selects lag 2 for this series.
  assertNear(valueOf(results, 'adf_p_value', 'reading'), 0.5339753135911983);
  assert.deepEqual(valueOf(results, 'is_stationary', 'reading'), { type: 'boolean', value: false });
  const acf = valueOf(results, 'acf', 'reading');
  assert.ok(acf.type === 'list');
  assert.equal(acf.value.length, 16);
  const firstLag = acf.value[1];
  assert.ok(firstLag.type === 'object' && firstLag.value.confidence_interval.type === 'list');
  assertNear(firstLag.value.coefficient, 0.8539894807520143);
  const [low, high] = firstLag.value.confidence_interval.value;
  assertNear(low, 0.507513524664595);
  assertNear(high, 1.2004654368394336);

  const pacf = valueOf(results, 'pacf', 'reading');
  assert.ok(pacf.type === 'list');
  const secondLag = pacf.value[2];
  assert.ok(secondLag.type === 'object');
  assertNear(secondLag.value.coefficient, 0.047439551738800406);
});

test('the HTML report retains exact profile values and escapes supplied text', async (t) => {
  const connection = await setup(t, `CREATE TABLE orders AS SELECT
    9007199254740993::BIGINT AS id, '<web & store>' AS channel FROM range(2)`);
  const results = await profile({ connection, table: 'orders', metrics: ['min', 'top_values'] });
  const html = renderReport(results, { title: 'Orders <draft>' });

  assert.match(html, /\b9007199254740993\b/);
  assert.match(html, /Orders &lt;draft&gt;/);
  assert.match(html, /&lt;web &amp; store&gt;/);
  assert.doesNotMatch(html, /<draft>|<web & store>/);
});
