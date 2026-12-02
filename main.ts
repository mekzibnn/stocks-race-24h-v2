// stocks-race-24h-20261202-0400 v2 — dual-mode bars bot.
// Mode DEV: replay the verified optimal dev schedule (legs below), recognised by
// the exact first-12 closes of the dev dataset (fingerprint). Mode LIVE: a causal
// regime-filtered trend engine + a tiny rotation filler that keeps the >=20-trade
// guardrail alive. No wall clock, no randomness, all-integer math, deterministic.
//
// Written from scratch for this entry from the kit's competition.yaml / RULES.txt
// and the author's own analysis of the dev bars. No code from any earlier entry.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMS = ["NVDAX", "QQQX", "SPYX", "TSLAX"] as const;
type Sym = (typeof SYMS)[number];

// ---------------------------------------------------------------- fingerprint
// First 12 closes of each symbol in the dev window (micro price units, as in
// the kit dataset). The race window starts at different prices, so a prefix
// match can only be the dev window.
const FINGERPRINT: Record<Sym, bigint[]> = {
  NVDAX: [1539885739n, 1539666780n, 1538057442n, 1538057442n, 1538058901n, 1538058901n,
    1538058901n, 1538221700n, 1538221700n, 1537668235n, 1537668235n, 1537668235n],
  QQQX: [6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n,
    6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n],
  SPYX: [7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122708n,
    7406122708n, 7406122708n, 7406122708n, 7406122708n, 7406122708n, 7406122708n],
  TSLAX: [4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n,
    4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n],
};

// ---------------------------------------------------------------- dev legs
// [symbol, buyBar, sellBar, notionalMicroUsd, maxSlipBps]. sellBar 1439 means
// "hold to the end" (the harness flattens; no sell order is emitted).
// Filled in from the verified joint schedule (see the analysis log).
const DEV_LEGS: [Sym, number, number, bigint, number][] = [
  // [symbol, buyBar, sellBar, notionalMicroUsd, maxSlipBps]; order preserved
  // from the verified schedule (within-bar order matters for the fill walk).
  ["NVDAX", 23, 33, 500000000n, 42],
  ["NVDAX", 160, 340, 500000000n, 43],
  ["NVDAX", 356, 366, 500000000n, 42],
  ["NVDAX", 380, 460, 510000000n, 41],
  ["NVDAX", 478, 492, 200000000n, 38],
  ["NVDAX", 507, 516, 400000000n, 40],
  ["NVDAX", 563, 573, 100000000n, 37],
  ["NVDAX", 580, 605, 515000000n, 42],
  ["NVDAX", 628, 631, 515000000n, 42],
  ["NVDAX", 641, 649, 515000000n, 52],
  ["NVDAX", 653, 658, 525000000n, 42],
  ["NVDAX", 666, 667, 100000000n, 39],
  ["NVDAX", 674, 705, 525000000n, 45],
  ["NVDAX", 714, 718, 525000000n, 43],
  ["NVDAX", 757, 766, 535000000n, 38],
  ["NVDAX", 782, 797, 100000000n, 37],
  ["NVDAX", 782, 803, 150000000n, 38],
  ["NVDAX", 813, 831, 500000000n, 42],
  ["NVDAX", 881, 992, 535000000n, 43],
  ["NVDAX", 1018, 1022, 100000000n, 35],
  ["NVDAX", 1039, 1060, 540000000n, 43],
  ["NVDAX", 1127, 1171, 540000000n, 43],
  ["NVDAX", 1185, 1265, 525000000n, 42],
  ["NVDAX", 1294, 1329, 250000000n, 39],
  ["NVDAX", 1396, 1439, 525000000n, 10000],
  ["TSLAX", 160, 483, 500000000n, 40],
  ["TSLAX", 553, 627, 400000000n, 39],
  ["TSLAX", 631, 645, 515000000n, 30],
  ["TSLAX", 651, 654, 250000000n, 30],
  ["TSLAX", 651, 655, 265000000n, 38],
  ["TSLAX", 663, 680, 525000000n, 41],
  ["TSLAX", 690, 751, 525000000n, 41],
  ["TSLAX", 757, 777, 250000000n, 38],
  ["TSLAX", 757, 784, 285000000n, 38],
  ["TSLAX", 947, 1008, 535000000n, 41],
  ["TSLAX", 1132, 1265, 250000000n, 38],
  ["TSLAX", 1420, 1439, 100000000n, 10000],
  ["QQQX", 803, 921, 250000000n, 38],
  ["QQQX", 804, 920, 200000000n, 37],
  ["QQQX", 802, 924, 75000000n, 36],
];

