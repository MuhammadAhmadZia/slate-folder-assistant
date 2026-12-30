// Compares every folder and file of the course with the official names of the team's list, and works out the right name.
import { normalizer, classOf } from './engine.js';
import { context, follows, fill, tokens, extension, forFile, FIELDS } from './names.js';
import { readDate, readTime, weekOf, inSemester } from './facts.js';

const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"');
// the date in a name; a full year is looked for first, and of "03/04-09-2026" the last day counts
export function dateIn(s) {
  const m = String(s).match(/(?<!\d)(\d{1,2})\s?[-/. ]\s?(\d{1,2})\s?[-/. ]\s?(20\d\d)(?!\d)/);
  return (m && readDate(m[1] + '-' + m[2] + '-' + m[3])) || readDate(s);
}
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, one: 1, two: 2, three: 3, four: 4 };
const num = (n, word) => { const m = n.match(new RegExp('\\b' + word + '[a-z]* ?(?:no|number|#|held)? ?0?(\\d{1,2}|iv|i{1,3}|one|two|three|four)(?!\\d)\\b')) || (word === 'quiz' ? n.match(/\bq ?0?([1-9])\b/) : word === 'assignment' ? n.match(/\ba ?0?([1-9])\b(?= (?:solution|sample|best|worst|average))/) : null); if (!m) return 0; const k = ROMAN[m[1]] || +m[1]; return k > 0 && k <= 12 ? k : 0; };
export const ROLES = { paper: 'Question paper', solution: 'Solution', both: 'Question paper and solution in one file', Best: 'Best checked copy', Average: 'Average checked copy', Worst: 'Worst checked copy', 'Best, Average, Worst': 'All 3 checked copies in one file', marks: 'Marks' };

// A pattern for number 1 also serves for number 5: "_01" becomes "_05".
const withNo = (p, n) => p.replace(/(^|[^\d])0?1(?!\d)/, (_, a) => a + String(n).padStart(2, '0'));

