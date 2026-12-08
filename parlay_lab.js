#!/usr/bin/env node
/* Parlay Lab: builds four 4-leg mock parlays a day from the board's own Edge Finder model,
   grades them when games finish, and learns from every graded leg.
   Usage: node parlay_lab.js            daily run (lock today's card, grade finished days)
          node parlay_lab.js --replay   rebuild the backtest from all past days (only data known before each game)
   Output: parlays.json (read by the board). Kept small: no per-candidate data is shipped to users. */
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = __dirname, OUT = path.join(ROOT, "parlays.json"), LEGS = path.join(ROOT, "archive", "parlay_legs.json");
const load = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f + ".json"), "utf8")); } catch (e) { return {}; } };

/* ---- reuse the board's model exactly as users see it (index.html, Prop Edge Finder block) ---- */
function loadModel(){
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const a = html.indexOf("/* ---------- Prop Edge Finder");
  const s = html.indexOf("const norm =", a), e = html.indexOf("function build(){", s);
  if (a < 0 || s < 0 || e < 0) throw new Error("Edge Finder code not found in index.html");
  const code = html.slice(s, e) + "\nreturn {D, prep, evaluate, rowsOf, MODEL, dec, imp, norm, EV_MIN};";
  return new Function("fetch", "document", code)(null, null);
}
const M = loadModel(), D = M.D;
const FILES = ["props","games","h2h","dvp","injuries","slate","nfl_teams","nfl_dvp","nfl_slate","status"];
for (const f of FILES) D[f] = load(f);
// fold the monthly archives back in so past days can be replayed and graded
for (const f of fs.readdirSync(path.join(ROOT, "archive"))){
  const m = f.match(/^(props|dvp|injuries|market|nfl_slate|nfl_dvp)-(nfl-)?(\d{4}(-\d\d)?)\.json$/); if (!m) continue;
  const key = m[1] === "market" ? null : m[1]; if (!key) continue;
  D[key] = Object.assign({}, load("archive/" + f.slice(0, -5)), D[key]);
}
if (Object.keys(D.injuries).length === 0) D.injuries = {};
const NFL_TEAMS_FULL = D.nfl_teams;

/* ---- settings ---- */
const STAKE = 10;            // mock $10 per parlay
const SGP_HAIRCUT = 0.8;     // books pay same-game parlays less than the straight product; we pay ourselves 80% of it
const MIN_P = 0.5, MAX_JUICE = -300;
const LOCK_MIN = 100;        // lock the card this many minutes before the first game still to start (after most injury news)
const ET = d => new Date(d).toLocaleDateString("en-CA", {timeZone: "America/New_York"});
const etHour = d => +new Date(d).toLocaleString("en-US", {timeZone: "America/New_York", hour: "numeric", hourCycle: "h23"});
const statGroup = k => /^(pts|pr|pa|pra)$/.test(k) ? "points" : /^(reb|ast|tp)$/.test(k) ? k : /^(pyd|cmp|ptd)$/.test(k) ? "passing" : /^(ryd|car)$/.test(k) ? "rushing" : "receiving";

/* ---- learning: how each kind of leg has really cashed vs what the model said ---- */
function learn(legLog){
  const g = {};
  for (const l of legLog){ if (l.r !== 1 && l.r !== 0) continue;
    for (const k of [l.lg + "|" + l.sd, l.lg + "|" + l.sd + "|" + l.g]){ const x = g[k] ||= {n:0, hit:0, p:0}; x.n++; x.hit += l.r; x.p += l.p; } }
  const adj = {};
  for (const [k, x] of Object.entries(g)){ const gap = (x.hit - x.p) / x.n; adj[k] = {n: x.n, hit: x.hit / x.n, p: x.p / x.n, a: gap * x.n / (x.n + (k.startsWith("nfl") ? 60 : 150))}; }
  return adj;
}
const adjP = (adj, lg, sd, grp, p) => {
  const a = (adj[lg + "|" + sd + "|" + grp] || adj[lg + "|" + sd] || {a: 0}).a;
  const cap = lg === "nfl" ? 0.1 : 0.08; return Math.min(0.95, Math.max(0.05, p + Math.max(-cap, Math.min(cap, a))));
};

