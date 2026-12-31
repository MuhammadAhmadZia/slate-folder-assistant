// Saves on Slate, only after the teacher presses Save, Rename or Undo.
// Possible and nothing else: rename an item, put files in a folder, rename or take back a file, hide an item, add a folder, file, assignment or text.
import { SLATE } from './config.js';
import { SlateError } from './reader.js';

// ---- these run inside the Slate tab
function inTabPut(id, piece, first) {
  const all = globalThis.__slateOut = globalThis.__slateOut || {};
  if (first) all[id] = [];
  const s = atob(piece), b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  all[id].push(b);
  return true;
}
async function inTabList(courseId, sesskey) {
  const r = await fetch('/lib/ajax/service.php?sesskey=' + encodeURIComponent(sesskey) + '&info=core_courseformat_get_state', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ index: 0, methodname: 'core_courseformat_get_state', args: { courseid: courseId } }]) });
  try { return { json: await r.json() }; } catch (e) { return { json: null }; }
}
async function inTabRename(cmid, name, sesskey) {
  const r = await fetch('/lib/ajax/service.php?sesskey=' + encodeURIComponent(sesskey) + '&info=core_update_inplace_editable', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ index: 0, methodname: 'core_update_inplace_editable', args: { component: 'core_course', itemtype: 'activityname', itemid: String(cmid), value: name } }]) });
  let j = null;
  try { j = await r.json(); } catch (e) { return { error: 'Slate did not accept the new name.', check: r.headers.get('cf-mitigated') === 'challenge' }; }
  const a = Array.isArray(j) ? j[0] : j;
  if (!a || a.error) return { error: (a && a.exception && a.exception.message) || (a && typeof a.error === 'string' && a.error) || 'Slate did not accept the new name.' };
  return { ok: true };
}
// Opens Slate's own form, changes only what is asked, and saves it the way the "Save and return to course" button does.
async function inTabForm(job) {
  const bad = (error, more) => Object.assign({ error }, more);
  const u = new URL(location.origin + '/course/modedit.php');
  if (job.update) u.searchParams.set('update', job.update);
  else for (const [k, v] of Object.entries({ add: job.add, type: '', course: job.course, section: job.section, return: 0, sr: 0 })) u.searchParams.set(k, v);
  const r = await fetch(u.href, { credentials: 'same-origin' }), html = await r.text();
  if (r.headers.get('cf-mitigated') === 'challenge') return bad('', { check: true });
  if (/\/login\//.test(new URL(r.url).pathname)) return bad('', { login: true });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const form = [...doc.querySelectorAll('form')].find((f) => /modedit\.php/.test(f.getAttribute('action') || '') && (f.querySelector('[name="name"]') || f.querySelector('[name="modulename"]')));
  if (!form) return bad('Slate did not open its edit form. You may not have the right to change this course.');
  const goal = new URL(form.getAttribute('action'), location.origin + '/course/');
  if (goal.origin !== location.origin || goal.pathname !== '/course/modedit.php') return bad('Slate\'s form points to another address, so nothing was saved.');
  const field = (n) => form.querySelector('[name="' + n + '"]');
  const sesskey = (field('sesskey') || {}).value;
  if (!sesskey) return bad('Slate did not give a session key.');
  const put = (n, v) => {
    const e = [...form.querySelectorAll('[name="' + n + '"]')].find((x) => x.type !== 'hidden') || field(n);
    if (!e) return false;
    if (e.type === 'checkbox') { e.checked = !!v; return true; }
    e.value = String(v);
    return e.value === String(v);
  };
  for (const [n, v] of Object.entries(job.set || {})) if (!put(n, v)) return bad('Slate\'s form has no place for "' + n + '", so nothing was saved.');
  for (const [n, v] of Object.entries(job.maybe || {})) put(n, v);

  const undo = [];
  if (job.area) {
    const draft = field(job.area);
    if (!draft || !/^\d+$/.test(draft.value)) return bad('Slate\'s form has no file area, so nothing was saved.');
    const itemid = draft.value;
    // settings of the file box, written in the page
    let box = {};
    for (const m of html.matchAll(/M\.form_filemanager\.init\(\s*Y\s*,\s*\{/g)) {
      let i = m.index + m[0].length - 1, depth = 0, str = false;
      const from = i;
      for (; i < html.length; i++) {
        const c = html[i];
        if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
        if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && !--depth) break;
      }
      try { const o = JSON.parse(html.slice(from, i + 1)); if (String(o.itemid) === itemid) { box = o; break; } } catch (e) { /* not this one */ }
    }
    const repos = Object.values((box.filepicker || {}).repositories || {}), repo = repos.find((x) => x.type === 'upload');
    const ctx = (box.context || {}).id || (box.filepicker && box.filepicker.context && box.filepicker.context.id) || (html.match(/"contextid":(\d+)/) || [])[1] || '';
    const client = box.client_id || Math.random().toString(16).slice(2, 15);
    const max = +(box.maxbytes || 0);
    const ask = async (path, data) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(data)) if (Array.isArray(v)) f.append(k, v[0], v[1]); else f.append(k, v);
      const a = await fetch(path, { method: 'POST', body: f, credentials: 'same-origin' });
      if (a.headers.get('cf-mitigated') === 'challenge') return { check: true };
      const t = await a.text();
      try { return { json: JSON.parse(t) }; } catch (e) { return { json: null, status: a.status }; }
    };
    const draftJob = (action, more) => ask('/repository/draftfiles_ajax.php?action=' + action, Object.assign({ sesskey, client_id: client, filepath: '/', itemid }, more));
    const listing = await draftJob('list', {});
    if (listing.check) return bad('', { check: true });
    if (!listing.json || !Array.isArray(listing.json.list)) return bad('Slate did not show the files of this folder, so nothing was saved.');
    const names = new Set(listing.json.list.filter((x) => x.type !== 'folder').map((x) => x.fullname || x.filename));
    for (const f of job.files || []) {
      if (f.remove) {
        if (!names.has(f.remove)) return bad('"' + f.remove + '" is not in this folder any more. Please check the course again.');
        const a = await draftJob('delete', { filename: f.remove });
        if (a.check) return bad('', { check: true });
        if (!a.json) return bad('Slate could not take out "' + f.remove + '". Nothing was saved.');
        names.delete(f.remove);
      } else if (f.rename) {
        if (!names.has(f.rename)) return bad('"' + f.rename + '" is not in this folder any more. Please check the course again.');
        if (names.has(f.to)) return bad('This folder already has a file named "' + f.to + '".');
        const old = listing.json.list.find((x) => (x.fullname || x.filename) === f.rename) || {};
        const a = await draftJob('updatefile', { filename: f.rename, newfilename: f.to, newfilepath: '/', newlicense: old.license || 'unknown', newauthor: old.author || '' });
        if (a.check) return bad('', { check: true });
        if (!a.json || a.json.error) return bad((a.json && a.json.error) || 'Slate could not rename "' + f.rename + '". Nothing was saved.');
        names.delete(f.rename); names.add(f.to);
      } else {
        const parts = (globalThis.__slateOut || {})[f.id];
        if (!parts) return bad('The file was lost on the way. Please drop it again.');
        const blob = new Blob(parts, { type: f.type || 'application/octet-stream' });
        delete globalThis.__slateOut[f.id];
        if (max > 0 && blob.size > max) return bad('This file is larger than Slate allows here (' + Math.floor(max / 1048576) + ' MB).');
        if (names.has(f.name)) return bad('This folder already has a file named "' + f.name + '". Change the name, or choose to replace the old file.');
        const a = await ask('/repository/repository_ajax.php?action=upload', { repo_upload_file: [blob, f.name], title: f.name, sesskey, repo_id: repo ? repo.id : 5, itemid, savepath: '/', ctx_id: ctx, client_id: client, env: 'filemanager', author: box.author || '', license: box.defaultlicense || 'unknown', maxbytes: box.maxbytes || -1, areamaxbytes: box.areamaxbytes || -1, 'accepted_types[]': '*' });
        if (a.check) return bad('', { check: true });
        if (!a.json || a.json.error) return bad((a.json && a.json.error) || 'Slate did not accept the file (error ' + a.status + ').');
        if (a.json.event) return bad('This folder already has a file named "' + f.name + '".');
        names.add(f.name);
      }
    }
  }
  const data = new FormData(form);
  for (const k of [...data.keys()]) if (/^(cancel|submitbutton2?|unlockcompletion)$/.test(k)) data.delete(k);
  data.append('submitbutton2', 'Save and return to course');
  const s = await fetch(goal.href, { method: 'POST', body: data, credentials: 'same-origin' });
  if (s.headers.get('cf-mitigated') === 'challenge') return bad('', { check: true });
  const back = await s.text();
  if (/\/login\//.test(new URL(s.url).pathname)) return bad('', { login: true });
  if (!s.ok || /\/course\/modedit\.php/.test(new URL(s.url).pathname)) {
    const d = new DOMParser().parseFromString(back, 'text/html');
    const why = [...d.querySelectorAll('.invalid-feedback, .form-control-feedback, .errormessage, .alert-danger')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return bad(why.length ? 'Slate did not save it: ' + [...new Set(why)].slice(0, 3).join(' ') : 'Slate did not save it.');
  }
  return { ok: true };
}

const STEP = 3 * 1024 * 1024;
const base64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); };

