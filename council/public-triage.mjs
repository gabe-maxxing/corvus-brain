// Run as the private triage seat. Fixed SQL is the only consumer of submission text.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { requestBody } from './network.mjs';

// libpq expands a URI passed to -d, but treats PGDATABASE as a database name.
// Pass the password via libpq's environment so it stays out of process arguments.
function sql(query) {
  try {
    const url = new URL(process.env.TRIAGE_DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
    const password = url.searchParams.get('password') ?? decodeURIComponent(url.password);
    url.password = '';
    url.searchParams.delete('password');
    return execFileSync('psql', ['-XqAt', '-d', url.href, '-v', 'ON_ERROR_STOP=1'], {
      input: query,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: '8' },
    }).trim();
  } catch {
    throw new Error('Private triage database operation failed.');
  }
}
async function main() {
  const { TRIAGE_DATABASE_URL, BRAIN_NTFY_SERVER, NTFY_OPERATOR_TOPIC, NTFY_TOKEN } = process.env;
  if (!TRIAGE_DATABASE_URL || !NTFY_OPERATOR_TOPIC || !/^[\w-]{1,64}$/.test(NTFY_OPERATOR_TOPIC))
    throw new Error('Configure the triage database and operator topic.');
  const url = new URL(BRAIN_NTFY_SERVER || 'https://ntfy.sh');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    throw new Error('Configure an HTTPS ntfy server.');
  sql(await readFile(new URL('./public-triage.sql', import.meta.url), 'utf8'));
  const pending = sql(`SELECT json_build_object('day',to_char(day,'YYYY-MM-DD'),'total',report->'total',
    'topics',(SELECT jsonb_object_agg(key,value->'count') FROM jsonb_each(report->'topics')))
    FROM intake.daily_reports WHERE notified_at IS NULL ORDER BY day`);
  for (const line of pending.split('\n').filter(Boolean)) {
    const { day, total, topics } = JSON.parse(line);
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('Invalid report date.');
    const counts = Object.entries(topics || {})
      .map(([topic, n]) => topic + ' ' + n)
      .join(', ');
    const body = `Daily public intake ${day} UTC. ${total} contributions. ${counts}\nPrivate excerpts in intake.daily_reports for ${day}.`;
    const headers = new Headers({ Title: 'Corvus daily public intake' });
    if (NTFY_TOKEN) headers.set('Authorization', 'Bearer ' + NTFY_TOKEN);
    await requestBody(
      url.href.replace(/\/$/, '') + '/' + NTFY_OPERATOR_TOPIC,
      { method: 'POST', headers, body, redirect: 'error' },
      'text',
    );
    sql(`UPDATE intake.daily_reports SET notified_at=now() WHERE day=DATE '${day}'`);
  }
}
await main();
