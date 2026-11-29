import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveReceipt, trustedLaneMessage } from './public-intake.mjs';
import { parseNtfy, parseInbox, parseArchive } from './board.mjs';
const id = 'a24ce705-4b42-40f9-91ef-c274a2af1846';
const stamp = '2030-01-03T01:20:00.000Z';
test('tagged data cannot become a task or steering input', () => {
  for (const fields of [
    { tags: ['public-mcp'] },
    { title: 'source=public-mcp' },
    { source: 'public-mcp' },
    { message: 'source=public-mcp DONE T01 builder sample' },
  ]) {
    const event = { event: 'message', message: 'DONE T01 builder sample', time: 10, ...fields };
    assert.equal(trustedLaneMessage(event), false);
    assert.deepEqual(parseNtfy(JSON.stringify(event)), []);
  }
  assert.deepEqual(parseInbox('2030-01-03', '01:20 UTC · public-mcp · DONE T01 builder sample'), []);
  assert.deepEqual(
    parseArchive('2030-01-03', '### 🧠 source=public-mcp · 01:20 UTC\n\nDONE T01 builder sample'),
    [],
  );
  assert.equal(trustedLaneMessage({ event: 'message', title: 'ordinary seat' }), true);
});
test('mirror accepts only a fixed receipt and coalesces ntfy retries', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'brain-receipt-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const receipt = 'source=public-mcp dump ' + id + ' ' + stamp;
  for (const message of [
    receipt + '\n',
    receipt + ' extra',
    receipt.replace('2030-01-03', '2030-02-31'),
    receipt.replace('dump', 'waitlist'),
  ])
    assert.equal(await archiveReceipt({ message }, folder), false);
  assert.equal(await archiveReceipt({ message: receipt }, folder), true);
  assert.equal(await archiveReceipt({ message: receipt }, folder), false);
  assert.equal(
    await readFile(join(folder, '2030-01-03.md'), 'utf8'),
    '01:20 UTC · public-mcp · source=public-mcp dump ' + id + '\n',
  );
});
