"""
Turns a checklist item and the audit's short note into one clear line for a teacher (asked by Ahmad, 30 Dec 2026):
what is wrong in words ("Quiz 3 marks are missing"), then the reason and what to do.
line(item, state) -> (headline, [reasons]).   item: {key, label, why, zone}   state: "missing" / "invalid"
A note this file does not know is shown as it is, so nothing is lost.
"""
import html
import re

MARKS_ITEM = re.compile(r"^([AQ])([1-4])_m$")
SAMPLES_ITEM = re.compile(r"^([AQ])([1-4])_g$")
LETTER = re.compile(r"^([TL])_([a-j])$")


def _cap(s):
    s = s.strip()
    return s[:1].upper() + s[1:]


def _name(m):
    """What the item is called in a sentence, and whether it is plural."""
    k, label = m["key"], m["label"]
    x = MARKS_ITEM.match(k)
    if x:
        return f"{'Quiz' if x[1] == 'Q' else 'Assignment'} {x[2]} marks", True
    x = SAMPLES_ITEM.match(k)
    if x:
        return f"{'Quiz' if x[1] == 'Q' else 'Assignment'} {x[2]} graded samples (best, average, worst)", True
    if re.match(r"^(MID|FIN)_g$", k):
        return ("Mid-term" if k[0] == "M" else "Final term") + " graded samples (best, average, worst)", True
    x = re.match(r"^([AQ])([1-4])_([qs])$", k)
    if x:
        w = f"{'Quiz' if x[1] == 'Q' else 'Assignment'} {x[2]}"
        return (w + " solution" if x[3] == "s" else w), False
    if LETTER.match(k):
        return re.sub(r"^Lab ", "", label), k[-1] in "abci"      # Objectives, Learning Outcomes, Contents, Design Skills
    fixed = {"LEC": ("Lecture material", False), "MID_p": ("Mid-term question paper", False), "MID_s": ("Mid-term solution", False),
             "T_teacher": ("Your name, email and office", True), "L_teacher": ("Your name, email and office for the lab", True),
             "T_counsel": ("Counselling hours and class schedule", True), "L_counsel": ("Counselling hours and lab schedule", True),
             "T_tai": ("TAI information", False), "L_tai": ("TAI information for the lab", False),
             "T_bc": ("Batch coordinator information", False), "L_bc": ("Batch coordinator information for the lab", False),
             "LT1_q": ("Lab task before the mid-term", False), "LT2_q": ("Lab task after the mid-term", False)}
    return fixed.get(k, (re.sub(r" \((complete|physical quiz|in class)\)$", "", label), False))


def _split(why):
    """The parts of a note. File names may hold '; ' only rarely; a part is never dropped, only reworded."""
    t = re.sub(r"\s*\([^()]*fine for a generic file\)", "", html.unescape(why or ""))
    if t.count("(") != t.count(")"):
        return [x.strip() for x in re.split(r";\s+", t) if x.strip()]
    out, cur, deep = [], "", 0
    for ch in t:            # a "; " inside brackets belongs to the reason
        deep += (ch == "(") - (ch == ")")
        if ch == ";" and deep <= 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return [x.strip() for x in out + [cur] if x.strip()]


# (pattern, sentence). None: this part says nothing a teacher needs.
def _weeks(t):
    """Week 1 is often the empty week before the classes start: it is named only when it is the only one."""
    w = [x.strip() for x in t.split(",") if x.strip()]
    w = [x for x in w if x != "1"] or w
    return f"No lecture files were found in week{'s' if len(w) > 1 else ''} {', '.join(w)} (counted from the top of the course page)."


