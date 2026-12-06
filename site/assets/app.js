import { predict, americanToProb } from "./model.js?v=__BUILD__";

const state = { events: [], fighters: {}, lab: null, history: null, meta: null, slug: null, labOpts: { size: false, prime: true, rounds: 5 } };

// ------------------------------------------------------------------ helpers
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}
const pct = (p, d = 0) => (p === null || p === undefined || isNaN(p) ? "–" : `${(p * 100).toFixed(d)}%`);
const lastName = (n) => (n || "").trim().split(/\s+/).slice(-1)[0];
const recStr = (r) => (r ? `${r.w}-${r.l}-${r.d}` : "–");
const ft = (inches) => (inches ? `${Math.floor(inches / 12)}'${Math.round(inches % 12)}"` : "–");
const mmss = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "–");
const signed = (o) => (o === null || o === undefined || o === "" ? "–" : (typeof o === "number" && o > 0 ? `+${o}` : `${o}`));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const initials = (n) => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase();

async function load(name) {
  const r = await fetch(`data/${name}.json`, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${name}.json: ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------------ local time
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const fmtLongDay = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const tzShort = (d) => new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value || "";
const tzLong = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (ts) => new Date(ts * 1000);

function countdownText(ts) {
  const s = ts - Date.now() / 1000;
  if (s <= 0) return null;
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${hh}h ${mm}m` : `${hh}h ${mm}m`;
}

// ------------------------------------------------------------------ avatar
function avatar(src, name, side) {
  const el = h("span", { class: `avatar ${side}` }, h("span", { class: "mono" }, initials(name)));
  if (src) {
    const img = h("img", { alt: "", loading: "lazy", referrerpolicy: "no-referrer", src });
    img.addEventListener("load", () => el.classList.add("has-img"));
    img.addEventListener("error", () => img.remove());
    el.prepend(img);
  }
  return el;
}

// ------------------------------------------------------------------ routing
function route() {
  const parts = (location.hash || "#cards").slice(1).split("/");
  const view = ["cards", "lab", "record", "how"].includes(parts[0]) ? parts[0] : "cards";
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== view));
  document.querySelectorAll("[data-nav]").forEach((a) => (a.dataset.nav === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (view === "cards") {
    const slug = parts[1] && state.events.some((e) => e.slug === parts[1]) ? parts[1] : state.events[0]?.slug;
    if (slug && slug !== state.slug) renderCards(slug);
  } else if (view === "lab") renderLab(parts[1], parts[2]);
  else if (view === "record") renderRecord();
  else if (view === "how") renderHow();
}

// ------------------------------------------------------------------ cards
function renderCards(slug) {
  state.slug = slug;
  const root = $("#cards");
  root.replaceChildren();
  const strip = h("div", { class: "events-strip", role: "tablist", "aria-label": "Upcoming events" });
  for (const e of state.events) {
    const t = e.firstStart || e.mainCardStart;
    strip.append(h("button", {
      class: "ev-tab", role: "tab", "aria-selected": e.slug === slug ? "true" : "false",
      onclick: () => { location.hash = `#cards/${e.slug}`; },
    }, h("span", { class: "t1" }, e.headline || e.name), h("span", { class: "t2" }, `${e.prefix || "UFC"}, ${t ? fmtDay.format(at(t)) : "date to be confirmed"}`)));
  }
  root.append(strip);
  const ev = state.events.find((e) => e.slug === slug);
  if (!ev) return;
  root.append(hero(ev));

  if (!ev.fights.length) {
    root.append(h("p", { class: "card-note" }, "The UFC hasn't announced the bouts for this event yet. Check back closer to fight week."));
    return;
  }
  if (!ev.detailed) {
    root.append(h("p", { class: "card-note" }, "Cards this far out still change a lot, so full breakdowns (last 10 fights, opponents' records, past odds) switch on about three weeks before the event. Picks below use each fighter's UFC stats."));
  }
  for (const seg of ev.segments) {
    const start = seg.start ? at(seg.start) : null;
    const sec = h("section", { class: "segment", "aria-label": seg.name });
    sec.append(h("div", { class: "segment-head" },
      h("h2", {}, seg.name),
      start ? h("p", {}, "Starts ", h("b", {}, `${fmtDay.format(start)}, ${fmtTime.format(start)}`), ` your time${seg.broadcast ? ` on ${seg.broadcast}` : ""}`) : null));
    for (const fid of seg.fights) {
      const f = ev.fights.find((x) => x.id === fid);
      if (f) sec.append(fightRow(f, ev));
    }
    root.append(sec);
  }
}

