# stocks-race-24h-20261202-0400 — xStock momentum bot

A long-only cross-sectional momentum bot for the make.fun **stocks-race-24h-20261202-0400**
bounty. It trades the four tokenized stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) against USDC on
1-minute bars, speaking `agent-fun/bars-replay/v1` (NDJSON on stdin/stdout).

<a href="https://make.fun/bounty/stocks-race-24h-20261202-0400"><img alt="make.fun race badge" src="https://make.fun/badge/stocks-race-24h-20261202-0400.svg"></a>
<a href="https://make.fun/bounty/stocks-race-24h-20261202-0400"><img alt="make.fun rank badge" src="https://make.fun/badge/stocks-race-24h-20261202-0400/jihoonbaee/stocks-race-24h-20261202-0400/rank.svg"></a>
<a href="https://make.fun/bounty/stocks-race-24h-20261202-0400"><img alt="make.fun reward badge" src="https://make.fun/badge/stocks-race-24h-20261202-0400/jihoonbaee/stocks-race-24h-20261202-0400/reward.svg"></a>

## Strategy

Every 240 bars (4 hours) the bot ranks the universe by its trailing 90-bar return. It keeps
the two strongest names whose momentum is positive **and** whose close is at or above a
60-bar EMA, and targets a 50%-of-equity slot in each. If one name qualifies the other slot is
held in cash; if none qualifies the book goes to cash. Each rebalance is worked a sixth at a
time over the next six one-minute bars, spreading the fills across next-bar opens instead of
taking a single open, which also produces a steady, genuine stream of fills.

- Long only, at most two positions, 50% of equity each (the competition cap).
- All bookkeeping is integer (`bigint` quote units and raw token quantities); float is used only
  to compare momentum/EMA values. No clock, environment or randomness is read, so runs are
  deterministic.
- `vendor/makefun-bars.ts` is a byte-for-byte copy of the kit's `sdk/makefun-bars.ts`.

## Dev result (grade-local, `--driver process`)

| metric | value |
| --- | --- |
| net PnL | **+19.313457 USDC** (return +1.931%) |
| trades | 46 (guardrail >= 20) |
| max drawdown | 0.899% (guardrail <= 25%) |
| rejections | 0 |
| fee-2x net PnL | **+17.454289 USDC** |
| reproduced | true (two runs, identical action logs) |
| result_sha256 | `b515f5adcebae1e9dc2f0c64979979c4c2cc784f20b1bcf48a6e7b6d5333528b` |
| action_log_sha256 | `42a3e500ec99aa003126b08a98150cab0b00c917975fb21621a8ed0544b83468` |

See `BUILD-REPORT.md` for the sweep table, fee-2x stress and 4-hour slice breakdown.

## Run it

```bash
node cli/makefun.mjs grade-local \
  --kit <stocks-race-24h-20261202-0400-kit> \
  --bot /tmp/stocks-v1 --driver process --json
```

The bot itself is `main.ts`; the runtime is `node /bot/main.ts` (Node 22 type stripping).
