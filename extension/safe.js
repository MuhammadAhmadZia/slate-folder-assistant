// A new name must never make an item of the checklist disappear. Compares the check before and after, in memory.
import { evaluate } from './engine.js';
const RANK = { No: 0, Invalid: 1, 'N/A': 2, Yes: 2 };
export function withName(items, x, to) {
  const was = x.name;
  return items.map((k) => (k === x ? { ...k, name: to } : x.module === 'folder' && k.module === 'file' && k.sectionNumber === x.sectionNumber && String(k.parent).split(' / ')[0] === was ? { ...k, parent: to + String(k.parent).slice(was.length) } : k));
}
export const state = (course, kinds, rules, separateLab) => Object.assign({}, ...kinds.map((k) => Object.fromEntries(Object.entries(evaluate(course, k, course.teachers || [], rules, { separateLab, kinds }).items).filter(([key]) => !/_nom$/.test(key)).map(([key, v]) => [key, v.v]))));
export const worse = (before, after) => Object.keys(before).filter((k) => RANK[after[k]] < RANK[before[k]]);
// several names at once: those that are safe together, in order
export function together(course, kinds, rules, separateLab, jobs) {   // jobs: [{ it, to }]
  let items = course.items.map((x) => ({ ...x })), base = state({ ...course, items }, kinds, rules, separateLab); const at = new Map(course.items.map((x, i) => [x, i])), good = [];
  for (const j of jobs) { const next = withName(items, items[at.get(j.it)], j.to), now = state({ ...course, items: next }, kinds, rules, separateLab); if (worse(base, now).length) continue; items = next; base = now; good.push(j); }
  return good;
}
export const harm = (course, kinds, rules, separateLab, before, x, to) => worse(before, state({ ...course, items: withName(course.items, x, to) }, kinds, rules, separateLab));
