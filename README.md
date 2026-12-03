# OctagonIQ

**Live site: https://gofaone-code.github.io/octagon-iq/**

Upcoming UFC cards in your own time zone, a deep breakdown of every fighter, and a reasoned pick for every bout. The whole thing runs on free GitHub features: Pages hosts the site and a scheduled Actions workflow collects fresh data every six hours.

## What it shows

- **Every upcoming card** (numbered events and Fight Nights), split into main card, prelims and early prelims, with start times converted to the visitor's local date and time and a countdown.
- **Each fight:** photos, rankings, record, current betting line, and a win probability shown as a red-vs-blue tug-of-war bar with a pick (winner, method and round).
- **The breakdown:**
  - why the pick was made, in plain language
  - which factors moved the needle
  - "feet or floor" scenarios: who wins standing, who wins on the mat, and how likely each is
  - how the fight ends (KO, submission or decision for each fighter)
  - a mirrored tale of the tape
- **Last 10 fights** for each fighter, across every promotion (UFC, Bellator, EFC, LFA, DWCS and others). Each fight lists:
  - method and round
  - the opponent's record going into that fight and their FightMatrix rank at the time
  - the closing odds, and whether the fighter was the favourite or the underdog
- **Dream matchup:** pick any two fighters from the rankings plus a list of legends (Khabib, GSP, Jones, Silva and more). Choose whether size counts and whether to compare both fighters at their prime. Links are shareable, e.g. `#lab/khabib-nurmagomedov/alex-pereira`.
- **Track record:** every pick is saved before the event, locked at the first bell, then graded against the official result.

## How the model works

`site/assets/model.js` (the same file runs in the browser and in the build):

1. **Scenario model.** It plays the fight out on the feet and on the mat, then weights each by how likely it is.
   - **Feet:** standing strike volume against the opponent's defence, knockdown power against the opponent's chin (career KO/TKO losses), and reach.
   - **Mat:** takedowns against the opponent's takedown defence, submission threat, and how much of their work a fighter does on the ground.
   - **Which fight happens:** the realistic takedown threat on both sides sets the chance of a grappling fight.
2. **Context.** Recent form, UFC experience, strength of schedule (opponents' win rate going in), age past 35, ring rust, and optionally size.
3. **Market.** When odds exist, the final probability blends 60% vigorish-free market with 40% model. Every stat is shrunk toward the UFC average in proportion to Octagon time, so small samples can't dominate.

It is a hand-tuned v1. As graded picks build up in `history.json`, the weights can be re-fit.

## Data sources

| What | Where |
| --- | --- |
| Cards, segment start times, photos, odds, rankings, Octagon stats | UFC.com |
| Full pro records across promotions, opponent rank at the time, records going in | FightMatrix (ranked fighters), Wikipedia record tables (fallback) |
| Historical opening and closing lines | BestFightOdds |

Requests are rate-limited and cached. UFCStats.com and Sherdog are deliberately not used, because both now put an anti-bot check in front of automated visitors.

## Repo layout

```
scraper/            Python collectors (ufc.py, fightmatrix.py, bfo.py) + build.py orchestrator
scripts/predict.mjs Snapshots predictions into history.json and scores the track record
site/               The static website (index.html, assets/app.js, assets/model.js, assets/app.css)
.github/workflows/update.yml  Every 6 hours: collect → predict → publish to the `data` branch → deploy Pages
```

Data files live on the `data` branch (overwritten each run) and are bundled into the Pages deploy.

## Running it yourself

- **Refresh now:** Actions → *Update data & deploy* → *Run workflow*.
- **Redeploy the design without re-scraping:** run the workflow with *Collect fresh data* unticked. Pushing changes to `site/` does the same automatically.
- **Local build:** `pip install -r requirements.txt && python -m scraper.build --out site/data`, then serve `site/` with any static server.

Tuning knobs (environment variables): `OIQ_MAX_EVENTS` (default 6), `OIQ_DETAIL_DAYS` (full breakdowns for events within this many days, default 24), `OIQ_LAB_FM_BUDGET` (new dream-matchup fighters looked up per run, default 120).

## Disclaimer

For entertainment and research. Not betting advice. Fighter images belong to the UFC and are loaded from UFC.com.
