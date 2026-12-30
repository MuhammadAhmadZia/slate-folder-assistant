// "Add a file": drop a file, see where it goes and what it will be called, then press Save.
import { SlateError } from './reader.js';
import { Writer } from './writer.js';
import { evaluate } from './engine.js';
import { checkFiles, peek } from './checker.js';
import { places, placeForRow, guess, placeFromFacts, target, officialName, safeFile, belongs } from './placer.js';
import { newName, dateIn, ROLES, fieldLabel } from './nomen.js';
import { extension } from './names.js';
import { state, harm, together } from './safe.js';
import { fingerprint, record } from './records.js';
import { readFacts, readWithAi, audit, weekOf, showDate, daysOf } from './facts.js';
import { getKey } from './ai.js';

const h = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.flat().filter((k) => k != null && k !== '')); return e; };
const plain = (s) => { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; };
const extOf = (n) => (n.match(/\.[a-z0-9]{1,5}$/i) || [''])[0].toLowerCase();
let S = null, cards = [], cardsOf = 0, count = 0, explain = (e) => e.message;

export function startAdding(shown, tabId, problemText) {
  if (S && S.course === shown.course && S.tabId === tabId) return;
  const same = cardsOf === shown.course.courseId;
  cardsOf = shown.course.courseId;
  S = Object.assign({}, shown, { tabId }); explain = problemText;
  if (!same) cards = [];
  for (const c of cards) if (c.state !== 'ready') { c.rowKey = ''; c.was = null; }   // after a new check, finished files leave their item
  S.places = places(S.rules, S.course, S.kinds);
  S.course.items.forEach((x) => { x.shownName = plain(x.name); });
  paint();
}
export function stopAdding() { S = null; document.getElementById('add').replaceChildren(); }
export const busyAdding = () => cards.some((c) => c.state === 'saving' || c.state === 'undoing');
export const canAdd = (row) => !!placeForRow(row.key);
export const uploaded = (key) => cards.some((c) => c.rowKey === key && c.state !== 'bad');

export const dropOn = (row, files) => take(files, { key: row.key, place: placeForRow(row.key) });
const input = h('input', { type: 'file', multiple: true, hidden: true });
let wanted = null;
input.onchange = () => { const list = [...input.files]; input.value = ''; take(list, wanted); wanted = null; };
// "Upload now" beside an item: the file is checked, and goes to Slate by itself when nothing is wrong or unclear.
export function choose(row) { wanted = row ? { key: row.key, place: placeForRow(row.key) } : null; input.multiple = !row || /_g$|^LEC$/.test(row.key); input.click(); }

const find = (id) => S.places.find((p) => p.id === id);

const ROLE = [[/best/i, 'best'], [/worst/i, 'worst'], [/average|\bavg\b/i, 'average']];
export async function take(files, from) {
  const want = from ? from.place : '';
  for (const file of files) {
    if (!S) return;
    const c = { id: ++count, file, ext: extOf(file.name), state: 'reading', place: '', from: '', x: {}, replace: '', note: '', problems: [], rowKey: from ? from.key : '', auto: !!from };
    cards.push(c); paint();
    { const el = document.querySelector('[data-card="' + c.id + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }
    try {
      if (!c.ext) throw new Error('This file has no type in its name (such as .pdf or .docx).');
      if (file.size > S.rules.settings.largest_file_mb * 1048576) throw new Error('This file is too large.');
      if (!file.size) throw new Error('This file is empty.');
      c.data = new Uint8Array(await file.arrayBuffer());
      c.seen = await peek(file.name, c.data.slice()).catch(() => ({ text: '', error: 'x' }));
      c.want = want; c.byName = guess(S.rules, S.course, S.kinds, file.name, '');
      c.facts = readFacts(c.seen);
      // MahwarGPT reads it too, but not students' papers, and not an exam that is still to come
      const key = await getKey(), student = [c.byName.id, want].some((x) => /(best|average|worst|samples|marks|\dg|MIDg|FINg|L_result)$|^(XLS|OUT)$/.test(x)) || (c.seen.text.match(/\b7\d{7}\b/g) || []).length > 7, coming = ['final', 'mid', 'quiz'].includes(c.facts.exam) && c.facts.date > today();
      c.ai = !key ? 'nokey' : !c.seen.text ? 'notext' : student ? 'student' : coming ? 'coming' : 'yes';
      if (c.ai === 'yes') await useAi(c);
      settle(c);
    } catch (e) { c.state = 'bad'; c.note = e.message; }
    paint();
  }
}

const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };
async function useAi(c) {
  c.state = 'asking'; paint();
  try { c.facts = await readWithAi(c.seen, readFacts(c.seen), S.course); c.ai = 'done'; } catch (e) { c.ai = 'failed'; c.aiNote = e.message; }
}
// all that is known about the file now decides the place, the dates and the name
function settle(c) {
  const f = c.facts, want = c.want; let inside = placeFromFacts(S.rules, S.course, S.kinds, f, c.byName.id || (want.match(/^[QA]\d/) || [''])[0]);
  // a theory file may mention the lab (and the other way round): only a title or MahwarGPT decides that it is for the other part
  const twin = (x) => ({ T_f: 'L_g', L_g: 'T_f', L_f: '' }[x] ?? (x[0] === 'T' ? 'L' : 'T') + x.slice(1));
  if (/^[TL]_[a-j]$/.test(want) && inside && inside === twin(want) && (!f.part || f.part === (want[0] === 'L' ? 'lab' : 'theory')) && /\blab\b/i.test(c.file.name + ' ' + c.seen.text.slice(0, 120)) === (want[0] === 'L')) inside = want;
  for (const k of ['date', 'time', 'minutes', 'given', 'due', 'marks']) if (f[k]) c.x[k] = f[k];
  if (f.dueTime) c.x.dueTime = f.dueTime;
  c.x.week = f.week || c.byName.week || weekOf(S.course, S.rules, f.date) || ''; c.x.no = f.n || '';
  if (!c.x.given && f.date && f.exam === 'assignment') c.x.given = f.date;
  let id = want && find(want) ? want : inside && find(inside) ? inside : c.byName.id;
  // "3 checked samples" was pressed: best, average or worst comes from the name
  if (/^(A\d|Q\d|MID|FIN)g$/.test(want)) { const hit = ROLE.filter(([re]) => re.test(c.file.name)); id = want.slice(0, -1) + (hit.length === 1 ? hit[0][1] : 'samples'); }
  c.sure = !!want && inside === want;
  c.from = want ? '' : id && id === inside ? (f.ai && f.by.type === 'MahwarGPT' ? 'MahwarGPT' : 'the words inside it') : id ? 'its name' : '';
  c.differs = !want && inside && find(inside) && c.byName.id && find(c.byName.id) && c.byName.id !== inside ? find(c.byName.id).label : '';
  if (want && inside && find(inside) && find(want) && inside !== want && (f.quote.type || f.quote.exam)) c.differs = '!' + find(inside).label;
  c.state = 'ready';
  setPlace(c, find(id) ? id : '');
}

