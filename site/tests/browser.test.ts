import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDuckDB, NODE_RUNTIME, VoidLogger } from '@duckdb/duckdb-wasm/blocking';
import { readRows } from 'data_profiling/duckdb';
import { adaptWasmConnection, wasmQueryOptions } from '../browser/duckdb-wasm.js';
import { profileDataset } from '../browser/profiling.js';

test('the playground profiles real Wasm data and keeps exact Arrow values', async (t) => {
  const database = await createDuckDB({
    mvp: { mainModule: fileURLToPath(import.meta.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm')), mainWorker: '' },
    eh: { mainModule: fileURLToPath(import.meta.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm')), mainWorker: '' },
  }, new VoidLogger(), NODE_RUNTIME);
  await database.instantiate();
  database.open({ query: wasmQueryOptions });
  const wasm = database.connect();
  t.after(() => wasm.close());
  const connection = adaptWasmConnection({ query: async (sql) => wasm.query(sql) });
  await connection.run(`CREATE TABLE orders AS SELECT * FROM (VALUES
    (9007199254740993::BIGINT, 1.25::DECIMAL(20,2)), (9007199254740996, 2.75)
  ) AS orders(id, amount)`);

  assert.deepEqual(await readRows(connection, 'SELECT min(id) AS "__proto__" FROM orders'), [
    { ['__proto__']: '9007199254740993' },
  ]);

  const columns = [{ name: 'id', type: 'BIGINT' }, { name: 'amount', type: 'DECIMAL(20,2)' }];
  const overview = await profileDataset(connection, 'orders', columns, { mode: 'overview', bins: 10, correlations: false });
  const detailed = await profileDataset(connection, 'orders', columns, { mode: 'detailed', bins: 10, correlations: false });
  assert.deepEqual(overview.find((row) => row.metric === 'row_count')?.value, { type: 'integer', value: '2' });
  assert.equal(overview.some((row) => row.metric === 'sum'), false);
  const sums = detailed.filter((row) => row.metric === 'sum').map(({ columns: [column], value }) => [column, value]);
  assert.deepEqual(Object.fromEntries(sums), {
    id: { type: 'integer', value: '18014398509481989' },
    amount: { type: 'decimal', value: '4.00' },
  });
});
