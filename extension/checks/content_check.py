"""
Content checks for the Slate audit (version 0.9.0).

After the name-based rules in slate_audit.js have run, this module opens the files that matter:

1. Announcement items still missing (e.g. "TAI Information" written as "Course Cluster Head"):
   MahwarGPT is asked whether the announcement text or a file name covers the item under another
   name. Its answer is accepted only if the text it quotes really is on Slate.
2. Course files a-j (objectives, outcomes, contents, course log, ...): the file is downloaded, its text
   is read, and MahwarGPT checks that it is the right kind of document, for this course, complete, and
   that the semester, teacher and section are written on it. Old-semester and other-section files are
   caught by fixed rules as well.
3. Graded samples: mid-term and final samples must have more than one page. A quiz or assignment sample may be
   one page (decided by Ahmad, 30 Dec 2026).
   Best, average and worst in ONE file are accepted (see _combined).

Everything is cached in ~/slate-audit/cache/content/, so a second run only downloads files whose
size or date changed and only asks MahwarGPT about new files.
The checker only READS Slate.
"""
import hashlib
import io
import json
import re
import logging
logging.getLogger("pypdf").setLevel(logging.ERROR)   # hide harmless font warnings
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urljoin

PROMPT_VERSION = "2026-12-30b"
SLATE = "https://slate.uol.edu.pk"
MAHWAR_URL = "https://gpt.myuol.ai/v1"
MAHWAR_MODEL = "uol-auto"
KEY_VAR = ""
MAX_BYTES = 40 * 1024 * 1024
TEXT_CHARS = 14000      # how much of an ordinary file MahwarGPT reads (beginning and end)
LOG_CHARS = 30000       # how much of a course/lab log or weekly plan it reads
KEEP_CHARS = 80000      # how much text is kept from a file (long manuals are read to the end, not cut at page 8)
OLD_KEEP = 28000        # version 0.8.0 kept this much and only 8 pages
MAX_PAGES = 150

# Semester names written in files: "Fall 2026", "Spring-25", "FA26", "SP 2025", "S26" ...
TERM_MENTION = re.compile(r"\b(spring|fall|summer|sp|fa|su|s|f)[\s\-_]*((?:20)?\d{2})\b", re.I)
SEASON = {"spring": "spring", "sp": "spring", "s": "spring", "fall": "fall", "fa": "fall", "f": "fall", "summer": "summer", "su": "summer"}


def parse_term(term):
    """'Fall 2026' -> ('fall', 2026)."""
    m = re.search(r"(spring|fall|summer)\s*(\d{4})", term or "", re.I)
    return (m.group(1).lower(), int(m.group(2))) if m else ("fall", 2026)


def term_from_start(start):
    """First day of the semester -> its name: Feb-May Spring, Jun-Jul Summer, Aug-Jan Fall."""
    d = datetime.strptime(start, "%Y-%m-%d").date() if isinstance(start, str) else start
    if 2 <= d.month <= 5:
        return f"Spring {d.year}"
    if 6 <= d.month <= 7:
        return f"Summer {d.year}"
    return f"Fall {d.year if d.month >= 8 else d.year - 1}"


def term_mentions(text):
    out = []
    for m in TERM_MENTION.finditer(text or ""):
        raw_season, yy = m.group(1).lower(), m.group(2)
        if len(raw_season) == 1 and (len(yy) != 2 or re.search(r"\s", m.group(0))):   # "F25", "S-26" yes; "f 25", "s 2026" no
            continue
        year = int(yy) + (2000 if len(yy) == 2 else 0)
        if 2010 <= year <= 2100:
            out.append(((SEASON[raw_season], year), m.group(0)))
    return out


def shows_term(text, term):
    cur = parse_term(term)
    return any(t == cur for t, _ in term_mentions(text))


def other_term(text, term):
    """The first semester written in the text when the current one is not written, else None."""
    ms = term_mentions(text)
    cur = parse_term(term)
    if not ms or any(t == cur for t, _ in ms):
        return None
    return next((raw for t, raw in ms if t != cur), None)


SECTION_CODE = re.compile(r"\bBS\s*-?\s*(?:CBS|CS|SE|IT|DS|AI)?\s*-?\s*([1-8])\s*-?\s*([A-Q])\b", re.I)

ITEM_HELP = {
    "a": "Course (or lab) objectives",
    "b": "Course (or lab) learning outcomes (CLOs), usually mapped to graduate attributes / PLOs",
    "c": "Course (or lab) contents: topics / week-wise contents of the course",
    "d": "Course log (or lab log), or a weekly plan / course plan that lists the topics week by week",
    "e": "Attendance record of the students",
    "f": "Reference material / text books (theory) or lab manual (lab)",
    "g": "Marks distribution and grading model (theory) or reference material (lab)",
    "h": "Details of technology / tools used in the course",
    "i": "Design skills / techniques practised in the course",
    "j": "Complete analysis of effectiveness of the course and level of skills ensured",
}
ANN_HELP = {
    "teacher": "the teacher's name, email and office",
    "counsel": "counselling (consultation / office) hours and the class or lab schedule (timetable)",
    "tai": "TAI information: the person in charge of the teaching area, e.g. 'Course Area Incharge', 'Cluster Head', 'Teaching Area In-charge', with name and email",
    "bc": "batch coordinator / batch advisor information with name and email",
}


# What each item is called for the lab part, where it differs (the letters f and g mean something else there).
LAB_HELP = {
    "a": "Lab objectives (course objectives are fine too)", "b": "Lab learning outcomes (LLOs or CLOs)",
    "c": "Lab contents: topics or tasks of the lab", "d": "Lab log, or a weekly plan / lab plan that lists the topics week by week",
    "f": "Lab manual or handouts", "g": "Reference material of the lab: books, links or sources",
    "h": "Details of technology / tools used in the lab", "i": "Design skills / techniques practised in the lab",
    "j": "Analysis of effectiveness of the lab and level of skills ensured",
}
# MahwarGPT makes mistakes, so its answer is compared with words that such a document must contain.
WORDS = {
    "a": r"objective|\baims?\b", "b": r"outcomes?\b|\bclos?\b|\bclo\W{0,3}\d|\bllo", "c": r"contents?\b|topics?\b|\bweek|outline|syllabus|introduction to",
    "d": r"\bweek\W*\d|\d{1,2}[-/. ](?:\d{1,2}|[a-z]{3,9})[-/. ,]+(?:20)?\d{2}|lecture\W*\d", "e": r"attendance|present|absent",
    "f": r"book|refer|edition|author|https?:|link|publisher|www\.|\b[a-z0-9-]+\.(?:com|org|net|edu)\b", "g": r"(?s)(?=.*(?:\d\s*%|marks|weight))(?=.*(?:mid|final))(?=.*(?:quiz|assignment|lab|project|sessional))",
    "h": r"technolog|software|tools?\b|python|visual studio|compiler|simulator|\bide\b|hardware|equipment|breadboard|\bics?\b|white ?board|multimedia|projector|flowgorithm", "i": r"skills?\b|techniques?\b", "j": r"effectiveness|emerging development|pertaining to (?:the )?industry|(?s:(?=.*analysis)(?=.*skill))",
}
LAB_WORDS = {"f": r"manual|experiment|\blab\b|\btask|handout", "g": WORDS["f"]}
CHECK = "NOT COUNTED"        # a suggestion of MahwarGPT that the fixed rules did not accept (kept as a record only)


# A course outline (CDF, course plan) never counts for a second item: every item needs its own file (Ahmad, 30 Dec 2026).
OUTLINE_NAME = re.compile(r"\boutlines?\b|\bcourse ?plan\b|\bcdf\b", re.I)


def words_fit(short, kind, text):
    """Does the text contain what this item must contain? (no AI)"""
    rx = (LAB_WORDS.get(short) if kind == "lab" else None) or WORDS.get(short)
    return bool(rx and re.search(rx, (text or "").lower()))


def text_fits(short, kind, words):
    """May these words from the page (suggested by MahwarGPT) count as the item? (no AI)"""
    t = (words or "").lower()
    mail, day = "@" in t, re.search(r"\b(mon|tue|wed|thu|fri|sat)[a-z]*\b", t)
    if short == "teacher":
        return mail and (re.search(r"teacher'?s? name|instructor", t) or not re.search(r"\btai\b|cluster|in ?charge|coordinator|advis[oe]r", t))
    if short == "counsel":
        return bool(day and re.search(r"\d{1,2}\s*[:.]\s*\d{2}|\d\s*(am|pm)", t))
    if short == "tai":
        return mail and bool(re.search(r"\bt?tai\b|cluster|in ?-?charge|teaching area", t))
    if short == "bc":
        return mail and bool(re.search(r"batch|advis[oe]r|coordinator", t))
    if short == "f" and kind == "theory" and re.match(r"\W*f[.)\s]", t) and re.search(r"\bby\b", t):
        return True         # "f. Introduction To Computer Theory By Daniel I.A Cohen"
    if short == "g" and kind == "theory" and re.search(r"(marks?|grad(?:e|ing)) (?:distribution|policy|model)", t):
        return True
    if short in "acdhij" and not re.search({"h": r"technolog|\btools?\b|software|hardware", "a": "objective", "c": r"contents?\b|outline|syllabus", "d": r"log\b|plan\b", "i": "skill|technique", "j": "effectiveness"}[short], t):
        return False
    return words_fit(short, kind, t)


def norm(s):
    return re.sub(r"\s+", " ", re.sub(r"[_\-.():,#/\\&+'\"]+", " ", (s or "").lower())).strip()


SETTINGS_FILE = Path.home() / "slate-audit" / "mahwar.env"