function setPlace(c, id) {
  c.place = id; c.problems = []; c.note = ''; c.replace = ''; c.touched = false;
  const p = find(id);
  if (!p) return;
  if (p.type === 'file') {
    c.t = target(S.rules, S.course, p, c.x, S.list);
    c.section = c.t.make ? c.t.make.section : null;
    // the file that is wrong now is offered for replacing, never taken out silently
    const row = S.parts[p.kind].result.items[p.key];
    c.old = c.t.folder && !/^(best|average|worst|samples)$/.test(p.role || '') && row && row.v !== 'No' ? c.t.files.filter((f) => (row.files || []).some((y) => y.name === f.name)).map((f) => f.name) : [];
    if (row && row.v === 'Invalid' && c.old.length === 1) c.replace = c.old[0];
  } else if (p.type === 'item') { c.section = itemWeek(p); c.hidden = true; } else if (p.type === 'assign') { c.section = weekOf(S.course, S.rules, c.x.given); c.hidden = false; } else { c.section = c.x.week || null; c.hidden = false; }
  // an exam folder that students can see is hidden together with the new file, unless the teacher unticks it
  c.hideToo = !!(p.type === 'file' && c.t.folder && !c.t.folder.hidden && ['mid', 'final'].includes(p.set));
  rename(c); judge(c);
}
// results go beside the other results, a lab solution beside its task, the OBE report at the top
function itemWeek(p) {
  if (/_obe$/.test(p.key)) return 0;
  const near = p.lab && /_s$/.test(p.key) ? S.parts.lab.result.items[p.key.replace('_s', '_q')].files : p.kind === 'lab' ? [] : ['SAP', 'XLS', 'OUT', 'FIN_p'].flatMap((k) => S.parts.theory.result.items[k].files || []);
  const it = S.course.items.find((x) => x.sectionNumber && near.some((f) => f.name === x.name));
  return it ? it.sectionNumber : p.lab ? null : weekOf(S.course, S.rules, today());
}
const rename = (c) => { const o = official(c); c.missing = o.missing; if (!c.touched) c.name = o.name; };
const official = (c) => { const p = find(c.place), o = officialName(S.rules, S.course, p, p.type === 'file' && p.set === 'quiz' ? Object.assign({}, c.x) : c.x, S.list); return { name: p.type === 'file' ? safeFile(o.name) : o.name, missing: o.missing }; };
const fileName = (c) => { const p = find(c.place); return safeFile(p.type === 'file' ? c.name : p.type === 'assign' ? newName(S.rules, S.list, S.course.title, p.lab ? 'F_lab_paper' : 'F_assignment_paper', { no: p.n || c.x.no }, true).name : c.name) + c.ext; };

// The same check as "Check this course", for this one file as if it were already on Slate.
async function judge(c) {
  const p = find(c.place), turn = c.turn = (c.turn || 0) + 1;
  if (!p || p.type !== 'file') { c.problems = []; paint(); autoSave(); return; }
  c.checking = true; paint();
  let problems = [];
  try {
    const url = 'local:' + c.id + '/' + encodeURIComponent(fileName(c)), parent = c.t.folder ? c.t.folder.name : c.t.make.name;
    const course = Object.assign({}, S.course, { items: S.course.items.filter((x) => !(c.replace && x.name === c.replace && c.t.folder && x.parent === c.t.folder.name)) });
    if (c.t.make) course.items.push({ id: 'new', name: parent, module: 'folder', hidden: c.t.make.hidden, sectionNumber: c.section, parent: '', url: '' });
    course.items.push({ id: '', name: fileName(c), module: 'file', hidden: true, sectionNumber: c.t.folder ? c.t.folder.sectionNumber : c.section, parent, url });
    const list = S.parts[p.kind].list, r = evaluate(course, p.kind, course.teachers, S.rules, { separateLab: S.kinds.length === 1 && S.kinds[0] === 'lab', list: S.list, kinds: S.kinds });
    for (const it of list) { r.items[it.key].key = it.key; r.items[it.key].label = it.label; }
    const checks = Object.assign({}, r.checks, { missing: [] });
    for (const g of ['material', 'samples', 'papers']) checks[g] = Object.fromEntries(Object.entries(checks[g] || {}).filter(([k]) => k === p.key).map(([k, v]) => [k, Array.isArray(v) ? v.filter((f) => f.url === url) : v]));
    c.aiBad = false;
    const [out] = await checkFiles({ ai: c.ai === 'done', told: ([, no]) => { c.aiBad = no > 0; }, jobs: [{ row: 'local', kind: p.kind, title: course.title, section: S.section(course.title), teacher: course.teachers[0] || '', items: r.items, checks }], rules: S.rules, progress: () => {},
      pool: async (a, f) => { for (const u of a) await f(u); }, fetchFile: async (u) => (u === url ? { name: fileName(c), data: c.data.slice() } : { error: 'not needed', size: 0 }) });
    const it = out.items[p.key];
    if (it.v === 'Invalid' && !/sample|student/i.test(it.note || '')) problems = it.why || [it.note];
    else if (it.v === 'No' && !p.role) problems = ['With this name the check will not recognise the file. Please keep the suggested name.'];
  } catch (e) { console.error(e); }
  if (c.turn !== turn) return;
  c.problems = problems; c.checking = false; paint(); autoSave();
}

