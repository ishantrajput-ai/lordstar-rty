import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haltPath } from './path.js';

test('haltPath clears the goal instead of raising the sticky stop flag', () => {
  const calls = [];
  const bot = { pathfinder: { setGoal: (g) => calls.push(['setGoal', g]), stop: () => calls.push(['stop']) } };
  haltPath(bot);
  assert.deepEqual(calls, [['setGoal', null]]);
  assert.doesNotThrow(() => haltPath({}));
});
