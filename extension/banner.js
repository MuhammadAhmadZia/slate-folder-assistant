// The banner at the bottom. Its words, links and pictures come from banners.json in Ahmad's repository.
import { BANNERS_URL, PICTURES } from './config.js';

const THEMES = ['cream', 'dark', 'mint', 'green'];
const FIELDS = { name: 40, theme: 10, picture: 60, big: 6, small: 60, title: 90, text: 160, button: 40, link: 400 };

export function validateBanners(x) {
  if (!x || x.format !== 1 || !Array.isArray(x.banners) || !x.banners.length || x.banners.length > 20) throw new Error('not a banners file');
  for (const b of x.banners) {
    for (const [k, max] of Object.entries(FIELDS)) if (typeof b[k] !== 'string' || b[k].length > max) throw new Error('banner "' + b.name + '": "' + k + '" is missing or longer than ' + max + ' letters');
    if (!THEMES.includes(b.theme)) throw new Error('banner "' + b.name + '": the theme must be one of ' + THEMES.join(', '));
    if (!b.title || !b.button || !/^https:\/\/[^\s"'<>]+$/.test(b.link)) throw new Error('banner "' + b.name + '": title, button and an https link are needed');
    if (b.picture && !/^[\w.-]+\.(png|jpe?g|webp|svg)$/i.test(b.picture)) throw new Error('banner "' + b.name + '": the picture must be the name of a file in the images folder');
    if (!Array.isArray(b.pick_one_of) || b.pick_one_of.length > 200 || b.pick_one_of.some((p) => !p || typeof p !== 'object' || Object.values(p).some((v) => typeof v !== 'string' || v.length > 160))) throw new Error('banner "' + b.name + '": "pick_one_of" must be a list');
  }
  return x;
}

async function load() {
  try {
    const r = await fetch(BANNERS_URL, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(String(r.status));
    const x = validateBanners(JSON.parse(await r.text()));
    await chrome.storage.local.set({ savedBanners: x });
    return x;
  } catch (e) { /* offline, not there yet or a mistake in the file: the last good copy */ }
  const { savedBanners } = await chrome.storage.local.get('savedBanners');
  try { if (savedBanners) return validateBanners(savedBanners); } catch (e) { /* use the copy inside */ }
  return validateBanners(await (await fetch(chrome.runtime.getURL('banners.json'))).json());
}

// Every banner is shown once, in random order, before one comes again. The same one never comes twice in a row.
export function next(names, left, last) {
  left = (left || []).filter((n) => names.includes(n));
  if (!left.length) {
    left = names.slice();
    for (let i = left.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [left[i], left[j]] = [left[j], left[i]]; }
    if (left.length > 1 && left[0] === last) left.push(left.shift());
  }
  return { now: left[0], left: left.slice(1) };
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
let loaded = null;
export async function showBanner(box, fresh) {
  if (!loaded || fresh) loaded = load();
  const { banners } = await loaded;
  const st = (await chrome.storage.local.get('banner')).banner || {};
  const names = banners.map((b, i) => b.name + '#' + i), turn = next(names, st.left, st.now);
  const b = banners[names.indexOf(turn.now)];
  // one of the list, but not the one of last time
  const list = b.pick_one_of, choice = list.length ? (() => { let i = Math.floor(Math.random() * list.length); if (list.length > 1 && i === st.pick) i = (i + 1) % list.length; return i; })() : null;
  await chrome.storage.local.set({ banner: { left: turn.left, now: turn.now, pick: choice === null ? st.pick : choice } });
  const fill = (t, web) => (choice === null ? t : t.replace(/\{(\w+)\}/g, (all, k) => (k in list[choice] ? (web ? encodeURIComponent(list[choice][k]) : list[choice][k]) : all)));

  const a = el('a', 'banner ' + b.theme);
  a.href = fill(b.link, true); a.target = '_blank'; a.rel = 'noopener';
  if (b.picture) {
    const img = el('img', 'pic'); img.alt = ''; img.src = PICTURES + b.picture;
    img.onerror = () => { const own = chrome.runtime.getURL('images/' + b.picture); if (img.src !== own) img.src = own; else img.remove(); };
    a.append(img);
  } else if (b.big) a.append(el('span', 'big', b.big));
  const body = el('span', 'body');
  if (b.small) body.append(el('span', 'eyebrow', fill(b.small)));
  body.append(el('strong', '', fill(b.title)), el('span', 'text', fill(b.text)), el('span', 'go', fill(b.button)));
  a.append(body, el('span', 'logo'));
  box.replaceChildren(a);
}
