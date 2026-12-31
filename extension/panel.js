import { SLATE } from './config.js';
import { loadRules, useLocalFile, stopLocalFile } from './rules-loader.js';
import { Reader, SlateError, whereIs, pool } from './reader.js';
import { evaluate, checklist, counted, hasLabItems, classOf, normalizer } from './engine.js';
import { checkFiles, explainOnly, warmUp } from './checker.js';
import { showBanner } from './banner.js';
import { getKey, setKey, testKey } from './ai.js';
import { refresh, inbox, markRead, badge, sayDate } from './online.js';
import { fingerprint, record } from './records.js';
import { startAdding, stopAdding, busyAdding, canAdd, choose, dropOn, uploaded, nameRows, nameList, busyNaming, isText, textForm, seenByStudents, hideRows, fixAll, paint as paintCards } from './add.js';

const $ = (id) => document.getElementById(id);
const h = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.flat().filter((k) => k != null && k !== '')); return e; };
const clean = (s) => { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; };
const cap = (s) => ((/^[a-z]+[ :,]/.test(s || '') ? s[0].toUpperCase() + s.slice(1) : s)).replace(/MahwarGPT/g, 'MehwarGPT');   // file names stay as they are

let list = null, settings = null, loaded = null, hasKey = false, tab = null, here = null, busy = false, shown = null, winId = null;

// ------------------------------------------------------------ rules
const FROM = { online: 'online', test: 'test rules, online', saved: 'last copy received', builtin: 'copy inside the extension', computer: 'from your computer' };
async function getRules() {
  let on; [loaded, on] = await Promise.all([loadRules(), refresh()]);
  ({ list, settings } = on);
  const shares = settings.records === 'on' ? 'Check results are shared with the Slate Monitoring team: the state of each item, file names, file fingerprints and a coded mark of your internet connection. The files, students\u2019 names and marks and your key are not.' : '';
  for (const id of ['shared', 'shared2']) { $(id).textContent = shares; $(id).hidden = !shares; }
  $('version').textContent = 'Slate Folder Assistant ' + chrome.runtime.getManifest().version;
  await letters();
  $('rline').textContent = 'Rules ' + loaded.rules.version + ' (' + FROM[loaded.from] + ')';
  $('rmore').textContent = loaded.rules.semester.name + '. ' + (loaded.problem ? 'Not updated just now: ' + loaded.problem + '.' : loaded.from === 'computer' ? 'Only you see these rules, until you close Chrome.' : 'You have the latest rules.');
  $('stop').hidden = loaded.from !== 'computer';
  $('test').checked = !!(await chrome.storage.local.get('useTest')).useTest;
}

// ------------------------------------------------------------ which course is open
async function look() {
  if (busy || busyAdding() || busyNaming()) return;
  const [t] = await chrome.tabs.query({ active: true, windowId: winId });
  if (busy) return;
  tab = t || null;
  const onSlate = !!(t && t.url && t.url.startsWith(SLATE + '/'));
  here = onSlate ? await whereIs(t.id) : null;
  if (busy) return;
  paint();
}
const courseTitle = (t) => (t || '').replace(/^Course:\s*/, '').replace(/\s*\|[^|]*$/, '').trim();

