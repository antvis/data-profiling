import assert from 'node:assert/strict';
import { DuckDBInstance } from '@duckdb/node-api';
import { profile } from 'data_profiling';

const instance = await DuckDBInstance.create(':memory:');
let connection;
try {
  connection = await instance.connect();
  await connection.run(`
    CREATE SCHEMA sales;
    CREATE TABLE sales.orders AS
    SELECT * FROM (VALUES (120, 'web'), (80, 'store'), (NULL, NULL)) AS t(amount, channel);
  `);

  const results = await profile({
    connection,
    table: 'sales.orders',
    metrics: ['row_count'],
  });

  assert.deepEqual(results.find((row) => row.metric === 'row_count')?.value, {
    type: 'integer',
    value: '3',
  });
  console.log(JSON.stringify(results, null, 2));
} finally {
  connection?.closeSync();
  instance.closeSync();
}