RULES = [
    (r"^(.+): shows another semester \((.+?)\), this is (.+)$", r"The file “\1” is of \2, but this course is \3. Please upload the \3 version."),
    (r"^the name shows another semester \((.+?)\)$", r"The file name says \1, which is another semester. Please upload this semester's file or correct its name."),
    (r"^(.+): written for section (.+), this is (\w+)$", r"The file “\1” is written for section \2, but this is section \3. Please upload the file of section \3."),
    (r"^name mentions section (.+?) \(this course is (.+?)\)$", r"The name says section \1, but this is section \2."),
    (r"^(.+): the class dates are from another semester \((.+?)\)$", r"The class dates in “\1” are of another semester (\2). Please fill in this semester's dates."),
    (r"^(.+): the log is an empty template, no date, week or topic is written$", r"The file “\1” is an empty template. No date, week or topic is filled in."),
    (r"^(.+): written for another course \((.+?)\)$", r"The file “\1” is written for another course: \2."),
    (r"^(.+): written as (.+?), but uploaded as (.+)$", r"The file “\1” says \2 inside, but it is uploaded as \3."),
    (r"^(.+): it is the solution of (.+?), the same file is uploaded there$", r"The file “\1” is the solution of \2, and the same file is already uploaded there."),
    (r"^(.+): not an? .+? \(it is a different document\)$", r"The file “\1” does not contain “{item}”. It is a different document."),
    (r"^(.+): not an? .+? \((.+?)\.?\)$", r"The file “\1” does not contain “{item}”. Reason: \2."),
    (r"^(.+): incomplete \((.+?)\.?\)$", r"The file “\1” is incomplete. \2."),
    (r"^(.+): it is (an? .+), not (.+)$", r"The file “\1” is \2, not \3."),
    (r"^(.+): not up to date, the last class written is (.+)$", r"The file “\1” is not up to date. The last class written in it is \2."),
    (r"^(the .+) (is|are) of section (\w+), this is (\w+)$", r"\1 \2 of section \3, but this is section \4. Please upload the samples of section \4."),
    (r"^the three photos are papers of section (\w+), not of (\w+)$", r"The three photos are papers of section \1, but this is section \2. Please upload the samples of section \2."),
    (r"^(.+): the file is empty$", r"The file “\1” is empty."),
    (r"^(.+): no readable text$", r"The file “\1” has no text that can be read."),
    (r"^(.+): (?:content checked|opened and checked|a scan or picture without text|too large to open|did not open in time).*$", None),
    (r"^the file holds only a Google Drive link, and it opens (.+?), not (.+)$", r"The file holds only a Google Drive link, and the link opens \1, not \2."),
    (r"^no marks uploaded$", "No marks are entered on Slate and no marks file is uploaded."),
    (r"^marks on Slate for only (\d+) of (\d+) students$", r"Marks are entered on Slate for only \1 of \2 students. Please enter the marks of all students."),
    (r"^marks (?:on Slate: \d+ of \d+|file uploaded)$", None),
    (r"^graded samples not found$", "No graded samples were found."),
    (r"^only one sample upload \(best, average and worst needed\)$", "Only one sample is uploaded. Best, average and worst are all needed."),
    (r"^only (\d) of 3 samples found(?:: no (best|average|worst|lowest) one)?$", lambda m: f"Only {m[1]} of the 3 samples {'is' if m[1] == '1' else 'are'} uploaded" + (f": the {m[2]} one is missing." if m[2] else ".")),
    (r"^only 1 page: (.+)$", r"These samples have only one page: \1. Please upload the complete checked paper."),
    (r"^every sample has more than one page$", None),
    (r"^should be hidden from students$", "Please hide the samples from students."),
    (r"^same file as in Quiz (\d): (.+)$", r"The same file is also uploaded as a sample of Quiz \1: \2. Please check which quiz these papers belong to and upload the right samples for the other one."),
    (r"^the same file under (?:two|three) names: (.+)$", r"\1 are the same file. Please upload the right paper for each."),
    (r"^(.+): holds only a link, not opened by the audit.*$", None),
    (r"^the file holds only a Google Drive link that does not open.*$", "The file holds only a Google Drive link, and the link does not open. Please upload the file itself or a working link."),
    (r"^(\d+) samples? (?:is|are) named Quiz (.+?): (.+)$", r"A sample here is named Quiz \2: \3. Please move it to the right quiz."),
    (r"^uploaded as single images, check every page is there: (.+)$", r"The samples are single photos (\1). Please upload every page of each paper."),
    (r"^could not open: (.+)$", r"This file could not be opened: \1."),
    (r"^the folder \"(.+)\" is empty$", r"The folder “\1” is empty."),
    (r"^submitted online$|^taken online$|^held in class$|^not submitted online$", None),
    (r"^only partly marked: (\d+) of (\d+) submissions graded$", r"Only \1 of \2 submissions are marked on Slate. Please mark the rest."),
    (r"^not marked yet \(0 of (\d+) submissions graded\)$", r"Students have submitted it on Slate, but none of the \1 submissions is marked yet."),
    (r"^not marked yet(?: \((\d+) of (\d+) submissions graded\))?$", "It was taken on Slate, but it is not marked yet."),
    (r"^question paper not uploaded$", "The quiz was held in class, but its question paper is not uploaded."),
    (r"^dated before semester start: (.+)$", r"It has dates from before this semester: \1."),
    (r"^no file of its own$", None),
    (r"^the course outline does not count for it$", "It needs its own file. The course outline does not count for it."),
    (r"^\"(.+)\" is already counted for (.+?): each item needs its own file$", r"“\1” is already counted for \2. Each item needs its own file."),
    (r"^announcement does not mention \"(.+)\"$", r"The announcement does not have the name “\1”."),
    (r"^counselling hours found, class schedule not found$", "The counselling hours are there, but the class schedule is not."),
    (r"^(\d+) of (\d+) names are clear \((\d+)%\), pass mark (\d+)%$", r"Only \1 of \2 names on this course (\3%) follow the naming rules. At least \4% is needed."),
    (r"^no lecture material found$", "No lecture files were found in the weeks of this course."),
    (r"^lecture material is missing in some weeks: weeks? (.+)$", lambda m: _weeks(m[1])),
    (r"^lecture material is missing in some weeks$", "Some teaching weeks have no lecture files."),
    (r"^no lab task, .*after the mid-term week.*$", "No lab task or evaluation was found after the mid-term week."),
    (r"^only one lab note, not a lab manual$", "Only one lab note was found, not a lab manual."),
    (r"^found by MahwarGPT under another name$|^weekly plan counted as the course log$|^project counts as Assignment 4$|^not numbered, counted in date order$", None),
]
RULES = [(re.compile(a, re.I), b) for a, b in RULES]