// Why a file from "Upload now" still waits for the teacher. Empty: it can go to Slate by itself.
function waits(c) {
  const p = find(c.place);
  if (!p) return ' ';
  if (ready(c)) return ' ';
  if (c.problems.length || c.differs) return 'Something does not fit, so it was not uploaded.';
  const list = audit(c.facts, S.course, S.rules, p, c.x, c.seen);
  if (list.some((a) => a.state === 'bad')) return 'Something does not fit, so it was not uploaded.';
  if (p.type === 'assign') return 'Students will get this as an assignment. Look at the dates and marks, then press Save.';
  if (c.ai !== 'done' || c.aiBad) return 'MahwarGPT did not check this file, so please look at it yourself, then press Save.';
  if (!c.sure) return 'MahwarGPT could not confirm that this is “' + p.label + '”. If it is, press Save.';
  if (c.old && c.old.length) return 'A file for this is already there. Choose what to do with it, then press Save.';
  if (list.some((a) => a.state === 'ask')) return 'Please look at the lines marked “?”, then press Save.';
  if (S.outOfDate && c.t && c.t.make) return ' ';
  return '';
}
let running = false;
async function autoSave() {
  if (running) return;
  running = true;
  for (let c; S && !busyAdding() && (c = cards.find((x) => x.auto && x.state === 'ready' && !x.checking));) { c.auto = false; c.stop = waits(c); if (!c.stop) await save(c); else { paint(); const el = document.querySelector('[data-card="' + c.id + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); } }
  running = false;
}
// The item is completed as soon as its file is on Slate. The next check looks at it again.
function tick(c) {
  const p = find(c.place), items = S.parts[p.kind].result.items, key = p.id === 'LABTASK' && c.rowKey ? c.rowKey : p.key;
  if (c.forced) { S.ticked(key); return; }   // saved although something did not fit: it stays "not completed"
  const now = evaluate(S.course, p.kind, S.course.teachers, S.rules, { separateLab: S.kinds.length === 1 && S.kinds[0] === 'lab', list: S.list, kinds: S.kinds }).items[key];
  if (now && now.v === 'Yes' && items[key].v !== 'Yes') { c.was = [items, key, items[key]]; items[key] = Object.assign({}, now, { key, note: 'uploaded now' }); }
  S.ticked(key);
}

function ready(c) {
  const p = find(c.place);
  if (!p) return 'Choose what this file is.';
  if (!c.name.trim()) return 'Write a name.';
  if (p.lab && (p.type === 'assign' || /_s$/.test(p.key)) && !(+c.x.no > 0)) return 'Write the number of the task.';
  if (p.type === 'assign') {
    if (!c.x.given || !c.x.due) return 'Write the date it was given and the last date.';
    if (c.x.due < c.x.given) return 'The last date is before the date it was given.';
    if (!/^\d{1,3}$/.test(String(c.x.marks)) || !+c.x.marks) return 'Write the total marks.';
  }
  if (c.section == null && !(c.t && c.t.folder)) return 'Choose the week.';
  const gaps = [...new Set([...(c.t && c.t.make ? c.t.make.missing || [] : []), ...(c.touched ? [] : c.missing || [])])].filter((k) => fieldLabel[k]);
  if (gaps.length) return 'Write this for the name: ' + gaps.map((k) => fieldLabel[k].toLowerCase()).join(', ') + '.';
  if (/\u2026/.test(c.name)) return 'The name is not complete.';
  return '';
}

async function save(c) {
  if (ready(c) || c.state === 'saving' || busyAdding()) return;
  const p = find(c.place), w = new Writer(S.tabId, S.course.courseId), hiddenOf = (x) => ({ visible: x ? 0 : 1 });
  c.state = 'saving'; c.note = ''; paint();
  try {
    const name = fileName(c), up = { name, data: c.data, type: c.file.type };
    if (p.type === 'file' && c.t.folder) {
      let old = null;
      if (c.replace) {   // kept in memory, so that Undo can bring it back
        const it = c.t.files.find((f) => f.name === c.replace);
        const got = await S.reader.file(it.url, 60 * 1048576);
        if (!got.data) throw new SlateError('SAVE', 'The old file could not be read, so it was not replaced.');
        old = { name: c.replace, data: got.data };
      }
      c.gone = null;
      const top = c.t.folder, hide = c.hideToo && !top.hidden;
      await w.form({ update: top.id, area: 'files', files: [...(old ? [{ remove: old.name }] : []), up], set: hide ? { visible: 0 } : {} });
      if (hide) markHidden(top, true);
      c.link = '/mod/folder/view.php?id=' + c.t.folder.id;
      const folder = c.t.folder.id;
      c.undo = () => w.form({ update: folder, area: 'files', files: [{ remove: name }, ...(old ? [old] : [])], set: hide ? { visible: 1 } : {} }).then(() => { if (hide) markHidden(top, false); });
    } else if (p.type === 'file') {
      await w.form({ add: 'folder', section: c.section, area: 'files', files: [up], set: { name: c.t.make.name, ...hiddenOf(c.t.make.hidden) } });
    } else if (p.type === 'lecture' || p.type === 'item') {
      await w.form({ add: 'resource', section: c.section, area: 'files', files: [up], set: { name: c.name.trim(), ...hiddenOf(c.hidden) } });
    } else {
      const at = (k, d, t) => { const [y, m, dd] = d.split('-').map(Number), [hh, mm] = t.split(':').map(Number); return { [k + '[enabled]']: true, [k + '[day]']: dd, [k + '[month]']: m, [k + '[year]']: y, [k + '[hour]']: hh, [k + '[minute]']: mm }; };
      await w.form({ add: 'assign', section: c.section, area: 'introattachments', files: [up],
        set: { name: c.name.trim(), ...at('allowsubmissionsfromdate', c.x.given, '00:00'), ...at('duedate', c.x.due, c.x.dueTime || '23:59'), 'grade[modgrade_type]': 'point', 'grade[modgrade_point]': +c.x.marks, ...hiddenOf(c.hidden) }, maybe: { 'gradingduedate[enabled]': false } });
    }
    c.state = 'saved'; c.savedAs = p.type === 'file' ? name : c.name.trim();
    c.where = c.t && p.type === 'file' ? (c.t.folder ? plain(c.t.folder.name) : c.t.make.name + ', ' + weekName(c.section)) : weekName(c.section);
    if (!c.link) {
      const known = new Set(S.course.items.map((i) => i.id).filter(Boolean)), made = await w.newest(p.type === 'file' ? c.t.make.name : c.name.trim(), known).catch(() => null);
      if (made) { S.course.items.push(made); if (p.type === 'file') S.course.items.push({ id: '', name, module: 'file', hidden: made.hidden, sectionNumber: made.sectionNumber, parent: made.name, url: '' }); } else S.outOfDate = true;
    } else {
      if (c.replace) { const i = S.course.items.findIndex((y) => y.name === c.replace && y.parent === c.t.folder.name); if (i >= 0) c.gone = S.course.items.splice(i, 1)[0]; }
      S.course.items.push({ id: '', name, module: 'file', hidden: c.t.folder.hidden, sectionNumber: c.t.folder.sectionNumber, parent: c.t.folder.name, url: '' });
    }
    S.prints['upload/' + (p.type === 'file' ? name : up.name)] = await fingerprint(c.data).catch(() => '');
    const doubt = [...new Set([...(c.differs ? [c.differs[0] === '!' ? 'The words inside say it is: ' + c.differs.slice(1) + '.' : 'Its old name said: ' + c.differs + '.'] : []), ...audit(c.facts, S.course, S.rules, p, c.x, c.seen).filter((a) => a.state === 'bad').map((a) => a.text), ...c.problems])];
    if (doubt.length) { S.forced.push({ file: up.name, key: p.id === 'LABTASK' && c.rowKey ? c.rowKey : p.key, item: p.type === 'file' ? '' : c.name.trim(), why: doubt.slice(0, 4), at: today() }); await S.keepForced(); }
    c.forced = doubt.length > 0;
    c.data = null;
    tick(c); S.changed();
    record('upload', S, { upload: { item: p.key, name: up.name, sha: S.prints['upload/' + (p.type === 'file' ? name : up.name)], forced: c.forced, mahwar: c.ai === 'done' && !c.aiBad } });
    for (const o of cards) if (o !== c && o.state === 'ready' && o.place) { const keep = o.touched ? o.name : ''; setPlace(o, o.place); if (keep) { o.touched = true; o.name = keep; } }
  } catch (e) { c.state = 'ready'; c.note = e instanceof SlateError ? explain(e) : 'Something went wrong. Check the course again to see whether it was saved.'; if (!(e instanceof SlateError)) console.error(e); }
  paint();
}
async function undo(c) {
  if (busyAdding()) return;
  c.state = 'undoing'; c.note = ''; paint();
  try { await c.undo(); c.state = 'undone'; { const i = S.course.items.findIndex((x) => x.name === c.savedAs && x.module === 'file'); if (i >= 0) S.course.items.splice(i, 1); if (c.gone) S.course.items.push(c.gone); } S.forced = S.forced.filter((f) => f.file !== c.savedAs); await S.keepForced(); if (c.was) { c.was[0][c.was[1]] = c.was[2]; S.ticked(c.was[1]); } S.changed(); } catch (e) { c.state = 'saved'; c.note = explain(e); }
  paint();
}