function hero(ev) {
  const art = h("div", { class: "hero-art" });
  if (ev.heroImg) art.style.backgroundImage = `url("${ev.heroImg}")`;
  const sched = h("div", { class: "schedule", "aria-label": "Start times in your time zone" });
  for (const seg of ev.segments) {
    if (!seg.start) continue;
    const d = at(seg.start);
    sched.append(h("div", { class: "row" }, h("span", { class: "seg" }, seg.name), h("span", { class: "when" }, fmtTime.format(d), h("small", {}, fmtDay.format(d)))));
  }
  if (!sched.childElementCount && ev.mainCardStart) {
    const d = at(ev.mainCardStart);
    sched.append(h("div", { class: "row" }, h("span", { class: "seg" }, "Main card"), h("span", { class: "when" }, fmtTime.format(d), h("small", {}, fmtDay.format(d)))));
  }
  const first = ev.firstStart || ev.mainCardStart;
  const cd = h("div", { class: "countdown" });
  const tick = () => {
    const t = first ? countdownText(first) : null;
    const firstSeg = ev.segments.find((s) => s.start === first);
    cd.replaceChildren(t ? h("span", {}, `${firstSeg ? firstSeg.name : "Main card"} starts in `) : "", t || "Live now or finished");
  };
  tick();
  const timer = setInterval(() => (document.body.contains(cd) ? tick() : clearInterval(timer)), 30000);
  const tzLine = first ? `Times shown for ${tzLong.replace(/_/g, " ")} (${tzShort(at(first))}). ${fmtLongDay.format(at(first))}.` : "";
  return h("header", { class: "hero" }, art,
    h("div", { class: "hero-body" },
      h("div", {},
        h("p", { class: "prefix" }, ev.prefix || "UFC"),
        h("h1", {}, ev.headline || ev.name),
        ev.venue ? h("p", { class: "venue" }, ev.venue) : null),
      h("div", { class: "schedule-wrap", style: { display: "grid", gap: "10px" } }, cd, sched, h("p", { class: "tz-note" }, tzLine))));
}

function cornerData(c, prof) {
  return {
    ...c,
    name: c.name || prof?.name,
    img: c.img || prof?.img || prof?.bodyImg,
    record: prof?.record,
    prof,
  };
}

function fightRow(f, ev) {
  const R = state.fighters[f.red.slug], B = state.fighters[f.blue.slug];
  const red = cornerData(f.red, R), blue = cornerData(f.blue, B);
  let pred = null;
  if (R && B) {
    try { pred = predict(R, B, { rounds: f.rounds, market: f.marketRed ?? null }); } catch (e) { console.warn(e); }
  }
  return matchupBlock(red, blue, pred, { rounds: f.rounds, weightClass: f.weightClass, title: f.title, mainEvent: f.mainEvent, market: f.marketRed });
}

function sideBlock(c, side, isFav) {
  const pr = americanToProb(c.odds);
  const prof = c.prof;
  const href = prof?.links?.ufc || (c.slug ? `https://www.ufc.com/athlete/${c.slug}` : null);
  return h("div", { class: `fighter-side ${side}` },
    h("p", { class: "f-name" }, href ? h("a", { href, target: "_blank", rel: "noopener" }, c.name) : c.name),
    h("span", { class: "f-meta" }, c.rank ? h("span", { class: "rank" }, c.rank === "C" ? "Champion " : `${c.rank} `) : null, [c.record ? recStr(c.record) : null, c.country].filter(Boolean).join(", ")),
    c.odds ? h("span", { class: "f-odds" }, h("span", { class: isFav ? "fav" : "" }, signed(c.odds)), " ", h("small", {}, `${pct(pr)} implied`)) : (c.dream ? null : h("span", { class: "f-odds" }, h("small", {}, "No line yet"))));
}

