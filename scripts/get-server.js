#!/usr/bin/env node
// Downloads the official Minecraft Java server from Mojang, verifies its SHA-1 and saves server/server.jar.
// The Minecraft EULA (https://aka.ms/MinecraftEULA) is YOUR agreement with Mojang, so this script never accepts it
// silently: answer "yes" when asked, or pass --accept-eula if you have read it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const VERSION = process.env.MC_VERSION || '1.20.4';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'server');
const jar = path.join(dir, 'server.jar');
const eula = path.join(dir, 'eula.txt');
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');

async function json(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

fs.mkdirSync(dir, { recursive: true });
const manifest = await json('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
const entry = manifest.versions.find(v => v.id === VERSION);
if (!entry) throw new Error(`Minecraft ${VERSION} is not in Mojang's version manifest`);
const meta = await json(entry.url);
const { url, sha1: expected, size } = meta.downloads.server;

if (fs.existsSync(jar) && sha1(fs.readFileSync(jar)) === expected) {
  console.log(`server.jar for ${VERSION} is already present and verified.`);
} else {
  console.log(`Downloading Minecraft server ${VERSION} (${(size / 1e6).toFixed(1)} MB) from Mojang...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha1(data) !== expected) throw new Error('SHA-1 mismatch: refusing to save the file');
  fs.writeFileSync(jar, data);
  console.log('Checksum OK, saved server/server.jar');
}
console.log(`This server needs Java ${meta.javaVersion?.majorVersion ?? 17} or newer.`);

const accepted = () => fs.existsSync(eula) && /^eula=true/m.test(fs.readFileSync(eula, 'utf8'));
if (accepted()) {
  console.log('EULA already accepted (server/eula.txt).');
} else if (process.argv.includes('--accept-eula')) {
  fs.writeFileSync(eula, 'eula=true\n');
  console.log('EULA accepted via --accept-eula.');
} else if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('Do you agree to the Minecraft EULA (https://aka.ms/MinecraftEULA)? Type "yes" to accept: ')).trim().toLowerCase();
  rl.close();
  if (answer === 'yes') {
    fs.writeFileSync(eula, 'eula=true\n');
    console.log('EULA accepted.');
  } else {
    console.log('EULA not accepted; the server cannot start until server/eula.txt contains eula=true.');
    process.exitCode = 1;
  }
} else {
  console.log('Read https://aka.ms/MinecraftEULA, then run: npm run get-server -- --accept-eula');
  process.exitCode = 1;
}