function paint(notices) {
  const id = here && here.courseId;
  const same = shown && id === shown.course.courseId;
  $('notices').replaceChildren(...(notices || []));
  if (loaded && loaded.rules.notice) $('notices').prepend(h('p', { className: 'notice', textContent: loaded.rules.notice }));
  if (loaded && loaded.from === 'computer') $('notices').prepend(h('p', { className: 'notice', textContent: 'You are testing rules from your computer (' + loaded.rules.version + ').' }));
  if (loaded && loaded.from === 'test') $('notices').prepend(h('p', { className: 'notice', textContent: 'You are using the test rules. Other teachers do not see them.' }));
  if (same && shown.list.updated !== list.updated) $('notices').prepend(h('p', { className: 'notice', textContent: 'The team changed the requirements. Press \u201cCheck again\u201d to see the new result.' }));
  $('nokey').hidden = hasKey || busy || !id;
  $('since').textContent = list ? 'Requirements last updated by the team on ' + sayDate(list.updated) + '.' : '';
  $('check').hidden = busy || !id;
  $('check').textContent = same ? 'Check again' : 'Check this course';
  $('check').className = same ? 'main quiet' : 'main';
  if (busy) return;
  if (id) {
    $('course').textContent = same ? shown.course.title : /^Course:/.test(here.title) ? courseTitle(here.title) : 'Slate course';
    $('sub').textContent = same ? 'Checked at ' + shown.at : 'Ready to check';
  } else {
    $('course').textContent = 'Slate Folder Assistant';
    $('sub').textContent = here && here.login ? 'Log in to Slate, then open your course' : 'Open one of your courses on Slate to start';
  }
  if (!same) stopAdding(); else startAdding(shown, tab.id, problemText);
  if (same) results(); else $('result').replaceChildren(...(id ? [] : [h('button', { className: 'main', textContent: 'Open Slate', onclick: () => chrome.tabs.create({ url: SLATE + '/my/' }) })]));
}

// ------------------------------------------------------------ checking
const say = (t) => { $('ptext').textContent = t; };
const problemText = (e) => ({
  LOGIN: 'Slate has logged you out. Log in again in the Slate tab, then press the button.',
  CHECK: 'Slate wants to confirm that you are a person. Open any file of this course on Slate, pass the check yourself, then press the button again.',
  TAB: e.message + ' Keep the course open while it is being checked, then try again.',
}[e.code] || e.message || 'Something went wrong.');

