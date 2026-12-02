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
