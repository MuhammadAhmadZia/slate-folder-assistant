// The official nomenclature. Every name comes from the team's list (slate-list.csv in the repository), nothing is fixed here.
// Capitals, spaces, dots, dashes and underscores do not matter; the words, numbers and dates do.
import { classOf } from './engine.js';

const two = (n) => String(n).padStart(2, '0');
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
export const extension = (s) => (String(s).match(/\.(pdf|docx?|pptx?|xlsx?|xlsm|csv|zip|rar|7z|png|jpe?g|txt|html?|cpp|c|java|py|ipynb|sql|asm|mp4|odt|ods|odp|rtf|heic|webp)$/i) || [''])[0];
const SMALL = /^(and|the|of|a|an|in|to|for)$/;
export function tokens(s) {
  return decode(s).toLowerCase().replace(/[’']s\b/g, 's').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\bmid ?terms?\b/g, 'midterm').replace(/\bfinal ?terms?\b/g, 'finalterm').replace(/\b([ap]) m\b/g, '$1m').trim().split(' ').filter((w) => w && !SMALL.test(w)).map((w) => (/^\d+$/.test(w) ? String(+w) : w.length > 3 ? w.replace(/s$/, '') : w));
}
// one typing slip is forgiven in words of six letters or more
function near(a, b) {
  if (a === b) return true;
  if (/\d/.test(a + b) || a.length < 6 || b.length < 6 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

// ---- what a course is called
const bare = (title) => decode(title).replace(/\s*[-–]\s*(BS|MS|PhD|ADP)[A-Z]*[\s-]*\d.*$/i, '').replace(/\s*\((theory|lab|re-?take|re-?)\)\s*/ig, ' ').replace(/\s+/g, ' ').trim();
export const subject = bare;
function subjectForms(title) {
  const full = tokens(bare(title)), noNote = tokens(bare(title).replace(/\(.*?\)/g, ' ')), noLab = noNote.filter((w) => w !== 'lab');
  return [full, noNote, noLab].filter((x, i, a) => x.length && a.findIndex((y) => y.join() === x.join()) === i).sort((a, b) => b.length - a.length);
}
// OOP, DLD, PDC, COAL: letters of the name in their order, the first one starting a word
function shortForm(w, title) {
  if (!/^[a-z]{2,6}$/.test(w)) return false;
  const words = decode(title).toLowerCase().replace(/\(.*?\)/g, ' ').split(/[^a-z]+/).filter(Boolean), all = words.join('');
  if (!words.some((x) => x[0] === w[0])) return false;
  let i = 0; for (const c of all) if (c === w[i]) i++;
  if (i < w.length) return false;
  const starts = words.map((x) => x[0]).join('');   // most letters must start words
  let k = 0; for (const c of starts) if (c === w[k]) k++;
  return k >= Math.min(w.length, Math.max(2, w.length - 1));
}

// ---- words in square brackets
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/;
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4 };
export const FIELDS = {
  'Subject name': 'subject', Batch: 'batch', Section: 'section', 'Assigned date': 'given', 'Due date': 'due', 'Held date': 'date', 'Lecture date': 'date', Time: 'time', Minutes: 'minutes', Number: 'no', Week: 'week', 'Best / Average / Worst': 'sample',
};
const parts = (t) => (/^\s*\*/.test(t) ? [{ any: true }] : []).concat(String(t).split(/(\[[^\]]+\])/).filter(Boolean).map((x) => (/^\[/.test(x) ? { field: FIELDS[x.slice(1, -1).trim()] || '?' } : { words: tokens(x) })).flatMap((x) => (x.words ? x.words.map((w) => ({ word: w })) : [x])));
export const unknownFields = (t) => [...String(t).matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim()).filter((x) => !FIELDS[x]);

// how many of the words from position i this field can take
function take(field, w, i, ctx) {
  const out = [], n = (k) => /^\d+$/.test(w[k] || '') ? +w[k] : NaN;
  if (field === 'subject') {
    for (const f of ctx.subjects) if (f.every((x, k) => near(x, w[i + k] || ''))) out.push(f.length);
    if (shortForm(w[i] || '', ctx.title)) out.push(1);
    if (/^[a-z]$/.test(w[i] || '') || shortForm((w[i] || '') + (w[i + 1] || ''), ctx.title)) out.push(2);
  } else if (['given', 'due', 'date'].includes(field)) {
    if (n(i) >= 1 && n(i) <= 31 && n(i + 1) >= 1 && n(i + 1) <= 12 && (n(i + 2) > 2000 || (n(i + 2) >= 20 && n(i + 2) < 40))) out.push(3);
    if (n(i) >= 1 && n(i) <= 31 && MONTH.test(w[i + 1] || '')) out.push(n(i + 2) >= 20 ? 3 : 0);
    if (n(i) <= 31 && n(i + 1) <= 31 && n(i + 2) <= 12 && n(i + 3) > 2000) out.push(4);   // 03/04-09-2026
    if (n(i) <= 31 && n(i + 1) <= 12 && n(i + 2) > 2000 && n(i + 3) <= 31 && n(i + 4) <= 12 && n(i + 5) > 2000) out.push(6);
    if (n(i) > 2000 && n(i + 1) <= 12 && n(i + 2) <= 31) out.push(3);
  } else if (field === 'time') {
    if (n(i) <= 23) { if (n(i + 1) <= 59) { if (/^[ap]m$/.test(w[i + 2] || '')) out.push(3); out.push(2); } if (/^[ap]m$/.test(w[i + 1] || '')) out.push(2); }
  } else if (field === 'minutes' || field === 'week') { if (n(i) >= 1) out.push(1); } else if (field === 'no') { if ((n(i) >= 1 && n(i) <= 20) || ROMAN[w[i]]) out.push(1); } else if (field === 'batch') {
    const t = ctx.batch; if (t.every((x, k) => x === w[i + k])) out.push(t.length); if (w[i] === t[0] && n(i + 1) === +t[1] - 2000) out.push(2);
  } else if (field === 'section') {
    const s = ctx.section; for (const f of [s, s.slice(1), ctx.program.concat(s)]) if (f.length && f.every((x, k) => x === w[i + k])) out.push(f.length);
  } else if (field === 'sample') {
    if (/^(best|average|worst|avg|lowest|highest|maximum|minimum)$/.test(w[i] || '')) { out.push(1); if (/^(best|average|worst)$/.test(w[i + 1] || '') && /^(best|average|worst)$/.test(w[i + 2] || '')) out.unshift(3); }
  }
  return out.filter(Boolean);
}
export function context(rules, title) {
  const c = classOf(title);
  return { title: bare(title), subjects: subjectForms(title), batch: tokens(rules.semester.name), section: c.code ? tokens(c.code) : [], program: c.program ? [c.program.toLowerCase()] : [] };
}
// Does the name follow the pattern? Words after the pattern (such as "CLO-2") are allowed.
export function follows(pattern, name, ctx) {
  const p = parts(pattern), w = tokens(String(name).slice(0, String(name).length - extension(name).length));
  const free = p.length && p[0].any; if (free) p.shift();
  const go = (a, b) => {
    if (a === p.length) return true;
    if (b >= w.length) return false;
    const x = p[a];
    if (x.word !== undefined) return near(x.word, w[b]) && go(a + 1, b + 1);
    return take(x.field, w, b, ctx).some((k) => go(a + 1, b + k));
  };
  if (free) return w.some((_, i) => go(0, i));   // "*" in front: other words may come first
  return go(0, 0);
}

// ---- writing the right name
const day = (d) => (d ? d.split('-').reverse().join('-') : '');
const clock = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return two(h % 12 || 12) + ':' + two(m) + (h < 12 ? ' A.M.' : ' P.M.'); };
// x: { given, due, date, time, minutes, no, week, sample }. Returns the name and the fields that are not known.
export function fill(pattern, rules, title, x) {
  const c = classOf(title), v = { subject: bare(title), batch: rules.semester.name.replace(' ', '-'), section: c.code, given: day(x.given), due: day(x.due), date: day(x.date), time: clock(x.time), minutes: x.minutes || '', no: x.no ? two(+x.no) : '', week: x.week ? two(+x.week) : '', sample: x.sample || '' };
  const missing = [];
  const name = String(pattern).replace(/\[([^\]]+)\]/g, (_, k) => { const f = FIELDS[k.trim()]; if (!v[f]) { if (!missing.includes(f)) missing.push(f); return '…'; } return v[f]; }).replace(/\s{2,}/g, ' ').trim();
  return { name, missing };
}
export const forFile = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 180);
export const pad = two;
