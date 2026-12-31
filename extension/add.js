// "Add a file": drop a file, see where it goes and what it will be called, then press Save.
import { SlateError } from './reader.js';
import { Writer } from './writer.js';
import { evaluate, classOf } from './engine.js';
import { checkFiles, peek } from './checker.js';
import { places, placeForRow, guess, placeFromFacts, target, officialName, safeFile, belongs, samplesIn } from './placer.js';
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
      // MehwarGPT reads it too, but not students' papers, and not an exam that is still to come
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
  // a theory file may mention the lab (and the other way round): only a title or MehwarGPT decides that it is for the other part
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
  c.from = want ? '' : id && id === inside ? (f.ai && f.by.type === 'MehwarGPT' ? 'MehwarGPT' : 'the words inside it') : id ? 'its name' : '';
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
  // checked samples are other students' papers: a folder that students can see is hidden with them, unless the teacher unticks it.
  // For papers and solutions the teacher decides: nothing is hidden or shown for them (Ahmad, 31 Dec 2026).
  c.hideToo = !!(p.type === 'file' && c.t.folder && !c.t.folder.hidden && ['mid', 'final'].includes(p.set) && isSample(p));
  if (p.type === 'file' && c.t.make && c.shown && maySee(p)) c.t.make.hidden = false;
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

