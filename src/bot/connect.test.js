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
