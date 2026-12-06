# UPDOWN — Daily BTC/SOL prediction markets on pm-AMM

> **UPDOWN** is a daily YES/NO prediction market for Bitcoin and Solana
> prices, built on the **$PREDICT pm-AMM** on **Solana devnet**.
> One market per day. Guess the price, trade in and out before the close,
> claim if you're right.
>
> Built for the Solana hackathon **"Perps and Prediction Markets"**
> (1–8 Dec 2026). Submission deadline: **Mon 7 Dec 2026 00:00 WIB**
> (Sun 6 Dec 2026 12:00 PM Eastern / 17:00 UTC). KOREKSI 5 Des 2026:
> tanggal 9 Des 04:00 WIB sebelumnya SALAH (pernyataan ETHGlobal).
>
> **Tracks:** Main track + "Best use of the pm-AMM by PREDICT Spark"
> (bounty — $1,000 investment + raise support up to $25,000 on Backable).

## How it works

Every day at 07:00 WIB a single market opens, e.g.
`UPDOWN · BTC above $60,000 — Dec 4`, and closes at 21:00 WIB.

1. **Connect wallet** (Phantom/Backpack, devnet) and **claim the faucet**
   — 1,000 demo mUSDC, free.
2. **Buy YES or NO.** The price comes from the pm-AMM curve,
   P(YES) = Φ((y−x)/L), computed from on-chain reserves — the same curve
   for everyone, moving with every trade. No order book, no market maker.
3. **Sell before the close** at the live market price — the pm-AMM always
   quotes both sides, so a position is never locked in.
4. **After resolve, claim winnings 1:1** — 1 winning token = 1 mUSDC,
   no fee. YES↔NO swaps are free; swaps pay a 2% fee on the USDC leg
   (50% $PREDICT DAO / 50% market creator), enforced by the program.

No league, no points, no leaderboard, no referral — UPDOWN is the
trading engine only, kept deliberately simple.

## Status

- **Devnet only.** No mainnet, no real money. All funds are faucet mUSDC.
- Hackathon build: 1–8 Dec 2026. Markets run 2–8 Dec (see
  `../MARKETS.md` for the daily schedule, strike rules and resolution).
- `@pm-amm/sdk` **0.2.0** installed and approved for use.
- Builder wallet holds 1,000 mUSDC from the faucet (1 Dec 2026);
  SOL for fees is topped up via the devnet faucet as needed.
- **No custom Anchor program.** UPDOWN uses the deployed pm-AMM program
  via the SDK (see `docs/adr-001-anchor-vs-web3js.md`).

## Run the app

Run all commands from `app/` (the Vite config lives there):

```bash
cd app
npm install
npx vite dev      # → http://localhost:5173
npx vite build    # production build (dist/)
```

Requires Node ≥ 20. One copy of `@solana/web3.js` only; the app needs a
`Buffer` polyfill in Vite (already configured).

## Keeper

The keeper is an off-chain Node script (team cron) that creates each
day's market at 07:00 WIB and resolves it at ~22:00 WIB. Usage and
schedule: see [`keeper/README.md`](keeper/README.md).

## Faucet

In-app, or directly:

```bash
curl -X POST https://pm-amm-devnet.vercel.app/api/faucet \
  -H 'Content-Type: application/json' \
  -d '{"wallet":"<your-pubkey>"}'
```

Returns 1,000 mUSDC (+ devnet SOL while the reserve lasts),
1 claim/hour/wallet. Reference app: https://pm-amm-devnet.vercel.app

## Constants

| Item | Value |
|---|---|
| Network | Solana **devnet** only |
| RPC | `https://api.devnet.solana.com` |
| pm-AMM program ID (devnet) | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| mUSDC mint (devnet, 6 decimals) | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| SDK | `@pm-amm/sdk` 0.2.0 |
| Market duration | 14 hours (50,400 s) per day |
| Seed liquidity | 100 mUSDC per market |
| Swap fee | 2% on the USDC leg |

Copy `app/.env.example` → `app/.env` to configure (never commit `.env`
or any keypair).

## Honest disclosure — read this first

- **Resolution is semi-automated, not an on-chain oracle.** The keeper
  reads the closing price from the **CoinGecko public API (off-chain)**,
  then calls `resolveMarket` as market authority after a **1-hour
  dispute window (21:00–22:00 WIB)** and manual team review. Pyth
  devnet price accounts were not usable during validation on 1 Dec 2026
  (BTC/USD account not found, SOL/USD account empty; Hermes live
  endpoint returned 401).
- **The pm-AMM program is unaudited and has a single-key upgrade
  authority** (per official pm-AMM docs). Devnet only — never mainnet
  funds.
- **Traction numbers are honest or absent.** Only real on-chain
  wallets/trades/volume are reported; team test trades are labelled
  and excluded; all volume is labelled devnet/faucet. See
  `../SUBMISSION.md`.

## Docs

- `../PREP.md` — hackathon prep (note: some facts in PREP.md were
  corrected on 1 Dec 2026 — deadline 9 Dec 04:00 WIB, prize pool
  $51,000, main track $50,000 split across 6 places; the corrected
  numbers in this README and `../SUBMISSION.md` are authoritative).
- `../BUILD-LOG.md` — build + validation log (Milestones 1–5).
- `../MARKETS.md` — daily market schedule (2–8 Dec), strike rules,
  keeper resolution.
- `../DEMO-SCRIPT.md` — pitch (≤3 min) and technical (≤5 min) video
  scripts.
- `../SUBMISSION.md` — draft submission text.
- `docs/adr-001-anchor-vs-web3js.md` — architecture decision: no custom
  Anchor program.

## License

MIT. The pm-AMM itself is MIT
(https://github.com/sparkfun-labs/pm-amm); this product follows the
same license.
