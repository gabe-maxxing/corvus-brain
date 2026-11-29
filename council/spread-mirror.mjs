// js: Preserve the existing Node council integration and its archive format.
import { config, ntfyFetch, topicURL } from './config.mjs';
// spread mirror · copies every anonymous share/visit event from ntfy (kept ~12 h) into spread/events.ndjson (kept forever).
// strict schema: anything that is not a clean event is dropped, so the public topic cannot inject junk into the map.
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
const TOPIC = config.spread_topic;
if (!TOPIC) process.exit(0);
const SINCE = config.spread_since;
await mkdir('spread', { recursive: true });
// The map can read an empty archive before the first share.
await appendFile('spread/events.ndjson', '');
const seen = new Set((await readFile('spread/.seen', 'utf8').catch(() => '')).split('\n').filter(Boolean));
const validID = id => id === config.spread_root || /^\d{1,3}-[a-z0-9]{3,8}$/.test(id);
const CH = /^(wa|tg|li|sms|copy|more|qr|wc|x|ig|link)$/;
const clean = (m) => { let e; try { e = JSON.parse(m.message); } catch { return null; }
  if (e.v !== 1) return null;
  const out = { t: e.t, ts: m.time * 1000, c: CH.test(e.c) ? e.c : 'link' };
  if (e.t === 'v' && validID(e.p)) return { ...out, p: e.p, l: String(e.l || '').slice(0, 2) };
  if (e.t === 's' && validID(e.id) && (e.p === '' || validID(e.p))) return { ...out, id: e.id, p: e.p };
  return null; };
const response = await ntfyFetch(`${topicURL(TOPIC)}/json?poll=1&since=all`);
if (!response.ok) throw new Error('ntfy spread HTTP ' + response.status);
const body = await response.text();
let added = 0;
for (const m of body.split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(m => m.event === 'message' && !seen.has(m.id)).sort((a, b) => a.time - b.time)) {
  seen.add(m.id); if (m.time < SINCE) continue; const e = clean(m); if (!e) continue;
  await appendFile('spread/events.ndjson', JSON.stringify({ ...e, k: m.id }) + '\n'); added++;
}
await writeFile('spread/.seen', [...seen].slice(-20000).join('\n') + '\n');
console.log('spread mirrored', added);