def _read_var(f, var):
    if not f.exists():
        return None
    for line in f.read_text(errors="ignore").splitlines():
        m = re.match(r"\s*(?:export\s+)?" + var + r"\s*=\s*(.*?)\s*$", line)
        if m:
            v = m.group(1).strip().strip('"').strip("'")
            if v and not v.startswith("paste-"):
                return v
    return None


def setting(var, default=None):
    """Read a setting from the environment, else from ~/slate-audit/mahwar.env, else the default."""
    import os
    if os.environ.get(var, "").strip():
        return os.environ[var].strip()
    return _read_var(SETTINGS_FILE, var) or default


def find_key():
    """MahwarGPT key: MAHWAR_API_KEY in the environment or in ~/slate-audit/mahwar.env.
    The old Hermes .env is read only as a fallback; Hermes itself is not used."""
    return setting("MAHWAR_API_KEY") or _read_var(Path.home() / ".hermes" / ".env", KEY_VAR)


# ------------------------------------------------------------------ reading files
def _xml_text(xml):
    xml = re.sub(r"</w:p>|</a:p>|<w:br/>|<w:tab/>", "\n", xml)
    xml = re.sub(r"<[^>]+>", "", xml)
    return (xml.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
               .replace("&quot;", '"').replace("&apos;", "'"))


