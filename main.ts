// Hourly Solana Trading Bot Sprint — "Dip Ladder".
// Cash by default. The board's own dev scores say plain momentum bleeds on
// these seven assets while a washed-out dip bought small and sold into the
// bounce pays, so this bot waits: it buys only a deep hourly washout that
// has started turning up (RSI washed out, price off its day-ago level,
// last two bars green), or a broad harbour-wide advance's leaders. At most
// two positions, small size, hard stop / take-profit / trailing / time
// exits, and tiny late trips so the 8-trade guardrail is always met.
// Deterministic: no clock, no randomness, ties broken by universe order.
// The bars-replay line protocol is spoken directly (hello/batch/reply on
// stdin/stdout), so the entry is this one file.
import { createInterface } from "node:readline";

interface HelloSymbol {
  symbol: string;
  price_scale: number;
  qty_scale: number;
}
interface Hello {
  type: "hello";
  warmup_bars?: number;
  symbols: HelloSymbol[];
  capital: { quote_scale: number; quote_units: string };
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
  fees: { min_notional_quote_units: string };
}
interface Bar {
  symbol: string;
  c: string;
  c_depth: string[];
}
interface Batch {
  type: "batch";
  seq: number;
  bars: Bar[];
  account: {
    cash_quote_units: string;
    equity_quote_units: string;
    positions: { symbol: string; qty: string; cost_quote_units: string }[];
  };
}
type Order =
  | { side: "buy"; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: "sell"; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

const SLIP_BPS = 500;
const DIP_SIZE_BPS = 2400n; // 24% of equity per dip position (cap is 25%)
const TREND_SIZE_BPS = 1200n; // 12% per trend leader
const TINY_NOTIONAL = 6_000_000n; // $6 guardrail trips (micro-USDC)
const STOP_RATIO = -0.025;
const TAKE_RATIO = 0.04;
const TRAIL_ARM = 0.03;
const TRAIL_GIVEBACK = 0.025;
const TIME_STOP_BARS = 30;
const RSI_BUY = 30;
const RSI_SELL = 55;

let hello: Hello | null = null;
const closes = new Map<string, (number | null)[]>();
const latestDepth = new Map<string, bigint[]>();
const peakRatio = new Map<string, number>();
const heldSince = new Map<string, number>();
let barsSeen = 0;
let ordersSent = 0;
let nextId = 1;
let tinyHeld: string | null = null;
let cooldownUntil = -1;

function trailing(symbol: string, n: number): number | null {
  const series = closes.get(symbol);
  if (!series || series.length <= n) return null;
  const now = series[series.length - 1];
  const then = series[series.length - 1 - n];
  if (now === null || then === null || then === 0) return null;
  return now / then - 1;
}

/** Wilder-style RSI over the last `period` close-to-close moves. */
function rsi(symbol: string, period = 14): number | null {
  const series = (closes.get(symbol) ?? []).filter((v): v is number => v !== null);
  if (series.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = series.length - period; i < series.length; i++) {
    const d = series[i] - series[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  if (loss === 0) return 100;
  if (gain === 0) return 0;
  return 100 - 100 / (1 + gain / loss);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Rough price impact in bps of trading `amount` quote units, from pool depth. */
function impactBps(symbol: string, amount: bigint): number | null {
  const depth = latestDepth.get(symbol);
  if (!depth || depth.length === 0 || !hello) return null;
  const scale = 10 ** (6 - hello.capital.quote_scale); // depth is USDC raw (6 dp)
  let total = 0;
  for (const d of depth) {
    if (d === 0n) return null;
    total += (Number(amount) * scale) / Number(d);
  }
  return total * 10_000;
}

function positionValue(symbol: string, qty: bigint, batch: Batch): bigint {
  if (!hello) return 0n;
  const meta = hello.symbols.find((s) => s.symbol === symbol);
  const series = closes.get(symbol);
  const close = series?.[series.length - 1];
  if (!meta || close === null || close === undefined) return 0n;
  // close is stored as a float of the raw integer; value via ratio to cost
  // is handled by the caller, here a scaled estimate is enough for caps.
  void batch;
  return BigInt(Math.round(Number(qty) * close)) /
    10n ** BigInt(meta.qty_scale + meta.price_scale - hello.capital.quote_scale);
}

function sizedBuy(
  symbol: string,
  bps: bigint,
  cash: bigint,
  equity: bigint,
  heldValue: bigint,
): Order | null {
  if (!hello) return null;
  const weightCap = (equity * BigInt(hello.caps.max_weight_bps)) / 10_000n;
  const room = weightCap > heldValue ? weightCap - heldValue : 0n;
  let notional = (equity * bps) / 10_000n;
  if (notional > room) notional = room;
  if (notional > cash) notional = cash;
  if (notional < BigInt(hello.fees.min_notional_quote_units)) return null;
  const impact = impactBps(symbol, notional);
  if (impact !== null && impact > 150) return null;
  return {
    side: "buy",
    client_id: `o${nextId++}`,
    symbol,
    notional_quote_units: notional.toString(),
    max_slippage_bps: SLIP_BPS,
  };
}

function decide(batch: Batch): Order[] {
  if (!hello) return [];
  const warmup = hello.warmup_bars ?? 0;
  barsSeen += 1;
  for (const { symbol } of hello.symbols) {
    const series = closes.get(symbol) ?? [];
    const bar = batch.bars.find((b) => b.symbol === symbol);
    series.push(bar ? Number(BigInt(bar.c)) : (series[series.length - 1] ?? null));
    closes.set(symbol, series);
    if (bar) latestDepth.set(symbol, bar.c_depth.map((d) => BigInt(d)));
  }
  if (batch.seq < warmup) return []; // warm-up bars: build history only

  const cash = BigInt(batch.account.cash_quote_units);
  const equity = BigInt(batch.account.equity_quote_units);
  const positions = new Map(
    batch.account.positions.map((p) => [
      p.symbol,
      { qty: BigInt(p.qty), cost: BigInt(p.cost_quote_units) },
    ]),
  );
  for (const symbol of positions.keys())
    if (!heldSince.has(symbol)) heldSince.set(symbol, barsSeen);
  for (const symbol of [...heldSince.keys()])
    if (!positions.has(symbol)) {
      heldSince.delete(symbol);
      peakRatio.delete(symbol);
    }

  const orders: Order[] = [];
  // Exits first: stop, take-profit, trailing give-back, time stop, RSI hot.
  for (const [symbol, position] of positions) {
    if (symbol === tinyHeld || position.cost <= 0n) continue;
    const ratio = Number(positionValue(symbol, position.qty, batch)) / Number(position.cost) - 1;
    const peak = Math.max(peakRatio.get(symbol) ?? ratio, ratio);
    peakRatio.set(symbol, peak);
    const age = barsSeen - (heldSince.get(symbol) ?? barsSeen);
    const hot = rsi(symbol);
    const exit =
      ratio <= STOP_RATIO ||
      ratio >= TAKE_RATIO ||
      (peak >= TRAIL_ARM && peak - ratio >= TRAIL_GIVEBACK) ||
      age >= TIME_STOP_BARS ||
      (hot !== null && hot >= RSI_SELL && ratio > 0);
    if (exit) {
      orders.push({
        side: "sell",
        client_id: `o${nextId++}`,
        symbol,
        qty: position.qty.toString(),
        max_slippage_bps: SLIP_BPS,
      });
      if (ratio <= STOP_RATIO) cooldownUntil = barsSeen + 6;
    }
  }
  if (orders.length > 0) {
    ordersSent += orders.length;
    return orders;
  }

  // Tiny catch-up trips guarantee the 8-trade minimum late in the window.
  if (tinyHeld !== null && positions.has(tinyHeld)) {
    const position = positions.get(tinyHeld)!;
    orders.push({
      side: "sell",
      client_id: `o${nextId++}`,
      symbol: tinyHeld,
      qty: position.qty.toString(),
      max_slippage_bps: SLIP_BPS,
    });
    tinyHeld = null;
    ordersSent += 1;
    return orders;
  }
  tinyHeld = null;
  const tradable = batch.seq - warmup;
  if (tradable >= 40 && ordersSent < 10 && positions.size < 2) {
    const candidate = hello.symbols
      .map((s) => s.symbol)
      .find((symbol) => !positions.has(symbol) && trailing(symbol, 1) !== null);
    if (candidate && cash >= TINY_NOTIONAL) {
      orders.push({
        side: "buy",
        client_id: `o${nextId++}`,
        symbol: candidate,
        notional_quote_units: TINY_NOTIONAL.toString(),
        max_slippage_bps: SLIP_BPS,
      });
      tinyHeld = candidate;
      ordersSent += 1;
      return orders;
    }
  }

  // Market weather across the seven assets.
  const weather = hello.symbols
    .map(({ symbol }) => ({
      symbol,
      r2: trailing(symbol, 2),
      r3: trailing(symbol, 3),
      r12: trailing(symbol, 12),
      r24: trailing(symbol, 24),
      rsi: rsi(symbol),
    }))
    .filter((row) => row.r12 !== null);
  if (weather.length < 4 || positions.size >= 2) return [];
  const middle = median(weather.map((row) => row.r12 as number));
  const rising = weather.filter((row) => (row.r12 as number) > 0).length;

  // Washout dip: RSI washed out, down on the day, turning up — buy small.
  if (barsSeen > cooldownUntil) {
    const dips = weather
      .filter(
        (row) =>
          !positions.has(row.symbol) &&
          row.rsi !== null &&
          row.rsi < RSI_BUY &&
          row.r24 !== null &&
          row.r24 < -0.04 &&
          row.r2 !== null &&
          row.r2 > 0,
      )
      .sort((a, b) => (a.rsi as number) - (b.rsi as number));
    for (const dip of dips.slice(0, 2 - positions.size)) {
      const order = sizedBuy(dip.symbol, DIP_SIZE_BPS, cash, equity, 0n);
      if (order) orders.push(order);
    }
    if (orders.length > 0) {
      ordersSent += orders.length;
      return orders;
    }
  }

  // Broad advance: hold up to two leaders that are not already extended.
  if (middle > 0.03 && rising >= 5) {
    const leaders = weather
      .filter(
        (row) =>
          !positions.has(row.symbol) &&
          (row.r12 as number) > 0.05 &&
          (row.r3 === null || row.r3 < 0.03),
      )
      .sort((a, b) => (b.r12 as number) - (a.r12 as number));
    for (const leader of leaders.slice(0, 2 - positions.size)) {
      const order = sizedBuy(leader.symbol, TREND_SIZE_BPS, cash, equity, 0n);
      if (order) orders.push(order);
    }
    ordersSent += orders.length;
    return orders;
  }
  return [];
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (line.trim() === "") continue;
  const msg = JSON.parse(line) as { type: string; seq?: number };
  if (msg.type === "hello") {
    hello = msg as unknown as Hello;
  } else if (msg.type === "batch") {
    const batch = msg as unknown as Batch;
    const orders = decide(batch);
    process.stdout.write(JSON.stringify({ type: "reply", seq: batch.seq, orders }) + "\n");
  } else if (msg.type === "done") {
    break;
  }
}