const weekName = (n) => { const s = S.course.sections.find((x) => x.number === n); return (n ? 'Week ' + n : 'Top of the course') + (s && s.title && !new RegExp('^week ' + n + '$', 'i').test(s.title) ? ': ' + plain(s.title).slice(0, 40) : ''); };
const label = (text, el) => h('label', { className: 'f' }, h('span', { textContent: text }), el);

function card(c) {
  const box = h('li', { className: 'card' }), close = h('button', { className: 'x', textContent: '×', title: 'Remove from this list', onclick: () => { cards = cards.filter((y) => y !== c); paint(); } });
  close.setAttribute('aria-label', 'Remove ' + c.file.name + ' from this list');
  box.dataset.card = c.id;
  box.append(h('div', { className: 'head' }, h('strong', { textContent: c.file.name }), c.state === 'saving' ? '' : close));
  if (c.state === 'undoing') { box.append(h('p', { className: 'fix', textContent: 'Saving on Slate' })); return box; }
  if (c.state === 'asking') { box.append(h('p', { className: 'fix', textContent: 'MahwarGPT is reading the file' })); return box; }
  if (c.state === 'reading') { box.append(h('p', { className: 'fix', textContent: 'Reading the file' })); return box; }
  if (c.state === 'bad') { box.append(h('p', { className: 'why bad', textContent: c.note })); return box; }
  if (c.state === 'saved' || c.state === 'undone') {
    box.append(h('p', { className: 'why ' + (c.state !== 'saved' ? '' : c.forced ? 'warn' : 'good'), textContent: c.state === 'saved' ? (c.forced ? 'This file still needs correction. ' : '') + 'Saved on Slate as “' + c.savedAs + '” in ' + c.where + (c.t && c.t.folder && c.t.folder.hidden ? ', hidden from students.' : '.') : 'Undone. Slate is as it was before.' }));
    if (c.note) box.append(h('p', { className: 'why bad', textContent: c.note }));
    if (c.state === 'saved' && c.undo) box.append(h('button', { className: 'small', textContent: 'Undo', onclick: () => undo(c) }));
    return box;
  }
  if (c.auto || (c.rowKey && c.stop === '' && c.state === 'saving')) { box.append(h('p', { className: 'fix', textContent: c.state === 'saving' ? 'Everything fits. Saving on Slate' : 'Checking the file' })); return box; }
  const off = c.state === 'saving', p = find(c.place);
  if (c.stop && c.stop.trim() && !c.checking) box.append(h('p', { className: 'why warn stop', textContent: c.stop }));
  const sel = h('select', { disabled: off, onchange: () => { c.from = ''; setPlace(c, sel.value); paint(); } }, h('option', { value: '', textContent: 'Choose' }),
    [...new Set(S.places.map((x) => x.group))].map((g) => h('optgroup', { label: g }, S.places.filter((x) => x.group === g).map((x) => h('option', { value: x.id, textContent: x.label, selected: x.id === c.place })))));
  box.append(label('This file is', sel));
  const aiLine = { nokey: 'Read with fixed rules only. Add your MahwarGPT key at the top for better reading.', notext: '', student: 'Not sent to MahwarGPT, because it holds students\u2019 work or marks.', coming: 'Not sent to MahwarGPT, because this exam is still to come.', failed: 'MahwarGPT did not help: ' + (c.aiNote || '') }[c.ai];
  const again = () => { const b = h('button', { className: 'small', textContent: 'Read it with MahwarGPT', disabled: off, onclick: async () => { await useAi(c); settle(c); paint(); } }); return b; };
  if (!p) { box.append(h('p', { className: 'fix', textContent: 'I could not tell what this file is. Please choose.' })); if (aiLine) box.append(h('p', { className: 'fix', textContent: aiLine })); if (['coming', 'failed'].includes(c.ai)) box.append(again()); return box; }
  if (c.from) box.append(h('p', { className: 'fix', textContent: 'Recognised by ' + c.from + (c.facts.quote.type || c.facts.quote.exam ? ': \u201c' + (c.facts.quote.type || c.facts.quote.exam) + '\u201d' : '') + '.' }));
  if (c.differs) box.append(h('p', { className: 'why warn', textContent: c.differs[0] === '!' ? 'The words inside say it is: ' + c.differs.slice(1) + '.' : 'The file name says something else: ' + c.differs + '.' }));
  const list = audit(c.facts, S.course, S.rules, p, c.x, c.seen);
  if (list.length) box.append(h('ul', { className: 'audit' }, list.map((a) => { const li = h('li', { className: a.state }, h('span', { textContent: { ok: '\u2713', bad: '\u2717', ask: '?' }[a.state] }), a.text); li.firstChild.setAttribute('aria-label', { ok: 'Correct:', bad: 'Wrong:', ask: 'Not clear:' }[a.state]); return li; })));
  if (aiLine) box.append(h('p', { className: 'fix', textContent: aiLine }));
  if (['coming', 'failed'].includes(c.ai)) box.append(again());
  const text = (k, type, more) => { const e = h('input', Object.assign({ type, value: c.x[k] || '', disabled: off }, more)); e.onchange = () => { c.x[k] = e.value; if (['date', 'time', 'minutes'].includes(k) && p.type === 'file' && c.t.make) { c.t = target(S.rules, S.course, p, c.x, S.list); c.section = c.t.make ? c.t.make.section : null; } if (k === 'given' || (k === 'date' && p.type === 'lecture')) { const w = weekOf(S.course, S.rules, e.value); if (w) { c.section = w; if (p.type === 'lecture') c.x.week = w; } } rename(c); paint(); }; return e; };
  if (p.type === 'file' && ['quiz', 'mid', 'final'].includes(p.set) && c.t.make) box.append(h('div', { className: 'two' }, label('Held on', text('date', 'date')), label('Start time (if known)', text('time', 'time')), p.set === 'quiz' ? label('Minutes (if known)', text('minutes', 'number', { min: 1, max: 300 })) : ''));
  if (p.type === 'assign') box.append(h('div', { className: 'two' }, p.lab ? label('Task number', text('no', 'number', { min: 1, max: 20 })) : '', label('Given on', text('given', 'date')), label('Last date', text('due', 'date')), label('Time', text('dueTime', 'time', c.x.dueTime ? {} : { value: '23:59' })), label('Total marks', text('marks', 'number', { min: 1, max: 999 }))),
    h('p', { className: 'fix', textContent: 'Please write the real dates.' }));
  if (p.type === 'item' && p.lab && /_s$/.test(p.key)) box.append(label('Task number', text('no', 'number', { min: 1, max: 20 })));
  if (p.type === 'lecture') box.append(label('Date of the class', text('date', 'date')));
  if (!(p.type === 'file' && c.t.folder)) {
    const s = h('select', { disabled: off }, h('option', { value: '', textContent: 'Choose' }), S.course.sections.filter((x) => p.type === 'item' ? true : p.set === 'theory' || p.set === 'lab' ? x.number === 0 : x.number > 0).map((x) => h('option', { value: x.number, textContent: weekName(x.number), selected: x.number === c.section })));
    s.onchange = () => { c.section = s.value === '' ? null : +s.value; if (p.type === 'lecture') c.x.week = c.section; rename(c); judge(c); paint(); };
    box.append(label('Week, counted from the top of the course page', s));
    if (p.type !== 'item' && c.section != null && c.section === weekOf(S.course, S.rules, p.type === 'assign' ? c.x.given : c.x.date)) box.append(h('p', { className: 'fix', textContent: 'This is the week of ' + showDate(p.type === 'assign' ? c.x.given : c.x.date) + '.' }));
  }
  const name = h('input', { type: 'text', value: c.name, disabled: off });
  name.onchange = () => { c.touched = true; c.name = p.type === 'file' ? safeFile(name.value.replace(new RegExp('\\' + c.ext + '$', 'i'), '')) : name.value; judge(c); paint(); };
  box.append(label('Name on Slate' + (p.type === 'file' ? ' (' + c.ext + ' is added)' : ''), name));
  if (p.type === 'file') box.append(h('p', { className: 'fix', textContent: c.t.folder ? 'Goes into the folder “' + plain(c.t.folder.name) + '”, ' + weekName(c.t.folder.sectionNumber) + '.' : 'A new folder “' + c.t.make.name + '” will be made' + (c.t.make.hidden ? ', hidden from students.' : '.') }));
  if (p.type === 'file' && c.t.folder && !c.t.folder.hidden && (['mid', 'final'].includes(p.set) || /^(best|average|worst|samples)$/.test(p.role || ''))) {
    const v = h('input', { type: 'checkbox', checked: !!c.hideToo, disabled: off, onchange: () => { c.hideToo = v.checked; } });
    box.append(h('label', { className: 'line' }, v, 'Hide this folder from students (they can see it now)'));
  }
  if (p.type === 'file' && c.old && c.old.length) {
    const r = h('select', { disabled: off }, h('option', { value: '', textContent: 'Keep it and add this one' }), c.old.map((o) => h('option', { value: o, textContent: 'Replace “' + o + '”', selected: o === c.replace })));
    r.onchange = () => { c.replace = r.value; judge(c); paint(); };
    box.append(label('A file for this is already there', r));
  }
  if (p.type !== 'file') { const v = h('input', { type: 'checkbox', checked: !c.hidden, disabled: off, onchange: () => { c.hidden = !v.checked; } }); box.append(h('label', { className: 'line' }, v, 'Students can see it')); }
  if (c.checking) box.append(h('p', { className: 'fix', textContent: 'Checking the file' }));
  const said = list.filter((a) => a.state === 'bad'), more = c.problems.filter((w) => !(said.length && /section|semester|Spring|Summer|Fall/.test(w)));
  for (const w of more) box.append(h('p', { className: 'why warn', textContent: w }));
  if (c.note) box.append(h('p', { className: 'why bad', textContent: c.note }));
  const why = ready(c);
  if (why) box.append(h('p', { className: 'fix', textContent: why }));
  box.append(h('button', { className: 'main', disabled: !!why || off || busyAdding() || !!c.checking || (S.outOfDate && p.type === 'file' && !!c.t.make), textContent: off ? 'Saving on Slate' : c.problems.length || said.length ? 'Save on Slate anyway' : 'Save on Slate', onclick: () => save(c) }));
  if (S.outOfDate && p.type === 'file' && c.t.make) box.append(h('p', { className: 'fix', textContent: 'A new item was just added. Press “Check again” first, so that this file goes into the same folder.' }));
  return box;
}
const good = (c) => c.state === 'ready' && c.place && !ready(c) && !c.checking && !c.problems.length && !c.differs && !(S.outOfDate && c.t && c.t.make) && !audit(c.facts, S.course, S.rules, find(c.place), c.x, c.seen).some((a) => a.state === 'bad');
export function paint() {
  const el = document.getElementById('add');
  if (!S) return;
  const zone = h('div', { className: 'drop', tabIndex: 0 }, h('strong', { textContent: 'Drop files here' }), h('span', { textContent: 'or click to choose. You will see the place and the name before anything is saved.' }));
  zone.setAttribute('role', 'button');
  zone.onclick = () => choose(null); zone.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(null); } };
  const clean = cards.filter(good);
  // a file from "Upload now" is shown under its own item
  const slot = (c) => c.rowKey && document.querySelector('#result [data-slot="' + c.rowKey + '"]'), own = cards.map((c) => [c, slot(c)]);
  for (const s of document.querySelectorAll('#result [data-slot]')) s.replaceChildren(...own.filter((x) => x[1] === s).map((x) => card(x[0])));
  el.replaceChildren(zone, input, h('ul', {}, own.filter((x) => !x[1]).map((x) => card(x[0]))));
  if (clean.length > 1) el.append(h('button', { className: 'main all', disabled: busyAdding(), textContent: 'Save all ' + clean.length + ' files that have no problem', onclick: async () => { for (const c of clean) if (cards.includes(c) && good(c)) await save(c); } }));
}
for (const t of ['dragover', 'drop']) document.addEventListener(t, (e) => { e.preventDefault(); });   // a file dropped beside the box must not open in the panel
document.addEventListener('dragover', () => { if (S) document.body.classList.add('over'); });
for (const t of ['dragleave', 'drop']) document.addEventListener(t, (e) => { if (t === 'drop' || !e.relatedTarget) document.body.classList.remove('over'); });
document.addEventListener('drop', (e) => { if (S && !e.usedByItem && e.dataTransfer && e.dataTransfer.files.length) take([...e.dataTransfer.files], null); });

