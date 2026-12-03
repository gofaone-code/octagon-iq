/*
 * OctagonIQ fight model (v1)
 * ---------------------------------------------------------------
 * A transparent "styles make fights" model. It never sees a fighter's name,
 * only their numbers, and works in three layers:
 *
 *  1. Scenario model – how likely is the fight to be decided on the feet vs
 *     on the mat, and who wins each of those fights?
 *       • Feet: standing strike volume vs the opponent's defence, knockdown
 *         power vs the opponent's chin (how often they have been stopped),
 *         reach.
 *       • Mat: takedown offence vs the opponent's takedown defence,
 *         submission threat, and how much of their work they do on the ground.
 *  2. Context – recent form, UFC experience, quality of opposition, age,
 *     layoff, and (optionally) size.
 *  3. Market – if betting odds exist, blend the model with the market's
 *     vig-free probability. Markets are sharp; the blend keeps us honest.
 *
 * Every stat is shrunk toward a UFC-average prior in proportion to how much
 * Octagon time the fighter has, so a debutant's tiny sample can't dominate.
 *
 * Usable from the browser (ES module) and from Node (scripts/predict.mjs).
 */

export const MODEL_VERSION = "1.0";

const PRIOR = {
  slpm: 3.55, sapm: 3.55, strAcc: 0.45, strDef: 0.55, tdAvg: 1.3, tdAcc: 0.37,
  tdDef: 0.63, subAvg: 0.45, kdAvg: 0.25, standing: 0.78, ground: 0.12,
};
const METHOD_PRIOR = { ko: 0.33, sub: 0.2, dec: 0.47 };
const KO_LOSS_BASE = 0.12; // share of pro fights the average fighter loses by KO/TKO
const SUB_LOSS_BASE = 0.08;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(clamp(p, 1e-4, 1 - 1e-4) / (1 - clamp(p, 1e-4, 1 - 1e-4)));
const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (x) => `${Math.round(x * 100)}%`;
const last = (name) => (name || "").trim().split(/\s+/).slice(-1)[0];

export function americanToProb(o) {
  const v = typeof o === "string" ? parseFloat(o.replace("+", "")) : o;
  if (!isFinite(v) || Math.abs(v) < 100) return null;
  return v > 0 ? 100 / (v + 100) : -v / (-v + 100);
}
export function probToAmerican(p) {
  p = clamp(p, 0.01, 0.99);
  return p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p);
}

/** Effective number of UFC fights behind the stats (drives shrinkage). */
function sampleFights(f) {
  const s = f.stats || {};
  if (num(f.ufcFights) !== null) return f.ufcFights;
  if (num(s.sigLanded) && num(s.slpm) && s.slpm > 0) return s.sigLanded / s.slpm / 10;
  return 0;
}

