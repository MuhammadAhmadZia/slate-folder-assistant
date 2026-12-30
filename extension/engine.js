// Slate Folder Assistant: runs the audit app's own folder checks (checks/engine-core.js) with the online rules.
import { build } from './checks/engine-core.js';
import { nameCheck } from './nomen.js';

const esc = (s) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cache = new WeakMap();
function core(rules) {
  if (cache.has(rules)) return cache.get(rules);
  // a rule = the pattern of the audit app, plus the plain words under "also_accept"
  const RX = (name, flags) => new RegExp([rules.patterns[name], ...(rules.also_accept[name] || []).map((w) => '\\b' + esc(w) + '\\b')].join('|'), flags);
  const fix = Object.entries(rules.spelling).map(([bad, good]) => [new RegExp('\\b' + esc(bad) + '\\b', 'g'), good.toLowerCase()]);
  const spelling = (t) => fix.reduce((s, [re, good]) => s.replace(re, () => good), t);
  const S = rules.settings, m = rules.semester;
  const limits = { last_week: m.last_week_section, weeks: m.last_week_section - 1 - m.empty_weeks_accepted, online: S.marked_online_percent / 100, in_class: S.marked_in_class_percent / 100, names: S.clear_names_percent };
  const c = build(RX, limits, spelling);
  cache.set(rules, c);
  return c;
}

export const normalizer = (rules) => core(rules).norm;

const TEXT = { teacher: 'teacher', counsel: 'counsel', tai: 'tai', bc: 'bc', obe: 'obe', nom: 'names', A_q: 'assignment_given', A_s: 'assignment_solution', A_m: 'assignment_marks', A_g: 'assignment_samples',
  Q_q: 'quiz_given', Q_s: 'quiz_solution', Q_m: 'quiz_marks', Q_g: 'quiz_samples', LEC: 'lectures', MID_p: 'mid_paper', MID_s: 'mid_solution', MID_g: 'mid_samples', FIN_p: 'final_paper', FIN_s: 'final_solution', FIN_g: 'final_samples',
  SAP: 'sap', XLS: 'excel', OUT: 'outcomes', LT1_q: 'lab_before_task', LT1_s: 'lab_before_solution', LT2_q: 'lab_after_task', LT2_s: 'lab_after_solution' };
const SECTION = { Announcement: 'announcement', Assignments: 'assignments', 'Lab Tasks': 'lab_tasks', Quizzes: 'quizzes', 'Lecture Material': 'lectures', 'Exams & Results': 'exams', Nomenclature: 'names' };

// The checklist of the audit app, with the titles and advice of rules.json.
// asked for in the guidelines, but not looked at by the audit app
const EXTRA = [['T_plan', 'theory', 'announcement', 'plan'], ['T_grading', 'theory', 'announcement', 'grading'], ['L_samples', 'lab', 'lab_tasks', 'lab_samples'], ['L_result', 'lab', 'exams', 'lab_result']];
export function checklist(rules, kind, list) {
  const all = core(rules).SLATE_ITEMS.filter((it) => it.kind === kind).map((it) => {
    const own = it.key.replace(/^[TL]_/, ''), n = (it.key.match(/^[AQ](\d)_/) || [])[1];
    const name = /^[a-j]$/.test(own) ? 'file_' + own + '_' + kind : n ? it.key[0] + it.key.slice(2) : own;
    const t = rules.items[TEXT[name] || name] || { title: it.label, fix: '' };
    return { key: it.key, kind, label: it.label, section: SECTION[it.section] || 'announcement', title: t.title.replace('{n}', n), fix: t.fix.replace('{n}', n) };
  });
  for (const [key, k, section, name] of EXTRA) if (k === kind) all.push({ key, kind, label: rules.items[name].title, section, title: rules.items[name].title, fix: rules.items[name].fix, extra: true });
  if (list) for (const it of all) if (list.items[it.key] && list.items[it.key].title) it.title = list.items[it.key].title;
  return all;
}