/* ---- candidates for one day ---- */
function candidates(ids, slateOf, adj){
  const out = [];
  for (const id of ids){
    const doc = D.props[id], g = slateOf(id); if (!doc || !g) continue;
    for (const row of M.rowsOf(doc)){
      let r; try { r = M.evaluate(doc.lg, id, g, row); } catch (e) { continue; }
      if (!r || r.skip || r.noBook || r.price == null || r.price < MAX_JUICE) continue;
      const pa = adjP(adj, doc.lg, r.side, statGroup(r.key), r.pSide);
      out.push({id, lg: doc.lg, t: r.team, n: r.name, k: r.key, l: r.line, sd: r.side, o: r.price, bk: r.bestBk || r.src,
        p: +r.pSide.toFixed(4), pa: +pa.toFixed(4), ev: +(pa * M.dec(r.price) - 1).toFixed(4), pm: +r.pmSide.toFixed(4), gp: r.n, lbl: r.label, opp: r.opp});
    }
  }
  return out;
}

/* ---- the four parlays ----
   The Same-game parlay's game is kept out of the other three, so one game can't sink the whole card.
   Tested Nov 28 on every past day: also forcing each player or game onto the card only once or twice made the picks
   worse (legs hit 61-62% vs 69%), because it pushes out the model's best legs. So the best legs may repeat across parlays. */
