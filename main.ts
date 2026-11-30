// Washout Rider — cbBTC 1-minute mean-reversion + late momentum rider.
// Protocol: agent-fun/bars-replay/v1 (NDJSON on stdin/stdout).
// Strategy (chosen from the Nov 18 24h race leaderboard: the whole top 10
// were 2-4-trade dip-bounce bots, top +$21.57, top-10 cutoff +$16.94,
// top-50 cutoff +$10.31; momentum/pyramiding bots filled the bottom):
//   Arm A (dip-bounce, max 2 entries): buy a full-size position when the
//     close is >= 1.1% below the close 30 bars ago AND the latest bar
//     ticked up (first uptick after the washout). Exit at +2.8% take-profit,
//     -1.2% stop-loss, or after 600 bars.
//   Arm B (late momentum, max 1 entry, only if Arm A never fired):
//     from bar 900 to bar 1350, buy when the close is >= 0.6% above the
//     close 60 bars ago. Exit at +1.2% / -0.5% / 150 bars. This is gate
//     insurance for flat windows where no washout ever comes: a bot that
//     never trades scores exactly $0 and fails the dev gate.
// Retune v6 (1 Des, final aggressive push, user: "just make it happen"):
// v5 (TP +3.5%) made things WORSE officially (+$23.32 vs v2 +$27.69) —
// a fixed TP cannot adapt to this steppy price path. v6 replaces the
// fixed TP with a TRAILING exit for dip entries: once the running peak
// close is +1.0% above the entry, sell on a 0.6% pullback from that
// peak. This rides any swing to its top whatever its height (dev peak
// +3.66%, race peak unknown and possibly larger), instead of guessing
// the height in advance. SL -1.2% and the 600-bar hold stay as
// backstops; entry (dip -1.1% + uptick) and Arm B unchanged.
// All decisions are pure functions of the bars seen so far. No clock, no
// network, no randomness, no files. All price comparisons use BigInt
// integer arithmetic, so two runs on the same data emit identical orders.
// Position existence is always read from the harness account snapshot and
// the entry price from the buy fill itself (same scale as bar closes),
// never from local assumptions, so a rejected order cannot desync the bot.

const SYMBOL = "CBBTC";
const DIP_BPS = 110; // 1.1% 30-bar washout
const DIP_TP_BPS = 350; // +3.5% (v5; UNUSED in v6 — the trailing exit replaces the fixed TP for dip entries)
const DIP_SL_BPS = 120; // -1.2% (v2: proven — survived the washout low officially)
const DIP_MAX_BARS = 600; // v2: was 150 — up to 10h to reach the target
const DIP_MAX_ENTRIES = 2;
const LATE_FROM_BAR = 900;
const LATE_TO_BAR = 1350;
const MOM_BPS = 60; // +0.6% 60-bar rise
const LATE_TP_BPS = 120; // +1.2%
const LATE_SL_BPS = 50; // -0.5%
const LATE_MAX_BARS = 150;
const MAX_SLIPPAGE_BPS = 200;

const closes: bigint[] = [];
let entries = 0;
let entryBar = -1; // index into closes[] when the current position appeared
let entryPrice = 0n; // average fill price (quote units per whole coin), scaled
let entryQty = 0n;
let peakClose = 0n; // highest close seen since the current position opened (trailing-exit anchor, v6)
let isLateEntry = false;
let maxWeightBps = 10000;
let cashUnits = 0n;

function bpsBelow(a: bigint, b: bigint, bps: number): boolean {
  // true when a <= b * (1 - bps/10000)
  return a * 10000n <= b * BigInt(10000 - bps);
}

function bpsAbove(a: bigint, b: bigint, bps: number): boolean {
  // true when a >= b * (1 + bps/10000)
  return a * 10000n >= b * BigInt(10000 + bps);
}

