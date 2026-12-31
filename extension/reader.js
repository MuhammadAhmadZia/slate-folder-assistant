// Reads a course from the teacher's own open Slate tab. This file only reads; saving is in writer.js.
// the two functions that run on Slate can open pages from the short list below and ask for the course outline. Nothing else.
import { SLATE } from './config.js';

const PAGES = ['/course/view.php', '/mod/folder/view.php', '/mod/assign/view.php', '/grade/report/grader/index.php', '/user/index.php', '/mod/resource/view.php', '/mod/forum/view.php', '/mod/page/view.php', '/pluginfile.php/'];

export class SlateError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// ---- these four run inside the Slate tab
async function inTabPage(path) {
  const r = await fetch(path, { method: 'GET', credentials: 'same-origin' });
  const text = await r.text();
  return { ok: r.ok, status: r.status, url: r.url, text, check: r.headers.get('cf-mitigated') === 'challenge' || (!r.ok && /just a moment/i.test(text.slice(0, 5000))) };
}
async function inTabOutline(courseId, sesskey) {
  const r = await fetch('/lib/ajax/service.php?sesskey=' + encodeURIComponent(sesskey) + '&info=core_courseformat_get_state', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ index: 0, methodname: 'core_courseformat_get_state', args: { courseid: courseId } }]) });
  try { return { json: await r.json() }; } catch (e) { return { json: null }; }
}
async function inTabFile(path, maxBytes) {
  const r = await fetch(path, { method: 'GET', credentials: 'same-origin' });
  const type = r.headers.get('content-type') || '';
  const size = +(r.headers.get('content-length') || 0);
  if (!r.ok) {
    const text = (await r.text()).slice(0, 5000);
    return { ok: false, status: r.status, url: r.url, check: r.headers.get('cf-mitigated') === 'challenge' || /just a moment/i.test(text) };
  }
  if (size > maxBytes) { try { await r.body.cancel(); } catch (e) { /* closed already */ } return { ok: true, url: r.url, tooLarge: true, size }; }
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > maxBytes) return { ok: true, url: r.url, tooLarge: true, size: buf.length };
  const id = Math.random().toString(36).slice(2);
  (globalThis.__slateFiles = globalThis.__slateFiles || {})[id] = buf;
  return { ok: true, url: r.url, type, size: buf.length, id };
}
function inTabPiece(id, from, length, last) {
  const buf = globalThis.__slateFiles[id].subarray(from, from + length);
  let s = '';
  for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
  if (last) delete globalThis.__slateFiles[id];
  return btoa(s);
}
function inTabWhere() {
  const m = (document.body.className || '').match(/(?:^|\s)course-(\d+)(?:\s|$)/);
  const u = new URL(location.href);
  const id = u.pathname === '/course/view.php' ? u.searchParams.get('id') : m && m[1];
  return { courseId: id && id !== '1' ? +id : null, title: document.title, login: u.pathname.startsWith('/login/') };
}

export async function whereIs(tabId) {
  try { return (await chrome.scripting.executeScript({ target: { tabId }, func: inTabWhere }))[0].result; } catch (e) { return null; }
}