export function classOf(title) {
  const m = (title || '').match(/\b([A-Z]{2,6})[\s-]*(\d)\s*([A-Z])\s*$/i);
  return m ? { program: m[1].toUpperCase(), semester: +m[2], code: m[2] + m[3].toUpperCase(), section: m[1].toUpperCase() + '-' + m[2] + m[3].toUpperCase() } : { program: '', semester: 0, code: '', section: '' };
}
export function obeApplies(rules, title) {
  const c = classOf(title);
  return rules.obe.programs.includes(c.program) && rules.obe.semesters.includes(c.semester);
}
export const hasLabItems = (course) => course.items.some((x) => /\blab\b/.test((x.name + ' ' + (x.parent || '')).toLowerCase()));

// One course part. Returns {items: {key: {v, note, files}}, checks, info}, as the audit app does.
export function evaluate(course, kind, teachers, rules, opts) {
  const names = (Array.isArray(teachers) ? teachers : [teachers]).filter(Boolean);
  const o = { semesterStart: rules.semester.first_day, midSection: rules.semester.mid_term_section, labTaskSolutions: rules.settings.lab_task_solutions, separateLab: !!(opts && opts.separateLab) };
  const run = (t) => core(rules).slateEvaluate(course, kind, t, o);
  const r = run(names[0] || ''), key = (kind === 'theory' ? 'T' : 'L') + '_teacher';
  // several teachers in the course: one of them named in the announcement is enough here
  if (r.items[key].v === 'Invalid') for (const t of names.slice(1)) { const x = run(t).items[key]; if (x.v === 'Yes') { r.items[key] = x; break; } }
  if (r.items[key].v === 'Invalid' && names.length > 1) r.items[key].note = 'announcement does not mention "' + names.join('" or "') + '"';
  const norm = core(rules).norm, said = (re) => (course.labels || []).find((t) => re.test(t)), files = (re) => course.items.filter((x) => x.module !== 'label' && !['assign', 'quiz'].includes(x.module) && (/\blab/.test(norm(x.name + ' ' + (x.parent || ''))) || o.separateLab) && re.test(norm(x.name)));
  const have = (v, list) => ({ v: v ? 'Yes' : 'No', ev: '', note: '', files: (list || []).slice(0, 6).map((x) => ({ id: x.id || x.folderId || '', module: x.module, name: x.name })) });
  if (kind === 'theory') {
    r.items.T_plan = have(said(/(assignments?|quiz(zes)?)[\s\S]{0,60}(schedule|plan|dates?)|(schedule|plan)[\s\S]{0,40}(assignments?|quiz(zes)?)/i));
    r.items.T_grading = have(said(/(grad(e|ing)|evaluation|assessment|marks)[\s\S]{0,40}(criteria|polic|scheme|distribution|break ?up|weight|division)/i));
  } else {
    const s = files(/\b(samples?|best|average|worst)\b/), q = files(/\bresults?\b/); r.items.L_samples = have(s.length, s); r.items.L_result = have(q.length, q);
  }
  r.items = Object.fromEntries(checklist(rules, kind).map((it) => [it.key, r.items[it.key]]));
  // names: every one is compared with the official form of the team's list
  if (opts && opts.list) {
    r.names = nameCheck(course, opts.kinds || [kind], rules, opts.list).filter((x) => (x.kind || 'theory') === kind);
    const right = r.names.filter((x) => x.ok).length, all = r.names.length;
    r.items[(kind === 'theory' ? 'T' : 'L') + '_nom'] = { v: !all ? 'N/A' : (100 * right) / all >= rules.settings.correct_names_percent ? 'Yes' : 'Invalid', ev: '', note: all ? right + ' of ' + all + ' names follow the nomenclature' : '', files: [] };
  }
  const obe = (kind === 'theory' ? 'T' : 'L') + '_obe';
  if (!obeApplies(rules, course.title)) r.items[obe] = { v: 'N/A', ev: '', note: 'not asked for in this semester', files: [] };
  return r;
}

// Only what the team's list asks for now is shown and counted. An item that cannot apply (such as checked samples of an online quiz) is left out.
export function counted(rules, list, items, needed) {   // needed: the team's list
  const rows = list.filter((it) => needed.items[it.key] && needed.items[it.key].needed).map((it) => Object.assign({}, it, items[it.key])).filter((r) => r.v !== 'N/A');
  for (const r of rows) {
    if (r.v !== 'Yes') continue;
    if (/dated before semester start/.test(r.note)) r.look = 'The date in the name is before this semester. Please correct it if it is a typing mistake.';
  }
  return { rows, total: rows.length, done: rows.filter((r) => r.v === 'Yes').length };
}