async function check() {
  if (busy || busyAdding() || busyNaming() || !here || !here.courseId) return;
  const id = here.courseId, reader = new Reader(tab.id);
  busy = true; shown = null; guide = null; stopAdding();
  $('result').replaceChildren(); paint(); $('progress').hidden = false; say('Getting the latest rules');
  const notes = [], warnNote = (t) => notes.push(h('p', { className: 'notice', textContent: t }));
  try {
    await getRules();
    const rules = loaded.rules, L = list, skip = new Set(Object.keys(L.items).filter((k) => !L.items[k].needed)), prints = {};
    const course = await reader.course(id, say, normalizer(rules));
    const shell = /\blab\b/i.test(course.title);
    const kinds = shell ? ['lab'] : hasLabItems(course) ? ['theory', 'lab'] : ['theory'];
    const parts = {};
    // one job for each part, as in the audit app
    const makeJobs = () => kinds.map((kind) => {
      const list = checklist(rules, kind, L), r = evaluate(course, kind, course.teachers, rules, { separateLab: shell, list: L, kinds });
      const core = Object.fromEntries(list.filter((it) => !it.extra).map((it) => [it.key, Object.assign(r.items[it.key], { key: it.key, label: it.label })]));
      const checks = Object.assign({}, r.checks);
      for (const g of ['material', 'samples', 'papers']) checks[g] = Object.fromEntries(Object.entries(checks[g] || {}).filter(([k]) => !skip.has(k)));   // files of items not due yet stay closed
      parts[kind] = { list, info: r.info, names: r.names, extra: Object.fromEntries(list.filter((it) => it.extra).map((it) => [it.key, r.items[it.key]])) };
      return { row: id + '-' + kind, kind, title: course.title, section: classOf(course.title).section, teacher: course.teachers[0] || '', items: core, checks };
    });
    let stopped = null, judged = null, asked = null;
    if (rules.settings.open_files) {
      const max = rules.settings.largest_file_mb * 1048576;
      try {
        judged = await checkFiles({ ai: true, told: ([n, bad]) => { asked = [n, bad]; }, jobs: makeJobs(), rules, progress: say, pool, fetchFile: async (u) => { const f = await reader.file(u, max); if (f.data) prints[u] = await fingerprint(f.data).catch(() => ''); return f; } });
      } catch (e) { if (!(e instanceof SlateError)) console.error(e); stopped = e; }
    }
    if (!judged) judged = await explainOnly(makeJobs()).catch((e) => { console.error(e); return makeJobs(); });   // files Slate did not give us say nothing about the teacher's work
    kinds.forEach((k, i) => { parts[k].result = { items: { ...judged[i].items, ...parts[k].extra }, info: parts[k].info, names: parts[k].names }; });
    // showing or hiding a question paper or solution is the teacher's own choice, so no remark about it
    for (const k of kinds) for (const [key, it] of Object.entries(parts[k].result.items)) if (/^(MID|FIN)_[ps]$/.test(key)) { it.note = String(it.note || '').split('; ').filter((n) => !/should be hidden/.test(n)).join('; '); if (it.why) it.why = it.why.filter((w) => !/\bhide\b|should be hidden/i.test(w)); }
    // files that were saved although something did not fit stay "not completed" until they are replaced
    const all = (await chrome.storage.local.get('forced')).forced || {}, onSlate = new Set(course.items.map((x) => clean(x.name)));
    const forced = (all[id] || []).filter((f) => onSlate.has(f.item || f.file));
    for (const f of forced) for (const k of kinds) { const it = parts[k].result.items[f.key]; if (it && it.v !== 'No') { it.v = 'Invalid'; it.note = 'saved although it did not fit'; it.why = ['The file \u201c' + f.file + '\u201d was saved although something did not fit.', ...f.why]; } }
    const keepForced = async () => { const now = (await chrome.storage.local.get('forced')).forced || {}; await chrome.storage.local.set({ forced: { ...now, [id]: shown ? shown.forced : forced } }); };
    if (stopped) warnNote('The files could not be opened, so only the file names were checked. ' + (stopped instanceof SlateError ? problemText(stopped) : 'Please press the button again.'));
    if (asked && asked[1]) warnNote(asked[0] ? 'MehwarGPT did not answer ' + asked[1] + ' of ' + (asked[0] + asked[1]) + ' questions. Fixed rules were used there.' : 'MehwarGPT did not answer, so only fixed rules were used. Test your key at the top.');
    if (!course.gradesRead) warnNote('The marks of this course could not be read, so quizzes and assignments may show as not marked.');
    if (course.skipped.length) warnNote('These items could not be opened on Slate: ' + course.skipped.join(', '));
    const { part } = await chrome.storage.local.get('part');
    const saved = (part || {})[id];
    const { details } = await chrome.storage.local.get('details');
    shown = { details: details || {}, texts: {}, sent: new Set(), redraw: () => { if (shown) results(); }, go: (k) => { shown.kind = k; results(); }, list: L, ticked, prints, forced, keepForced, withAi: !!(asked && asked[0]), course, parts, kinds, rules, reader, section: (t) => classOf(t).section, changed: () => { $('check').textContent = 'Check again to see the new result'; }, kind: kinds.includes(saved) ? saved : kinds[0], at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), notes };
  } catch (e) {
    notes.push(h('p', { className: 'notice bad', textContent: problemText(e) }));
    if (!(e instanceof SlateError)) console.error(e);
  }
  busy = false; $('progress').hidden = true;
  showBanner($('banner')).catch(() => {});   // another one after every check
  if (shown) record('check', shown);
  if (shown) startAdding(shown, tab.id, problemText);   // first, because the list of results uses it
  await look();
  paint(notes);
}

