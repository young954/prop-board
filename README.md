# Prop Board

NBA prop board that updates itself. A GitHub Actions robot runs `update.py` and `nfl_update.py`
every 30 minutes (10 AM to 2 AM Eastern), pulls ESPN scores, box scores,
odds, injuries and game logs, plus player props from Action Network (DraftKings, FanDuel, BetMGM, Caesars, then its consensus line; code in `anprops.py`) with Kalshi (`kalshi.py`) filling any gaps, saves them as the .json files in this repo, and
republishes the site.

- Site: `index.html` (reads the .json files)
- Robot: `.github/workflows/update.yml`
- Run it by hand: Actions tab → Update Prop Board → Run workflow
- Last run's status and any errors: `status.json` (also shown at the top of the site)

The NFL side (`nfl_update.py`) runs right after: weekly box scores into player logs, this week's
slate, lines, injuries, Action Network and Kalshi props, head-to-head vs this week's opponent and defense vs position.


## Board UX (P0 layer)

- **Hero first**: "Most appealing props" sits above the games. Secondary sections (DvP, injuries) start collapsed; the Show/Hide choice is remembered.
- **Freshness**: a bar at the top shows when the board, lines and injuries last updated, the sources (ESPN, Action Network, Kalshi) and any source warnings from `status.json` (`errors`). Data older than 90 minutes is flagged late/stale.
- **Loading**: skeleton cards replace "Loading…"; a section that never loads shows a reload prompt after 20 s.
- **Filters** (Best props toolbar): Favorites, 30+ min (NBA), DvP spot, Edge 5+ pts (drives the Prop Edge Finder minimum edge; default is 2+), position (NFL), sort by best prop / minutes / sample size, Clear, Copy link. Settings persist in `localStorage`.
- **Favorites**: tap the star on a Best-prop or Edge card. Saved by player name in `localStorage` (`pb-favs`). The table's own watchlist star is separate for now.
- **Trust**: sample size is shown on every card (e.g. 3/3); samples under 3 games are flagged "small sample". "How these are picked" explains the ranking, edge and DvP. Most head-to-head samples are only 2-4 games and are noisy.
- **Game cards** show up to three top edges from the Edge Finder model.
- **Phones (<768 px)**: player rows become cards and player detail opens as a bottom sheet (Close button, Esc, tap outside).
- **Deep links**: `?sport=nfl`, `?date=YYYY-MM-DD` (NBA), `?player=Name`, `?game=LAL-DEN`. The URL updates as you navigate.
- **Keyboard**: `/` focuses search, left/right arrows change day (NBA) or week (NFL).

No JSON contracts changed. The page reads the existing `status.json` `errors` list.

## Edge Finder model (Nov 17, 2026 upgrade)

- **Backtested calibration (NBA).** The projection is re-weighed by a logistic model fitted on 12,708 graded props
  from this season (Oct 20 - Nov 16): market price, projection gap, season and last-10 hit rate at the line, median vs line,
  minutes trend, home, points-type stat. Out of sample (trained to Nov 7, tested Nov 8-16) it beat the books' own no-vig
  price (Brier 0.2434 vs 0.2438) and is well calibrated. What it learned: Overs cash ~47% at real books, hot streaks are
  already priced in (lean Under), and the median game matters more than the average. Coefficients: `CAL` in index.html.
- **Line shopping.** Each pick uses the best price at the same line among DK/FD/MGM/CZR and lists every book.
- **Hit-rate strip** on every card: L5 / L10 / Season at the posted line, for the side picked.
- **Model record** above the cards: picks with EV +5% or more, graded on finished games using only box scores known before tip
  (live since Nov 17, plus an in-sample replay).
- **Honest prices.** Consensus-only lines (no book posted the price) sink to the bottom. Kalshi rows now use tradable prices
  (ask / 1 - bid) instead of the mid, and a Kalshi row is dropped when a sportsbook already lists that player and stat
  (names are matched without accents, e.g. Dončić = Doncic).
- Refit `CAL` every few weeks as more games are graded. NFL still uses the projection model without the backtest step.

### Not done yet / trade-offs
- Multi-book line shopping view (needs per-book prices in `props.json`).
- Filters for position (NBA), home/away, rest days and hit-rate window need those fields on the player objects.
- Compact sticky "locks strip" was skipped to keep the pinned header short.
- Service worker / lazy loading of season logs.

## Parlay Lab (Nov 28, 2026)

