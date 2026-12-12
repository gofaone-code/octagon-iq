// Copy the anonymous daily visit counts from abacus.jasoncameron.dev into visits.json
// (Abacus forgets numbers that go unused for 6 months; this keeps the history for good).
// node scripts/visits.mjs <namespace> site/data datastore
import fs from "fs";
import path from "path";

const [ns, outDir = "site/data", prevDir = "datastore"] = process.argv.slice(2);
const BASE = "https://abacus.jasoncameron.dev";
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const utcDay = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
const shift = (day, n) => { const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8))); d.setUTCDate(d.getUTCDate() + n); return utcDay(d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const today = utcDay(new Date());
const prev = read(path.join(prevDir, "visits.json")) || { since: today, days: {} };
prev.days ||= {};
// the last 3 days always (they may still be growing), plus any older day since counting began that we never saved
const want = new Set([today, shift(today, -1), shift(today, -2)]);
for (let d = prev.since || today, i = 0; d < today && i < 400; d = shift(d, 1), i++) if (!prev.days[d] && want.size < 30) want.add(d);

let ok = 0, failed = 0;
for (const day of [...want].sort()) {
  const got = {};
  for (const k of ["v", "u", "n"]) {
    try {
      const r = await fetch(`${BASE}/get/${ns}/${k}-${day}`);
      if (r.status === 404) got[k] = 0;
      else if (r.ok) got[k] = +(await r.json()).value || 0;
      else throw new Error(`HTTP ${r.status}`);
    } catch (e) { failed++; got[k] = null; }
    await sleep(450); // stay well under 30 requests per 10 seconds
  }
  if (got.v == null && got.u == null) continue;
  const o = prev.days[day] || { v: 0, u: 0, n: 0 };
  const merged = { v: Math.max(o.v || 0, got.v || 0), u: Math.max(o.u || 0, got.u || 0), n: Math.max(o.n || 0, got.n || 0) };
  if (merged.v || merged.u || day >= (prev.since || today)) prev.days[day] = merged;
  ok++;
}
prev.updated = new Date().toISOString();
fs.writeFileSync(path.join(outDir, "visits.json"), JSON.stringify(prev));
console.log(`visits: saved ${ok} days (${failed} lookups failed); today ${JSON.stringify(prev.days[today] || {})}`);