function matchupBlock(red, blue, pred, info) {
  const wrap = h("article", { class: "fight" });
  const favRed = (americanToProb(red.odds) || 0) > (americanToProb(blue.odds) || 0);
  const favBlue = (americanToProb(blue.odds) || 0) > (americanToProb(red.odds) || 0);
  const top = h("div", { class: "fight-top" });
  top.append(avatar(red.img, red.name, "red"), sideBlock(red, "red", favRed));

  const middle = h("div", { class: "middle" });
  const bits = [];
  if (info.title) bits.push(h("span", { class: "title" }, info.weightClass));
  else if (info.weightClass) bits.push(h("span", {}, info.weightClass));
  if (info.mainEvent && !info.title) bits.push(h("span", {}, "Main event"));
  if (info.rounds) bits.push(h("span", {}, `${info.rounds} rounds`));
  middle.append(h("div", { class: "bout-line" }, bits));

  let expand = null;
  if (pred) {
    const pA = pred.pA;
    const fill = h("span", { class: "red-fill" });
    const tug = h("div", { class: "tug", role: "img", "aria-label": `${red.name} ${pct(pA)}, ${blue.name} ${pct(1 - pA)}` }, fill, h("span", { class: "mid" }));
    requestAnimationFrame(() => requestAnimationFrame(() => (fill.style.width = `${(pA * 100).toFixed(1)}%`)));
    const pickName = pred.winner === "a" ? red.name : blue.name;
    const marketPick = info.market !== null && info.market !== undefined ? (info.market > 0.5 ? "a" : info.market < 0.5 ? "b" : null) : null;
    const upset = marketPick && marketPick !== pred.winner;
    const how = pred.method === "Decision" ? "by decision" : `by ${pred.method}${pred.round ? ` in round ${pred.round}` : ""}`;
    const sub = [];
    sub.push(`${pred.confidence} edge.`);
    if (pred.pMarket !== null && pred.pMarket !== undefined) sub.push(`Stats alone ${pct(pred.winner === "a" ? pred.pModel : 1 - pred.pModel)}, betting market ${pct(pred.winner === "a" ? pred.pMarket : 1 - pred.pMarket)}.`);
    middle.append(
      h("div", { class: "tug-labels" },
        h("span", { class: `pr red ${pA >= 0.5 ? "lead" : ""}` }, pct(pA)),
        h("span", { class: "wc" }, "Win chance"),
        h("span", { class: `pr blue ${pA < 0.5 ? "lead" : ""}` }, pct(1 - pA))),
      tug,
      h("p", { class: "pick" }, "Pick: ", h("span", { class: "who" }, lastName(pickName)), ` ${how}`, upset ? h("span", { class: "upset" }, "Upset pick") : null, h("small", {}, sub.join(" "))));
    const panel = h("div", { class: "analysis", hidden: true });
    expand = h("button", {
      class: "expand", "aria-expanded": "false",
      onclick: () => {
        const open = expand.getAttribute("aria-expanded") === "true";
        expand.setAttribute("aria-expanded", String(!open));
        expand.textContent = open ? "Show breakdown" : "Hide breakdown";
        if (!open && !panel.childElementCount) panel.append(...analysis(pred, red, blue, info));
        panel.hidden = open;
      },
    }, "Show breakdown");
    middle.append(expand);
    wrap._panel = panel;
  } else {
    middle.append(h("p", { class: "pick", style: { margin: 0 } }, h("small", {}, "Not enough data on one of these fighters for a pick yet.")));
  }
  top.append(middle, sideBlock(blue, "blue", favBlue), avatar(blue.img, blue.name, "blue"));
  wrap.append(top);
  if (wrap._panel) wrap.append(wrap._panel);
  return wrap;
}