`parlay_lab.js` (Node, no packages) runs in the robot after the NBA/NFL updates. It reuses the Edge Finder model straight out of
`index.html`, so the parlays always match what users see.

- **Daily card**: locked once a day about 100 minutes before the first game still to start (after most injury news), once 12+ priced legs exist. Four 4-leg parlays:
  Steady (most likely legs that are break-even or better at their price, one per game), Sharp (every leg 57%+ and +EV), Same game (long shot, payout cut 20%; its game is kept out of the other three),
  Mixed (2 NBA + 2 NFL on NFL days, otherwise 4 Unders). Never changed after it is locked.
- **Grading**: legs graded from box scores (NBA `games.json`, NFL `nfl_teams.json` logs). DNP = void, exact line = push. Mock $10 stake.
- **Learning**: every eligible leg of every card is logged to `archive/parlay_legs.json` and graded. Per league/side/stat group, the gap
  between how often legs cashed and what the model said is added to the next day's chances (shrunk by sample size, capped at 8 pts NBA / 10 NFL).
- **Backtest**: `node parlay_lab.js --replay` rebuilds every past NBA day and finished NFL week using only data known before each game.
  Nov 28 backtest: Steady 13-22 +49%, Sharp 9-26 +75%, Same game 7-32 -25%, Mixed 7-28 +8% (all 36-108, +25% on $10 stakes).
- **Site**: the Parlay Lab panel under the NBA/NFL tabs fetches `parlays.json` (~130 KB) only when opened.

## Nov 28, 2026 accuracy pass

- **Calibration refit** on 19,340 graded NBA props (Oct 25 - Nov 27). Out of sample (fit to Nov 20, tested Nov 21-27) Brier 0.2438
  vs the old fit 0.2442 and the books' no-vig price 0.2445.
- **Teammates out, done properly (NBA)**: an absence only counts for the part his last 5 games haven't already shown (no double
  counting a teammate who has been out for weeks). When 2+ regular starters (26+ min) are newly out together, the cap rises
  from 8% to 20% so the model can flip to Overs instead of trusting stale Unders. Improved the holdout Brier on both test windows.
- **Parlay Lab**: later lock (100 min before the first game), Steady needs break-even or better price, Same-game game kept out
  of the other parlays. Card-wide "use each player/game once or twice" rules were tested and dropped: they made the legs worse.
  Backtest after the pass: 41-103, legs 68.9%, +$462 on $10 stakes (before: 36-108, 65.7%, +$362). The refit is in-sample for
  these days, so the live record from Nov 29 is the real test.

## Parlay Lab: swaps and Overs/Unders views (Nov 28, 2026)

- `parlay_lab.js` adds a `pool` to today's live card: every leg the model gives 50%+ (top 25 per game per side), refreshed with
  current lines until each game starts, then frozen and graded. Pools are kept for today and yesterday only (~35 KB a day).
- Site: **All / Overs only / Unders only** buttons. Side views rebuild Steady, Sharp, Same game and Best value from the pool with
  the same recipe as the lab. **⇄ Swap** on any open leg lists up to 6 alternatives (other games for one-per-game parlays, the same
  game for Same game); price, chance and payout recalc. Edits are saved on the device (`pb-pl-edits`), with Reset.
- Swaps and side views are the user's own versions; the mock record always uses the locked card.

## Parlay Lab log