def _reasons(m, item):
    parts, out = _split(m.get("why")), []
    own = " ".join(parts)
    for p in parts:
        # the same fact twice: once from the name, once from inside the file
        if re.match(r"name mentions section", p) and "written for section" in own:
            continue
        if re.match(r"the name shows another semester", p) and re.search(r": shows another semester", own):
            continue
        for rx, say in RULES:
            x = rx.match(p)
            if x:
                s = None if say is None else say(x) if callable(say) else x.expand(say)
                break
        else:
            f = re.match(r"^([^:]+\.\w{2,5}): (.+)$", p)
            s = (f"The file “{f[1]}”: {f[2]}" if f else _cap(p)) + ("" if p.endswith((".", "!", "?")) else ".")
        if s:
            s = _cap(s.replace("{item}", item))
            if s not in out:
                out.append(s)
    return out


def line(m, state):
    name, plural = _name(m)
    why = _reasons(m, name)
    k = m["key"]
    note = html.unescape(m.get("why") or "")
    be = "are" if plural else "is"
    if state == "missing":
        head = f"{name} {be} missing."
        if k == "LEC":
            head = "Lecture material is missing in some weeks." if "some weeks" in note else "Lecture material is missing."
        elif k.endswith("_nom"):
            head = "Many names on this course are not clear."
        elif re.match(r"^[AQ][1-4]_q$", k):
            if "not marked yet" in note:
                head = f"{name} is not marked yet."
            elif "question paper not uploaded" in note:
                head = f"{name} question paper is missing."
            elif not why:
                why = [f"No {name.lower().capitalize()} was found on this course."]
        elif LETTER.match(k) and not why:
            why = [f"No file for it was found in the {'lab' if k[0] == 'L' else 'theory'} folder of the Announcement area."]
        elif not why and k in ("T_tai", "L_tai", "T_bc", "L_bc", "T_teacher", "L_teacher", "T_counsel", "L_counsel"):
            why = [f"{'They were' if plural else 'It was'} not found in the announcements."]
        elif not why and (SAMPLES_ITEM.match(k) or k.endswith("_g")):
            why = ["No graded samples were found."]
        elif not why:
            why = ["No file for it was found on this course."]
    else:
        head = f"{name} {'need' if plural else 'needs'} correction."
        if "only partly marked" in note:
            head = f"{name} is only partly marked."
        elif MARKS_ITEM.match(k):
            head = f"{name} are not complete."
        elif re.match(r"^[AQ][1-4]_q$", k) and "marks on Slate for only" in note:
            head = f"{name} marks are not complete."
        elif re.match(r"^(MID|FIN|[AQ]\d)_g$", k) and re.search(r"only (\d of 3|one sample)", note):
            head = f"{name} are not complete."
    return head, why
