"""Wikipedia: professional MMA record tables (fallback when FightMatrix has no profile)."""
from __future__ import annotations

import json
import re
from datetime import date as _date
from urllib.parse import quote, unquote

from bs4 import BeautifulSoup

from .util import clean, method_bucket, name_score, org_of, parse_date_loose, to_int

API = "https://en.wikipedia.org/w/api.php"


def search_url(name: str) -> str:
    q = quote(f'"{name}" mixed martial artist')
    return f"{API}?action=query&list=search&srsearch={q}&srlimit=6&format=json&formatversion=2"


def page_url(title: str) -> str:
    return f"{API}?action=parse&page={quote(title)}&prop=text&format=json&formatversion=2&redirects=1"


def pick_titles(search_json: str, name: str) -> list[str]:
    """Candidate article titles, best first (namesakes are disambiguated later by record)."""
    try:
        hits = json.loads(search_json)["query"]["search"]
    except Exception:  # noqa: BLE001
        return []
    scored = []
    for h in hits:
        title = h["title"]
        base = re.sub(r"\s*\(.*?\)\s*$", "", title)
        s = name_score(base, name)
        snippet = (h.get("snippet") or "").lower()
        if "mixed martial" in snippet or "fighter" in title.lower():
            s += 0.05
        if s >= 0.85:
            scored.append((s, title))
    scored.sort(key=lambda x: -x[0])
    return [t for _, t in scored[:3]]


def pick_title(search_json: str, name: str) -> str | None:
    t = pick_titles(search_json, name)
    return t[0] if t else None


def _record(txt: str) -> dict | None:
    m = re.search(r"(\d+)\s*[–\-]\s*(\d+)(?:\s*[–\-]\s*(\d+))?", txt or "")
    if not m:
        return None
    return {"w": int(m.group(1)), "l": int(m.group(2)), "d": int(m.group(3) or 0)}


def parse_page(page_json: str, title: str | None = None) -> dict | None:
    try:
        data = json.loads(page_json)
        html = data["parse"]["text"]
        title = data["parse"].get("title") or title
    except Exception:  # noqa: BLE001
        return None
    soup = BeautifulSoup(html, "lxml")
    table = None
    for t in soup.select("table.wikitable"):
        first = t.find("tr")
        head = clean(first.get_text(" | ")) if first else ""
        if "Res" in head and "Opponent" in head and "Method" in head:
            table = t
            break
    if table is None:
        return None
    rows = table.find_all("tr")
    heads = [clean(c.get_text(" ")).lower().rstrip(".") for c in rows[0].find_all(["th", "td"])]
    idx = {h: i for i, h in enumerate(heads)}

    def col(cells, key):
        i = idx.get(key)
        return cells[i] if i is not None and i < len(cells) else None

    fights = []
    for r in rows[1:]:
        cells = r.find_all(["td", "th"])
        if len(cells) < 6:
            continue
        res = clean(col(cells, "res").get_text()) if col(cells, "res") else ""
        result = {"win": "W", "loss": "L", "draw": "D"}.get(res.lower(), "NC" if res else None)
        opp_cell = col(cells, "opponent")
        opp_a = opp_cell.find("a") if opp_cell else None
        opp_title = None
        if opp_a and opp_a.get("href", "").startswith("/wiki/") and "redlink" not in opp_a.get("href", ""):
            opp_title = unquote(opp_a["href"][6:]).replace("_", " ")
        method = clean(col(cells, "method").get_text(" ")) if col(cells, "method") else None
        md = None
        mm = re.match(r"([^()]+)\(([^)]*)\)", method or "")
        if mm:
            md = clean(mm.group(2)).capitalize()
        ev = clean(col(cells, "event").get_text(" ")) if col(cells, "event") else None
        dcell = col(cells, "date")
        d = None
        if dcell is not None:
            sk = dcell.find(attrs={"data-sort-value": True})
            m = re.search(r"(\d{4})-(\d{2})-(\d{2})", sk["data-sort-value"]) if sk else None
            d = _date(int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else parse_date_loose(dcell.get_text(" "))
        rnd = to_int(col(cells, "round").get_text()) if col(cells, "round") else None
        fights.append({
            "result": result,
            "recordAfter": _record(col(cells, "record").get_text() if col(cells, "record") else ""),
            "opponent": clean(opp_cell.get_text(" ")) if opp_cell else None,
            "opponentWiki": opp_title,
            "opponentRankThen": None,
            "method": method,
            "methodDetail": md,
            "bucket": method_bucket(method),
            "round": rnd,
            "event": ev,
            "org": org_of(ev),
            "date": d.isoformat() if d else None,
        })
    fights.sort(key=lambda f: f["date"] or "", reverse=True)
    w = sum(1 for f in fights if f["result"] == "W")
    l = sum(1 for f in fights if f["result"] == "L")
    dr = sum(1 for f in fights if f["result"] == "D")
    return {"name": title, "url": f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}" if title else None,
            "source": "wikipedia", "proRecord": {"w": w, "l": l, "d": dr}, "fights": fights}


def opponent_record_before(opp_page: dict | None, me: str, date_iso: str | None) -> dict | None:
    """Opponent's record going into the fight, read from the opponent's own table."""
    if not opp_page or not date_iso:
        return None
    target = _date.fromisoformat(date_iso)
    for f in opp_page.get("fights", []):
        if not f.get("date") or name_score(f.get("opponent") or "", me) < 0.8:
            continue
        if abs((_date.fromisoformat(f["date"]) - target).days) > 3:
            continue
        rec = f.get("recordAfter")
        if not rec:
            return None
        rec = dict(rec)
        if f["result"] == "W":
            rec["w"] -= 1
        elif f["result"] == "L":
            rec["l"] -= 1
        elif f["result"] == "D":
            rec["d"] -= 1
        return rec if min(rec.values()) >= 0 else None
    return None
