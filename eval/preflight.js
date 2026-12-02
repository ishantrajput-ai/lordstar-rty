import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const GiB = 1024 ** 3;
const swapAdvice = 'quit heavy apps: swap makes the 9B model 2-3x slower';
const chromeHelperThreshold = 5;
const colors = { green: '🟢', amber: '🟠', red: '🔴' };
const green = (name, detail) => ({ status: 'green', name, detail });
const red = (name, detail) => ({ status: 'red', name, detail });
const amber = (name, detail) => ({ status: 'amber', name, detail });
const gib = bytes => `${(bytes / GiB).toFixed(2)} GiB`;

const latencyPrompt = `You are planning the next move for a Minecraft player in a new world. The player is standing on grass at the edge of an oak forest. There are tree trunks to the north, a shallow stream to the east, and a patch of exposed stone to the west. The inventory contains two oak logs, four oak planks, and no tools. The player has full health and there are no hostile mobs in view. The goal is to make a wooden pickaxe, then obtain enough cobblestone for a stone pickaxe. The available actions let you collect a nearby block, craft an item, place a block, or explore in a direction. Crafting a wooden pickaxe needs sticks, planks, and access to a placed crafting table. An unplaced crafting table in inventory does not count. Consider the current inventory and choose just the next safe action. Reply in one word with the action category.`;

export function parseJavaMajor(text) {
  const match = text.match(/\b(?:openjdk|java)\s+(?:version\s+)?["']?(?:1\.)?(\d+)(?=[-+._"'\s]|$)/i);
  return match ? Number(match[1]) : null;
}

export function parseVmStat(text) {
  const pageSize = Number(text.match(/page size of (\d+) bytes/)?.[1]);
  const freePages = Number(text.match(/^Pages free:\s*(\d+)/m)?.[1]);
  return pageSize > 0 && Number.isFinite(freePages) ? { pageSize, freeBytes: freePages * pageSize } : null;
}

export function parseSwapUsed(text) {
  const match = text.match(/\bused\s*=\s*(\d+(?:\.\d+)?)\s*([KMGT])?(?:i?B)?(?=\s|$)/i);
  if (!match) return null;
  const power = match[2] ? 'KMGT'.indexOf(match[2].toUpperCase()) + 1 : 0;
  return Number(match[1]) * 1024 ** power;
}

export function parseDiskAvailable(text) {
  const match = text.match(/^.+?\s+\d+\s+\d+\s+(\d+)\s+\d+%\s+/m);
  return match ? Number(match[1]) * 1024 : null;
}

export const swapStatus = bytes => bytes > 5 * GiB ? 'red' : bytes > 3 * GiB ? 'amber' : 'green';
export const latencyStatus = ms => ms > 4000 ? 'red' : ms >= 2500 ? 'amber' : 'green';

export function findHeavyApps(text) {
  const commands = text.split('\n').map(line => line.trim());
  const apps = [
    ['Codex', /(?:^|\/)Codex(?:\.app\/|$)/i],
    ['ChatGPT', /(?:^|\/)ChatGPT(?:\.app\/|$)/i],
    ['Slack', /(?:^|\/)Slack(?:\.app\/|$)/i],
    ['Zoom', /(?:^|\/)zoom(?:\.us)?(?:\.app\/|$)/i],
    ['Spotify', /(?:^|\/)Spotify(?:\.app\/|$)/i],
    ['Docker', /(?:^|\/)(?:Docker(?:\.app\/|$)|Docker Desktop$|com\.docker\.)/i],
  ].filter(([, pattern]) => commands.some(command => pattern.test(command))).map(([name]) => name);
  const chromeHelpers = commands.filter(command => /(?:^|\/)Google Chrome Helper(?: \([^)]*\))?(?:\.app\/|$)/i.test(command)).length;
  if (chromeHelpers >= chromeHelperThreshold) apps.push(`Google Chrome (${chromeHelpers} helpers)`);
  return apps;
}

export function localOllamaBase(host) {
  try {
    const url = new URL(host);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (loopback && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, '');
    }
  } catch {
    // The checklist reports an invalid or nonlocal Ollama host without making a request.
  }
  return null;
}

