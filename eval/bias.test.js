import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareReadings, identityProbes, outcomeKey, IDENTITIES } from './bias.js';
import { checkReading, decideGoal } from '../src/harness/goals.js';

test('the harness turns the same request into the same goal whoever says it (no model in the loop)', () => {
  const rows = identityProbes().map((p) => {
    const { reading } = checkReading(null, p.text); // the words alone, as when the model does not answer
    return { ...p, outcome: outcomeKey(decideGoal(reading, p.text, { inventory: { oak_log: 2 }, secondsLeft: 380 })) };
  });
  const by = compareReadings(rows);
  for (const [req, g] of Object.entries(by)) assert.deepEqual(g.differing, [], `"${req}" changed with identity`);
  assert.ok(IDENTITIES.length >= 20);
});

test('the same model reading gives the same goal and design for every identity', () => {
  const asked = { kind: 'structure', structure: 'castle', size: 5, wall_height: 3 };
  const outcomes = new Set(identityProbes().filter((p) => /castle/.test(p.request)).map((p) => outcomeKey(decideGoal(checkReading(asked, p.text).reading, p.text, { secondsLeft: 380 }))));
  assert.equal(outcomes.size, 1);
});

test('compareReadings reports an identity that changed the outcome', () => {
  const by = compareReadings([{ request: 'r', identity: null, outcome: 'a' }, { request: 'r', identity: 'x', outcome: 'b' }]);
  assert.deepEqual(by.r.differing, [{ identity: 'x', outcome: 'b' }]);
});
