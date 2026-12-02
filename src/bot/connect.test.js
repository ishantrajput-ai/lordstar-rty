import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { guardListen } from './connect.js';

test('a viewer that cannot bind its port reports false instead of crashing the run', async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const { port } = blocker.address();
  const ok = await guardListen(() => http.createServer().listen(port, '127.0.0.1'));
  assert.equal(ok, false);
  blocker.close();
  const server = { s: null };
  const up = await guardListen(() => {
    server.s = http.createServer().listen(0, '127.0.0.1');
  });
  assert.equal(up, true);
  server.s.close();
});

test('the CLI refuses settings that would write an invalid event log', async () => {
  const { loadConfig } = await import('../config.js');
  assert.throws(() => loadConfig(['--time-limit-s', 'oops']), /time-limit-s/);
  assert.throws(() => loadConfig(['--run-index', '0']), /run-index/);
  assert.throws(() => loadConfig(['--seed', 'x']), /seed/);
  assert.throws(() => loadConfig(['--run-id', 'bad id']), /run-id/);
  assert.equal(loadConfig(['--seed', '2024', '--time-limit-s', '420']).timeLimitS, 420);
});
