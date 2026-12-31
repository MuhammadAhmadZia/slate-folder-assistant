// Decides where a file belongs and what it should be called. No AI: the words of the online rules decide, and the teacher can change everything.
import { normalizer, checklist, classOf, hasLabItems } from './engine.js';
import { weekOf, readTime } from './facts.js';
import { newName, dateIn } from './nomen.js';

const two = (n) => String(n).padStart(2, '0');
const ROLES = [['paper', 'question paper'], ['solution', 'solution'], ['best', 'best checked copy'], ['average', 'average checked copy'], ['worst', 'worst checked copy'], ['samples', 'all 3 checked copies in one file'], ['marks', 'marks sheet']];
const LETTERS = 'abcdefghij'.split('');
const re = (rules, k) => new RegExp([rules.patterns[k], ...(rules.also_accept[k] || []).map((w) => '\\b' + w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b')].join('|'));
const num = (n, word) => { const m = n.match(new RegExp('\\b' + word + '[a-z]* ?(?:no ?|number ?|# ?)?0?([1-9])\\b')); return m ? +m[1] : 0; };

export const shortName = (title) => {
  const t = title.replace(/\s*-\s*(BS|MS|PhD)[A-Z]*[\s-]*\d.*$/i, '').replace(/\(.*?\)/g, ' ').trim();
  const w = t.split(/[\s-]+/).filter((x) => /[a-z]/i.test(x) && !/^(and|of|the|to|in|for|with|on|a|lab)$/i.test(x));
  return w.length > 1 ? w.map((x) => x[0].toUpperCase()).join('').slice(0, 6) : (w[0] || 'Course').slice(0, 12);
};

export function places(rules, course, kinds) {
  const out = [];
  if (kinds.includes('theory')) {
    for (const n of [1, 2, 3, 4]) out.push({ id: 'A' + n, group: 'Assignments', label: 'Assignment ' + n + ' (new, for students)', type: 'assign', n, key: 'A' + n + '_q', kind: 'theory' });
    for (const n of [1, 2, 3, 4]) for (const [role, what] of ROLES) if (role !== 'paper') out.push({ id: 'A' + n + role, group: 'Assignments', label: 'Assignment ' + n + ': ' + what, type: 'file', set: 'assignment', n, role, kind: 'theory' });
    for (const n of [1, 2, 3, 4]) for (const [role, what] of ROLES) out.push({ id: 'Q' + n + role, group: 'Quizzes', label: 'Quiz ' + n + ': ' + what, type: 'file', set: 'quiz', n, role, kind: 'theory' });
    out.push({ id: 'LEC', group: 'Lecture material', label: 'Lecture material of a week', type: 'lecture', key: 'LEC', kind: 'theory' });
    for (const [role, what] of ROLES) if (role !== 'marks') out.push({ id: 'MID' + role, group: 'Mid-term', label: 'Mid-term: ' + what, type: 'file', set: 'mid', role, kind: 'theory' });
    for (const [role, what] of ROLES) if (role !== 'marks') out.push({ id: 'FIN' + role, group: 'Final term', label: 'Final term: ' + what, type: 'file', set: 'final', role, kind: 'theory' });
  }
  // results and reports are items of their own, hidden at first because they hold students' marks
  const item = (id, key, group, label, name, kind, more) => out.push(Object.assign({ id, key, group, label, type: 'item', name, kind }, more));
  if (kinds.includes('theory')) {
    item('FINmarks', 'SAP', 'Results', 'SAP result', 'final_marks', 'theory');
    item('XLS', 'XLS', 'Results', 'Detailed Excel result', 'excel_result', 'theory');
    item('OUT', 'OUT', 'Results', 'Outcomes assessment', 'outcomes_assessment', 'theory');
    item('T_obe', 'T_obe', 'Results', 'OBE report', 'obe_report', 'theory');
  }
  if (kinds.includes('lab')) {
    item('L_obe', 'L_obe', 'Lab', 'Lab: OBE report', 'obe_report', 'lab');
    item('L_samples', 'L_samples', 'Lab', 'Lab: checked samples', '', 'lab');
    item('L_result', 'L_result', 'Lab', 'Complete lab result', '', 'lab');
    item('LT1_s', 'LT1_s', 'Lab', 'Solution of the lab task before the mid-term', 'lab_solution', 'lab', { lab: true });
    item('LT2_s', 'LT2_s', 'Lab', 'Solution of the lab task after the mid-term', 'lab_solution', 'lab', { lab: true });
  }
  if (kinds.includes('lab')) out.push({ id: 'LABTASK', group: 'Lab', label: 'Lab task (new, for students)', type: 'assign', lab: true, key: 'LT1_q', kind: 'lab' });
  for (const kind of kinds) for (const l of LETTERS) out.push({ id: (kind === 'lab' ? 'L_' : 'T_') + l, group: kind === 'lab' ? 'Lab folder' : 'Theory folder', label: rules.items['file_' + l + '_' + kind].title, type: 'file', set: kind, letter: l, key: (kind === 'lab' ? 'L_' : 'T_') + l, kind });
  for (const p of out) if (!p.key) {
    const r = { paper: 'q', solution: 's', marks: 'm' }[p.role] || 'g';
    p.key = p.set === 'mid' || p.set === 'final' ? (p.set === 'mid' ? 'MID_' : 'FIN_') + (r === 'q' ? 'p' : r) : (p.set === 'quiz' ? 'Q' : 'A') + p.n + '_' + r;
  }
  return out;
}
export const placeForRow = (key) => {
  const m = key.match(/^([AQ])(\d)_([qsmg])$/);
  if (m) return m[1] === 'A' && m[3] === 'q' ? 'A' + m[2] : m[1] + m[2] + { q: 'paper', s: 'solution', m: 'marks', g: 'g' }[m[3]];
  const e = key.match(/^(MID|FIN)_([psg])$/);
  if (e) return e[1] + { p: 'paper', s: 'solution', g: 'g' }[e[2]];
  if (key === 'SAP') return 'FINmarks';
  if (/^LT[12]_q$/.test(key)) return 'LABTASK';
  return /^([TL]_[a-j]|LEC|XLS|OUT|[TL]_obe|LT[12]_s|L_samples|L_result)$/.test(key) ? key : '';
};

// From the name first, then from the first lines inside the file.
export function guess(rules, course, kinds, fileName, text) {
  const norm = normalizer(rules), R = (k) => re(rules, k);
  const role = (n) => (R('best').test(n) && R('worst').test(n) ? 'samples' : R('best').test(n) ? 'best' : R('worst').test(n) ? 'worst' : R('average').test(n) ? 'average' : /\bbaw\b|graded samples|checked (copies|samples)/.test(n) ? 'samples' : R('solution').test(n) ? 'solution' : /\b(marks sheet|marks|result|sap|award list|grade ?sheet)\b/.test(n) ? 'marks' : 'paper');
  const look = (n, whole) => {
    const q = num(n, 'quiz'), a = num(n, 'assignment');
    if (!whole && !q && !a && !R('mid_term').test(n)) for (const [k, id] of [['excel_result', 'XLS'], ['outcomes_assessment', 'OUT'], ['sap_result', 'FINmarks'], ['obe_report', 'T_obe']]) if (R(k).test(n)) return kinds.includes('theory') ? id : id === 'T_obe' ? 'L_obe' : '';
    if (q >= 1 && q <= 4 && kinds.includes('theory')) return 'Q' + q + role(n);
    if (a >= 1 && a <= 4 && kinds.includes('theory')) { const r = role(n); return r === 'paper' ? 'A' + a : 'A' + a + r; }
    if (R('mid_term').test(n) && !/\bquiz/.test(n) && kinds.includes('theory') && (!whole || /\bmid ?term|\bmids? (exam|paper)/.test(n))) { const r = role(n); return 'MID' + (r === 'marks' ? 'paper' : r); }
    if (/\bfinal ?(term|exam|paper|sap|result)|\bfinals\b/.test(n) && !/\b(quiz|project)/.test(n) && kinds.includes('theory')) return 'FIN' + role(n);
    const lab = !kinds.includes('theory') || (kinds.includes('lab') && /\blab\b/.test(n)), kind = lab ? 'lab' : 'theory';
    const l = (whole ? '' : (n.match(/^([a-j]) /) || [])[1]) || '';
    const hits = LETTERS.filter((k) => R('file_' + k + '_' + kind).test(n));
    const pick = hits.includes(l) ? l : hits.length === 1 ? hits[0] : hits.includes('d') && /\blog\b/.test(n) ? 'd' : hits[0] || '';
    if (pick) return (lab ? 'L_' : 'T_') + pick;
    if (!whole && kinds.includes('theory') && /(\blec(ture)?s? ?\d|\blectures?\b|\bnotes\b|\bslides?\b|\bweek ?\d|\bchapter ?\d)/.test(n)) return 'LEC';
    return '';
  };
  const base = fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
  const byName = look(norm(base));
  const week = +((norm(base).match(/\bweek ?(?:no ?)?0?(\d{1,2})\b/) || [])[1] || (norm(base).match(/\blec(?:ture)? ?(?:no ?)?0?(\d{1,2})\b/) || [])[1] || 0);
  if (byName) return { id: byName, from: 'its name', week };
  const head = norm((text || '').slice(0, 700)), inside = head ? look(head, true) : '';
  return { id: inside, from: inside ? 'the text inside it' : '', week };
}

// What the words inside say. Best, average and worst can only come from the file's name, because the paper is the same.
const LETTER_OF = { objectives: 'a', learning_outcomes: 'b', contents: 'c', course_log: 'd', attendance: 'e', reference: 'f', lab_manual: 'f', marks_distribution: 'g', technology: 'h', design_skills: 'i', effectiveness: 'j' };
export function placeFromFacts(rules, course, kinds, f, byName) {
  const theory = kinds.includes('theory'), lab = !theory || (kinds.includes('lab') && f.lab), nameRole = (byName.match(/(best|average|worst|samples|marks|solution)$/) || [])[1];
  const role = nameRole && nameRole !== 'solution' ? nameRole : f.type === 'solution' || nameRole === 'solution' ? 'solution' : f.type === 'marks_sheet' ? 'marks' : 'paper';
  if (lab && ['lab_task', 'question_paper', 'project'].includes(f.type) && ['lab', 'assignment', 'project', undefined].includes(f.exam)) return kinds.includes('lab') ? 'LABTASK' : '';
  if (theory && f.exam === 'final') return 'FIN' + role;
  if (theory && f.exam === 'mid') return 'MID' + (role === 'marks' ? '' : role);
  if (theory && (f.exam === 'quiz' || f.exam === 'assignment')) {
    let n = f.n || +((byName.match(/^[QA](\d)/) || [])[1] || 0);
    if (!n && f.exam === 'quiz' && f.date) { const it = course.items.filter((x) => ['quiz', 'assign'].includes(x.module)).find((x) => /quiz/i.test(x.name) && dateIn(x.name) === f.date); if (it) n = num(normalizer(rules)(it.name), 'quiz'); }
    if (n >= 1 && n <= 4) return (f.exam === 'quiz' ? 'Q' : 'A') + n + (f.exam === 'assignment' && role === 'paper' ? '' : role);
    return '';
  }
  if (theory && f.exam === 'project') return 'A4';
  if (f.type === 'lecture' && theory) return 'LEC';
  const l = LETTER_OF[f.type];
  if (l) return (lab ? 'L_' : 'T_') + (lab && f.type === 'reference' ? 'g' : l);
  return '';
}

// The folder that is already on Slate for this file, or the one to make.
export function target(rules, course, place, x, list) {
  const norm = normalizer(rules), items = course.items, folders = items.filter((x) => x.module === 'folder' && x.id);
  const kids = (f) => items.filter((x) => x.module === 'file' && !x.id && x.parent === f.name && x.sectionNumber === f.sectionNumber);
  if (place.set === 'theory' || place.set === 'lab') {
    const lab = place.set === 'lab', top = folders.filter((f) => f.sectionNumber === 0);
    const isLab = (f) => /\blab\b/.test(norm(f.name)), lettered = (f) => kids(f).filter((x) => /^[a-j][\s._)-]/i.test(x.name)).length;
    const f = top.find((x) => (lab ? isLab(x) : /theory|\b(course|slate) folder\b/.test(norm(x.name)))) || top.filter((x) => isLab(x) === lab && lettered(x) >= 2).sort((a, b) => lettered(b) - lettered(a))[0];
    return f ? { folder: f, files: kids(f) } : { make: { name: rightName(rules, course, { set: place.set, folder: true, kind: place.kind }, {}, list), section: 0, hidden: false } };
  }
  const word = ['mid', 'final'].includes(place.set) ? null : place.set, mine = (n) => (word ? num(n, word) === place.n : re(rules, place.set + '_term').test(n) && !/\b(quiz|project|lab)\b/.test(n));
  const fit = (f) => {
    const n = norm(f.name); if (!mine(n)) return -1;
    const res = /\b(result|sap|marks)\b/.test(n), sol = /solution/.test(n), sam = /(sample|graded|best|worst)/.test(n), pap = /(copy|paper|question)/.test(n), all = [sol, sam, pap].filter(Boolean).length;
    if (res && !all) return place.role === 'marks' ? 3 : -1;
    if (all === 0 || all > 1) return 2;
    return (place.role === 'solution' ? sol : place.role === 'paper' || place.role === 'marks' ? pap : sam) ? 3 : -1;
  };
  const f = folders.map((x) => [fit(x), x]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0])[0];
  if (f) return { folder: f[1], files: kids(f[1]) };
  const act = items.find((x) => ['quiz', 'assign'].includes(x.module) && mine(norm(x.name))) || items.find((x) => x.sectionNumber && mine(norm(x.name)));
  const byDate = weekOf(course, rules, x && x.date);
  const section = act && act.sectionNumber != null && place.set !== 'final' ? act.sectionNumber : byDate != null ? byDate : ['mid', 'final'].includes(place.set) ? +list.items[place.set === 'mid' ? 'MID_p' : 'FIN_p'].week || null : null;
  const said = act && place.set === 'quiz' ? String(act.name).replace(/&amp;/g, '&') : '', known = Object.assign({}, x);
  if (said) { known.date = known.date || dateIn(said); known.time = known.time || readTime(said.replace(/time\s*=?\s*\d+/i, '')); known.minutes = known.minutes || +((said.match(/(\d{1,3})\s*[- ]?min/i) || [])[1] || 0) || ''; }
  const o = officialName(rules, course, { set: place.set, folder: true, n: place.n, kind: place.kind }, known, list), title = o.name;
  return { make: { name: title, section, hidden: true, missing: o.missing, by: act && place.set !== 'final' ? 'item' : byDate != null ? 'date' : '' } };
}

// The right name of something new. The wording comes from the official names of the team's list.
export function codeOf(place) {
  if (place.folder) return { theory: 'F_theory', lab: 'F_lab', quiz: 'F_quiz', assignment: 'F_assignment', mid: 'F_mid', final: 'F_final' }[place.set];
  if (place.type === 'assign') return place.lab ? 'LT1_q' : 'A' + (place.n || 1) + '_q';
  if (place.set === 'quiz' && place.role === 'paper') return 'F_quiz_paper';
  return place.key;
}
const SAMPLE = { best: 'Best', average: 'Average', worst: 'Worst', samples: 'Best, Average, Worst' };
export const officialName = (rules, course, place, x, list) => newName(rules, list, course.title, codeOf(place), Object.assign({}, x, { no: place.n || (x && x.no) || '', sample: SAMPLE[place.role] || '' }), place.type === 'file');
export const rightName = (rules, course, place, x, list) => officialName(rules, course, place, x, list).name;
export const safeFile = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 180);

// Does this item of the course belong to MID, FIN, Q2 ...? Its own name or its folder's name must say so.
export function belongs(rules, key, name, parent) {
  const n = normalizer(rules)(name + ' ' + (parent || '')), m = key.match(/^([AQ])(\d)_/);
  if (m) return num(n, m[1] === 'Q' ? 'quiz' : 'assignment') === +m[2];
  return re(rules, /^MID/.test(key) ? 'mid_term' : 'final_term').test(n) && !/\bquiz/.test(n);
}

export const samplesIn = (rules, name) => re(rules, 'samples').test(normalizer(rules)(name));
export { hasLabItems, checklist };