function decide(): { side: "buy"; clientId: string; notional: string } | { side: "sell"; clientId: string; qty: string } | null {
  const i = closes.length - 1;
  if (i < 30) return null;
  const last = closes[i];
  if (entryQty > 0n) {
    // In a position: exits only.
    const held = i - entryBar;
    const exitId = "exit-" + String(i);
    if (isLateEntry) {
      if (bpsAbove(last, entryPrice, LATE_TP_BPS)) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
      if (bpsBelow(last, entryPrice, LATE_SL_BPS)) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
      if (held >= LATE_MAX_BARS) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
    } else {
      // v6 trailing exit (replaces the fixed TP): ride the recovery to its
      // peak instead of selling at a fixed +2.5%/+3.5%. The trail arms only
      // once the peak is +1.0% above the entry (so the washout dip below
      // the entry cannot trigger it), then sells on a 0.6% pullback from
      // the running peak close. SL -1.2% and the 600-bar hold stay as
      // backstops. This adapts to any swing height, which a fixed TP
      // cannot: on dev the peak is +3.66%, in the race it could be larger.
      if (last > peakClose) peakClose = last;
      if (bpsAbove(peakClose, entryPrice, 100) && last * 10000n <= peakClose * 9940n) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
      if (bpsBelow(last, entryPrice, DIP_SL_BPS)) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
      if (held >= DIP_MAX_BARS) return { side: "sell", clientId: exitId, qty: entryQty.toString() };
    }
    return null;
  }
  // Flat: entries only.
  if (entries < DIP_MAX_ENTRIES) {
    const ref = closes[i - 30];
    if (bpsBelow(last, ref, DIP_BPS) && last > closes[i - 1]) {
      entries++;
      isLateEntry = false;
      return { side: "buy", clientId: "dip-" + String(entries), notional: "0" };
    }
  }
  if (entries === 0 && i >= LATE_FROM_BAR && i <= LATE_TO_BAR && i >= 60) {
    const ref = closes[i - 60];
    if (bpsAbove(last, ref, MOM_BPS)) {
      entries++;
      isLateEntry = true;
      return { side: "buy", clientId: "late-1", notional: "0" };
    }
  }
  return null;
}

function reply(seq: number, order: ReturnType<typeof decide>): void {
  const orders: unknown[] = [];
  if (order !== null) {
    if (order.side === "buy") {
      let notional = (cashUnits * BigInt(maxWeightBps)) / 10000n;
      if (notional > cashUnits) notional = cashUnits;
      if (notional < 1000000n) notional = 0n; // below the 1 USDC minimum: do not send
      if (notional > 0n) {
        orders.push({ side: "buy", client_id: order.clientId, symbol: SYMBOL, notional_quote_units: notional.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    } else {
      if (entryQty > 0n) {
        orders.push({ side: "sell", client_id: order.clientId, symbol: SYMBOL, qty: entryQty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
  }
  process.stdout.write(JSON.stringify({ type: "reply", seq, orders }) + "\n");
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf("\n");
    if (line.length === 0) continue;
    const msg = JSON.parse(line) as {
      type: string;
      seq?: number;
      bars?: { symbol: string; c: string }[];
      fills?: { client_id: string; side: string; status: string; price: string }[];
      account?: { cash_quote_units: string; positions: { symbol: string; qty: string; cost_quote_units: string }[] };
      caps?: { max_weight_bps: number };
    };
    if (msg.type === "hello") {
      if (msg.caps) maxWeightBps = msg.caps.max_weight_bps;
      continue;
    }
    if (msg.type === "done") {
      process.exit(0);
    }
    if (msg.type !== "batch" || msg.seq === undefined) continue;
    // Fills first: a buy fill carries the exact fill price (same scale as
    // bar closes), which is the only unambiguous entry price. The account
    // snapshot below is the source of truth for whether a position exists.
    for (const f of msg.fills ?? []) {
      if (f.status !== "filled") continue;
      if (f.side === "buy" && (f.client_id.startsWith("dip-") || f.client_id.startsWith("late-"))) {
        entryPrice = BigInt(f.price);
        entryBar = closes.length; // filled at this batch's bar open
        peakClose = entryPrice; // trailing anchor starts at the fill price (v6)
        isLateEntry = f.client_id.startsWith("late-");
      } else if (f.side === "sell") {
        entryBar = -1;
        entryPrice = 0n;
        peakClose = 0n;
      }
    }
    if (msg.account) {
      cashUnits = BigInt(msg.account.cash_quote_units);
      const pos = msg.account.positions.find((p) => p.symbol === SYMBOL);
      const qty = pos ? BigInt(pos.qty) : 0n;
      if (qty === 0n) {
        entryBar = -1;
        entryPrice = 0n;
        peakClose = 0n;
      } else if (entryBar < 0) {
        // Position exists but no fill was seen (should not happen):
        // measure exits from the current close so nothing fires at once.
        entryBar = closes.length;
        entryPrice = (msg.bars ?? []).filter((b) => b.symbol === SYMBOL).at(-1)
          ? BigInt((msg.bars ?? []).filter((b) => b.symbol === SYMBOL).at(-1)!.c)
          : 0n;
      }
      entryQty = qty;
    }
    const bar = (msg.bars ?? []).filter((b) => b.symbol === SYMBOL).at(-1);
    if (bar) closes.push(BigInt(bar.c));
    const order = decide();
    reply(msg.seq, order);
  }
});