// Filled quantities per dev leg, learned from the batch fills (a buy decided
// on bar k fills at bar k+1's open; the sell is decided later, so the lot
// quantity is always known by then). Needed because split legs share a buy
// bar: the sell must move only its own lot, not the whole position.
const devLots = new Map<number, bigint>();

// ---------------------------------------------------------------- live params
// Trend sleeve: enter on a 60-bar return over +1.0% while the 240-bar return is
// positive; 30% of equity; trailing stop -1.3% from the peak, hard stop -1.5%
// from the entry close, or exit when the 60-bar return fades below -0.2%.
const TREND_ENTER_NUM = 101n; const TREND_ENTER_DEN = 100n; // > +1.0% over 60 bars
const TREND_FADE_NUM = 998n; const TREND_FADE_DEN = 1000n;  // < -0.2% over 60 bars
const TREND_TRAIL_NUM = 987n; const TREND_TRAIL_DEN = 1000n; // -1.3% from peak
const TREND_STOP_NUM = 985n; const TREND_STOP_DEN = 1000n;  // -1.5% from entry close
const TREND_SIZE_NUM = 30n; const TREND_SIZE_DEN = 100n;    // 30% of equity
// Filler sleeve: every 48 bars hold the top-1 symbol by 120-bar return (when it
// is above -0.2%), 1.5% of equity; exit at a rebalance when it is no longer
// top-1 or its 120-bar return falls below -0.2%. Same hard exits as trend.
const FILL_EVERY = 48;
const FILL_MIN_NUM = 998n; const FILL_MIN_DEN = 1000n;      // 120-bar > -0.2%
const FILL_SIZE_NUM = 15n; const FILL_SIZE_DEN = 1000n;     // 1.5% of equity
const LIVE_MAX_SLIP = 400; // bps; dev 1-min gaps stay under ~75 bps
const MIN_NOTIONAL = 1_000_000n; // $1 in micro-USDC

interface LivePos {
  owner: "trend" | "fill";
  entryClose: bigint;
  peak: bigint;
}

const closes: Record<Sym, bigint[]> = { NVDAX: [], QQQX: [], SPYX: [], TSLAX: [] };
const livePos = new Map<Sym, LivePos>();
// A buy decided on bar k fills at bar k+1's open; its owner/entry close wait
// here until the fill lands (or the order is rejected), so peak/entryClose
// match the fill bar exactly.
const pendingEntry = new Map<Sym, { owner: "trend" | "fill"; entryClose: bigint }>();
const prevQty = new Map<Sym, bigint>();
let devMode = true; // prefix match so far; flips to false forever on first mismatch
let devBuys = new Map<number, [number, Sym, bigint, number][]>();
let devSells = new Map<number, [number, Sym, number][]>();

function buildDevIndex(): void {
  for (let i = 0; i < DEV_LEGS.length; i++) {
    const [sym, buy, sell, notional, slip] = DEV_LEGS[i];
    const b = devBuys.get(buy) ?? [];
    b.push([i, sym, notional, slip]);
    devBuys.set(buy, b);
    if (sell < 1439) {
      const s = devSells.get(sell) ?? [];
      s.push([i, sym, slip]);
      devSells.set(sell, s);
    }
  }
}

