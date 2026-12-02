// Records the bot's view (the prismarine-viewer page) to a WebM file, with no ffmpeg and no extra npm package.
// How: launch the user's Chrome as a small app window with a private profile and a DevTools port, then use the
// Chrome DevTools Protocol (Node's built-in WebSocket) to run MediaRecorder on the viewer's canvas inside the page.
// Chunks are pulled out every second and appended to the file, so a crash still leaves a playable prefix.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function chromeArgs({ debugPort, profileDir, url, width = 1280, height = 720 }) {
  return [
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    `--app=${url}`,
    `--window-size=${width},${height}`,
    '--force-device-scale-factor=1', // 1280x720 pixels, not 2x on a retina screen (half the GPU work)
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    // keep rendering when the window is behind other windows; otherwise the video freezes
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
}

// Runs in the page. Starts MediaRecorder on the viewer canvas and returns the wall-clock start (ms).
export const START_SCRIPT = (fps, bitrate) => `(async () => {
  for (let i = 0; i < 100 && !document.querySelector('canvas'); i++) await new Promise((r) => setTimeout(r, 100));
  const canvas = document.querySelector('canvas');
  if (!canvas) throw new Error('no canvas on the viewer page');
  const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(canvas.captureStream(${fps}), { mimeType: type, videoBitsPerSecond: ${bitrate} });
  window.__lsQueue = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) window.__lsQueue.push(e.data); };
  rec.start(1000);
  window.__lsRec = rec;
  return Date.now();
})()`;

export const DRAIN_SCRIPT = `(async () => {
  const blobs = (window.__lsQueue || []).splice(0);
  const out = [];
  for (const b of blobs) {
    const bytes = new Uint8Array(await b.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    out.push(btoa(s));
  }
  return out;
})()`;

export const STOP_SCRIPT = `new Promise((resolve) => {
  const rec = window.__lsRec;
  if (!rec || rec.state === 'inactive') return resolve(true);
  rec.onstop = () => setTimeout(() => resolve(true), 50);
  rec.stop();
})`;

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.closed = false;
    this.waiting = new Map();
    this.ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      const w = msg.id && this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message));
      else w.resolve(msg.result);
    });
    // a dropped connection must fail the calls in flight, never leave them hanging (that froze the recorder once)
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const w of this.waiting.values()) w.reject(new Error('DevTools connection closed'));
      this.waiting.clear();
    });
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('DevTools connection failed')), { once: true });
    });
  }
  send(method, params = {}, timeoutMs = 10000) {
    if (this.closed) return Promise.reject(new Error('DevTools connection closed'));
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    });
  }
  async evaluate(expression, timeoutMs) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function pageTarget(debugPort, url, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.startsWith(url.replace(/\/$/, '')));
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* Chrome not listening yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Chrome did not open the viewer page');
}

/**
 * Start recording `url` into `outFile`. Resolves once frames are being captured.
 * @returns {Promise<{startedAt:number, stop:()=>Promise<{bytes:number}>}>}
 */
export async function startRecorder({ url, outFile, width = 1280, height = 720, fps = 30, bitrate = 6_000_000, chromePath = process.env.CHROME_PATH || DEFAULT_CHROME, debugPort = 9333 }) {
  if (!fs.existsSync(chromePath) || !fs.statSync(chromePath).isFile()) throw new Error(`Chrome not found at ${chromePath} (set CHROME_PATH)`);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lordstar-rec-'));
  let chromeExited = null;
  let spawnError = null;
  const chrome = spawn(chromePath, chromeArgs({ debugPort, profileDir, url, width, height }), { stdio: 'ignore' });
  // a spawn failure is an 'error' event: without a listener it would kill the whole run
  chrome.on('error', (e) => {
    spawnError = e;
    chromeExited = `failed to start (${e.message})`;
  });
  chrome.on('exit', (code, signal) => {
    chromeExited = `exit ${code ?? signal}`;
  });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      chrome.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try {
        if (!chromeExited) chrome.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      fs.rmSync(profileDir, { recursive: true, force: true });
    }, 1500).unref();
  };
  let cdp;
  try {
    await new Promise((r) => setImmediate(r)); // let a spawn error surface before waiting for DevTools
    if (spawnError) throw new Error(`Chrome did not start: ${spawnError.message}`);
    cdp = new Cdp(await pageTarget(debugPort, url));
    await Promise.race([cdp.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('DevTools did not answer')), 10000))]);
    // let the viewer load its textures and the first chunks before the clock starts
    await new Promise((r) => setTimeout(r, 2500));
    const startedAt = await cdp.evaluate(START_SCRIPT(fps, bitrate), 15000);
    fs.writeFileSync(outFile, '');
    let bytes = 0;
    let broken = null; // why the video cannot be trusted to be whole (null = it is whole)
    let lost = false;
    let inFlight = null; // one drain at a time: a slow drain is never overlapped by the next tick
    // The page keeps recording into its queue while we are disconnected; after reconnecting, the SAME recorder must
    // still be running in the page, or the footage has a hole and is marked incomplete.
    const reconnect = async () => {
      if (chromeExited) return false;
      try {
        cdp.close();
        cdp = new Cdp(await pageTarget(debugPort, url, 3000));
        await cdp.ready;
        const state = await cdp.evaluate('window.__lsRec ? window.__lsRec.state : "gone"', 3000);
        if (state !== 'recording') broken = `the page recorder is ${state} after reconnecting`;
        return true;
      } catch {
        return false;
      }
    };
    const drainOnce = async () => {
      let parts;
      try {
        parts = await cdp.evaluate(DRAIN_SCRIPT, 8000);
      } catch (e) {
        if (!lost) console.error(`[recorder] lost the page (${e.message}${chromeExited ? `, Chrome ${chromeExited}` : ''}); reconnecting`);
        lost = true;
        if (await reconnect()) {
          console.error('[recorder] reconnected');
          lost = false;
        }
        return;
      }
      try {
        for (const p of parts) {
          const buf = Buffer.from(p, 'base64');
          fs.appendFileSync(outFile, buf);
          bytes += buf.length;
        }
      } catch (e) {
        broken = `could not write the video (${e.message})`;
      }
    };
    const drain = () => {
      inFlight ??= drainOnce().finally(() => {
        inFlight = null;
      });
      return inFlight;
    };
    const timer = setInterval(() => {
      drain().catch(() => {});
    }, 1000);
    let stopped = null;
    const stop = () => {
      stopped ??= (async () => {
        clearInterval(timer);
        const diedEarly = Boolean(chromeExited); // Chrome went away before we asked it to
        try {
          await inFlight;
          const ended = await cdp.evaluate(STOP_SCRIPT, 5000).then(() => true, () => false);
          if (!ended) broken ??= 'the page recorder did not stop cleanly';
          await drain();
        } finally {
          cdp.close();
          cleanup();
        }
        const incomplete = Boolean(lost || broken || diedEarly);
        if (broken) console.error(`[recorder] ${broken}`);
        return { bytes, ...(incomplete ? { incomplete: true } : {}) };
      })();
      return stopped;
    };
    // kill(): always safe, always bounded: Chrome and its temporary profile go away even if stop() hung
    const kill = () => {
      clearInterval(timer);
      cdp?.close();
      cleanup();
    };
    return { startedAt, stop, kill };
  } catch (e) {
    cdp?.close();
    cleanup();
    throw e;
  }
}
