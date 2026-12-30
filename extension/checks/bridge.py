"""Lets the audit app's content_check.py run inside the extension. The checks themselves are not touched:
only downloading (done by the extension in the teacher's own Slate tab), threads and proof copies are replaced."""
import json
import re
from datetime import date

import content_check as cc
import email_words


class _Now:
    """The extension runs one thing at a time."""
    def __init__(self, *a, **k): pass
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def submit(self, f, *a, **k): return f(*a, **k)


cc.ThreadPoolExecutor, cc.as_completed = _Now, list
FILES = {}


class _Need(Exception):
    pass


class Checker(cc.ContentChecker):
    asking = False

    def _read_all(self, need):
        if self.asking:
            raise _Need(list(need))
        for u in need:
            need[u] = FILES.get(u) or {"kind": "unopened", "pages": None, "text": "", "bytes": 0, "name": u.split("?")[0].split("/")[-1], "sig": u}

    def _keep_proof(self, jobs):
        pass


class WebMahwar:
    """MahwarGPT for the audit app's own questions, asked by the extension with the teacher's key."""
    ok, why_not, calls, failures = True, "", 0, 0

    def ask_json(self, system, user):
        from js import askMahwar
        t = askMahwar(system, user)
        if not t:
            self.failures += 1
            return None
        self.calls += 1
        t = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(t).strip())
        try:
            return json.loads(t)
        except Exception:
            m = re.search(r"\{.*\}", t, re.S)
            try:
                return json.loads(m.group(0)) if m else None
            except Exception:
                return None


def _checker(rules, today):
    s, sem = rules["settings"], rules["semester"]
    cc.WORDS.update(rules["file_patterns"]["theory"])
    cc.LAB_WORDS.update(rules["file_patterns"]["lab"])
    c = Checker(None, lambda *_: None, use_mahwar=False, semester_start=sem["first_day"], today=date.fromisoformat(today),
                term=sem["name"], mid_week=sem["mid_term_section"], subjects=rules["course_names"])
    c.LOG_DAYS = {"theory": s["log_days_behind_theory"], "lab": s["log_days_behind_lab"]}
    c.TEACHING_DAYS = sem["teaching_days"]
    return c


def needed(text):
    """The addresses of the files that have to be opened."""
    d = json.loads(text)
    c = _checker(d["rules"], d["today"])
    c.asking = True
    try:
        c.run(d["jobs"])
    except _Need as e:
        return json.dumps(e.args[0])
    return "[]"


def add_file(url, name, data):
    data = data.to_bytes() if hasattr(data, "to_bytes") else bytes(data)
    info = cc.read_file(name, data)
    info.update({"name": name, "bytes": len(data), "sig": url})
    info["text"] = info["text"][:cc.KEEP_CHARS]
    FILES[url] = info


def not_opened(url, name, size):
    """Too large, or Slate did not give it: counted by its name, never as wrong."""
    FILES[url] = {"kind": "unopened", "pages": None, "text": "", "bytes": int(size), "large": size > 0, "name": name, "sig": url}


def peek(name, data):
    """The first words of a file the teacher dropped, to guess what it is."""
    data = data.to_bytes() if hasattr(data, "to_bytes") else bytes(data)
    i = cc.read_file(name, data)
    return json.dumps({"text": (i.get("text") or "")[:40000], "pages": i.get("pages"), "error": i.get("error") or "",
                       "sections": sorted(cc.paper_sections((i.get("text") or "")[:1500]))})


def judge(text):
    d = json.loads(text)
    c = _checker(d["rules"], d["today"])
    if d.get("ai"):
        c.mahwar = WebMahwar()
    c.run(d["jobs"])
    if d.get("ai") and c.mahwar.failures:   # where MahwarGPT gave no answer, the fixed rules decide
        plain = json.loads(text)["jobs"]
        _checker(d["rules"], d["today"]).run(plain)
        for mine, fixed in zip(d["jobs"], plain):
            for k, it in mine["items"].items():
                if "MahwarGPT did not answer" in (it.get("note") or ""):
                    mine["items"][k] = fixed["items"][k]
    FILES.clear()
    return json.dumps({"jobs": [explain(j) for j in d["jobs"]], "ai": [c.mahwar.calls, c.mahwar.failures] if d.get("ai") else None})


def explain(job):
    """Every open item in the words of the audit emails."""
    for it in job["items"].values():
        if it["v"] in ("No", "Invalid"):
            head, why = email_words.line({"key": it["key"], "label": it["label"], "why": it.get("note") or ""}, "missing" if it["v"] == "No" else "invalid")
            it["head"], it["why"] = head, why
    return {"items": job["items"]}


def words(text):
    """The same, when the files were not opened."""
    return json.dumps([explain(j) for j in json.loads(text)["jobs"]])
