# ADR-001 — Tanpa program Anchor sendiri; pakai @pm-amm/sdk (TypeScript)

- **Status:** Diterima (prep, 26 Nov 2026 — berdasarkan riset W2, `../prep/w2-tech.md`)
- **Konteks:** Produk LIGA memakai program pm-AMM $PREDICT yang SUDAH ter-deploy
  di devnet (ID `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, sama di
  mainnet-beta). SDK resmi hanya TypeScript (`@pm-amm/sdk`); tidak ada SDK
  Rust/Python. Program: satu program Anchor, 34 instruksi, kolateral USDC.
- **Keputusan:** Opsi A — TIDAK menulis program Anchor sendiri.
  - Frontend (Vite + React + TS): `@pm-amm/sdk` + `@solana/web3.js` +
    wallet adapter (Phantom/Backpack).
  - Keeper off-chain (script Node CJS, dijalankan tim): buat Market of the Day,
    baca harga Pyth devnet, panggil `resolveMarket` sebagai market authority.
  - Indexer off-chain: baca transaksi on-chain → hitung poin / leaderboard /
    referral (transparan, bisa diverifikasi dari tx).
  - Folder `programs/` tetap kosong (hanya README).
- **Alasan:** program sudah ada + teruji matematis (266 tes) + faucet +
  quickstart resmi; menulis program sendiri dalam 5 hari menambah risiko
  tanpa menambah nilai bounty (yang dinilai: pemakaian pm-AMM sebagai inti).
- **Konsekuensi:** resolusi bersifat semi-otomatis (keeper tim, bukan oracle
  on-chain) — harus dijelaskan JUJUR di submission; dispute window + review
  manual sebagai mitigasi. Bila keeper mati, market tidak resolve — mitigasi:
  keeper dijalankan sebagai cron + resolve manual cadangan oleh tim.
- **Alternatif ditolak:** Opsi B (program pendamping Anchor) — scope terlalu
  besar untuk 5 hari. Client IDL dari nol juga ditolak — SDK resmi sudah ada.
