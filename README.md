**English** | [简体中文](./README.zh-CN.md)

# Data Profiling

Profile DuckDB tables and export the results as offline HTML reports.

## Profile an orders table

From the repository root, install the dependencies with Node.js 22.13 or later.

```sh
npm install
```

Save the example as `profile-orders.mjs` in the repository root and run `node profile-orders.mjs`.

```js
import { writeFile } from 'node:fs/promises';
import { DuckDBInstance } from '@duckdb/node-api';
import { collectReportData, profile } from 'data_profiling';
import { renderReport } from 'data_profiling/report';

const database = await DuckDBInstance.create(':memory:');
let connection;
try {
  connection = await database.connect();
  await connection.run(`
    CREATE TABLE orders AS
    SELECT * FROM (VALUES
      (1, 120.00, 'web'),
      (2, 80.50, 'store'),
      (3, NULL, 'web'),
      (4, 42.00, NULL)
    ) AS sample(order_id, amount, channel)
  `);

  const table = 'orders';
  const columns = (await connection.runAndReadAll(
    'SELECT name, type FROM pragma_table_info(?) ORDER BY cid', [table],
  )).getRowObjectsJson();
  const orderBy = ['order_id'];
  const results = await profile({ connection, table, columns, orderBy });
  const tableData = await collectReportData(connection, table, columns, { orderBy });
  await writeFile('orders-report.html', renderReport(results, {
    title: 'Orders profile',
    language: 'en-US',
    tableData: [tableData],
  }));
} finally {
  connection?.closeSync();
  database.closeSync();
}
```

Open `orders-report.html` in a browser.

## Single-table parameters

`profile()` takes an existing DuckDB `connection` and a required `table` string. Use a table or view name DuckDB can resolve, such as `'orders'` or `'sales.orders'`.

`columns`, `metrics`, `types`, `orderBy`, and `timeIndex` apply to the selected table or view. When `columns` is omitted, `profile()` reads the column definitions from DuckDB. [Configuration reference](./docs/metrics.md#调用与配置)

Future batch profiling and cross-table statistics will use separate entry points.

## Run the site locally

After installing the library, run these commands from the repository root.

```sh
npm --prefix site install
npm --prefix site run dev
```

The browser passes a DuckDB-Wasm connection to `profile()`. Run `npm --prefix site run full` to use the local Node.js service for the full metric set, including file and image statistics.
