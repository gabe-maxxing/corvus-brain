// js: Preserve the existing Node council integration and its archive format.
import { config, ntfyFetch, topicURL } from './config.mjs';
// dispatch · gives the free council its tasks. for every task whose Owner names "free council", ask think() once
// and post the answer to the brain as `DUMP Txx free-council`. free models only, keys only from env / GitHub Secrets.
// at most one DUMP per task per COOLDOWN_H hours. ntfy 429 → the line goes to brain/inbox/YYYY-MM-DD.md (BRAIN.md rule 7).
// DRY_RUN=1 prints instead of posting.
import { readFile, readdir, appendFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { think, providers } from './llm.mjs';
import { parseTasks } from './board.mjs';

const BRAIN = config.brain_topic, STEER = config.steer_topic, SEAT = config.council_seat;
const COOLDOWN_H = Number(process.env.COOLDOWN_H || 6);

// owner from the task file ("Owner:" or "Owners:"), falling back to the README table
export function councilTasks(readme, files) {
  const table = parseTasks(readme);
  const ids = new Set([...table.map(t => t.id), ...Object.keys(files)]);
  const out = [];
  for (const id of [...ids].sort()) {
    const body = files[id] || '';
    const owner = (body.match(/^Owners?:\s*(.+)$/mi) || [])[1] || table.find(t => t.id === id)?.owner || '';
    if (owner.toLowerCase().replace(/[\s-]+/g, '-').includes(SEAT)) out.push({ id, owner, body, title: table.find(t => t.id === id)?.title || '' });
  }
  return out;
}

export function recentlyDumped(id, lines, now = Date.now(), hours = COOLDOWN_H) {
  const re = new RegExp(`\\bDUMP\\s+${id}\\s+${SEAT}\\b`, 'i');
  return lines.some(l => re.test(l.text) && now - l.time < hours * 3600e3);
}

export const oneLine = (s, n = 700) => String(s).replace(/\s+/g, ' ').trim().slice(0, n);

async function poll(topic, since) {
  try {
    const r = await ntfyFetch(`${topicURL(topic)}/json?poll=1&since=${since}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    return (await r.text()).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(m => m && m.event === 'message').map(m => ({ time: m.time * 1000, text: `${m.title || ''} ${m.message || ''}` }));
  } catch { return []; }
}

async function inboxLines(day) {
  const text = await readFile(`brain/inbox/${day}.md`, 'utf8').catch(() => '');
  return text.split('\n').map(l => l.match(/^(\d{2}):(\d{2}) UTC · (.*)$/)).filter(Boolean)
    .map(m => ({ time: Date.parse(`${day}T${m[1]}:${m[2]}:00Z`), text: m[3] }));
}

async function post(title, text) {
  if (process.env.DRY_RUN) { console.log(`[dry] ${title}\n${text}\n`); return 'dry'; }
  try {
    const r = await ntfyFetch(`${topicURL(BRAIN)}`, { method: 'POST', headers: { title }, body: text.slice(0, 3000) });
    if (r.ok) return 'ntfy';
    console.log('ntfy HTTP', r.status);
  } catch { console.log('ntfy unreachable'); }
  const d = new Date(), day = d.toISOString().slice(0, 10), at = d.toISOString().slice(11, 16);
  await mkdir('brain/inbox', { recursive: true });
  await appendFile(`brain/inbox/${day}.md`, `${at} UTC · ${SEAT} · ${oneLine(title + ' · ' + text, 900)}\n`);
  return 'inbox';
}

export async function main() {
  if (!providers().length && !(process.env.LEND_URL && process.env.ROBOT_TOKEN)) {
    console.log('No model provider configured, nothing to dispatch.');
    return;
  }
  const readme = await readFile('tasks/README.md', 'utf8').catch(() => '');
  const files = {};
  for (const n of await readdir('tasks').catch(() => [])) {
    const m = n.match(/^(T\d{1,3})-.*\.md$/);
    if (m) files[m[1]] = await readFile(`tasks/${n}`, 'utf8');
  }
  const tasks = councilTasks(readme, files);
  if (!tasks.length) { console.log('no free-council tasks'); return; }

  const day = new Date().toISOString().slice(0, 10);
  const brain = [...await poll(BRAIN, '24h'), ...await inboxLines(day)];
  const steerLive = (await poll(STEER, '12h')).at(-1)?.text;
  const steer = steerLive || await readFile('brain/STEER.md', 'utf8').catch(() => '');
  const done = brain.filter(l => /\bDONE\s+T\d+/.test(l.text)).slice(-10).map(l => oneLine(l.text, 300));

  for (const t of tasks) {
    if (recentlyDumped(t.id, brain)) { console.log(t.id, 'dumped <', COOLDOWN_H, 'h ago, skip'); continue; }
    const out = await think([
      { role: 'system', content: 'You are the free council of the shared brain (ideas, translation, distribution, review). Answer in English, plain text, max 900 characters, concrete and short. Never write keys, passwords, tokens, client data or donation amounts. Do not invent PR numbers or facts you were not given.' },
      { role: 'user', content: `STEER:\n${oneLine(steer, 1200)}\n\nYOUR TASK ${t.id}:\n${t.body.slice(0, 2500)}\n\nRECENT DONE LINES IN THE BRAIN:\n${done.join('\n') || '(none yet)'}\n\nWrite your contribution for ${t.id}. If the task asks for REVIEW lines and there are no DONE lines, say so in one line and give one idea instead.` },
    ], { max_tokens: 600 });
    if (!out) { console.log(t.id, 'every provider failed'); continue; }
    const where = await post(`DUMP ${t.id} ${SEAT} · ${out.used}`.slice(0, 120), out.text);
    console.log(t.id, 'posted via', where, 'model', out.used);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