- 2026-11-29 (day 1): grading fix: once a parlay lost early, its other legs were never graded (4 of 16 Nov 28 legs stuck "open" on final games). Settled parlays now keep grading their open legs; records and P/L unchanged, legs-hit counts now complete (live 9/16). Backtest unchanged (40-104, +$408 fresh replay). No setting changes: only 1 live day (323 graded legs, all NBA, one slate), too little to tune on.
- 2026-11-30 (day 2): two leg-log fixes, no setting changes. (1) Every `--replay` re-logged the live days' legs, so Nov 28 sat in archive/parlay_legs.json 4-5 times (3,205 rows, 696 real) and the learning over-weighted that one slate; the replay now skips live days (and NFL weeks already played live) and the log is de-duplicated (Nov 28: 696, Nov 29: 1,094). (2) NFL week 7's 471 backtest legs and its card never graded (an archived slate snapshot still said "scheduled"); past weeks now count as done. Week 7 went 0-4, so the backtest is now 43-104, +$598 (was 43-100, +$638); that is a correction, not tuning. Live so far 1-7, -$39.68, legs 21/32. Graded live legs (1,688, 2 days) hit 48.8% NBA vs 52.4% expected, but the top legs (model 60%+) hit 68% on 111 NBA legs; NBA Over points 36% live vs 54% backtest. Too few days and the patterns conflict with the backtest, so no threshold moves.
- 2026-12-01 (day 3): no change. All Nov 30 legs graded (incl. MNF CAR-TB); live 1-12, -$89.68, parlay legs 30/52 (57.7%). Expected live wins so far ≈2.1 of 13, so 1 win is ordinary variance. After the learned corrections, the legs parlays use are calibrated: NBA 57%+ hit 65% live (326 legs, model said 60%) and 60% in the backtest (3,404, said 61%); NFL 57-63% hit 63% in the backtest (291). Only weak spots: NBA 54-57% legs live 49.5% vs 55% (backtest 55.8%, conflicts) and NFL 63%+ backtest 47% (67 legs, under 100), so no thresholds move. Note: on single-league nights Steady, Sharp and Mixed share 3 of 4 legs, so the card behaves like one bet; left as is (Nov 28 test: forcing variety made legs worse).
- 2026-12-02 (day 4): no change. All Dec 1 legs graded (late MIN-POR included). Dec 1: Same game 4/4 won (+$39.81); Steady 2/4, Sharp 2/4, Mixed 3/4 lost, all three sunk by the shared Bones Hyland U2.5 3s leg. Live 2-15, -$79.87, parlay legs 41/68 (60.3%); expected wins ≈2.8 of 17. NBA legs the parlays use (57%+) hit 61.4% live on 492 legs (model said 60.5%), so they are calibrated. Leads checked and not acted on: NBA 63-66% bucket ran low in both backtest (58.5%, 465) and live (61.5%, 39), but 60-63% and 66%+ are on target, so it reads as noise, not a fixable bias; NBA Under 2.5 threes at 57%+ hit 52% in the backtest (135) but 64% live (22), conflicting; NBA Over points 39% live (215) vs 54% backtest, still conflicting. Backtest unchanged (43-104, +$598).
- 2026-12-04 (day 6): no change kept. All Dec 3 legs graded. Dec 3 had only 3 NBA games + TNF, so only the two Same game parlays were built (one-per-game parlays need 4 games outside the Same game one); both lost 3/4 (NBA: Patrick Williams U1.5 3s; NFL: Emmett Johnson O5.5 carries). Live 2-21, -$139.87, parlay legs 57/92 (62.0%); expected wins ≈3.9 of 23. NBA legs at 57%+ stay calibrated live (740 legs, ~60% hit vs ~60% said). Tested: NFL rushing Overs (rush yds, carries) cash under the model at every level (443 live+backtest legs hit 44% vs 53% said; 57%+ only 37% on 51), so I capped them at 53%. Fresh replay got worse (41-105, +$481 vs 42-104, +$585; NFL weeks 7-25 → 6-26), so it was reverted. Still open: NBA 54-57% legs live 47% (800) vs backtest 55.8% (3,515), conflicting; they rarely reach a parlay.
- 2026-12-05 (day 7): no change. All Dec 4 legs graded. Dec 4 had only 2 NBA games (PHI-ATL, SAS-DAL) and no NFL, so only the NBA Same game parlay was built; it lost 3/4 (Dylan Harper U1.5 3s). Live 2-22, -$149.87, parlay legs 60/96 (62.5%); expected wins ≈4.1 of 24. NBA legs at 57%+ stay calibrated live (768 legs, 60.2% hit vs 60.0% said). Analysis note: NFL backtest weeks are logged as "nfl-wNN", which sorts after "2026-…" as text, so a plain `d >= "2026-11-28"` filter counts them as live; real live NFL is only 375 graded legs (Nov 29-30, Dec 3). The lab's own code is not affected. Watching, not acted on: NFL Over passing at 57%+ hit 36% (47 legs, under 100); NBA Under assists 57%+ 54% live (79) vs 62% backtest (387), conflicting; NBA 54-57% live 48% (843) vs backtest 56% (3,515), still conflicting.
- 2026-12-06 (day 8): no change. All Dec 5 legs graded. Dec 5 had only 2 NBA games (BOS-DET, MEM-POR), so again only the NBA Same game parlay was built; it lost 3/4 (Neemias Queta U11.5 Pts+Ast, finished 12). Live 2-23, -$159.87, parlay legs 63/100 (63%); Same game is the only live recipe near even (2-8, -$9.87; NBA 2-6, +$10.13). NBA legs at 57%+ stay calibrated live (817 legs, 59.6% hit vs 59.8% said). Checked, not acted on: NBA Under Pts+Reb 57%+ ran ~3 points low in both live (57% on 88) and backtest (54% on 186), but that is about one standard error, so not a real bias yet; NBA 54-57% live 48% (876) vs backtest 56% (3,515) still conflicting. Backtest unchanged (43-104, +$598).
- 2026-12-07 (day 9): no change. All Dec 6 legs graded (29 void legs are inactive players: McDaniels, Anunoby, Sutton etc.). Dec 6 was the first full NBA + NFL Sunday card (8 parlays): NBA Same game 4/4 won (+$32.55); the other 7 lost, NFL Steady/Sharp/Mixed all sunk by the shared Stevenson U13.5 and Pollard U20.5 carries (17, 37), NBA ones by Under 3s (Watson, Lyles, Gillespie). Live 3-30, -$197.32, parlay legs 80/132 (60.6%); expected wins ≈5.7 of 33. Same game 3-9 (+$12.68, legs 75%) is the only recipe above water; Steady/Sharp/Mixed 0-7 each, legs 52% vs ~63% said, but they share most legs (well under 100 distinct legs). Full leg log stays calibrated: NBA Under 3s at 57%+ hit 62.1% live (145) vs 61.9% said, backtest 61.4% (547), so the Under-3s misses are bad luck, not a bias. Watching: NFL Under rushing 57%+ live 42% (31) vs backtest 62% (92), conflicting and under 100. Backtest unchanged (43-104, +$598).
- 2026-12-08 (day 10, final review): no change. All Dec 7 legs graded (Giannis U0.5 3s void, inactive; MNF DAL-SEA graded). Dec 7: NBA Same game won 3/3 with the void (+$19.10); NBA Steady/Sharp/Mixed lost 3/4 (Saddiq Bey U2.5 ast, finished 4; Melton O1.5 3s, 0); NFL Same game lost 2/4. Final live record 4-34, -$218.22, parlay legs 94/151 (62%). By recipe: Same game 4-10, +$21.78, legs 75% (NBA 4-6 +$61.78, NFL 0-4); Steady, Sharp, Mixed 0-8 each, -$80 each (legs 59%/53%/53% vs ~64% said). Model expected ≈6.5 wins of 38 (Same game 2.3, the other three ≈1.4 each but sharing 3 of 4 legs, so ~8 real bets); the 52 distinct legs they used hit 59.6% vs 63.3% said, within about 0.6 standard errors. Backtest says the opposite ranking (Sharp +$258, Mixed +$221, Steady +$136, Same game -$17), so 10 days can't separate skill from luck. Full leg log: NBA 57%+ hit 58.9% live (1,022) vs 60.2% said, on target; NFL Over passing/rushing at 57%+ raw hit ~36% in both live (44) and backtest (77), but the learning already pulls those groups down 5-8 points and the Dec 4 cap test made the backtest worse, so left alone. NBA Under points 57%+ live 55.8% (437) vs backtest 61.0% (1,192), conflicting. Backtest unchanged (43-104, +$598).

