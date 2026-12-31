// A short record of a check or an upload for the Slate Monitoring team. Sent only when the team has switched it on,
// and then the panel says so. It holds the state of the items and fingerprints of the files. Never the files, students' names, marks or any key.
import { RECORDS_AT, SCRAMBLE } from './config.js';

export const fingerprint = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function scramble(body) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(SCRAMBLE.match(/../g), (h) => parseInt(h, 16)), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(body))));
  let s = ''; for (const b of [...iv, ...out]) s += String.fromCharCode(b);
  return btoa(s);
}
const STATE = { Yes: 'yes', No: 'no', Invalid: 'invalid' };
export async function record(kind, S, more) {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings || settings.records !== 'on') return false;
  const items = {};
  for (const k of S.kinds) for (const [key, r] of Object.entries(S.parts[k].result.items)) if (S.list.items[key] && S.list.items[key].needed && STATE[r.v]) items[key] = STATE[r.v];
  const files = Object.entries(S.prints || {}).slice(0, 300).map(([path, sha]) => { let n = path.split('?')[0].split('/').pop(); try { n = decodeURIComponent(n); } catch (e) { /* as it is */ } return { name: n.slice(0, 160), sha }; });
  const body = { format: 1, kind, course_id: S.course.courseId, course: S.course.title.slice(0, 160), teachers: S.course.teachers.slice(0, 4), at: new Date().toISOString(), version: chrome.runtime.getManifest().version, list: S.list.updated, mahwar: !!S.withAi, items, files, ...more };
  try { return (await fetch(RECORDS_AT, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: await scramble(body), signal: AbortSignal.timeout(25000) })).ok; } catch (e) { return false; }   // never in the teacher's way
}
