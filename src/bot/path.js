// Stopping the pathfinder safely.
// mineflayer-pathfinder's stop() only raises a flag that is consumed while a path is running. Called while the bot
// is idle (after a skill, before crafting), the flag stays up and silently cancels the NEXT goto() the moment it
// starts ("Path was stopped before it could be completed", 1 ms). That made the first walk after every craft fail.
// setGoal(null) stops at once and also clears a stale flag.
export function haltPath(bot) {
  try {
    bot.pathfinder.setGoal(null);
  } catch {
    /* pathfinder not loaded (tests) */
  }
}

/**
 * True once the run's time is up, the run has ended (death, kick, disconnect), or the player just gave a new
 * instruction. Every skill checks this before each change to the world, so it lets go at once.
 */
export function timeUp(bot) {
  return Boolean(bot?.lordstarStop) || Boolean(bot?.lordstarInterrupt) || Date.now() > (bot?.lordstarDeadline ?? Infinity);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Shake loose when the pathfinder has a path but the body does not move (seen live on 2 Dec: after chopping a trunk the
 * bot stood up in the leaves, 3 blocks above the ground, and every walk timed out). The pathfinder cannot help while
 * it is boxed in, so: turn randomly, clear leaves in front, and push forward while jumping. Lets go at once when
 * time is up or the player gave a new instruction.
 */
export async function unstick(bot, tries = 3) {
  haltPath(bot);
  for (let i = 0; i < tries && !timeUp(bot); i++) {
    await bot.look(Math.random() * Math.PI * 2, 0, true);
    const ahead = bot.blockAtCursor?.(4);
    if (ahead && /leaves/.test(ahead.name)) await bot.dig(ahead).catch(() => {});
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    bot.setControlState('jump', true);
    await sleep(1400);
    for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, false);
  }
}