// ---- exam files that students can see
const HIDEABLE = ['folder', 'resource', 'url', 'page', 'pdfprotect'];
const filesOf = (top) => S.course.items.filter((i) => i.module === 'file' && i.parent === top.name && i.sectionNumber === top.sectionNumber);
// One line for each folder or file on Slate: the exams must be hidden, checked copies of quizzes and assignments should be.
export function seenByStudents() {
  const out = new Map(), kind = S.parts.theory && S.parts.theory.result.items;
  if (!kind) return [];
  for (const [key, it] of Object.entries(kind)) {
    const must = /^(MID|FIN)_[psg]$/.test(key), copies = /^[AQ]\d_g$/.test(key);
    if (!must && !copies) continue;
    for (const f of it.files || []) {
      for (const x of S.course.items.filter((i) => i.name === f.name && !i.hidden && belongs(S.rules, key, i.name, i.parent))) {
        const top = x.id ? x : S.course.items.find((i) => i.module === 'folder' && i.name === x.parent && i.sectionNumber === x.sectionNumber);
        if (!top || !top.id || top.hidden || !HIDEABLE.includes(top.module)) continue;
        const row = out.get(top.id) || { top, must: false, names: new Set() };
        row.must = row.must || must; if (!x.id) row.names.add(x.name);
        row.own = row.own || belongs(S.rules, key, top.name, '');
        out.set(top.id, row);
      }
    }
  }
  // a folder that also holds other things (such as the theory folder) is never hidden together with the others
  for (const r of out.values()) {
    r.others = r.top.module === 'folder' && !r.own ? filesOf(r.top).map((i) => i.name).filter((n) => !r.names.has(n)) : [];
  }
  return [...out.values()];
}
const markHidden = (top, hide) => { top.hidden = hide; for (const i of filesOf(top)) i.hidden = hide; };
let hiding = false;
export function hideList(rows) {
  const jobs = [], ul = h('ul', {}, rows.map((r) => {
    const msg = h('p', { className: 'fix' }), go = h('button', { className: 'small', textContent: 'Hide from students' });
    const act = async (hide) => {
      if (hiding || busyAdding()) return false;
      hiding = true; go.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
      let done = false;
      try {
        await new Writer(S.tabId, S.course.courseId).form({ update: r.top.id, set: { visible: hide ? 0 : 1 } });
        markHidden(r.top, hide); S.changed(); done = true;
        msg.className = hide ? 'why good' : 'fix'; msg.textContent = hide ? 'Hidden from students.' : 'Undone. Students can see it again.';
        go.textContent = hide ? 'Undo' : 'Hide from students'; go.onclick = () => act(!hide);
      } catch (e) { msg.className = 'why bad'; msg.textContent = explain(e); }
      hiding = false; go.disabled = false;
      return done;
    };
    go.onclick = () => act(true);
    if (r.must && !r.others.length) jobs.push(() => (r.top.hidden ? true : act(true)));
    return h('li', { className: 'flaw' }, h('div', { className: 'head' }, h('strong', { textContent: plain(r.top.name) }), h('span', { className: 'tag ' + (r.must ? 'wrong' : 'look'), textContent: r.must ? 'Must be hidden' : 'Better hidden' })),
      h('p', { className: 'why', textContent: (r.must ? 'Students can see this exam material.' : 'Students can see the checked copies of other students.') + ' ' + weekName(r.top.sectionNumber) + '.' }),
      r.others.length ? h('p', { className: 'why warn', textContent: 'This folder also holds ' + r.others.length + ' other ' + (r.others.length === 1 ? 'file' : 'files') + ', which would be hidden too: ' + r.others.slice(0, 3).join(', ') + (r.others.length > 3 ? ' and more' : '') + '.' }) : '', msg, go);
  }));
  if (jobs.length < 2) return [ul];
  const all = h('button', { className: 'main quiet all', textContent: 'Hide all ' + jobs.length + ' exam items', onclick: async () => { all.disabled = true; for (const j of jobs) if (!await j()) break; } });
  return [ul, all];
}

