# UPDOWN Keeper (DEVNET ONLY)

Keeper Node.js (CommonJS) untuk market harian BTC/SOL di atas pm-AMM devnet.
Spesifikasi: `../../MARKETS.md`. Pola SDK kanonis: `../quickstart-test/index.cjs`.

> ⚠️ **Devnet saja.** Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`,
> mUSDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`, RPC
> `https://api.devnet.solana.com`. Jangan pernah pakai keeper ini di mainnet,
> jangan pernah mencetak/menyalin secret key (`~/.config/solana/id.json`)
> ke file repo, log, atau output.

## Cara pakai

```bash
cd repo/keeper
node keeper.cjs --prices
node keeper.cjs --create [--date YYYY-MM-DD] [--dry-run]
node keeper.cjs --resolve [--date YYYY-MM-DD] [--dry-run] [--confirm]
node keeper.cjs --status [--date YYYY-MM-DD]
```

Default `--date` = hari ini (WIB). `--dry-run` tidak pernah mengirim transaksi.

### `--prices`
Ambil harga live BTC + SOL dari CoinGecko public API (tanpa key), tampilkan,
dan catat ke `prices-log.jsonl`. Retry 3x (total 4 percobaan) dengan backoff
2s / 4s / 8s bila rate-limited (429) atau error 5xx / jaringan.

### `--create`
Buat market hari itu: aset bergantian BTC (2, 4, 6, 8 Des) / SOL (3, 5, 7 Des);
buka 07:00 WIB, tutup 21:00 WIB (`durationSecs` 50400); strike = harga
CoinGecko saat buka, BTC dibulatkan ke kelipatan $1.000 terdekat, SOL ke
kelipatan $2 terdekat; nama `UPDOWN · BTC above $X — Dec N` /
`UPDOWN · SOL above $Y — Dec N`; `initialPriceBps` 5000; `depositUsdc` 100.
Hasilnya dicatat ke `markets.json` (status `"live"`, PDA + marketId).
Dengan `--dry-run`: hitung semua parameter dan tampilkan persis pemanggilan
`client.send.createMarket({...})` yang akan dikirim — tanpa transaksi dan
tanpa mengubah `markets.json`.

Live `--create` menolak jalan bila saldo SOL wallet < 0,02 SOL (biaya ±0,05
SOL/market). Saat ini wallet builder 0 SOL — isi devnet SOL dulu via
https://faucet.solana.com sebelum create sungguhan.

### `--resolve` — dua tahap, pemisahan review manual
- **Tahap 1** (tanpa `--confirm`): ambil harga penutupan CoinGecko, tentukan
  outcome (YES bila close > strike, NO bila tidak), tulis status
  `"pending-review"` + `closePrice` + `closeTs` ke `markets.json`, dan cetak
  usulan resolusi. **Tidak mengirim transaksi.**
- **Tahap 2** (`--confirm`): baru memanggil `client.send.resolveMarket`
  sebagai authority (menolak bila market belum tutup / belum
  `"pending-review"` / sudah resolved), lalu catat `resolveTx` + outcome
  final ke `markets.json` (status `"resolved"`).
- `--dry-run`: jalankan tahap 1 saja, tanpa transaksi (mengabaikan `--confirm`).
- Bila market belum dibuat: tahap 1 menjelaskan alur lengkap dan berhenti
  tanpa transaksi maupun tulisan.

Resolusi ini semi-otomatis (keeper, bukan oracle on-chain) — wajib diungkap
jujur di app + submission, beserta sumber harga dan dispute window.

### `--status`
Tampilkan market hari itu dari `markets.json` + state on-chain bila PDA ada:
harga YES saat ini, detik tersisa, resolved/belum, winner.

## File

| File | Isi |
|---|---|
| `keeper.cjs` | Keeper (satu-satunya skrip) |
| `markets.json` | Registry market (dibuat otomatis saat pertama dipakai: 7 market 2–8 Des, status `"scheduled"`) |
| `prices-log.jsonl` | Log harga CoinGecko (satu JSON per baris) |
| `README.md` | Dokumen ini |

Skema `markets.json`: `{ markets: [ { date, asset, name, strike, openPrice,
marketPda, marketId, openTs, endTs, status, outcome, closePrice, closeTs,
resolveTx } ] }`, status `scheduled | live | pending-review | resolved`.

## Jadwal cron yang disarankan (WIB)

| Waktu | Perintah | Keterangan |
|---|---|---|
| 07:00 harian | `node keeper.cjs --create` | Buat market hari itu (strike dari harga buka) |
| 21:00 harian | `node keeper.cjs --resolve` | Tahap 1: usulkan resolusi (pending-review) |
| ~22:00 harian | `node keeper.cjs --resolve --confirm` | Tahap 2: kirim resolve setelah review manual (dispute window 21:00–22:00) |

Cadangan: bila keeper/cron gagal, resolve manual oleh tim (authority = wallet
builder). Setelah resolve, pemenang `claimWinnings`, LP `claimLpResiduals`.
