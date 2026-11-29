// js: Preserve the existing Node council integration and its archive format.
import { config, ntfyFetch, topicURL } from './config.mjs';
// brain mirror · copies every thought from the free inbox (ntfy) into this repo, forever.
// ntfy keeps messages only briefly; git keeps them. no keys needed.
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';

const TOPICS = { brain: config.brain_topic, steer: config.steer_topic };
await mkdir('brain', { recursive: true });
const seen = new Set((await readFile('brain/.seen', 'utf8').catch(() => '')).split('\n').filter(Boolean));
let added = 0;
for (const [kind, topic] of Object.entries(TOPICS)) {
  const response = await ntfyFetch(`${topicURL(topic)}/json?poll=1&since=all`);
  if (!response.ok) throw new Error('ntfy mirror HTTP ' + response.status);
  const body = await response.text();
  const msgs = body.split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(m => m.event === 'message' && !seen.has(m.id));
  for (const m of msgs.sort((a, b) => a.time - b.time)) {
    const day = new Date(m.time * 1000).toISOString().slice(0, 10), at = new Date(m.time * 1000).toISOString().slice(11, 16);
    const text = String(m.message || '').replace(/\r/g, '').slice(0, 4000);
    await appendFile(`brain/${day}.md`, `\n### ${kind === 'steer' ? '🎼 STEER' : '🧠'} ${(m.title || '').replace(/\n/g, ' ')} · ${at} UTC\n\n${text}\n`);
    seen.add(m.id); added++;
  }
}
await writeFile('brain/.seen', [...seen].join('\n') + '\n');
console.log('mirrored', added);