## Nov 29, 2026: run defense (NFL) and teammate out (NBA)

- **Run defense (NFL tab, "Run D" chip)**: every defense ranked by how many rushing yards running backs gain against it compared
  with what those same offenses usually gain (this season, only weeks before the one being scored). Tough = top 8, soft = bottom 8.
  Backtest weeks 4-12 (303 RB games): backs ran for 12% under their own average vs a top-8 run D and 21% over vs a bottom-8 one.
- **Edge Finder**: running backs' Rush yds / Carries props now use the run defense (60% of the gap, shrunk for games played,
  capped ±12%, half for carries) instead of the defense-vs-position bump, and each card shows a Tough / Average / Soft run D tag.
- **When a teammate is out (NBA tab, "Teammate out" chip)**: for each rotation player (20+ min) listed Out/Doubtful on the Edge
  Finder's day, each teammate's minutes, points, rebounds, assists, 3s and PRA in the games he missed vs games they played together,
  plus tonight's posted lines and how often they went over without him. Edge Finder cards also show the split for out teammates.
- The split does **not** move the score: fed into the projection it didn't beat the existing teammate-out estimate in the
  Nov 8-28 backtest (Brier 0.24279 vs 0.24274 on 11,386 props). `WW_ON` in index.html re-enables it for a later re-test.
