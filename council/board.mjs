import { trustedLaneMessage, fromPublicIntake } from './public-intake.mjs';
// js: Preserve the existing Node council integration and its archive format.
import { config, ntfyText, topicURL } from './config.mjs';
// board · reads the brain and writes tasks/STATUS.md: per task, the last CLAIM / DONE / BLOCKED, when, and by which seat.
// sources, merged and de-duplicated: the live ntfy brain topic, the git archive brain/YYYY-MM-DD.md, and the 429 fallback brain/inbox/*.md.
// no keys needed. runs in the brain-mirror Action every 15 min.
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const TOPIC = config.brain_topic;
const VERBS = ['CLAIM', 'DONE', 'BLOCKED'];
const LINE = /\b(CLAIM|DONE|BLOCKED)\s+(T\d{1,3})\b[\s:·-]*(.*)$/;

const pad = n => String(n).padStart(2, '0');
const iso = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const firstToken = s => (s.trim().split(/\s+/)[0] || '').replace(/[.,:;·]+$/, '');
const looksLikeSeat = s => /^[a-z][\w.()-]*$/i.test(s) && !/^https?:/i.test(s) && s.length <= 40;

// seats that may appear right after the task id on DONE / BLOCKED lines. on CLAIM lines any single word counts.
export const SEATS = new Set(config.seats);

// one event from a title + body pair (ntfy message, or archive heading + text).
// seat: explicit argument (inbox) > "VERB Txx <seat>" in the title > "CLAIM Txx <seat>" / "VERB Txx <known seat>" in the text.
export function parseEvent({ title = '', message = '', time, seat, source }) {
  if (seat?.trim() === 'public-mcp' || fromPublicIntake({ title, message })) return null;
  const clean = s => String(s).replace(/\s+/g, ' ').trim();
  const t = String(title).match(LINE);
  let verb, task, who = seat, note;
  if (t) {
    [, verb, task] = t;
    const tok = firstToken(t[3]);
    if (!who && looksLikeSeat(tok)) who = tok;
    note = clean(message) || clean(t[3]);
  } else {
    const m = String(message).split('\n').map(l => l.match(LINE)).find(Boolean);
    if (!m) return null;
    [, verb, task] = m;
    const tok = firstToken(m[3]);
    if (!who && looksLikeSeat(tok) && (verb === 'CLAIM' || SEATS.has(tok.toLowerCase()))) who = tok;
    note = clean(who && who === tok ? m[3].trim().slice(tok.length).replace(/^[\s·:-]+/, '') : m[3]);
  }
  return { verb, task: task.toUpperCase(), seat: clean(who || '') || '?', time, note: note.slice(0, 160), source };
}

