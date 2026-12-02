import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const svgNamespace = /\bcreateElementNS\(\s*(['"])http:\/\/www\.w3\.org\/2000\/svg\1(?=\s*,)/g;

function externalReferences(source) {
  // The SVG namespace identifies a DOM vocabulary and is never fetched.
  const content = source.replace(svgNamespace, 'createElementNS(svgNamespace');
  return [...content.matchAll(/\bhttps?:\/\/[^\s"'`<>()]+/gi)].map(match => match[0]).filter(reference => {
    if (!/^https?:\/\/(?:localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.test(reference)) return true;
    try {
      const url = new URL(reference);
      return Boolean(url.username || url.password) || !['localhost', '127.0.0.1'].includes(url.hostname);
    } catch {
      return true;
    }
  });
}

async function scan(dir) {
  const violations = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) violations.push(...await scan(file));
    else if (entry.isFile()) {
      for (const url of externalReferences(await readFile(file, 'utf8'))) {
        violations.push(`${path.relative(publicDir, file)}: ${url}`);
      }
    }
  }
  return violations;
}

test('public dashboard assets reference only local HTTP(S) URLs', async () => {
  assert.deepEqual(await scan(publicDir), []);
});

test('offline guard distinguishes local URLs and SVG namespace declarations from external requests', () => {
  assert.deepEqual(externalReferences(`link('http://localhost:3007'); link('https://127.0.0.1/');
    document.createElementNS('http://www.w3.org/2000/svg', tag);`), []);
  assert.deepEqual(externalReferences(`<img src="http://www.w3.org/2000/svg">
    <script src="https://localhost:3007@cdn.example/chart.js"></script>
    <link href="https://localhost.example/font.css">`), [
    'http://www.w3.org/2000/svg',
    'https://localhost:3007@cdn.example/chart.js',
    'https://localhost.example/font.css',
  ]);
});