/** Turn a raw fighter record into model-ready features. */
export function profile(f, opts = {}) {
  const s = f.stats || {};
  const n = sampleFights(f);
  const k = 2.5; // prior strength, in fights
  const sh = (v, prior) => (num(v) === null || n === 0 ? prior : (v * n + prior * k) / (n + k));

  const st = {
    slpm: sh(s.slpm, PRIOR.slpm),
    sapm: sh(s.sapm, PRIOR.sapm),
    strDef: sh(s.strDef, PRIOR.strDef),
    tdAvg: sh(s.tdAvg, PRIOR.tdAvg),
    tdDef: sh(s.tdDef, PRIOR.tdDef),
    subAvg: sh(s.subAvg, PRIOR.subAvg),
    kdAvg: sh(s.kdAvg, PRIOR.kdAvg),
    strAcc: sh(s.strAcc, PRIOR.strAcc),
    tdAcc: sh(s.tdAcc, PRIOR.tdAcc),
  };
  const pos = f.position || {};
  const tot = (pos.standing || 0) + (pos.clinch || 0) + (pos.ground || 0);
  const standShare = ((pos.standing || 0) + (pos.clinch || 0) * 0.6 + PRIOR.standing * 60) / (tot + 60);
  const groundShare = ((pos.ground || 0) + PRIOR.ground * 60) / (tot + 60);

  const career = f.career || {};
  const wb = career.winsBy || f.winsBy || {};
  const W = (wb.ko || 0) + (wb.sub || 0) + (wb.dec || 0);
  const m = {
    ko: ((wb.ko || 0) + 3 * METHOD_PRIOR.ko) / (W + 3),
    sub: ((wb.sub || 0) + 3 * METHOD_PRIOR.sub) / (W + 3),
    dec: ((wb.dec || 0) + 3 * METHOD_PRIOR.dec) / (W + 3),
  };
  const lb = career.lossesBy || null;
  const rec = f.record || {};
  const fights = num(f.totalFights) ?? ((rec.w || 0) + (rec.l || 0) + (rec.d || 0));
  const koLossRate = lb ? ((lb.ko || 0) + 1.2) / (fights + 10) : KO_LOSS_BASE;
  const subLossRate = lb ? ((lb.sub || 0) + 0.8) / (fights + 10) : SUB_LOSS_BASE;

  const formW = [1, 0.8, 0.6, 0.45, 0.35];
  let form = 0, fw = 0;
  (f.form || []).slice(0, 5).forEach((r, i) => {
    fw += formW[i];
    form += formW[i] * (r === "W" ? 1 : r === "L" ? -1 : 0);
  });
  form = fw ? form / fw : 0;

  let layoffDays = null;
  if (f.lastFight) layoffDays = (Date.now() - Date.parse(f.lastFight)) / 864e5;

  const raw = { tdAvg: num(s.tdAvg) ?? st.tdAvg, tdDef: num(s.tdDef) ?? st.tdDef, kdAvg: num(s.kdAvg) ?? st.kdAvg, subAvg: num(s.subAvg) ?? st.subAvg, slpm: num(s.slpm) ?? st.slpm };
  return {
    name: f.name, short: last(f.name), n, st, disp: raw, standShare, groundShare, m, W,
    koLossRate, subLossRate, hasLosses: !!lb, losses: lb, fights,
    reach: num(f.reach), height: num(f.height), age: num(f.age),
    lbs: num(f.divisionLbs) ?? num(f.weight),
    ufcFights: num(f.ufcFights) ?? Math.round(n),
    form, formRaw: f.form || [], streak: f.streak || null,
    oppQuality: num(f.oppQuality), layoffDays,
    avgFightTime: num(s.avgFightTime), firstRoundFinishes: num(f.firstRoundFinishes),
    raw: f,
  };
}

function standingEdge(A, B) {
  const aOut = A.st.slpm * A.standShare * Math.pow((1 - B.st.strDef) / (1 - PRIOR.strDef), 0.7);
  const bOut = B.st.slpm * B.standShare * Math.pow((1 - A.st.strDef) / (1 - PRIOR.strDef), 0.7);
  const threat = (X, Y) => {
    const kd = clamp(X.st.kdAvg / PRIOR.kdAvg, 0.15, 4);
    const ko = clamp(X.m.ko / METHOD_PRIOR.ko, 0.2, 3);
    const chin = clamp(Y.koLossRate / KO_LOSS_BASE, 0.3, 3);
    return Math.pow(kd, 0.45) * Math.pow(ko, 0.5) * Math.pow(chin, 0.4);
  };
  const aThreat = threat(A, B), bThreat = threat(B, A);
  const reach = A.reach && B.reach ? clamp(A.reach - B.reach, -10, 10) : 0;
  const parts = {
    volume: 0.42 * (aOut - bOut),
    power: 0.55 * Math.log(aThreat / bThreat),
    reach: 0.03 * reach,
  };
  const edge = parts.volume + parts.power + parts.reach;
  return { edge, parts, aOut, bOut, aThreat, bThreat, reach };
}

function matEdge(A, B) {
  const aTd = A.st.tdAvg * ((1 - B.st.tdDef) / (1 - PRIOR.tdDef));
  const bTd = B.st.tdAvg * ((1 - A.st.tdDef) / (1 - PRIOR.tdDef));
  const parts = {
    takedowns: 0.9 * Math.log((aTd + 0.3) / (bTd + 0.3)),
    submissions: 0.5 * (A.st.subAvg - B.st.subAvg),
    control: 2.0 * (A.groundShare - B.groundShare),
  };
  const edge = parts.takedowns + parts.submissions + parts.control;
  const pMat = clamp((aTd + bTd) / (aTd + bTd + 2.2), 0.05, 0.85);
  return { edge, parts, aTd, bTd, pMat };
}