const pkey = c => c.id + "|" + M.norm(c.n);
function build(cands){
  const ok = cands.filter(c => c.pa >= MIN_P);
  const out = {};
  let sgpId = null;
  const mk = (name, why, legs, sgp) => {
    const price = legs.reduce((s, l) => s * M.dec(l.o), 1) * (sgp ? SGP_HAIRCUT : 1), p = legs.reduce((s, l) => s * l.pa, 1);
    out[name] = {name, why, sgp: !!sgp, legs: legs.map(l => ({id:l.id, lg:l.lg, t:l.t, n:l.n, k:l.k, lbl:l.lbl, l:l.l, sd:l.sd, o:l.o, bk:l.bk, p:l.pa, opp:l.opp})),
      dec: +price.toFixed(2), p: +p.toFixed(4), ev: +(p * price - 1).toFixed(3)}; };
  // pick n legs, one per game, staying out of the Same-game parlay's game unless the slate is too thin
  const pick = (list, n) => {
    for (const lvl of [0, 1]){
      const legs = [], games = new Set();
      for (const c of list){ if (legs.length === n) break;
        if (games.has(c.id)) continue;
        if (lvl < 1 && c.id === sgpId) continue;
        if (legs.some(x => pkey(x) === pkey(c))) continue;
        legs.push(c); games.add(c.id); }
      if (legs.length === n) return legs;
    }
    return null;
  };
  // 1. Same game: the game whose 4 best legs (different players) multiply to the highest chance
  let best = null;
  for (const id of new Set(ok.map(c => c.id))){
    const legs = [], seen = new Set();
    const rbOver = c => c.lg === "nfl" && (c.k === "ryd" || c.k === "car") && c.sd === "OVER";
    for (const c of ok.filter(c => c.id === id).sort((a, b) => b.pa - a.pa)){ if (legs.length === 4) break; if (seen.has(pkey(c))) continue;
      if (rbOver(c) && legs.some(x => rbOver(x) && x.t === c.t)) continue;   // never two rushing Overs from one backfield
      seen.add(pkey(c)); legs.push(c); }
    if (legs.length < 4) continue;
    const p = legs.reduce((s, l) => s * l.pa, 1); if (!best || p > best.p) best = {legs, p, id};
  }
  if (best){ sgpId = best.id; mk("Same game", "Long shot: 4 players from the one game the model likes most. Legs in one game move together, and books pay same-game parlays less (we cut the payout 20%)", best.legs, true); }
  // 2. Steady: the most likely legs that are at least break-even at their price, one per game
  const st = pick(ok.filter(c => c.ev >= 0).sort((a, b) => b.pa - a.pa), 4);
  if (st) mk("Steady", "The 4 most likely legs that are still fairly priced (break-even or better), one per game", st);
  // 3. Sharp: every leg 57%+ AND priced in our favor
  let sh = pick(ok.filter(c => c.pa >= 0.57 && c.ev > 0).sort((a, b) => b.pa - a.pa), 4), shWhy = "Every leg 57%+ and priced in our favor, one per game";
  if (!sh){ sh = pick(ok.filter(c => c.pa >= 0.54 && c.ev > 0).sort((a, b) => b.ev - a.ev), 4); shWhy = "Thin slate: fewer 57% legs today, so every leg 54%+ and priced in our favor"; }
  // never the same 4 legs as Steady: swap in the next-best leg instead
  const same = (a, b) => a && b && a.length === b.length && a.every(x => b.some(y => pkey(y) === pkey(x) && y.k === x.k && y.sd === x.sd));
  if (sh && same(sh, st)){ const base = ok.filter(c => c.pa >= (shWhy.startsWith("Thin") ? 0.54 : 0.57) && c.ev > 0).sort(shWhy.startsWith("Thin") ? (a, b) => b.ev - a.ev : (a, b) => b.pa - a.pa);
    let alt = null; for (const drop of [...sh].reverse()){ alt = pick(base.filter(c => c !== drop), 4); if (alt && !same(alt, st)) break; alt = null; }
    sh = alt; }
  if (sh) mk("Sharp", shWhy, sh);
  // 4. Mixed: 4 different games, a mix of stats and sides: 2 Overs + 2 Unders, no two legs on the same kind of stat,
  //    each the most likely leg that fits and is break-even or better at its price
  const mixPick = () => {
    const pool = ok.filter(c => c.ev >= 0).sort((a, b) => b.pa - a.pa);
    for (const lvl of [0, 1]){
      // the best Over and the best Under first (so the card always mixes sides), then the next most likely legs from other games
      const legs = [], games = new Set(), add = c => { legs.push(c); games.add(c.id); };
      const free = c => !games.has(c.id) && (lvl > 0 || c.id !== sgpId) && !legs.some(x => pkey(x) === pkey(c));
      for (const sd of ["OVER", "UNDER"]){ const c = pool.find(c => c.sd === sd && free(c)); if (c) add(c); }
      for (const c of pool){ if (legs.length === 4) break; if (free(c)) add(c); }
      if (legs.length === 4 && legs.some(l => l.sd === "OVER") && legs.some(l => l.sd === "UNDER")) return legs;
    }
    return null;
  };
  let mx = mixPick();
  // never the same 4 legs as Steady: trade Steady's weakest leg for the next most likely leg from another game
  if (mx && same(mx, st)){
    const keep = [...mx].sort((a, b) => b.pa - a.pa).slice(0, 3), used = new Set(keep.map(l => l.id));
    const mixedWith = c => new Set([...keep, c].map(l => l.sd)).size === 2;
    const nx = ok.filter(c => c.ev >= 0 && !used.has(c.id) && c.id !== sgpId && !mx.some(x => pkey(x) === pkey(c)) && mixedWith(c)).sort((a, b) => b.pa - a.pa)[0];
    mx = nx ? [...keep, nx] : null;
  }
  if (mx) mk("Mixed", "4 different games mixed together, Overs and Unders: the best Over, the best Under, then the next most likely fairly priced legs", mx);
  const lg = cands.length ? cands[0].lg : null;
  return ["Steady", "Sharp", "Same game", "Mixed"].map(n => out[n]).filter(Boolean).map(P => ({...P, lg}));
}

