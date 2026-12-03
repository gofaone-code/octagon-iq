"""BestFightOdds: historical opening/closing lines for each fighter."""
from __future__ import annotations

from urllib.parse import quote_plus

from bs4 import BeautifulSoup

from .util import american_to_prob, clean, name_score, parse_date_loose, prob_to_american

BASE = "https://www.bestfightodds.com"


def search_url(name: str) -> str:
    return f"{BASE}/search?query={quote_plus(name)}"


def parse_search(html: str, name: str) -> str | None:
    """Return the best-matching fighter URL (or None)."""
    soup = BeautifulSoup(html, "lxml")
    canon = soup.select_one('link[rel="canonical"]')
    if canon and "/fighters/" in (canon.get("href") or ""):
        return canon["href"] if canon["href"].startswith("http") else BASE + canon["href"]
    best, score = None, 0.0
    for a in soup.select('a[href^="/fighters/"]'):
        s = name_score(clean(a.get_text()), name)
        if s > score:
            best, score = a["href"], s
    return BASE + best if best and score >= 0.85 else None


def _lines(tr) -> list[int | None]:
    vals = []
    for td in tr.select("td.moneyline"):
        sp = td.find("span")
        txt = clean(sp.get_text()) if sp else ""
        try:
            vals.append(int(txt.replace("+", "")) if txt and txt not in ("n/a", "-") else None)
        except ValueError:
            vals.append(None)
    return vals


def _closing(vals: list[int | None]) -> float | None:
    """Average implied probability of the closing range."""
    ps = [american_to_prob(v) for v in vals[1:3] if v is not None]
    ps = [p for p in ps if p]
    return sum(ps) / len(ps) if ps else None


def parse_fighter(html: str, subject: str) -> list[dict]:
    soup = BeautifulSoup(html, "lxml")
    t = soup.select_one("table.team-stats-table")
    if t is None:
        return []
    rows = t.select("tr")
    out = []
    for i, r in enumerate(rows):
        if "main-row" not in (r.get("class") or []):
            continue
        opp_row = rows[i + 1] if i + 1 < len(rows) else None
        if opp_row is None:
            continue
        a_name = clean((r.select_one("th.oppcell") or r).get_text())
        b_name = clean((opp_row.select_one("th.oppcell") or opp_row).get_text())
        a_vals, b_vals = _lines(r), _lines(opp_row)
        # Make sure "me" is the subject fighter.
        if name_score(b_name, subject) > name_score(a_name, subject):
            a_name, b_name, a_vals, b_vals = b_name, a_name, b_vals, a_vals
        ev = r.select("td.item-non-mobile a")
        date_td = opp_row.select("td.item-non-mobile")
        d = parse_date_loose(date_td[-1].get_text()) if date_td else None
        pa, pb = _closing(a_vals), _closing(b_vals)
        if pa and pb:
            tot = pa + pb
            pa_fair = pa / tot
        else:
            pa_fair = pa
        out.append({
            "date": d.isoformat() if d else None,
            "event": clean(ev[-1].get_text()) if ev else None,
            "opponent": b_name,
            "open": a_vals[0] if a_vals else None,
            "close": prob_to_american(pa) if pa else None,
            "oppClose": prob_to_american(pb) if pb else None,
            "impliedProb": round(pa_fair, 3) if pa_fair else None,
        })
    return out


def match_line(lines: list[dict], opponent: str, date_iso: str | None, max_days: int = 3) -> dict | None:
    from datetime import date as _d
    best, best_s = None, 0.0
    for ln in lines:
        s = name_score(ln["opponent"], opponent)
        if s < 0.8:
            continue
        if date_iso and ln["date"]:
            gap = abs((_d.fromisoformat(ln["date"]) - _d.fromisoformat(date_iso)).days)
            if gap > max_days:
                continue
            s += 0.05 * (max_days - gap)
        if s > best_s:
            best, best_s = ln, s
    return best
