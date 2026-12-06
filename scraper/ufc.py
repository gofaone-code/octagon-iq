"""UFC.com: upcoming events, fight cards, athlete stats, rankings, results."""
from __future__ import annotations

import json
import re

from bs4 import BeautifulSoup

from .util import clean, parse_mmss, to_float, to_int

BASE = "https://www.ufc.com"
# Public JSON feed that ufc.com's own event pages load for live results.
LIVE_EVENT = "https://d29dxerjsp82wz.cloudfront.net/api/v3/event/live/{}.json"
SEGMENTS = [("main-card", "main", "Main Card"),
            ("prelims-card", "prelims", "Prelims"),
            ("early-prelims", "early", "Early Prelims")]


def _soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, "lxml")


def slug_from_url(url: str | None) -> str | None:
    if not url:
        return None
    m = re.search(r"/athlete/([^/?#]+)", url)
    return m.group(1) if m else None


def best_src(el) -> str | None:
    """Largest image in a <picture>/<img>."""
    if el is None:
        return None
    srcset = el.get("srcset")
    if srcset:
        parts = [p.strip().split(" ")[0] for p in srcset.split(",") if p.strip()]
        if parts:
            return parts[-1]
    return el.get("src")


# --------------------------------------------------------------------------- live results
def event_fmid(html: str) -> str | None:
    m = re.search(r'"event_fmid"\s*:\s*"(\d+)"', html or "") or re.search(r'c-listing-ticker[^>]*data-fmid="(\d+)"', html or "")
    return m.group(1) if m else None


def parse_live(js: str) -> dict:
    """FightId -> {final, winner ('red'/'blue'/None), method, round, time}."""
    try:
        d = json.loads(js).get("LiveEventDetail") or {}
    except Exception:  # noqa: BLE001
        return {}
    out = {}
    for f in d.get("FightCard") or []:
        winner, outcomes = None, []
        for x in f.get("Fighters") or []:
            oc = ((x.get("Outcome") or {}).get("Outcome") or "").lower()
            outcomes.append(oc)
            if oc == "win":
                winner = (x.get("Corner") or "").lower()
        res = f.get("Result") or {}
        out[str(f.get("FightId"))] = {
            "final": (f.get("Status") or "").lower() == "final" or any(outcomes),
            "winner": winner if winner in ("red", "blue") else None,
            "method": res.get("Method"),
            "round": res.get("EndingRound"),
            "time": res.get("EndingTime"),
        }
    return out


# --------------------------------------------------------------------------- events list
def parse_events_list(html: str) -> list[dict]:
    soup = _soup(html)
    box = soup.select_one("#events-list-upcoming") or soup
    out, seen = [], set()
    for card in box.select(".c-card-event--result"):
        a = card.select_one(".c-card-event--result__headline a") or card.select_one('a[href*="/event/"]')
        if not a:
            continue
        href = a.get("href", "")
        m = re.search(r"/event/([^/?#]+)", href)
        if not m or m.group(1) in seen:
            continue
        slug = m.group(1)
        seen.add(slug)
        date_el = card.select_one(".c-card-event--result__date")
        ts = None
        if date_el is not None:
            ts = to_int(date_el.get("data-main-card-timestamp")) or to_int(date_el.get("data-timestamp"))
        headline = card.select_one(".c-card-event--result__headline")
        out.append({
            "slug": slug,
            "url": BASE + "/event/" + slug,
            "headline": clean(headline.get_text(" ")) if headline else None,
            "ts": ts,
        })
    return out


