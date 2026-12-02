import assert from 'node:assert/strict';
import test from 'node:test';
import { findHeavyApps, latencyStatus, localOllamaBase, parseDiskAvailable, parseJavaMajor, parseSwapUsed,
  parseVmStat, swapStatus } from './preflight.js';

const GiB = 1024 ** 3;

test('reads common Java version banners, including legacy 1.x', () => {
  assert.equal(parseJavaMajor('openjdk version "17.0.21.1" 2026-10-20'), 17);
  assert.equal(parseJavaMajor('java version "1.8.0_463"'), 8);
  assert.equal(parseJavaMajor('openjdk 24-ea 2025-03-18'), 24);
  assert.equal(parseJavaMajor('No Java runtime present'), null);
});

test('reads macOS page and swap sizes and reports exact threshold boundaries', () => {
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:           8410.\n';
  assert.deepEqual(parseVmStat(vm), { pageSize: 16384, freeBytes: 8410 * 16384 });
  assert.equal(parseVmStat('Pages free: 8410.'), null);
  assert.equal(parseSwapUsed('vm.swapusage: total = 4096.00M  used = 3072.00M  free = 1024.00M  (encrypted)'), 3 * GiB);
  assert.equal(parseSwapUsed('vm.swapusage: used = 5.25GiB free = 0M'), 5.25 * GiB);
  assert.equal(parseSwapUsed('unknown'), null);
  assert.equal(swapStatus(3 * GiB), 'green');
  assert.equal(swapStatus(3 * GiB + 1), 'amber');
  assert.equal(swapStatus(5 * GiB), 'amber');
  assert.equal(swapStatus(5 * GiB + 1), 'red');
});

test('reads available disk space from df POSIX 1 KiB blocks', () => {
  const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 8000000 2200000 5800000 28% /System/Volumes/Data\n';
  assert.equal(parseDiskAvailable(df), 5800000 * 1024);
  assert.equal(parseDiskAvailable('df: no filesystem found'), null);
});

test('lists expected heavy applications and Chrome only at five or more helpers', () => {
  const launcherPath = name => `/Applications/${name}.app/Contents/MacOS/${name}`;
  const helpers = Array.from({ length: 5 }, () => launcherPath('Google Chrome Helper (Renderer)'));
  const samples = ['Codex', 'ChatGPT', 'Slack', 'zoom.us', 'Spotify'].map(launcherPath);
  assert.deepEqual(findHeavyApps([...samples, '/usr/local/bin/com.docker.backend', ...helpers].join('\n')),
    ['Codex', 'ChatGPT', 'Slack', 'Zoom', 'Spotify', 'Docker', 'Google Chrome (5 helpers)']);
  assert.deepEqual(findHeavyApps([launcherPath('Google Chrome'), ...helpers.slice(1), '/usr/bin/ps'].join('\n')), []);
});

test('only accepts loopback Ollama URLs without credentials or URL state', () => {
  assert.equal(localOllamaBase('http://localhost:11434/'), 'http://localhost:11434');
  assert.equal(localOllamaBase('https://127.0.0.1:11434/ollama/'), 'https://127.0.0.1:11434/ollama');
  assert.equal(localOllamaBase('http://[::1]:11434'), 'http://[::1]:11434');
  for (const invalid of ['https://ollama.com', 'http://localhost.example.invalid',
    'http://localhost@192.0.2.1', 'http://user@localhost', 'http://localhost?x=1', 'http://localhost/#x',
    'file://localhost', 'localhost:11434']) assert.equal(localOllamaBase(invalid), null);
});

test('classifies local latency using inclusive amber boundaries', () => {
  assert.equal(latencyStatus(2499), 'green');
  assert.equal(latencyStatus(2500), 'amber');
  assert.equal(latencyStatus(4000), 'amber');
  assert.equal(latencyStatus(4001), 'red');
});
