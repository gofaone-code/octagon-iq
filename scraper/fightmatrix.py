"""FightMatrix: full pro MMA records (every promotion), opponent ranks at the time."""
from __future__ import annotations

import re
from urllib.parse import quote

from bs4 import BeautifulSoup

from .util import clean, method_bucket, name_score, norm_name, org_of, parse_date_loose, to_int

BASE = "https://www.fightmatrix.com"


def search_queries(name: str) -> list[str]:
    """FightMatrix's search box takes one string and only lists currently ranked fighters."""
    toks = [t for t in re.split(r"\s+", (name or "").strip()) if t]
    qs = [" ".join(toks)]
    if len(toks) > 2:
        qs.append(f"{toks[0]} {toks[-1]}")
    return qs


def search_url(name: str) -> str:
    return f"{BASE}/fighter-search/?fName={quote(name.strip())}"


def parse_search(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "lxml")
    out, seen = [], set()
    for a in soup.select('a[href*="/fighter-profile/"]'):
        href = a.get("href", "")
        if href in seen:
            continue
        seen.add(href)
        name = clean(a.get_text(" "))
        if not name:
            continue
        tr = a.find_parent("tr")
        division = None
        if tr is not None:
            tds = tr.find_all("td")
            if len(tds) >= 3:
                division = clean(tds[2].get_text(" ")) or None
        out.append({"name": name, "url": BASE + href if href.startswith("/") else href, "division": division})
    return out


def best_candidates(results: list[dict], name: str, limit: int = 3) -> list[dict]:
    scored = sorted(((name_score(r["name"], name), r) for r in results), key=lambda x: -x[0])
    return [r for s, r in scored if s >= 0.8][:limit]


def _info(soup) -> dict:
    info = {}
    t = soup.find("table", class_="tblRank")
    if t is None:
        return info
    txt = clean(t.get_text(" | ", strip=True))
    def grab(label):
        m = re.search(re.escape(label) + r"\s*\|\s*([^|]+)", txt)
        return clean(m.group(1)) if m else None
    info["dob"] = grab("Birth Date:")
    rec = grab("Pro Record:")
    m = re.match(r"(\d+)-(\d+)-(\d+)", rec or "")
    info["proRecord"] = {"w": int(m.group(1)), "l": int(m.group(2)), "d": int(m.group(3))} if m else None
    info["currentRank"] = grab("Current Ranking:")
    info["association"] = grab("Association:")
    info["proDebut"] = grab("Pro Debut Date:")
    info["winFinishPct"] = grab("Win Finish %:")
    rec = grab("UFC Record:")
    m = re.match(r"(\d+)-(\d+)-(\d+)", rec or "")
    info["ufcRecord"] = {"w": int(m.group(1)), "l": int(m.group(2)), "d": int(m.group(3))} if m else None
    return info


def _history_table(soup):
    for t in soup.find_all("table", class_="tblRank"):
        first = t.find("tr")
        if first is None:
            continue
        head = clean(first.get_text(" "))
        if "Opponent" in head and "Outcome" in head and "Event" not in head:
            return t
    for t in soup.find_all("table", class_="tblRank"):
        if t.find("td", attrs={"rowspan": "2"}):
            return t
    return None


def parse_profile(html: str, url: str | None = None) -> dict:
    soup = BeautifulSoup(html, "lxml")
    title = soup.title.get_text() if soup.title else ""
    name = clean(title.split(" - ")[0]) if title else None
    prof = {"name": name, "url": url, **_info(soup), "fights": []}
    t = _history_table(soup)
    if t is None:
        return prof
    body = t.find("tbody") or t
    rows = body.find_all("tr", recursive=False)
    i = 0
    while i < len(rows):
        r = rows[i]
        res_td = r.find("td", attrs={"rowspan": "2"}, recursive=False)
        if res_td is None:
            i += 1
            continue
        tds = r.find_all("td", recursive=False)
        result = clean(res_td.get_text()).upper()
        opp_td = tds[1] if len(tds) > 1 else None
        out_td = tds[2] if len(tds) > 2 else None
        opp_a = opp_td.find("a") if opp_td else None
        opp_rank = opp_td.find("em") if opp_td else None
        outcome = clean(out_td.get_text(" ")) if out_td else ""
        m = re.search(r"Round\s*(\d+)", outcome)
        rnd = int(m.group(1)) if m and m.group(1) != "0" else None
        method = clean(re.sub(r"Round\s*\d+", "", outcome)) or None
        ev_name = ev_url = ev_date = None
        if i + 1 < len(rows):
            nxt = rows[i + 1]
            ev_a = nxt.find("a")
            em = nxt.find("em")
            if ev_a:
                ev_name = clean(ev_a.get_text(" "))
                ev_url = BASE + ev_a["href"] if ev_a.get("href", "").startswith("/") else ev_a.get("href")
            ev_date = parse_date_loose(em.get_text() if em else nxt.get_text(" "))
        md = None
        mm = re.match(r"([^()]+)\(([^)]*)\)", method or "")
        if mm:
            md = clean(mm.group(2))
        prof["fights"].append({
            "result": {"W": "W", "L": "L", "D": "D"}.get(result[:1], "NC") if result else None,
            "opponent": clean(opp_a.get_text(" ")) if opp_a else (clean(opp_td.get_text(" ")) if opp_td else None),
            "opponentUrl": (BASE + opp_a["href"]) if opp_a and opp_a.get("href", "").startswith("/") else None,
            "opponentRankThen": clean(opp_rank.get_text(" ")) if opp_rank else None,
            "method": method,
            "methodDetail": md,
            "bucket": method_bucket(method),
            "round": rnd,
            "event": ev_name,
            "eventUrl": ev_url,
            "org": org_of(ev_name),
            "date": ev_date.isoformat() if ev_date else None,
        })
        i += 2
    # newest first
    prof["fights"].sort(key=lambda f: f["date"] or "", reverse=True)
    return prof


def record_before(profile: dict, date_iso: str | None) -> dict | None:
    """Opponent's W-L-D going into a fight on `date_iso` (fights strictly before that date)."""
    if not profile or not date_iso:
        return None
    w = l = d = 0
    for f in profile.get("fights", []):
        if f["date"] and f["date"] < date_iso:
            if f["result"] == "W":
                w += 1
            elif f["result"] == "L":
                l += 1
            elif f["result"] == "D":
                d += 1
    return {"w": w, "l": l, "d": d}


def career_summary(profile: dict) -> dict:
    wins = {"ko": 0, "sub": 0, "dec": 0, "other": 0}
    losses = {"ko": 0, "sub": 0, "dec": 0, "other": 0}
    for f in profile.get("fights", []):
        b = {"KO": "ko", "SUB": "sub", "DEC": "dec"}.get(f["bucket"], "other")
        if f["result"] == "W":
            wins[b] += 1
        elif f["result"] == "L":
            losses[b] += 1
    return {"winsBy": wins, "lossesBy": losses}
