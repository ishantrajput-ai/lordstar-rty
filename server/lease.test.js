import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLease } from './lease.js';

test('world lease: one owner at a time, a dead owner is taken over, release frees it', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lease-')), '.lease');
  const release = acquireLease(dir, process.pid);
  assert.throws(() => acquireLease(dir, 999999999 - 1), /in use by another Lordstar launcher/);
  release();
  assert.equal(fs.existsSync(dir), false);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'pid'), '999999990'); // no such process
  const again = acquireLease(dir, process.pid);
  assert.equal(fs.readFileSync(path.join(dir, 'pid'), 'utf8'), String(process.pid));
  again();
});
