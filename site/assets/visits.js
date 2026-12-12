/*
 * Visit counter + stats panel (shared by GoalLine and OctagonIQ).
 *
 * No cookies and no personal data: each page load bumps anonymous daily numbers on
 * abacus.jasoncameron.dev (a free counting service that needs no sign-up):
 *   v-YYYYMMDD  page views
 *   u-YYYYMMDD  visitors (different browsers that day)
 *   n-YYYYMMDD  new visitors (browsers we haven't seen before)
 * A scheduled GitHub Action copies the numbers into data/visits.json so the history is kept.
 * Open the stats by adding ?stats to the site's address.
 *
 * <script defer src="assets/visits.js" data-ns="goalline-gofaone" data-name="GoalLine"></script>
 */
(function () {
  "use strict";
  var tag = document.currentScript;
  if (!tag || !tag.dataset.ns) return;
  var NS = tag.dataset.ns;
  var NAME = tag.dataset.name || document.title;
  var ARCHIVE = tag.dataset.archive || "data/visits.json";
  var BASE = "https://abacus.jasoncameron.dev";
  var OPT = "visits-nocount:" + NS;
  var params = new URLSearchParams(location.search);
  var isStats = params.has("stats");

  function utcDay(d) { return (d || new Date()).toISOString().slice(0, 10).replace(/-/g, ""); }
  function shift(day, n) { var d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8))); d.setUTCDate(d.getUTCDate() + n); return utcDay(d); }
  function sget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function hit(k) { try { fetch(BASE + "/hit/" + NS + "/" + k, { keepalive: true }).catch(function () {}); } catch (e) { /* offline */ } }

  // ---------------------------------------------------------------- counting
  function count() {
    if (isStats || sget(OPT) === "1") return;
    if (/bot|crawl|spider|slurp|headless|lighthouse|preview/i.test(navigator.userAgent || "")) return;
    var day = utcDay();
    hit("v-" + day);
    if (sget("visits-day:" + NS) !== day && sset("visits-day:" + NS, day)) hit("u-" + day);
    if (!sget("visits-seen:" + NS) && sset("visits-seen:" + NS, day)) hit("n-" + day);
  }

  // ---------------------------------------------------------------- stats panel (?stats)
  function getCount(k) {
    return fetch(BASE + "/get/" + NS + "/" + k).then(function (r) {
      if (r.status === 404) return 0;
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json().then(function (j) { return +j.value || 0; });
    });
  }
  function el(tagName, attrs, kids) {
    var e = document.createElement(tagName);
    for (var k in attrs || {}) { if (k === "text") e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  var CSS = [
    ":host{all:initial}",
    ".wrap{position:fixed;inset:0;z-index:2147483000;background:rgba(10,18,24,.55);display:flex;justify-content:center;align-items:flex-start;overflow:auto;padding:24px 12px;font:15px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#13222b}",
    ".card{background:#fff;border-radius:14px;max-width:760px;width:100%;padding:20px 22px 18px;box-shadow:0 12px 40px rgba(0,0,0,.25)}",
    ".top{display:flex;align-items:center;gap:12px}",
    "h1{font-size:22px;margin:0;flex:1;letter-spacing:-.01em}",
    "button.x{border:1px solid #d5dbd8;background:#fff;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer}",
    ".sub{color:#5b6970;margin:4px 0 14px;font-size:13.5px}",
    ".tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:8px}",
    ".tile{border:1px solid #e1e6e3;border-radius:10px;padding:10px 12px}",
    ".tile .k{font-size:12.5px;color:#5b6970}",
    ".tile .v{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.15}",
    ".tile .s{font-size:12px;color:#33444c}",
    "h2{font-size:15px;margin:18px 0 6px}",
    "svg{width:100%;height:auto;display:block}",
    ".tip{font-size:12.5px;color:#33444c;min-height:18px;margin-top:4px}",
    "table{border-collapse:collapse;width:100%;font-size:13px;margin-top:6px}",
    "th,td{padding:4px 6px;border-bottom:1px solid #eef1ef;text-align:right;font-variant-numeric:tabular-nums}",
    "th:first-child,td:first-child{text-align:left}",
    "th{color:#5b6970;font-weight:600}",
    "label{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:14px}",
    ".note{font-size:12.5px;color:#5b6970;margin-top:10px}",
    ".err{color:#b23a30}",
    "details{margin-top:8px}",
  ].join("\n");

  function panel() {
    var host = el("div", { id: "visits-panel" });
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    root.appendChild(el("style", { text: CSS }));
    var close = el("button", { class: "x", type: "button", text: "Close" });
    var status = el("p", { class: "sub", text: "Loading the numbers…" });
    var body = el("div");
    var card = el("div", { class: "card", role: "dialog", "aria-label": NAME + " visitors" }, [
      el("div", { class: "top" }, [el("h1", { text: NAME + " visitors" }), close]), status, body]);
    var wrap = el("div", { class: "wrap" }, [card]);
    root.appendChild(wrap);
    document.body.appendChild(host);
    function shut() {
      host.remove();
      params.delete("stats");
      var q = params.toString();
      history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash);
    }
    close.addEventListener("click", shut);
    wrap.addEventListener("click", function (e) { if (e.target === wrap) shut(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") shut(); });

    var today = utcDay(), yday = shift(today, -1);
    var archive = fetch(ARCHIVE + "?t=" + Date.now(), { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : { days: {} }; }).catch(function () { return { days: {} }; });
    var live = Promise.all([today, yday].map(function (d) {
      return Promise.all(["v", "u", "n"].map(function (k) { return getCount(k + "-" + d).catch(function () { return null; }); }))
        .then(function (a) { return { day: d, v: a[0], u: a[1], n: a[2] }; });
    }));
    Promise.all([archive, live]).then(function (res) {
      var days = (res[0] && res[0].days) || {};
      var liveOk = false;
      res[1].forEach(function (x) {
        if (x.v == null && x.u == null) return;
        liveOk = true;
        var o = days[x.day] || { v: 0, u: 0, n: 0 };
        days[x.day] = { v: Math.max(o.v || 0, x.v || 0), u: Math.max(o.u || 0, x.u || 0), n: Math.max(o.n || 0, x.n || 0) };
      });
      draw(days, res[0] && res[0].since, liveOk);
    });

    function sum(from, to, days) {
      var t = { v: 0, u: 0, n: 0 };
      for (var d in days) if (d >= from && d <= to) { t.v += days[d].v || 0; t.u += days[d].u || 0; t.n += days[d].n || 0; }
      return t;
    }
    function tile(k, t) {
      return el("div", { class: "tile" }, [el("div", { class: "k", text: k }), el("div", { class: "v", text: String(t.u) }),
        el("div", { class: "s", text: t.v + " page views, " + t.n + " new" })]);
    }
    function draw(days, since, liveOk) {
      var keys = Object.keys(days).sort();
      var first = since || keys[0] || today;
      status.textContent = "Visitors are different browsers per day; page views count every time the site is opened. Dates are UTC (2 hours behind South Africa)." +
        (liveOk ? "" : " Today's live numbers couldn't load, so this shows the last saved copy.");
      body.textContent = "";
      body.appendChild(el("div", { class: "tiles" }, [
        tile("Today", sum(today, today, days)), tile("Yesterday", sum(yday, yday, days)),
        tile("Last 7 days", sum(shift(today, -6), today, days)), tile("Last 30 days", sum(shift(today, -29), today, days)),
        tile("All time", sum("00000000", "99999999", days))]));
      // bar chart: visitors per day, last 30 days
      var W = 700, H = 170, P = 26, n = 30, bw = (W - P) / n;
      var series = [];
      for (var i = n - 1; i >= 0; i--) { var d = shift(today, -i); series.push({ d: d, x: days[d] || { v: 0, u: 0, n: 0 } }); }
      var max = Math.max(4, Math.max.apply(null, series.map(function (s) { return s.x.u || 0; })));
      var svgNS = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 " + W + " " + (H + 22));
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", "Visitors per day for the last 30 days");
      var tip = el("div", { class: "tip", text: "Hover or tap a bar." });
      [0, 0.5, 1].forEach(function (f) {
        var y = H - f * (H - 10);
        var ln = document.createElementNS(svgNS, "line");
        ln.setAttribute("x1", P); ln.setAttribute("x2", W); ln.setAttribute("y1", y); ln.setAttribute("y2", y); ln.setAttribute("stroke", "#e6eae7");
        svg.appendChild(ln);
        var tx = document.createElementNS(svgNS, "text");
        tx.setAttribute("x", P - 6); tx.setAttribute("y", y + 4); tx.setAttribute("text-anchor", "end"); tx.setAttribute("font-size", "11"); tx.setAttribute("fill", "#5b6970");
        tx.textContent = String(Math.round(f * max)); svg.appendChild(tx);
      });
      series.forEach(function (s, i) {
        var h = ((s.x.u || 0) / max) * (H - 10);
        var r = document.createElementNS(svgNS, "rect");
        r.setAttribute("x", (P + i * bw + 2).toFixed(1)); r.setAttribute("y", (H - h).toFixed(1));
        r.setAttribute("width", Math.max(2, bw - 4).toFixed(1)); r.setAttribute("height", Math.max(h, s.x.u ? 2 : 0).toFixed(1));
        r.setAttribute("rx", "3"); r.setAttribute("fill", s.d === today ? "#7f9bc4" : "#2559a6");
        var label = s.d.slice(6, 8) + "/" + s.d.slice(4, 6) + ": " + (s.x.u || 0) + " visitors, " + (s.x.v || 0) + " page views";
        var t = document.createElementNS(svgNS, "title"); t.textContent = label; r.appendChild(t);
        var hb = document.createElementNS(svgNS, "rect");  // bigger invisible hit area
        hb.setAttribute("x", (P + i * bw).toFixed(1)); hb.setAttribute("y", 0); hb.setAttribute("width", bw.toFixed(1)); hb.setAttribute("height", H);
        hb.setAttribute("fill", "transparent");
        ["mouseenter", "click", "focus"].forEach(function (ev) { hb.addEventListener(ev, function () { tip.textContent = label; }); });
        svg.appendChild(r); svg.appendChild(hb);
        if (i === 0 || i === n - 1 || i === 14) {
          var tx = document.createElementNS(svgNS, "text");
          tx.setAttribute("x", (P + i * bw + bw / 2).toFixed(1)); tx.setAttribute("y", H + 16); tx.setAttribute("text-anchor", i === n - 1 ? "end" : i === 0 ? "start" : "middle"); tx.setAttribute("font-size", "11"); tx.setAttribute("fill", "#5b6970");
          if (i === n - 1) tx.setAttribute("x", W); if (i === 0) tx.setAttribute("x", P);
          tx.textContent = i === n - 1 ? "Today" : s.d.slice(6, 8) + "/" + s.d.slice(4, 6); svg.appendChild(tx);
        }
      });
      body.appendChild(el("h2", { text: "Visitors per day (last 30 days)" }));
      body.appendChild(svg);
      body.appendChild(tip);
      // table of recent days
      var rows = keys.slice(-14).reverse().map(function (d) {
        return el("tr", {}, [el("td", { text: d.slice(6, 8) + "/" + d.slice(4, 6) + "/" + d.slice(0, 4) }), el("td", { text: String(days[d].u || 0) }), el("td", { text: String(days[d].v || 0) }), el("td", { text: String(days[d].n || 0) })]);
      });
      if (rows.length) {
        body.appendChild(el("details", {}, [el("summary", { text: "Day by day" }),
          el("table", {}, [el("thead", {}, [el("tr", {}, [el("th", { text: "Date (UTC)" }), el("th", { text: "Visitors" }), el("th", { text: "Page views" }), el("th", { text: "New" })])]), el("tbody", {}, rows)])]));
      }
      var box = el("input", { type: "checkbox" });
      box.checked = sget(OPT) === "1";
      box.addEventListener("change", function () { sset(OPT, box.checked ? "1" : "0"); });
      body.appendChild(el("label", {}, [box, "Don't count my own visits on this browser"]));
      body.appendChild(el("p", { class: "note", text: "Counting started " + first.slice(6, 8) + "/" + first.slice(4, 6) + "/" + first.slice(0, 4) +
        ". Ad blockers can hide some visits, and one person on a phone and a laptop counts as two visitors. The numbers are anonymous and are kept at abacus.jasoncameron.dev, with a daily copy on the site's data branch; nothing links to this page, but anyone who knows the address could see it." }));
    }
  }

  count();
  if (isStats) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", panel);
    else panel();
  }
})();