// ------------------------------------------------------------ results
const slateLink = (row) => {
  const f = row.files.find((x) => x.id);
  if (f) return SLATE + '/mod/' + (f.module === 'file' ? 'folder' : f.module) + '/view.php?id=' + f.id;
  return SLATE + '/course/view.php?id=' + shown.course.courseId;
};
function flaw(row) {
  const tag = row.v === 'Yes' ? ['ok', 'Completed'] : row.v === 'No' ? ['no', 'Missing'] : ['wrong', 'Needs correction'];
  const li = h('li', { className: 'flaw' },
    h('div', { className: 'head' }, h('strong', { textContent: row.title }), h('span', { className: 'tag ' + tag[0], textContent: tag[1] })));
  li.dataset.key = row.key;
  const why = row.v === 'Yes' ? [] : (row.why || (row.note ? [cap(row.note) + '.'] : [])).filter((w) => !/normally uploaded at (the )?end/i.test(w));
  for (const w of why) li.append(h('p', { className: 'why', textContent: /not been decrypted/.test(w) ? w.replace(/: could not open.*$/, ' is locked with a password. Please upload it without a password.') : w }));
  if (row.v !== 'Yes' && !why.some((w) => /please|needs its own file|not been decrypted/i.test(w))) li.append(h('p', { className: 'fix', textContent: row.fix }));
  const url = slateLink(row);
  li.append(h('a', { href: url, textContent: row.files.some((x) => x.id) ? 'Open it on Slate' : 'Go to the course page', onclick: (e) => { e.preventDefault(); chrome.tabs.update(tab.id, { url }); } }));
  if (canAdd(row) && !/marked/.test(row.note || '')) {
    const go = h('button', { className: 'upload', textContent: row.v === 'Invalid' && !/_g$/.test(row.key) ? 'Upload the right file' : 'Upload now', onclick: () => choose(row) }), slot = h('ul');
    go.setAttribute('aria-label', go.textContent + ': ' + row.title); slot.dataset.slot = row.key;
    li.append(go, slot);
    // a file can also be dropped on the item itself
    li.ondragover = (e) => { e.preventDefault(); li.classList.add('aim'); }; li.ondragleave = (e) => { if (!li.contains(e.relatedTarget)) li.classList.remove('aim'); };
    li.ondrop = (e) => { e.preventDefault(); li.classList.remove('aim'); if (!e.dataTransfer.files.length) return; e.usedByItem = true; dropOn(row, [...e.dataTransfer.files]); };
  } else if (isText(row)) {
    const slot = h('div'), go = h('button', { className: 'upload', textContent: 'Write it now', onclick: () => { go.hidden = true; textForm(row, slot); const f = slot.querySelector('input, textarea'); if (f) f.focus(); } });
    li.append(go, slot);
  }
  return li;
}
const sums = () => Object.fromEntries(shown.kinds.map((k) => [k, counted(shown.rules, shown.parts[k].list, shown.parts[k].result.items, shown.list)]));
const partName = (k, s) => (k === 'lab' ? 'Lab ' : 'Lecture ') + s.done + ' of ' + s.total;
function score({ done, total }) {
  const bar = h('i'); bar.style.width = (total ? Math.round((100 * done) / total) : 0) + '%';
  return h('div', { className: 'score' }, h('b', { textContent: done + ' of ' + total }), ' items completed', h('div', { className: 'bar' }, bar),
    h('p', { textContent: done < total ? total - done + ' not completed' : 'Your folder is complete. Thank you!' }));
}
// a file has just been uploaded for this item (or taken back): only the numbers and its label change
function ticked(key) {
  const sum = sums(), box = document.querySelector('.score');
  if (box) box.replaceWith(score(sum[shown.kind]));
  document.querySelectorAll('.parts button').forEach((b, i) => { b.textContent = partName(shown.kinds[i], sum[shown.kinds[i]]); });
  const li = document.querySelector('li[data-key="' + key + '"]'), r = sum[shown.kind].rows.find((x) => x.key === key);
  if (!li || !r) return;
  const tag = li.querySelector('.tag'); [tag.className, tag.textContent] = r.v === 'Yes' ? ['tag ok', 'Completed'] : r.v === 'No' ? ['tag no', 'Missing'] : ['tag wrong', 'Needs correction'];
  li.classList.toggle('done', r.v === 'Yes');
  if (guide) { const b = document.querySelector('.nav button:last-child'); if (b && r.v === 'Yes') { b.textContent = 'Next step'; b.className = 'main'; } }
}
// one missing item at a time, for a folder that is still empty
let guide = null;
function steps(todo, sum) {
  const leave = h('button', { className: 'link', textContent: 'Show the full list', onclick: () => { guide = null; results(); } });
  if (!todo.length || guide.at >= todo.length) return [score(sum), h('div', { className: 'notice' }, h('strong', { textContent: 'That was the last step.' }), h('p', { textContent: 'Press \u201cCheck again\u201d to look at the whole folder.' })), leave];
  const row = todo[guide.at], go = (d) => { guide.at = Math.max(0, guide.at + d); results(); };
  return [score(sum), h('p', { className: 'fix', textContent: 'Step ' + (guide.at + 1) + ' of ' + todo.length + ' · ' + shown.rules.sections[row.section] }), h('ul', { className: 'step' }, flaw(row)),
    h('div', { className: 'nav' }, h('button', { className: 'small', textContent: 'Back', disabled: !guide.at, onclick: () => go(-1) }), h('button', { className: 'small', textContent: row.v === 'Yes' ? 'Next' : 'Skip for now', onclick: () => go(1) })), leave];
}
function results() {
  const { parts, kinds, rules, kind } = shown, sum = sums(), { rows } = sum[kind], out = [];
  if (kinds.length > 1) out.push(h('div', { className: 'parts' }, kinds.map((k) => {
    const b = h('button', { textContent: partName(k, sum[k]), onclick: async () => {
      shown.kind = k; results();
      const { part } = await chrome.storage.local.get('part');
      chrome.storage.local.set({ part: Object.assign({}, part, { [shown.course.courseId]: k }) });
    } });
    b.setAttribute('aria-pressed', String(k === kind));
    return b;
  })));
  out.push(score(sum[kind]));
  const hides = hideRows(seenByStudents()), named = Object.fromEntries(kinds.map((k) => [k, nameRows(k)]));
  if (!guide) out.push(...fixAll(hides, kinds.flatMap((k) => named[k]), kinds.flatMap((k) => sum[k].rows.filter((r) => r.v !== 'Yes'))));
  if (hides.length) out.push(h('h2', { textContent: 'Students can see these' }), h('ul', {}, hides.map((x) => x.li)));
  const names = nameList(named[kind]);
  if (names.length) out.push(h('h2', { className: 'big', textContent: 'Names to correct (' + parts[kind].result.names.filter((x) => !x.ok && !x.fixed).length + ')' }), ...names);
  const todo = rows.filter((r) => !/_nom$/.test(r.key) && (r.v !== 'Yes' || uploaded(r.key))), done = rows.filter((r) => !todo.includes(r) && r.v === 'Yes');
  if (todo.length > 3 && !guide && (sum[kind].done < sum[kind].total * 0.4)) out.push(h('div', { className: 'notice start' }, h('strong', { textContent: 'This folder is mostly empty.' }), h('p', { textContent: 'You can fill it one step at a time. You give the files, and each one goes to its place with the right name.' }), h('button', { className: 'main', textContent: 'Build it step by step', onclick: () => { guide = { at: 0 }; results(); $('result').scrollIntoView(); } })));
  if (guide) { $('result').replaceChildren(...steps(todo, sum[kind])); paintCards(); return; }
  if (todo.length) out.push(h('h2', { className: 'big', textContent: 'Not completed' }));
  for (const [key, name] of Object.entries(rules.sections)) {
    const mine = todo.filter((r) => r.section === key);
    if (mine.length) out.push(h('h3', { textContent: name }), h('ul', {}, mine.map(flaw)));
  }
  if (done.length) {
    done.sort((a, b) => !!b.look - !!a.look);
    out.push(h('details', { className: 'more', open: done.some((r) => r.look) }, h('summary', { textContent: 'Completed (' + done.length + ')' }),
      h('ul', {}, done.map((r) => h('li', {}, r.title, r.look ? h('span', { className: 'why warn', textContent: r.look }) : r.note && !/should be hidden/.test(r.note) ? h('span', { textContent: cap(r.note) }) : '')))));
  }
  $('result').replaceChildren(...out);
  paintCards();
}