// ---- names that do not follow the nomenclature
const writer = () => new Writer(S.tabId, S.course.courseId);
const topOf = (it) => S.course.items.find((f) => f.module === 'folder' && f.name === String(it.parent).split(' / ')[0] && f.sectionNumber === it.sectionNumber);
function renamed(it, to) {   // the course in memory follows
  const was = it.name;
  if (it.module === 'folder') for (const k of S.course.items) if (k.module === 'file' && k.sectionNumber === it.sectionNumber && String(k.parent).split(' / ')[0] === was) k.parent = to + String(k.parent).slice(was.length);
  for (const f of S.forced || []) if (f.file === plain(was)) f.file = to;
  it.name = to; it.shownName = to;
}
async function saveNames(list) {   // [{ it, to }]; files of one folder are saved together
  const boxes = new Map();
  for (const x of list) if (!x.it.id) { const f = topOf(x.it); if (!boxes.has(f)) boxes.set(f, []); boxes.get(f).push(x); }
  for (const x of list) if (x.it.id) { await writer().rename(x.it.id, x.to); x.was = x.it.name; renamed(x.it, x.to); x.done(); }
  for (const [f, l] of boxes) { await writer().form({ update: f.id, area: 'files', files: l.map((x) => ({ rename: plain(x.it.name), to: x.to })) }); for (const x of l) { x.was = x.it.name; renamed(x.it, x.to); x.done(); } }
}
let naming = false, showAll = false;
export const busyNaming = () => naming;
export function nameList(kind) {
  const bad = (S.parts[kind].result.names || []).filter((x) => !x.ok && !x.fixed);
  if (!bad.length) return [];
  const shell = S.kinds.length === 1 && S.kinds[0] === 'lab', before = state(S.course, S.kinds, S.rules, shell), rows = [], out = [];
  for (const b of bad) {
    const it = b.item, was = plain(it.name), li = h('li', { className: 'flaw name' }), top = it.id ? null : topOf(it), can = it.id || (top && !/ \/ /.test(it.parent)), extra = {};
    const msg = h('p', { className: 'fix' }), go = h('button', { className: 'upload', textContent: 'Fix name' }), body = h('div');
    let to = '', missing = [], hand = null, risky = false;
    const where = (it.parent ? 'File in \u201c' + plain(it.parent) + '\u201d, ' : '') + weekName(it.sectionNumber);
    const draw = () => {
      body.replaceChildren();
      if (b.old) { body.append(h('p', { className: 'why warn', textContent: b.old })); go.hidden = true; return; }
      if (b.choose && !extra.role) {
        const s = h('select', {}, h('option', { value: '', textContent: 'Choose' }), Object.entries(ROLES).map(([v, t]) => h('option', { value: v, textContent: t })));
        s.onchange = () => { extra.role = s.value; draw(); }; body.append(label('What is this file?', s)); go.disabled = true; return;
      }
      const s = b.choose ? b.suggest(extra.role) : b.suggest(extra);
      if (!s) { body.append(h('p', { className: 'fix', textContent: 'The nomenclature has no name for this.' })); go.hidden = true; return; }
      to = s.name; missing = s.missing;
      if (b.slip) body.append(h('p', { className: 'why warn', textContent: 'The date in this name is not in ' + S.rules.semester.name + '.' }));
      const known = missing.length ? h('div', { className: 'two' }, missing.map((k) => { const e = h('input', { type: ['given', 'due', 'date'].includes(k) ? 'date' : k === 'time' ? 'time' : 'number', min: 1, value: extra[k] || '' }); if (k === 'date' && b.what.set === 'lecture') [e.min, e.max] = daysOf(S.course, S.rules, it.sectionNumber); e.onchange = () => { extra[k] = e.value; draw(); }; return label(fieldLabel[k] || k, e); })) : '';
      if (hand == null) body.append(h('p', { className: 'right' }, h('span', { textContent: 'Right name' }), to), known);
      else { const t = h('textarea', { value: hand, rows: 3 }); t.oninput = () => { hand = t.value; }; body.append(label('Name on Slate', t)); }
      const lost = hand == null && !missing.length ? harm(S.course, S.kinds, S.rules, shell, before, it, to) : [];
      risky = lost.length > 0;
      if (risky) body.append(h('p', { className: 'why warn', textContent: 'With this name \u201c' + lost.map((k) => (S.list.items[k] || {}).title || k).join('\u201d and \u201c') + '\u201d would not be found any more. Please check what this file is first.' }));
      go.disabled = hand == null && missing.length > 0; go.hidden = !can || (risky && hand == null);
      if (!can) body.append(h('p', { className: 'fix', textContent: 'This file is in a subfolder. Please rename it on Slate.' }));
    };
    const edit = h('button', { className: 'link', textContent: 'Write it myself', onclick: () => { hand = hand == null ? to.replace(/\u2026/g, '') : null; edit.textContent = hand == null ? 'Write it myself' : 'Use the right name'; draw(); } });
    const done = () => {
      const now = it.name, tag = li.querySelector('.tag'); b.fixed = true; tag.className = 'tag ok'; tag.textContent = 'Right name'; body.replaceChildren(h('p', { className: 'why good', textContent: 'Renamed to \u201c' + now + '\u201d.' })); edit.remove(); msg.textContent = '';
      go.textContent = 'Undo'; go.className = 'small'; go.disabled = false; go.hidden = false;
      go.onclick = () => act([{ it, to: was, done: () => { b.fixed = false; tag.className = 'tag wrong'; tag.textContent = 'Wrong name'; body.replaceChildren(h('p', { className: 'fix', textContent: 'Undone. The old name is back.' })); go.remove(); recount(kind); } }], msg, go);
      recount(kind);
    };
    const job = () => { let n = hand == null ? to : hand.trim(); if (!it.id) { const e = extension(was); n = safeFile(n.slice(0, n.length - extension(n).length)) + e; } return { it, to: n, done }; };
    go.onclick = () => { const j = job(); if (!j.to || j.to === was) { msg.textContent = 'This is the name it has now.'; return; } act([j], msg, go); };
    draw();
    li.append(h('div', { className: 'head' }, h('strong', { textContent: was }), h('span', { className: 'tag wrong', textContent: b.old ? 'Wrong file' : 'Wrong name' })), h('p', { className: 'fix', textContent: where }), body, msg, go, b.old || !can ? '' : edit);
    rows.push({ li, ready: () => can && !risky && !b.old && !b.fixed && !(b.choose && !extra.role) && !missing.length && to && to !== was, job });
  }
  const max = 6, ul = h('ul', {}, rows.map((r, i) => { r.li.hidden = !showAll && i >= max; return r.li; }));
  const n = rows.filter((r) => r.ready()).length;
  if (n > 1) {
    const all = h('button', { className: 'main all', textContent: 'Fix all ' + n + ' names' }), msg = h('p', { className: 'fix' });
    all.onclick = async () => { const l = together(S.course, S.kinds, S.rules, shell, rows.filter((r) => r.ready()).map((r) => r.job())); if (await act(l, msg, all, (k) => { msg.textContent = 'Saving on Slate: ' + k + ' of ' + l.length; })) { all.remove(); msg.className = 'why good'; msg.textContent = l.length + ' names are right now.'; } };
    out.push(h('p', { className: 'fix', textContent: 'Every name is shown below before you press. Each one can be taken back.' }), all, msg);
  }
  out.push(ul);
  if (rows.length > max && !showAll) { const more = h('button', { className: 'small', textContent: 'Show all ' + rows.length, onclick: () => { showAll = true; rows.forEach((r) => { r.li.hidden = false; }); more.remove(); } }); out.push(more); }
  return out;
}
async function act(list, msg, button, step) {
  if (naming || busyAdding()) return false;
  naming = true; button.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
  let k = 0, fine = false;
  try { await saveNames(list.map((j) => ({ ...j, done: () => { j.done(); if (step) step(++k); } }))); S.changed(); fine = true; } catch (e) { msg.className = 'why bad'; msg.textContent = explain(e); if (!(e instanceof SlateError)) console.error(e); }
  naming = false; button.disabled = false;
  return fine;
}
function recount(kind) {
  const names = S.parts[kind].result.names, right = names.filter((x) => x.ok || x.fixed).length, key = (kind === 'theory' ? 'T' : 'L') + '_nom', it = S.parts[kind].result.items[key];
  if (!it) return;
  it.v = (100 * right) / names.length >= S.rules.settings.correct_names_percent ? 'Yes' : 'Invalid'; it.note = right + ' of ' + names.length + ' names follow the nomenclature'; it.why = undefined;
  S.ticked(key);
}

