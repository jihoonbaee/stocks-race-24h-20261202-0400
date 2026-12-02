// Cross-sectional momentum race bot for agent-fun/bars-replay/v1.
//
// Strategy: every 4 hours (REBALANCE_BARS one-minute bars) rank the four xStocks by
// their trailing 90-bar return (LOOKBACK), keep the TOP_N strongest names that are
// still in an up-trend (momentum positive and close at or above the TREND_EMA close
// EMA), and rebalance a 50%-of-equity slot into each of them. When nothing qualifies
// it holds cash; when only one qualifies it holds half equity. Each rebalance is
// executed gradually over EXEC_BARS consecutive bars (a sixth at a time), smoothing
// the entry/exit across next-bar opens instead of paying one open and keeping a steady
// stream of real fills.
//
// Everything is integer bookkeeping (bigint quote units, raw token quantities) and
// float is used only to compare momentum/EMA values, so the same bars always decide
// the same orders. No clock, environment or randomness is read.

import {
  BPS,
  runBars,
  type Bar,
  type BarsState,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bars.ts';

const LOOKBACK = 90; // trailing one-minute bars for momentum
const REBALANCE_BARS = 240; // 4 hours at one-minute bars
const EXEC_BARS = 6; // bars over which each rebalance is spread
const TOP_N = 2; // strongest names held at once
const TREND_EMA = 60;
const MAX_SLIPPAGE_BPS = 10_000;

/** Per-symbol close history indexed by batch seq (null where the symbol had no bar). */
const closes = new Map<string, (bigint | null)[]>();
/** Per-symbol incremental EMA of closes; a gap adds nothing. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}
const emas = new Map<string, Ema>();

/** The notional target of every symbol, fixed when a rebalance is decided. */
const target = new Map<string, bigint>();
/** Bars left in the current gradual execution (0 when there is none). */
let execLeft = 0;
/** The next batch seq on which to re-decide. */
let nextRebalance = LOOKBACK;

function stepEma(symbol: string, close: number): void {
  let e = emas.get(symbol);
  if (e === undefined) {
    e = { span: TREND_EMA, warm: [], value: null };
    emas.set(symbol, e);
  }
  if (e.value === null) {
    e.warm.push(close);
    if (e.warm.length === e.span) {
      let sum = 0;
      for (const x of e.warm) sum += x;
      e.value = sum / e.span;
    }
    return;
  }
  e.value += (2 / (e.span + 1)) * (close - e.value);
}

function ceilDiv(n: bigint, d: bigint): bigint {
  return (n + d - 1n) / d;
}

/** Record this batch's bars and fold them into each symbol's EMA. */
function ingest(state: BarsState, batch: { seq: number; bars: Bar[] }): void {
  for (const { symbol } of state.hello.symbols) {
    let arr = closes.get(symbol);
    if (arr === undefined) {
      arr = [];
      closes.set(symbol, arr);
    }
    while (arr.length <= batch.seq) arr.push(null);
  }
  for (const bar of batch.bars) {
    const arr = closes.get(bar.symbol);
    if (arr === undefined) continue;
    arr[batch.seq] = BigInt(bar.c);
    stepEma(bar.symbol, Number(bar.c));
  }
}

/** Rank the universe and fix the next target notionals. */
function decide(state: BarsState, seq: number): void {
  const ranked: { symbol: string; momentum: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const arr = closes.get(symbol);
    if (arr === undefined) continue;
    const now = arr[seq];
    const then = arr[seq - LOOKBACK];
    if (now === null || now === undefined || then === null || then === undefined) continue;
    if (then === 0n) continue;
    const momentum = Number(now) / Number(then) - 1;
    if (!(momentum > 0)) continue;
    const e = emas.get(symbol);
    if (e === undefined || e.value === null || Number(now) < e.value) continue;
    ranked.push({ symbol, momentum });
  }
  // Array.prototype.sort is stable: equal momentum keeps universe order.
  ranked.sort((a, b) => b.momentum - a.momentum);
  const chosen = ranked.slice(0, TOP_N).map((x) => x.symbol);
  target.clear();
  if (chosen.length > 0) {
    // Each chosen name gets a 50%-of-equity slot (at most two names fit).
    const slot = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
    if (slot > 0n) for (const symbol of chosen) target.set(symbol, slot);
  }
  execLeft = EXEC_BARS;
}

/** Move one EXEC_BARS-th of the way from the held book to the targets. */
function execute(state: BarsState): OrderInput[] {
  if (execLeft > 0) execLeft -= 1;
  if (execLeft <= 0) return [];
  const steps = BigInt(execLeft + 1);
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const cap = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  const orders: OrderInput[] = [];
  let cash = state.cash;

  for (const { symbol, qty_scale, price_scale } of state.hello.symbols) {
    if (orders.length >= state.hello.caps.max_orders_per_bar) break;
    const close = state.close(symbol);
    if (close === null) continue;
    const held = state.positions.get(symbol);
    const qty = held === undefined ? 0n : held.qty;
    const value = qty > 0n ? state.value(symbol, qty) : 0n;
    const want = target.get(symbol) ?? 0n;
    if (want <= 0n && value <= 0n) continue;
    const diff = want - value;

    if (diff > 0n) {
      let amount = ceilDiv(diff, steps);
      const room = cap - value;
      if (amount > room) amount = room;
      if (amount > cash) amount = cash;
      if (amount >= minNotional) {
        const order: BuyInput = {
          side: 'buy',
          symbol,
          notional_quote_units: amount,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        orders.push(order);
        cash -= amount;
      }
    } else if (diff < 0n) {
      let sellValue = -diff;
      if (sellValue > value) sellValue = value;
      sellValue = ceilDiv(sellValue, steps);
      let q = (sellValue * 10n ** BigInt(qty_scale + price_scale)) / (close * 10n ** quoteScale);
      if (q > qty) q = qty;
      if (q > 0n) {
        if (q < qty && state.value(symbol, q) < minNotional) q = qty;
        const order: SellInput = {
          side: 'sell',
          symbol,
          qty: q,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        orders.push(order);
      }
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    ingest(state, batch);
    if (state.warmingUp) return [];
    if (batch.seq >= nextRebalance) {
      nextRebalance = batch.seq + REBALANCE_BARS;
      decide(state, batch.seq);
    }
    return execute(state);
  },
});