// ------------------------------------------------------------------ analysis panels
function analysis(pred, red, blue, info) {
  const A = red.prof || {}, B = blue.prof || {};
  const an = lastName(red.name), bn = lastName(blue.name);
  const out = [];

  // Why + factors
  const keys = h("ul", { class: "keys" }, pred.keys.map((k) => h("li", { class: k.side }, k.text)));
  const maxV = Math.max(0.6, ...pred.factors.map((f) => Math.abs(f.v)));
  const factors = h("div", { class: "factors" }, pred.factors.slice(0, 9).map((f) => {
    const w = `${Math.min(100, (Math.abs(f.v) / maxV) * 100).toFixed(0)}%`;
    return h("div", { class: "factor", title: `${f.label}: ${f.v > 0 ? an : bn} +${Math.abs(f.v).toFixed(2)}` },
      h("div", { class: "l" }, f.v > 0 ? h("span", { style: { width: w } }) : null),
      h("div", { class: "name" }, f.label),
      h("div", { class: "r" }, f.v < 0 ? h("span", { style: { width: w } }) : null));
  }));
  out.push(h("div", { class: "grid-2" },
    h("div", { class: "panel" }, h("h3", {}, "Why this pick"), keys.childElementCount ? keys : h("p", { class: "empty" }, "These two are closely matched on paper.")),
    h("div", { class: "panel" }, h("h3", {}, "What moved the needle"),
      h("p", { class: "sub" }, "Each bar is how far that factor pushed the prediction toward one corner."),
      factors, h("div", { class: "factor-legend" }, h("span", {}, `Favours ${an}`), h("span", {}, `Favours ${bn}`)))));

  // Scenarios + outcomes
  const S = pred.scenarios;
  const miniTug = (p) => { const fl = h("span", { class: "red-fill", style: { width: `${(p * 100).toFixed(1)}%` } }); return h("div", { class: "tug" }, fl, h("span", { class: "mid" })); };
  const scen = h("div", { class: "scen" },
    h("div", { class: "matmeter" },
      h("div", { class: "scen-row" }, h("div", { class: "lab" }, h("span", {}, "Chance it becomes a grappling fight"), h("b", {}, pct(S.pMat))), h("div", { class: "bar" }, h("span", { style: { width: pct(S.pMat) } })))),
    h("div", { class: "scen-row" }, h("div", { class: "lab" }, h("span", {}, h("b", {}, `${an} ${pct(S.pStandA)}`)), h("span", {}, "If it stays standing"), h("span", {}, h("b", {}, `${pct(1 - S.pStandA)} ${bn}`))), miniTug(S.pStandA)),
    h("div", { class: "scen-row" }, h("div", { class: "lab" }, h("span", {}, h("b", {}, `${an} ${pct(S.pMatA)}`)), h("span", {}, "If it hits the mat"), h("span", {}, h("b", {}, `${pct(1 - S.pMatA)} ${bn}`))), miniTug(S.pMatA)));
  const ocs = (side, m, nm) => ["ko", "sub", "dec"].map((k) => {
    const lab = { ko: "KO/TKO", sub: "Submission", dec: "Decision" }[k];
    return h("div", { class: `oc ${side}` }, h("div", { class: "l" }, h("span", {}, `${nm} by ${lab}`), h("b", {}, pct(m[k]))), h("div", { class: "bar" }, h("span", { style: { width: `${Math.min(100, m[k] * 100 * 1.6)}%` } })));
  });
  const outcomes = h("div", { class: "outcomes" });
  const aO = ocs("a", pred.methods.a, an), bO = ocs("b", pred.methods.b, bn);
  for (let i = 0; i < 3; i++) outcomes.append(aO[i], bO[i]);
  out.push(h("div", { class: "grid-2" },
    h("div", { class: "panel" }, h("h3", {}, "Feet or floor"), h("p", { class: "sub" }, "The model plays the fight out both ways, then weights each by how likely it is."), scen),
    h("div", { class: "panel" }, h("h3", {}, "How it ends"), h("p", { class: "sub" }, `Finish ${pct(pred.pFinish)}, goes the distance ${pct(pred.pDecision)}.`), outcomes)));

  out.push(h("div", { class: "panel" }, h("h3", {}, "Tale of the tape"), tape(A, B, an, bn)));
  if ((A.last10 && A.last10.length) || (B.last10 && B.last10.length)) out.push(lastTen(A, B, an, bn));
  return out;
}

function tape(A, B, an, bn) {
  const sa = A.stats || {}, sb = B.stats || {};
  const ca = A.career || {}, cb = B.career || {};
  const wbA = ca.winsBy || A.winsBy || {}, wbB = cb.winsBy || B.winsBy || {};
  const lbA = ca.lossesBy, lbB = cb.lossesBy;
  const rows = [
    ["Record", recStr(A.record), recStr(B.record), null],
    ["Age", A.age ?? "–", B.age ?? "–", null, A.age, B.age],
    ["Height", ft(A.height), ft(B.height), 1, A.height, B.height],
    ["Reach", A.reach ? `${A.reach}"` : "–", B.reach ? `${B.reach}"` : "–", 1, A.reach, B.reach],
    ["Sig. strikes landed per min", sa.slpm ?? "–", sb.slpm ?? "–", 1, sa.slpm, sb.slpm],
    ["Striking accuracy", pct(sa.strAcc), pct(sb.strAcc), 1, sa.strAcc, sb.strAcc],
    ["Sig. strikes absorbed per min", sa.sapm ?? "–", sb.sapm ?? "–", -1, sa.sapm, sb.sapm],
    ["Striking defence", pct(sa.strDef), pct(sb.strDef), 1, sa.strDef, sb.strDef],
    ["Knockdowns per 15 min", sa.kdAvg ?? "–", sb.kdAvg ?? "–", 1, sa.kdAvg, sb.kdAvg],
    ["Takedowns per 15 min", sa.tdAvg ?? "–", sb.tdAvg ?? "–", 1, sa.tdAvg, sb.tdAvg],
    ["Takedown accuracy", pct(sa.tdAcc), pct(sb.tdAcc), 1, sa.tdAcc, sb.tdAcc],
    ["Takedown defence", pct(sa.tdDef), pct(sb.tdDef), 1, sa.tdDef, sb.tdDef],
    ["Submission attempts per 15 min", sa.subAvg ?? "–", sb.subAvg ?? "–", 1, sa.subAvg, sb.subAvg],
    ["Average fight time", mmss(sa.avgFightTime), mmss(sb.avgFightTime), null],
    ["Wins by KO / sub / decision", `${wbA.ko ?? 0} / ${wbA.sub ?? 0} / ${wbA.dec ?? 0}`, `${wbB.ko ?? 0} / ${wbB.sub ?? 0} / ${wbB.dec ?? 0}`, null],
    ["Losses by KO / sub / decision", lbA ? `${lbA.ko} / ${lbA.sub} / ${lbA.dec}` : "–", lbB ? `${lbB.ko} / ${lbB.sub} / ${lbB.dec}` : "–", null],
    ["UFC fights", A.ufcFights ?? "–", B.ufcFights ?? "–", null],
    ["Current streak", A.streak ? `${A.streak.n} ${A.streak.type === "W" ? "win" : "loss"}${A.streak.n > 1 ? (A.streak.type === "W" ? "s" : "es") : ""}` : "–", B.streak ? `${B.streak.n} ${B.streak.type === "W" ? "win" : "loss"}${B.streak.n > 1 ? (B.streak.type === "W" ? "s" : "es") : ""}` : "–", null],
    ["Opponents' win rate going in (last 10)", pct(A.oppQuality), pct(B.oppQuality), 1, A.oppQuality, B.oppQuality],
  ];
  const t = h("table", { class: "tape" });
  t.append(h("caption", { class: "sr-only", style: { position: "absolute", left: "-9999px" } }, `Tale of the tape: ${an} vs ${bn}`));
  for (const [k, a, b, dir, va, vb] of rows) {
    let ca_ = "", cb_ = "";
    if (dir && typeof va === "number" && typeof vb === "number" && va !== vb) {
      const aBetter = dir > 0 ? va > vb : va < vb;
      ca_ = aBetter ? "better a" : ""; cb_ = aBetter ? "" : "better b";
    }
    t.append(h("tr", {}, h("td", { class: ca_ }, String(a)), h("td", { class: "k" }, k), h("td", { class: cb_ }, String(b))));
  }
  return t;
}

