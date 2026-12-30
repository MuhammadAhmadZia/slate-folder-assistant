// After "Fix all names" on saved courses: does the audit still find everything, and are the new names right?
// node tests/names.mjs <folder of saved courses>
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { evaluate, hasLabItems } from '../extension/engine.js';
import { together } from '../extension/safe.js';
const E = path.join(path.dirname(fileURLToPath(import.meta.url)), '../extension/'), rules = JSON.parse(fs.readFileSync(E + 'rules.json')), list = JSON.parse(fs.readFileSync(E + 'list.json')), dir = process.argv[2];
let risky = 0, n = 0, fixed = 0, again = 0, worse = [], better = 0, courses = 0;
const fix = (c, x, to) => { const was = x.name; if (x.module === 'folder') for (const k of c.items) if (k.module === 'file' && k.sectionNumber === x.sectionNumber && String(k.parent).split(' / ')[0] === was) k.parent = to + String(k.parent).slice(was.length); x.name = to; };
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const c = JSON.parse(fs.readFileSync(path.join(dir, f))); if (!c.items) continue; courses++;
  const shell = /\blab\b/i.test(c.title), kinds = shell ? ['lab'] : hasLabItems(c) ? ['theory', 'lab'] : ['theory'], ev = (x) => Object.fromEntries(kinds.map((k) => [k, evaluate(x, k, c.teachers || [], rules, { separateLab: shell, list, kinds })]));
  const before = ev(c), bad = kinds.flatMap((k) => before[k].names.filter((x) => !x.ok && !x.old && !x.choose));
  n += kinds.reduce((a, k) => a + before[k].names.length, 0);
  const jobs = bad.map((b) => ({ it: b.item, s: b.suggest({}) })).filter((j) => j.s && !j.s.missing.length && !(j.it.module === 'file' && / \/ /.test(j.it.parent))).map((j) => ({ it: j.it, to: j.s.name })), good = together(c, kinds, rules, shell, jobs), log = [];
  risky += jobs.length - good.length;
  for (const j of good) { log.push([j.it, j.it.name, j.to]); fix(c, j.it, j.to); fixed++; }
  const after = ev(c);
  const changed = new Set(log.map((l) => l[0]));
  for (const k of kinds) { for (const o of after[k].names) if (!o.ok && changed.has(o.item)) { again++; if (again < 12) console.log('still wrong:', c.title, '|', log.find((l) => l[0] === o.item).slice(1).join('  =>  ')); }
    for (const [key, v] of Object.entries(before[k].items)) { const w = after[k].items[key]; if (/_nom$/.test(key)) continue; const rank = { No: 0, Invalid: 1, 'N/A': 2, Yes: 2 }; if (rank[w.v] < rank[v.v]) worse.push([c.title, key, v.v + ' > ' + w.v, v.files.map((f) => f.name).join(' ; ').slice(0, 160), '==>', w.note, log.filter((l) => v.files.some((q) => q.name === l[1])).map((l) => l[2]).join(' ; ').slice(0, 160)].join(' | ')); else if (rank[w.v] > rank[v.v]) better++; } }
}
console.log('not offered because an item would be lost: ' + risky); console.log(courses + ' courses, ' + n + ' names, ' + fixed + ' corrected, still wrong afterwards: ' + again + ', items that got worse: ' + worse.length + ', better: ' + better); console.log(worse.slice(0, +process.argv[3] || 40).join('\n')); process.exitCode = worse.length || again ? 1 : 0;
