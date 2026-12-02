import assert from 'node:assert/strict';
import sharp from 'sharp';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  profile,
  ALL_METRICS,
  BASIC_METRICS,
  dictionary,
  type ProfileOptions,
  type ProfileResult,
  type MetricValue,
} from 'data_profiling';
import { createProfilingPlan } from '../src/metrics/aggregates.js';
import { selectMetrics } from '../src/options.js';
import { columns as fixtureColumns, openFixture } from './fixture.js';

const integer = (value: string): MetricValue => ({ type: 'integer', value });
const number = (value: number): MetricValue => ({ type: 'number', value });
const get = (rows: ProfileResult[], metric: string, column?: string) =>
  rows.find((row) => row.metric === metric && (column ? row.columns[0] === column : !row.columns.length))?.value;

test('the default profiles specified columns with basic metrics in one native query', async (t) => {
  const c = await openFixture(t);
  let reads = 0;
  const rows = await profile({
    connection: {
      run: async () => { throw new Error('Unexpected export'); },
      runAndReadAll: (sql) => { reads++; return c.runAndReadAll(sql); },
    },
    table: 'sample',
    columns: [{ name: 'amount', type: 'DOUBLE' }],
  });
  assert.equal(reads, 1);
  assert.ok(Object.isFrozen(BASIC_METRICS));
  assert.deepEqual(get(rows, 'row_count'), integer('5'));
  assert.deepEqual(get(rows, 'distinct_count', 'amount'), integer('3'));
  assert.ok(rows.every((row) => !row.columns.length || row.columns[0] === 'amount'));
  assert.ok(rows.every((row) => (BASIC_METRICS as readonly string[]).includes(row.metric)));
  assert.deepEqual(rows, await profile({
    connection: c, table: 'sample', columns: [{ name: 'amount', type: 'DOUBLE' }], metrics: BASIC_METRICS,
  }));
});

test('profile reads omitted columns from the same DuckDB session', async (t) => {
  const c = await openFixture(t);
  await c.run(`CREATE TEMP VIEW "order's" AS
    SELECT '9007199254740993'::BIGINT AS id, 'web' AS channel
  `);
  const queries: string[] = [];
  const connection = {
    run: async () => { throw new Error('Unexpected export'); },
    runAndReadAll: (sql: string) => {
      queries.push(sql);
      return c.runAndReadAll(sql);
    },
  };
  const rows = await profile({
    connection,
    table: `"order's"`,
    metrics: ['row_count', 'min', 'declared_type'],
  });
  assert.equal(queries.length, 2);
  assert.match(queries[0], /pragma_table_info/);
  assert.deepEqual(get(rows, 'row_count'), integer('1'));
  assert.deepEqual(get(rows, 'min', 'id'), integer('9007199254740993'));
  assert.deepEqual(get(rows, 'declared_type', 'channel'), { type: 'string', value: 'VARCHAR' });
  assert.deepEqual(await profile({ connection, table: 'sample', metrics: [] }), []);
  await assert.rejects(profile({ connection, table: 'sample', metrics: ['unknown'] }), /Unknown metric/);
  await assert.rejects(profile({ connection, table: 'absent', metrics: [{ id: 'top_values', limit: -1 }] }), /top_values.limit/);
  await assert.rejects(profile({ connection, table: 'absent', metrics: [null] } as never), /Unknown metric/);
  assert.equal(queries.length, 2);
});

test('a fully qualified table name selects the requested schema in an attached database', async (t) => {
  const connection = await openFixture(t);
  await connection.run(`
    ATTACH ':memory:' AS sales;
    CREATE SCHEMA sales.sales;
    CREATE TABLE sales.sales.orders AS SELECT i AS amount, 'web' AS channel FROM range(3) t(i);
    CREATE TABLE sales.main.orders AS SELECT * FROM range(7);
  `);
  const options: ProfileOptions = {
    connection,
    table: 'sales.sales.orders',
    metrics: ['row_count', 'column_count', 'declared_type', 'numeric_histogram', 'value_counts', 'word_counts'],
  };
  const rows = await profile(options);
  assert.deepEqual(get(rows, 'row_count'), integer('3'));
  assert.deepEqual(get(rows, 'column_count'), integer('2'));
  assert.deepEqual(rows.filter(({ metric }) => metric === 'declared_type').map(({ columns, value }) => ({
    name: columns[0], type: value.value,
  })), [
    { name: 'amount', type: 'BIGINT' },
    { name: 'channel', type: 'VARCHAR' },
  ]);
  assert.deepEqual(new Set(rows.map(({ metric }) => metric)), new Set(options.metrics));
  assert.ok(rows.every(({ table_name }) => table_name === options.table));
});

test('inapplicable pair and ordered requests do not query or export', async () => {
  const connection = {
    run: async () => { throw new Error('Unexpected export'); },
    runAndReadAll: async () => { throw new Error('Unexpected query'); },
  };
  for (const metric of ['spearman_rho', 'kendall_tau', 'cramers_v', 'auto_correlation', 'phi_k']) {
    assert.deepEqual(await profile({
      connection,
      table: 'sample',
      columns: [{ name: 'n', type: 'INTEGER' }],
      metrics: [metric],
    }), []);
  }
  assert.deepEqual(await profile({
    connection,
    table: 'sample',
    columns: [{ name: 's', type: 'VARCHAR' }],
    metrics: ['is_nondecreasing'], orderBy: ['s'],
  }), []);
});