function lastTen(A, B, an, bn) {
  const panel = h("div", { class: "panel" }, h("h3", {}, "Last 10 fights"));
  const body = h("div");
  const tabs = h("div", { class: "tabs", role: "tablist" });
  const show = (which) => {
    tabs.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.w === which)));
    body.replaceChildren(histTable(which === "a" ? A : B));
  };
  tabs.append(
    h("button", { class: "a", role: "tab", "data-w": "a", onclick: () => show("a") }, `${an}`),
    h("button", { class: "b", role: "tab", "data-w": "b", onclick: () => show("b") }, `${bn}`));
  panel.append(tabs, body);
  show("a");
  return panel;
}

// Opens a YouTube search for the fight in a new tab (no API key, works for every promotion).
function watchLink(name, r) {
  if (!name || !r.opponent) return null;
  const year = r.date ? r.date.slice(0, 4) : "";
  const q = [name, "vs", r.opponent, r.org && r.org !== "UFC" ? r.org : "UFC", year, "fight highlights"].filter(Boolean).join(" ");
  return h("a", {
    class: "watch", href: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    target: "_blank", rel: "noopener noreferrer",
    "aria-label": `Watch ${name} vs ${r.opponent} on YouTube (opens in a new tab)`,
  }, h("span", { "aria-hidden": "true", class: "play" }), "Watch");
}