export class Writer {
  constructor(tabId, courseId) { this.tabId = tabId; this.courseId = courseId; }
  async run(func, args) {
    let r;
    try { r = await chrome.scripting.executeScript({ target: { tabId: this.tabId }, func, args }); } catch (e) { throw new SlateError('TAB', 'The Slate tab was closed or moved to another page.'); }
    const x = r && r[0] && r[0].result;
    if (x == null) throw new SlateError('TAB', 'The Slate tab was reloaded, or the connection dropped. Check the course again to see whether it was saved.');
    if (x.check) throw new SlateError('CHECK');
    if (x.login) throw new SlateError('LOGIN');
    if (x.error !== undefined) throw new SlateError('SAVE', x.error);
    return x;
  }
  // the tab must still show this course
  async sure() {
    const r = await chrome.scripting.executeScript({ target: { tabId: this.tabId }, func: () => ({ origin: location.origin, course: new URL(location.href).searchParams.get('id'), body: document.body.className, key: (document.documentElement.innerHTML.match(/"sesskey":"([A-Za-z0-9]+)"/) || [])[1] || '' }) }).catch(() => null);
    const x = r && r[0].result;
    if (!x || x.origin !== SLATE) throw new SlateError('TAB', 'The Slate tab was closed or moved to another page.');
    if (!new RegExp('(^|\\s)course-' + this.courseId + '(\\s|$)').test(x.body)) throw new SlateError('SAVE', 'The Slate tab shows another course now. Open the right course, then try again.');
    if (!x.key) throw new SlateError('LOGIN');
    return x.key;
  }
  // after a new item was made: its number on Slate
  async newest(name, known) {
    const key = await this.sure();
    const { json } = await this.run(inTabList, [this.courseId, key]);
    if (!json || !json[0] || json[0].error) return null;
    const st = JSON.parse(json[0].data), plain = (t) => { const e = document.createElement('textarea'); e.innerHTML = t; return e.value; }, sec = Object.fromEntries(st.section.map((x) => [x.id, x]));
    const cm = st.cm.filter((x) => !known.has(String(x.id)) && plain(x.name) === name).pop();
    return cm ? { id: String(cm.id), name: cm.name, module: cm.module, hidden: !cm.visible, sectionNumber: cm.sectionnumber != null ? +cm.sectionnumber : +(sec[cm.sectionid] || {}).number, parent: '', url: '' } : null;
  }
  async rename(cmid, name) { return this.run(inTabRename, [cmid, name, await this.sure()]); }
  async send(data) {
    const id = Math.random().toString(36).slice(2);
    for (let i = 0; i === 0 || i < data.length; i += STEP) await this.run(inTabPut, [id, base64(data.subarray(i, i + STEP)), i === 0]);
    return id;
  }
  // files: [{name, data} | {remove} | {rename, to}]
  async form(job) {
    await this.sure();
    const files = [];
    for (const f of job.files || []) files.push(f.data ? { id: await this.send(f.data), name: f.name, type: f.type } : f);
    return this.run(inTabForm, [Object.assign({}, job, { course: this.courseId, files })]);
  }
}