# --------------------------------------------------------------------------- event page
def _corner(fight, side: str) -> dict:
    name_el = fight.select_one(f".c-listing-fight__corner-name--{side}")
    given = name_el.select_one(".c-listing-fight__corner-given-name") if name_el else None
    family = name_el.select_one(".c-listing-fight__corner-family-name") if name_el else None
    if given or family:
        name = clean(f"{given.get_text() if given else ''} {family.get_text() if family else ''}")
    else:
        name = clean(name_el.get_text(" ")) if name_el else None
    link = (name_el.select_one("a") if name_el else None) or fight.select_one(f".c-listing-fight__corner-image--{side} a")
    img = fight.select_one(f".c-listing-fight__corner-image--{side} img")
    country = fight.select_one(f".c-listing-fight__country--{side} .c-listing-fight__country-text")
    flag = fight.select_one(f".c-listing-fight__country--{side} img")
    corner = fight.select_one(f".c-listing-fight__corner--{side}")
    outcome = corner.select_one('[class*="c-listing-fight__outcome--"]') if corner else None
    url = link.get("href") if link else None
    image = img.get("src") if img else None
    if image and "SILHOUETTE" in image.upper():
        image = None
    return {
        "name": name,
        "url": url,
        "slug": slug_from_url(url),
        "img": image,
        "country": clean(country.get_text()) if country else None,
        "flag": flag.get("src") if flag else None,
        "outcome": clean(outcome.get_text()) if outcome else None,
    }


def _parse_fight(fight, segment_key: str, order: int) -> dict:
    cls = fight.select_one(".c-listing-fight__class-text")
    weight = clean(cls.get_text()) if cls else ""
    ranks = fight.select(".c-listing-fight__ranks-row .c-listing-fight__corner-rank")
    rank_txt = [clean(r.get_text()) or None for r in ranks[:2]] + [None, None]
    odds = [clean(o.get_text()) for o in fight.select(".c-listing-fight__odds-amount")]
    red, blue = _corner(fight, "red"), _corner(fight, "blue")
    red["rank"], blue["rank"] = rank_txt[0], rank_txt[1]
    red["odds"] = odds[0] if len(odds) > 0 and re.search(r"\d", odds[0]) else None
    blue["odds"] = odds[1] if len(odds) > 1 and re.search(r"\d", odds[1]) else None
    res = {}
    for k in ("round", "time", "method"):
        el = fight.select_one(f".c-listing-fight__results--desktop .c-listing-fight__result-text.{k}")
        res[k] = clean(el.get_text()) if el else None
    title = "title" in weight.lower()
    division = re.sub(r"\b(UFC|Interim|Title|Bout)\b", "", weight, flags=re.I)
    division = clean(division)
    return {
        "id": fight.get("data-fmid") or f"{segment_key}-{order}",
        "segment": segment_key,
        "weightClass": weight,
        "division": division,
        "title": title,
        "red": red,
        "blue": blue,
        "result": res if any(res.values()) else None,
    }


def parse_event(html: str, slug: str) -> dict:
    soup = _soup(html)
    prefix = soup.select_one(".c-hero__headline-prefix")
    headline = soup.select_one(".c-hero__headline")
    venue = soup.select_one(".field--name-venue")
    hero_src = soup.select_one(".c-hero__image picture source")
    hero = None
    if hero_src is not None and hero_src.get("srcset"):
        hero = hero_src.get("srcset").split(",")[0].strip().split(" ")[0]
    elif soup.select_one(".c-hero__image img") is not None:
        hero = soup.select_one(".c-hero__image img").get("src")
    if hero and hero.startswith("/"):
        hero = BASE + hero
    og = soup.select_one('meta[property="og:image"]')
    hero_ts = soup.select_one(".c-hero__headline-suffix[data-timestamp]")

    segments, fights = [], []
    for el_id, key, label in SEGMENTS:
        box = soup.select_one(f"#{el_id}")
        if box is None:
            continue
        title_el = box.select_one(".c-event-fight-card-broadcaster__card-title")
        time_el = box.select_one(".c-event-fight-card-broadcaster__time[data-timestamp]")
        bc = box.select_one(".c-event-fight-card-broadcaster__name")
        seg_fights = [_parse_fight(f, key, i) for i, f in enumerate(box.select(".c-listing-fight"))]
        if not seg_fights:
            continue
        segments.append({
            "key": key,
            "name": clean(title_el.get_text()) if title_el else label,
            "start": to_int(time_el.get("data-timestamp")) if time_el else None,
            "broadcast": clean(bc.get_text()) if bc else None,
            "fights": [f["id"] for f in seg_fights],
        })
        fights.extend(seg_fights)

    # Cards announced before the broadcast split list bouts without segment containers.
    seen = {f["id"] for f in fights}
    loose = [f for f in soup.select(".c-listing-fight") if (f.get("data-fmid") or "") not in seen]
    if loose:
        extra = [_parse_fight(f, "card", len(fights) + i) for i, f in enumerate(loose)]
        extra = [f for f in extra if f["red"]["name"] and f["blue"]["name"]]
        if extra:
            segments.append({"key": "card", "name": "Fight card" if not segments else "More fights",
                             "start": None, "broadcast": None, "fights": [f["id"] for f in extra]})
            fights.extend(extra)

    # Main event & five-rounders
    for i, f in enumerate(fights):
        f["order"] = i
        f["mainEvent"] = i == 0
        f["rounds"] = 5 if (i == 0 or f["title"]) else 3

    head = clean(headline.get_text(" ")) if headline else None
    pre = clean(prefix.get_text(" ")) if prefix else None
    if pre:
        mm = re.search(r"UFC.*", pre)
        pre = mm.group(0) if mm else pre
    start = to_int(hero_ts.get("data-timestamp")) if hero_ts else None
    if segments:
        starts = [s["start"] for s in segments if s["start"]]
        first = min(starts) if starts else None
    else:
        first = None
    return {
        "slug": slug,
        "url": f"{BASE}/event/{slug}",
        "prefix": pre,
        "headline": head,
        "name": f"{pre}: {head}" if pre and head else (head or pre or slug),
        "numbered": bool(pre and re.match(r"UFC \d+", pre)),
        "fmid": event_fmid(html),
        "venue": clean(venue.get_text(" ")) if venue else None,
        "heroImg": hero or (og.get("content") if og else None),
        "mainCardStart": start or (segments[0]["start"] if segments else None),
        "firstStart": first,
        "segments": segments,
        "fights": fights,
    }