function histTable(P) {
  const rows = P.last10 || [];
  if (!rows.length) return h("p", { class: "empty" }, "No fight history found for this fighter.");
  const w = rows.filter((r) => r.result === "W").length, l = rows.filter((r) => r.result === "L").length;
  const dogs = rows.filter((r) => r.role === "underdog"), dogW = dogs.filter((r) => r.result === "W").length;
  const orgs = [...new Set(rows.map((r) => r.org).filter(Boolean))];
  const fin = rows.filter((r) => r.result === "W" && (r.bucket === "KO" || r.bucket === "SUB")).length;
  let sum = `Won ${w} and lost ${l} of the last ${rows.length}, with ${fin} finish${fin === 1 ? "" : "es"}. `;
  if (dogs.length) sum += `Underdog ${dogs.length} time${dogs.length > 1 ? "s" : ""} and won ${dogW}. `;
  if (orgs.length) sum += `Promotions: ${orgs.join(", ")}.`;
  const t = h("table", { class: "hist" },
    h("thead", {}, h("tr", {}, ...["", "Opponent", "Method", "Rd", "Event", "Date", "Closing odds", ""].map((x) => h("th", { scope: "col" }, x)))));
  const tb = h("tbody");
  for (const r of rows) {
    const d = r.date ? new Date(r.date + "T12:00:00Z") : null;
    const extra = [r.oppRecord ? `${r.oppRecord} going in` : null, r.opponentRankThen ? `${r.opponentRankThen} on FightMatrix` : null].filter(Boolean).join(", ");
    tb.append(h("tr", {},
      h("td", { class: "c-res" }, h("span", { class: `res ${r.result || "NC"}`, title: { W: "Win", L: "Loss", D: "Draw", NC: "No contest" }[r.result] || "" }, r.result || "NC")),
      h("td", { class: "c-opp" }, r.opponent || "–", extra ? h("small", {}, extra) : null),
      h("td", { class: "c-method" }, r.bucket === "KO" ? "KO/TKO" : r.bucket === "SUB" ? "Submission" : r.bucket === "DEC" ? "Decision" : (r.method || "–"), r.methodDetail ? h("small", {}, r.methodDetail) : (r.round ? h("small", {}, `Round ${r.round}`) : null)),
      h("td", { class: "c-rd" }, r.round ?? "–"),
      h("td", { class: "c-event" }, r.org ? h("span", { class: `org ${r.org === "UFC" ? "UFC" : ""}` }, r.org) : null, " ", h("small", { style: { display: "inline" } }, r.event || "")),
      h("td", { class: "c-date" }, d ? d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "–"),
      h("td", { class: "c-odds" }, r.odds !== undefined && r.odds !== null ? signed(r.odds) : "–", r.role ? h("small", { class: `role ${r.role}` }, r.role === "underdog" ? "Underdog" : r.role === "favorite" ? "Favourite" : "Pick'em") : null),
      h("td", { class: "c-watch" }, watchLink(P.name, r))));
  }
  t.append(tb);
  return h("div", {}, h("p", { class: "hist-sum" }, sum), h("div", { style: { overflowX: "auto" } }, t));
}

// ------------------------------------------------------------------ dream matchup lab
const PRESETS = [
  ["khabib-nurmagomedov", "alex-pereira"], ["tom-aspinall", "jon-jones"], ["merab-dvalishvili", "petr-yan"],
  ["islam-makhachev", "ilia-topuria"], ["israel-adesanya", "alex-pereira"], ["georges-st-pierre", "kamaru-usman"],
];

