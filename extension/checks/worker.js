// Runs the Python checks beside the panel, so the panel never freezes. Everything is inside the extension; nothing is downloaded.
import { loadPyodide } from '../vendor/pyodide/pyodide.mjs';
const at = (p) => new URL(p, import.meta.url).href;
const WHEELS = ['pypdf-7.4.2-py3-none-any.whl', 'openpyxl-3.1.5-py2.py3-none-any.whl', 'et_xmlfile-2.0.0-py3-none-any.whl'];
const ready = (async () => {
  const py = await loadPyodide({ indexURL: at('../vendor/pyodide/'), stdout: () => {}, stderr: () => {} });
  for (const w of WHEELS) py.unpackArchive(await (await fetch(at('../vendor/python/' + w))).arrayBuffer(), 'whl');
  for (const f of ['content_check.py', 'email_words.py', 'bridge.py']) py.FS.writeFile('/home/pyodide/' + f, await (await fetch(at(f))).text());
  return py.pyimport('bridge');
})();
ready.catch(() => {});
// The audit app's questions to MahwarGPT. The Python checks wait for each answer.
let key = '', url = '', model = '', asked = 0, job = 0, stop = false;
globalThis.askMahwar = (system, user) => {
  if (!key || stop) return '';
  postMessage({ id: job, progress: ++asked });
  for (let i = 0; i < 2; i++) {
    try {
      const x = new XMLHttpRequest(); x.open('POST', url + '/chat/completions', false);
      x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('Authorization', 'Bearer ' + key);
      x.send(JSON.stringify({ model, temperature: 0, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' } }));
      if (x.status === 200) return JSON.parse(x.responseText).choices[0].message.content || '';
      if (x.status === 401 || x.status === 403) { stop = true; return ''; }
    } catch (e) { /* try once more */ }
  }
  return '';
};
onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  if (cmd === 'key') { [key, url, model] = args; asked = 0; stop = false; postMessage({ id, out: null }); return; }
  try {
    const b = await ready;
    let out = null; job = id;
    if (cmd !== 'start') out = b[cmd](...args);
    postMessage({ id, out: typeof out === 'string' ? out : null });
  } catch (x) { postMessage({ id, error: String((x && x.message) || x).slice(-600) }); }
};
