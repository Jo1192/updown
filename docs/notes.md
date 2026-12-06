# docs/ — Catatan riset & keputusan

- Laporan prep: `../prep/w1-rules.md` (aturan & bounty), `../prep/w2-tech.md`
  (teknis pm-AMM), `../prep/w3-concepts.md` (konsep produk), `../prep/w4-toolchain.md`
  (toolchain + kerangka repo). Sintesis: `../PREP.md`.
- Keputusan arsitektur: `docs/adr-001-anchor-vs-web3js.md` — Opsi A: TANPA program
  Anchor sendiri; frontend pakai @pm-amm/sdk (TS) + @solana/web3.js; keeper
  off-chain (Node CJS) untuk buat/resolve market via Pyth; indexer off-chain
  untuk poin/leaderboard.
- Konsep yang direkomendasikan: **LIGA** (Market of the Day + leaderboard +
  referral), mesin trade = UPDOWN. Detail: `../prep/w3-concepts.md`.
- Tenggat kerja: submit sebelum **5 Des 2026 21:00 UTC (6 Des 04:00 WIB)** —
  tanggal dari 4 sumber sekunder (W1); jam hanya dari KuCoin; verifikasi live.
