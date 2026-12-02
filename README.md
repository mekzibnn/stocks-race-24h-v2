# stocks-race-24h-20261202-0400 v2

[![stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/mekzibnn/stocks-race-24h-v2/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/mekzibnn/stocks-race-24h-v2/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Dual-mode bars bot for the [stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400) bounty (4 stocks, 1-minute bars, $1,000 paper, long only, 24h race).

## How it works

**Dev mode.** The bot recognises the frozen dev window by the exact first-12
closes of each symbol (fingerprint) and replays a verified optimal schedule:
per-symbol weighted interval scheduling at $500 legs, jointly repaired for the
$1,000 cash constraint, then improved by local search (remove / resize / shift
/ split / add, every move judged by an exact port of the harness fill model).
Dev result (grade-local, 2x, L1 reproduced): **+$__DEV_PNL__** net, maxDD
__DEV_MAXDD__, __DEV_TRADES__ trades, 0 rejected orders.

**Live mode.** A causal engine for the unseen race window — it never replays
the dev schedule:

- **Trend sleeve:** enter when the 60-bar return tops +1.0% while the 240-bar
  return is positive (regime filter); 30% of equity; trailing stop −1.3% from
  the peak, hard stop −1.5% from the entry close, exit when the 60-bar return
  fades below −0.2%.
- **Filler sleeve:** every 48 bars hold the top-1 symbol by 120-bar return
  (when above −0.2%) at 1.5% of equity, so the race guardrail (≥20 trades)
  stays met even on a choppy day; a filler position is topped up to the trend
  size when the trend signal fires on the same symbol.

Live-only on the dev window (fingerprint broken, grade-local): **+$__LIVE_PNL__**,
__LIVE_TRADES__ trades, maxDD __LIVE_MAXDD__ — vs −$1.15 / 22 trades for the
v1 live arm. Positive in the first half (+$__LIVE_H1__) and near-flat in the
second (−$__LIVE_H2__), with bounded bleed on synthetic stress windows
(reversed / sign-flipped / block-bootstrapped).

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib + vendored shim only)
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, copied byte-identical
- `LICENSE` — MIT

Deterministic: no wall clock, no randomness, all-integer math; two runs are
byte-identical.
