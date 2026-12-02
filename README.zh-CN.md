[English](./README.md) | **简体中文**

# Data Profiling

用 DuckDB 计算数据画像，生成离线 HTML 报告。

## 为订单表生成画像

在仓库根目录使用 Node.js 22.13 或更高版本安装依赖。

```sh
npm install
```

将示例保存为仓库根目录下的 `profile-orders.mjs`，运行 `node profile-orders.mjs`。

```js
import { writeFile } from 'node:fs/promises';
import { DuckDBInstance } from '@duckdb/node-api';
import { profile } from 'data_profiling';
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

  const results = await profile({ connection, table: 'orders' });
  await writeFile('orders-report.html', renderReport(results, {
    title: '订单画像',
    language: 'zh-CN',
  }));
} finally {
  connection?.closeSync();
  database.closeSync();
}
```

用浏览器打开 `orders-report.html` 查看报告。`renderReport()` 接收 `profile()` 返回的指标，以及可选的标题、主题和语言。

## 单表画像参数

`profile()` 接收已有的 DuckDB `connection`。必填参数 `table` 是 DuckDB 能解析的表名或视图名字符串，例如 `'orders'` 或 `'sales.orders'`。

`columns`、`metrics`、`types`、`orderBy` 和 `timeIndex` 都作用于这张表或视图。省略 `columns` 时，`profile()` 会从 DuckDB 读取列定义。 [详细配置](./docs/metrics.md#调用与配置)

`profile()` 现在默认计算 `BASIC_METRICS`。需要完整指标目录时传入 `metrics: ALL_METRICS`，也可以按报告需要显式指定指标。

以后需要批量画像或跨表统计时，通过独立入口扩展。

## 在本机运行站点

安装库后，在仓库根目录执行以下命令。

```sh
npm --prefix site install
npm --prefix site run dev
```

浏览器把 DuckDB-Wasm 连接传给 `profile()`。

### 本机全量统计

运行 `npm --prefix site run full`，打开[本机体验页](http://127.0.0.1:5174/)。选择「全量统计（本机）」，按数据设置列角色、时间索引和排序列，再点击「重新生成」。上传的数据需要计算文件或图像统计时，用 `npm --prefix site run full -- /路径/到/文件目录` 指定本机引擎可读取的目录。
