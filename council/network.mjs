// js: Node fetch must keep its abort signal active while reading the response body.
import { setTimeout as delay } from 'node:timers/promises';

export async function requestBody(url, options, format, fetchImpl = globalThis.fetch) {
  // The 18-second deadline covers both attempts, the backoff and body reads.
  const deadline = performance.now() + 18_000;
  const label = `${options.method || 'GET'} ${new URL(url).origin}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const remaining = Math.max(0, Math.ceil(deadline - performance.now()));
    const signal = AbortSignal.timeout(Math.min(15_000, remaining));
    let reason;
    try {
      const response = await fetchImpl(url, { ...options, signal });
      if (response.ok) return await response[format]();
      reason = `HTTP ${response.status}`;
      await response.body?.cancel();
    } catch {
      reason ??= signal.aborted ? 'timed out' : 'connection or response body failed';
    }
    // Endpoints can contain private topic names. Keep paths and response content out of logs.
    if (attempt === 2) throw new Error(`${label} failed after two attempts (${reason})`);
    console.warn(`${label} failed (${reason}), retrying in 250 ms`);
    await delay(250);
  }
}