// ------------------------------------------------------------ MehwarGPT key
async function keyLine(text, cls) {
  const k = await getKey();
  hasKey = !!k; $('nokey').hidden = hasKey || busy || !(here && here.courseId);
  $('aline').textContent = k ? 'MehwarGPT: connected with your key' : 'Add your MehwarGPT API key';
  $('ahave').hidden = !k; $('aadd').hidden = !!k;
  $('amsg').textContent = text || ''; $('amsg').className = 'why ' + (cls || '');
}
$('aform').onsubmit = async (e) => {
  e.preventDefault();
  const k = $('akey').value.trim(); if (!k) return;
  $('asave').disabled = true; $('amsg').className = 'why'; $('amsg').textContent = 'Testing the key';
  try { await testKey(k); await setKey(k); $('akey').value = ''; await keyLine('The key works. Files you add and every check now use MehwarGPT.', 'good'); } catch (x) { if (x.code === 'ANSWER') { await setKey(k); $('akey').value = ''; await keyLine('The key was accepted.', 'good'); } else await keyLine(x.message + ' The key was not saved.', 'bad'); }
  $('asave').disabled = false;
};
$('atest').onclick = async () => { $('amsg').className = 'why'; $('amsg').textContent = 'Testing the key'; try { await testKey(); await keyLine('MehwarGPT answered. The key works.', 'good'); } catch (x) { await keyLine(x.message, 'bad'); } };
$('aremove').onclick = async () => { await setKey(''); await keyLine('The key was removed from this Chrome.'); };
keyLine();

