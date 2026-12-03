"""Small parsing helpers shared by the scrapers."""
from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime

MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def clean(s: str | None) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def norm_name(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.lower().replace("-", " ").replace("'", "").replace(".", " ")
    s = re.sub(r"[^a-z ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def name_score(a: str, b: str) -> float:
    """1.0 = same name; partial credit when every token of the shorter name is in the longer."""
    na, nb = norm_name(a), norm_name(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ta, tb = na.split(), nb.split()
    short, long_ = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    if all(t in long_ for t in short):
        return 0.9 if short[-1] == long_[-1] or short[0] == long_[0] else 0.8
    # Same name pieces in another order or spacing ("JunYong Park" / "Park Jun-yong").
    if len(ta) <= 4 and len(tb) <= 4:
        from itertools import permutations
        jb, ja = "".join(tb), "".join(ta)
        if any("".join(p) == jb for p in permutations(ta)) or any("".join(p) == ja for p in permutations(tb)):
            return 0.88
    common = len(set(ta) & set(tb))
    return 0.5 * common / max(len(ta), len(tb))


def to_float(s, default=None):
    if s is None:
        return default
    m = re.search(r"-?\d+(?:\.\d+)?", str(s).replace(",", ""))
    return float(m.group()) if m else default


def to_int(s, default=None):
    f = to_float(s)
    return int(f) if f is not None else default


def parse_mmss(s: str | None):
    m = re.search(r"(\d+):(\d{2})", s or "")
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def parse_date_loose(s: str | None) -> date | None:
    """Parses 'Saturday, October 3rd 2026', 'Oct. 5, 2025', 'Dec 5th 2026', '2026-10-03'."""
    if not s:
        return None
    s = clean(s)
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.search(r"([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})", s)
    if m and m.group(1)[:3].lower() in MONTHS:
        return date(int(m.group(3)), MONTHS[m.group(1)[:3].lower()], int(m.group(2)))
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if m:
        return date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    return None


def american_to_prob(odds) -> float | None:
    o = to_float(odds)
    if o is None or o == 0 or -100 < o < 100:
        return None
    return 100 / (o + 100) if o > 0 else -o / (-o + 100)


def prob_to_american(p: float) -> int:
    p = min(max(p, 0.01), 0.99)
    return int(round(-100 * p / (1 - p))) if p >= 0.5 else int(round(100 * (1 - p) / p))


def iso(d) -> str | None:
    if d is None:
        return None
    if isinstance(d, datetime):
        return d.isoformat()
    return d.isoformat()


ORG_PATTERNS = [
    (r"road to ufc", "Road to UFC"),
    (r"contender series|dwcs|lookin.? for a fight", "DWCS"),
    (r"ultimate fighter|\btuf\b", "TUF"),
    (r"^ufc|ultimate fighting championship|^ufc fight night", "UFC"),
    (r"^bellator", "Bellator"),
    (r"^pfl|professional fighters league", "PFL"),
    (r"^efc|extreme fighting championship|^efc worldwide", "EFC"),
    (r"^lfa|legacy fighting alliance", "LFA"),
    (r"^cage warriors", "Cage Warriors"),
    (r"^ksw", "KSW"),
    (r"^one\b|one championship|one fc", "ONE"),
    (r"^road fc", "Road FC"),
    (r"^m-?1\b", "M-1"),
    (r"^aca\b|^acb\b|absolute championship", "ACA"),
    (r"^rizin", "RIZIN"),
    (r"^pancrase", "Pancrase"),
    (r"^shooto", "Shooto"),
    (r"^jungle fight", "Jungle Fight"),
    (r"^invicta", "Invicta FC"),
    (r"^brave", "Brave CF"),
    (r"^uae warriors", "UAE Warriors"),
    (r"^oktagon", "Oktagon"),
    (r"^titan fc", "Titan FC"),
    (r"^cffc|cage fury", "CFFC"),
    (r"^fury fc", "Fury FC"),
    (r"^strikeforce", "Strikeforce"),
    (r"^wec\b|world extreme cagefighting", "WEC"),
    (r"^pride", "PRIDE"),
    (r"^ares\b", "ARES"),
    (r"^hexagone", "Hexagone"),
    (r"^lux fight", "LUX"),
    (r"^eagle fc", "Eagle FC"),
    (r"^hard rock", "Hard Rock"),
    (r"^ifl\b", "IFL"),
    (r"^ufc", "UFC"),
]


def org_of(event: str | None) -> str | None:
    if not event:
        return None
    e = clean(event).lower()
    for pat, org in ORG_PATTERNS:
        if re.search(pat, e):
            return org
    head = re.split(r"\s*(?:\d|:|-|–|\bvs\.?\b)", clean(event), maxsplit=1)[0].strip()
    return head[:28] or None


def method_bucket(method: str | None) -> str:
    """Collapse a method string into KO, SUB, DEC, DQ, NC, DRAW or OTHER."""
    m = (method or "").lower()
    if not m:
        return "OTHER"
    if "no contest" in m or re.match(r"^nc\b", m) or "overturned" in m:
        return "NC"
    if "draw" in m:
        return "DRAW"
    if "dq" in m or "disqualif" in m:
        return "DQ"
    if "decision" in m or m.startswith("dec") or "u-dec" in m or "s-dec" in m:
        return "DEC"
    if "submission" in m or m.startswith("sub") or "tap" in m or "choke" in m:
        return "SUB"
    if "ko" in m or "tko" in m or "knockout" in m or "stoppage" in m or "retire" in m or "corner" in m:
        return "KO"
    return "OTHER"
