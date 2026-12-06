"""Build OctagonIQ data files.

python -m scraper.build --out site/data --history path/to/previous/history.json
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from . import bfo, fightmatrix as fm, ufc, wiki
from .net import DAY, HOUR, Fetcher
from .util import american_to_prob, name_score

MAX_EVENTS = int(os.environ.get("OIQ_MAX_EVENTS", 6))
DETAIL_DAYS = int(os.environ.get("OIQ_DETAIL_DAYS", 24))
MIN_DETAILED = int(os.environ.get("OIQ_MIN_DETAILED", 2))
LAB_FM_BUDGET = int(os.environ.get("OIQ_LAB_FM_BUDGET", 60))
TIME_BUDGET = 60 * float(os.environ.get("OIQ_TIME_BUDGET_MIN", 30))
T_START = time.time()


def over_budget(frac: float = 1.0) -> bool:
    return time.time() - T_START > TIME_BUDGET * frac

LEGENDS = [
    "khabib-nurmagomedov", "georges-st-pierre", "anderson-silva", "jon-jones", "conor-mcgregor",
    "daniel-cormier", "stipe-miocic", "jose-aldo", "demetrious-johnson", "amanda-nunes", "ronda-rousey",
    "francis-ngannou", "kamaru-usman", "israel-adesanya", "max-holloway", "dustin-poirier", "justin-gaethje",
    "charles-oliveira", "islam-makhachev", "alexander-volkanovski", "tom-aspinall", "merab-dvalishvili",
    "petr-yan", "alex-pereira", "ilia-topuria", "sean-omalley", "leon-edwards", "robert-whittaker",
    "cain-velasquez", "bj-penn", "matt-hughes", "chuck-liddell", "tony-ferguson", "nate-diaz",
    "valentina-shevchenko", "zhang-weili", "rose-namajunas", "henry-cejudo", "dominick-cruz",
    "frankie-edgar", "khamzat-chimaev", "dricus-du-plessis", "sean-strickland", "jiri-prochazka",
    "magomed-ankalaev", "ciryl-gane", "belal-muhammad", "jack-della-maddalena", "umar-nurmagomedov",
    "kayla-harrison", "alexandre-pantoja", "joshua-van", "brock-lesnar", "randy-couture", "michael-bisping",
    "nick-diaz", "rashad-evans", "lyoto-machida", "mauricio-rua", "junior-dos-santos", "fabricio-werdum",
    "aljamain-sterling", "glover-teixeira", "jan-blachowicz", "paddy-pimblett", "arman-tsarukyan",
]

DIVISION_LBS = {
    "strawweight": 115, "flyweight": 125, "bantamweight": 135, "featherweight": 145, "lightweight": 155,
    "welterweight": 170, "middleweight": 185, "light heavyweight": 205, "heavyweight": 245,
    "catchweight": None,
}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def division_lbs(div: str | None) -> int | None:
    d = (div or "").lower().replace("women's", "").replace("division", "").replace("bout", "").strip()
    for k in sorted(DIVISION_LBS, key=len, reverse=True):
        if k in d:
            return DIVISION_LBS[k]
    return None


class Builder:
    def __init__(self, f: Fetcher):
        self.f = f
        self.athletes: dict[str, dict] = {}
        self.fm_profiles: dict[str, dict] = {}
        self.fm_budget_lab = LAB_FM_BUDGET
        self._budget_lock = __import__("threading").Lock()
        self.errors: list[str] = []

    # ------------------------------------------------------------------ sources
    def athlete(self, slug: str, ttl=DAY) -> dict | None:
        if slug in self.athletes:
            return self.athletes[slug]
        html = self.f.get(f"{ufc.BASE}/athlete/{slug}", ttl=ttl)
        a = ufc.parse_athlete(html, slug) if html else None
        if a and not a.get("name"):
            a = None
        self.athletes[slug] = a
        return a

    def fm_profile_url(self, url: str, ttl=14 * DAY) -> dict | None:
        if url in self.fm_profiles:
            return self.fm_profiles[url]
        html = self.f.get(url, ttl=ttl)
        p = fm.parse_profile(html, url) if html else None
        self.fm_profiles[url] = p
        return p

    def fm_find(self, name: str, record: dict | None, ttl_profile=DAY, max_cands: int = 3) -> dict | None:
        cands = []
        for q in fm.search_queries(name):
            html = self.f.get(fm.search_url(q), ttl=30 * DAY)
            if html:
                cands = fm.best_candidates(fm.parse_search(html), name, limit=max_cands)
            if cands:
                break
        best, best_score = None, -1.0
        for c in cands:
            p = self.fm_profile_url(c["url"], ttl=ttl_profile)
            if not p:
                continue
            s = name_score(p.get("name") or c["name"], name)
            pr = p.get("proRecord")
            if record and pr:
                if pr["w"] == record["w"] and pr["l"] == record["l"]:
                    s += 1.0
                elif abs(pr["w"] - record["w"]) + abs(pr["l"] - record["l"]) <= 2:
                    s += 0.5
                else:
                    s -= 0.5
            if s > best_score:
                best, best_score = p, s
        return best if best_score >= 0.8 else None

    def wiki_page(self, title: str, ttl=7 * DAY) -> dict | None:
        key = "wiki:" + title
        if key in self.fm_profiles:
            return self.fm_profiles[key]
        js = self.f.get(wiki.page_url(title), ttl=ttl)
        p = wiki.parse_page(js, title) if js else None
        self.fm_profiles[key] = p
        return p

    def wiki_find(self, name: str, record: dict | None, ttl=7 * DAY) -> dict | None:
        js = self.f.get(wiki.search_url(name), ttl=30 * DAY)
        for title in (wiki.pick_titles(js, name) if js else []):
            p = self.wiki_page(title, ttl=ttl)
            if not p or not p["fights"]:
                continue
            pr = p.get("proRecord")
            if record and pr and abs(pr["w"] - record["w"]) + abs(pr["l"] - record["l"]) > 3:
                continue  # a namesake, or a badly out-of-date table
            return p
        return None

    def bfo_lines(self, name: str) -> tuple[list[dict], str | None]:
        html = self.f.get(bfo.search_url(name), ttl=30 * DAY)
        url = bfo.parse_search(html, name) if html else None
        if not url:
            return [], None
        page = self.f.get(url, ttl=6 * HOUR)
        return (bfo.parse_fighter(page, name) if page else []), url

    # ------------------------------------------------------------------ fighter profile
    def fighter(self, slug: str, name: str, detailed: bool, card_info: dict | None = None,
                lab: bool = False) -> dict:
        a = self.athlete(slug, ttl=DAY if not lab else 5 * DAY) or {}
        rec = a.get("record")
        p: dict = {
            "slug": slug,
            "name": a.get("name") or name,
            "nickname": a.get("nickname"),
            "img": (card_info or {}).get("img") or a.get("img"),
            "bodyImg": a.get("img"),
            "country": (card_info or {}).get("country"),
            "flag": (card_info or {}).get("flag"),
            "division": (a.get("division") or "").replace(" Division", "") or None,
            "record": rec,
            "age": a.get("age"),
            "height": a.get("height"),
            "reach": a.get("reach"),
            "legReach": a.get("legReach"),
            "weight": a.get("weight"),
            "style": a.get("style"),
            "team": a.get("team"),
            "hometown": a.get("hometown"),
            "status": a.get("status"),
            "tags": a.get("tags") or [],
            "debut": a.get("debut"),
            "stats": a.get("stats") or {},
            "position": a.get("position"),
            "target": a.get("target"),
            "winsBy": a.get("winsBy"),
            "firstRoundFinishes": a.get("firstRoundFinishes"),
            "links": {"ufc": a.get("url") or f"{ufc.BASE}/athlete/{slug}"},
        }
        p["divisionLbs"] = division_lbs(p["division"])

        # FightMatrix: full pro record across promotions
        prof = None
        allowed = True
        if lab and not self.f.is_cached(fm.search_url(p["name"])):
            with self._budget_lock:
                allowed = self.fm_budget_lab > 0 and not over_budget(0.85)
                self.fm_budget_lab -= 1
        if allowed:
            try:
                prof = self.fm_find(p["name"], rec, ttl_profile=DAY if detailed else (14 * DAY if lab else 3 * DAY),
                                    max_cands=2 if lab else 3)
            except Exception as e:  # noqa: BLE001
                self.errors.append(f"fm {slug}: {e}")
        if not prof:
            try:
                prof = self.wiki_find(p["name"], rec, ttl=DAY if detailed else 7 * DAY)
            except Exception as e:  # noqa: BLE001
                self.errors.append(f"wiki {slug}: {e}")
        if prof:
            p["recordSource"] = prof.get("source", "fightmatrix")
            p["links"]["wikipedia" if prof.get("source") == "wikipedia" else "fightmatrix"] = prof.get("url")
            p["dob"] = prof.get("dob")
            p["fmRank"] = prof.get("currentRank")
            p["proDebut"] = prof.get("proDebut")
            cs = fm.career_summary(prof)
            p["career"] = cs
            fights = [f for f in prof["fights"] if f["result"]]
            p["totalFights"] = len(fights)
            p["ufcFights"] = sum(1 for f in fights if f["org"] == "UFC")
            p["form"] = [f["result"] for f in fights[:5]]
            p["lastFight"] = fights[0]["date"] if fights else None
            streak_t, n = None, 0
            for f in fights:
                if f["result"] not in ("W", "L"):
                    continue
                if streak_t is None:
                    streak_t = f["result"]
                if f["result"] == streak_t:
                    n += 1
                else:
                    break
            p["streak"] = {"type": streak_t, "n": n} if streak_t else None
            if not rec and prof.get("proRecord"):
                p["record"] = prof["proRecord"]
            if detailed:
                p["last10"] = self.last10(p["name"], fights[:10])
                qs = [x["oppWinPct"] for x in p["last10"] if x.get("oppWinPct") is not None]
                p["oppQuality"] = round(sum(qs) / len(qs), 3) if qs else None
        if detailed and not p.get("last10"):
            p["last10"] = []
        return p

    def last10(self, name: str, fights: list[dict]) -> list[dict]:
        lines, url = [], None
        try:
            lines, url = self.bfo_lines(name)
        except Exception as e:  # noqa: BLE001
            self.errors.append(f"bfo {name}: {e}")
        out = []
        for f in fights:
            row = {k: f.get(k) for k in ("date", "result", "opponent", "opponentRankThen", "method",
                                          "methodDetail", "bucket", "round", "event", "org")}
            opp_rec = None
            if f.get("opponentUrl") and (not over_budget(0.7) or self.f.is_cached(f["opponentUrl"])):
                try:
                    op = self.fm_profile_url(f["opponentUrl"], ttl=14 * DAY)
                    opp_rec = fm.record_before(op, f["date"]) if op else None
                except Exception as e:  # noqa: BLE001
                    self.errors.append(f"opp {f.get('opponent')}: {e}")
            elif f.get("opponentWiki") and not over_budget(0.8):
                try:
                    op = self.wiki_page(f["opponentWiki"], ttl=14 * DAY)
                    opp_rec = wiki.opponent_record_before(op, name, f["date"]) if op else None
                except Exception as e:  # noqa: BLE001
                    self.errors.append(f"wiki opp {f.get('opponent')}: {e}")
            if opp_rec:
                row["oppRecord"] = f"{opp_rec['w']}-{opp_rec['l']}-{opp_rec['d']}"
                tot = opp_rec["w"] + opp_rec["l"] + opp_rec["d"]
                row["oppWinPct"] = round(opp_rec["w"] / tot, 3) if tot else None
            ln = bfo.match_line(lines, f["opponent"] or "", f["date"]) if lines else None
            if ln and ln.get("impliedProb"):
                row["odds"] = ln["close"]
                row["oppOdds"] = ln["oppClose"]
                row["impliedProb"] = ln["impliedProb"]
                row["role"] = "favorite" if ln["impliedProb"] > 0.52 else ("underdog" if ln["impliedProb"] < 0.48 else "pick'em")
            out.append(row)
        return out

    # ------------------------------------------------------------------ events
    def events(self) -> list[dict]:
        html = self.f.get(f"{ufc.BASE}/events", ttl=HOUR)
        if not html:
            raise RuntimeError("Could not load ufc.com/events")
        listing = ufc.parse_events_list(html)[:MAX_EVENTS]
        log(f"{len(listing)} upcoming events")
        out = []
        for ev in listing:
            page = self.f.get(ev["url"], ttl=HOUR)
            if not page:
                continue
            e = ufc.parse_event(page, ev["slug"])
            e["mainCardStart"] = e.get("mainCardStart") or ev.get("ts")
            if not e["fights"]:
                e["note"] = "Fight card not announced yet"
            out.append(e)
        now = time.time()
        # UFC.com keeps an event on its "upcoming" list for a while after it ends.
        kept = []
        for e in out:
            main = e.get("mainCardStart") or e.get("firstStart")
            if main and main + 6 * HOUR < now:
                log(f"skipping finished event {e['slug']}")
                continue
            kept.append(e)
        out = kept
        for i, e in enumerate(out):
            start = e.get("firstStart") or e.get("mainCardStart") or 0
            e["detailed"] = bool(e["fights"]) and (i < MIN_DETAILED or start - now < DETAIL_DAYS * DAY)
        return out


def grade_history(b: Builder, history: dict):
    """Fill in results for past fights in the prediction log."""
    now = time.time()
    for slug, ev in history.get("events", {}).items():
        if ev.get("graded") or (ev.get("start") or 0) > now - 6 * HOUR:
            continue
        page = None
        fmid = ev.get("fmid")
        if not fmid:
            page = b.f.get(f"{ufc.BASE}/event/{slug}", ttl=2 * HOUR)
            fmid = ufc.event_fmid(page) if page else None
            if fmid:
                ev["fmid"] = fmid
        results = {}
        if fmid:
            js = b.f.get(ufc.LIVE_EVENT.format(fmid), ttl=HOUR)
            results = ufc.parse_live(js) if js else {}
        if not results:
            # Fallback: results written into the event page itself (appears a few days later).
            page = page or b.f.get(f"{ufc.BASE}/event/{slug}", ttl=2 * HOUR)
            if page:
                for f in ufc.parse_event(page, slug)["fights"]:
                    ro, bo = (f["red"].get("outcome") or "").lower(), (f["blue"].get("outcome") or "").lower()
                    if ro or bo:
                        results[str(f["id"])] = {
                            "final": True,
                            "winner": "red" if ro == "win" else ("blue" if bo == "win" else None),
                            "method": (f.get("result") or {}).get("method"),
                            "round": (f.get("result") or {}).get("round"),
                        }
        done = 0
        for fid, pred in ev.get("fights", {}).items():
            r = results.get(str(fid))
            if not r:
                if results and all(x["final"] for x in results.values()):
                    pred["status"] = "missing"  # cancelled or moved
                continue
            if not r["final"]:
                continue
            pred["winner"] = r["winner"]
            pred["resultMethod"] = r.get("method")
            pred["resultRound"] = r.get("round")
            pred["status"] = "graded" if r["winner"] else "void"  # draws and no contests aren't scored
            done += 1
        if ev.get("fights") and all(p.get("status") in ("graded", "missing", "void") for p in ev["fights"].values()):
            ev["graded"] = True
        log(f"graded {done} fights for {slug}")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--history", default=None)
    ap.add_argument("--offline", action="store_true")
    args = ap.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)

    f = Fetcher(offline=args.offline)
    b = Builder(f)
    t0 = time.time()

    events = b.events()
    fighters: dict[str, dict] = {}

    jobs = []
    for e in events:
        for fight in e["fights"]:
            for side in ("red", "blue"):
                c = fight[side]
                if c.get("slug"):
                    jobs.append((c["slug"], c["name"], e["detailed"], c))
    # de-dupe, detailed wins
    uniq: dict[str, tuple] = {}
    for j in jobs:
        if j[0] not in uniq or (j[2] and not uniq[j[0]][2]):
            uniq[j[0]] = j
    log(f"{len(uniq)} card fighters ({sum(1 for j in uniq.values() if j[2])} detailed)")

    def run(j):
        slug, name, detailed, info = j
        try:
            return slug, b.fighter(slug, name, detailed, info)
        except Exception:  # noqa: BLE001
            b.errors.append(f"fighter {slug}: {traceback.format_exc(limit=3)}")
            return slug, None

    with ThreadPoolExecutor(max_workers=8) as ex:
        for i, (slug, prof) in enumerate(ex.map(run, list(uniq.values()))):
            if prof:
                fighters[slug] = prof
            if i % 20 == 0:
                log(f"  fighters {i + 1}/{len(uniq)} {f.stats}")

    # fill fight-level odds probability (vig removed)
    for e in events:
        for fight in e["fights"]:
            pr, pb = american_to_prob(fight["red"].get("odds")), american_to_prob(fight["blue"].get("odds"))
            fight["marketRed"] = round(pr / (pr + pb), 4) if pr and pb else None

    # ---- matchup lab pool: rankings + legends
    lab_slugs: dict[str, dict] = {}
    rk_html = f.get(f"{ufc.BASE}/rankings", ttl=DAY)
    rankings = ufc.parse_rankings(rk_html) if rk_html else []
    for r in rankings:
        if not r.get("slug"):
            continue
        d = lab_slugs.setdefault(r["slug"], {"name": r["name"], "ranks": []})
        d["ranks"].append({"division": r["division"], "rank": r["rank"], "p4p": r["p4p"]})
    for s in LEGENDS:
        lab_slugs.setdefault(s, {"name": s.replace("-", " ").title(), "ranks": [], "legend": True})
        lab_slugs[s]["legend"] = True
    log(f"lab pool {len(lab_slugs)}")

    def run_lab(item):
        slug, meta = item
        if slug in fighters:
            return slug, None
        try:
            return slug, b.fighter(slug, meta["name"], detailed=False, lab=True)
        except Exception:  # noqa: BLE001
            b.errors.append(f"lab {slug}: {traceback.format_exc(limit=2)}")
            return slug, None

    lab: dict[str, dict] = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        for i, (slug, prof) in enumerate(ex.map(run_lab, list(lab_slugs.items()))):
            if prof and prof.get("stats"):
                lab[slug] = prof
            if i % 40 == 0:
                log(f"  lab {i + 1}/{len(lab_slugs)} {f.stats}")
    # attach rankings to everyone
    for slug, meta in lab_slugs.items():
        for pool in (fighters, lab):
            if slug in pool:
                pool[slug]["ranks"] = meta["ranks"]
                pool[slug]["legend"] = meta.get("legend", False)

    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with open(os.path.join(args.out, "events.json"), "w") as fh:
        json.dump({"generatedAt": now_iso, "events": events}, fh, separators=(",", ":"))
    with open(os.path.join(args.out, "fighters.json"), "w") as fh:
        json.dump({"generatedAt": now_iso, "fighters": fighters}, fh, separators=(",", ":"))
    lab_out = {}
    for slug, p in list(fighters.items()) + list(lab.items()):
        q = {k: v for k, v in p.items() if k != "last10"}
        lab_out[slug] = q
    with open(os.path.join(args.out, "lab.json"), "w") as fh:
        json.dump({"generatedAt": now_iso, "fighters": lab_out}, fh, separators=(",", ":"))

    # ---- prediction history (graded here; new predictions added by scripts/predict.mjs)
    history = {"events": {}}
    if args.history and os.path.exists(args.history):
        try:
            with open(args.history) as fh:
                history = json.load(fh)
        except Exception:  # noqa: BLE001
            pass
    try:
        grade_history(b, history)
    except Exception:  # noqa: BLE001
        b.errors.append("grade: " + traceback.format_exc(limit=3))
    with open(os.path.join(args.out, "history.json"), "w") as fh:
        json.dump(history, fh, separators=(",", ":"))

    meta = {"generatedAt": now_iso, "seconds": round(time.time() - t0), "fetch": f.stats,
            "deadHosts": sorted(f.dead_hosts), "slowest": f.slow,
            "events": len(events), "fighters": len(fighters), "lab": len(lab_out), "errors": b.errors[:50]}
    with open(os.path.join(args.out, "meta.json"), "w") as fh:
        json.dump(meta, fh, indent=1)
    log("done", json.dumps({k: v for k, v in meta.items() if k != "errors"}))
    for e in b.errors[:30]:
        log("ERR", e[:400])
    return 0


if __name__ == "__main__":
    sys.exit(main())
