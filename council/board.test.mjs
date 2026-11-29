// js: Node tests cover the existing council module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEvent, parseArchive, parseInbox, parseNtfy, parseTasks, dedupe, buildBoard, main } from './board.mjs';

const T0 = Date.parse('2030-01-03T01:10:00Z');

test('CLAIM in the body takes the next word as seat', () => {
  const e = parseEvent({ message: 'CLAIM T101 reviewer', time: T0 });
  assert.equal(e.verb, 'CLAIM'); assert.equal(e.task, 'T101'); assert.equal(e.seat, 'reviewer');
});

test('seat and verb from the ntfy title, note from the body', () => {
  const e = parseEvent({ title: 'DONE T107 reviewer', message: 'https://example.invalid/widget/pull/3 Widget passes the fixture', time: T0 });
  assert.equal(e.verb, 'DONE'); assert.equal(e.task, 'T107'); assert.equal(e.seat, 'reviewer');
  assert.match(e.note, /pull\/3 Widget/);
});

test('BLOCKED without a seat does not mistake the reason for a seat', () => {
  const e = parseEvent({ message: 'BLOCKED T103 needs a fixture input', time: T0 });
  assert.equal(e.seat, '?'); assert.equal(e.note, 'needs a fixture input');
});

test('DONE with a known seat word right after the id', () => {
  assert.equal(parseEvent({ message: 'DONE T109 builder https://x/pr/1', time: T0 }).seat, 'builder');
});

test('lines without a verb are ignored, verbs need a task id', () => {
  assert.equal(parseEvent({ message: 'just a DUMP of thoughts', time: T0 }), null);
  assert.equal(parseEvent({ message: 'we are DONE for tonight', time: T0 }), null);
});

test('archive headings parse, STEER blocks are skipped', () => {
  const md = '\n### 🎼 STEER conductor · 01:00 UTC\n\nCLAIM T109 nobody\n\n### 🧠 CLAIM T104 reviewer · 01:20 UTC\n\ndrawing a grid\n\n### 🧠 idea · 01:30 UTC\n\nfree text\n';
  const ev = parseArchive('2030-01-03', md);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].task, 'T104'); assert.equal(ev[0].seat, 'reviewer');
  assert.equal(ev[0].time, Date.parse('2030-01-03T01:20:00Z'));
});

test('inbox fallback lines carry the seat column', () => {
  const ev = parseInbox('2030-01-03', '# x\n01:05 UTC · reviewer · CLAIM T101 reviewer · fixture task\n01:50 UTC · builder · DONE T102 https://x/pull/4 merged\nnoise\n');
  assert.deepEqual(ev.map(e => [e.verb, e.task, e.seat]), [['CLAIM', 'T101', 'reviewer'], ['DONE', 'T102', 'builder']]);
});

test('ntfy json lines, bad lines and keepalives are skipped', () => {
  const body = [
    JSON.stringify({ event: 'open' }),
    'not json',
    JSON.stringify({ event: 'message', time: T0 / 1000, title: 'CLAIM T105 reviewer', message: 'court' }),
  ].join('\n');
  const ev = parseNtfy(body);
  assert.equal(ev.length, 1); assert.equal(ev[0].task, 'T105');
});

test('the same line from ntfy and inbox counts once', () => {
  const a = { verb: 'CLAIM', task: 'T101', seat: '?', time: T0, note: '' };
  const b = { verb: 'CLAIM', task: 'T101', seat: 'reviewer', time: T0 + 60000, note: '' };
  const out = dedupe([a, b]);
  assert.equal(out.length, 1); assert.equal(out[0].seat, 'reviewer');
});

test('task table parse', () => {
  const t = parseTasks('| ID | Task | Owner | Where |\n|---|---|---|---|\n| T101 | Fixture task | Reviewer | repo |\n| T211 | Review | Auditor + free council | all |\n');
  assert.deepEqual(t.map(x => x.id), ['T101', 'T211']); assert.equal(t[1].owner, 'Auditor + free council');
});

test('board keeps the newest event per task and flags silent claims', () => {
  const tasks = [{ id: 'T101', title: 'Brain', owner: 'Reviewer' }, { id: 'T102', title: 'Rendering', owner: 'Builder' }, { id: 'T103', title: 'Sec', owner: 'Reviewer' }];
  const ev = [
    { verb: 'CLAIM', task: 'T101', seat: 'reviewer', time: T0, note: '' },
    { verb: 'DONE', task: 'T101', seat: 'reviewer', time: T0 + 3600e3, note: 'https://x/pull/10 live' },
    { verb: 'CLAIM', task: 'T102', seat: 'builder', time: T0, note: '' },
  ];
  const md = buildBoard(tasks, ev, T0 + 3 * 3600e3);
  assert.match(md, /\| T101 \| Brain \| Reviewer \| DONE \| reviewer \| 2030-01-03 02:10 UTC \| https:\/\/x\/pull\/10 live \|/);
  assert.match(md, /\| T102 .*CLAIM \(silent >2 h\) \| builder/);
  assert.match(md, /\| T103 \| Sec \| Reviewer \| open \|/);
});

test('pipes in notes do not break the table', () => {
  const md = buildBoard([], [{ verb: 'DONE', task: 'T109', seat: 'builder', time: T0, note: 'a | b' }], T0);
  assert.match(md, /a \\\| b/);
});

test('board writes the archive fallback and reports a persistent 429', async () => {
  const root = await mkdtemp(join(tmpdir(), 'board-'));
  await mkdir(join(root, 'brain/inbox'), { recursive: true });
  await mkdir(join(root, 'tasks'));
  await writeFile(join(root, 'tasks/README.md'), '| T101 | Fixture task | Reviewer | here |\n| T102 | Rendering | Builder | there |\n');
  await writeFile(join(root, 'brain/inbox/2030-01-03.md'), '01:05 UTC · reviewer · CLAIM T101 reviewer\n');
  await writeFile(join(root, 'brain/2030-01-03.md'), '\n### 🧠 CLAIM T102 builder · 01:15 UTC\n\nrendering\n');
  let calls = 0;
  await assert.rejects(main({ root, topic: 'fixture', now: T0, fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 429 });
  } }), /HTTP 429/);
  assert.equal(calls, 2);
  const md = await readFile(join(root, 'tasks/STATUS.md'), 'utf8');
  assert.match(md, /\| T101 .*CLAIM \| reviewer/);
  assert.match(md, /\| T102 .*CLAIM \| builder/);
});

test('DONE and BLOCKED posted in the same minute: DONE is the state', () => {
  const ev = [
    { verb: 'DONE', task: 'T101', seat: 'reviewer', time: T0, note: 'pr' },
    { verb: 'BLOCKED', task: 'T101', seat: 'reviewer', time: T0, note: 'optional secret' },
  ];
  assert.match(buildBoard([], ev, T0), /\| T101 .*\| DONE \| reviewer/);
});