const isSample = (p) => /^(best|average|worst|samples)$/.test(p.role || '');
const maySee = (p) => p.type === 'file' && ['mid', 'final', 'quiz', 'assignment'].includes(p.set) && ['paper', 'solution'].includes(p.role);   // the teacher may open its new folder
// Papers and solutions in the visible folder that would disappear together with new samples.
const hiddenWith = (c, p) => { if (!c.hideToo) return []; const it = S.parts[p.kind].result.items, k = p.key.slice(0, 3); return filesOf(c.t.folder).map((i) => i.name).filter((n) => [k + '_p', k + '_s'].some((x) => ((it[x] || {}).files || []).some((f) => f.name === n))); };
// Why a file from "Upload now" still waits for the teacher. Empty: it can go to Slate by itself.
function waits(c) {
  const p = find(c.place);
  if (!p) return ' ';
  if (ready(c)) return ' ';
  if (c.problems.length || c.differs) return 'Something does not fit, so it was not uploaded.';
  const list = audit(c.facts, S.course, S.rules, p, c.x, c.seen);
  if (list.some((a) => a.state === 'bad')) return 'Something does not fit, so it was not uploaded.';
  if (p.type === 'assign') return 'Students will get this as an assignment. Look at the dates and marks, then press Save.';
  if (c.ai !== 'done' || c.aiBad) return 'MehwarGPT did not check this file, so please look at it yourself, then press Save.';
  if (!c.sure) return 'MehwarGPT could not confirm that this is “' + p.label + '”. If it is, press Save.';
  if (c.old && c.old.length) return 'A file for this is already there. Choose what to do with it, then press Save.';
  if (list.some((a) => a.state === 'ask')) return 'Please look at the lines marked “?”, then press Save.';
  if (hiddenWith(c, p).length) return 'Students can see this folder, and it also holds the question paper or solution. Choose below, then press Save.';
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
  if (c.state === 'asking') { box.append(h('p', { className: 'fix', textContent: 'MehwarGPT is reading the file' })); return box; }
  if (c.state === 'reading') { box.append(h('p', { className: 'fix', textContent: 'Reading the file' })); return box; }
  if (c.state === 'bad') { box.append(h('p', { className: 'why bad', textContent: c.note })); return box; }
  if (c.state === 'saved' || c.state === 'undone') {
    box.append(h('p', { className: 'why ' + (c.state !== 'saved' ? '' : c.forced ? 'warn' : 'good'), textContent: c.state === 'saved' ? (c.forced ? 'This file still needs correction. ' : '') + 'Saved on Slate as “' + c.savedAs + '” in ' + c.where + (c.t && (c.t.folder || c.t.make || {}).hidden ? ', hidden from students.' : '.') : 'Undone. Slate is as it was before.' }));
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
  const aiLine = { nokey: 'Read with fixed rules only. Add your MehwarGPT key at the top for better reading.', notext: '', student: 'Not sent to MehwarGPT, because it holds students\u2019 work or marks.', coming: 'Not sent to MehwarGPT, because this exam is still to come.', failed: 'MehwarGPT did not help: ' + (c.aiNote || '') }[c.ai];
  const again = () => { const b = h('button', { className: 'small', textContent: 'Read it with MehwarGPT', disabled: off, onclick: async () => { await useAi(c); settle(c); paint(); } }); return b; };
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
  if (c.t && c.t.make && maySee(p)) { const v = h('input', { type: 'checkbox', checked: !c.t.make.hidden, disabled: off, onchange: () => { c.shown = v.checked; c.t.make.hidden = !v.checked; paint(); } }); box.append(h('label', { className: 'line' }, v, 'Students can see this folder')); }
  if (p.type === 'file' && c.t.folder && !c.t.folder.hidden && isSample(p)) {
    const v = h('input', { type: 'checkbox', checked: !!c.hideToo, disabled: off, onchange: () => { c.hideToo = v.checked; } });
    box.append(h('label', { className: 'line' }, v, 'Hide this folder from students (they can see it now)'));
    const more = hiddenWith(c, p); if (more.length) box.append(h('p', { className: 'why warn', textContent: 'This would also hide: ' + more.slice(0, 3).join(', ') + (more.length > 3 ? ' and more' : '') + '. To hide only the samples, put them in a folder of their own.' }));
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

// ---- checked samples that students can see
let naming = false, fixing = false, recountFix = () => {};   // recountFix: the card "Fix all" counts again
const HIDEABLE = ['folder', 'resource', 'url', 'page', 'pdfprotect'];
const filesOf = (top) => S.course.items.filter((i) => i.module === 'file' && i.parent === top.name && i.sectionNumber === top.sectionNumber);
// One line for each folder or file on Slate: checked samples of exams must be hidden, checked copies of quizzes and assignments should be.
// Question papers and solutions are never listed: showing or hiding them is the teacher's own choice.
export function seenByStudents() {
  const out = new Map(), kind = S.parts.theory && S.parts.theory.result.items;
  if (!kind) return [];
  for (const [key, it] of Object.entries(kind)) {
    const must = /^(MID|FIN)_g$/.test(key), copies = /^[AQ]\d_g$/.test(key);
    if (!must && !copies) continue;
    for (const f of it.files || []) {
      for (const x of S.course.items.filter((i) => i.name === f.name && !i.hidden && belongs(S.rules, key, i.name, i.parent))) {
        const top = x.id ? x : S.course.items.find((i) => i.module === 'folder' && i.name === x.parent && i.sectionNumber === x.sectionNumber);
        if (!top || !top.id || top.hidden || !HIDEABLE.includes(top.module)) continue;
        const row = out.get(top.id) || { top, must: false, names: new Set() };
        row.must = row.must || must; if (!x.id) row.names.add(x.name);
        row.own = row.own || (must ? !!x.id || samplesIn(S.rules, top.name) : belongs(S.rules, key, top.name, ''));
        if (must) row.exam = key.slice(0, 3);
        out.set(top.id, row);
      }
    }
  }
  // a folder that also holds other things (such as the theory folder, or the question paper) is never hidden together with the others
  for (const r of out.values()) {
    const all = r.top.module === 'folder' ? filesOf(r.top).map((i) => i.name).filter((n) => !r.names.has(n)) : [], papers = r.exam ? ['_p', '_s'].flatMap((x) => ((kind[r.exam + x] || {}).files || []).map((f) => f.name)) : [];
    r.others = r.own ? all.filter((n) => papers.includes(n)) : all;
  }
  return [...out.values()];
}
const markHidden = (top, hide) => { top.hidden = hide; for (const i of filesOf(top)) i.hidden = hide; };
let hiding = false;
export function hideRows(rows) {
  recountFix = () => {};   // the old card is gone
  return rows.map((r) => {
    const msg = h('p', { className: 'fix' }), go = h('button', { className: 'small', textContent: 'Hide from students' });
    const act = async (hide, together) => {
      if (hiding || busyAdding() || (naming && !together)) return false;
      hiding = true; go.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
      let done = false, wrong = null;
      try {
        await new Writer(S.tabId, S.course.courseId).form({ update: r.top.id, set: { visible: hide ? 0 : 1 } });
        markHidden(r.top, hide); S.changed(); done = true;
        msg.className = hide ? 'why good' : 'fix'; msg.textContent = hide ? 'Hidden from students.' : 'Undone. Students can see it again.';
        go.textContent = hide ? 'Undo' : 'Hide from students'; go.onclick = () => act(!hide); recountFix();
      } catch (e) { wrong = e; msg.className = 'why bad'; msg.textContent = explain(e); }
      hiding = false; go.disabled = false;
      if (wrong && together) throw wrong;
      return done;
    };
    go.onclick = () => act(true);
    const li = h('li', { className: 'flaw' }, h('div', { className: 'head' }, h('strong', { textContent: plain(r.top.name) }), h('span', { className: 'tag ' + (r.must ? 'wrong' : 'look'), textContent: r.must ? 'Must be hidden' : 'Better hidden' })),
      h('p', { className: 'why', textContent: (r.must ? 'Students can see the checked exam papers of other students.' : 'Students can see the checked copies of other students.') + ' ' + weekName(r.top.sectionNumber) + '.' }),
      r.others.length ? h('p', { className: 'why warn', textContent: 'This folder also holds ' + r.others.length + ' other ' + (r.others.length === 1 ? 'file' : 'files') + ', which would be hidden too: ' + r.others.slice(0, 3).join(', ') + (r.others.length > 3 ? ' and more' : '') + '.' + (r.must ? ' To hide only the samples, put them in a folder of their own.' : '') }) : '', msg, go);
    return { li, act, top: r.top, must: r.must, alone: !r.others.length, name: plain(r.top.name) };
  });
}

// ---- names that do not follow the nomenclature
const writer = () => new Writer(S.tabId, S.course.courseId);
const topOf = (it) => S.course.items.find((f) => f.module === 'folder' && f.name === String(it.parent).split(' / ')[0] && f.sectionNumber === it.sectionNumber);
function renamed(it, to) {   // the course in memory follows
  const was = it.name; it.oldName = was;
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
let showAll = false;
export const busyNaming = () => naming;
export function nameRows(kind) {
  const bad = (S.parts[kind].result.names || []).filter((x) => !x.ok && !x.fixed);
  if (!bad.length) return [];
  const shell = S.kinds.length === 1 && S.kinds[0] === 'lab', before = state(S.course, S.kinds, S.rules, shell), rows = [];
  for (const b of bad) {
    const it = b.item, was = plain(it.name), li = h('li', { className: 'flaw name' }), top = it.id ? null : topOf(it), can = it.id || (top && !/ \/ /.test(it.parent)), extra = b.extra = b.extra || {};   // answers stay when the list is drawn again
    const msg = h('p', { className: 'fix' }), go = h('button', { className: 'upload', textContent: 'Fix name' }), body = h('div');
    let to = '', missing = [], hand = b.hand == null ? null : b.hand, risky = false;
    const where = (it.parent ? 'File in \u201c' + plain(it.parent) + '\u201d, ' : '') + weekName(it.sectionNumber);
    const needs = () => !!can && !b.old && !b.fixed && !risky && hand == null && ((b.choose && !extra.role) || missing.length > 0);
    const draw = () => { paintRow(); li.classList.toggle('needs', needs()); recountFix(); };
    const paintRow = () => {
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
      const asked = [...new Set([...missing, ...Object.keys(extra).filter((k) => k !== 'role')])];   // an answer can still be changed
      const known = asked.length ? h('div', { className: 'two' }, asked.map((k) => { const e = h('input', { type: ['given', 'due', 'date'].includes(k) ? 'date' : k === 'time' ? 'time' : 'number', min: 1, value: extra[k] || '' }); if (k === 'date' && b.what.set === 'lecture') [e.min, e.max] = daysOf(S.course, S.rules, it.sectionNumber); e.onchange = () => { if (e.value && !e.checkValidity()) { e.reportValidity(); return; } if (e.value) extra[k] = e.value; else delete extra[k]; draw(); }; return label(fieldLabel[k] || k, e); })) : '';
      if (hand == null) body.append(h('p', { className: 'right' }, h('span', { textContent: 'Right name' }), to), known);
      else { const t = h('textarea', { value: hand, rows: 3 }); t.oninput = () => { hand = b.hand = t.value; recountFix(); }; body.append(label('Name on Slate', t)); }
      const lost = hand == null && !missing.length ? harm(S.course, S.kinds, S.rules, shell, before, it, to) : [];
      risky = lost.length > 0;
      if (risky) body.append(h('p', { className: 'why warn', textContent: 'With this name \u201c' + lost.map((k) => (S.list.items[k] || {}).title || k).join('\u201d and \u201c') + '\u201d would not be found any more. Please check what this file is first.' }));
      go.disabled = hand == null && missing.length > 0; go.hidden = !can || (risky && hand == null);
      if (!can) body.append(h('p', { className: 'fix', textContent: 'This file is in a subfolder. Please rename it on Slate.' }));
    };
    const edit = h('button', { className: 'link', textContent: 'Write it myself', onclick: () => { hand = b.hand = hand == null ? to.replace(/\u2026/g, '') : null; edit.textContent = hand == null ? 'Write it myself' : 'Use the right name'; draw(); } });
    const done = () => {
      const now = it.name, tag = li.querySelector('.tag'); b.fixed = true; tag.className = 'tag ok'; tag.textContent = 'Right name'; body.replaceChildren(h('p', { className: 'why good', textContent: 'Renamed to \u201c' + now + '\u201d.' })); edit.remove(); msg.textContent = '';
      go.textContent = 'Undo'; go.className = 'small'; go.disabled = false; go.hidden = false;
      go.onclick = () => act([{ it, to: was, done: () => { b.fixed = false; tag.className = 'tag wrong'; tag.textContent = 'Wrong name'; body.replaceChildren(h('p', { className: 'fix', textContent: 'Undone. The old name is back.' })); go.remove(); recount(kind); } }], msg, go);
      li.classList.remove('needs'); recount(kind); recountFix();
    };
    const job = () => { let n = hand == null ? to : hand.trim(); if (!it.id) { const e = extension(was); n = safeFile(n.slice(0, n.length - extension(n).length)) + e; } return { it, to: n, done }; };
    go.onclick = () => { const j = job(); if (!j.to || j.to === was) { msg.textContent = 'This is the name it has now.'; return; } act([j], msg, go); };
    draw();
    li.append(h('div', { className: 'head' }, h('strong', { textContent: was }), h('span', { className: 'tag wrong', textContent: b.old ? 'Wrong file' : 'Wrong name' })), h('p', { className: 'fix', textContent: where }), body, msg, go, b.old || !can ? '' : edit);
    const goal = () => job().to;
    rows.push({ li, b, it, was, kind, needs, goal, ready: () => !!can && !b.old && !b.fixed && (hand != null ? !!hand.trim() : !risky && !(b.choose && !extra.role) && !missing.length && !!to) && goal() !== was, job });
  }
  return rows.sort((x, y) => y.needs() - x.needs());   // names that need an answer come first
}
export function nameList(rows) {
  if (!rows.length) return [];
  const out = [];
  const max = 6, ul = h('ul', {}, rows.map((r, i) => { r.li.hidden = !showAll && i >= max; return r.li; }));
  out.push(ul);
  if (rows.length > max && !showAll) { const more = h('button', { className: 'small', textContent: 'Show all ' + rows.length, onclick: () => { showAll = true; rows.forEach((r) => { r.li.hidden = false; }); more.remove(); } }); out.push(more); }
  return out;
}
async function act(list, msg, button) {
  if (naming || busyAdding()) return false;
  naming = true; button.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
  let fine = false;
  try { await saveNames(list); S.changed(); fine = true; } catch (e) { msg.className = 'why bad'; msg.textContent = explain(e); if (!(e instanceof SlateError)) console.error(e); }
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
// What the teacher wrote once is offered again in the next course: the own details, counselling hours, and the TAI and batch
// coordinator of the same program. It stays in this Chrome. The class schedule is different in every course and is never offered.
const memory = (key) => (/^(tai|bc)$/.test(own(key)) ? (classOf(S.course.title).program || 'course') + ':' + own(key) : key);
function valuesOf(key) {
  if (S.texts[key]) return S.texts[key];
  const v = S.texts[key] = {}, old = S.details[memory(key)] || {};
  if (own(key) === 'teacher') { v.name = S.course.teachers[0] || ''; if (old.name && (!v.name || old.name === v.name)) Object.assign(v, old); } else if (own(key) === 'counsel') { if (old.hours) v.hours = old.hours; } else if (/^(tai|bc)$/.test(own(key))) Object.assign(v, old);
  return v;
}
function textProblem(key) {
  const v = valuesOf(key), empty = TEXTS[own(key)].fields.filter(([k]) => !v[k]);
  if (empty.length) return 'Please fill in: ' + empty.map((f) => f[1].toLowerCase()).join(', ') + '.';
  return v.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v.email) ? 'Please check the email address.' : '';
}
const textHead = (key) => (/^L_/.test(key) ? 'Lab: ' : '') + TEXTS[own(key)].head;
function textInputs(key) {
  const v = valuesOf(key);
  return TEXTS[own(key)].fields.map(([k, text, type]) => { const e = type === 'area' ? h('textarea', { rows: 3, value: v[k] || '' }) : h('input', { type: type || 'text', value: v[k] || '' }); e.oninput = () => { v[k] = e.value.trim(); recountFix(); }; return label(text, e); });
}
async function addText(key) {
  const t = TEXTS[own(key)], lab = /^L_/.test(key), v = valuesOf(key), head = (lab ? 'Lab ' : own(key) === 'teacher' ? 'Course ' : '') + t.head, lines = t.fields.map(([k, text]) => [(t.names || {})[k] || text, v[k]]);
  await writer().form({ add: 'label', section: 0, set: { 'introeditor[text]': '<h5>' + esc(head) + '</h5><p>' + lines.map(([a, b]) => '<strong>' + esc(a) + ':</strong> ' + esc(b)).join('<br>') + '</p>' }, maybe: { name: head } });
  S.sent.add(key); S.course.labels.push(head + ' ' + lines.map((l) => l.join(': ')).join(' '));
  if (/^(teacher|counsel|tai|bc)$/.test(own(key))) { const keep = own(key) === 'counsel' ? { hours: v.hours } : { ...v }, all = (await chrome.storage.local.get('details')).details || {}; all[memory(key)] = S.details[memory(key)] = keep; await chrome.storage.local.set({ details: all }); }
  const kind = lab ? 'lab' : 'theory', now = evaluate(S.course, kind, S.course.teachers, S.rules, { separateLab: S.kinds.length === 1 && S.kinds[0] === 'lab', list: S.list, kinds: S.kinds }).items[key];
  if (now) S.parts[kind].result.items[key] = Object.assign(now, { key });
  S.ticked(key); S.changed(); recountFix();
  return now;
}
export function textForm(row, box) {
  const msg = h('p', { className: 'fix' });
  const go = h('button', { className: 'main', textContent: 'Add to the announcement area', onclick: async () => {
    const no = textProblem(row.key); if (no) { msg.className = 'why bad'; msg.textContent = no; return; }
    if (busyAdding() || naming) return;
    naming = true; go.disabled = true; msg.className = 'fix'; msg.textContent = 'Saving on Slate';
    try {
      const now = await addText(row.key);
      box.replaceChildren(h('p', { className: 'why good', textContent: 'Added to the announcement area at the top of your course.' + (now && now.v !== 'Yes' ? ' ' + (now.note || '') : '') }));
    } catch (e) { msg.className = 'why bad'; msg.textContent = explain(e); go.disabled = false; }
    naming = false;
  } });
  box.replaceChildren(h('div', { className: 'card' }, h('strong', { textContent: textHead(row.key) }), textInputs(row.key), msg, go));
}

// ---- Fix all: everything that needs no upload, in lecture and lab together
const howMany = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
export function fixAll(hides, names, missing) {   // hides: from hideRows, names: from nameRows of every part, missing: items not completed
  recountFix = () => {};
  const seen = new Set(), rows = names.filter((r) => !seen.has(r.it) && seen.add(r.it)), exams = hides.filter((x) => x.must && x.alone), copies = hides.filter((x) => !x.must && x.alone);
  const texts = missing.filter((r) => isText(r) && !S.sent.has(r.key)).map((r) => r.key);
  const on = S.fixOn = S.fixOn || { exams: true, copies: false, names: true, texts: true };
  const open = () => ({ exams: exams.filter((x) => !x.top.hidden), copies: copies.filter((x) => !x.top.hidden), names: rows.filter((r) => r.ready()), texts: texts.filter((k) => !S.sent.has(k) && !textProblem(k)) });
  const first = open(), waiting = rows.filter((r) => r.needs()).length;
  if (!S.fixed && first.exams.length + first.copies.length + first.names.length + texts.length + waiting < 2) return [];

  const title = h('strong'), go = h('button', { className: 'main' }), msg = h('p', { className: 'fix' }), say = (t, cls) => { msg.className = cls || 'fix'; msg.textContent = t; };
  const line = (key) => { const box = h('input', { type: 'checkbox', checked: on[key] }), text = h('span'); box.onchange = () => { on[key] = box.checked; recountFix(); }; return { el: h('label', { className: 'line' }, box, text), text, box }; };
  const L = { exams: line('exams'), names: line('names'), texts: line('texts'), copies: line('copies') };
  const preview = h('ul', { className: 'pairs' }), look = h('details', {}, h('summary', { textContent: 'Show the new names' }), preview);
  const fill = texts.length ? h('details', { open: texts.some((k) => !textProblem(k)) }, h('summary'), h('p', { className: 'fix', textContent: 'What you write here is offered again in your next course. It stays in this Chrome. The class schedule is not kept.' }), texts.map((k) => { const d = h('div', { className: 'text' }, h('b', { textContent: textHead(k) }), textInputs(k)); d.dataset.text = k; return d; })) : '';
  const ask = h('button', { className: 'link', onclick: () => { const r = rows.find((x) => x.needs()); if (!r) return; const kind = r.kind; showAll = true; S.go(kind); const li = document.querySelector('li.needs'); if (li) { li.scrollIntoView({ block: 'center' }); const f = li.querySelector('select, input'); if (f) f.focus(); } } });
  const undo = h('button', { className: 'small', textContent: 'Undo all' }), box = h('div', { className: 'card fixall' }, title, L.exams.el, L.names.el, look, L.texts.el, L.copies.el, go, msg, undo, ask, fill);

  recountFix = () => {
    if (fixing) return;
    const o = open(), n = ['exams', 'names', 'texts', 'copies'].reduce((s, k) => s + (on[k] ? o[k].length : 0), 0), wait = rows.filter((r) => r.needs()).length, left = texts.filter((k) => !S.sent.has(k)).length, any = o.exams.length + o.names.length + o.texts.length + (on.copies ? o.copies.length : 0);
    title.textContent = any ? 'These can be fixed without uploading' : wait || left ? 'These need a short answer, not a file' : S.fixed ? 'Fixed' : 'You may want to look at this';
    for (const k of ['exams', 'names', 'texts', 'copies']) { L[k].el.hidden = !o[k].length; L[k].box.checked = on[k]; }
    L.exams.text.textContent = 'Hide ' + howMany(o.exams.length, 'item') + ' with checked exam papers of students';
    L.names.text.textContent = 'Correct ' + howMany(o.names.length, 'name');
    L.texts.text.textContent = 'Add ' + howMany(o.texts.length, 'text') + ' to the announcement area';
    L.copies.text.textContent = 'Also hide ' + howMany(o.copies.length, 'item') + ' with checked copies. Look inside first: students may need another file there.';
    look.hidden = !o.names.length; if (look.open) pairs(o.names);
    if (fill) { fill.hidden = !left; fill.firstChild.textContent = left + (left === 1 ? ' text is' : ' texts are') + ' missing in the announcement area'; for (const d of fill.querySelectorAll('[data-text]')) d.hidden = S.sent.has(d.dataset.text); }
    ask.hidden = !wait; ask.textContent = howMany(wait, 'name needs', 'names need') + ' your answer first, such as a date';
    go.hidden = !any; go.disabled = !n; go.textContent = !n ? 'Nothing is ticked' : n === 1 ? 'Fix it' : 'Fix all ' + n;
    undo.hidden = !(S.fixed && S.fixed.list.length);
    if (S.fixed && !msg.textContent) say(S.fixed.text, S.fixed.cls);
  };
  const pairs = (l) => preview.replaceChildren(...l.map((r) => h('li', {}, h('span', { textContent: r.was }), h('b', { textContent: r.goal() }))));
  look.ontoggle = () => { if (look.open) pairs(open().names); };

  const run = async (work) => {
    if (fixing || naming || hiding || busyAdding()) return;
    fixing = naming = true; go.disabled = undo.disabled = true; let wrong = null;
    try { await work(); S.changed(); } catch (e) { wrong = e; if (!(e instanceof SlateError)) console.error(e); }
    fixing = naming = false; undo.disabled = false;
    return wrong;
  };
  go.onclick = async () => {
    if (busyAdding()) { say('Please wait until the file is saved.'); return; }
    const o = open(), shell = S.kinds.length === 1 && S.kinds[0] === 'lab', hide = [...(on.exams ? o.exams : []), ...(on.copies ? o.copies : [])], write = on.texts ? o.texts : [];
    const wanted = on.names ? o.names.map((r) => r.job()) : [], jobs = together(S.course, S.kinds, S.rules, shell, wanted), total = hide.length + jobs.length + write.length, did = { hide: 0, names: 0, texts: 0 }, back = S.fixed ? S.fixed.list : [];
    let k = 0; const step = () => say('Saving on Slate: ' + (++k) + ' of ' + total + '. Please keep this course open.');
    say('Saving on Slate. Please keep this course open.');
    const wrong = await run(async () => {   // the checked papers first: other students should not see them a minute longer
      for (const x of hide) if (await x.act(true, true)) { back.push({ hide: x.top }); did.hide++; step(); }
      await saveNames(jobs.map((j) => ({ ...j, done: () => { back.push({ it: j.it, was: j.it.oldName, to: j.it.name }); did.names++; j.done(); step(); } })));
      for (const key of write) { await addText(key); did.texts++; step(); }
    });
    if (wrong === undefined) return;
    const parts = [did.hide && howMany(did.hide, 'item') + ' hidden from students', did.names && howMany(did.names, 'name') + ' corrected', did.texts && howMany(did.texts, 'text') + ' added'].filter(Boolean), skipped = wanted.length - jobs.length;
    S.fixed = { list: back, cls: wrong ? 'why bad' : 'why good', text: (parts.length ? 'Done: ' + parts.join(', ') + '.' : '') + (wrong ? ' It stopped after ' + k + ' of ' + total + '. ' + explain(wrong) + (/press the button again/.test(explain(wrong)) ? '' : ' You can press the button again.') : ' Press \u201cCheck again\u201d to see the new result.') + (skipped ? ' ' + howMany(skipped, 'name was', 'names were') + ' left, because another item would not be found any more.' : '') };
    finish();
  };
  undo.onclick = async () => {
    const list = S.fixed.list.slice().reverse(); say('Taking it back on Slate. Please keep this course open.');
    const wrong = await run(async () => {
      const taken = (x) => { S.fixed.list = S.fixed.list.filter((y) => y !== x); };
      await saveNames(list.filter((x) => x.it && x.it.name === x.to).map((x) => ({ it: x.it, to: x.was, done: () => { taken(x); for (const kind of S.kinds) for (const b of S.parts[kind].result.names || []) if (b.item === x.it) { b.fixed = false; recount(kind); } } })));
      for (const x of list) if (x.hide && x.hide.hidden) { await writer().form({ update: x.hide.id, set: { visible: 1 } }); markHidden(x.hide, false); taken(x); }
    });
    if (wrong === undefined) return;
    S.fixed = wrong ? { list: S.fixed.list, cls: 'why bad', text: 'Not everything could be taken back. ' + explain(wrong) } : { list: [], cls: 'fix', text: 'Undone. The old names are back, and students see the hidden items again. Texts in the announcement area stay: delete them on Slate if you need to.' };
    S.redraw();
  };
  const finish = () => { say(S.fixed.text, S.fixed.cls); if (box.isConnected) recountFix(); else S.redraw(); };
  recountFix();
  return [box];
}
