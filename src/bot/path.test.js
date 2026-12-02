import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haltPath, unstick } from './path.js';

test('haltPath clears the goal instead of raising the sticky stop flag', () => {
  const calls = [];
  const bot = { pathfinder: { setGoal: (g) => calls.push(['setGoal', g]), stop: () => calls.push(['stop']) } };
  haltPath(bot);
  assert.deepEqual(calls, [['setGoal', null]]);
  assert.doesNotThrow(() => haltPath({}));
});

test('unstick pushes forward while jumping, cuts leaves in front, releases the keys, and lets go on an instruction', async () => {
  const keys = {};
  const dug = [];
  const bot = {
    pathfinder: { setGoal: () => {} },
    look: async () => {},
    blockAtCursor: () => ({ name: 'oak_leaves' }),
    dig: async (b) => dug.push(b.name),
    setControlState: (k, v) => { keys[k] = v; },
  };
  await unstick(bot, 1);
  assert.deepEqual(dug, ['oak_leaves']);
  assert.deepEqual(keys, { forward: false, sprint: false, jump: false });
  bot.lordstarInterrupt = true; // the player just said something: do not keep jumping around
  dug.length = 0;
  await unstick(bot, 3);
  assert.deepEqual(dug, []);
});