const plain = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
// The course name from a page title: "Course: Name | Slate", and "Edit course: Name | Slate" while Slate's Edit mode is on.
export function courseTitle(title, heading) {
  const t = clean(title).replace(/^(?:edit(?:ing)?\s+)?course\s*:\s*/i, '').replace(/\s*\|[^|]*$/, '').trim(), h = clean(heading);
  return h.length > 8 && t.length > h.length && t.endsWith(h) ? h : t;
}
const LIMIT = 3;   // at most 3 pages at a time, to be gentle with Slate
export async function pool(list, work) {
  const queue = list.slice();
  await Promise.all(Array.from({ length: Math.min(LIMIT, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

export class Reader {
  constructor(tabId) { this.tabId = tabId; }

  async run(func, args) {
    let r;
    try { r = await chrome.scripting.executeScript({ target: { tabId: this.tabId }, func, args }); } catch (e) { throw new SlateError('TAB', 'The Slate tab was closed or moved to another page.'); }
    if (!r || !r[0] || r[0].result == null) throw new SlateError('TAB', 'The Slate tab was reloaded or moved while it was being read, or the connection dropped.');
    return r[0].result;
  }

  static path(url) {
    const u = new URL(url, SLATE);
    if (u.origin !== SLATE || !PAGES.some((p) => (p.endsWith('/') ? u.pathname.startsWith(p) : u.pathname === p))) throw new SlateError('BLOCKED', 'This address is not on the reading list: ' + u.pathname);
    return u.pathname + u.search;
  }
  static guard(r) {
    if (r.check) throw new SlateError('CHECK');
    if (/\/login\//.test(new URL(r.url).pathname)) throw new SlateError('LOGIN');
  }
  async page(url) {
    const r = await this.run(inTabPage, [Reader.path(url)]);
    Reader.guard(r);
    if (!r.ok) throw new SlateError('HTTP', 'Slate answered with error ' + r.status);
    return { doc: new DOMParser().parseFromString(r.text, 'text/html'), text: r.text };
  }
  async file(url, maxBytes) {
    const r = await this.run(inTabFile, [Reader.path(url), maxBytes]);
    Reader.guard(r);
    if (!r.ok) return { error: 'Slate answered with error ' + r.status, size: 0 };
    if (r.tooLarge) return { error: 'too large', size: r.size };
    const data = new Uint8Array(r.size), STEP = 6 * 1024 * 1024;
    for (let from = 0; from < r.size || (from === 0 && r.size === 0); from += STEP) {
      const b = atob(await this.run(inTabPiece, [r.id, from, STEP, from + STEP >= r.size]));
      for (let i = 0; i < b.length; i++) data[from + i] = b.charCodeAt(i);
    }
    let name = new URL(r.url).pathname.split('/').pop();
    try { name = decodeURIComponent(name); } catch (e) { /* keep as it is */ }
    return { name, data };
  }

  // Everything the checks need about one course.
  async course(courseId, progress, norm) {
    progress('Reading the course page');
    const { doc, text } = await this.page('/course/view.php?id=' + courseId);
    const key = (text.match(/"sesskey":"([A-Za-z0-9]+)"/) || [])[1];
    let cms = null, sections = [];
    if (key) {
      const { json } = await this.run(inTabOutline, [courseId, key]);
      if (json && json[0] && !json[0].error) {
        const st = JSON.parse(json[0].data);
        const sec = Object.fromEntries(st.section.map((s) => [s.id, s]));
        sections = st.section.map((x) => ({ number: x.number != null ? +x.number : +x.section, title: clean(x.title || '') })).filter((x) => !isNaN(x.number));
        cms = st.cm.map((cm) => ({ id: cm.id, module: cm.module, name: cm.name, visible: cm.visible,
          sectionNumber: cm.sectionnumber != null ? +cm.sectionnumber : sec[cm.sectionid] ? +sec[cm.sectionid].number : null }));
      }
    }
    if (!cms) cms = cmsFromPage(doc);   // one broken item can make Slate refuse the outline
    if (!cms.length) throw new SlateError('EMPTY', 'No items were found on this course page.');

    const items = [], slots = [], assignInfo = {}, todo = [], skipped = [];
    for (const cm of cms) {
      const base = { id: String(cm.id || ''), name: cm.name, module: cm.module, hidden: !cm.visible, sectionNumber: cm.sectionNumber, parent: '',
        url: cm.module === 'resource' ? '/mod/resource/view.php?id=' + cm.id + '&redirect=1' : '' };
      const slot = { base: cm.module === 'label' ? null : base, files: [] };
      slots.push(slot);
      if ((cm.module === 'folder' || cm.module === 'assign') && cm.id) todo.push({ cm, base, slot });
    }
    let done = 0;
    await pool(todo, async ({ cm, base, slot }) => {
      try {
        const page = (await this.page('/mod/' + cm.module + '/view.php?id=' + cm.id)).doc;
        if (cm.module === 'folder') slot.files = folderFiles(page, cm, base);
        else {
          const a = assignInfo[cm.id] = assignSummary(page), n = norm(cm.name);
          // a quiz or mid-term made as an assignment: its paper and solution are attached to the activity itself
          if (/(\bquiz|\bmid ?term)/.test(n) && !/assignment/.test(n)) slot.files = a.files.map((href) => ({ id: '', name: plain(href.split('/').pop()), module: 'file', hidden: base.hidden, sectionNumber: base.sectionNumber, parent: cm.name, url: href }));
        }
      } catch (e) { if (e.code !== 'HTTP') throw e; skipped.push(cm.name); }
      progress('Reading folders and assignments: ' + (++done) + ' of ' + todo.length);
    });
    for (const s of slots) { if (s.base) items.push(s.base); items.push(...s.files); }

    // Teacher, schedule or in-charge written in the description of a forum or page that the course page does not show
    // ("Instructor Information", "Batch Advisor"): the item itself is opened.
    const labels = labelsOf(doc);
    const visible = new Set([...doc.querySelectorAll('li.activity')].filter((li) => li.querySelector('.activity-altcontent, .activity-description')).map((li) => li.id.replace('module-', '')));
    const info = cms.filter((cm) => (cm.module === 'forum' || cm.module === 'page') && cm.id && !visible.has(String(cm.id))
      && (cm.sectionNumber === 0 || /(instructor|teacher|contact|governance|counsel|visiting|office|schedule|timing|timining|advisor|coordinator|in ?charge|\btai\b|cluster|course info)/i.test(cm.name))).slice(0, 8);
    if (info.length) progress('Reading the announcement area');
    await pool(info, async (cm) => {
      try {
        const page = (await this.page('/mod/' + cm.module + '/view.php?id=' + cm.id)).doc;
        const t = textOf(page.querySelector(cm.module === 'page' ? '#region-main .box.generalbox, #region-main .no-overflow' : '.activity-description, #intro'));
        if (t.length > 15 && !labels.includes(t)) labels.push(t);
      } catch (e) { if (e.code !== 'HTTP') throw e; }
    });

    progress('Reading marks');
    let grades = {}, gradesRead = true;
    try { grades = gradeCounts((await this.page('/grade/report/grader/index.php?id=' + courseId)).doc); } catch (e) { if (e.code !== 'HTTP') throw e; gradesRead = false; }
    progress('Reading the teacher names');
    let teachers = [];
    try { teachers = teacherNames((await this.page('/user/index.php?id=' + courseId + '&perpage=50&roleid=3')).doc); } catch (e) { if (e.code !== 'HTTP') throw e; }
    const title = courseTitle((doc.querySelector('title') || {}).textContent, (doc.querySelector('.page-header-headings h1, #page-header h1') || {}).textContent);
    if (!sections.length) sections = [...new Set(items.map((x) => x.sectionNumber))].filter((x) => x != null).sort((a, b) => a - b).map((x) => ({ number: x, title: '' }));
    return { courseId, title, sections, items, labels, grades, gradesRead, assignInfo, teachers, skipped };
  }
}

function cmsFromPage(doc) {
  return [...doc.querySelectorAll('li.activity')].map((li) => {
    const module = ([...li.classList].find((c) => c.startsWith('modtype_')) || '').replace('modtype_', '');
    let name = '';
    const el = li.querySelector('.instancename');
    if (el) { const copy = el.cloneNode(true); copy.querySelectorAll('.accesshide').forEach((x) => x.remove()); name = clean(copy.textContent); }
    const sec = li.closest('li.section');
    const n = sec ? parseInt(sec.getAttribute('data-number') || sec.getAttribute('data-sectionnumber') || (sec.id || '').replace('section-', ''), 10) : NaN;
    return { id: (li.id || '').replace('module-', ''), module, name, visible: !(li.classList.contains('hiddenactivity') || /hidden from students/i.test(li.textContent)), sectionNumber: isNaN(n) ? null : n };
  }).filter((c) => c.module && (c.name || c.module === 'label'));
}

function folderFiles(doc, cm, base) {
  const seen = new Set(), out = [];
  // A folder shown on the course page has no page of its own: Slate answers with the whole course page, where every folder is open.
  const own = doc.getElementById('module-' + cm.id) || doc;
  own.querySelectorAll('.fp-filename-icon a[href*="pluginfile.php"], a[href*="/mod_folder/content/"]').forEach((a) => {
    const href = a.getAttribute('href').split('?')[0];
    if (seen.has(href)) return;
    seen.add(href);
    const sub = plain((href.split('/mod_folder/content/')[1] || '').split('/').slice(1, -1).join('/'));
    out.push({ id: '', name: plain(href.split('/').pop()), module: 'file', hidden: base.hidden, sectionNumber: base.sectionNumber, parent: sub ? cm.name + ' / ' + sub : cm.name, url: href, folderId: base.id });
  });
  return out;
}

function assignSummary(doc) {
  const t = {};
  doc.querySelectorAll('table tr').forEach((tr) => {
    const c = tr.querySelectorAll('th, td');
    if (c.length >= 2) t[c[0].textContent.trim().toLowerCase()] = c[1].textContent.trim();
  });
  const num = (k) => { const v = Object.keys(t).find((x) => x.startsWith(k)); return v ? parseInt(t[v], 10) || 0 : null; };
  // "Opened: Monday, 14 September 2026, 12:00 AM" and "Due: ..."
  const box = doc.querySelector('[data-region="activity-dates"], .activity-dates'), when = (w) => { const m = clean(box ? box.textContent : '').match(new RegExp('\\b' + w + '\\s*:?\\s*(?:[a-z]+,\\s*)?(\\d{1,2})\\s+([a-z]{3})[a-z]*\\s+(20\\d\\d)', 'i')); if (!m) return ''; const k = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(m[2].toLowerCase()) + 1; return k ? m[3] + '-' + String(k).padStart(2, '0') + '-' + m[1].padStart(2, '0') : ''; };
  return { opened: when('Open(?:ed|s)'), due: when('Due'), participants: num('participants'), submitted: num('submitted'), needsGrading: num('needs grading'),
    files: [...new Set([...doc.querySelectorAll('a[href*="introattachment"], #intro a[href*="pluginfile.php"]')].map((a) => a.getAttribute('href').split('?')[0]))] };
}

// While Edit mode is on, Slate shows the marks in boxes to type in, and the cell may hold other words beside them.
function markIn(td) {
  const shown = td.querySelector('.gradevalue'), box = td.querySelector('input:not([type="hidden"]):not([type="checkbox"])[name^="grade"]'), list = td.querySelector('select[name^="grade"]');
  if (shown) return shown.textContent.trim();
  if (box) return (box.getAttribute('value') || '').trim();
  if (list) { const o = list.querySelector('option[selected]'); return o && +o.value > 0 ? o.value : ''; }
  return td.textContent.trim();
}
function gradeCounts(doc) {
  const col = {}, out = {};
  doc.querySelectorAll('th[data-itemid]').forEach((th) => {
    const a = th.querySelector('a.gradeitemheader[href*="/mod/"]');
    const m = a && a.getAttribute('href').match(/[?&]id=(\d+)/);
    if (m) col[th.dataset.itemid] = m[1];
  });
  const rows = [...doc.querySelectorAll('tr.userrow')];
  Object.values(col).forEach((cm) => { out[cm] = { graded: 0, students: rows.length }; });
  rows.forEach((tr) => tr.querySelectorAll('td[data-itemid]').forEach((td) => {
    const cm = col[td.dataset.itemid], v = markIn(td);
    if (cm && v && v !== '-' && /\d/.test(v)) out[cm].graded++;
  }));
  return out;
}

function teacherNames(doc) {
  const heads = [...doc.querySelectorAll('table#participants thead th')].map((h) => clean(h.textContent).toLowerCase());
  const i = heads.findIndex((h) => /^roles?\b/.test(h));
  if (i < 0) return [];
  return [...doc.querySelectorAll('table#participants tbody tr')].filter((tr) => !tr.classList.contains('emptyrow') && /teacher/i.test((tr.children[i] || {}).textContent || ''))
    .map((tr) => {
      const a = tr.querySelector('th a, td a, th');
      if (!a) return '';
      const copy = a.cloneNode(true);
      copy.querySelectorAll('.userinitials, .accesshide, .sr-only, .visually-hidden').forEach((x) => x.remove());
      return clean(copy.textContent);
    }).filter(Boolean);
}

// Announcement text: text blocks, descriptions and section summaries. Lines are kept apart.
function textOf(el) {
  if (!el) return '';
  const copy = el.cloneNode(true);
  copy.querySelectorAll('script, style').forEach((x) => x.remove());
  copy.querySelectorAll('br, p, div, li, ul, ol, tr, td, th, table, h1, h2, h3, h4, h5, h6, section, dt, dd, hr').forEach((x) => { x.before(' '); x.after(' '); });
  return clean(copy.textContent);
}
function labelsOf(doc) {
  const blocks = [...doc.querySelectorAll('li.activity')].map((li) => textOf(li.querySelector('.activity-altcontent, .activity-description')));
  const summaries = [...doc.querySelectorAll('.summarytext, .section-summary, [data-for="sectioninfo"]')].map(textOf);
  return [...new Set(blocks.concat(summaries))].filter((t) => t && !/^download folder/i.test(t));
}
