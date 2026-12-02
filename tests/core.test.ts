import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { profile, type ProfileResult, type ProfileSkip } from 'data_profiling';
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

test('explicit selection distinguishes skipped metrics, computed nulls, and empty tables', async (t) => {
  const connection = await setup(t, `CREATE TABLE orders AS SELECT * FROM
    (VALUES (NULL::DOUBLE, 'web', 10), (NULL, 'store', 20)) AS orders(amount, channel, id)`);
  const skipped: ProfileSkip[] = [];
  const options = {
    connection, table: 'orders',
    columns: [{ name: 'amount', type: 'DOUBLE' }, { name: 'channel', type: 'VARCHAR' }],
    metrics: ['column_count', 'missing_cell_rate', 'all_missing_column_count', 'mean', 'top_values'],
    onSkip: (skip: ProfileSkip) => skipped.push(skip),
  };
  const results = await profile(options);

  assert.equal(results.length, 4);
  assert.deepEqual(valueOf(results, 'column_count'), integer('3'));
  assert.deepEqual(valueOf(results, 'missing_cell_rate'), number(0.5));
  assert.deepEqual(valueOf(results, 'all_missing_column_count'), integer('1'));
  assert.deepEqual(valueOf(results, 'mean', 'amount'), { type: 'null', value: null });
  assert.deepEqual(new Set(skipped), new Set([
    { table_name: 'orders', metric: 'mean', columns: ['channel'], reason: 'unsupported_type' },
    { table_name: 'orders', metric: 'top_values', columns: ['amount'], reason: 'unsupported_type' },
    { table_name: 'orders', metric: 'top_values', columns: ['channel'], reason: 'cardinality_limit' },
  ]));

  await connection.run('DELETE FROM orders');
  const empty = await profile(options);
  assert.deepEqual(valueOf(empty, 'all_missing_column_count'), integer('0'));
  assert.deepEqual(valueOf(empty, 'missing_cell_rate'), number(0));
});

test('invalid and empty metric selections return before querying DuckDB', async () => {
  const query = async () => assert.fail('No query should run for this selection');
  const options = { connection: { run: query, runAndReadAll: query }, table: 'orders' };
  await assert.rejects(profile({ ...options, metrics: ['unknown_metric'] }), /Unknown metric: unknown_metric/);
  assert.deepEqual(await profile({ ...options, metrics: [] }), []);
});

test('sums, interpolated quantiles, and frequency keys retain exact numeric values', async (t) => {
  const connection = await setup(t, `CREATE TABLE invoices AS SELECT * FROM (VALUES
    (9007199254740996::BIGINT, 2.123456789::DECIMAL(30,9)),
    (9007199254740995, 1.123456789)
  ) AS invoices(id, amount)`);
  const results = await profile({ connection, table: 'invoices', metrics: ['sum', 'quantiles', 'value_counts'], quantiles: [0.5] });

  assert.deepEqual(valueOf(results, 'sum', 'id'), integer('18014398509481991'));
  assert.deepEqual(valueOf(results, 'sum', 'amount'), { type: 'decimal', value: '3.246913578' });
  assert.deepEqual(valueOf(results, 'quantiles', 'id'), {
    type: 'object', value: { '0.5': { type: 'decimal', value: '9007199254740995.5' } },
  });
  assert.deepEqual(valueOf(results, 'quantiles', 'amount'), {
    type: 'object', value: { '0.5': { type: 'decimal', value: '1.6234567890' } },
  });
  assert.deepEqual(valueOf(results, 'value_counts', 'id'), {
    type: 'list', value: ['9007199254740995', '9007199254740996'].map((id) => ({
      type: 'object', value: { value: integer(id), count: integer('1') },
    })),
  });
});

test('profiling treats NaN as missing and reports infinity while using finite samples for histograms and Pearson', async (t) => {
  const connection = await setup(t, `CREATE TABLE samples AS SELECT * FROM (VALUES
    (0::DOUBLE, 0::DOUBLE), (2, 4), (2, 4), (4, 8),
    (1, 'Infinity'::DOUBLE), ('Infinity'::DOUBLE, 10), ('NaN'::DOUBLE, 11), (NULL, 12)
  ) AS samples(x, y)`);
  const results = await profile({
    connection, table: 'samples', bins: 2,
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