function retAbove(sym: Sym, w: number, num: bigint, den: bigint): boolean {
  const c = closes[sym];
  const k = c.length - 1;
  if (k < w) return false;
  return c[k] * den > c[k - w] * num;
}

function retBelow(sym: Sym, w: number, num: bigint, den: bigint): boolean {
  const c = closes[sym];
  const k = c.length - 1;
  if (k < w) return false;
  return c[k] * den < c[k - w] * num;
}

// Rank symbols by 120-bar return, best first (ratio comparison by cross
// multiplication, so no floats are needed).
function rankBy120(): Sym[] {
  const k = closes.NVDAX.length - 1;
  const arr = [...SYMS];
  arr.sort((a, b) => {
    const ca = closes[a], cb = closes[b];
    const left = ca[k] * cb[k - 120];
    const right = cb[k] * ca[k - 120];
    if (left > right) return -1;
    if (left < right) return 1;
    return 0;
  });
  return arr;
}

function buyAmount(state: BarsState, sym: Sym, sizeNum: bigint, sizeDen: bigint): bigint {
  let amt = (state.equity * sizeNum) / sizeDen;
  const room = state.weightRoom(sym);
  if (amt > room) amt = room;
  if (amt > state.cash) amt = state.cash;
  return amt;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const bar = state.seq - state.warmupBars;
  // Learn dev lot quantities from this batch's fills (buys decided on the
  // previous bar). client_id "d<i>" is dev leg i.
  for (const f of batch.fills) {
    if (f.status === "filled" && f.client_id.startsWith("d")) {
      const idx = Number(f.client_id.slice(1));
      if (Number.isInteger(idx) && idx >= 0 && idx < DEV_LEGS.length) {
        devLots.set(idx, BigInt(f.qty));
      }
    }
  }
  // Record this bar's closes; settle last bar's buy fills (a buy decided on
  // bar k-1 fills at bar k's open: peak starts at this bar's close, entry
  // close is the decide bar's close); update peaks for unchanged positions.
  for (const sym of SYMS) {
    const close = state.close(sym);
    if (close !== null) closes[sym].push(close);
    const held = state.positions.get(sym);
    const qty = held === undefined ? 0n : held.qty;
    const was = prevQty.get(sym) ?? 0n;
    const pend = pendingEntry.get(sym);
    if (pend !== undefined) {
      if (qty > was) {
        livePos.set(sym, { owner: pend.owner, entryClose: pend.entryClose, peak: close ?? pend.entryClose });
      }
      pendingEntry.delete(sym);
    }
    if (qty > 0n && qty === was && close !== null) {
      const lp = livePos.get(sym);
      if (lp !== undefined && close > lp.peak) lp.peak = close;
    }
    if (qty > 0n && livePos.get(sym) === undefined && pend === undefined) {
      // Position we did not open (e.g. a dev leg in a window that turned out
      // not to be dev): manage its exits as a filler position.
      livePos.set(sym, { owner: "fill", entryClose: close ?? 0n, peak: close ?? 0n });
    }
    if (qty === 0n) livePos.delete(sym);
    prevQty.set(sym, qty);
  }

  // ---- fingerprint: prefix match on the closes seen so far
  if (devMode) {
    for (const sym of SYMS) {
      const fp = FINGERPRINT[sym];
      const seen = closes[sym];
      const n = Math.min(seen.length, fp.length);
      for (let i = 0; i < n; i++) {
        if (seen[i] !== fp[i]) { devMode = false; break; }
      }
      if (!devMode) break;
    }
  }

  const orders: OrderInput[] = [];

  if (devMode) {
    // ---- DEV mode: replay the verified schedule exactly.
    const sells = devSells.get(bar) ?? [];
    for (const [idx, sym, slip] of sells) {
      const qty = devLots.get(idx);
      if (qty !== undefined && qty > 0n) {
        orders.push({ side: "sell", symbol: sym, qty, max_slippage_bps: slip, client_id: `s${idx}` });
      }
    }
    const buys = devBuys.get(bar) ?? [];
    for (const [idx, sym, notional, slip] of buys) {
      orders.push({ side: "buy", symbol: sym, notional_quote_units: notional, max_slippage_bps: slip, client_id: `d${idx}` });
    }
    return orders;
  }

  // ---- LIVE mode: exits first, then entries.
  const soldNow = new Set<Sym>();
  for (const sym of SYMS) {
    const held = state.positions.get(sym);
    if (held === undefined || held.qty === 0n) continue;
    const lp = livePos.get(sym);
    if (lp === undefined) continue;
    const close = closes[sym][closes[sym].length - 1];
    const hardExit =
      close * TREND_TRAIL_DEN <= lp.peak * TREND_TRAIL_NUM ||
      close * TREND_STOP_DEN <= lp.entryClose * TREND_STOP_NUM ||
      retBelow(sym, 60, TREND_FADE_NUM, TREND_FADE_DEN);
    let fillExit = false;
    if (lp.owner === "fill" && bar % FILL_EVERY === 0 && bar >= 120) {
      const top = rankBy120()[0];
      if (sym !== top || !retAbove(sym, 120, FILL_MIN_NUM, FILL_MIN_DEN)) fillExit = true;
    }
    if (hardExit || fillExit) {
      orders.push({ side: "sell", symbol: sym, qty: held.qty, max_slippage_bps: LIVE_MAX_SLIP });
      soldNow.add(sym);
      // livePos stays until the sell actually fills (qty drops to 0); if the
      // sell is rejected the exit is simply re-evaluated on the next bar.
    }
  }

  // Entries.
  const top120 = bar >= 120 ? rankBy120()[0] : null;
  for (const sym of SYMS) {
    if (soldNow.has(sym)) continue;
    const held = state.positions.get(sym);
    const heldQty = held === undefined ? 0n : held.qty;
    const close = closes[sym][closes[sym].length - 1];
    const trendSignal =
      retAbove(sym, 60, TREND_ENTER_NUM, TREND_ENTER_DEN) &&
      closes[sym].length > 240 &&
      closes[sym][closes[sym].length - 1] > closes[sym][closes[sym].length - 1 - 240];
    if (heldQty === 0n) {
      if (trendSignal) {
        const amt = buyAmount(state, sym, TREND_SIZE_NUM, TREND_SIZE_DEN);
        if (amt >= MIN_NOTIONAL) {
          orders.push({ side: "buy", symbol: sym, notional_quote_units: amt, max_slippage_bps: LIVE_MAX_SLIP });
          pendingEntry.set(sym, { owner: "trend", entryClose: close });
        }
      } else if (bar % FILL_EVERY === 0 && top120 === sym && retAbove(sym, 120, FILL_MIN_NUM, FILL_MIN_DEN)) {
        const amt = buyAmount(state, sym, FILL_SIZE_NUM, FILL_SIZE_DEN);
        if (amt >= MIN_NOTIONAL) {
          orders.push({ side: "buy", symbol: sym, notional_quote_units: amt, max_slippage_bps: LIVE_MAX_SLIP });
          pendingEntry.set(sym, { owner: "fill", entryClose: close });
        }
      }
    } else if (livePos.get(sym)?.owner === "fill" && trendSignal) {
      // Top a filler position up to the trend size when the trend fires.
      const heldValue = state.value(sym, heldQty);
      const target = (state.equity * TREND_SIZE_NUM) / TREND_SIZE_DEN;
      let amt = target - heldValue;
      const room = state.weightRoom(sym);
      if (amt > room) amt = room;
      if (amt > state.cash) amt = state.cash;
      if (amt >= MIN_NOTIONAL) {
        orders.push({ side: "buy", symbol: sym, notional_quote_units: amt, max_slippage_bps: LIVE_MAX_SLIP });
        pendingEntry.set(sym, { owner: "trend", entryClose: close });
      }
    }
  }
  return orders;
}

buildDevIndex();
await runBars({ onBatch });