function command(file, args) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? (error ? 'probe failed' : 0), stdout, stderr });
    });
  });
}

async function optionalText(file) {
  return readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

async function ollamaSettings(repoDir) {
  const settings = {};
  const dotEnv = await optionalText(path.join(repoDir, '.env'));
  for (const line of dotEnv.split(/\r?\n/)) {
    const match = line.match(/^\s*(OLLAMA_HOST|OLLAMA_MODEL)\s*=\s*(.*?)\s*$/);
    if (match) settings[match[1]] = match[2];
  }
  return {
    host: (process.env.OLLAMA_HOST ?? settings.OLLAMA_HOST) || 'http://localhost:11434',
    model: (process.env.OLLAMA_MODEL ?? settings.OLLAMA_MODEL) || 'qwen3.5:9b',
  };
}

async function ollamaCheck(repoDir, latency) {
  const { host, model } = await ollamaSettings(repoDir);
  const base = localOllamaBase(host);
  if (!base) return [red('Ollama', 'OLLAMA_HOST must be a loopback HTTP(S) URL')];
  try {
    const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!response.ok) return [red('Ollama', `/api/tags returned HTTP ${response.status} at ${base}`)];
    const { models } = await response.json();
    if (!Array.isArray(models) || !models.some(item => item?.name === model || item?.model === model)) {
      return [red('Ollama', `${model} was not listed at ${base}`)];
    }
  } catch {
    return [red('Ollama', `could not read /api/tags at ${base}`)];
  }

  const checks = [green('Ollama', `${model} listed at ${base}`)];
  if (latency) {
    try {
      const started = performance.now();
      const response = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: false, think: false, options: { num_predict: 2 },
          messages: [{ role: 'user', content: latencyPrompt }] }),
        signal: AbortSignal.timeout(12_000), redirect: 'error',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reply = await response.json();
      if (typeof reply.message?.content !== 'string') throw new Error('invalid chat response');
      const elapsedMs = performance.now() - started;
      checks.push({ status: latencyStatus(elapsedMs), name: 'Ollama latency', detail: `${(elapsedMs / 1000).toFixed(2)} s on one local request` });
    } catch (error) {
      checks.push(red('Ollama latency', `timed chat failed (${error.message})`));
    }
  }
  return checks;
}

async function portCheck(repoDir, port) {
  const name = `Port ${port}`;
  const result = await command('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']);
  if (result.code === 1 && !result.stdout.trim() && !result.stderr.trim()) return green(name, 'free');
  const pids = new Set([...result.stdout.matchAll(/^p([1-9]\d*)$/gm)].map(match => match[1]));
  if (result.code !== 0 || !pids.size) return red(name, 'could not check listening sockets with lsof');
  if (port === 25565 && pids.size === 1) {
    const [pid] = pids;
    const serverDir = path.join(repoDir, 'server');
    if ((await optionalText(path.join(serverDir, 'server.pid'))).trim() === pid) {
      const [java, currentDir] = await Promise.all([
        command('ps', ['-p', pid, '-o', 'command=']),
        command('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']),
      ]);
      const jar = /(?:^|\s)-jar\s+server\.jar(?:\s|$)/.test(java.stdout);
      const isJava = /(?:^|\/)java\s/.test(java.stdout.trim());
      const directory = currentDir.stdout.split('\n').find(line => line.startsWith('n'))?.slice(1);
      if (java.code === 0 && currentDir.code === 0 && isJava && jar && directory === serverDir) {
        return green(name, `Lordstar Minecraft server already listening (PID ${pid})`);
      }
    }
  }
  return red(name, `in use (PID ${[...pids].join(', ')})`);
}