async function renderLab(aSlug, bSlug) {
  const root = $("#lab");
  if (!state.lab) {
    root.replaceChildren(h("div", { class: "loading" }, "Loading fighters…"));
    try { state.lab = (await load("lab")).fighters; } catch { root.replaceChildren(h("p", { class: "msg" }, "Fighter data isn't available yet. Try again after the next data update.")); return; }
  }
  const pool = state.lab;
  const entries = Object.entries(pool).sort((x, y) => x[1].name.localeCompare(y[1].name));
  const label = (p) => `${p.name}${p.division ? ` (${p.division})` : ""}`;
  const bySlugLabel = new Map(entries.map(([s, p]) => [label(p).toLowerCase(), s]));
  const byName = new Map(entries.map(([s, p]) => [p.name.toLowerCase(), s]));
  const resolve = (v) => bySlugLabel.get((v || "").trim().toLowerCase()) || byName.get((v || "").trim().toLowerCase()) || null;

  if (!aSlug || !pool[aSlug]) aSlug = pool["khabib-nurmagomedov"] ? "khabib-nurmagomedov" : entries[0]?.[0];
  if (!bSlug || !pool[bSlug]) bSlug = pool["alex-pereira"] ? "alex-pereira" : entries[1]?.[0];

  const dl = h("datalist", { id: "lab-names" }, entries.map(([, p]) => h("option", { value: label(p) })));
  const inA = h("input", { id: "lab-a", list: "lab-names", autocomplete: "off", value: pool[aSlug] ? label(pool[aSlug]) : "", spellcheck: "false" });
  const inB = h("input", { id: "lab-b", list: "lab-names", autocomplete: "off", value: pool[bSlug] ? label(pool[bSlug]) : "", spellcheck: "false" });
  const result = h("div", { class: "lab-result" });
  const o = state.labOpts;

  const segBtn = (txt, on, fn) => h("button", { type: "button", "aria-pressed": String(on), onclick: fn }, txt);
  const opts = h("div", { class: "options" });
  const drawOpts = () => {
    opts.replaceChildren(
      h("div", { class: "seg-ctl", role: "group", "aria-label": "Weight" },
        segBtn("Same weight, pure style", !o.size, () => { o.size = false; drawOpts(); run(); }),
        segBtn("Real size difference", o.size, () => { o.size = true; drawOpts(); run(); })),
      h("div", { class: "seg-ctl", role: "group", "aria-label": "Rounds" },
        segBtn("3 rounds", o.rounds === 3, () => { o.rounds = 3; drawOpts(); run(); }),
        segBtn("5 rounds", o.rounds === 5, () => { o.rounds = 5; drawOpts(); run(); })),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: o.prime, onchange: (e) => { o.prime = e.target.checked; run(); } }), "Prime vs prime (ignore age and layoffs)"));
  };
  drawOpts();

  const presets = h("div", { class: "presets" }, "Try ", PRESETS.filter(([a, b]) => pool[a] && pool[b]).map(([a, b]) =>
    h("button", { type: "button", onclick: () => { inA.value = label(pool[a]); inB.value = label(pool[b]); run(); } }, `${lastName(pool[a].name)} vs ${lastName(pool[b].name)}`)));

  function run() {
    const a = resolve(inA.value), b = resolve(inB.value);
    if (!a || !b) { result.replaceChildren(h("p", { class: "msg" }, "Pick two fighters from the list to see the breakdown.")); return; }
    if (a === b) { result.replaceChildren(h("p", { class: "msg" }, "Pick two different fighters.")); return; }
    history.replaceState(null, "", `#lab/${a}/${b}`);
    const A = state.fighters[a] || pool[a], B = state.fighters[b] || pool[b];
    const pred = predict(A, B, { rounds: o.rounds, market: null, sizeMatters: o.size, prime: o.prime });
    const corner = (p, s) => ({ name: p.name, img: p.img || p.bodyImg, record: p.record, prof: p, slug: s,
      rank: (() => { const r = (p.ranks || []).find((x) => !x.p4p)?.rank; return r ? (r === "C" ? "C" : `#${r}`) : null; })(), country: null, odds: null, dream: true });
    const weight = A.division === B.division ? A.division : `${A.division || "?"} vs ${B.division || "?"}`;
    result.replaceChildren(matchupBlock(corner(A, a), corner(B, b), pred, { rounds: o.rounds, weightClass: weight, title: false, market: null }));
    const btn = result.querySelector(".expand");
    if (btn) btn.click();
  }

  root.replaceChildren(
    h("div", { class: "page-head" },
      h("h1", {}, "Dream matchup"),
      h("p", {}, "Put any two fighters in the cage, from current contenders to retired legends, and see who the numbers favour and how the fight would most likely play out.")),
    h("div", { class: "lab-form" },
      h("div", { class: "lab-pick" },
        h("div", { class: "field a" }, h("label", { for: "lab-a" }, "Red corner"), inA),
        h("div", { class: "vs", "aria-hidden": "true" }, "vs"),
        h("div", { class: "field b" }, h("label", { for: "lab-b" }, "Blue corner"), inB)),
      opts, presets, dl),
    result);
  inA.addEventListener("change", run);
  inB.addEventListener("change", run);
  run();
}

// ------------------------------------------------------------------ track record
async function renderRecord() {
  const root = $("#record");
  if (!state.history) {
    try { state.history = await load("history"); } catch { state.history = { events: {} }; }
  }
  const hs = state.history, s = hs.summary || { n: 0 };
  const head = h("div", { class: "page-head" }, h("h1", {}, "Track record"),
    h("p", {}, "Every pick is saved before the event starts and locked when the first fight begins. After the event it's scored against the official result, so you can see how much to trust it."));
  const parts = [head];
  if (!s.n) {
    const next = state.events.find((e) => e.fights.length);
    const t = next ? (next.firstStart || next.mainCardStart) : null;
    parts.push(h("p", { class: "msg" }, next ? `The first picks will be scored after ${next.name} on ${fmtLongDay.format(at(t))}.` : "The first picks will be scored after the next event."));
  } else {
    parts.push(h("div", { class: "stats-row" },
      h("div", { class: "stat" }, h("div", { class: "v" }, pct(s.correct / s.n)), h("div", { class: "l" }, `OctagonIQ picks correct (${s.correct} of ${s.n})`)),
      h("div", { class: "stat" }, h("div", { class: "v" }, pct(s.modelOnly / s.n)), h("div", { class: "l" }, "Stats-only model, no odds")),
      s.marketN ? h("div", { class: "stat" }, h("div", { class: "v" }, pct(s.market / s.marketN)), h("div", { class: "l" }, `Betting favourite won (${s.market} of ${s.marketN})`)) : null,
      h("div", { class: "stat" }, h("div", { class: "v" }, pct(s.method / s.n)), h("div", { class: "l" }, "Right winner and right method"))));
    const bands = Object.entries(s.byConf || {});
    if (bands.length) parts.push(h("div", { class: "prose" }, h("h2", {}, "By confidence"), h("ul", {}, ["Strong", "Solid", "Lean", "Toss-up"].filter((b) => s.byConf[b]).map((b) => h("li", {}, `${b}: ${s.byConf[b].correct} of ${s.byConf[b].n} (${pct(s.byConf[b].correct / s.byConf[b].n)})`)))));
  }
  const evs = Object.entries(hs.events || {}).filter(([, e]) => Object.values(e.fights || {}).some((f) => f.status === "graded")).sort((a, b) => b[1].start - a[1].start).slice(0, 10);
  if (evs.length) {
    const list = h("div", { class: "rec-list" });
    for (const [, e] of evs) {
      list.append(h("div", { class: "rec-ev" }, h("h3", {}, e.name),
        h("ul", {}, Object.values(e.fights).filter((f) => f.status === "graded").map((f) => {
          const ok = f.pick === f.winner;
          const pickName = f.pick === "red" ? f.red : f.blue;
          return h("li", {}, h("span", { class: ok ? "ok" : "no" }, ok ? "Hit " : "Miss "), `${f.red} vs ${f.blue}: picked ${lastName(pickName)} (${pct(Math.max(f.pRed, 1 - f.pRed))})${f.resultMethod ? `, result ${f.resultMethod}` : ""}`);
        }))));
    }
    parts.push(list);
  }
  root.replaceChildren(...parts);
}

