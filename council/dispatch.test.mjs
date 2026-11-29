// js: Node tests cover the existing council module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { councilTasks, recentlyDumped, oneLine } from './dispatch.mjs';

test('only tasks owned by the free council are dispatched', () => {
  const readme = '| T101 | Brain | Reviewer | x |\n| T211 | Review | Auditor + free council | all |\n';
  const files = { T101: '# T101\nOwner: Reviewer\n', T211: '# T211\nOwners: Auditor, free council\n', T215: '# T215\nOwner: free-council\n' };
  assert.deepEqual(councilTasks(readme, files).map(t => t.id), ['T211', 'T215']);
});

test('cooldown: one DUMP per task per window', () => {
  const now = Date.parse('2030-01-03T06:00:00Z');
  const lines = [{ time: now - 2 * 3600e3, text: 'DUMP T211 free-council · groq/llama ideas' }];
  assert.equal(recentlyDumped('T211', lines, now, 6), true);
  assert.equal(recentlyDumped('T211', lines, now, 1), false);
  assert.equal(recentlyDumped('T212', lines, now, 6), false);
});

test('inbox lines are flattened to one line', () => {
  assert.equal(oneLine('a\n\n b  c', 4), 'a b ');
});