export function nameCheck(course, kinds, rules, list) {
  const norm = normalizer(rules), ctx = context(rules, course.title), shell = /\blab\b/i.test(course.title), theory = kinds.includes('theory'), hasLab = kinds.includes('lab');
  const R = (k) => new RegExp([rules.patterns[k], ...(rules.also_accept[k] || []).map((w) => '\\b' + w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b')].join('|'));
  const re = Object.fromEntries(['mid_term', 'final_term', 'solution', 'sap_result', 'excel_result', 'outcomes_assessment', 'past_papers', 'obe_report'].map((k) => [k, R(k)]));
  const letters = 'abcdefghij'.split(''), own = (kind) => letters.map((l) => [l, R('file_' + l + '_' + kind)]);
  const rx = { theory: own('theory'), lab: own('lab') };
  const items = course.items, isLab = (x) => hasLab && (shell || /\blab(s|oratory)?\b|\blab ?\d/.test(norm(x.name)) || /\blab(s|oratory)?\b/.test(norm(x.parent || '')));
  const topName = (x) => String(x.parent || '').split(' / ')[0], kids = (f) => items.filter((y) => y.module === 'file' && y.sectionNumber === f.sectionNumber && topName(y) === f.name);
  const parentOf = (x) => items.find((f) => f.module !== 'file' && f.name === topName(x) && f.sectionNumber === x.sectionNumber);
  const isMid = (n) => re.mid_term.test(n) && !/\b(pre|post|before|after) ?mid/.test(n), isFinal = (n) => (re.final_term.test(n) || /^finals?( folder| exam| paper)?$/.test(n)) && !/\b(pre|post|before|after) ?final/.test(n);
  const LECT = /\b(lec|lecture|week|notes?|slides?|chapter|ch|handouts?|topic)\b|\blec ?\d|\bweek ?\d/;

  const role = (n, sib) => {
    n = n.replace(/\bq ?0?\d ?([abw])\b/, 'x $1');
    const more = sib.length > 1 && sib.some((s) => /\b(worst|wst|wt|avg|average|ag)\b/.test(s));   // "BST" and "BT" mean best only beside the other two
    let b = /\b(best|bets|highest|maximum|max)\b/.test(n) || (more && /\b(bst|bt|good|top)\b/.test(n)), w = /\b(worst|wrost|wrst|lowest|minimum|min|poor)\b|\bbelow (avg|average)\b/.test(n) || (more && /\b(wst|wrt|wt|bad)\b/.test(n)), a = /\b(average|avg|avrg|avarage)\b/.test(n) || (more && /\bag\b/.test(n));
    if (w && a && !b) a = false;
    if ((b && w) || /\bbaw\b/.test(n)) return 'Best, Average, Worst';
    if (b) return 'Best'; if (w) return 'Worst'; if (a) return 'Average';
    const one = n.match(/(?:^| )([abw]) ?\d?$/); if (one && sib.filter((s) => /(?:^| )[abw] ?\d?$/.test(s)).length >= 3) return { a: 'Average', b: 'Best', w: 'Worst' }[one[1]];
    if (/\b(graded|samples?|checked)\b/.test(n)) return sib.filter((s) => /\b(graded|samples?|checked)\b/.test(s)).length > 1 ? '' : 'Best, Average, Worst';
    if (re.solution.test(n)) return /\b(with|and|n) (its )?(solutions?|answers?|key)\b/.test(n) || /\b(question|paper|copy)s?\b.*\b(solution|answer)/.test(n) && !/^(solution|answer)/.test(n) && /\b(question paper|questions?|copy)\b/.test(n) ? 'both' : 'solution';
    if (/\b(marks?|marksheets?|results?|award|grades?|gradesheet)\b/.test(n)) return 'marks';
    return /\b(papers?|questions?|copy|exam|quiz ?\d*|assignment ?\d*|qp|midterm|final)\b/.test(n) || /\bmid\b/.test(n) ? 'paper' : '';
  };
  const code = (set, n, r) => {
    if (r === 'both') return { mid: 'F_mid_both', final: 'F_final_both', quiz: 'F_quiz_both' }[set] || '';
    const s = { paper: 'p', solution: 's', marks: 'm' }[r] || 'g';
    if (set === 'mid') return r === 'marks' ? '' : 'MID_' + s; if (set === 'final') return r === 'marks' ? 'SAP' : 'FIN_' + s;
    if (set === 'quiz') return r === 'paper' ? 'F_quiz_paper' : 'Q' + Math.min(n || 1, 4) + '_' + s;
    return r === 'paper' ? '' : 'A' + Math.min(n || 1, 4) + '_' + s;
  };

  // what this item is: { code, set, no, sample } or null when the nomenclature says nothing about it
  function what(x) {
    const n = norm(x.name), file = x.module === 'file', top = x.sectionNumber === 0, lab = isLab(x);
    if (re.past_papers.test(n) || re.past_papers.test(norm(x.parent || ''))) return null;
    const up = file ? parentOf(x) : null, box = up && up.module === 'folder' ? what(up) : null;
    if (file && up && up.module !== 'folder') return null;   // a file attached to an activity
    const lettered = (kind) => { const l = (n.match(/^([a-j]) /) || [])[1], hit = rx[kind].filter(([, r]) => r.test(n)); if (l) return l; return hit.length === 1 ? hit[0][0] : ''; };
    if (x.module === 'folder' && top) {
      const k = kids(x), many = k.filter((f) => /^[a-j][\s._)-]/i.test(f.name)).length;
      if (/\b(quiz|assignment|mid ?term|announcement|student|attendance)\b/.test(n)) return null;
      if (lab && (many >= 1 || /\b(lab|folder)\b/.test(n))) return { code: 'F_lab', set: 'lab' };
      if (theory && !lab && (many >= 2 || /\btheory\b/.test(n) || /\b(course|slate) folder\b/.test(n))) return { code: 'F_theory', set: 'theory' };
      return null;
    }
    if (box && (box.code === 'F_theory' || box.code === 'F_lab')) {
      const kind = box.code === 'F_lab' ? 'lab' : 'theory', l = lettered(kind); if (!l) return null;
      const key = (kind === 'lab' ? 'L_' : 'T_') + l;
      const hit = rx[kind].filter(([, r]) => r.test(n)).map((h) => h[0]);
      return { code: key, set: kind, letter: l, other: hit.length === 1 && hit[0] !== l && /^[a-j] /.test(n) ? hit[0] : '' };
    }
    if (box && box.code === 'LEC') return null;
    if (top && !file) { const kind = lab ? 'lab' : 'theory', l = /^[a-j][\s._)-]/i.test(x.name) ? lettered(kind) : ''; return l && kinds.includes(kind) ? { code: (lab ? 'L_' : 'T_') + l, set: kind, letter: l } : re.obe_report.test(n) ? { code: lab ? 'L_obe' : 'T_obe' } : null; }
    const act = x.module === 'assign' || x.module === 'quiz', sib = file ? items.filter((y) => y.module === 'file' && y.parent === x.parent && y.sectionNumber === x.sectionNumber).map((y) => norm(y.name)) : [n];
    const all = n + ' ' + (box ? '' : norm(x.parent || ''));
    if (!box && !act && theory && !lab) for (const [k, c] of [['excel_result', 'XLS'], ['outcomes_assessment', 'OUT'], ['sap_result', 'SAP']]) if (re[k].test(n)) return isMid(n) ? null : { code: c, set: 'results' };
    if (lab && !(box && ['mid', 'final'].includes(box.set))) {
      if (act && /\b(quiz|mid|final|project|viva)\b/.test(n) && !/\b(task|assignment)\b/.test(n)) return null;
      if (act) return { code: 'LT1_q', set: 'labtask', no: num(n, 'task') || num(n, 'assignment') || num(n, 'lab') };
      return null;
    }
    if (!theory) return null;
    const q = num(all, 'quiz'), a = num(all, 'assignment'), isQ = /\bquiz/.test(all), isA = /\bassignment/.test(all);
    let set = isQ ? 'quiz' : isA ? 'assignment' : isMid(all) ? 'mid' : isFinal(all) && !/\bproject\b/.test(all) ? 'final' : box && ['quiz', 'assignment', 'mid', 'final'].includes(box.set) ? box.set : '';
    const no = set === 'quiz' ? q || (box && box.no) || 0 : set === 'assignment' ? a || (box && box.no) || 0 : 0;
    if (act) {
      if (set === 'quiz') return { code: 'Q' + Math.min(no || 1, 4) + '_q', set, no };
      if (/\bproject\b/.test(n) && !isA) return /proposal|registration|group|report|presentation|deliverable|phase/.test(n) ? null : { code: 'A4_q', set: 'assignment', no: 4, project: true };
      if (set === 'assignment') return { code: 'A' + Math.min(no || 1, 4) + '_q', set, no };
      return null;
    }
    if (x.module === 'folder') {
      if (set) return { code: { quiz: 'F_quiz', assignment: 'F_assignment', mid: 'F_mid', final: 'F_final' }[set], set, no };
      return LECT.test(n) ? { code: 'LEC', set: 'lecture' } : null;
    }
    if (set) {
      const sub = file && / \/ /.test(x.parent) ? norm(x.parent.split(' / ').slice(1).join(' ')) : '', r = role(n, sib) || (/\.(xlsx?|xlsm|csv)$/i.test(x.name) ? 'marks' : '') || (sub ? role(sub, [sub]) : '');
      if (!r && !file) return null;
      if (!r) return { code: '', set, no, choose: true };
      const c = code(set, no, r); return c ? { code: c, set, no, role: r, caption: c === 'F_quiz_paper' && !file, sample: /Best|Average|Worst/.test(r) ? r : '' } : null;
    }
    if (!file && LECT.test(n) && !/\b(outline|schedule|plan|policy)\b/.test(n)) return { code: 'LEC', set: 'lecture' };
    return null;
  }

  // what is known for writing the right name: from the name, from Slate itself, from the same quiz elsewhere
  const cut = (s) => { const m = s.replace(/_/g, ' ').match(/\b(due|submission|submit|last date|deadline)\b/i); return m ? [s.slice(0, m.index), s.slice(m.index)] : [s, '']; };
  const quizDay = {};
  for (const x of items) if (['quiz', 'assign', 'folder'].includes(x.module)) { const n = norm(x.name); if (/\bquiz/.test(n) && num(n, 'quiz')) { const k = num(n, 'quiz'), d = dateIn(decode(x.name)), o = quizDay[k] = quizDay[k] || {}; o.date = o.date || d; const t = readTime(decode(x.name).replace(/time\s*=?\s*\d+/i, '')); o.time = o.time || t; o.minutes = o.minutes || +((decode(x.name).match(/(\d{1,3})\s*[- ]?min/i) || [])[1] || 0); } }
  function known(x, w) {
    const s = decode(x.name), info = (course.assignInfo || {})[x.id] || {}, v = {};
    if (w.set === 'quiz') { const o = quizDay[w.no] || {}; v.date = dateIn(s) || o.date || ''; v.time = readTime(s.replace(/time\s*=?\s*\d+/i, '')) || o.time || ''; v.minutes = +((s.match(/(\d{1,3})\s*[- ]?min/i) || [])[1] || 0) || o.minutes || ''; }
    if (['assignment', 'labtask'].includes(w.set)) { const [p, q] = cut(s); v.due = dateIn(q) || (info.due || ''); v.given = dateIn(p) || (info.opened && info.opened <= (v.due || '9') ? info.opened : '') || ''; }
    if (w.set === 'lecture') { v.date = dateIn(s); v.week = +((norm(s).match(/\bweek ?(?:no ?)?0?(\d{1,2})(?!\d)/) || [])[1] || 0) || weekOf(course, rules, v.date) || x.sectionNumber; }
    // a slip in the year is corrected: 30-09-2025 in Fall 2026
    for (const k of ['date', 'given', 'due']) if (v[k] && !inSemester(rules, v[k])) { const y = +rules.semester.first_day.slice(0, 4), t = [y, y + 1].map((n) => n + v[k].slice(4)).find((d) => inSemester(rules, d)); v[k] = t || ''; }
    v.no = w.no || ''; v.sample = w.sample || '';
    return v;
  }
  function patterns(w) {
    const it = list.items[w.code]; if (!it || !it.name) return [];
    const n = w.no > 4 ? w.no : 0, src = n ? list.items[w.code.replace(/^([AQ])\d/, '$11')] : it;
    // a quiz put on the page as a file or link may carry the caption of the quiz
    const more = w.caption && list.items.F_quiz ? [list.items.F_quiz.name, ...list.items.F_quiz.also] : [];
    return [src.name, ...src.also, ...more].map((p) => (n ? withNo(p, n) : p));
  }
  function suggest(x, w, extra) {
    const all = patterns(w); if (!all.length) return null;
    const v = Object.assign(known(x, w), extra || {}), have = new Set(tokens(decode(x.name))), first = new Set(tokens(all[0]));
    // another accepted form is offered only when the name already looks like it, or when it needs less that nobody knows
    const only = /^F_(quiz|assignment|mid|final)$/.test(w.code) ? [[/\b(samples?|graded)\b/, /^graded/i], [/\bsolutions?\b/, /^solution/i], [/\b(results?|marks?)\b/, /^result/i]].filter(([r]) => r.test(normalizer(rules)(x.name))) : [];
    const kindOf = only.length === 1 ? all.find((p) => only[0][1].test(p)) : null;   // "Quiz 2 samples" stays a folder of samples
    const list2 = (kindOf ? [kindOf] : all).filter((p, i) => !/^\s*\*/.test(p) && !(/in class/i.test(p) && !/\b(class|physical)/i.test(decode(x.name))) && (!i || tokens(p.replace(/\[[^\]]+\]/g, ' ')).filter((t) => t.length > 4 && !first.has(t)).every((t) => (t === 'clas' || t === 'class' ? /\b(class|physical)/i.test(decode(x.name)) : have.has(t))))).map((p) => fill(!w.no && /^[AQ]\d_q$/.test(w.code) ? p.replace(/0?\d(?=\s*\()/, '[Number]') : p, rules, course.title, v));
    const best = list2.reduce((a, b) => (b.missing.length < a.missing.length ? b : a));
    const isFile = x.module === 'file';
    return { name: isFile ? forFile(best.name) + extension(x.name) : best.name, missing: best.missing, values: v };
  }

  // a file of another semester or section is never offered a new name: it has to be replaced
  function foreign(x) {
    const s = decode(x.name), c = classOf(course.title), dated = dateIn(s) && inSemester(rules, dateIn(s));
    const term = [...s.matchAll(/(?<![a-z])(spring|summer|fall|sp|fa)[\s\-_,'’]*(20\d\d|\d\d)(?!\d)/ig)].map((m) => ({ s: 'Spring', u: 'Summer', f: 'Fall' }[/^su/i.test(m[1]) ? 'u' : m[1][0].toLowerCase()]) + ' ' + (m[2].length === 2 ? '20' + m[2] : m[2]));
    if (term.length && !dated && !term.includes(rules.semester.name)) return 'The name says ' + term[0] + ', but this course is ' + rules.semester.name + '. Please upload the right file.';
    const codes = [...s.matchAll(/(?:BSCS|BSCBS|MSCS|BSSE|BSIT|PDC)[\s_-]*(\d)[\s_-]?([A-Q])(?![a-z])/ig)].map((m) => m[1] + m[2].toUpperCase());
    if (c.code && codes.length && !codes.includes(c.code)) return 'The name says section ' + codes[0] + ', but this is ' + c.code + '. Please upload the right file.';
    return '';
  }
  const out = [];
  const found = items.filter((x) => x.module !== 'label' && x.module !== 'forum').map((x) => [x, what(x)]).filter((p) => p[1]);
  for (const [x, w] of found) {
    if (w.choose) { out.push({ item: x, what: w, ok: false, choose: true, suggest: (r) => { const c = code(w.set, w.no, r); return c ? suggest(x, { ...w, code: c, role: r, sample: /Best|Average|Worst/.test(r) ? r : '' }) : null; } }); continue; }
    const pats = patterns(w); if (!pats.length) continue;
    const noNumber = /^[AQ]\d_q$/.test(w.code) && !w.no;
    const v0 = known(x, w), s0 = decode(x.name), slip = [dateIn(s0)].filter((d) => d && !inSemester(rules, d)).length > 0;
    const old = (x.module === 'file' || w.set === 'results' ? foreign(x) : '') || (w.other ? 'The letter “' + w.letter + '.” is for ' + list.items[w.code].title.slice(3).toLowerCase() + ', but the words say ' + list.items[w.code.slice(0, 2) + w.other].title.slice(3).toLowerCase() + '. Please check the file.' : '');
    const ok = !noNumber && !slip && !old && pats.some((p) => follows(p, x.name, ctx));
    if (!ok && w.letter && 'f' === w.letter.replace('g', w.set === 'lab' ? 'f' : 'g') && found.some(([y, z]) => y !== x && z.code === w.code && patterns(z).some((p) => follows(p, y.name, ctx)))) continue;   // more books beside the list
    out.push({ item: x, what: w, ok, old, slip, kind: w.set === 'lab' || w.set === 'labtask' ? 'lab' : 'theory', suggest: (extra) => suggest(x, w, extra) });
  }
  // two files of one folder (or two folders of one week) must not get the same name
  const taken = new Set(items.map((x) => x.sectionNumber + '|' + (x.parent || '') + '|' + decode(x.name).toLowerCase())), key = (x, n) => x.sectionNumber + '|' + (x.parent || '') + '|' + n.toLowerCase();
  for (const o of out) if (!o.ok && (o.item.module === 'file' || o.item.module === 'folder')) {
    const raw = o.suggest; let mine = '';
    o.suggest = (extra) => {
      const s = raw(extra); if (!s) return s;
      const e = o.item.module === 'file' ? extension(s.name) : '', stem = s.name.slice(0, s.name.length - e.length);
      if (mine) taken.delete(mine);
      for (let k = 1; k < 40; k++) { const n = k === 1 ? s.name : stem + '_' + k + e, id = key(o.item, n); if (!taken.has(id) || n === decode(o.item.name)) { if (!s.missing.length) { taken.add(id); mine = id; } return Object.assign(s, { name: n }); } }
      return s;
    };
  }
  return out;
}
// The right name for something new: the official form, or the accepted form that needs less when a date or time is not known.
export function newName(rules, list, title, code, x, file) {
  const it = list.items[code]; if (!it || !it.name) return { name: '', missing: [] };
  const all = [it.name, ...it.also.filter((p) => !/^\s*\*/.test(p) && !/project|slide|handout|weekly/i.test(p) && !/^(solution|result|graded|copy)/i.test(p))].map((p) => fill(p, rules, title, x || {}));
  const best = all[0].missing.length ? all.reduce((a, b) => (b.missing.length < a.missing.length ? b : a)) : all[0];
  return file ? { name: forFile(best.name), missing: best.missing } : best;
}
export const fieldLabel = { given: 'Given on', due: 'Last date', date: 'Date', time: 'Start time', minutes: 'Minutes', no: 'Number', week: 'Week', sample: 'Which copy' };
export { FIELDS, classOf };