def _doc_text(data):
    """Text of an old Word file (.doc, Word 97-2003), read from its piece table. No extra program is needed."""
    import struct
    u16 = lambda b, o: struct.unpack_from("<H", b, o)[0]
    u32 = lambda b, o: struct.unpack_from("<I", b, o)[0]
    END = 0xFFFFFFFA
    size, mini = 1 << u16(data, 30), 1 << u16(data, 32)
    sec = lambda n: data[(n + 1) * size:(n + 2) * size]
    difat = [u32(data, 76 + 4 * i) for i in range(109)]
    nxt, seen = u32(data, 68), 0
    while nxt < END and seen < 1000:
        b = sec(nxt)
        difat += [u32(b, 4 * i) for i in range(size // 4 - 1)]
        nxt, seen = u32(b, size - 4), seen + 1
    fat = []
    for n in difat:
        if n < END:
            b = sec(n)
            fat += [u32(b, 4 * i) for i in range(len(b) // 4)]

    def chain(start, table, get):
        out, n, left = [], start, len(table) + 1
        while n < END and n < len(table) and left:
            out.append(get(n))
            n, left = table[n], left - 1
        return b"".join(out)

    folder = chain(u32(data, 48), fat, sec)
    entries = {}
    for o in range(0, len(folder) - 127, 128):
        k = u16(folder, o + 64)
        if 2 <= k <= 64:
            entries[folder[o:o + k - 2].decode("utf-16le", "ignore")] = (u32(folder, o + 116), u32(folder, o + 120))
    raw = chain(u32(data, 60), fat, sec)
    minifat = [u32(raw, 4 * i) for i in range(len(raw) // 4)]
    small = chain(entries["Root Entry"][0], fat, sec)

    def stream(name):
        start, length = entries[name]
        if length < u32(data, 56):
            return chain(start, minifat, lambda n: small[n * mini:(n + 1) * mini])[:length]
        return chain(start, fat, sec)[:length]

    word = stream("WordDocument")
    flags = u16(word, 10)
    if flags & 0x0100:
        raise ValueError("the file has a password")
    table = stream("1Table" if flags & 0x0200 else "0Table")
    at, length = u32(word, 0x01A2), u32(word, 0x01A6)
    clx, i = table[at:at + length], 0
    while i < len(clx) and clx[i] == 1:
        i += 3 + u16(clx, i + 1)
    if i >= len(clx) or clx[i] != 2:
        raise ValueError("no text table in the file")
    plc = clx[i + 5:i + 5 + u32(clx, i + 1)]
    n = (len(plc) - 4) // 12
    parts = []
    for k in range(n):
        chars = u32(plc, 4 * (k + 1)) - u32(plc, 4 * k)
        fc = u32(plc, 4 * (n + 1) + 8 * k + 2)
        if fc & 0x40000000:
            o = (fc & 0x3FFFFFFF) // 2
            parts.append(word[o:o + chars].decode("cp1252", "ignore"))
        else:
            parts.append(word[fc:fc + 2 * chars].decode("utf-16le", "ignore"))
    text = "".join(parts)
    text = re.sub(r"\x13[^\x14\x15]*\x14", "", text)          # link codes; the words shown stay
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", text.replace("\x07", "\n").replace("\r", "\n"))


def _rtf_text(data):
    t = data.decode("latin-1")
    t = re.sub(r"\{\\\*?\\?(?:fonttbl|colortbl|stylesheet|info|pict)(?:[^{}]|\{[^{}]*\})*\}", " ", t)
    t = re.sub(r"\\'([0-9a-f]{2})", lambda m: bytes.fromhex(m.group(1)).decode("cp1252", "ignore"), t)
    t = re.sub(r"\\(?:par|line|cell|row|tab)\b ?", "\n", t)
    return re.sub(r"\\[a-z]+-?\d* ?|[{}]", "", t)


def read_file(name, data):
    """Returns {"kind", "pages" (int or None), "text"}. Never raises."""
    low = name.lower()
    out = {"kind": "other", "pages": None, "text": ""}
    try:
        if data[:4] == b"%PDF" or low.endswith(".pdf"):
            out["kind"] = "pdf"
            try:
                from pypdf import PdfReader
                r = PdfReader(io.BytesIO(data))
                out["pages"] = len(r.pages)
                parts = []
                for p in r.pages[:MAX_PAGES]:
                    try:
                        parts.append(p.extract_text() or "")
                    except Exception:
                        pass
                    if sum(len(x) for x in parts) > KEEP_CHARS:
                        break
                out["text"] = "\n".join(parts)
            except ImportError:
                out["pages"] = len(re.findall(rb"/Type\s*/Page(?!s)", data)) or None
        elif data[:2] == b"PK" and low.endswith((".docx", ".docm", ".doc")):
            out["kind"] = "docx"
            z = zipfile.ZipFile(io.BytesIO(data))
            out["text"] = _xml_text(z.read("word/document.xml").decode("utf8", "ignore"))
            try:
                m = re.search(r"<Pages>(\d+)</Pages>", z.read("docProps/app.xml").decode("utf8", "ignore"))
                out["pages"] = int(m.group(1)) if m else None
            except KeyError:
                pass
            out["pics"] = sum(1 for n in z.namelist() if n.startswith("word/media/"))
            if out["pages"] is None:
                out["pages"] = 1 + len(re.findall(r'w:type="page"|lastRenderedPageBreak', z.read("word/document.xml").decode("utf8", "ignore")))
        elif data[:2] == b"PK" and low.endswith(".pptx"):
            out["kind"] = "pptx"
            z = zipfile.ZipFile(io.BytesIO(data))
            slides = sorted(n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n))
            out["pages"] = len(slides)
            out["text"] = "\n".join(_xml_text(z.read(n).decode("utf8", "ignore")) for n in slides[:80])
        elif data[:2] == b"PK" and low.endswith((".xlsx", ".xlsm")):
            out["kind"] = "xlsx"
            from openpyxl import load_workbook
            wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
            lines = []
            for ws in wb.worksheets[:3]:
                lines.append("[sheet " + ws.title + "]")
                for i, row in enumerate(ws.iter_rows(values_only=True)):
                    if i > 250:
                        break
                    vals = [str(v) for v in row if v not in (None, "")]
                    if vals:
                        lines.append(" | ".join(vals))
            out["text"] = "\n".join(lines)
            out["pages"] = len(wb.worksheets)
        elif data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" and not low.endswith((".xls", ".ppt")):
            out["kind"] = "doc"
            out["text"] = _doc_text(data)
        elif data[:5] == b"{\\rtf":
            out["kind"] = "doc"
            out["text"] = _rtf_text(data)
        elif low.endswith((".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".heic")):
            out["kind"] = "image"
            out["pages"] = 1
        elif low.endswith((".txt", ".csv", ".html", ".htm")):
            out["kind"] = "text"
            out["text"] = data.decode("utf8", "ignore")
    except Exception as e:  # damaged or unusual file: report it, do not stop the audit
        out["error"] = str(e)[:120]
    out["text"] = re.sub(r"[ \t]+", " ", out["text"] or "").strip()
    return out


# ------------------------------------------------------------------ MahwarGPT
class Mahwar:
    def __init__(self, log):
        self.log = log
        self.client = None
        self.why_not = ""
        key = find_key()
        if not key:
            self.why_not = "MahwarGPT key not found (paste it into ~/slate-audit/mahwar.env after MAHWAR_API_KEY=)"
            return
        try:
            from openai import OpenAI
        except ImportError:
            self.why_not = "the openai library is missing (run setup.sh again)"
            return
        # The API sits behind Cloudflare, which blocks plain Python requests; the OpenAI library is accepted.
        self.model = setting("MAHWAR_MODEL", MAHWAR_MODEL)
        self.client = OpenAI(base_url=setting("MAHWAR_BASE_URL", MAHWAR_URL), api_key=key, timeout=120, max_retries=0)
        self.calls = 0
        self.failures = 0
        self.lock = threading.Lock()

    @property
    def ok(self):
        return self.client is not None

    def ask_json(self, system, user):
        """Returns a dict, or None if MahwarGPT gave no usable answer after 3 tries."""
        for attempt in range(3):
            try:
                r = self.client.chat.completions.create(
                    model=self.model, temperature=0, stream=False,
                    messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
                    response_format={"type": "json_object"})
                with self.lock:
                    self.calls += 1
                text = (r.choices[0].message.content or "") if r.choices else ""
                t = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
                try:
                    return json.loads(t)
                except Exception:
                    m = re.search(r"\{.*\}", t, re.S)
                    if m:
                        return json.loads(m.group(0))
            except Exception:
                time.sleep(3 * (attempt + 1))
        with self.lock:
            self.failures += 1
        return None


SYS_DOC = ("You check documents uploaded by university teachers to the Slate learning system for an audit. "
           "Read the document text and answer ONLY with one JSON object with exactly these keys:\n"
           '{"is_expected_document": true/false, "about_this_course": true/false, '
           '"semester_written": "<semester exactly as written, or empty>", '
           '"teacher_name_written": "<teacher name exactly as written, or empty>", '
           '"section_written": "<class/section exactly as written, e.g. BSCS-3A, or empty>", '
           '"complete": true/false, "last_week_or_date_recorded": "<for a course/lab log: the last week or date that has an entry, else empty>", '
           '"weeks_without_topic": [<numbers>], '
           '"problem": "<the main problem in at most 15 words, or empty>"}\n'
           "is_expected_document: the text is the kind of document named as expected (a template or a different document is false). "
           "about_this_course: the subject matches the course named (a document of a different subject is false). "
           "For a course log or lab log, a weekly plan, course plan or lecture plan that lists topics week by week IS the expected document, whatever its title says; it does not need the word log or delivery dates. "
           "complete: false only when the document is an empty template or has headings with nothing under them. Everything else is true. "
           "The text may be only a part of a long file ('[... part left out ...]') and page breaks may look like the end: never call a document incomplete because the text stops or a part is left out. "
           "Lab manuals, reference lists and the other documents do not need an entry for every week. "
           "weeks_without_topic: only for a course log, lab log or weekly plan whose weeks are numbered: the numbers of the past weeks that have no topic at all, else []. Never list the mid-term or final exam week. "
           "Copy names, semesters and sections exactly as they appear; never guess. Write empty strings when something is not in the text.")

SYS_FIND = ("You help audit a university course page on the Slate learning system. You get the announcement text of the page, "
            "the names of the files and activities on it, and a list of required items that a simple name search did not find. "
            "For each required item decide whether the page really contains it under a different or related name "
            "(for example 'Course Cluster Head' or 'Course Area Incharge' with a name and email is TAI information). "
            "Answer ONLY with one JSON object: {\"found\": [{\"item\": \"<item key>\", \"evidence\": \"<the exact words copied from the text or the exact file name>\"}]}. "
            "List only items you are sure about, and copy the evidence exactly. If nothing is found, answer {\"found\": []}.")


SYS_PROOF = ("You check one document of a university course. You are asked for proof, not for an opinion. "
             "Answer ONLY with one JSON object: {\"proof\": \"<up to 25 words copied exactly from the document that show it is the document asked for, or empty when there are none>\", "
             "\"course_words\": \"<the course name exactly as written at the top of the document, or empty when no course is named>\"}. "
             "Never write words that are not in the document. A document that names no course is normal: leave course_words empty.")

SYS_KIND = ("You sort documents of a university course. You are not told what the teacher says it is. Read the document and choose the ONE letter that fits best. "
            "Answer ONLY with one JSON object: {\"letter\": \"<letter>\", \"course_words\": \"<the course name exactly as written in the document, or empty>\"}. The letters:\n"
            "a = objectives; b = learning outcomes (CLOs / LLOs); c = contents, outline or topics of the course or lab; d = course log, lab log or week by week plan; "
            "e = attendance; f = text books, reference books, links or a lab manual; g = marks distribution or grading policy; h = technology and tools used; "
            "i = design skills or techniques practised; j = analysis of effectiveness of the course; q = quiz, assignment or exam paper, or its solution; "
            "m = several of these in one document (for example a complete course outline); x = something else; z = an empty form with nothing filled in")


# ---- fixed rules for course logs and for question papers / solutions (no AI) ----
MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
MON = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*"
LOG_DATES = (re.compile(r"\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b"),
             re.compile(r"\b(\d{1,2})(?!\s?-\s?\d{1,2}\s?[/.])(?!\s?/\s?\d{1,2}\s?[-.])(?!\s?\.\s?\d{1,2}\s?[-/])\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?((?:20)?\d{2})\b"),
             re.compile(r"\b(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]*" + MON + r"\b(?:[\s\-/.,']*(20\d\d|\d\d)\b)?", re.I),
             re.compile(r"(?<!\d[\-/. ])(?<!(?:st|nd|rd|th)[\-/. ])\b" + MON + r"[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?\b(?:[\s,\-/.']*(20\d\d)\b)?", re.I))


def log_dates(text, start, end):
    """Every date written in a course log that lies in the semester. 4/12/26 is read as 4 December and, when that is
    possible too, as 12 April, unless the file shows which one it uses. The date beside a signature ("Date: 08/12/2026") is no class."""
    text = re.sub(r"(?i)\b(date|dated|signed on|submitted on|printed)\s*[:\-]\s*\S+", " ", text or "")
    out = set()

    def add(y, m, d):
        try:
            y = int(y) if y else None
            for yy in ([y + 2000 if y < 100 else y] if y is not None else {start.year, end.year}):
                x = date(yy, int(m), int(d))
                if start <= x <= end:
                    out.add(x)
        except ValueError:
            pass
    for y, m, d in LOG_DATES[0].findall(text):
        add(y, m, d)
    nums = LOG_DATES[1].findall(text)
    # 17/9/26 shows that the file writes the day first, 9/17/26 the month first. Without such a date both are tried.
    day_first, month_first = any(int(a) > 12 for a, _, _ in nums), any(int(b) > 12 for _, b, _ in nums)
    for a, b, y in nums:
        if day_first or not month_first:
            add(y, b, a)
        if month_first or not day_first:
            add(y, a, b)
    for d, m, y in LOG_DATES[2].findall(text):
        add(y, MONTHS[m.lower()[:3]], d)
    for m, d, y in LOG_DATES[3].findall(text):
        add(y, MONTHS[m.lower()[:3]], d)
    return sorted(out)


def own_code(section):
    """"BSCS-3E" or "BSCBS-2A" -> "3E" / "2A"."""
    m = re.search(r"([1-8])\s*-?\s*([A-Q])\s*$", (section or "").upper())
    return m.group(1) + m.group(2) if m else ""


def paper_sections(head):
    """Sections written on a paper: "BSCS – 7E" -> {"7E"}; "BSCS-3A, 3B & C" -> {"3A", "3B", "3C"}."""
    out = set()
    head = re.sub(r"[\u2010-\u2015\u2212]", "-", head or "")
    for m in re.finditer(r"\bBS\s*-?\s*(?:CBS|CS|SE|IT|DS|AI)?\s*-?\s*([1-8])(?:th|rd|nd|st)?\s*-?\s*\(?([A-Q])\b(?!\w)", head, re.I):
        sem = m.group(1)
        out.add(sem + m.group(2).upper())
        rest = head[m.end():m.end() + 60]
        n = re.match(r"\s*(?:to|till|-)\s*(?:BS\s*-?\s*(?:CBS|CS|SE|IT|DS|AI)?\s*-?\s*)?([1-8])?\s*-?\s*([A-Q])\b(?!\w)", rest, re.I)
        if n and (n.group(1) or sem) == sem and n.group(2).upper() > m.group(2).upper():      # "BSCS 4A to 4H": every section between them
            out |= {sem + chr(x) for x in range(ord(m.group(2).upper()), ord(n.group(2).upper()) + 1)}
        while True:
            n = re.match(r"\s*(?:,|/|&|\+|-|\band\b)\s*(?:BS\s*-?\s*(?:CBS|CS|SE|IT|DS|AI)?\s*-?\s*)?([1-8])?\s*-?\s*([A-Q])\b(?!\w)", rest, re.I)
            if not n:
                break
            sem = n.group(1) or sem
            out.add(sem + n.group(2).upper())
            rest = rest[n.end():]
    return out


SYS_ANSWERS = ("You check one quiz or exam document of a university course. Does it hold answers, or only questions? "
               "Worked steps, model code, a filled table or a marked option are answers. "
               'Answer only with JSON: {"has_answers": true or false, "answer_quote": "a few words of one answer copied from the document, or empty"}')


class DownloadsRefused(RuntimeError):
    """Slate is refusing file downloads. The audit must stop: unopened files say nothing about the teacher's work."""


class NoInternet(DownloadsRefused):
    """This computer has no internet. The audit must wait or stop, for the same reason."""


NET_ERROR = re.compile(r"EAI_AGAIN|ENOTFOUND|ECONNRE|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EPIPE|socket hang up|net::ERR_|network|Timeout", re.I)


# ------------------------------------------------------------------ the checker
class ContentChecker:
    def __init__(self, request_context, log, use_mahwar=True, workers=4, semester_start="2026-08-25", today=None, term=None, mid_week=9, page=None, subjects=None):
        self.req = request_context
        self.log = log
        self.workers = workers
        self.subjects = sorted({norm(x) for x in subjects or [] if len(norm(x)) >= 8}, key=len, reverse=True)
        self.cache_dir = Path.home() / "slate-audit" / "cache" / "content"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.semester_start = datetime.strptime(semester_start, "%Y-%m-%d").date()
        self.term = term or term_from_start(self.semester_start)
        self.today = today or date.today()
        self.mid_week = int(mid_week or 9)
        self.page = page        # the Slate tab: needed to show a human check to the person
        self.asked = 0
        self.mahwar = Mahwar(log) if use_mahwar else None
        self.stats = {"files": 0, "downloaded": 0, "from_cache": 0, "unreadable": 0, "ai_answers": 0, "ai_accepted_names": 0}

    # ---------- cache helpers
    def _cache(self, kind, key):
        return self.cache_dir / f"{kind}_{hashlib.sha1(key.encode()).hexdigest()}.json"

    def _get(self, kind, key):
        f = self._cache(kind, key)
        if f.exists():
            try:
                return json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                return None
        return None

    def _put(self, kind, key, value):
        self._cache(kind, key).write_text(json.dumps(value), encoding="utf-8")

    # ---------- downloading (main thread only: the browser connection is not thread-safe)
    def fetch(self, url):
        """Returns {"name", "kind", "pages", "text", "bytes", "sig"} or {"error"}."""
        url = urljoin(SLATE, url)
        try:
            head = self.req.head(url, timeout=60000)
            final = head.url
            size = head.headers.get("content-length", "")
            mod = head.headers.get("last-modified", "")
        except Exception:
            final, size, mod = url, "", ""
        # files are re-read when their size or date changes; without those headers, once a day
        sig = f"{final}|{size}|{mod}" if (size and mod) else f"{final}|{self.today.isoformat()}"
        if True:
            hit = self._get("file2", sig)
            if not hit:   # read by an older version: still good when that version had not cut it
                old = self._get("file", sig)
                if old and len(old.get("text") or "") < OLD_KEEP - 50 and not (old.get("kind") == "pdf" and (old.get("pages") or 99) > 8):
                    hit = old
            if hit and hit.get("kind") == "other" and (hit.get("name") or final.split("?")[0]).lower().endswith((".doc", ".rtf")):
                hit = None      # saved before old Word files could be read
            if hit:
                self.stats["from_cache"] += 1
                return hit
        if size and size.isdigit() and int(size) > MAX_BYTES:
            return {"kind": "unopened", "pages": None, "text": "", "bytes": int(size), "large": True, "name": final.split("?")[0].split("/")[-1], "sig": sig}
        try:
            r = self.req.get(url, timeout=120000)
            if not r.ok:
                out = {"error": f"download failed (HTTP {r.status})", "sig": sig}
                if r.status in (401, 403, 429, 500, 502, 503, 504):
                    out["refused"] = r.status
                    out["check"] = r.headers.get("cf-mitigated", "") == "challenge"
                    try:   # kept for the log: who refused and what the page says
                        body = re.sub(r"<(script|style).*?</\1>|<[^>]+>", " ", r.text()[:20000], flags=re.S | re.I)
                        out["says"] = (r.headers.get("server", "") + ": " + re.sub(r"\s+", " ", body).strip())[:200]
                        out["check"] = out["check"] or "just a moment" in out["says"].lower()
                    except Exception:
                        pass
                return out
            if "/login/" in r.url:
                return {"error": "NOT_LOGGED_IN", "sig": sig}
            data = r.body()
        except Exception as e:
            out = {"error": "download failed: " + str(e)[:80], "sig": sig}
            if NET_ERROR.search(str(e)):
                out["lost"] = True
            return out
        name = r.url.split("?")[0].split("/")[-1]
        from urllib.parse import unquote
        info = read_file(unquote(name), data)
        info.update({"name": unquote(name), "bytes": len(data), "sig": sig})
        info["text"] = info["text"][:KEEP_CHARS]
        self.stats["downloaded"] += 1
        if not info.get("error"):
            self._put("file2", sig, info)
        return info

    def _try_again_or_stop(self, urls, need):
        """Several files in a row refused: wait once, try them again, and stop the audit when Slate still refuses."""
        last = need[urls[-1]]
        while last.get("check") and self.page is not None and self.asked < self.ask_limit:
            import human_check
            self.asked += 1
            if not human_check.ask_person(self.page, urljoin(SLATE, next((u for u in urls if ".pdf" in u.lower()), urls[0])), self.log):
                raise DownloadsRefused("the human check was not passed")
            self.req = human_check.WindowFiles(self.page)
            last = need[urls[0]] = self.fetch(urls[0])
            if not last.get("refused"):
                for u in urls[1:]:
                    need[u] = self.fetch(u)
                return
            self.log("Slate asks again.")
        if last.get("check"):
            raise DownloadsRefused(f"HTTP {last['refused']}, Slate still asks for the human check"
                                   + (f" after it was shown {self.asked} times" if self.asked else ""))
        self.log(f"Slate refused {len(urls)} files in a row (HTTP {last['refused']}). Waiting 45 seconds, then trying once more.")
        time.sleep(self.wait)
        for n, u in enumerate(urls):
            need[u] = self.fetch(u)
            if n == 0 and need[u].get("refused"):
                raise DownloadsRefused(f"HTTP {need[u]['refused']}" + (f", {need[u]['says']}" if need[u].get("says") else ""))

    net_waits = (5, 15, 30, 60, 120, 180, 240, 240)    # about 15 minutes

    def _read_all(self, need):
        """Downloads every address in need (a dict). A file that Slate refuses once is read again at the end."""
        in_a_row, good, refused = [], 0, []
        for i, url in enumerate(list(need)):
            need[url] = self.fetch(url)
            if need[url].get("lost"):
                need[url] = self._again_when_online(url)
            if need[url].get("refused"):
                in_a_row.append(url)
                refused.append(url)
            else:
                in_a_row, good = [], good + 1
            if len(in_a_row) >= 5 or need[url].get("check") or (in_a_row and not good and i + 1 == len(need)):
                self._try_again_or_stop(in_a_row, need)
                in_a_row, good = [], good + 1
            if need[url].get("error") == "NOT_LOGGED_IN":
                raise RuntimeError("NOT_LOGGED_IN")
            if (i + 1) % 100 == 0:
                self.log(f"PROGRESS files {i + 1}/{len(need)}")
        again = [u for u in refused if need[u].get("refused")]
        if again:
            self.log(f"Slate did not give {len(again)} files the first time (HTTP {need[again[0]]['refused']}): reading them once more")
            time.sleep(10)
            for u in again:
                info = self.fetch(u)
                need[u] = self._again_when_online(u) if info.get("lost") else info

    def _online(self):
        try:
            return self.req.get(SLATE + "/login/index.php", timeout=30000).status < 500
        except Exception:
            return False

    def _again_when_online(self, url):
        """The file did not come because of the internet, which says nothing about the teacher. Wait and read it again;
        without internet the audit stops. A file that fails while Slate answers is marked as not opened, never as wrong."""
        slow = 0
        for n, s in enumerate(self.net_waits):
            if n == 0:
                self.log("The internet connection was lost. Waiting for it, nothing is marked wrong because of this.")
            time.sleep(s)
            if not self._online():
                continue
            info = self.fetch(url)
            if not info.get("lost"):
                return info
            slow += 1
            if slow >= 3:
                self.stats["not_opened"] = self.stats.get("not_opened", 0) + 1
                return {"kind": "unopened", "pages": None, "text": "", "bytes": 0, "name": url.split("?")[0].split("/")[-1], "sig": info.get("sig", url)}
        raise NoInternet("no internet on this computer for 15 minutes")

    wait = 45
    ask_limit = 3   # how often one audit may show the check to the person

    # ---------- main entry
    def run(self, jobs):
        """
        jobs: list of {"row": n, "kind": "theory"/"lab", "title": course title, "section": "BSCS-3A",
                       "teacher": name, "items": {...}, "checks": {...}}
        Changes job["items"] in place.
        """
        ai = self.mahwar if (self.mahwar and self.mahwar.ok) else None
        if self.mahwar and not self.mahwar.ok:
            self.log(f"NOTE: MahwarGPT not used: {self.mahwar.why_not}. Only page and name checks are done.")

        # 1. missing announcement items -> MahwarGPT looks for other names (no download needed)
        if ai:
            todo = [j for j in jobs if j["checks"].get("missing")]
            self.log(f"CONTENT step 1/3: asking MahwarGPT about missing announcement items in {len(todo)} rows")
            with ThreadPoolExecutor(self.workers) as ex:
                for _ in as_completed([ex.submit(self._find_missing, j, ai) for j in todo]):
                    pass

        # 2. download every file that needs reading
        need = {}
        for j in jobs:
            for key, files in j["checks"].get("material", {}).items():
                if j["items"][key]["v"] in ("Yes", "Invalid"):
                    for f in files[:2]:
                        if f.get("url"):
                            need[f["url"]] = None
            for key, files in j["checks"].get("samples", {}).items():
                if j["items"][key]["v"] in ("Yes", "Invalid") or "samples found" in j["items"][key].get("note", "") or "one sample upload" in j["items"][key].get("note", ""):
                    for f in files[:4]:
                        if f.get("url"):
                            need[f["url"]] = None
            for key, files in j["checks"].get("papers", {}).items():     # every question paper and every solution, section by section
                if j["items"][key]["v"] == "Yes":
                    for f in files[:3]:
                        if f.get("url"):
                            need[f["url"]] = None
        self.log(f"CONTENT step 2/3: reading {len(need)} files (files read before are reused)")
        self._read_all(need)
        self.stats["files"] = len(need)

        # 3. judge: samples by page count, course files with fixed rules + MahwarGPT
        self.log(f"CONTENT step 3/3: checking course files{' with MahwarGPT' if ai else ''}")
        tasks = []
        with ThreadPoolExecutor(self.workers) as ex:
            for j in jobs:
                for key, files in j["checks"].get("samples", {}).items():
                    if any(f.get("url") in need for f in files[:4]):
                        self._judge_samples(j, key, [(f, need.get(f.get("url"))) for f in files[:4]])
                self._same_samples(j, need)
                self._judge_papers(j, need, ai)
                for key, files in j["checks"].get("material", {}).items():
                    if j["items"][key]["v"] in ("Yes", "Invalid"):
                        tasks.append(ex.submit(self._judge_material, j, key, [(f, need.get(f.get("url"))) for f in files[:2]], ai))
            done = 0
            for _ in as_completed(tasks):
                done += 1
                if done % 200 == 0:
                    self.log(f"PROGRESS course files checked {done}/{len(tasks)}")
        try:
            self._keep_proof(jobs)
        except Exception as e:      # the audit result never depends on the proof copies
            self.log(f"Proof copies not saved: {str(e)[:120]}")
        if ai:
            self.stats["ai_answers"] = self.mahwar.calls
        return self.stats

    def _keep_proof(self, jobs):
        """Copies of the files behind every "same file" finding, with their fingerprint (SHA-256) and upload time,
        in ~/slate-audit/proof/<date>/: the teacher may replace the files after the email."""
        import csv
        root = Path.home() / "slate-audit" / "proof" / self.today.isoformat()
        rows = []
        for j in jobs:
            for key, it in j["items"].items():
                note = str(it.get("note") or "")
                if it.get("v") == "Yes" or not re.search(r"same file|same content", note):
                    continue
                keys = {key} | {f"Q{n}{key[2:]}" for n in re.findall(r"\b(?:Quiz|solution of Quiz) (\d)", note)}
                files = {f["url"]: (k, f) for part in ("samples", "material", "papers") for k in sorted(keys)
                         for f in (j["checks"].get(part, {}) or {}).get(k, []) if isinstance(f, dict) and f.get("url")}
                folder = root / re.sub(r"[^\w .-]+", " ", f"{j.get('course_id') or ''} {j['title']}").strip()[:90] / key
                for url, (k, f) in list(files.items())[:8]:
                    r = self.req.get(urljoin(SLATE, url), timeout=120000)
                    if not r.ok or "/login/" in r.url:
                        continue
                    data = r.body()
                    folder.mkdir(parents=True, exist_ok=True)
                    name = re.sub(r'[\\/:*?"<>|]+', " ", f"{k[:2] if k[0] in 'QA' else k[:3]} - {f['name']}")[:120]
                    if not re.search(r"\.\w{2,5}$", name):
                        name += Path(r.url.split("?")[0]).suffix
                    (folder / name).write_bytes(data)
                    rows.append([datetime.now().isoformat(timespec="seconds"), j["title"], key, note, k, f.get("parent", ""), f["name"], urljoin(SLATE, url),
                                 r.headers.get("last-modified", ""), len(data), hashlib.sha256(data).hexdigest()])
        if rows:
            new = not (root / "proof.csv").exists()
            with open(root / "proof.csv", "a", newline="", encoding="utf-8-sig") as fh:
                w = csv.writer(fh)
                if new:
                    w.writerow(["Copied at", "Course", "Item", "Finding", "File belongs to", "Folder on Slate", "File name", "Slate address", "Uploaded (Slate)", "Bytes", "SHA-256"])
                w.writerows(rows)
            self.log(f"Proof copies saved: {len(rows)} files in {root}")

    # ---------- 1. missing items
    def _find_missing(self, job, ai):
        ch = job["checks"]
        missing = ch["missing"]
        labels = "\n".join(ch.get("labels", []))[:7000]
        names = [f["name"] if not f.get("parent") else f["parent"] + " / " + f["name"] for f in ch.get("files", [])]
        want = []
        for m in missing:
            short = m["key"].split("_", 1)[1]
            desc = (LAB_HELP.get(short) if m["key"].startswith("L_") else None) or ITEM_HELP.get(short) or ANN_HELP.get(short) or m["label"]
            want.append(f'- {m["key"]}: {m["label"]} ({desc})')
        user = (f"Course: {job['title']}\nRow type: {job['kind']}\n\nRequired items not found by name:\n" + "\n".join(want) +
                f"\n\nAnnouncement text:\n\"\"\"\n{labels}\n\"\"\"\n\nFile and activity names:\n" + "\n".join(names[:250]))
        key = "find|" + PROMPT_VERSION + "|" + hashlib.sha1(user.encode()).hexdigest()
        ans = self._get("ai", key)
        if ans is None:
            ans = ai.ask_json(SYS_FIND, user)
            if ans is None:
                return
            self._put("ai", key, ans)
        hay_lab = norm(labels)
        by_name = {norm(n): f for n, f in zip(names, ch.get("files", []))}
        keys = {m["key"] for m in missing}
        taken = {f.get("url") or f["name"] for fs in ch.get("material", {}).values() for f in fs}
        for hit in (ans.get("found") or []):
            k, evid = hit.get("item"), (hit.get("evidence") or "").strip()
            if k not in keys or len(norm(evid)) < 5:
                continue
            ne = norm(evid)
            fmatch = next((f for n, f in by_name.items() if ne == n or ne in n), None)
            short = k.split("_", 1)[1]
            # Only evidence that is really on the page, and that fits the item without asking MahwarGPT.
            # A file is opened first (see _judge_material).
            is_file = bool(fmatch and short in ITEM_HELP and fmatch.get("url"))
            bad_file = is_file and re.search(r"quiz|assignment|solution|sample|\bbest\b|average|\bavg|worst|\blec(ture)?s? ?\d|\bmid\b|\bfinal", norm(fmatch["name"]))
            # "Assignment-01 (CLO 1)" is not the learning outcomes; "g. List of Reference Material" is not item f
            if short in ITEM_HELP and not is_file:
                bad_file = re.search(r"\bquiz|assignment|\blab task|solution|\bsample", ne) and len(ne) < 90 and not (short == "g" and len(re.findall(r"\d\s*%", evid)) >= 3)
            letter = re.match(r"\s*([a-j])\s*[.)_]", fmatch["name"], re.I) if fmatch else None
            if fmatch and short in ITEM_HELP:
                shown = fmatch["name"].replace("_", " ")
                if OUTLINE_NAME.search(shown) or (fmatch.get("url") or fmatch["name"]) in taken:
                    bad_file = True      # an outline, or a file that already counts for another item
            bad_file = bad_file or bool(letter and short in ITEM_HELP and letter.group(1).lower() != short)
            if (ne in hay_lab or fmatch) and (bad_file or not (is_file or text_fits(short, job["kind"], evid))):
                job["items"][k]["ev"] = f"{CHECK}: MahwarGPT suggested \"{evid[:120]}\""
                self.stats["ai_not_accepted"] = self.stats.get("ai_not_accepted", 0) + 1
                continue
            if ne in hay_lab or fmatch:
                job["items"][k] = {"v": "Yes", "ev": evid[:200], "note": "found by MahwarGPT under another name"}
                self.stats["ai_accepted_names"] += 1
                if fmatch and short in ITEM_HELP:
                    taken.add(fmatch.get("url") or fmatch["name"])
                if is_file:
                    ch.setdefault("material", {})[k] = [fmatch]

    # ---------- 3a. samples
    QUALITY = (re.compile(r"best\b|\bbst\b|\bbee?s+t\b|\b(highest|maximum|max|top|excellent|good)\b"),
               re.compile(r"(?<!below )(average|avg)\b|\b(medium|moderate|middle)\b"),
               re.compile(r"(worst|wrost|wrst|wrt|wst|verst|vorst|loowest)\b|\bbelow (average|avg)\b|\b(worse|lowest|minimum|min|poor|weak)\b"))

    def _kinds(self, text):
        t = norm(text)
        if re.search(r"(\b|\d)baw\b|\bb a w\b", t):   # "Qz2BAW" = best, average, worst
            return {0, 1, 2}
        return {i for i, q in enumerate(self.QUALITY) if q.search(t)}

    def _combined(self, key, pairs):
        """Best, average and worst uploaded together in one file? Returns the reason to accept it, or ""."""
        names = set().union(*[self._kinds(f["name"]) for f, _ in pairs]) if pairs else set()
        least = 6 if key.startswith(("MID", "FIN")) else 3   # three exam papers of 2+ pages, or three quizzes/assignments
        for f, info in pairs:
            if info and info.get("kind") == "image" and len(pairs) == 1 and not key.startswith(("MID", "FIN")) \
                    and len(self._kinds(f["name"])) != 1 and re.search(r"samples\b", norm(f["name"])):
                return f"one photo accepted as best, average and worst together: {f['name']}"
            if not info or info.get("error") or info.get("kind") == "image":
                continue
            pages = info.get("pages") or 0
            # the file itself says so (typed headings such as "Best", "Average", "Worst")
            if pages >= 3 and len(names | self._kinds((info.get("text") or "")[:KEEP_CHARS])) == 3:
                return f"best, average and worst are in one file: {f['name']} ({pages} pages)"
            # scanned papers have no text: a single upload, not named after one sample only, long enough to hold all three
            if len(pairs) == 1 and len(self._kinds(f["name"])) != 1 and pages >= least:
                return f"one file with {pages} pages accepted as best, average and worst together: {f['name']}"
        return ""

    def _judge_samples(self, job, key, pairs):
        it = job["items"][key]
        note = it.get("note") or ""
        if "samples found" in note or "one sample upload" in note:
            why = self._combined(key, pairs)
            if why:
                note = re.sub(r"only one sample upload \(best, average and worst needed\)|only \d of 3 samples found", lambda _: why, note)
                it["note"] = note
                if it["v"] == "Invalid":
                    it["v"] = "Yes"
        if it["v"] not in ("Yes", "Invalid"):   # marks missing: stays No, only the note was corrected
            return
        one_page, images, unread, late = [], [], [], []
        for f, info in pairs:
            if info and info.get("kind") == "unopened":
                late.append(f["name"])
            elif not info or info.get("error"):
                unread.append(f["name"])
            elif info.get("kind") == "image":
                images.append(f["name"])
            elif info.get("pages") is not None and info["pages"] <= 1:
                one_page.append(f["name"])
        notes = [note] if note else []
        exam = key.startswith(("MID", "FIN"))
        if not exam:        # a one-page quiz or assignment sample is complete, as a PDF or as a photo
            one_page = images = []
        if one_page:
            notes.append("only 1 page: " + ", ".join(one_page[:3]))
            it["v"] = "Invalid"
        if images:
            sets = job["checks"].get("sample_sets", {}).get(key) or {}
            if len(sets) == 3 and min(sets.values()) >= 2:
                notes.append("samples are photos in the folders Best (%d), Average (%d) and Worst (%d)" % tuple(sets.get(k, 0) for k in ("best", "average", "worst")))
                images = []
            else:
                notes.append("uploaded as single images, check every page is there: " + ", ".join(images[:3]))
                if it["v"] == "Yes" and len(images) == len(pairs):
                    it["v"] = "Invalid"
        if unread:
            notes.append("could not open: " + ", ".join(unread[:3]))
        if late:
            notes.append("too large or too slow to open, counted by the name: " + ", ".join(late[:3]))
        if exam and not (one_page or images or unread or late):
            notes.append("every sample has more than one page")
        it["note"] = "; ".join(n for n in notes if n)

    def _same_samples(self, job, need):
        """The same scan uploaded as a sample of two different quizzes: it can be right for one of them only."""
        seen = {}
        for key, files in sorted(job["checks"].get("samples", {}).items()):
            it = job["items"][key]
            if not key.startswith(("Q", "MID", "FIN")) or it["v"] not in ("Yes", "Invalid"):
                continue
            again, twice = [], []
            here, same = {}, {}
            for f in files[:4]:
                info = need.get(f.get("url")) or {}
                size = info.get("bytes")
                if not size or size < 5000:
                    continue
                k = (size, info.get("pages"))
                kinds = self._kinds(f["name"])
                same[k] = same.get(k, set()) | kinds
                if k in here and here[k][1] != f.get("url") and len(kinds) == 1 and len(here[k][2]) == 1 and kinds != here[k][2]:
                    twice.append((k, f"{here[k][0]} and {f['name']}"))     # the same scan named "best" and "average"
                here.setdefault(k, (f["name"], f.get("url"), kinds))
                if k in seen and seen[k][0] != key and seen[k][1] != f.get("url") and key.startswith("Q"):
                    again.append((f["name"], seen[k][0][1]))
                if key.startswith("Q"):
                    seen.setdefault(k, (key, f.get("url")))
            # one file with all three papers, uploaded three times under the three names, is accepted
            twice = [t for k, t in twice if not (len(same[k]) == 3 and (k[1] or 0) >= (3 if key.startswith("Q") else 6))]
            if twice:
                it["v"] = "Invalid"
                it["note"] = "; ".join(x for x in [it.get("note", ""), "the same file under two names: " + twice[0]] if x)
            if again:
                it["v"] = "Invalid"
                it["note"] = "; ".join(x for x in [it.get("note", ""), f"same file as in Quiz {again[0][1]}: " + ", ".join(a for a, _ in again[:3])] if x)

    # ---------- 3b. question papers and solutions: each one is opened for its own course and section (fixed rules, no AI)
    _wrong_twin = {}

    @staticmethod
    def _fit(plain, paper):
        """How much of the paper's words are in the solution, 0..1."""
        skip = {"the", "and", "for", "of", "to", "in", "a", "is", "are", "quiz", "marks", "total", "time", "minutes", "question", "software", "engineering", "name", "section", "date", "course"}
        q = {w for w in (paper or ("",))[0].split() if len(w) > 3 and w not in skip}
        return len(q & set(plain.split())) / len(q) if len(q) >= 8 else 0.0

    def _judge_papers(self, job, need, ai=None):
        self._wrong_twin = {}
        texts = {}      # what was read, to find the same paper under two items
        for key, files in job["checks"].get("papers", {}).items():
            it = job["items"][key]
            if it["v"] != "Yes":
                continue
            good, bad, blind = [], [], []
            for f in files[:3]:
                info = need.get(f.get("url"))
                if not info or info.get("error"):
                    blind.append(f"{f['name']}: could not open")
                    continue
                why, seen = self._paper_problem(job, key, f, info, texts, by_order="counted in date order" in (it.get("note") or ""), ai=ai)
                (bad if why else good if seen else blind).append(f"{f['name']}: {why or ('opened and checked' if seen else 'no readable text (scanned), counted by its name')}")
            self.stats["papers"] = self.stats.get("papers", 0) + len(good) + len(bad)
            if bad and not good and not blind:
                it["v"] = "Invalid"
            it["note"] = "; ".join(x for x in [it.get("note", "")] + (good[:1] or (bad + blind)[:3]) if x)
        for k, why in self._wrong_twin.items():
            it = job["items"][k]
            if it["v"] == "Yes" and len(job["checks"]["papers"].get(k, [])) == 1:
                it["v"], it["note"] = "Invalid", why

    @staticmethod
    def _on_quiz_day(job, n, text):
        """Is the paper dated on the day of this quiz (as written in the name of the quiz on Slate), one day more or less?"""
        def days(t):
            out = set()
            for d, m, y in re.findall(r"\b(\d{1,2})(?!\s?-\s?\d{1,2}\s?[/.])(?!\s?/\s?\d{1,2}\s?[-.])(?!\s?\.\s?\d{1,2}\s?[-/])\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?((?:20)?\d{2})\b", t or ""):
                try:
                    out.add(date(int(y) + (2000 if int(y) < 100 else 0), int(m), int(d)))
                except ValueError:
                    pass
            return out
        rx = re.compile(r"\bquiz\W{0,5}(?:no|number)?\W{0,3}0?" + str(n) + r"(?!\d)", re.I)
        held = set()
        for x in job.get("checks", {}).get("files", []):
            name = x["name"].replace("_", " ")
            if not x.get("url") and rx.search(name):
                held |= days(name)
        return any(abs((a - b).days) <= 1 for a in held for b in days(text))

    def _paper_problem(self, job, key, f, info, texts, by_order=False, ai=None):
        """Returns (reason, readable). Only reasons that can be read in the file itself."""
        text = info.get("text") or ""
        plain = norm(text)
        what = "solution" if key.endswith("_s") else "question paper"
        if len(plain) < 40:
            if info.get("kind") in ("docx", "text") and not info.get("pics") and (info.get("bytes") or 0) < 25000:
                return "the file is empty", True
            return "", False
        head = text[:1500]
        flat = re.sub(r"\s+", " ", head)
        own = own_code(job["section"])
        codes = paper_sections(flat)
        if not codes and re.fullmatch(r"[1-8][A-Q]", own):      # "DLD (BS Cyber Security - B)" gives only the letter
            codes = {own[0] + x.upper() for x in re.findall(r"\bBS\s+(?:in\s+)?(?:cyber\s*security|computer\s*science|software\s*engineering)\s*[-\u2010-\u2015]\s*([A-H])\b(?!\w)", flat, re.I)}
        if codes and re.fullmatch(r"[1-8][A-Q]", own) and own not in codes:
            return f"written for section {', '.join(sorted(codes))}, this is {own}", True
        terms = {(a.lower(), int(b) % 100) for a, b in re.findall(r"\b(spring|fall|summer)\W{0,3}(20\d\d|\d\d)\b", flat, re.I)}
        now = re.match(r"(\w+) (\d+)", self.term or "")
        if terms and now and (now.group(1).lower(), int(now.group(2)) % 100) not in terms:
            a, b = sorted(terms)[0]
            return f"shows another semester ({a.title()} 20{b:02d}), this is {self.term}", True
        kind, n = key[0], key[1:2]
        if kind == "Q":
            nums = {int(x) for x in re.findall(r"\bquiz\W{0,5}(?:no|number|num)?\W{0,5}0?([1-6])\b(?!\s*(?:\d|%|marks?|min|pts?|points?|/))", flat, re.I)}
            if nums and int(n) not in nums and not by_order and self._on_quiz_day(job, n, flat):
                nums = {int(n)}      # only the number in the heading is a slip: the date is the date of this quiz
            if len(nums) == 1 and int(n) not in nums and not by_order:
                mine, its = set(plain.split()), set(texts.get(f"Q{min(nums)}{key[2:]}", ("",))[0].split())
                if len(its) >= 15 and len(mine) >= 15 and len(mine & its) < 0.75 * min(len(mine), len(its)):
                    nums = {int(n)}      # that quiz has its own, different paper: only the heading was not changed
            if nums and int(n) not in nums and not by_order:
                # a slip in the heading: the solution answers the questions of the right paper
                q = set(texts.get(key[:2] + "_q", ("",))[0].split()) if what == "solution" else set()
                w = set(plain.split())
                if len(q) < 15 or len(q & w) < 0.6 * min(len(q), len(w)):
                    return f"written as Quiz {', '.join(map(str, sorted(nums)))}, but uploaded as Quiz {n}", True
            if not re.search(r"\bquiz", flat, re.I) and re.search(r"\b(mid|final)\s*-?\s*term\b", flat, re.I):
                return "it is an exam paper, not a quiz", True
        elif key.startswith("MID"):
            if re.search(r"\bfinal\s*-?\s*(term|exam)", flat, re.I) and not re.search(r"\bmid", flat, re.I):
                return "it is a final-term paper, not the mid-term", True
        m = re.search(r"\b(?:course|subject)\s*(?:title|name)?\s*[:\-]\s*([^\n:]{4,70})", head, re.I)
        if m:       # only what is written after "Course Title:" counts, and only when it is a course of the department
            other = self._title_of_other(job["title"], m.group(1))
            if other:
                return f"written for another course ({other.title()})", True
        for k, (t, size, nm, url) in texts.items():
            # one upload that serves as paper and solution ("Quiz 1 with key") is not compared with itself
            if len(plain) >= 80 and t == plain and url != (f.get("url") or key):
                pair = {k[:-2], key[:-2]}
                # The same file as paper and as solution is fine when it holds the answers (seen in 10 of 10 real cases).
                if len(pair) == 1 and size == info.get("bytes") and not self._has_answers(text, info, f["name"], ai):
                    return f"same file as the question paper ({nm}), no answers in it", True
                if len(pair) == 2 and k[-2:] == key[-2:]:
                    other = f"Quiz {k[1]}" if k[0] == "Q" else "the mid-term"
                    if what == "solution" and self._fit(plain, texts.get(key[:-2] + "_q")) > self._fit(plain, texts.get(k[:-2] + "_q")) + 0.1:
                        self._wrong_twin[k] = f"{nm}: it is the solution of Quiz {n}, the same file is uploaded there"
                        continue
                    return f"same content as {nm} of {other}", True
        texts[key] = (plain, info.get("bytes"), f["name"], f.get("url") or key)
        return "", True

    def _has_answers(self, text, info, name, ai):
        """Wrong only when both agree: no word about an answer in the file, and MahwarGPT finds no answer in it."""
        if re.search(r"solution|\bans(wers?)?\b|\bkey\b|\bsol\b", text + " " + name.replace("_", " "), re.I) or not ai:
            return True
        ans = self._ask(ai, "answers", SYS_ANSWERS, f"Document text:\n\"\"\"\n{text[:TEXT_CHARS]}\n\"\"\"", info, name)
        return ans.get("has_answers") is not False

    def _title_of_other(self, title, written):
        own = norm(re.split(r"-\s*(?:BS|MS|PhD)", title or "")[0])
        w = norm(written)
        small = ("introduction", "advance", "advanced", "applied", "and", "the", "for", "with")
        mine = [x for x in own.split() if len(x) > 2 and x not in small]
        if not own or any(x[:5] in w for x in mine) or "".join(x[0] for x in mine) in w.split():
            return ""
        return next((x for x in self.subjects if w.startswith(x) and x != own), "")

    # ---------- 3c. course files a-j
    def _judge_material(self, job, key, pairs, ai):
        it = job["items"][key]
        short = key.split("_", 1)[1]
        results = []
        for f, info in pairs:
            if not info or info.get("error"):
                results.append(("Invalid", f["name"] + ": could not open (" + ((info or {}).get("error") or "unknown error") + ")"))
                continue
            results.append(self._judge_one(job, short, f, info, ai, guess=(it.get("note") or "").startswith("found by MahwarGPT")))
        if not results:
            return
        order = {"Yes": 0, "Invalid": 1}
        best = min(results, key=lambda r: order[r[0]])
        prev = it.get("note", "")
        if prev.startswith("found by MahwarGPT") and best[0] == "Invalid" and re.search(r": not a |another course|no readable text|empty template", best[1]):
            # only a guess of MahwarGPT, and the file turned out to be something else: the teacher did not upload it
            it.update({"v": "No", "ev": "", "note": "normally uploaded at end of semester" if short == "j" else ""})
            return
        if it["v"] == "Yes":
            it["v"] = best[0]
        it["note"] = "; ".join(x for x in [prev, best[1]] if x)

    def _judge_one(self, job, short, f, info, ai, guess=False):
        text = info.get("text") or ""
        name = f["name"]
        if len(text) < 40:
            if info.get("kind") in ("docx", "pptx", "xlsx", "text") and not info.get("pics") and (info.get("bytes") or 0) < 150000:
                return ("Invalid", f"{name}: the file is empty")
            if guess:
                return ("Invalid", f"{name}: no readable text")
            if info.get("kind") == "unopened":
                return ("Yes", f"{name}: " + (f"too large to open ({info['bytes'] // 1048576} MB)" if info.get("large") else "did not open in time") + ", counted by its name")
            return ("Yes", f"{name}: a scan or picture without text, counted by its name")
        links = re.findall(r"https?://\S+", text)
        if short in ("f", "g") and links and not guess and len(re.sub(r"https?://\S+", "", text).strip()) < 30:
            return ("Yes", f"{name}: holds only a link, not opened by the audit ({links[0][:120]})")
        head = text[:3000]
        problems = []
        # fixed rules first
        own = own_code(job["section"])
        codes = {(a + b.upper()) for a, b in SECTION_CODE.findall(head)}
        if codes:
            codes |= paper_sections(head)       # "BSCS-5C&5J" is written for both
        # "Section (s): BSCS F" under an old course line "BSCS-4D-112001-S26": the filled field decides
        field = re.search(r"\bsections?\s*(?:\(\s*s\s*\))?\s*[:\-]?\s*BS\s*-?\s*(?:CBS|CS|SE|IT|DS|AI)?\s*-?\s*([1-8])?\s*-?\s*([A-Q])\b(?!\w)", head, re.I)
        if not codes and not field:         # "Section (s)  5 A" without the degree
            bare = re.search(r"\bsections?\s*\(\s*s\s*\)\s*[:\-]?\s*([1-8])\s*-?\s*([A-Q])\b(?![\w&,/])", head, re.I)
            if bare:
                codes = {bare.group(1) + bare.group(2).upper()}
        if field and own and (field.group(1) or own[0]) + field.group(2).upper() == own:
            codes = set()
        if codes and own and own not in codes:
            return ("Invalid", f"{name}: written for section {', '.join(sorted(codes))}, this is {own}")
        old = other_term(head, self.term)
        if old:
            return ("Invalid", f"{name}: shows another semester ({old}), this is {self.term}")
        if not ai:
            late = (self._log_old(text) or self._log_behind(job, text)) if short == "d" else ""
            return ("Invalid", f"{name}: {late}") if late else ("Yes", "")
        expected = (LAB_HELP.get(short) if job["kind"] == "lab" else None) or ITEM_HELP.get(short, short)
        expected = expected.replace(" (theory) or lab manual (lab)", "").replace(" (theory) or reference material (lab)", "").replace("Course (or lab)", "Course").replace("Course log (or lab log)", "Course log")
        weeks_so_far = max(1, min(16, ((self.today - self.semester_start).days // 7) + 1))
        limit = LOG_CHARS if short == "d" else TEXT_CHARS
        body = text
        if len(text) > limit:
            body = text[:limit - 5000] + "\n[... part left out ...]\n" + text[-5000:]
        user = (f"Course: {job['title']}\nSection: {job['section']}\nTeacher in the department list: {job['teacher'] or 'unknown'}\n"
                f"Current semester: {self.term} (started {self.semester_start:%d %B %Y}; today is {self.today:%d %B %Y}, about week {weeks_so_far}). Week {self.mid_week} is the mid-term exam week: no lecture, lab or topic is expected in it.\n"
                f"Expected document: {expected}\nFile name: {name}\n\nDocument text:\n\"\"\"\n{body}\n\"\"\"")
        key = "doc|" + PROMPT_VERSION + "|" + info.get("sig", name) + "|" + hashlib.sha1(user.encode()).hexdigest()
        ans = self._get("ai", key)
        if ans is None:
            ans = ai.ask_json(SYS_DOC, user)
            if ans is None:
                return ("Yes", f"{name}: content not checked (MahwarGPT did not answer)")
            self._put("ai", key, ans)
        # MahwarGPT alone never decides against a teacher, and its "yes" is not taken blindly either.
        # Its answer is compared with the words in the file; when the two disagree the file is asked about again (_settle).
        said = f" ({ans.get('problem')})" if ans.get("problem") else ""
        fits = words_fit(short, job["kind"], text)
        other = self._other_course(job["title"], text)
        wrong_doc, wrong_course = ans.get("is_expected_document") is False, ans.get("about_this_course") is False
        doubt = ""
        if guess and (wrong_doc or wrong_course or not fits):
            return ("Invalid", f"{name}: not a {expected.lower()}{said}")
        if wrong_doc and not fits:
            return ("Invalid", f"{name}: not a {expected.lower()}{said}")
        if wrong_course and other:
            return ("Invalid", f"{name}: written for another course ({other.title()})")
        if short == "d" and not fits and len(text) < 1500:
            return ("Invalid", f"{name}: the log is an empty template, no date, week or topic is written")
        if wrong_doc or wrong_course or (not fits and len(text) >= 200) or other:
            verdict = self._settle(job, short, name, info, body, expected, ai, wrong_doc or wrong_course, fits)
            if verdict:
                return ("Invalid", f"{name}: {verdict}")
            doubt = "asked again, accepted"
        sem = ans.get("semester_written") or ""
        if sem and other_term(sem, self.term):
            return ("Invalid", f"{name}: shows another semester ({sem}), this is {self.term}")
        # theory/lab folder files (a-j) are generic: semester, teacher and section need not be written on them
        # (an old semester or another section written on them still counts as Invalid, above)
        notes = []
        if not sem and not shows_term(text, self.term):
            notes.append("semester not written")
        tname = ans.get("teacher_name_written") or ""
        if not tname and not self._teacher_in(job["teacher"], text):
            notes.append("teacher name not written")
        why = ans.get("problem") or ""
        about_weeks = bool(re.search(r"\b(weeks?|entr(y|ies)|stops?|ends? at|cut|truncat|partial|mid ?-?term)\b", why, re.I))
        if short == "d":
            gaps = self._gaps(ans.get("weeks_without_topic"), text, weeks_so_far)
            written = sorted({int(x) for x in re.findall(r"\bweek\W{0,4}(\d{1,2})\b", text, re.I)})
            steps = {b - a for a, b in zip(written, written[1:])}
            if len(written) >= 4 and len(steps) == 1 and steps.pop() >= 2:
                gaps = []       # one row for two or three weeks together: "Week 3", "Week 6", "Week 9"
            if len(gaps) > 1 and len(set(re.findall(r"\bweek\W{0,4}(\d{1,2})\b", text, re.I))) < 6:
                doubt = doubt or "empty weeks not confirmed by the text"
            elif len(gaps) > 1:   # one empty week (holiday, late start) is accepted
                problems.append("no topic written for week " + ", ".join(map(str, gaps)))
            elif ans.get("complete") is False and not about_weeks and len(text) < 1500 and not fits:
                problems.append("incomplete" + (f" ({why})" if why else ""))
        elif ans.get("complete") is False and not about_weeks and len(text) < 3000:
            # a long, filled document is never "incomplete": only short, empty templates are
            if fits:
                doubt = doubt or "complete by the words in it"
            else:
                problems.append("incomplete" + (f" ({why})" if why else ""))
        if short == "d" and not problems:
            late = self._log_old(text) or self._log_behind(job, text)
            if late:
                problems.append(late)
        if problems:
            return ("Invalid", f"{name}: " + ", ".join(problems + notes))
        if doubt:
            return ("Yes", f"{name}: content checked ({doubt})")
        return ("Yes", f"{name}: content checked" + (" (" + ", ".join(notes) + "; fine for a generic file)" if notes else ""))

    def _ask(self, ai, tag, system, user, info, name):
        key = tag + "|" + PROMPT_VERSION + "|" + info.get("sig", name) + "|" + hashlib.sha1(user.encode()).hexdigest()
        ans = self._get("ai", key)
        if ans is None:
            ans = ai.ask_json(system, user)
            if ans is not None:
                self._put("ai", key, ans)
        return ans if isinstance(ans, dict) else {}

    def _names_other(self, title, words, text):
        """Course words given by MahwarGPT: is it really in the file, and is it another course?"""
        w, own = norm(words), norm(re.split(r"-\s*(?:BS|MS|PhD)", title or "")[0])
        if len(w) < 6 or w not in norm(text) or own in w or w in own:
            return ""
        main = [x for x in own.split() if len(x) > 3 and x not in ("introduction", "advance", "advanced", "applied")]
        if main and any(x in w for x in main):
            return ""
        return next((x for x in self.subjects if (x in w or w in x) and x != own), "")

    def _settle(self, job, short, name, info, body, expected, ai, first_says_wrong, fits):
        """The first answer and the words in the file disagree. Question 2 asks for proof, question 3 asks what the document
        is without saying what is expected. Always ends with a decision: "" = accepted, else the reason it is wrong.
        Wrong needs two of the three answers, and a reason that can be shown."""
        self.stats["asked_again"] = self.stats.get("asked_again", 0) + 1
        text = info.get("text") or ""
        two = self._ask(ai, "proof", SYS_PROOF, f"Document asked for: {expected}\n\nDocument text:\n\"\"\"\n{body}\n\"\"\"", info, name)
        proof = norm(two.get("proof"))
        proven = len(proof) >= 8 and proof in norm(text) and words_fit(short, job["kind"], two.get("proof"))
        other = self._names_other(job["title"], two.get("course_words"), text)
        second_says_wrong = bool(other) or not proven
        if first_says_wrong == second_says_wrong and not second_says_wrong:
            return ""
        three = self._ask(ai, "kind", SYS_KIND, f"Document text:\n\"\"\"\n{body}\n\"\"\"", info, name)
        letter = str(three.get("letter") or "").strip().lower()[:1]
        other3 = self._names_other(job["title"], three.get("course_words"), text)
        same = {"f": "f", "a": "ab", "b": "ab", "c": "cd", "d": "cd", "h": "hi", "i": "hi"}.get(short, short)
        if job["kind"] == "lab" and short in "fg":
            same = "f"
        wrong_kind = bool(letter) and letter not in same + "m"
        if short == "h" and fits and letter == "x":
            wrong_kind = False      # "only the white board is used" is an answer too
        third_says_wrong = bool(other3) or wrong_kind
        self.stats["third_question"] = self.stats.get("third_question", 0) + 1
        if first_says_wrong + second_says_wrong + third_says_wrong < 2:
            return ""
        if other and other3:
            return f"written for another course ({other3.title()})"
        if wrong_kind and (letter in "qxz" or not fits):
            what = {"q": "it is a quiz, assignment, exam or solution", "z": "it is an empty form", "x": "it is a different document"}.get(letter, "it is another item of the folder")
            return f"not a {expected.lower()} ({what})"
        return ""

    def _other_course(self, title, text):
        """Another course of the department named at the top of the file while this course is not named there (no AI)."""
        own = norm(re.split(r"-\s*(?:BS|MS|PhD)", title or "")[0])
        head = norm(re.sub(r"pre\W?requisites?[^\n]*(\n[^\n]*)?|co\W?requisites?[^\n]*", " ", text[:1500], flags=re.I))
        if not own or own in head or not self.subjects:
            return ""
        key = [w for w in own.split() if len(w) > 3 and w not in ("introduction", "advance", "advanced", "applied")]
        hit = next((x for x in self.subjects if x in head and x != own and x not in own), "")
        # "Principles of Management" for Introduction to Management: the main word is there, so it is left to the eye
        return "" if key and all(w in head for w in key) else hit

    LOG_DAYS = {"theory": 14, "lab": 21}    # how far a log may be behind before it counts as not up to date
    TEACHING_DAYS = 112                     # classes end about 16 weeks after the semester start

    def _log_old(self, text):
        """The class dates belong to another semester (no AI). "23 - 09 - 202 4" is how some PDFs give 23-09-2024."""
        t = re.sub(r"(\d{1,2})\s*([-/.])\s*(\d{1,2})\s*\2\s*(20\d)\s?(\d)\b", r"\1-\3-\4\5", text or "")
        first, last, out, now = self.semester_start - timedelta(days=21), self.semester_start + timedelta(days=170), [], 0
        nums = re.findall(r"\b(\d{1,2})(?!\s?-\s?\d{1,2}\s?[/.])(?!\s?/\s?\d{1,2}\s?[-.])(?!\s?\.\s?\d{1,2}\s?[-/])\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?((?:20)?\d{2})\b", t)
        for a, b, y in nums:
            y = int(y) + (2000 if int(y) < 100 else 0)
            opts = []
            for d, m in ((a, b), (b, a)):
                try:
                    opts.append(date(y, int(m), int(d)))
                except ValueError:
                    pass
            if not opts or not 2018 <= y <= 2040:
                continue
            if any(first <= x <= last for x in opts):
                now += 1
            else:
                out.append(opts[0])
        if len(set(out)) >= 5 and len(out) > 3 * now:
            years = [x.year for x in out]
            return f"the class dates are from another semester (from {min(out):%d %b %Y} to {max(out):%d %b %Y})"
        return ""

    def _log_behind(self, job, text):
        """Does the log stop long before the last classes? (no AI) Needs at least 4 class dates, or 4 numbered weeks without dates."""
        last_class = min(self.today, self.semester_start + timedelta(days=self.TEACHING_DAYS))
        allowed = self.LOG_DAYS.get(job["kind"], 14)
        passed = (last_class - self.semester_start).days // 7 + 1
        if self.mid_week <= passed <= self.mid_week + 2:
            allowed += 7        # no classes in the mid-term week
        dates = log_dates(text, self.semester_start - timedelta(days=14), self.semester_start + timedelta(days=170))
        if len(dates) >= 4:
            if (last_class - dates[-1]).days > allowed:
                return f"not up to date, the last class written is {dates[-1].day} {dates[-1]:%B %Y}"
            return ""
        weeks = {int(x) for x in re.findall(r"\bweek\W{0,4}0?(\d{1,2})\b", text, re.I) if 1 <= int(x) <= 18}
        if len(weeks) >= 4 and not dates and max(weeks) < min(passed, 15) - allowed // 7:
            return f"not up to date, the last week written is week {max(weeks)}"
        return ""

    def _gaps(self, weeks, text, weeks_so_far):
        """Past weeks without a topic, leaving out the mid-term week, this week, and weeks that are in the text after all."""
        out = set()
        for w in weeks if isinstance(weeks, list) else []:
            m = re.search(r"\d+", str(w))
            n = int(m.group(0)) if m else 0
            if not 1 <= n < min(weeks_so_far, 16) or n == self.mid_week:
                continue
            hit = re.search(r"\bweek\s*[-_#:.]*\s*0?%d\b(.{0,160})" % n, text, re.I | re.S)
            after = re.split(r"\bweek\s*[-_#:.]*\s*\d", hit.group(1), flags=re.I)[0] if hit else ""
            if hit and len(re.sub(r"[^A-Za-z]", "", after)) >= 8:
                continue
            out.add(n)
        return sorted(out)

    @staticmethod
    def _teacher_in(teacher, text):
        t = [w for w in norm(teacher).split() if len(w) >= 3 and w not in
             {"muhammad", "mohammad", "syed", "hafiz", "hafiza", "khan", "ali", "ahmad", "ahmed", "dr", "mr", "ms", "mrs", "engr", "without", "teacher"}]
        if not t:
            return True
        words = set(norm(text).split())
        return any(w in words for w in t)
