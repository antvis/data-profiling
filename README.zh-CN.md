[English](./README.md) | **简体中文**

# Data Profiling

[在线体验](https://data-profiling.antv.vision/)

为 AVA 提供数据画像计算能力的 ES Modules 基础库。输入调用方的 DuckDB 连接、表名和已知 schema，输出统一的结构化统计结果。AVA 负责数据接入、会话和结果消费；业务规则和结果解释由应用或 Agent 负责。

支持 149 个指标 ID，覆盖表与列质量、数值分布、类别与文本、相关性、日期时间、文件、图像和时序。按字段类型批量执行适用指标，原生聚合复用计算状态，只将统计结果返回 JavaScript。详见[指标支持矩阵](./docs/metric-support.md)和[指标目录与计算口径](./docs/metrics.md)。

## 计算画像

```ts
import { BASIC_METRICS, profile } from 'data_profiling';
import type { ProfileColumn } from 'data_profiling';

const columns = (await connection.runAndReadAll(
  'SELECT name, type FROM pragma_table_info(?)', ['orders'],
)).getRowObjectsJson() as ProfileColumn[];

const results = await profile(connection, 'orders', columns, {
  metrics: BASIC_METRICS,
});
```

复用调用方连接；已有 schema 时直接传入。`metrics` 决定所需统计，省略时使用完整的 `ALL_METRICS` 目录，`[]` 返回空结果。重复 ID 以最后一项配置为准。列列表可以是子集；类型来自 schema 或显式角色。

`BASIC_METRICS` 对应 AVA 默认的七个指标 ID：`row_count`、`null_count`、`distinct_count`、`top_values`、`min`、`max`、`mean`。它们使用原生 SQL，不启动 Python、不导出原始数据。精确去重和高频值仍需要随数据基数增长的状态，可进一步缩减指标。现有两个入口的默认行为不变。详见 [AVA 接入说明](./docs/ava.md)和[消费端示例](./examples/ava.mjs)。

计数、边界、求和、方差、长度、频数、普通数值分位与直方图等直接在 DuckDB 内执行。字符分析、高精度分位、部分检验、文件和时序等专项算法使用可选 Python 环境：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r python-requirements.txt
```

按字段角色启用专项计算：

```ts
const results = await profile(connection, 'events', eventColumns, {
  python: '.venv/bin/python',
  types: { message: 'text', link: 'url', attachment: 'file',
    picture: 'image', measurement: 'timeseries' },
  timeIndex: 'observed_at',
});
```

文件、图像、URL 和路径角色须显式指定。有序指标需要 `orderBy` 或 `timeIndex`，时序指标需要 `timeIndex`；未配置的可选角色会跳过。

## 编译原生计划

需要自行执行 SQL、预编译或适配其他结果格式时，使用 `createProfilingPlan`：

```ts
import { createProfilingPlan } from 'data_profiling';

const plan = createProfilingPlan('orders', columns, {
  metrics: ['row_count', 'min', 'max', 'mean'],
});
const reader = await connection.runAndReadAll(plan.sql);
const results = plan.decode(reader.getRowObjectsJson()[0]);
```

此入口接受可直接编译的指标，默认计算 15 项基础统计。`plan.sql` 返回一行原生统计；`plan.decode` 转为 `ProfileResult[]`，也可根据 `plan.metrics` 读取原生值。完整目录及需要额外阶段的统计通过 `profile` 执行。

需要明确原生指标的计算覆盖时，使用 `plan.decodeWithDiagnostics(row)`，返回 `{ results, skipped }`。跳过项包含表、目标字段、指标及 `unsupported_type` 或 `cardinality_limit` 原因。已计算但无定义的结果仍以带类型的 `null` 留在 `results`；未请求的指标不出现在两个列表中。请求无效、传输异常和执行失败仍会抛错。

schema 不变时可复用计划，通过 `connection.prepare(plan.sql)` 复用预编译语句，用完后调用 `destroySync()`。每次执行读取当前数据；schema 变化后重新生成计划。表引用采用 DuckDB 完整表名，如 `sales.orders`，特殊名称分别加双引号。

## 渲染离线报告

独立入口 `data_profiling/report` 将已有结果渲染为单文件 HTML，样式与图表全部内联：

```ts
import { writeFile } from 'node:fs/promises';
import { renderReport } from 'data_profiling/report';

const html = renderReport(results, {
  title: '订单数据画像',
  theme: 'light', // 'light'（默认）、'dark' 或 'auto'
  language: 'zh-CN', // 默认中文，可选 'en-US'
});
await writeFile('orders-report.html', html, 'utf8');
```

`renderReport` 同步接收 `readonly ProfileResult[]`。报告分别显示指标种类和结果条数，并按已有结果展示列类型、可跳转到对应列的质量观察、各列缺失率和重复组大小分布。列详情按类型优先展示相应的图表，例如文本词云、图像尺寸分布，以及时间序列的 ACF/PACF。相关性部分列出关联最强的列对，各方法的矩阵可展开查看。

详情表保留所有已提供的精确值和指标参数，包括原始整数、小数和时间字符串。“未提供”表示缺少该指标，“未定义”表示计算结果无定义。图表使用近似坐标，部分图表只预览高频值。

渲染器支持多表，校验协议 v1 输入，并对表名、列名、值和选项做 HTML 转义。报告可离线打开，使用原生展开和折叠交互。质量观察使用已有指标识别高基数、分布偏斜、类别不均衡和强关联。

采集同一张表的报告数据后，HTML 可以展示首尾样本、重复组的具体取值、数值散点图、缺失位置矩阵和缺失相关性热图。指定时间索引后可以绘制时间序列走势。已有的缺口起止点也可单独绘图。可选的 `run` 会记录生成时间、库版本、分析耗时和统计配置。

```ts
import { collectReportData } from 'data_profiling';

const tableData = await collectReportData(connection, 'orders', columns, { timeIndex: 'order_id' });
const html = renderReport(results, {
  tableData: [tableData],
  run: { generatedAt: new Date().toISOString(), libraryVersion: '0.0.1', configuration: { timeIndex: 'order_id' } },
});
```

`collectReportData` 使用与统计结果一致的表名。需要指定行顺序时可设置 `orderBy`。首尾各预览最多 10 行，重复组最多展示 10 组。逐行图均匀选取最多 240 行，散点图最多展示 12 个数值列对，优先展示关联较强的列对。缺失相关性热图使用全表计算，最多展示 24 个同时存在缺失和非缺失值的列。网页预览和导出的 HTML 均包含这些章节及样本和重复组的单元格取值。

报告默认使用简体中文，`language` 控制标题、指标名、参数名、类型名、图表文案和空状态，同时设置 HTML 的 `lang` 属性。原始表名、列名、数据值和自定义标题保持原样。指标 ID 可在悬浮提示中查看，未知的自定义指标沿用原名。

运行 `npm run build && node examples/report.mjs` 可用原生画像指标生成 `artifacts/orders-report.html`。

## 结果与精度

每条 `ProfileResult` 包含 `protocol_version`、`table_name`、`columns`、`metric`、`parameters` 和带 `type` / `value` 标签的 `value`。表级目标为 `[]`，单列为 `[name]`，列对为 `[a, b]`。

整数和小数以带类型的字符串保留精度；有损整数传输及格式错误的标量会被拒绝，包括频数及直方图计数。浮点结果使用数字或 `NaN`、`Infinity`、`-Infinity` 字符串。日期时间保留原生精度，带时区时间转为 UTC；时长使用纳秒。未定义结果使用带类型的 `null`，不适用或跳过的指标不返回记录。

`profile` 将浮点 NaN 计为缺失，数值边界保留无穷值。编译入口默认 `semantics: 'finite'`，缺失只计 SQL NULL，数值聚合排除非有限值；设置 `'extended'` 可使用前述 NaN 和无穷值口径。小数中位数及离散度沿用 DuckDB 原生精度。

完整频数、分位点、分箱、相关性和时序结果的结构与配置见[指标目录](./docs/metrics.md)。未知指标、参数和重复列名会在执行前被拒绝。

## 执行与资源

原生聚合由调用方连接控制并行度和内存。精确去重、完整频数和中位数需要相应状态；通过 `metrics` 选择所需指标，可控制计算与输出成本。

专项算法只导出分组后的值或必需的原始列，通过临时 Parquet 交换。列对指标不足两个适用字段时不启动 Python；秩相关只导出数值列。同一路径在单次请求中复用读取结果。Python worker 复用已加载算法，空闲 30 秒后退出；每次请求重新计算统计和文件元数据。成功和失败都会清理临时文件。需要各阶段共享一致快照时，使用调用方事务。

## 开发

### 官网在线体验

```sh
npm install
npm run dev:site
npm run build:site
```

体验站构建到 `build/`。浏览器代码在 `site/browser/`，本机引擎在 `site/server/`，共用的订单预设在 `site/samples/`。默认载入 128 条中文订单，左侧分页预览数据，右侧展示 `renderReport` 的输出。支持上传 CSV（含表头）、JSON、Parquet，最大 20 MB、200 列。可以切换常用统计、详细统计或本机全量统计，调整分箱数、语言和主题，并导出 HTML 报告。

常用和详细统计由浏览器内的 DuckDB-Wasm 计算，相关性覆盖前 20 个数值列。Wasm 引擎首次从固定版本的 CDN 载入。预览每页 25 行，统计使用完整数据。上传解析失败会回滚并保留当前数据。

推送到 `main` 后，[GitHub Actions](https://github.com/antvis/data-profiling/actions/workflows/deploy-pages.yml) 自动安装依赖、运行测试、构建并部署到 GitHub Pages，也支持手动触发。资源使用相对路径，支持自定义域名。仓库的 Settings → Pages 需要启用 GitHub Actions 发布来源；组织 Free 套餐下，Pages 需要公开仓库。

### 本机全量统计

安装仓库依赖后，在仓库目录配置 Python 并启动本机引擎。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r python-requirements.txt
PROFILING_PYTHON=.venv/bin/python npm run full:site
```

打开 [本机体验页](http://127.0.0.1:5174/)，或在官网允许浏览器连接本机引擎。选择「全量统计（本机）」，设置需要的列角色、时间索引和排序列，再点击「重新生成」。引擎调用 `profile()` 的完整指标目录，报告显示适用于当前数据的指标及其数量。数据留在设备上，本机引擎只监听回环地址。

预设订单已设置列角色和时间索引，并自带附件和图片。选择全量统计后点击「重新生成」即可看到 149/149。

上传的数据使用文件和图像角色时需要授权目录。在上述启动命令末尾加 `-- "/文件目录的绝对路径"`。数据里的路径可以是目录内的相对路径或绝对路径。引擎会从实际文件读取大小、时间和图像元数据。

### 测试与基准

Node.js 22.13 或以上：

```sh
npm install
npm test
node examples/node.js
node examples/profile.mjs
node examples/ava.mjs
PROFILING_PYTHON=.venv/bin/python npm test
node examples/profile.mjs .venv/bin/python
npm run bench -- 200000
PROFILING_PYTHON=.venv/bin/python npm run bench:algorithms -- 200000
npm pack
```

测试覆盖各指标族、精度、空表、参数、预编译复用和受限内存。基准覆盖混合表、唯一字符串、宽数值表、专项组合，以及 16 MB 限制下的 500 万行求和。测量基于本机内存表。

npm 首个版本 0.0.1 采用 ES Modules，提供 `profile`、`createProfilingPlan`、`BASIC_METRICS`、原生指标跳过诊断和结果协议 v1。
