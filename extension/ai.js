// MahwarGPT, with the teacher's own key. The key stays in this Chrome and is sent only to the university's MahwarGPT.
import { AI_URL, AI_MODEL } from './config.js';

export class AiError extends Error { constructor(code, message) { super(message); this.code = code; } }
export const getKey = async () => (await chrome.storage.local.get('mahwarKey')).mahwarKey || '';
export const setKey = (k) => (k ? chrome.storage.local.set({ mahwarKey: k }) : chrome.storage.local.remove('mahwarKey'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function askJson(system, user, key, tries = 2) {
  key = key || await getKey();
  if (!key) throw new AiError('NOKEY', 'No MahwarGPT key is saved.');
  let last = null;
  for (let i = 0; i < tries; i++) {
    if (i) await wait(2500);
    let r, text;
    try {
      r = await fetch(AI_URL + '/chat/completions', { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: AI_MODEL, temperature: 0, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' } }) });
      text = await r.text();
    } catch (e) { last = new AiError('NET', 'MahwarGPT could not be reached. Check the internet, then try again.'); continue; }
    if (r.headers.get('cf-mitigated') === 'challenge' || (!r.ok && /just a moment|cloudflare/i.test(text.slice(0, 3000)) && /<html|<!doctype/i.test(text))) throw new AiError('CHECK', 'MahwarGPT wants to confirm that you are a person. Open gpt.myuol.ai in Chrome once, then try again.');
    if (r.status === 401 || r.status === 403) throw new AiError('KEY', 'MahwarGPT did not accept this key. Please copy it again.');
    if (!r.ok) { last = new AiError('NET', r.status === 429 ? 'MahwarGPT is busy or your limit is reached. Try again later.' : 'MahwarGPT gave error ' + r.status + '.'); if (r.status >= 400 && r.status < 500 && r.status !== 429) throw last; continue; }
    try {
      const t = (JSON.parse(text).choices[0].message.content || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      try { return JSON.parse(t); } catch (e) { return JSON.parse(t.match(/\{[\s\S]*\}/)[0]); }
    } catch (e) { last = new AiError('ANSWER', 'MahwarGPT gave an answer that could not be read.'); }
  }
  throw last;
}
export const testKey = (key) => askJson('Answer only with JSON.', 'Answer with {"ok": true}', key, 1);
