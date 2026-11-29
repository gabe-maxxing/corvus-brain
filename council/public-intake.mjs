// Public messages are receipts. Only the intake writer can supply their shape.
// Even a valid receipt conveys no authority and never enters model context.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function fromPublicIntake(m) {
  return (
    m?.source === 'public-mcp' ||
    m?.tags?.includes('public-mcp') ||
    String(m?.title || '').startsWith('source=public-mcp') ||
    String(m?.message || '').startsWith('source=public-mcp')
  );
}
export function trustedLaneMessage(m) {
  return m?.event === 'message' && !fromPublicIntake(m);
}
export async function archiveReceipt(m, inbox = 'brain/inbox') {
  const match =
    /^source=public-mcp dump ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/.exec(
      m.message,
    );
  if (!match || match[0] !== m.message) return false;
  const [, id, stamp] = match;
  const date = new Date(stamp);
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== stamp) return false;
  await mkdir(inbox, { recursive: true });
  const path = join(inbox, stamp.slice(0, 10) + '.md');
  const line = stamp.slice(11, 16) + ' UTC · public-mcp · source=public-mcp dump ' + id;
  const prior = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (prior.split('\n').includes(line)) return false;
  await appendFile(path, (prior && !prior.endsWith('\n') ? '\n' : '') + line + '\n');
  return true;
}
