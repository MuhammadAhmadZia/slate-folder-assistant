// The team's online files: the list (what is needed now and the official names), the notifications and the settings.
// Looked at when the panel opens, at every check and every half hour. A broken or missing file is never used: the last good copy stays.
import { LIST_URL, NOTICES_URL, SETTINGS_URL } from './config.js';
import { unknownFields } from './names.js';

const own = async (f) => (await fetch(chrome.runtime.getURL(f))).json();
const day = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const text = (x, max) => typeof x === 'string' && x.length <= max;

export function validateList(model, x) {
  if (!x || x.format !== 2 || !x.items || typeof x.items !== 'object' || isNaN(Date.parse(x.updated))) throw new Error('not a list');
  for (const k of Object.keys(model.items)) if (!x.items[k]) throw new Error('the item ' + k + ' is missing');
  for (const v of Object.values(x.items)) {
    if (typeof v.needed !== 'boolean' || !text(v.title, 80) || !text(v.name, 200) || !Array.isArray(v.also) || v.also.some((p) => !text(p, 200)) || !text(v.week, 30)) throw new Error('a line of the list is not complete');
    if ([v.name, ...v.also].some((p) => unknownFields(p).length)) throw new Error('a name has unknown words in square brackets');
  }
  if (!Object.values(x.items).some((v) => v.needed)) throw new Error('the list is empty');
  return x;
}
export function validateNotices(x) {
  if (!x || x.format !== 1 || !Array.isArray(x.notices) || x.notices.length > 200) throw new Error('not a notifications file');
  for (const n of x.notices) if (!text(n.id, 40) || !n.id || !day(n.date) || !text(n.title, 80) || !text(n.text, 600) || !text(n.link, 400) || (n.link && !/^https:\/\//.test(n.link)) || (n.until && !day(n.until))) throw new Error('a notification is not complete');
  return x;
}
export function validateSettings(x) {
  if (!x || x.format !== 1 || !/^\d+\.\d+\.\d+$/.test(x.latest_version) || !/^https:\/\/(muhammadahmadzia\.github\.io|github\.com\/MuhammadAhmadZia)\//.test(x.download) || !text(x.whats_new, 300) || !['on', 'off'].includes(x.records)) throw new Error('not a settings file');
  return x;
}

async function get(url, slot, check) {
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(String(r.status));
    const body = await r.text();
    if (body.length > 1000000) throw new Error('too large');
    const now = check(JSON.parse(body));
    return { now, online: true };
  } catch (e) {
    const saved = (await chrome.storage.local.get(slot))[slot];
    try { if (saved) return { now: check(saved), online: false }; } catch (x) { /* saved by an older extension */ }
    return { now: null, online: false };
  }
}

const label = (k, v) => (/^L/.test(k) && !/\blab\b/i.test(v.title) ? 'Lab: ' : '') + v.title;
export function difference(old, now) {
  const added = [], removed = [], renamed = [];
  for (const [k, v] of Object.entries(now.items)) {
    const was = old.items[k] || { needed: false, name: v.name };
    if (v.needed && !was.needed) added.push(label(k, v)); if (!v.needed && was.needed) removed.push(label(k, v));
    if (v.name !== was.name) renamed.push(label(k, v));
  }
  return { added, removed, renamed, any: added.length + removed.length + renamed.length > 0 };
}
export const listed = (a, max) => a.slice(0, max).join(', ') + (a.length > max ? ' and ' + (a.length - max) + ' more' : '');
export const sayDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export const sayChange = (d, max) => [d.added.length ? 'Added: ' + listed(d.added, max) + '.' : '', d.removed.length ? 'Taken off: ' + listed(d.removed, max) + '.' : '', d.renamed.length ? 'New official name: ' + listed(d.renamed, max) + '.' : ''].filter(Boolean).join(' ');

export const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };
const pop = (id, title, message) => new Promise((ok) => chrome.notifications.create(id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title, message }, ok));
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

// Everything in the bell, newest first: messages of the team, changes of the list, a new version.
export function inbox(st) {
  const now = today(), out = (st.notices || []).filter((n) => n.date <= now && (!n.until || n.until >= now)).map((n) => ({ ...n }));
  for (const c of st.changes || []) out.push({ id: c.id, date: c.date, title: 'The requirements were updated', text: c.text });
  if (st.settings && newer(st.settings.latest_version, chrome.runtime.getManifest().version)) out.push({ id: 'v' + st.settings.latest_version, date: now, title: 'Version ' + st.settings.latest_version + ' is ready', text: (st.settings.whats_new ? st.settings.whats_new + ' ' : '') + 'Download it and replace the old folder.', link: st.settings.download, go: 'Download' });
  const read = new Set(st.read || []);
  return out.sort((a, b) => b.date.localeCompare(a.date)).map((n) => ({ ...n, unread: !read.has(n.id) }));
}
export async function badge() {
  const st = await chrome.storage.local.get(['notices', 'changes', 'settings', 'read']), n = inbox(st).filter((x) => x.unread).length;
  await chrome.action.setBadgeBackgroundColor({ color: '#b42318' }).catch(() => {});
  await chrome.action.setBadgeText({ text: n ? String(n) : '' }).catch(() => {});
  return n;
}
export async function markRead(ids) { const { read } = await chrome.storage.local.get('read'); await chrome.storage.local.set({ read: [...new Set([...(read || []), ...ids])].slice(-400) }); await badge(); }

let running = null;
export const refresh = () => (running = running || work().finally(() => { running = null; }));
async function work() {
  const model = validateList(await own('list.json'), await own('list.json'));
  const old = await chrome.storage.local.get(['list', 'notices', 'changes', 'told', 'quiet', 'read', 'settings']);
  const [L, N, S] = await Promise.all([get(LIST_URL, 'list', (x) => validateList(model, x)), get(NOTICES_URL, 'noticesFile', validateNotices), get(SETTINGS_URL, 'settings', validateSettings)]);
  let list = L.now || model;
  if (!L.online && Date.parse(model.updated) > Date.parse(list.updated)) list = model;
  const settings = S.now || validateSettings(await own('settings.json')), save = { list, settings }, pops = [];
  if (N.online) { save.notices = N.now.notices; save.noticesFile = N.now; }
  let before = null; try { before = old.list && validateList(model, old.list); } catch (e) { /* older extension */ }
  if (L.online && before) {
    const d = difference(before, list);
    if (d.any) { const id = 'list' + Date.parse(list.updated); save.changes = [{ id, date: today(), text: sayChange(d, 12) }, ...(old.changes || []).filter((c) => c.id !== id)].slice(0, 12); pops.push([id, 'Slate requirements were updated', sayChange(d, 3) + ' Open your course and check it again.']); }
  }
  const told = new Set(old.told || []), first = !old.told, wait = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10);
  for (const n of inbox({ notices: save.notices || old.notices, settings, read: [] })) if (!told.has(n.id)) { told.add(n.id); if (n.date >= wait && !(first && n.id[0] === 'v')) pops.push([n.id, n.title, n.text.slice(0, 220)]); }
  save.told = [...told].slice(-400);
  await chrome.storage.local.set(save);
  if (!old.quiet) for (const p of pops.slice(0, 3)) await pop(...p);
  await badge();
  return { list, settings };
}
