// The panel's side of the Python checks.
import { getKey } from './ai.js';
import { AI_URL, AI_MODEL } from './config.js';
let worker = null, n = 0, onAi = null;
const open = new Map();
function start() {
  if (worker) return worker;
  worker = new Worker(chrome.runtime.getURL('checks/worker.js'), { type: 'module' });
  worker.onmessage = ({ data }) => { if (data.progress) { if (onAi) onAi(data.progress); return; } const p = open.get(data.id); open.delete(data.id); if (p) data.error ? p[1](new Error(data.error)) : p[0](data.out); };
  worker.onerror = (e) => { for (const p of open.values()) p[1](new Error('the checker stopped: ' + (e.message || 'unknown reason'))); open.clear(); worker = null; };
  return worker;
}
export const call = (cmd, args, move) => new Promise((ok, no) => { const id = ++n; open.set(id, [ok, no]); start().postMessage({ id, cmd, args: args || [] }, move || []); });
export const warmUp = () => call('start').catch(() => {});

const local = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-'); };
const plain = (o) => JSON.stringify(o);

// jobs: one for each course part, as in the audit app. fetchFile(url) gives {name, data} or {error, size}; it throws when Slate stops answering.
export async function checkFiles({ jobs, rules, fetchFile, progress, pool, ai, told }) {
  const key = ai ? await getKey() : '';
  const input = { jobs, rules, today: local(), ai: !!key };
  const urls = JSON.parse(await call('needed', [plain(input)]));
  let done = 0;
  await pool(urls, async (u) => {
    const f = await fetchFile(u);
    if (f.error) await call('not_opened', [u, decodeURIComponent(u.split('?')[0].split('/').pop()), f.size || 0]);
    else await call('add_file', [u, f.name, f.data], [f.data.buffer]);
    progress('Opening and checking files: ' + (++done) + ' of ' + urls.length);
  });
  progress('Comparing with the rules');
  if (key) await call('key', [key, AI_URL, AI_MODEL]);
  onAi = key ? (k) => progress('MahwarGPT is reading the files: question ' + k) : null;
  const out = JSON.parse(await call('judge', [plain(input)]));
  onAi = null;
  if (told && out.ai) told(out.ai);
  return out.jobs;
}
export const explainOnly = async (jobs) => JSON.parse(await call('words', [plain({ jobs })]));
export const peek = async (name, data) => JSON.parse(await call('peek', [name, data]));