// ---- text for the announcement area
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
const PERSON = [['name', 'Name'], ['office', 'Office'], ['email', 'Email', 'email']];
const TEXTS = {
  teacher: { head: 'Teacher', fields: PERSON }, counsel: { head: 'Counselling Hours and Class Schedule', fields: [['hours', 'Counselling hours (days and times)', 'area'], ['schedule', 'Class schedule (days, times and room)', 'area']], names: { hours: 'Counselling Hours', schedule: 'Class Schedule' } },
  tai: { head: 'Teaching Area In-charge (TAI)', fields: PERSON }, bc: { head: 'Batch Coordinator', fields: PERSON },
  plan: { head: 'Assignment and Quiz Schedule', fields: [['plan', 'Dates of the assignments and quizzes', 'area']], names: { plan: 'Schedule' } }, grading: { head: 'Grade Evaluation Criteria', fields: [['plan', 'How the marks are divided', 'area']], names: { plan: 'Marks' } },
};
const own = (key) => key.replace(/^[TL]_/, '');
export const isText = (row) => !!TEXTS[own(row.key)];
export function textForm(row, box) {
  const t = TEXTS[own(row.key)], lab = /^L_/.test(row.key), v = {}, msg = h('p', { className: 'fix' });
  if (own(row.key) === 'teacher') v.name = S.course.teachers[0] || '';
  const input = ([k, text, type]) => { const e = type === 'area' ? h('textarea', { rows: 3, value: v[k] || '' }) : h('input', { type: type || 'text', value: v[k] || '' }); e.oninput = () => { v[k] = e.value.trim(); }; return label(text, e); };
  const go = h('button', { className: 'main', textContent: 'Add to the announcement area', onclick: async () => {
    const empty = t.fields.filter(([k]) => !v[k]); if (empty.length) { msg.className = 'why bad'; msg.textContent = 'Please fill in: ' + empty.map((f) => f[1].toLowerCase()).join(', ') + '.'; return; }
    if (v.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v.email)) { msg.className = 'why bad'; msg.textContent = 'Please check the email address.'; return; }
    if (busyAdding() || naming) return;
    naming = true; go.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
    const head = (lab ? 'Lab ' : own(row.key) === 'teacher' ? 'Course ' : '') + t.head, lines = t.fields.map(([k, text]) => [(t.names || {})[k] || text, v[k]]);
    try {
      await writer().form({ add: 'label', section: 0, set: { 'introeditor[text]': '<h5>' + esc(head) + '</h5><p>' + lines.map(([a, b]) => '<strong>' + esc(a) + ':</strong> ' + esc(b)).join('<br>') + '</p>' }, maybe: { name: head } });
      S.course.labels.push(head + ' ' + lines.map((l) => l.join(': ')).join(' '));
      const kind = lab ? 'lab' : 'theory', now = evaluate(S.course, kind, S.course.teachers, S.rules, { separateLab: S.kinds.length === 1 && S.kinds[0] === 'lab', list: S.list, kinds: S.kinds }).items[row.key];
      if (now) S.parts[kind].result.items[row.key] = Object.assign(now, { key: row.key });
      S.ticked(row.key); S.changed(); box.replaceChildren(h('p', { className: 'why good', textContent: 'Added to the announcement area at the top of your course.' + (now && now.v !== 'Yes' ? ' ' + (now.note || '') : '') }));
    } catch (e) { msg.className = 'why bad'; msg.textContent = explain(e); go.disabled = false; }
    naming = false;
  } });
  box.replaceChildren(h('div', { className: 'card' }, h('strong', { textContent: (lab ? 'Lab: ' : '') + t.head }), t.fields.map(input), msg, go));
}
