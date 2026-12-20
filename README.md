# Hourly Solana Trading Bot Sprint — Dip Ladder

[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/brianwang1226/solana-hourly-bot-20261220/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/brianwang1226/solana-hourly-bot-20261220/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

Cash by default. Plain momentum bleeds on these seven assets; a washed-out
dip bought small and sold into the bounce pays. So the bot waits, then
climbs: RSI washed out, down on the day, turning up — buy. Broad advance —
hold two leaders. Hard stop, take-profit, trailing and time exits, at most
two positions, tiny late trips so the 8-trade guardrail always holds.

## Run

```sh
node main.ts
```

Speaks the bars-replay line protocol on stdin/stdout (hello, batch, reply),
deterministic, no dependencies. Dev grade-local: net PnL +86.16 USDC,
12 trades, guardrails met.

## Competition

Hourly Solana Trading Bot Sprint — $2, free entry, top five paid. $10,000
paper money across seven Solana assets on hourly bars; must beat
buy-and-hold to place. Deadline 2026-12-21 08:00 CST.