// ------------------------------------------------------------ buttons and tab changes
$('check').onclick = check;
$('reload').onclick = async () => { showBanner($('banner'), true).catch(() => {}); await getRules(); shown = null; paint(); };
$('test').onchange = async () => { await chrome.storage.local.set({ useTest: $('test').checked }); await getRules(); shown = null; paint(); };
$('pick').onclick = () => $('file').click();
$('stop').onclick = async () => { await stopLocalFile(); await getRules(); shown = null; paint(); };
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f) return;
  try { await useLocalFile(await f.text()); await getRules(); shown = null; paint(); } catch (e) { paint([h('p', { className: 'notice bad', textContent: 'These rules were not used. ' + e.message })]); }
};
// ------------------------------------------------------------ bell and settings
const sheet = (id, open) => { for (const [s, b] of [['inbox', 'bell'], ['settings', 'gear']]) { const on = s === id && open; $(s).hidden = !on; $(b).setAttribute('aria-expanded', String(on)); } if (open) window.scrollTo(0, 0); };
async function letters() {
  const all = inbox(await chrome.storage.local.get(['notices', 'changes', 'settings', 'read'])), n = all.filter((x) => x.unread).length;
  $('count').hidden = !n; $('count').textContent = n; $('bell').setAttribute('aria-label', n ? 'Notifications, ' + n + ' new' : 'Notifications');
  $('letters').replaceChildren(...(all.length ? all.map((x) => h('li', { className: x.unread ? 'new' : '' }, h('strong', { textContent: x.title }), h('span', { className: 'fix', textContent: sayDate(x.date) }), h('p', { textContent: x.text }), x.link ? h('a', { href: x.link, target: '_blank', rel: 'noopener', textContent: x.go || 'Open the link' }) : '')) : [h('li', { textContent: 'Nothing new.' })]));
  return all;
}
$('bell').onclick = async () => { const open = $('inbox').hidden; sheet('inbox', open); if (open) { const all = await letters(); await markRead(all.map((x) => x.id)); $('count').hidden = true; } };
$('gear').onclick = () => sheet('settings', $('settings').hidden);
$('nokey').onclick = () => { sheet('settings', true); $('akey').focus(); };
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => sheet(b.dataset.close, false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet('', false); });
chrome.storage.local.get('quiet').then(({ quiet }) => { $('popups').checked = !quiet; });
$('popups').onchange = () => chrome.storage.local.set({ quiet: !$('popups').checked });
chrome.storage.onChanged.addListener(async (c, area) => {   // the half-hourly look found something while the panel is open
  if (area !== 'local' || busy) return;
  if (c.notices || c.changes || c.settings) letters();
  if (c.list && list && c.list.newValue.updated !== list.updated) { list = c.list.newValue; if (!busyAdding() && !busyNaming()) paint(); }
});
chrome.tabs.onActivated.addListener((i) => { if (i.windowId === winId) look(); });
chrome.tabs.onUpdated.addListener((id, info, t) => { if (t.active && t.windowId === winId && (info.status === 'complete' || info.url)) look(); });
showBanner($('banner')).catch((e) => console.error(e));
(async () => { winId = (await chrome.windows.getCurrent()).id; await getRules(); await look(); warmUp(); })();
