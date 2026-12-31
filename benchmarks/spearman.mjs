import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { DuckDBInstance } from '@duckdb/node-api';
import { profile } from 'data_profiling';

// Run after building with: node benchmarks/spearman.mjs
const rows = 8000;
const instance = await DuckDBInstance.create(':memory:', { threads: '1', memory_limit: '512MB' });
const connection = await instance.connect();
try {
  for (const width of [2, 16, 24]) {
    const columns = Array.from({ length: width }, (_, j) => j % 2 === 0
      ? `sin(i * ${j + 0.23}) AS c${j}`
      : `CASE WHEN (i + ${j}) % 7 = 0 THEN NULL ELSE (i * ${j + 2}) % 90 END AS c${j}`);
    await connection.run(`CREATE OR REPLACE TABLE input AS SELECT ${columns.join(', ')} FROM range(${rows}) t(i)`);
    const times = [];
    let reference;
    for (let run = 0; run < 7; run++) {
      const start = performance.now();
      const results = await profile({ connection, table: 'input', metrics: ['spearman_rho', 'auto_correlation'] });
      if (run >= 2) times.push(performance.now() - start);
      assert.equal(results.length, width * (width - 1));
      if (reference) assert.deepEqual(results, reference);
      reference = results;
    }
    console.log({ rows, width, median_ms: times.sort((a, b) => a - b)[2] });
  }
} finally {
  connection.closeSync();
  instance.closeSync();
}
