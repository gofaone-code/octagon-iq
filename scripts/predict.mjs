// Snapshot model predictions for upcoming fights into history.json and
// compute the model's running track record. Runs in GitHub Actions after the scraper.
import fs from "fs";
import path from "path";
import { predict, MODEL_VERSION } from "../site/assets/model.js";

const dir = process.argv[2] || "site/data";
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return d; } };
const { events = [] } = read("events.json", {});
const { fighters = {} } = read("fighters.json", {});
const history = read("history.json", { events: {} });
history.events ||= {};

const now = Date.now() / 1000;
let added = 0;
for (const e of events) {
  const start = e.firstStart || e.mainCardStart;
  if (!start || !e.fights?.length) continue;
  const h = (history.events[e.slug] ||= { name: e.name, start, fights: {} });
  h.name = e.name;
  h.start = start;
  if (e.fmid) h.fmid = e.fmid;
  if (now >= start) continue; // locked once the event begins
  for (const f of e.fights) {
    const R = fighters[f.red.slug], B = fighters[f.blue.slug];
    if (!R || !B) continue;
    const p = predict(R, B, { rounds: f.rounds, market: f.marketRed ?? null });
    const pm = predict(R, B, { rounds: f.rounds, market: null });
    h.fights[f.id] = {
      red: f.red.name, blue: f.blue.name, division: f.division,
      pRed: +p.pA.toFixed(4), pModelRed: +pm.pA.toFixed(4), pMarketRed: f.marketRed ?? null,
      pick: p.winner === "a" ? "red" : "blue", method: p.method, round: p.round,
      at: new Date().toISOString(), version: MODEL_VERSION, status: "pending",
    };
    added++;
  }
}
// drop events that vanished without being graded and are far in the past
for (const [slug, ev] of Object.entries(history.events)) {
  if (!Object.keys(ev.fights || {}).length) delete history.events[slug];
}

// Track record
const tally = { n: 0, correct: 0, modelOnly: 0, market: 0, marketN: 0, method: 0, byConf: {} };
for (const ev of Object.values(history.events)) {
  for (const f of Object.values(ev.fights || {})) {
    if (f.status !== "graded" || !f.winner) continue;
    tally.n++;
    if (f.pick === f.winner) tally.correct++;
    if ((f.pModelRed >= 0.5 ? "red" : "blue") === f.winner) tally.modelOnly++;
    if (f.pMarketRed !== null && f.pMarketRed !== undefined && f.pMarketRed !== 0.5) {
      tally.marketN++;
      if ((f.pMarketRed > 0.5 ? "red" : "blue") === f.winner) tally.market++;
    }
    const rm = (f.resultMethod || "").toLowerCase();
    const bucket = rm.includes("decision") ? "Decision" : rm.includes("sub") ? "Submission" : rm ? "KO/TKO" : null;
    if (f.pick === f.winner && bucket && bucket === f.method) tally.method++;
    const c = Math.max(f.pRed, 1 - f.pRed);
    const band = c >= 0.72 ? "Strong" : c >= 0.62 ? "Solid" : c >= 0.55 ? "Lean" : "Toss-up";
    const b = (tally.byConf[band] ||= { n: 0, correct: 0 });
    b.n++;
    if (f.pick === f.winner) b.correct++;
  }
}
history.summary = { ...tally, updatedAt: new Date().toISOString(), version: MODEL_VERSION };
fs.writeFileSync(path.join(dir, "history.json"), JSON.stringify(history));
console.log(`predictions updated: ${added}; graded so far: ${tally.n} (correct ${tally.correct})`);
