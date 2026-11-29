// js: Council scripts consume the Rust parser's JSON and use Node's fetch API.
import { requestBody } from './network.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/brainbus', import.meta.url));
export const config = JSON.parse(execFileSync(cli, ['config'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180000 }));
export function topicURL(topic) {
  if (!topic) throw new Error('Set the required topic in brain.toml or the environment');
  return config.ntfy_server.replace(/\/$/, '') + '/' + topic;
}
export function ntfyText(url, options = {}, fetchImpl = globalThis.fetch) {
  const headers = new Headers(options.headers);
  if (process.env.NTFY_TOKEN) headers.set('Authorization', 'Bearer ' + process.env.NTFY_TOKEN);
  return requestBody(url, { ...options, headers, redirect: 'error' }, 'text', fetchImpl);
}
