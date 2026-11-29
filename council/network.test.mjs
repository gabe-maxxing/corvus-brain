// js: Node's HTTP server and subprocess runner exercise fetch cancellation and the exit status.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { requestBody } from './network.mjs';

const run = promisify(execFile);

async function listen(t, handle) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('a failed POST backs off once and resends the same body', async t => {
  const arrivals = [];
  const bodies = [];
  const origin = await listen(t, async (req, res) => {
    arrivals.push(performance.now());
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    bodies.push([req.method, Buffer.concat(chunks).toString()]);
    res.writeHead(arrivals.length === 1 ? 503 : 200).end('available');
  });
  assert.equal(await requestBody(origin, { method: 'POST', body: 'sample' }, 'text'), 'available');
  assert.deepEqual(bodies, [['POST', 'sample'], ['POST', 'sample']]);
  assert.ok(arrivals[1] - arrivals[0] >= 200);
});

test('a nonresponsive provider exits non-zero within 20s, including a stalled body', async t => {
  await Promise.all(['no response', 'incomplete body'].map(async mode => {
    let calls = 0;
    const origin = await listen(t, (_req, res) => {
      calls++;
      if (mode === 'incomplete body') res.writeHead(200).write('{"data":');
    });
    const client = 'const { think } = await import(process.argv[1]); await think([]);';
    const start = performance.now();
    await assert.rejects(run(process.execPath, [
      '--input-type=module', '-e', client, new URL('./llm.mjs', import.meta.url).href,
    ], { env: { OLLAMA_URL: origin }, timeout: 19_500 }), error => {
      assert.equal(error.killed, false);
      assert.equal(error.code, 1);
      assert.match(error.stderr, /retrying in 250 ms/);
      assert.match(error.stderr, /failed after two attempts \(timed out\)/);
      return true;
    });
    assert.equal(calls, 2, mode);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 20_000, `${mode}: ${elapsed} ms`);
    t.diagnostic(`${mode}: ${(elapsed / 1000).toFixed(2)} seconds, ${calls} attempts`);
  }));
});