// archive: "### 🧠 <title> · HH:MM UTC" followed by the body, file named YYYY-MM-DD.md
export function parseArchive(day, text) {
  const out = [];
  const parts = text.split(/^### /m).slice(1);
  for (const p of parts) {
    const [head, ...rest] = p.split('\n');
    const hm = head.match(/^(.*?)\s*·\s*(\d{2}):(\d{2}) UTC\s*$/);
    if (!hm) continue;
    if (/STEER/.test(hm[1])) continue;
    const title = hm[1].replace(/^🧠\s*/, '').trim();
    const ev = parseEvent({ title, message: rest.join('\n').trim(), time: Date.parse(`${day}T${hm[2]}:${hm[3]}:00Z`), source: 'archive' });
    if (ev) out.push(ev);
  }
  return out;
}

// inbox: "HH:MM UTC · <seat> · <line>", file named YYYY-MM-DD.md
export function parseInbox(day, text) {
  const out = [];
  for (const l of text.split('\n')) {
    const m = l.match(/^\s*(\d{2}):(\d{2})\s*UTC\s*·\s*([^·]+?)\s*·\s*(.+)$/);
    if (!m) continue;
    const ev = parseEvent({ message: m[4], seat: m[3], time: Date.parse(`${day}T${m[1]}:${m[2]}:00Z`), source: 'inbox' });
    if (ev) out.push(ev);
  }
  return out;
}

export function parseNtfy(body) {
  return String(body).split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(trustedLaneMessage)
    .map(m => parseEvent({ title: m.title || '', message: m.message || '', time: m.time * 1000, source: 'ntfy' }))
    .filter(Boolean);
}

// the same line often arrives twice (ntfy + its own mirror). same verb + task + seat within 2 minutes = one event.
export function dedupe(events) {
  // git copies keep only the minute, so lines posted together tie. on a tie, CLAIM < BLOCKED < DONE: the final word wins.
  const rank = { CLAIM: 0, BLOCKED: 1, DONE: 2 };
  const sorted = [...events].sort((a, b) => a.time - b.time || rank[a.verb] - rank[b.verb]);
  const out = [];
  for (const e of sorted) {
    const dup = out.find(o => o.verb === e.verb && o.task === e.task && (o.seat === e.seat || o.seat === '?' || e.seat === '?') && Math.abs(o.time - e.time) <= 120000);
    if (dup) { if (dup.seat === '?') dup.seat = e.seat; continue; }
    out.push({ ...e });
  }
  return out;
}

// task table from tasks/README.md: | T01 | Title | Owner | Where |
export function parseTasks(readme) {
  const tasks = [];
  for (const l of readme.split('\n')) {
    const c = l.split('|').map(s => s.trim());
    if (c.length >= 5 && /^T\d{1,3}$/.test(c[1])) tasks.push({ id: c[1], title: c[2], owner: c[3] });
  }
  return tasks;
}

export function buildBoard(tasks, events, now = Date.now()) {
  const byTask = new Map();
  for (const e of dedupe(events)) {
    const s = byTask.get(e.task) || { claims: [] };
    s.last = e;
    if (e.verb === 'CLAIM') s.claims.push(e);
    byTask.set(e.task, s);
  }
  const ids = [...new Set([...tasks.map(t => t.id), ...byTask.keys()])].sort((a, b) => +a.slice(1) - +b.slice(1));
  const rows = ids.map(id => {
    const t = tasks.find(x => x.id === id) || { title: '(not in tasks/README.md)', owner: '' };
    const s = byTask.get(id);
    if (!s) return `| ${id} | ${esc(t.title)} | ${esc(t.owner)} | open | | | |`;
    const e = s.last;
    let state = e.verb;
    if (e.verb === 'CLAIM' && now - e.time > config.lease_seconds * 1000) state = `CLAIM (silent >${config.lease_seconds / 3600} h)`;
    return `| ${id} | ${esc(t.title)} | ${esc(t.owner)} | ${state} | ${esc(e.seat)} | ${iso(e.time)} | ${esc(e.note)} |`;
  });
  const d = new Date(now);
  return [
    '# Task status',
    '',
    `Built by \`council/board.mjs\` from the brain (ntfy + \`brain/*.md\` + \`brain/inbox/\`). Do not edit by hand. Last build: ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC.`,
    '',
    `A CLAIM silent for more than ${config.lease_seconds / 3600} h may be taken over (see \`brain/STEER.md\`).`,
    '',
    '| Task | Title | Owner | State | Seat | When | Note |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

const esc = s => String(s || '').replace(/\|/g, '\\|');

async function readDayFiles(dir, parse) {
  const names = await readdir(dir).catch(() => []);
  const out = [];
  for (const n of names) {
    const m = n.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
    if (m) out.push(...parse(m[1], await readFile(`${dir}/${n}`, 'utf8')));
  }
  return out;
}

export async function main({ root = '.', topic = TOPIC, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const events = [
    ...await readDayFiles(`${root}/brain`, parseArchive),
    ...await readDayFiles(`${root}/brain/inbox`, parseInbox),
  ];
  let pollError;
  try {
    events.push(...parseNtfy(await ntfyText(`${topicURL(topic)}/json?poll=1&since=all`, {}, fetchImpl)));
  } catch (error) {
    pollError = error;
  }
  const tasks = parseTasks(await readFile(`${root}/tasks/README.md`, 'utf8').catch(() => ''));
  const md = buildBoard(tasks, events, now);
  await mkdir(`${root}/tasks`, { recursive: true });
  await writeFile(`${root}/tasks/STATUS.md`, md);
  console.log('board:', dedupe(events).length, 'events,', tasks.length, 'tasks');
  if (pollError) throw pollError;
  return md;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
export { VERBS };