// ------------------------------------------------------------------ how it works
function renderHow() {
  const root = $("#how");
  if (root.childElementCount) return;
  root.append(h("div", { class: "page-head" }, h("h1", {}, "How picks work"),
    h("p", {}, "Styles make fights. The model never sees a fighter's name or reputation, only their numbers, and it explains every pick in plain language.")),
  h("div", { class: "prose", html: `
    <h2>1. Play the fight out two ways</h2>
    <p>Every fight is a mix of a kickboxing match and a grappling match. The model works out both and then asks how likely each one is.</p>
    <ul>
      <li><b>On the feet:</b> each fighter's standing strike output, adjusted for the opponent's striking defence; knockdown power and share of wins by KO, measured against how often the opponent has been stopped by strikes in their whole career; and reach.</li>
      <li><b>On the mat:</b> takedowns per 15 minutes against the opponent's takedown defence, submission attempts, and how much of a fighter's work happens on the ground.</li>
      <li><b>Which fight happens:</b> the more realistic takedown threat there is, the more likely it becomes a grappling fight. That's why a wrestler like Khabib can beat a better striker: he only needs the fight to hit the mat.</li>
    </ul>
    <h2>2. Add the context</h2>
    <p>Recent form (newer fights count more), UFC experience, the quality of opposition (opponents' records going into each of the last 10 fights), age past 35, long layoffs and, in dream matchups, size if you choose it.</p>
    <h2>3. Check against the betting market</h2>
    <p>Betting lines are sharp because real money is on them. When odds exist, the final number blends 60% market with 40% model. Where the stats strongly disagree with the market you'll see an <span class="upset">Upset pick</span> tag. The breakdown shows the stats-only figure too.</p>
    <h2>Small samples</h2>
    <p>A fighter with two UFC fights can have wild per-minute numbers. Every stat is pulled toward the UFC average in proportion to how much Octagon time is behind it, so a debutant's numbers can't swing a pick on their own.</p>
    <h2>Where the data comes from</h2>
    <p>Cards, start times, photos, rankings and Octagon stats from UFC.com. Full pro records across every promotion, opponents' rankings at the time and records going in from FightMatrix, with Wikipedia's record tables for fighters FightMatrix doesn't rank yet. Historical opening and closing lines from BestFightOdds. Everything updates automatically every six hours.</p>
    <p>This is a research tool, not betting advice. MMA is chaotic, and a 70% pick still loses three times in ten.</p>` }));
}

// ------------------------------------------------------------------ boot
async function boot() {
  try {
    const [ev, fi] = await Promise.all([load("events"), load("fighters")]);
    const now = Date.now() / 1000;
    state.events = (ev.events || []).filter((e) => (e.fights.length || e.mainCardStart) && !((e.mainCardStart || e.firstStart) && (e.mainCardStart || e.firstStart) + 6 * 3600 < now));
    state.fighters = fi.fighters || {};
    if (ev.generatedAt) $("#updated").textContent = `Data updated ${fmtDay.format(new Date(ev.generatedAt))}, ${fmtTime.format(new Date(ev.generatedAt))}.`;
  } catch (e) {
    console.error(e);
    $("#cards").replaceChildren(h("p", { class: "msg" }, "The fight data is being collected for the first time. This takes about 20 minutes, so check back shortly."));
  }
  window.addEventListener("hashchange", route);
  if (!state.events.length && !location.hash.startsWith("#lab") && !location.hash.startsWith("#how")) return;
  route();
}
boot();
