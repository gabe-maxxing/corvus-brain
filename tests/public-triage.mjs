// Run against an isolated cluster provisioned by CI or test/with-db.sh in the MCP repository.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
const exec = promisify(execFile);
if (!process.env.TEST_OWNER_URL || !process.env.TRIAGE_DATABASE_URL)
  throw new Error('Set disposable test DB URLs');
const sql = (query) =>
  execFileSync('psql', ['-XqAt', '-d', process.env.TEST_OWNER_URL, '-v', 'ON_ERROR_STOP=1'], {
    input: query,
    encoding: 'utf8',
  }).trim();
sql(`INSERT INTO intake.dumps(id,received_at,topic,body,contact)
  SELECT gen_random_uuid(),date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 days',
    'research',CASE WHEN n > 3 THEN 'Private observation on consensus' ELSE 'Private observation ' || n END,'fixture@example.test' FROM generate_series(1,5) n`);
const notices = [];
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  notices.push(Buffer.concat(chunks).toString());
  res.end('{}');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const env = {
    ...process.env,
    NTFY_TOKEN: '',
    NTFY_OPERATOR_TOPIC: 'test-operator',
    BRAIN_NTFY_SERVER: 'http://127.0.0.1:' + server.address().port,
  };
  for (let i = 0; i < 2; i++) await exec(process.execPath, ['council/public-triage.mjs'], { env });
  const reports = sql('select report from intake.daily_reports order by day')
    .split('\n')
    .map((x) => JSON.parse(x));
  assert.equal(reports.length, 2);
  assert.equal(reports[1].total, 0);
  assert.equal(reports[0].trust, 'untrusted-data');
  assert.equal(reports[0].total, 5);
  assert.equal(reports[0].topics.research.excerpts.length, 3);
  assert.deepEqual(
    reports[0].topics.research.recurring_terms.find((x) => x.term === 'consensus'),
    { term: 'consensus', dumps: 2 },
  );
  assert.ok(!JSON.stringify(reports).includes('fixture@example'));
  assert.equal(notices.length, 2);
  assert.ok(notices.some((n) => n.includes('research 5')));
  assert.ok(notices.every((n) => !n.includes('Private observation')));
} finally {
  server.close();
}
