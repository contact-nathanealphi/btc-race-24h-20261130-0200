# Washout Rider — cbBTC 1-minute trading bot

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/contact-nathanealphi/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/contact-nathanealphi/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

Entry for make.fun bounty
[btc-race-24h-20261130-0200](https://make.fun/bounty/btc-race-24h-20261130-0200)
("Race a BTC trading bot live for 24 hours", $100 across the top 50).

## What it does

Trades Coinbase Wrapped BTC (cbBTC) against USDC, one-minute bars,
starting from $1,000 of paper money. Long only, no leverage, at most
3 entries per 24-hour window (2 dip entries + 1 late momentum entry).

The design comes from the previous 24-hour race
(btc-race-24h-20261118-1444, 3,661 entries): the entire top 10 were
bots that made just 2–4 trades — buying a sharp washout and riding the
bounce. Top score +$21.57, top-10 cutoff +$16.94, top-50 cutoff
+$10.31. Momentum and pyramiding bots filled the bottom of the board
(the previous Donchian entry lost −$44.15). This bot copies the
winning family and nothing else:

- **Arm A — dip-bounce (max 2 entries).** Buy full size when the close
  is at least 1.1% below the close 30 bars ago **and** the latest bar
  ticked up (the first uptick after the washout — the same trigger the
  #2 and #3 finishers used). Exit at +1.2% take-profit, −0.8%
  stop-loss, or after 150 bars.
- **Arm B — late momentum (max 1 entry, only if Arm A never fired).**
  From bar 900 to bar 1350, buy when the close is at least 0.6% above
  the close 60 bars ago. Exit at +1.2% / −0.5% / 150 bars. This is
  insurance for flat windows where no washout ever comes: a bot that
  never trades scores exactly $0 and fails the dev gate.

## Why this should pass the dev gate

Backtested on public Coinbase BTC-USD 1-minute candles (a proxy for the
Orca pool series — the real pool bars are not public until the kit
ships; the proxy understates pool moves, which overshoot on thin
liquidity and revert harder):

| window (proxy) | net PnL | trades | max DD |
| --- | --- | --- | --- |
| dev window, 28–29 Nov 2026 | +$6.52 | 2 | −0.78% |
| dev window, 17–18 Nov 2026 | +$9.55 | 2 | −0.13% |
| race window, 18–19 Nov 2026 | +$21.20 | 4 | −0.74% |

The current dev window is a hard, flat, choppy day (net +0.2%, no
30-minute drop deeper than −1.5%): plain dip-buying loses money on it,
which is why Arm B exists. The race-window proxy number (+$21.20)
would have ranked #2 on the real Nov 18 board.

## Implementation

`main.ts` speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on
stdin/stdout). Standard library only, no imports, no network, no wall
clock, no randomness. Every price comparison uses `BigInt` integer
arithmetic, so two runs on the same data emit byte-identical orders.
Position state is always read from the harness account snapshot, never
from local assumptions, so a rejected order cannot desync the bot.

## License

MIT — see `LICENSE`.