/* ---- grading ---- */
function legResult(l){
  if (l.lg === "nba"){
    const g = D.games[l.id]; if (!g || !g.players) return null;
    const s = (D.slate[l.id] || {}).status; if (s && s !== "final" && !g.final) { if (s === "scheduled" || s === "in") return null; }
    const pl = g.players.find(p => M.norm(p.n) === M.norm(l.n) && p.t === l.t);
    if (!pl || !(pl.min > 0)) return "void";
    const v = M.MODEL.nba.stats[l.k].f(pl); l.v = v;
    return v === l.l ? "push" : (v > l.l) === (l.sd === "OVER") ? "win" : "loss";
  }
  const wk = +l.id.slice(1, 3), tm = NFL_TEAMS_FULL[l.t]; if (!tm) return null;
  // past weeks count as done even when an archived slate snapshot still says "scheduled" (week 7's did, so its legs never graded)
  const sl = D.nfl_slate[l.id], done = (sl && sl.status === "final") || wk < (+(D.status || {}).nfl_week || 99);
  if (!done) return null;
  const p = Object.values(tm.players || {}).find(q => M.norm(q.n) === M.norm(l.n)); if (!p) return "void";
  const row = (p.logs || []).find(r => r[0] === wk && String(r[16]) === "2026");
  if (!row) return "void";
  const v = M.MODEL.nfl.stats[l.k].f(row); l.v = v;
  return v === l.l ? "push" : (v > l.l) === (l.sd === "OVER") ? "win" : "loss";
}
function grade(day){
  for (const l of day.pool || []){ if (l.r && l.r !== "open") continue; const r = legResult(l); l.r = r || "open"; }
  for (const P of day.parlays){
    // a parlay settled early (one leg lost) still gets its other legs graded as their games finish
    if (P.res && P.res !== "open"){ for (const l of P.legs) if (!l.r || l.r === "open"){ const r = legResult(l); l.r = r || "open"; } continue; }
    let open = false, lost = false, d = 1;
    for (const l of P.legs){ const r = legResult(l); l.r = r || "open"; if (!r) open = true; else if (r === "loss") lost = true; else if (r === "win") d *= M.dec(l.o); }
    if (lost){ P.res = "loss"; P.pl = -STAKE; }
    else if (!open){ const pay = d === 1 ? 1 : d * (P.sgp ? SGP_HAIRCUT : 1); P.res = d === 1 ? "push" : "win"; P.pl = +(STAKE * (pay - 1)).toFixed(2); }
    else P.res = "open";
  }
}
function gradeLegLog(log){ for (const l of log){ if (l.r === 1 || l.r === 0) continue; const r = legResult(l); l.r = r === "win" ? 1 : r === "loss" ? 0 : r ? -1 : null; delete l.v; } }

/* ---- days available ---- */
const nbaIds = d => Object.keys(D.props).filter(id => D.props[id].lg === "nba" && id.slice(0, 10) === d);
const nflIdsOn = d => Object.keys(D.props).filter(id => D.props[id].lg === "nfl" && D.nfl_slate[id] && D.nfl_slate[id].start && ET(D.nfl_slate[id].start) === d);
const nflSlate = id => D.nfl_slate[id] || (() => { const m = id.match(/^w\d+-(\w+)-(\w+)$/); return m ? {away: m[1], home: m[2]} : null; })();

/* ---- stats for the board ---- */
function summarize(days, legLog){
  const rec = {}, add = (k, P) => { const x = rec[k] ||= {w:0, l:0, push:0, pl:0, legs:0, legW:0}; if (P.res === "win") x.w++; else if (P.res === "loss") x.l++; else if (P.res === "push") x.push++; x.pl += P.pl || 0;
    for (const l of P.legs){ if (l.r === "win" || l.r === "loss"){ x.legs++; if (l.r === "win") x.legW++; } } };
  for (const d of Object.values(days)) for (const P of d.parlays){ if (P.res === "open" || !P.res) continue;
    const pre = d.replay ? "replay|" : "live|";
    add(pre + P.name, P); add(pre + "All", P);
    // a league's record only counts that league's own cards; a card locked before the split (NBA and NFL legs together) goes in "mixed"
    const lgs = new Set(P.legs.map(l => l.lg)), lgKey = lgs.size === 1 ? [...lgs][0] : "mixed";
    add(lgKey + "|" + pre + P.name, P); add(lgKey + "|" + pre + "All", P); }
  for (const x of Object.values(rec)) x.pl = +x.pl.toFixed(2);
  const adj = learn(legLog), cal = {};
  for (const [k, v] of Object.entries(adj)) if (v.n >= 30) cal[k] = {n: v.n, hit: +v.hit.toFixed(3), p: +v.p.toFixed(3)};
  return {rec, cal};
}