test('rank correlations read only numeric columns', async (t) => {
  const c = await openFixture(t);
  const columns = Object.entries(fixtureColumns).map(([name, type]) => ({ name, type }));
  const queries: string[] = [];
  const results = await profile({
    connection: {
      runAndReadAll: (sql) => { queries.push(sql); return c.runAndReadAll(sql); },
      run: async () => { throw new Error('Unexpected export'); },
    },
    table: 'sample',
    columns,
    metrics: ['spearman_rho'],
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /"amount".*"complete"/);
  assert.doesNotMatch(queries[0], /"channel"|"approved"|"empty"/);
  assert.deepEqual(results[0].columns, ['amount', 'complete']);
});

test('frequency transports preserve exact values and reject lossy or malformed scalars', async () => {
  const read = (type: string, value: unknown, count: unknown = '2') =>
    profile({
      connection: {
        run: async () => { throw new Error('Unexpected export'); },
        runAndReadAll: async () => ({ getRowObjectsJson: () => [{ value_counts: [{ value, count }] }] }),
      },
      table: 'sample',
      columns: [{ name: 'value', type }],
      metrics: ['value_counts'],
    });
  const exact = await read('BIGINT', '9007199254740993', '9007199254740995');
  assert.deepEqual(exact[0].value, {
    type: 'list', value: [{ type: 'object', value: {
      value: integer('9007199254740993'), count: integer('9007199254740995'),
    } }],
  });
  for (const [type, value, count] of [
    ['BIGINT', Number.MAX_SAFE_INTEGER + 1, '2'],
    ['BIGINT', '1', Number.MAX_SAFE_INTEGER + 1],
    ['DECIMAL(20,2)', 1.25, '2'],
    ['BOOLEAN', 'false', '2'],
    ['DOUBLE', 'invalid', '2'],
  ] as const) await assert.rejects(read(type, value, count), /Invalid|lossy/);
});

test('native histogram counts reject lossy integer transports', async () => {
  let reads = 0;
  await assert.rejects(profile({
    connection: {
      run: async () => { throw new Error('Unexpected export'); },
      runAndReadAll: async () => ({
        getRowObjectsJson: () => [
          ++reads === 1
            ? { lo0: 0, hi0: 2, n0: 4, d0: 2 }
            : { h0: [Number.MAX_SAFE_INTEGER + 1, '1'] },
        ],
      }),
    },
    table: 'sample',
    columns: [{ name: 'value', type: 'DOUBLE' }],
    metrics: ['numeric_histogram'], bins: 2,
  }), /lossy integer/);
});

test('profiling streaming metrics and Pearson use native aggregates without reading raw rows', async (t) => {
  const c = await openFixture(t);
  await c.run('CREATE TABLE profile_native AS SELECT i AS idx, i::DOUBLE - 2 AS x, i * 2 AS y FROM range(5) t(i)');
  const rows = await profile({
    connection: {
      run: async () => {
        throw new Error('Unexpected export');
      },
      runAndReadAll: (sql) => c.runAndReadAll(sql),
    },
    table: 'profile_native',
    metrics: [
      'observation_count',
      'present_count',
      'missing_rate',
      'distinct_rate',
      'is_unique',
      'negative_count',
      'negative_rate',
      'zero_count',
      'zero_rate',
      'infinity_count',
      'infinity_rate',
      'variance_samp',
      'stddev_samp',
      'cv',
      'range',
      'iqr',
      'mad',
      'skewness',
      'excess_kurtosis',
      'pearson_r',
      'column_type_counts',
    ],
  });
  assert.deepEqual(get(rows, 'observation_count', 'x'), integer('5'));
  assert.deepEqual(get(rows, 'present_count', 'x'), integer('5'));
  assert.deepEqual(get(rows, 'missing_rate', 'x'), number(0));
  assert.deepEqual(get(rows, 'distinct_rate', 'x'), number(1));
  assert.deepEqual(get(rows, 'is_unique', 'x'), { type: 'boolean', value: true });
  assert.deepEqual(get(rows, 'negative_count', 'x'), integer('2'));
  assert.deepEqual(get(rows, 'negative_rate', 'x'), number(0.4));
  assert.deepEqual(get(rows, 'zero_count', 'x'), integer('1'));
  assert.deepEqual(get(rows, 'zero_rate', 'x'), number(0.2));
  assert.deepEqual(get(rows, 'infinity_count', 'x'), integer('0'));
  assert.deepEqual(get(rows, 'variance_samp', 'x'), number(2.5));
  assert.deepEqual(get(rows, 'stddev_samp', 'x'), number(Math.sqrt(2.5)));
  assert.deepEqual(get(rows, 'cv', 'x'), { type: 'null', value: null });
  assert.deepEqual(get(rows, 'range', 'x'), number(4));
  assert.deepEqual(get(rows, 'iqr', 'x'), number(2));
  assert.deepEqual(get(rows, 'mad', 'x'), number(1));
  assert.deepEqual(get(rows, 'skewness', 'x'), number(0));
  const kurtosis = get(rows, 'excess_kurtosis', 'x');
  assert.ok(kurtosis?.type === 'number' && Math.abs(Number(kurtosis.value) + 1.2) < 1e-14);
  assert.equal(rows.filter((row) => row.metric === 'pearson_r').length, 3);
  assert.ok(
    rows
      .filter((row) => row.metric === 'pearson_r')
      .every((row) => row.value.type === 'number' && Math.abs(Number(row.value.value) - 1) < 1e-14)
  );
});

test('summaries, quantiles, histogram metadata and Pearson share one aggregate query', async (t) => {
  const c = await openFixture(t);
  await c.run('CREATE TABLE shared_stats AS SELECT i::DOUBLE AS x, i::DOUBLE * 2 AS y FROM range(5) t(i)');
  const queries: string[] = [];
  const rows = await profile({
    connection: {
      run: async () => { throw new Error('Unexpected export'); },
      runAndReadAll: (sql) => { queries.push(sql); return c.runAndReadAll(sql); },
    },
    table: 'shared_stats',
    columns: [{ name: 'x', type: 'DOUBLE' }, { name: 'y', type: 'DOUBLE' }],
    metrics: ['row_count', 'quantiles', 'numeric_histogram', 'pearson_r'],
    bins: 0,
  });
  assert.equal(queries.length, 2);
  assert.match(queries[0], /count\(\*\).*quantile_cont/s);
  assert.match(queries[0], /corr\(/);
  assert.doesNotMatch(queries[0], /count\(DISTINCT/i);
  assert.match(queries[1], /histogram\(/);
  assert.deepEqual(get(rows, 'row_count'), integer('5'));
  const correlation = rows.find(({ metric }) => metric === 'pearson_r')?.value;
  assert.ok(correlation?.type === 'number' && Math.abs(Number(correlation.value) - 1) < 1e-14);
});

test('mixed metric requests route quantiles by column type and run dependent calculations in order', async (t) => {
  const c = await openFixture(t);
  await c.run(`CREATE TABLE metric_routes AS SELECT * FROM (VALUES
    (1::DOUBLE, 1.25::DECIMAL(20,2), 'a'), (2, 1.75, 'a'),
    (3, 2.25, 'bb'), (4, 2.75, 'a')) t(n, d, category)`);
  const queries: string[] = [];
  const rows = await profile({
    connection: {
      run: async () => { throw new Error('Unexpected export'); },
      runAndReadAll: (sql) => { queries.push(sql); return c.runAndReadAll(sql); },
    },
    table: 'metric_routes',
    columns: [
      { name: 'n', type: 'DOUBLE' },
      { name: 'd', type: 'DECIMAL(20,2)' },
      { name: 'category', type: 'VARCHAR' },
    ],
    metrics: ['chi_squared_p_value', 'is_nondecreasing', 'quantiles', 'length_counts', 'row_count', 'chi_squared_statistic'],
    quantiles: [0.5],
    orderBy: ['n'],
  });
  assert.equal(queries.length, 5);
  assert.match(queries[0], /count\(\*\).*quantile_cont/s);
  assert.match(queries[1], /histogram\(/);
  assert.match(queries[2], /"d".*GROUP BY 1/);
  assert.match(queries[3], /"category".*GROUP BY 1/);
  assert.match(queries[4], /ORDER BY "n"/);

  assert.deepEqual(
    rows.filter(({ metric }) => metric === 'quantiles').map(({ columns, value }) => [columns[0], value]),
    [
      ['n', { type: 'object', value: { '0.5': number(2.5) } }],
      ['d', { type: 'object', value: { '0.5': { type: 'decimal', value: '2.000' } } }],
    ],
  );
  assert.deepEqual(
    rows.filter(({ metric }) => metric === 'chi_squared_p_value').map(({ columns }) => columns[0]),
    ['n', 'd', 'category'],
  );
  const pValue = get(rows, 'chi_squared_p_value', 'category');
  assert.ok(pValue?.type === 'number' && Math.abs(Number(pValue.value) - 0.317310507862914) < 1e-12);
  assert.equal(rows.at(-1)?.metric, 'is_nondecreasing');
});

test('shallow memory estimates use counts without reading raw rows', async (t) => {
  const c = await openFixture(t);
  await c.run("CREATE TABLE memory_counts AS SELECT * FROM (VALUES (1::INTEGER, 1::SMALLINT, 'a'), (NULL, 2, 'b')) t(a,b,c)");
  const queries: string[] = [];
  const options: ProfileOptions = {
    connection: {
      run: async () => { throw new Error('Unexpected export'); },
      runAndReadAll: (sql) => { queries.push(sql); return c.runAndReadAll(sql); },
    },
    table: 'memory_counts',
    columns: [
      { name: 'a', type: 'INTEGER' },
      { name: 'b', type: 'SMALLINT' },
      { name: 'c', type: 'VARCHAR' },
    ],
  };
  const metrics = ['column_memory_bytes', 'table_memory_bytes', 'mean_row_memory_bytes'];
  const rows = await profile({ ...options, metrics });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /^SELECT count\(\*\)/);
  assert.doesNotMatch(queries[0], /"c"/);
  assert.deepEqual(get(rows, 'column_memory_bytes', 'a'), integer('148'));
  assert.deepEqual(get(rows, 'column_memory_bytes', 'b'), integer('136'));
  assert.deepEqual(get(rows, 'table_memory_bytes'), integer('168'));
  assert.deepEqual(get(rows, 'mean_row_memory_bytes'), number(84));

  queries.length = 0;
  const combined = await profile({ ...options, metrics: [...metrics, 'spearman_rho'] });
  assert.equal(queries.length, 2);
  assert.match(queries[0], /"a" AS c0, "b" AS c1/);
  assert.match(queries[1], /^SELECT count\(\*\)/);
  assert.doesNotMatch(queries.join('\n'), /"c"/);
  assert.deepEqual(combined.filter(({ metric }) => metrics.includes(metric)), rows);
});

test('chi-square p-values handle both underflow tails and preserve subnormal results', async (t) => {
  const connection = await openFixture(t);
  await connection.run(`CREATE TABLE chi_tails AS SELECT
    CASE WHEN i = 0 THEN 'rare' ELSE 'common' END AS extreme,
    CASE WHEN i = 0 THEN 'rare' WHEN i < 1450 THEN 'common' END AS tiny,
    (i % 1999)::VARCHAR AS near_uniform FROM range(2000) t(i)`);
  const rows = await profile({ connection, table: 'chi_tails', metrics: ['row_count', 'chi_squared_p_value'] });
  assert.deepEqual(get(rows, 'chi_squared_p_value', 'extreme'), number(0));
  assert.deepEqual(get(rows, 'chi_squared_p_value', 'tiny'), number(2.11858664e-316));
  assert.deepEqual(get(rows, 'chi_squared_p_value', 'near_uniform'), number(1));
  assert.deepEqual(get(rows, 'row_count'), integer('2000'));
});

test('Unicode classifies Extension H ideographs and the Latin-1 Supplement', async (t) => {
  const connection = await openFixture(t);
  await connection.run('CREATE TABLE unicode_ranges AS SELECT chr(201552) AS han, chr(233) AS latin');
  const metrics = ['unicode_category_frequencies', 'unicode_block_frequencies', 'unicode_script_frequencies'];
  const rows = await profile({ connection, table: 'unicode_ranges', metrics });
  for (const [column, labels] of [
    ['han', ['Other Letter', 'CJK Ext H', 'Han']],
    ['latin', ['Lowercase Letter', 'Latin 1 Sup', 'Latin']],
  ] as const) {
    metrics.forEach((metric, i) => {
      assert.deepEqual(get(rows, metric, column), {
        type: 'list', value: [{ type: 'object', value: { value: { type: 'string', value: labels[i] }, count: integer('1') } }],
      });
    });
  }
});

test('profiling supports extended and finite semantics for single-query aggregates', async (t) => {
  const c = await openFixture(t);
  await c.run(
    `CREATE TABLE profile_special AS SELECT * FROM (VALUES (1::DOUBLE), (0), ('Infinity'), ('-Infinity'), ('NaN'), (NULL)) t(x)`
  );
  const metrics = [
    'observation_count',
    'present_count',
    'null_count',
    'missing_count',
    'missing_rate',
    'distinct_count',
    'min',
    'max',
    'stddev',
    'variance_samp',
    'negative_count',
    'infinity_count',
    'infinity_rate',
  ];
  const rows = await profile({ connection: c, table: 'profile_special', metrics });
  assert.deepEqual(get(rows, 'present_count', 'x'), integer('4'));
  assert.deepEqual(get(rows, 'missing_count', 'x'), integer('2'));
  assert.deepEqual(get(rows, 'missing_rate', 'x'), number(1 / 3));
  assert.deepEqual(get(rows, 'distinct_count', 'x'), integer('4'));
  assert.deepEqual(get(rows, 'negative_count', 'x'), integer('1'));
  assert.deepEqual(get(rows, 'infinity_count', 'x'), integer('2'));
  assert.deepEqual(get(rows, 'infinity_rate', 'x'), number(1 / 3));
  assert.deepEqual(get(rows, 'min', 'x'), { type: 'number', value: '-Infinity' });
  assert.deepEqual(get(rows, 'max', 'x'), { type: 'number', value: 'Infinity' });
  assert.deepEqual(get(rows, 'variance_samp', 'x'), { type: 'number', value: 'NaN' });
  const finite = await profile({
    connection: c,
    table: 'profile_special',
    metrics: ['null_count', 'min', 'max'],
    nativeSemantics: 'finite',
  });
  assert.deepEqual(get(finite, 'null_count', 'x'), integer('1'));
  assert.deepEqual(get(finite, 'min', 'x'), number(0));
  assert.deepEqual(get(finite, 'max', 'x'), number(1));
});

test('profiling table missingness and duplicate groups retain empty-table and group semantics', async (t) => {
  const c = await openFixture(t);
  await c.run(
    `CREATE TABLE profile_duplicates AS SELECT * FROM (VALUES (1,'a'),(1,'a'),(2,NULL),(2,NULL),(2,NULL),(3,'b')) t(n,s)`
  );
  const metrics = [
    'missing_cell_count',
    'missing_cell_rate',
    'columns_with_missing_count',
    'all_missing_column_count',
    'duplicate_group_count',
    'duplicate_group_rate',
    'duplicate_group_row_count',
  ];
  const rows = await profile({
    connection: c,
    table: 'profile_duplicates',
    metrics,
  });
  assert.deepEqual(get(rows, 'missing_cell_count'), integer('3'));
  assert.deepEqual(get(rows, 'missing_cell_rate'), number(0.25));
  assert.deepEqual(get(rows, 'columns_with_missing_count'), integer('1'));
  assert.deepEqual(get(rows, 'all_missing_column_count'), integer('0'));
  assert.deepEqual(get(rows, 'duplicate_group_count'), integer('2'));
  assert.deepEqual(get(rows, 'duplicate_group_rate'), number(1 / 3));
  assert.deepEqual(get(rows, 'duplicate_group_row_count'), { type: 'list', value: [integer('3'), integer('2')] });
  await c.run('DELETE FROM profile_duplicates');
  const empty = await profile({
    connection: c,
    table: 'profile_duplicates',
    metrics,
  });
  for (const metric of metrics)
    assert.deepEqual(
      get(empty, metric),
      metric === 'duplicate_group_row_count'
        ? { type: 'list', value: [] }
        : metric.endsWith('_rate')
        ? number(0)
        : integer('0')
    );
});

test(
  'all profiling metric families execute with weighted text, file/image I/O, correlations and time series',
  async (t) => {
    const c = await openFixture(t);
    const directory = await mkdtemp(join(tmpdir(), 'profiling-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, 'file.txt'), 'hello world');
    await sharp({ create: { width: 6, height: 4, channels: 3, background: 'blue' } })
      .withExif({ IFD0: { Make: 'profiling test' } }).jpeg().toFile(join(directory, 'image.jpg'));
    await c.run(
      `CREATE TABLE profile_all AS SELECT i AS idx, sin(i*.7)+i%3 AS ts, i::DOUBLE AS x, i*2.0 AS y,
    i%2=0 AS b, 'a'||(i%3) AS cat, 'b'||(i%2) AS cat2, 'Hello 中文 😀 world!' AS s,
    'https://example.com/p?q=1#f' AS url, '/a/b.txt' AS path, ?::VARCHAR AS file, ?::VARCHAR AS image,
    DATE '2026-01-01' + i::INTEGER AS day FROM range(128) t(i)`,
      [join(directory, 'file.txt'), join(directory, 'image.jpg')]
    );
    const rows = await profile({
      connection: c,
      table: 'profile_all',
      metrics: ALL_METRICS,
      timeIndex: 'idx',
      types: { ts: 'timeseries', s: 'text', url: 'url', path: 'path', file: 'file', image: 'image' },
      lags: 5,
    });
    const idsByColumnCount = [dictionary.table, dictionary.column, dictionary.columnPair].map(
      (families) => Object.values(families).flatMap((metrics) => Object.keys(metrics))
    );
    const dictionaryIds = idsByColumnCount.flat();
    assert.deepEqual(dictionaryIds, ALL_METRICS);
    assert.equal(new Set(dictionaryIds).size, dictionaryIds.length);
    for (const { columns, metric } of rows) {
      assert.ok(idsByColumnCount[columns.length]?.includes(metric), `${metric} has ${columns.length} result columns`);
    }
    const present = new Set(rows.map((row) => row.metric));
    assert.deepEqual(
      ALL_METRICS.filter((metric) => !present.has(metric)),
      []
    );
    assert.equal(new Set(rows.map((row) => JSON.stringify([row.columns, row.metric]))).size, rows.length);
    assert.deepEqual(get(rows, 'mean_image_width', 'image'), number(6));
    assert.deepEqual(get(rows, 'min_image_height', 'image'), integer('4'));
    assert.deepEqual(get(rows, 'median_image_area', 'image'), number(24));
    assert.deepEqual(get(rows, 'duplicate_image_hash_count', 'image'), integer('127'));
    assert.deepEqual(get(rows, 'path_common_prefix', 'path'), { type: 'string', value: '/a/b.txt' });
    assert.deepEqual(get(rows, 'singleton_count', 'x'), integer('128'));
    assert.deepEqual(get(rows, 'singleton_rate', 'x'), number(1));
    assert.deepEqual(get(rows, 'character_count', 's'), integer(String([...'Hello 中文 😀 world!'].length * 128)));
    const quantiles = get(rows, 'quantiles', 'x');
    assert.equal(quantiles?.type, 'object');
    if (quantiles?.type === 'object') assert.deepEqual(quantiles.value['0.5'], number(63.5));
    assert.deepEqual(get(rows, 'invalid_date_count', 'day'), integer('0'));
    assert.deepEqual(get(rows, 'gap_count', 'ts'), integer('0'));
    assert.deepEqual(get(rows, 'time_index_observation_count'), integer('128'));
    assert.equal(get(rows, 'acf', 'ts')?.type, 'list');
    assert.equal(get(rows, 'pacf', 'ts')?.type, 'list');
    assert.equal(get(rows, 'adf_p_value', 'ts')?.type, 'number');
    assert.doesNotThrow(() => JSON.stringify(rows));
  }
);

test('ordered tests return defined partial autocorrelations and handle a degenerate unit-root regression', async (t) => {
  const c = await openFixture(t);
  await c.run('CREATE TABLE degenerate_series AS SELECT i AS idx, i::DOUBLE AS ramp, 1::DOUBLE AS flat FROM range(12) r(i)');
  const results = await profile({
    connection: c,
    table: 'degenerate_series',
    timeIndex: 'idx', types: { ramp: 'timeseries', flat: 'timeseries' }, metrics: ['adf_p_value', 'pacf'], lags: 3,
  });
  assert.deepEqual(get(results, 'adf_p_value', 'ramp'), { type: 'null', value: null });
  const pacf = get(results, 'pacf', 'flat');
  assert.equal(pacf?.type, 'list');
  if (pacf?.type === 'list') assert.deepEqual(pacf.value.map((lag) => lag.type === 'object' && lag.value.coefficient),
    [number(1), number(0), number(0), number(0)]);
});

test(
  'profiling optional stages handle empty inputs, invalid dates and missing files explicitly',
  async (t) => {
    const c = await openFixture(t);
    await c.run(`CREATE TABLE profile_dates AS SELECT * FROM (VALUES ('2026-01-01'),('bad'),('bad'),(NULL)) t(d)`);
    const rows = await profile({
      connection: c,
      table: 'profile_dates',
      types: { d: 'date' },
      metrics: ['invalid_date_distinct_count', 'invalid_date_count', 'invalid_date_rate', 'datetime_histogram'],
    });
    assert.deepEqual(get(rows, 'invalid_date_distinct_count', 'd'), integer('1'));
    assert.deepEqual(get(rows, 'invalid_date_count', 'd'), integer('2'));
    assert.deepEqual(get(rows, 'invalid_date_rate', 'd'), number(0.5));
    await c.run('DELETE FROM profile_dates');
    const empty = await profile({
      connection: c,
      table: 'profile_dates',
      types: { d: 'date' },
      metrics: ['invalid_date_count', 'value_counts', 'datetime_histogram'],
    });
    assert.deepEqual(get(empty, 'invalid_date_count', 'd'), integer('0'));
    assert.deepEqual(get(empty, 'value_counts', 'd'), { type: 'list', value: [] });
    await c.run(`INSERT INTO profile_dates VALUES ('/does/not/exist')`);
    await assert.rejects(
      profile({
        connection: c,
        table: 'profile_dates',
        types: { d: 'file' },
        metrics: ['file_size_bytes'],
      }),
      /ENOENT/
    );
  }
);

test('profiling classifies complex types and prototype-like column names from the shared native schema', async (t) => {
  const c = await openFixture(t);
  await c.run(`CREATE TABLE profile_names AS SELECT [1] AS "constructor", 2 AS "__proto__", 'x' AS s`);
  const rows = await profile({
    connection: c,
    table: 'profile_names',
    types: { s: 'text' },
    metrics: ['profiling_type', 'present_count', 'singleton_count', 'pearson_r'],
  });
  assert.deepEqual(get(rows, 'profiling_type', 'constructor'), { type: 'string', value: 'Unsupported' });
  assert.deepEqual(get(rows, 'profiling_type', '__proto__'), { type: 'string', value: 'Numeric' });
  assert.equal(get(rows, 'singleton_count', 'constructor'), undefined);
  assert.equal(
    rows.some((row) => row.metric === 'pearson_r'),
    false
  );
  const metadata = createProfilingPlan('profile_names', [
    { name: 'constructor', type: 'INTEGER[]' },
    { name: '__proto__', type: 'INTEGER' },
    { name: 's', type: 'VARCHAR' },
  ], { metrics: selectMetrics(['profiling_type', 'declared_type']) });
  assert.doesNotMatch(metadata.sql, /query_table/);
  await c.run('CREATE TABLE profile_constant AS SELECT 1.0 AS n FROM range(5)');
  const constant = await profile({
    connection: c,
    table: 'profile_constant',
    metrics: ['skewness', 'excess_kurtosis'],
  });
  assert.deepEqual(get(constant, 'skewness', 'n'), number(0));
  assert.deepEqual(get(constant, 'excess_kurtosis', 'n'), number(0));
});

test('native profiling quantiles and histograms preserve NumPy boundary conventions without export', async (t) => {
  const c = await openFixture(t);
  await c.run(
    `CREATE TABLE profile_bins AS SELECT * FROM (VALUES (0::DOUBLE),(1),(2),(3),('Infinity'),('NaN'),(NULL))t(n)`
  );
  const connection = {
    run: async () => {
      throw Error('Unexpected export');
    },
    runAndReadAll: (sql: string) => c.runAndReadAll(sql),
  };
  const rows = await profile({
    connection,
    table: 'profile_bins',
    metrics: ['quantiles', 'numeric_histogram', 'chi_squared_statistic'],
    bins: 3,
    quantiles: [0, 0.5, 1],
  });
  const histogram = get(rows, 'numeric_histogram', 'n');
  assert.deepEqual(histogram, {
    type: 'object',
    value: {
      counts: { type: 'list', value: [integer('1'), integer('1'), integer('2')] },
      edges: { type: 'list', value: [number(0), number(1), number(2), number(3)] },
    },
  });
  const quantiles = get(rows, 'quantiles', 'n');
  assert.deepEqual(quantiles, {
    type: 'object',
    value: { '0': number(0), '0.5': number(2), '1': { type: 'number', value: 'Infinity' } },
  });
  const density = await profile({
    connection,
    table: 'profile_bins',
    metrics: ['numeric_histogram'],
    bins: 3,
    density: true,
  });
  assert.deepEqual(get(density, 'numeric_histogram', 'n'), {
    type: 'object',
    value: {
      counts: { type: 'list', value: [number(0.25), number(0.25), number(0.5)] },
      edges: { type: 'list', value: [number(0), number(1), number(2), number(3)] },
    },
  });
  await c.run('DELETE FROM profile_bins');
  const empty = await profile({
    connection,
    table: 'profile_bins',
    metrics: ['quantiles', 'numeric_histogram', 'chi_squared_p_value'],
  });
  assert.deepEqual(get(empty, 'numeric_histogram', 'n'), {
    type: 'object',
    value: { counts: { type: 'list', value: [] }, edges: { type: 'list', value: [] } },
  });
  assert.deepEqual(get(empty, 'chi_squared_p_value', 'n'), number(0));
});

test('native histograms merge rounded bin boundaries for large integers without losing observations', async (t) => {
  const c = await openFixture(t);
  await c.run('CREATE TABLE close_integers AS SELECT * FROM (VALUES (9007199254740993::BIGINT), (9007199254740994), (9007199254740995)) t(n)');
  const rows = await profile({
    connection: c,
    table: 'close_integers',
    metrics: ['min', 'numeric_histogram'], bins: 10,
  });
  assert.deepEqual(get(rows, 'min', 'n'), integer('9007199254740993'));
  assert.deepEqual(get(rows, 'numeric_histogram', 'n'), {
    type: 'object', value: {
      counts: { type: 'list', value: [integer('1'), integer('2')] },
      edges: { type: 'list', value: [number(9007199254740992), number(9007199254740994), number(9007199254740996)] },
    },
  });
});

test('numeric histograms keep finite, increasing edges for extreme ranges and clamp automatic bin counts', async (t) => {
  const connection = await openFixture(t);
  await connection.run(`CREATE TABLE outer_bins AS SELECT
    CASE i WHEN 0 THEN -1e308::DOUBLE WHEN 1 THEN 1e308::DOUBLE END AS extremes,
    CASE WHEN i < 2 THEN '5e-324'::DOUBLE END AS tiny,
    CASE WHEN i = 999 THEN 1e9 ELSE (i % 7) * 0.01 END AS outlier
    FROM range(1000) t(i)`);
  const rows = await profile({
    connection, table: 'outer_bins', metrics: ['numeric_histogram', 'chi_squared_p_value'], bins: 0,
  });
  for (const [column, observations] of [['extremes', 2], ['tiny', 2], ['outlier', 1000]] as const) {
    const histogram = get(rows, 'numeric_histogram', column);
    assert.equal(histogram?.type, 'object');
    const { counts, edges } = histogram.value;
    assert.equal(counts.type, 'list');
    assert.equal(edges.type, 'list');
    const bounds = edges.value.map(({ value }) => Number(value));
    assert.ok(bounds.every((bound, i) => Number.isFinite(bound) && (i === 0 || bound > bounds[i - 1])));
    assert.equal(counts.value.reduce((sum, bin) => sum + Number(bin.value), 0), observations);
  }
  assert.deepEqual(get(rows, 'chi_squared_p_value', 'outlier'), number(0));
  const density = await profile({
    connection, table: 'outer_bins', columns: [{ name: 'extremes', type: 'DOUBLE' }],
    metrics: ['numeric_histogram'], bins: 1, density: true,
  });
  const histogram = get(density, 'numeric_histogram', 'extremes');
  assert.equal(histogram?.type, 'object');
  assert.deepEqual(histogram.value.counts, { type: 'list', value: [number(5e-309)] });
});

test('64-bit integer quantiles keep out-of-range signed and unsigned values exact', async (t) => {
  const connection = await openFixture(t);
  await connection.run(`CREATE TABLE large_quantiles AS SELECT * FROM (VALUES
    ('-9007199254740995'::BIGINT, '18446744073709551613'::UBIGINT),
    ('-9007199254740993'::BIGINT, '18446744073709551615'::UBIGINT)) t(signed, unsigned)`);
  const rows = await profile({ connection, table: 'large_quantiles', metrics: ['quantiles'], quantiles: [0, 0.5, 1] });
  assert.deepEqual(get(rows, 'quantiles', 'signed'), { type: 'object', value: {
    '0': integer('-9007199254740995'), '0.5': { type: 'decimal', value: '-9007199254740994.0' }, '1': integer('-9007199254740993'),
  } });
  assert.deepEqual(get(rows, 'quantiles', 'unsigned'), { type: 'object', value: {
    '0': integer('18446744073709551613'), '0.5': { type: 'decimal', value: '18446744073709551614.0' }, '1': integer('18446744073709551615'),
  } });
});

test('date strings order time series by parsed time and numeric time indices reject infinity', async (t) => {
  const connection = await openFixture(t);
  await connection.run(`CREATE TABLE date_series AS SELECT * FROM (VALUES
    ('1/2/2026', 2), ('1/10/2026', 10), ('1/3/2026', 3)) t(day, value)`);
  const options: ProfileOptions = {
    connection, table: 'date_series', types: { day: 'date' }, timeIndex: 'day',
    metrics: ['mean_time_index_step', 'is_strictly_increasing'],
  };
  const chronological = await profile(options);
  assert.deepEqual(get(chronological, 'mean_time_index_step'), { type: 'duration', value: { amount: '345600000000000', unit: 'nanosecond' } });
  assert.deepEqual(get(chronological, 'is_strictly_increasing', 'value'), { type: 'boolean', value: true });
  const explicit = await profile({ ...options, orderBy: ['day'] });
  assert.deepEqual(get(explicit, 'is_strictly_increasing', 'value'), { type: 'boolean', value: false });
  await connection.run(`CREATE TABLE infinite_index AS SELECT * FROM (VALUES (1::DOUBLE), ('Infinity')) t(idx)`);
  await assert.rejects(profile({ connection, table: 'infinite_index', timeIndex: 'idx', metrics: ['time_index_end'] }), /timeIndex must not contain infinite/);
});

test('profiling validates requests before I/O and propagates query failures', async (t) => {
  const c = await openFixture(t);
  const columns = Object.entries(fixtureColumns).map(([name, type]) => ({ name, type }));
  await assert.rejects(
    profile({ connection: c, table: { name: 'sample' } } as never),
    /tableName must be a non-empty string/,
  );
  for (const options of [
    { metrics: ['unknown'] },
    { nativeSemantics: 'unknown' },
    { onSkip: true },
    { types: { unknown: 'text' } },
    { orderBy: ['unknown'] },
    { bins: -1 },
    { quantiles: [2] },
    { significance: 0 },
    { maxlag: 1.5 },
    { autolag: 'other' },
    { metrics: [{ id: 'mad', unknown: 1 }] },
  ]) {
    await assert.rejects(profile({ connection: c, table: 'sample', columns, ...options } as never));
  }
  await assert.rejects(profile({
    connection: {
      runAndReadAll: async () => { throw new Error('Grouped query failed'); },
      run: async () => { throw new Error('Unexpected export'); },
    },
    table: 'sample',
    columns,
    metrics: ['word_counts'],
  }), /Grouped query failed/);
});

test('native profiling frequencies preserve integer precision, ties and empty values', async (t) => {
  const c = await openFixture(t);
  await c.run(`CREATE TABLE profile_frequency AS SELECT * FROM (VALUES
    ('9007199254740993'::BIGINT, true, 'a'), ('9007199254740993', false, 'a'),
    ('9007199254740994', false, ''), (NULL,NULL,NULL)) t(n,b,s)`);
  const metrics = [
    'value_counts',
    'value_counts_by_value',
    'singleton_count',
    'singleton_rate',
    'category_imbalance_score',
    'boolean_mode',
    'boolean_mode_count',
  ];
  const rows = await profile({
    connection: c,
    table: 'profile_frequency',
    metrics,
  });
  assert.deepEqual(get(rows, 'boolean_mode', 'b'), { type: 'boolean', value: false });
  assert.deepEqual(get(rows, 'boolean_mode_count', 'b'), integer('2'));
  assert.deepEqual(get(rows, 'singleton_rate', 'n'), number(1 / 3));
  const values = get(rows, 'value_counts_by_value', 'n');
  assert.equal(values?.type, 'list');
  if (values?.type === 'list')
    assert.deepEqual(values.value[0], {
      type: 'object',
      value: { value: integer('9007199254740993'), count: integer('2') },
    });
  await c.run('DELETE FROM profile_frequency');
  const empty = await profile({
    connection: c,
    table: 'profile_frequency',
    metrics,
  });
  assert.deepEqual(get(empty, 'boolean_mode', 'b'), { type: 'null', value: null });
  assert.deepEqual(get(empty, 'boolean_mode_count', 'b'), integer('0'));
  assert.deepEqual(get(empty, 'category_imbalance_score', 's'), number(0));
});

test(
  'profiling grouped quantiles preserve large integers and decimals and file reads see changes',
  async (t) => {
    const c = await openFixture(t);
    await c.run(`CREATE TABLE profile_precise AS SELECT
    '1267650600228229401496703205376'::HUGEINT + i AS h,
    '12345678901234567890.123456780'::DECIMAL(38,9)+i*.000000001 AS d FROM range(5)t(i)`);
    const rows = await profile({
      connection: c,
      table: 'profile_precise',
      metrics: ['quantiles'],
      quantiles: [0.125, 0.5],
    });
    const h = get(rows, 'quantiles', 'h'),
      d = get(rows, 'quantiles', 'd');
    assert.equal(h?.type, 'object');
    assert.equal(d?.type, 'object');
    if (h?.type === 'object') {
      assert.deepEqual(h.value['0.5'], integer('1267650600228229401496703205378'));
      assert.deepEqual(h.value['0.125'], { type: 'decimal', value: '1267650600228229401496703205376.5' });
    }
    if (d?.type === 'object') {
      assert.deepEqual(d.value['0.5'], { type: 'decimal', value: '12345678901234567890.1234567820' });
      assert.deepEqual(d.value['0.125'], { type: 'decimal', value: '12345678901234567890.1234567805' });
    }
    const directory = await mkdtemp(join(tmpdir(), 'profiling-file-cache-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, 'file');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, 'a');
    await c.run('CREATE TABLE profile_changed(p VARCHAR)');
    await c.run('INSERT INTO profile_changed VALUES (?)', [path]);
    const read = () =>
      profile({
        connection: c,
        table: 'profile_changed',
        columns: [{ name: 'p', type: 'VARCHAR' }],
        metrics: ['file_size_bytes'], types: { p: 'file' },
      });
    const first = get(await read(), 'file_size_bytes', 'p');
    await writeFile(path, 'longer');
    const second = get(await read(), 'file_size_bytes', 'p');
    assert.notDeepEqual(first, second);
    const concurrent = await Promise.all([read(), read()]);
    assert.deepEqual(concurrent[0], concurrent[1]);
  }
);

test(
  'profiling ordered stages detect gaps, parse date bounds and recover after a failed request',
  async (t) => {
    const c = await openFixture(t);
    await c.run(
      `CREATE TABLE profile_gaps AS SELECT * FROM (VALUES (0,1.0),(1,2.0),(2,NULL),(50,3.0),(51,4.0),(52,5.0))t(idx,n)`
    );
    const rows = await profile({
      connection: c,
      table: 'profile_gaps',
      timeIndex: 'idx',
      types: { n: 'timeseries' },
      metrics: ['gap_count', 'gap_endpoints', 'min_gap', 'is_strictly_increasing'],
    });
    assert.deepEqual(get(rows, 'gap_count', 'n'), integer('1'));
    assert.deepEqual(get(rows, 'min_gap', 'n'), number(49));
    assert.deepEqual(get(rows, 'gap_endpoints', 'n'), {
      type: 'list',
      value: [{ type: 'list', value: [integer('1'), integer('50')] }],
    });
    assert.deepEqual(get(rows, 'is_strictly_increasing', 'n'), { type: 'boolean', value: true });
    await c.run(`CREATE TABLE profile_bounds AS SELECT * FROM (VALUES ('2026-01-01'),('2026-01-03'),('bad'))t(d)`);
    await assert.rejects(
      profile({
        connection: c,
        table: 'profile_bounds',
        types: { d: 'file' }, metrics: ['file_size_bytes'],
      }),
      /ENOENT/
    );
    const parsed = await profile({
      connection: c,
      table: 'profile_bounds',
      types: { d: 'date' },
      metrics: ['min_timestamp', 'max_timestamp', 'time_span'],
    });
    assert.deepEqual(get(parsed, 'min_timestamp', 'd'), { type: 'timestamptz', value: '2026-01-01T00:00:00Z' });
    assert.deepEqual(get(parsed, 'time_span', 'd'), {
      type: 'duration',
      value: { amount: '172800000000000', unit: 'nanosecond' },
    });
  }
);