function contextEdge(A, B, opts) {
  const parts = {};
  if (A.formRaw.length && B.formRaw.length) parts.form = 0.3 * (A.form - B.form);
  parts.experience = 0.12 * (Math.log1p(A.ufcFights) - Math.log1p(B.ufcFights));
  if (A.oppQuality !== null && B.oppQuality !== null) parts.opposition = 1.6 * (A.oppQuality - B.oppQuality);
  if (!opts.prime) {
    const agePen = (x) => (x ? -0.07 * Math.max(0, x - 34) : 0);
    parts.age = agePen(A.age) - agePen(B.age);
    const lay = (d) => (d === null ? 0 : d > 900 ? -0.35 : d > 540 ? -0.2 : 0);
    parts.layoff = lay(A.layoffDays) - lay(B.layoffDays);
  }
  if (opts.sizeMatters && A.lbs && B.lbs) parts.size = clamp(0.03 * (A.lbs - B.lbs), -2.5, 2.5);
  const edge = Object.values(parts).reduce((a, b) => a + b, 0);
  return { edge, parts };
}

function methods(A, B, pA, pMat, rounds) {
  const one = (X, Y, p) => {
    const koV = clamp(Y.koLossRate / KO_LOSS_BASE, 0.3, 2.5);
    const subV = clamp(Y.subLossRate / SUB_LOSS_BASE, 0.3, 2.5);
    const len = rounds === 5 ? 1.15 : 1;
    const w = {
      ko: X.m.ko * koV * (1.15 - 0.6 * pMat) * len,
      sub: X.m.sub * subV * (0.45 + 1.3 * pMat) * len,
      dec: X.m.dec * (1.25 - 0.35 * (koV + subV) / 2),
    };
    const t = w.ko + w.sub + w.dec;
    return { ko: (p * w.ko) / t, sub: (p * w.sub) / t, dec: (p * w.dec) / t };
  };
  return { a: one(A, B, pA), b: one(B, A, 1 - pA) };
}

function roundGuess(X, rounds) {
  const t = X.avgFightTime;
  if (t) return clamp(Math.ceil((t * 0.55) / 300), 1, rounds);
  return rounds === 5 ? 3 : 2;
}

/**
 * Predict A vs B.
 * opts: { rounds: 3|5, market: P(A) from odds or null, sizeMatters: bool, prime: bool, marketWeight }
 */
export function predict(rawA, rawB, opts = {}) {
  const rounds = opts.rounds || 3;
  const A = profile(rawA, opts), B = profile(rawB, opts);
  const S = standingEdge(A, B);
  const M = matEdge(A, B);
  const C = contextEdge(A, B, opts);

  const pStand = sigmoid(S.edge);
  const pMatWin = sigmoid(M.edge);
  const pCore = (1 - M.pMat) * pStand + M.pMat * pMatWin;
  const pModel = sigmoid(logit(pCore) + C.edge);

  const market = num(opts.market);
  const mw = opts.marketWeight ?? 0.6;
  const pFinal = market !== null ? sigmoid(mw * logit(market) + (1 - mw) * logit(pModel)) : pModel;

  const meth = methods(A, B, pFinal, M.pMat, rounds);
  const outcomes = [
    { side: "a", method: "KO/TKO", p: meth.a.ko }, { side: "a", method: "Submission", p: meth.a.sub },
    { side: "a", method: "Decision", p: meth.a.dec }, { side: "b", method: "KO/TKO", p: meth.b.ko },
    { side: "b", method: "Submission", p: meth.b.sub }, { side: "b", method: "Decision", p: meth.b.dec },
  ].sort((x, y) => y.p - x.p);
  const winner = pFinal >= 0.5 ? "a" : "b";
  const W = winner === "a" ? A : B;
  const wm = winner === "a" ? meth.a : meth.b;
  const wp = Math.max(pFinal, 1 - pFinal);
  const best = Object.entries(wm).sort((x, y) => y[1] - x[1])[0];
  const methodName = { ko: "KO/TKO", sub: "Submission", dec: "Decision" }[best[0]];
  const pFinish = meth.a.ko + meth.a.sub + meth.b.ko + meth.b.sub;
  const edgeSize = Math.abs(pFinal - 0.5);
  const confidence = edgeSize < 0.05 ? "Toss-up" : edgeSize < 0.12 ? "Lean" : edgeSize < 0.22 ? "Solid" : "Strong";

  const result = {
    version: MODEL_VERSION,
    pA: pFinal, pModel, pMarket: market, pCore,
    winner, winnerName: W.name, confidence,
    method: methodName, methodShare: best[1] / wp,
    round: best[0] === "dec" ? null : roundGuess(W, rounds),
    pFinish, pDecision: 1 - pFinish,
    scenarios: { pMat: M.pMat, pStandA: pStand, pMatA: pMatWin },
    methods: meth, outcomes,
    numbers: {
      aStrikes: S.aOut, bStrikes: S.bOut, aTd: M.aTd, bTd: M.bTd,
      aThreat: S.aThreat, bThreat: S.bThreat, reach: S.reach,
    },
    factors: factorList(A, B, S, M, C, market, pModel, mw),
  };
  result.keys = narrative(A, B, S, M, C, result, opts);
  result.upset = market !== null && (market - 0.5) * (pModel - 0.5) < 0 && Math.abs(pModel - market) > 0.1;
  return result;
}