# --------------------------------------------------------------------------- athlete page
_COMPARE = {
    "sig. str. landed": "slpm",
    "sig. str. absorbed": "sapm",
    "takedown avg": "tdAvg",
    "submission avg": "subAvg",
    "sig. str. defense": "strDef",
    "takedown defense": "tdDef",
    "knockdown avg": "kdAvg",
    "average fight time": "avgFightTime",
}


def parse_athlete(html: str, slug: str) -> dict:
    soup = _soup(html)
    g = lambda sel: clean(soup.select_one(sel).get_text(" ")) if soup.select_one(sel) else None
    a: dict = {"slug": slug, "url": f"{BASE}/athlete/{slug}"}
    a["name"] = g(".hero-profile__name")
    nick = g(".hero-profile__nickname")
    a["nickname"] = nick.strip('"“” ') if nick else None
    a["division"] = g(".hero-profile__division-title")
    rec = g(".hero-profile__division-body") or ""
    m = re.search(r"(\d+)-(\d+)-(\d+)", rec)
    a["record"] = {"w": int(m.group(1)), "l": int(m.group(2)), "d": int(m.group(3))} if m else None
    a["tags"] = [clean(t.get_text()) for t in soup.select(".hero-profile__tag")]
    img = soup.select_one(".hero-profile__image")
    a["img"] = img.get("src") if img else None
    if a["img"] and "SILHOUETTE" in a["img"].upper():
        a["img"] = None

    bio = {}
    for f in soup.select(".c-bio__field"):
        lab, txt = f.select_one(".c-bio__label"), f.select_one(".c-bio__text")
        if lab and txt:
            bio[clean(lab.get_text()).lower()] = clean(txt.get_text(" "))
    a["status"] = bio.get("status")
    a["age"] = to_int(bio.get("age"))
    a["height"] = to_float(bio.get("height"))
    a["weight"] = to_float(bio.get("weight"))
    a["reach"] = to_float(bio.get("reach"))
    a["legReach"] = to_float(bio.get("leg reach"))
    a["hometown"] = bio.get("place of birth") or bio.get("hometown")
    a["style"] = bio.get("fighting style")
    a["team"] = bio.get("trains at")
    a["debut"] = bio.get("octagon debut")

    stats: dict = {}
    for grp in soup.select(".c-stat-compare__group"):
        num, lab = grp.select_one(".c-stat-compare__number"), grp.select_one(".c-stat-compare__label")
        if not num or not lab:
            continue
        key = _COMPARE.get(clean(lab.get_text()).lower())
        if not key:
            continue
        txt = clean(num.get_text())
        if key == "avgFightTime":
            stats[key] = parse_mmss(txt)
        elif key in ("strDef", "tdDef"):
            v = to_float(txt)
            stats[key] = v / 100 if v is not None else None
        else:
            stats[key] = to_float(txt)
    for ov in soup.select(".c-overlap__inner"):
        title = clean((ov.select_one(".c-overlap--stats__title") or ov).get_text()).lower()
        vals = {clean(dl.select_one("dt").get_text()).lower(): to_float(dl.select_one("dd").get_text())
                for dl in ov.select("dl.c-overlap__stats") if dl.select_one("dt") and dl.select_one("dd")}
        landed = next((v for k, v in vals.items() if "landed" in k), None)
        att = next((v for k, v in vals.items() if "attempted" in k), None)
        if landed is None and att is not None:
            landed = 0.0
        if "striking" in title:
            stats["sigLanded"], stats["sigAttempted"] = landed, att
            stats["strAcc"] = round(landed / att, 3) if landed is not None and att else None
        elif "takedown" in title:
            stats["tdLanded"], stats["tdAttempted"] = landed, att
            stats["tdAcc"] = round(landed / att, 3) if landed is not None and att else None
    a["stats"] = stats

    def three_bar(title_kw):
        for bar in soup.select(".c-stat-3bar"):
            t = bar.select_one(".c-stat-3bar__title")
            if t and title_kw in clean(t.get_text()).lower():
                out = {}
                for grp in bar.select(".c-stat-3bar__group"):
                    lab, val = grp.select_one(".c-stat-3bar__label"), grp.select_one(".c-stat-3bar__value")
                    if lab and val:
                        out[clean(lab.get_text()).lower()] = to_int(val.get_text(), 0)
                return out
        return None

    pos = three_bar("position")
    if pos:
        a["position"] = {"standing": pos.get("standing", 0), "clinch": pos.get("clinch", 0),
                         "ground": pos.get("ground", 0)}
    wm = three_bar("win by method")
    if wm:
        a["winsBy"] = {"ko": wm.get("ko/tko", 0), "dec": wm.get("dec", 0), "sub": wm.get("sub", 0)}
    target = {}
    for key in ("head", "body", "leg"):
        el = soup.select_one(f"#e-stat-body_x5F__x5F_{key}_value") or soup.select_one(f".c-stat-body__{key}-value")
        if el:
            target[key] = to_int(el.get_text())
    if target:
        a["target"] = target

    recs = {}
    for st in soup.select(".athlete-stats__stat, .hero-profile__stat"):
        num = st.select_one(".athlete-stats__stat-numb, .hero-profile__stat-numb")
        txt = st.select_one(".athlete-stats__stat-text, .hero-profile__stat-text")
        if num and txt:
            recs[clean(txt.get_text()).lower()] = to_int(num.get_text())
    a["firstRoundFinishes"] = recs.get("first round finishes")
    a["winStreak"] = recs.get("fight win streak")
    a["titleDefenses"] = recs.get("title defenses")
    return a


# --------------------------------------------------------------------------- rankings
def parse_rankings(html: str) -> list[dict]:
    soup = _soup(html)
    out, seen_groups = [], set()
    for grp in soup.select(".view-grouping"):
        head = grp.select_one(".view-grouping-header")
        division = clean(head.get_text()) if head else None
        if not division or division in seen_groups:
            continue
        seen_groups.add(division)
        p4p = "pound-for-pound" in division.lower()
        champ = grp.select_one(".rankings--athlete--champion h5 a")
        if champ and not p4p:
            out.append({"division": division, "rank": "C" if not p4p else "1", "p4p": p4p,
                        "name": clean(champ.get_text()), "slug": slug_from_url(champ.get("href"))})
        for tr in grp.select("tbody tr"):
            a = tr.select_one(".views-field-title a")
            rk = tr.select_one(".views-field-weight-class-rank")
            if a:
                out.append({"division": division, "rank": clean(rk.get_text()) if rk else None, "p4p": p4p,
                            "name": clean(a.get_text()), "slug": slug_from_url(a.get("href"))})
    return out