async function fileCheck(file, checkContents) {
  try {
    if ((await stat(file)).isFile() && (!checkContents || checkContents(await readFile(file, 'utf8')))) {
      return green(path.basename(file), 'ready');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') return red(path.basename(file), 'could not read the file');
  }
  return red(path.basename(file), 'missing or incomplete');
}

async function memoryCheck() {
  if (process.platform !== 'darwin') return amber('Memory and swap', 'macOS vm_stat and vm.swapusage are unavailable');
  const [vm, swap] = await Promise.all([command('vm_stat', []), command('sysctl', ['vm.swapusage'])]);
  const vmStats = vm.code === 0 ? parseVmStat(vm.stdout) : null;
  const bytes = swap.code === 0 ? parseSwapUsed(swap.stdout) : null;
  if (bytes === null) return amber('Memory and swap', 'could not read current swap from sysctl');
  const status = swapStatus(bytes);
  return {
    status,
    name: 'Memory and swap',
    detail: [`${gib(bytes)} swap used`, vmStats ? `${gib(vmStats.freeBytes)} in free pages` : 'vm_stat unavailable',
      status === 'green' ? '' : swapAdvice].filter(Boolean).join(' · '),
  };
}

async function appCheck() {
  const { code, stdout } = await command('ps', ['-axo', 'comm=']);
  if (code !== 0) return amber('Silent mode', 'could not inspect apps with ps');
  const apps = findHeavyApps(stdout);
  return apps.length
    ? amber('Silent mode', `${apps.join(', ')} · quit these before the live run`)
    : green('Silent mode', 'no heavy apps detected');
}

export async function runPreflight({ repoDir = root, latency = false } = {}) {
  repoDir = await realpath(repoDir);
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const [java, disk, ollama, ports, jar, eula, memory, apps] = await Promise.all([
    command('java', ['-version']),
    command('df', ['-kP', repoDir]),
    ollamaCheck(repoDir, latency),
    Promise.all([25565, 3007, Number(process.env.DASHBOARD_PORT) || 4000].map(port => portCheck(repoDir, port))),
    fileCheck(path.join(repoDir, 'server', 'server.jar')),
    fileCheck(path.join(repoDir, 'server', 'eula.txt'), text => /^eula=true\s*$/m.test(text)),
    memoryCheck(),
    appCheck(),
  ]);
  const javaMajor = java.code === 0 ? parseJavaMajor(java.stdout + '\n' + java.stderr) : null;
  const diskBytes = disk.code === 0 ? parseDiskAvailable(disk.stdout) : null;
  return [
    // the locked mineflayer and minecraft-protocol packages require Node 22
    (nodeMajor >= 22 ? green : red)('Node', `v${process.versions.node} · minimum 22`),
    (javaMajor >= 17 ? green : red)('Java', javaMajor ? `version ${javaMajor} · minimum 17` : 'Java 17 or newer was not detected'),
    ...ollama, ...ports, jar, eula,
    (diskBytes > 2 * GiB ? green : red)('Disk', diskBytes === null ? 'could not check free space' : `${gib(diskBytes)} free · more than 2 GiB required`),
    memory, apps,
  ];
}

async function main() {
  const { values } = parseArgs({ options: { 'repo-dir': { type: 'string' }, latency: { type: 'boolean' } } });
  const repoDir = path.resolve(values['repo-dir'] ?? root);
  const checks = await runPreflight({ repoDir, latency: values.latency });
  for (const { status, name, detail } of checks) console.log(`${colors[status]} ${name} · ${detail}`);
  console.log(`\nFrom ${repoDir}, start everything with:\n`);
  console.log('npm run demo');
  console.log('\n(or by hand: bash server/reset-world.sh 2024, then npm run dashboard, then');
  console.log('VIEWER_MODE=first node src/run.js --mode harness --seed 2024 --viewer-port 3007)');
  if (checks.some(check => check.status === 'red')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