function factorList(A, B, S, M, C, market, pModel, mw) {
  // Contributions in log-odds toward A. Scenario terms are weighted by how
  // likely that scenario is, so they're comparable with the context terms.
  const fs = [
    { key: "striking", label: "Striking volume", v: S.parts.volume * (1 - M.pMat) },
    { key: "power", label: "Power vs chin", v: S.parts.power * (1 - M.pMat) },
    { key: "reach", label: "Reach", v: S.parts.reach * (1 - M.pMat) },
    { key: "wrestling", label: "Takedowns", v: M.parts.takedowns * M.pMat },
    { key: "subs", label: "Submission threat", v: M.parts.submissions * M.pMat },
    { key: "control", label: "Ground game", v: M.parts.control * M.pMat },
  ];
  const ctxLabels = { form: "Recent form", experience: "UFC experience", opposition: "Strength of schedule", age: "Age", layoff: "Ring rust", size: "Size" };
  for (const [k, v] of Object.entries(C.parts)) fs.push({ key: k, label: ctxLabels[k] || k, v });
  if (market !== null) fs.push({ key: "market", label: "Betting market", v: mw * (logit(market) - logit(pModel)) });
  return fs.filter((f) => Math.abs(f.v) > 0.005).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
}

function narrative(A, B, S, M, C, R, opts) {
  const keys = [];
  const add = (side, weight, text) => keys.push({ side, weight: Math.abs(weight), text });
  const nm = (side) => (side === "a" ? A.short : B.short);

  // Feet
  if (Math.abs(S.aOut - S.bOut) > 0.4) {
    const side = S.aOut > S.bOut ? "a" : "b";
    const hi = Math.max(S.aOut, S.bOut), lo = Math.min(S.aOut, S.bOut);
    add(side, S.parts.volume * (1 - M.pMat) + 0.2, `On the feet ${nm(side)} should out-land ${nm(side === "a" ? "b" : "a")}: about ${r1(hi)} vs ${r1(lo)} significant strikes a minute after adjusting for each other's defence.`);
  }
  // Power / chin
  const koSide = S.aThreat > S.bThreat ? "a" : "b";
  const X = koSide === "a" ? A : B, Y = koSide === "a" ? B : A;
  if (Math.abs(Math.log(S.aThreat / S.bThreat)) > 0.25) {
    let t = `${X.short} carries the bigger knockout threat (${r1(X.disp.kdAvg)} knockdowns per 15 min, ${pct(X.m.ko)} of wins by KO/TKO)`;
    if (Y.hasLosses) {
      const k = (Y.losses.ko || 0);
      t += k === 0 ? `, but ${Y.short} has never been stopped by strikes in ${Y.fights} pro fights.` : `, and ${Y.short} has been stopped by strikes ${k} time${k > 1 ? "s" : ""}.`;
    } else t += ".";
    add(koSide, S.parts.power * (1 - M.pMat) + 0.15, t);
  }
  // Mat
  const tdSide = M.aTd > M.bTd ? "a" : "b";
  const T = tdSide === "a" ? A : B, U = tdSide === "a" ? B : A;
  const tdN = Math.max(M.aTd, M.bTd);
  if (tdN > 0.9) {
    add(tdSide, M.parts.takedowns * M.pMat + 0.2, `${T.short} averages ${r1(T.disp.tdAvg)} takedowns per 15 min. Against ${U.short}'s ${pct(U.disp.tdDef)} takedown defence, expect about ${r1(tdN)} per 15 min. If this hits the mat, ${T.short} wins it ${pct(tdSide === "a" ? R.scenarios.pMatA : 1 - R.scenarios.pMatA)} of the time.`);
  }
  if (M.pMat < 0.25) add(R.scenarios.pStandA >= 0.5 ? "a" : "b", 0.25, `Little wrestling threat on either side (${pct(M.pMat)} chance it becomes a grappling fight), so expect a kickboxing match, which favours ${R.scenarios.pStandA >= 0.5 ? A.short : B.short} (${pct(Math.max(R.scenarios.pStandA, 1 - R.scenarios.pStandA))}).`);
  else if (M.pMat > 0.45) {
    const standFav = R.scenarios.pStandA >= 0.5 ? "a" : "b";
    const matFav = R.scenarios.pMatA >= 0.5 ? "a" : "b";
    if (standFav !== matFav) add(matFav, 0.6, `Classic striker-vs-grappler clash: ${nm(standFav)} wins ${pct(Math.max(R.scenarios.pStandA, 1 - R.scenarios.pStandA))} of the stand-up exchanges, ${nm(matFav)} wins ${pct(Math.max(R.scenarios.pMatA, 1 - R.scenarios.pMatA))} of the grappling exchanges, and there's a ${pct(M.pMat)} chance the fight goes to the mat.`);
  }
  if (Math.abs(M.parts.submissions) > 0.25) {
    const side = M.parts.submissions > 0 ? "a" : "b";
    const Z = side === "a" ? A : B;
    add(side, M.parts.submissions * M.pMat + 0.1, `${Z.short} is the submission threat (${r1(Z.disp.subAvg)} attempts per 15 min, ${pct(Z.m.sub)} of wins by tap).`);
  }
  // Reach
  if (Math.abs(S.reach) >= 4) {
    const side = S.reach > 0 ? "a" : "b";
    add(side, S.parts.reach + 0.05, `${nm(side)} has a ${Math.abs(S.reach)}-inch reach advantage.`);
  }
  // Form
  const fA = A.formRaw.filter((r) => r === "W").length, fB = B.formRaw.filter((r) => r === "W").length;
  if (C.parts.form !== undefined && Math.abs(C.parts.form) > 0.12) {
    const side = C.parts.form > 0 ? "a" : "b";
    const Z = side === "a" ? A : B, zW = side === "a" ? fA : fB;
    const st = Z.streak && Z.streak.type === "W" && Z.streak.n >= 3 ? ` and is on a ${Z.streak.n}-fight win streak` : "";
    add(side, C.parts.form, `${Z.short} has won ${zW} of the last ${Z.formRaw.length}${st}.`);
  }
  if (C.parts.opposition && Math.abs(C.parts.opposition) > 0.08) {
    const side = C.parts.opposition > 0 ? "a" : "b";
    const Z = side === "a" ? A : B, Q = side === "a" ? B : A;
    add(side, C.parts.opposition, `${Z.short} has faced tougher opposition: opponents had a ${pct(Z.oppQuality)} win rate going in, vs ${pct(Q.oppQuality)} for ${Q.short}'s.`);
  }
  if (C.parts.experience && Math.abs(C.parts.experience) > 0.12) {
    const side = C.parts.experience > 0 ? "a" : "b";
    const Z = side === "a" ? A : B, Q = side === "a" ? B : A;
    add(side, C.parts.experience, `Octagon experience: ${Z.short} has ${Z.ufcFights} UFC fights to ${Q.short}'s ${Q.ufcFights}.`);
  }
  if (C.parts.age && Math.abs(C.parts.age) > 0.1) {
    const old = C.parts.age > 0 ? B : A;
    add(C.parts.age > 0 ? "a" : "b", C.parts.age, `Age is a factor: ${old.short} is ${old.age}, and fighters' results tend to drop off after about 35.`);
  }
  if (C.parts.layoff && Math.abs(C.parts.layoff) > 0.1) {
    const rusty = C.parts.layoff > 0 ? B : A;
    add(C.parts.layoff > 0 ? "a" : "b", C.parts.layoff, `${rusty.short} hasn't fought in ${Math.round(rusty.layoffDays / 30)} months, so ring rust is possible.`);
  }
  if (C.parts.size && Math.abs(C.parts.size) > 0.2) {
    const big = C.parts.size > 0 ? A : B, small = C.parts.size > 0 ? B : A;
    add(C.parts.size > 0 ? "a" : "b", C.parts.size, `Size matters here: ${big.short} normally competes at ${big.lbs} lb, ${small.short} at ${small.lbs} lb.`);
  }
  if (R.pMarket !== null && Math.abs(R.pModel - R.pMarket) > 0.08) {
    const side = R.pModel > R.pMarket ? "a" : "b";
    const p = side === "a" ? R.pModel : 1 - R.pModel, q = side === "a" ? R.pMarket : 1 - R.pMarket;
    add(side, 0.5, `The stats like ${nm(side)} more than the betting market does: ${pct(p)} vs ${pct(q)} implied by the odds.`);
  }
  return keys.sort((x, y) => y.weight - x.weight).slice(0, 6);
}
