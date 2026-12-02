// The world lease for Node launchers (see server/lease.sh): one owner of the Minecraft world at a time, from the
// reset to the end of its runs. A directory (mkdir is atomic) holding the owner's PID; a dead owner's lease is taken.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEASE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '.lease');

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** Take the lease or throw. Returns release(); also sets LORDSTAR_LEASE_PID for child processes. */
export function acquireLease(dir = LEASE_DIR, pid = process.pid) {
  for (let i = 0; i < 3; i++) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'pid'), String(pid));
      process.env.LORDSTAR_LEASE_PID = String(pid);
      return () => {
        if (fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim() === String(pid)) fs.rmSync(dir, { recursive: true, force: true });
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const owner = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim() || 0);
      if (owner && owner !== pid && alive(owner)) throw new Error(`the Minecraft world is in use by another Lordstar launcher (pid ${owner})`);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  throw new Error(`could not take the world lease (${dir})`);
}
