import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeArgs, START_SCRIPT, DRAIN_SCRIPT, STOP_SCRIPT } from './recorder.js';

test('chromeArgs opens the viewer as an isolated app window that keeps rendering in the background', () => {
  const args = chromeArgs({ debugPort: 9333, profileDir: '/tmp/p', url: 'http://localhost:3007', width: 1280, height: 720 });
  assert.ok(args.includes('--app=http://localhost:3007'));
  assert.ok(args.includes('--user-data-dir=/tmp/p'));
  assert.ok(args.includes('--remote-debugging-port=9333'));
  assert.ok(args.includes('--window-size=1280,720'));
  assert.ok(args.includes('--disable-backgrounding-occluded-windows'));
});

test('page scripts are valid JavaScript expressions', () => {
  for (const src of [START_SCRIPT(30, 6e6), DRAIN_SCRIPT, STOP_SCRIPT]) {
    assert.doesNotThrow(() => new Function(`return ${src}`));
  }
});

test('a bad CHROME_PATH is a clean rejection, never a crash of the run', async () => {
  const { startRecorder } = await import('./recorder.js');
  const os = await import('node:os');
  await assert.rejects(startRecorder({ url: 'http://localhost:1', outFile: '/dev/null', chromePath: os.tmpdir() }), /Chrome not found/);
  await assert.rejects(startRecorder({ url: 'http://localhost:1', outFile: '/dev/null', chromePath: '/no/such/chrome' }), /Chrome not found/);
});
