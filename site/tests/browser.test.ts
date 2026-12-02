import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { DuckDBInstance } from '@duckdb/node-api';
import { fileFormat, profileDataset, MAX_FILE_BYTES } from '../browser/profiling.js';
import { adaptWasmConnection, wasmQueryOptions } from '../browser/duckdb-wasm.js';
import { profile } from 'data_profiling';
import { readRows } from 'data_profiling/duckdb';

async function openNativeFixture(t: TestContext) {
  const instance = await DuckDBInstance.create(':memory:', { threads: '1' });
  const connection = await instance.connect();
  t.after(() => {
    connection.closeSync();
    instance.closeSync();
  });
  return connection;
}

async function openWasmFixture(t: TestContext) {
  const bindings = await createDuckDB({
    mvp: { mainModule: fileURLToPath(import.meta.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm')), mainWorker: '' },
    eh: { mainModule: fileURLToPath(import.meta.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm')), mainWorker: '' },
  }, new VoidLogger(), NODE_RUNTIME);
  await bindings.instantiate();
  bindings.open({ query: wasmQueryOptions });
  const connection = bindings.connect();
  t.after(() => connection.close());
  return adaptWasmConnection({ query: async (sql) => connection.query(sql) });
}

test('the browser uses the shared profile with its selected metrics', async (t) => {
  const connection = await openWasmFixture(t);
  await connection.run(`CREATE TABLE sample AS SELECT * FROM (VALUES
    (0::INTEGER, 1.25::DECIMAL(20,2), '9007199254740993'::HUGEINT, '-9007199254740995'::BIGINT),
    (2, 2.75, '9007199254740995'::HUGEINT, '-9007199254740993'::BIGINT),
    (4, 2.75, '9007199254740995'::HUGEINT, '-9007199254740993'::BIGINT),
    (NULL, NULL, NULL, NULL)) t(n, amount, wide, big)`);
  const columns = [
    { name: 'n', type: 'INTEGER' }, { name: 'amount', type: 'DECIMAL(20,2)' },
    { name: 'wide', type: 'HUGEINT' }, { name: 'big', type: 'BIGINT' },
  ];
  const basic = await profileDataset(connection, 'sample', columns, { mode: 'overview', bins: 10, correlations: false });
  const detailed = await profileDataset(connection, 'sample', columns, { mode: 'detailed', bins: 20, correlations: true });
  assert.equal(basic.find((row) => row.metric === 'row_count')?.value.value, '4');
  assert.deepEqual(basic.find((row) => row.metric === 'column_type_counts')?.value.value, {
    Numeric: { type: 'integer', value: '4' },
  });
  assert.equal(basic.find((row) => row.metric === 'duplicate_group_count')?.value.value, '0');
  assert.ok(basic.some((row) => row.metric === 'numeric_histogram' && row.parameters.bins === 10));
  assert.ok(!basic.some((row) => row.metric === 'pearson_r' || row.metric === 'skewness'));
  assert.ok(detailed.some((row) => row.metric === 'pearson_r'));
  assert.ok(detailed.some((row) => row.metric === 'skewness'));
  assert.deepEqual(detailed.filter(({ metric }) => metric === 'quantiles').map(({ columns, value }) => {
    assert.equal(value.type, 'object');
    return [columns[0], value.value['0.5']];
  }), [
    ['n', { type: 'number', value: 2 }],
    ['amount', { type: 'decimal', value: '2.750' }],
    ['wide', { type: 'integer', value: '9007199254740995' }],
    ['big', { type: 'integer', value: '-9007199254740993' }],
  ]);
  assert.ok(detailed.some((row) => row.metric === 'numeric_histogram' && row.parameters.bins === 20));
});

test('browser and Node share duplicate and Pearson results within the browser column limit', async (t) => {
  const [nativeConnection, wasmConnection] = await Promise.all([openNativeFixture(t), openWasmFixture(t)]);
  const extraColumns = Array.from({ length: 19 }, (_, i) => `x${i + 2}`);
  const sql = `CREATE TABLE metric_parity AS SELECT x, y, ${extraColumns.map((name) => `x AS ${name}`).join(', ')}
    FROM (VALUES (1.0::DOUBLE, 2.0::DOUBLE), (2.0, 4.0), (3.0, 'Infinity'::DOUBLE), ('NaN'::DOUBLE, 10.0), (NULL, 10.0)) t(x, y)`;
  await Promise.all([nativeConnection.run(sql), wasmConnection.run(sql)]);
  const columns = ['x', 'y', ...extraColumns].map((name) => ({ name, type: 'DOUBLE' }));
  const metrics = ['duplicate_group_count', 'pearson_r'];
  const native = await profile({ connection: nativeConnection, table: 'metric_parity', columns, metrics });
  const browser = (await profileDataset(wasmConnection, 'metric_parity', columns, { mode: 'overview', bins: 10, correlations: true }))
    .filter((row) => metrics.includes(row.metric));

  assert.equal(native.filter((row) => row.metric === 'pearson_r').length, 210);
  assert.equal(browser.filter((row) => row.metric === 'pearson_r').length, 190);
  assert.deepEqual(browser, native.filter((row) => !row.columns.includes('x20')));
  assert.deepEqual(browser[0].value, { type: 'integer', value: '1' });
  assert.deepEqual(browser.find((row) => row.columns.join(',') === 'x,y')?.value, { type: 'number', value: 1 });
});

test('browser transport retains exact integers and decimals and handles prototype-like fields', async (t) => {
  const connection = await openWasmFixture(t);
  await connection.run(`CREATE TABLE precise AS SELECT 9007199254740993::BIGINT AS "__proto__",
    1234567890.123456789::DECIMAL(30,9) AS "toJSON"`);
  const rows = await profileDataset(connection, 'precise', [{ name: '__proto__', type: 'BIGINT' },
    { name: 'toJSON', type: 'DECIMAL(30,9)' }], { mode: 'overview', bins: 10, correlations: false });
  assert.equal(rows.find((row) => row.metric === 'min' && row.columns[0] === '__proto__')?.value.value, '9007199254740993');
  assert.equal(rows.find((row) => row.metric === 'min' && row.columns[0] === 'toJSON')?.value.value, '1234567890.123456789');
  assert.deepEqual(await readRows(connection, 'SELECT 1 AS "__proto__", 2 AS "toJSON", 3 AS "toArray"'), [
    Object.fromEntries([['__proto__', 1], ['toJSON', 2], ['toArray', 3]]),
  ]);
  const wasm = adaptWasmConnection({
    query: async () => ({ toArray: () => [
      { toJSON: () => ({ list: { toArray: () => [{ value: 9007199254740993n, count: 2n }] }, n: NaN }) },
      { toArray: () => ['金额', 'DOUBLE'], toJSON: () => ({ name: '金额', type: 'DOUBLE' }) },
    ] }),
  });
  assert.deepEqual(await readRows(wasm, 'SELECT 1'), [
    { list: [{ value: '9007199254740993', count: '2' }], n: NaN },
    { name: '金额', type: 'DOUBLE' },
  ]);
});

test('upload validation rejects unsupported, empty and oversized files before reading them', () => {
  assert.equal(fileFormat({ name: 'orders.CSV', size: 100 }), 'csv');
  assert.equal(fileFormat({ name: 'data.json', size: 100 }), 'json');
  assert.equal(fileFormat({ name: 'data.parquet', size: 100 }), 'parquet');
  assert.throws(() => fileFormat({ name: 'data.csv', size: 0 }), /文件为空/);
  assert.throws(() => fileFormat({ name: 'data.csv', size: MAX_FILE_BYTES + 1 }), /20 MB/);
  assert.throws(() => fileFormat({ name: 'data.xlsx', size: 100 }), /支持 CSV/);
});
