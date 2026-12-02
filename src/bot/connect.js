import mineflayer from 'mineflayer';
import http from 'node:http';
import net from 'node:net';
import pf from 'mineflayer-pathfinder';

const portFree = (port) => new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => resolve(false));
  srv.once('listening', () => srv.close(() => resolve(true)));
  srv.listen(port);
});

/**
 * Run `start` (which creates and starts an HTTP server somewhere inside a library) and report whether that server
 * really started listening. The library's server gets an error handler from the moment it exists, so a port taken
 * between our check and its bind (or any later server error) can never crash the run: the video is just off.
 */
export async function guardListen(start, timeoutMs = 5000) {
  const original = http.createServer;
  let server = null;
  http.createServer = function (...args) {
    server = original.apply(this, args);
    server.on('error', (e) => console.error('[viewer]', e.message));
    return server;
  };
  try {
    start();
  } finally {
    http.createServer = original;
  }
  if (!server) return false;
  if (server.listening) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    server.once('listening', () => {
      clearTimeout(timer);
      resolve(true);
    });
    server.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function connectBot({ host, port, version, username = 'Lordstar', viewerPort = null }) {
  const bot = mineflayer.createBot({ host, port, version, username, auth: 'offline' });
  bot.on('error', (e) => console.error('[bot error]', e.message));
  bot.loadPlugin(pf.pathfinder);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for spawn (is the server up?)')), 60000);
    bot.once('spawn', () => {
      clearTimeout(timer);
      resolve();
    });
    bot.once('kicked', (reason) => {
      clearTimeout(timer);
      reject(new Error(`kicked: ${JSON.stringify(reason)}`));
    });
    bot.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });

  // Without this the very first actions run before nearby chunks exist and every search says "nothing here".
  await Promise.race([bot.waitForChunksToLoad(), new Promise((r) => setTimeout(r, 15000))]);
  await new Promise((r) => setTimeout(r, 1500));

  const movements = new pf.Movements(bot);
  movements.allowSprinting = true;
  // By default the pathfinder silently burns dirt/cobblestone from the inventory as bridge/tower blocks,
  // which makes crafting materials vanish. We want inventory changes to come only from the agent's actions.
  movements.scafoldingBlocks = [];
  // Tunnelling through stone to reach a tree 10 blocks away costs 25 s and fills the inventory with rock.
  // Make digging expensive so the pathfinder prefers walking around; explicit bot.dig() still works.
  movements.digCost = 20;
  bot.pathfinder.thinkTimeout = 8000;
  bot.pathfinder.setMovements(movements);

  let viewerUrl = null;
  if (viewerPort && !(await portFree(viewerPort))) {
    // the viewer's own listener has no error handler: a busy port would crash the whole run before run_start
    console.error(`[viewer disabled] port ${viewerPort} is busy`);
  } else if (viewerPort) {
    try {
      const pv = (await import('prismarine-viewer')).default;
      // VIEWER_MODE=first shows the bot's own point of view (usually the better one for video)
      const up = await guardListen(() => pv.mineflayer(bot, { port: viewerPort, firstPerson: process.env.VIEWER_MODE === 'first' }));
      if (up) viewerUrl = `http://localhost:${viewerPort}`;
      else console.error(`[viewer disabled] could not listen on port ${viewerPort}; the run goes on without video`);
    } catch (e) {
      console.error('[viewer disabled]', e.message);
    }
  }
  return { bot, viewerUrl };
}
