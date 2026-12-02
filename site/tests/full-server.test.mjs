import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFullProfileHandler } from '../server/full-server.mjs';

test('the local engine profiles trusted uploads within the configured file directory', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'data-profiling-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fileRoot = join(directory, 'files');
  const outside = join(directory, 'outside.txt');
  await mkdir(fileRoot);
  await writeFile(join(fileRoot, 'receipt.txt'), 'sample');
  await writeFile(outside, 'outside');
  await symlink(outside, join(fileRoot, 'outside.txt'));

  const server = createServer(createFullProfileHandler({ fileRoot }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/full-profile`;
  const trustedOrigin = 'https://data-profiling.antv.vision';
  function upload(path, origin = trustedOrigin) {
    const body = new FormData();
    body.set('options', JSON.stringify({ bins: 10, types: { path: 'file' } }));
    body.set('dataset', new File([`path\n${path}\n${path}\n`], 'orders.csv'));
    return fetch(endpoint, { method: 'POST', headers: { Origin: origin, 'X-Data-Profiling': '1' }, body });
  }

  const preflight = await fetch(endpoint, {
    method: 'OPTIONS', headers: { Origin: trustedOrigin, 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), trustedOrigin);

  const accepted = await upload('receipt.txt');
  const { results, error } = await accepted.json();
  assert.equal(accepted.status, 200, error);
  assert.deepEqual(results.find((row) => row.metric === 'file_size_bytes')?.value, {
    type: 'list', value: [{ type: 'object', value: {
      path: { type: 'string', value: 'receipt.txt' },
      bytes: { type: 'integer', value: '6' },
      count: { type: 'integer', value: '2' },
    } }],
  });

  const untrusted = await upload('receipt.txt', 'https://unrelated.example');
  assert.equal(untrusted.status, 403);
  assert.equal(untrusted.headers.get('Access-Control-Allow-Origin'), null);

  const outsideRoot = await upload('outside.txt');
  assert.equal(outsideRoot.status, 400);
  assert.match((await outsideRoot.json()).error, /outside fileRoot/);
});