/* ---- main ---- */
function run(replay){
  const prev = load("parlays");
  const prevLegs = (() => { try { return JSON.parse(fs.readFileSync(LEGS, "utf8")); } catch (e) { return []; } })();
  const liveDays = Object.keys(prev.days || {}).filter(k => !prev.days[k].replay);
  // a replay rebuilds the backtest but never touches live (locked) cards or their legs
  // live days' legs are logged once, at lock; a replay never re-logs them (it used to append a fresh copy on every replay)
  const seen = new Set(), dedupe = L => L.filter(l => { const k = [l.d, l.id, l.n, l.k, l.l, l.sd].join("|"); return !seen.has(k) && seen.add(k); });
  let days = replay ? {} : (prev.days || {}), legLog = dedupe(replay ? prevLegs.filter(l => liveDays.includes(l.d)) : prevLegs);
  const liveNflWeeks = new Set(legLog.filter(l => liveDays.includes(l.d) && l.lg === "nfl").map(l => +l.id.slice(1, 3)));
  const today = ET(Date.now());
  if (replay){
    const allDays = [...new Set(Object.keys(D.props).filter(id => D.props[id].lg === "nba").map(id => id.slice(0, 10)))].filter(d => d < today && !liveDays.includes(d)).sort();
    const nflWeeks = [...new Set(Object.keys(D.props).filter(id => /^w\d+/.test(id)).map(id => +id.slice(1, 3)))].filter(w => w < (+(D.status || {}).nfl_week || 99) && !liveNflWeeks.has(w)).sort((a, b) => a - b);
    const saveGames = D.games;
    // NBA: one card per day using only box scores from earlier days; learning adds each day after it finishes
    for (const d of allDays){
      const sub = {}; for (const [k, v] of Object.entries(saveGames)) if ((v.date || k.slice(0, 10)) < d) sub[k] = v;
      D.games = sub; M.prep(); const adj = learn(legLog.filter(l => l.d < d));
      const cands = candidates(nbaIds(d), id => D.slate[id], adj);
      D.games = saveGames;
      if (global.EXP) global.EXP(d, cands);
      days[d] = {replay: 1, parlays: build(cands)}; grade(days[d]);
      for (const c of cands) legLog.push({d, id: c.id, lg: c.lg, t: c.t, n: c.n, k: c.k, l: c.l, sd: c.sd, g: statGroup(c.k), p: c.p});
    }
    // NFL: one card per week (Sunday) using only earlier weeks' logs
    for (const w of nflWeeks){
      const cut = {}; for (const [t, td] of Object.entries(NFL_TEAMS_FULL)){ const pl = {};
        for (const [pid, p] of Object.entries(td.players || {})) pl[pid] = {...p, h2h: [], h2hOpp: null, logs: (p.logs || []).filter(r => String(r[16]) !== "2026" || r[0] < w)};
        cut[t] = {...td, players: pl}; }
      D.nfl_teams = cut; M.prep(); const adj = learn(legLog.filter(l => !liveDays.includes(l.d)));
      const ids = Object.keys(D.props).filter(id => id.startsWith("w" + String(w).padStart(2, "0") + "-"));
      const cands = candidates(ids, nflSlate, adj);
      D.nfl_teams = NFL_TEAMS_FULL;
      const key = "nfl-w" + String(w).padStart(2, "0");
      if (global.EXP) global.EXP(key, cands);
      const P = build(cands);
      days[key] = {replay: 1, nfl: w, parlays: P}; grade(days[key]);
      for (const c of cands) legLog.push({d: key, id: c.id, lg: "nfl", t: c.t, n: c.n, k: c.k, l: c.l, sd: c.sd, g: statGroup(c.k), p: c.p});
    }
    M.prep();
    for (const k of liveDays) days[k] = prev.days[k];
    legLog.sort((a, b) => String(a.d).localeCompare(String(b.d)));
  }
  // grade everything still open
  for (const d of Object.values(days)) grade(d);
  gradeLegLog(legLog);
  // lock today's live cards, one per league, each about 100 minutes before that league's first game still to start
  // (injury news is mostly out by then). NBA parlays use NBA legs only and NFL parlays NFL legs only. Never changed once locked.
  if (!replay && !(days[today] && days[today].replay)){
    M.prep();
    for (const lg of ["nba", "nfl"]){
      const cur = days[today];
      if (cur && cur.parlays.some(P => (P.lg || P.legs[0].lg) === lg)) continue;
      if (cur && !cur.split && cur.parlays.length) continue;   // a card locked before the split (mixed leagues) stays as it was
      const ids = lg === "nba" ? nbaIds(today).filter(id => (D.slate[id] || {}).status === "scheduled") : nflIdsOn(today).filter(id => D.nfl_slate[id].status === "scheduled");
      const sl = id => lg === "nba" ? D.slate[id] : D.nfl_slate[id];
      const starts = ids.map(id => sl(id).start).filter(Boolean).map(Date.parse);
      const first = starts.length ? Math.min(...starts) : null, now = Date.now();
      if (!first || first <= now || !(process.env.LAB_FORCE || first - now <= LOCK_MIN * 60e3)) continue;
      const cands = candidates(ids, sl, learn(legLog)).filter(c => Date.parse(sl(c.id).start) > now);
      if (cands.length < 12) continue;
      const parlays = build(cands); if (!parlays.length) continue;
      const day = days[today] ||= {created: new Date(now).toISOString(), split: 1, parlays: []};
      day.parlays.push(...parlays); day.split = 1; (day.locked ||= {})[lg] = new Date(now).toISOString();
      for (const c of cands) legLog.push({d: today, id: c.id, lg: c.lg, t: c.t, n: c.n, k: c.k, l: c.l, sd: c.sd, g: statGroup(c.k), p: c.p});
    }
  }
  // swap pool: the other legs the model likes today, so users can swap a leg or build Overs-only / Unders-only cards on the site.
  // Refreshed with current lines until each game starts, then frozen and graded. Kept for today and yesterday only.
  if (!replay){
    const live = days[today];
    if (live && !live.replay){
      M.prep(); const now = Date.now();
      const up = [...nbaIds(today), ...nflIdsOn(today)].filter(id => { const g = D.slate[id] || D.nfl_slate[id]; return g && g.status === "scheduled" && Date.parse(g.start) > now; });
      if (up.length){
        const fresh = candidates(up, id => D.slate[id] || D.nfl_slate[id], learn(legLog)).filter(c => c.pa >= MIN_P).sort((a, b) => b.pa - a.pa);
        const per = {}, slim = [];
        for (const c of fresh){ const k = c.id + c.sd; if ((per[k] = (per[k] || 0) + 1) > 25) continue;
          slim.push({id:c.id, lg:c.lg, t:c.t, n:c.n, k:c.k, lbl:c.lbl, l:c.l, sd:c.sd, o:c.o, bk:c.bk, p:c.pa, ev:c.ev, opp:c.opp}); }
        live.pool = [...(live.pool || []).filter(l => !up.includes(l.id)), ...slim];
        grade(live);
      }
    }
    const yday = ET(Date.now() - 864e5);
    for (const [k, d] of Object.entries(days)) if (d.pool && k !== today && k !== yday) delete d.pool;
  }
  const {rec, cal} = summarize(days, legLog);
  const out = {updated: new Date().toISOString(), stake: STAKE, sgpHaircut: SGP_HAIRCUT, rec, cal, days};
  fs.writeFileSync(OUT, JSON.stringify(out));
  fs.writeFileSync(LEGS, JSON.stringify(legLog));
  return {...out, legLog};
}

if (require.main === module){
  const out = run(process.argv.includes("--replay"));
  const r = out.rec, f = k => r[k] ? `${r[k].w}-${r[k].l}${r[k].push ? "-" + r[k].push : ""}  legs ${r[k].legW}/${r[k].legs} (${(100 * r[k].legW / Math.max(1, r[k].legs)).toFixed(1)}%)  P/L $${r[k].pl}` : "-";
  for (const k of Object.keys(r).sort()) console.log(k.padEnd(22), f(k));
  console.log("cards:", Object.keys(out.days).length, "legs logged:", out.legLog.length, "size KB:", (fs.statSync(OUT).size / 1024).toFixed(0));
}
module.exports = {run, legResult, statGroup, dec: M.dec, norm: M.norm};