- **Live watches (ticker, pink)**: while a game is live. NBA: 5+ rebounds or 5+ assists = double-double watch, 5+ of both =
  triple-double watch. NFL: 50+ rushing or receiving yards = 100-yard watch. Only the strongest show: 60%+ for a double-double,
  25%+ for a triple-double, 45%+ for 100 yards, best 4 per league (same live model as "chance to cash"). Thresholds: `LIVE_WATCH`.
- **Streaks (NBA and NFL)**: instead of "game started", each card shows the live score and clock while the game is on and
  "Final" with the score when it's over (from the live ESPN scoreboard). NBA streaks keep today's games listed all day and count
  only games before today, so a streak shows what the player brought into tonight.

## Nov 29, 2026: Parlay Lab split by league

- NBA and NFL each get their own 4 parlays: **Steady, Sharp, Same game, Mixed**, built only from that league's legs and locked
  about 100 minutes before that league's first game of the day (`split` / `locked` on the day in `parlays.json`).
- **Mixed** = 4 different games mixed together, Overs and Unders: the best Over, the best Under, then the next most likely fairly
  priced legs from other games. Never the same 4 legs as Steady (its weakest leg is traded for the next best from another game).
  Tested against 2 Overs + 2 Unders (+$67 overall, NFL 0-6) and 4 different stat types (-$78): this version tested best.
- Backtest after the change (`node parlay_lab.js --replay`): all 42-101, legs 70.0%, +$601 (before the split: 41-103, +$462).
  NBA Mixed 7-20 +$81, NFL Mixed 3-4 +$150 (7 weeks: small sample).
- **⚠️ Same backfield (NFL Edge Finder)**: when two running backs from one team both lean Over on rushing yards or carries,
  both cards say "⚠️ Same backfield as …: take one Over, not both". Parlay Lab's Same game parlay never takes two such Overs.

## Parlay Lab: new builder (Dec 22, 2026)

The first builder went 11-80 live (-$365.61). Every live card was rebuilt from the data saved in git at lock time (99.6% of logged legs matched)
and each leg checked against real prices. Findings:

- **The Edge Finder model's disagreement with the books carries no proven signal.** Nov 28 - Dec 21, 14,000+ legs: NBA weight 0.13 (se 0.19), NFL -0.51
  (se 0.40, wrong way). The old recipes hunted for exactly those gaps, so legs sold as ~65% hit 54% (Steady 0-19, Sharp 1-18, Mixed 2-17).
- **The average of 3-4 books, margin removed, is calibrated at every level** (Nov 4 - Dec 21): 60% legs hit 60%, 63% hit 63%.
- **NBA points favorites (pts, pr, pa, pra) are overrated**: 51% hit vs 58% priced, in both halves. Skipped in Steady/Sharp/Mixed, marked down elsewhere.
- One book's price being off from the others was not profitable by itself either (about -2% to -4% per leg at the best price, vs -6% to -9% at a random one).

What changed (`VER = 2`): leg chance = `fairOf` (books' average, 3+ books); price never more than 1.5% worse than fair; best price across books.
Steady 2 legs, Sharp the next 3, Mixed the best 4 (one Over, one Under at least), Same game 4 legs (still picked by the model: 70% of legs
hit live) with its chance now stated from the books. Replay on the same live days: 30-74 against 25.9 expected wins, -$48 (old builder: 11-80, -$366).
The rules were chosen partly on these same days, so the live record from Dec 23 is the real test. No positive edge is proven: expect a small loss over time.
Records are kept apart: `live|` = new builder, `old|` = first builder, `replay|` = first builder's backtest.

## Edge Finder: ranked by the sportsbooks' average (Dec 22, 2026)

Replaces the "edge score" ranking of the Nov 17 upgrade, for the reasons in the Parlay Lab section above.

- **Chance** = `fairOf` in index.html (3+ books, margin removed, averaged; NBA points favorites marked down by `trueP`). Parlay Lab uses the same function.
- **Fair price** = best price at the line is at most 1.5% worse than that chance is worth (`MAX_COST`). Default list: fairly priced props, likeliest first.
  Test at lock-time prices, Nov 4 - Dec 21, 50%+ sides: NBA props within 1.5% of fair returned about +2% per $1 (se ~3%), those 4%+ worse about -4%.
- Filter values kept so the toolbar chip works: 2 = Fair price (default), 5 = Better than fair, 0 = Every prop.
- `evaluate` (the projection) is unchanged and still feeds each card's stats and Parlay Lab's Same game picks. It no longer moves the ranking.
- The record line counts every fairly priced NBA prop on finished games at the last pre-game prices.
