// Gets the rules: the online file first, then the last good copy, then the copy inside the extension.
import { RULES_URL, TEST_RULES_URL } from './config.js';

const MAX_SIZE = 500000;
const builtin = async () => (await fetch(chrome.runtime.getURL('rules.json'))).json();

// The file must have the same shape as the copy inside the extension. A broken file is never used.
const FREE = /^(also_accept|spelling|patterns|file_patterns\.(theory|lab)|items)$/;   // here names may be added
function sameShape(model, x, path) {
  const kind = (v) => (v === undefined ? 'missing' : v === null ? 'empty' : Array.isArray(v) ? 'a list' : { object: 'a group', string: 'text', number: 'a number', boolean: 'true or false' }[typeof v]);
  if (kind(model) !== kind(x)) throw new Error('"' + path + '" should be ' + kind(model) + ', but it is ' + kind(x));
  if (Array.isArray(model)) {
    if (x.length > 400) throw new Error('"' + path + '" is too long');
    const want = /obe\.semesters$/.test(path) ? 'number' : 'string';
    x.forEach((v) => {
      if (typeof v !== want) throw new Error('"' + path + '" may only hold ' + (want === 'number' ? 'numbers' : 'text'));
      if (want === 'string' && (!v.trim() || v.length > 200)) throw new Error('"' + path + '" has an empty or very long entry');
    });
  } else if (kind(model) === 'a group') {
    for (const k of Object.keys(model)) sameShape(model[k], x[k], path ? path + '.' + k : k);
    if (!FREE.test(path)) return;
    for (const k of Object.keys(x)) if (!(k in model) && path !== 'items' && path !== 'spelling') throw new Error('"' + path + '.' + k + '" is not known. Is the name spelled right?');
  }
}

export function validate(model, x) {
  if (!x || typeof x !== 'object') throw new Error('this is not a rules file');
  if (x.format !== model.format) throw new Error('the rules file is for another version of the extension');
  sameShape(model, x, '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.semester.first_day) || isNaN(new Date(x.semester.first_day))) throw new Error('"semester.first_day" must look like 2026-08-25');
  if (!/^(Spring|Summer|Fall) 20\d\d$/.test(x.semester.name)) throw new Error('"semester.name" must look like Fall 2026');
  const range = (path, lo, hi) => { const v = path.split('.').reduce((o, k) => o[k], x); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error('"' + path + '" must be a whole number from ' + lo + ' to ' + hi); };
  for (const k of ['marked_online_percent', 'marked_in_class_percent', 'clear_names_percent', 'correct_names_percent']) range('settings.' + k, 0, 100);
  range('settings.largest_file_mb', 1, 100);
  range('settings.log_days_behind_theory', 1, 200); range('settings.log_days_behind_lab', 1, 200);
  range('semester.mid_term_section', 1, 30); range('semester.last_week_section', 1, 30); range('semester.empty_weeks_accepted', 0, 30); range('semester.teaching_days', 1, 365);
  for (const [bad, good] of Object.entries(x.spelling)) if (!bad.trim() || typeof good !== 'string' || !good.trim() || good.length > 60) throw new Error('"spelling" needs lines like "assigment": "assignment"');
  for (const [k, p] of Object.entries(x.patterns)) {
    let re;
    try { re = new RegExp(p); } catch (e) { throw new Error('"patterns.' + k + '" has a typing mistake'); }
    if (re.test('')) throw new Error('"patterns.' + k + '" would accept every name');
  }
  return x;
}

const newer = (a, b) => {
  const p = (v) => String(v).split(/[-.]/).map(Number);
  const x = p(a), y = p(b);
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

export async function loadRules() {
  const model = await builtin();
  validate(model, model);
  const { localRules } = await chrome.storage.session.get('localRules');
  if (localRules) return { rules: validate(model, localRules), from: 'computer', problem: '' };
  const { useTest } = await chrome.storage.local.get('useTest');
  const slot = useTest ? 'savedTestRules' : 'savedRules';
  let problem = '';
  try {
    const r = await fetch(useTest ? TEST_RULES_URL : RULES_URL, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(r.status === 404 ? 'the online rules file is not there yet' : 'the online rules file answered with error ' + r.status);
    const text = await r.text();
    if (text.length > MAX_SIZE) throw new Error('the online rules file is too large');
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('the online rules file has a typing mistake (a missing comma or quote)'); }
    const rules = validate(model, data);
    await chrome.storage.local.set({ [slot]: rules });   // the online file always wins, also when you go back to older rules
    return { rules, from: useTest ? 'test' : 'online', problem: '' };
  } catch (e) {
    problem = e.name === 'TimeoutError' || e instanceof TypeError ? 'the online rules file could not be reached' : e.message;
  }
  const saved = (await chrome.storage.local.get(slot))[slot];
  if (saved) {
    try {
      const rules = validate(model, saved);
      if (!newer(model.version, rules.version)) return { rules, from: 'saved', problem };
    } catch (e) { /* saved by an older extension: use the copy inside */ }
  }
  return { rules: model, from: 'builtin', problem };
}

export async function useLocalFile(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('The file has a typing mistake: ' + e.message); }
  const rules = validate(await builtin(), data);
  await chrome.storage.session.set({ localRules: rules });
  return rules;
}
export const stopLocalFile = () => chrome.storage.session.remove('localRules');
