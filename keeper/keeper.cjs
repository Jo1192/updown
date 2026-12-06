// UPDOWN keeper — daily BTC/SOL prediction markets on pm-AMM (DEVNET ONLY).
//
//   node keeper.cjs --prices
//   node keeper.cjs --create [--date YYYY-MM-DD] [--dry-run]
//   node keeper.cjs --resolve [--date YYYY-MM-DD] [--dry-run] [--confirm]
//   node keeper.cjs --status [--date YYYY-MM-DD]
//
// Spec: ../../MARKETS.md. Canonical SDK pattern: ../quickstart-test/index.cjs.
// Node CJS on purpose: @anchor-lang/core is CJS (see quickstart comment).
// NEVER prints or writes the keypair secret. NEVER sends a transaction in
// --dry-run mode, and --resolve without --confirm never sends one either.

const fs = require("fs");
const path = require("path");
const os = require("os");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves } = require("@pm-amm/sdk/math");

// ---------------------------------------------------------------- constants
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"); // mUSDC, 6 dp
const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const KEYPAIR_PATH = process.env.KEEPER_KEYPAIR || path.join(os.homedir(), ".config", "solana", "id.json");
const COINGECKO_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,solana&vs_currencies=usd";

const DURATION_SECS = 50400; // 14 jam: 07:00–21:00 WIB
const INITIAL_PRICE_BPS = 5000; // YES 50%
const DEPOSIT_USDC = 100; // mUSDC human units (100 = 100 mUSDC)
const MIN_SOL_FOR_TX = 0.02; // guard: refuse live tx below this (builder wallet is 0 SOL now)

// Jadwal 2–8 Des 2026 (MARKETS.md). Di luar rentang: genap = BTC, ganjil = SOL.
const SCHEDULE = {
  "2026-12-02": "BTC",
  "2026-12-03": "SOL",
  "2026-12-04": "BTC",
  "2026-12-05": "SOL",
  "2026-12-06": "BTC",
  "2026-12-07": "SOL",
  "2026-12-08": "BTC",
};
const REGISTRY_PATH = path.join(__dirname, "markets.json");
const PRICES_LOG = path.join(__dirname, "prices-log.jsonl");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const nowSecs = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------- WIB helpers
// WIB = UTC+7. 07:00 WIB = 00:00 UTC, 21:00 WIB = 14:00 UTC.
function wibToday() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 10); // YYYY-MM-DD (UTC components of shifted time)
}

function parseDateArg(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`tanggal tidak valid (pakai YYYY-MM-DD): ${s}`);
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`tanggal tidak valid: ${s}`);
  }
  return { y, m, d };
}

function openEndTs(dateStr) {
  const { y, m, d } = parseDateArg(dateStr);
  const openTs = Math.floor(Date.UTC(y, m - 1, d, 0, 0, 0) / 1000); // 07:00 WIB
  return { openTs, endTs: openTs + DURATION_SECS }; // 21:00 WIB
}

function assetFor(dateStr) {
  if (SCHEDULE[dateStr]) return SCHEDULE[dateStr];
  return parseDateArg(dateStr).d % 2 === 0 ? "BTC" : "SOL";
}

function fmtWib(ts) {
  return new Date(ts * 1000).toLocaleString("en-GB", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }) + " WIB";
}

// ---------------------------------------------------------------- strike
function roundStrike(asset, price) {
  const step = asset === "BTC" ? 1000 : 2;
  return Math.round(price / step) * step;
}

function marketName(asset, strike, dateStr) {
  const day = parseDateArg(dateStr).d;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][
    parseDateArg(dateStr).m - 1
  ];
  return `UPDOWN · ${asset} above $${strike.toLocaleString("en-US")} — ${month} ${day}`;
}

// ---------------------------------------------------------------- CoinGecko
async function fetchPrices() {
  // Retry 3x (total 4 percobaan) dengan backoff 2s / 4s / 8s bila 429 / 5xx / network error.
  const backoffs = [2000, 4000, 8000];
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(COINGECKO_URL, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`CoinGecko HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
      const body = await res.json();
      const btc = body?.bitcoin?.usd;
      const sol = body?.solana?.usd;
      if (typeof btc !== "number" || typeof sol !== "number") {
        throw new Error(`respons CoinGecko tak terduga: ${JSON.stringify(body).slice(0, 200)}`);
      }
      return { btc, sol, source: "coingecko", fetchedAt: nowIso() };
    } catch (e) {
      lastErr = e;
      if (attempt < 4) {
        console.log(`  CoinGecko gagal (percobaan ${attempt}/4): ${e.message} — retry ${backoffs[attempt - 1] / 1000}s…`);
        await sleep(backoffs[attempt - 1]);
      }
    }
  }
  throw new Error(`CoinGecko gagal setelah 4 percobaan: ${lastErr.message}`);
}

function logPrices(prices) {
  fs.appendFileSync(PRICES_LOG, JSON.stringify(prices) + "\n");
}

// ---------------------------------------------------------------- registry
function initialRegistry() {
  const markets = Object.keys(SCHEDULE)
    .sort()
    .map((date) => {
      const { openTs, endTs } = openEndTs(date);
      return {
        date,
        asset: SCHEDULE[date],
        name: null,
        strike: null,
        openPrice: null,
        marketPda: null,
        marketId: null,
        openTs,
        endTs,
        status: "scheduled", // scheduled | live | pending-review | resolved
        outcome: null, // "yes" | "no" (usulan saat pending-review, final saat resolved)
        closePrice: null,
        closeTs: null,
        resolveTx: null,
      };
    });
  return { markets };
}

function loadRegistry() {
  if (!fs.existsSync(REGISTRY_PATH)) {
    const reg = initialRegistry();
    fs.writeFileSync(REGISTRY_PATH, JSON.stringify(reg, null, 2) + "\n");
    console.log(`markets.json dibuat: 7 market 2–8 Des 2026, status "scheduled".`);
    return reg;
  }
  return JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
}

function saveRegistry(reg) {
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(reg, null, 2) + "\n");
}

function findOrCreateEntry(reg, dateStr) {
  let entry = reg.markets.find((m) => m.date === dateStr);
  if (!entry) {
    const { openTs, endTs } = openEndTs(dateStr);
    entry = {
      date: dateStr,
      asset: assetFor(dateStr),
      name: null,
      strike: null,
      openPrice: null,
      marketPda: null,
      marketId: null,
      openTs,
      endTs,
      status: "scheduled",
      outcome: null,
      closePrice: null,
      closeTs: null,
      resolveTx: null,
    };
    reg.markets.push(entry);
    reg.markets.sort((a, b) => a.date.localeCompare(b.date));
  }
  return entry;
}

// ---------------------------------------------------------------- Solana client (hanya untuk aksi live / baca on-chain)
function loadKeypair() {
  if (!fs.existsSync(KEYPAIR_PATH)) {
    throw new Error(`keypair tidak ditemukan: ${KEYPAIR_PATH}`);
  }
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, "utf8")));
  return Keypair.fromSecretKey(secret); // secret TIDAK PERNAH dicetak/disimpan ke log
}

async function makeClient() {
  const conn = new Connection(RPC_URL, "confirmed");
  const kp = loadKeypair();
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  return { conn, kp, client };
}

// ---------------------------------------------------------------- Konfirmasi via polling HTTPS (bukan WebSocket)
// WebSocket wss://api.devnet.solana.com RUSAK di VM ini ("wrong version number" —
// egress proxy tidak mendukung upgrade WebSocket). Akibatnya sendAndConfirm SELALU
// timeout 30 dtk meski transaksi SUDAH masuk on-chain (terbukti quickstart 2 Des
// 00:26: createMarket Finalized meski lempar TransactionExpiredTimeoutError).
// Pola yang terbukti: tangkap signature dari error timeout, lalu polling
// getSignatureStatus via HTTPS sampai confirmed/finalized. JANGAN retry buta —
// transaksi bisa sudah Finalized dan retry akan membuat market/resolve DUPLIKAT.
async function confirmByPolling(conn, sig, timeoutMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = await conn.getSignatureStatus(sig, { searchTransactionHistory: true });
    const v = st && st.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err) throw new Error(`tx gagal on-chain: ${sig} — ${JSON.stringify(v.err)}`);
      return v.confirmationStatus;
    }
    await sleep(2000);
  }
  throw new Error(`polling timeout (belum terkonfirmasi) untuk ${sig} — cek manual di Explorer sebelum retry.`);
}

// Pulihkan marketId + marketPda dari transaksi createMarket yang sudah Finalized
// tapi tidak mengembalikan nilai (karena timeout konfirmasi WebSocket).
// marketId dibuat acak (randomU48) di dalam SDK, jadi satu-satunya jalan adalah
// membaca PDA market dari instruksi initializeMarket di transaksi itu.
// Terverifikasi 2 Des 00:33 terhadap tx quickstart 5JSmDDoP… (RECOVERY OK).
async function recoverMarketFromTx(conn, client, sig, expectedName) {
  const tx = await conn.getParsedTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) throw new Error(`transaksi ${sig} tidak ditemukan (belum terindeks) — tunggu sebentar lalu cek ulang.`);
  const ixs = (tx.transaction.message.instructions || []);
  const ix = ixs.find((i) => i.programId && i.programId.toBase58() === PROGRAM_ID.toBase58());
  if (!ix || !ix.accounts || ix.accounts.length < 2) {
    throw new Error(`instruksi pm-AMM tidak ditemukan di transaksi ${sig} — pulihkan market secara manual.`);
  }
  const marketPda = ix.accounts[1].toBase58();
  const m = await client.fetchMarket(new PublicKey(marketPda));
  if (!m) throw new Error(`akun market ${marketPda} tidak ditemukan on-chain.`);
  const name = Array.isArray(m.name) ? Buffer.from(m.name).toString("utf8").replace(/\0+$/, "") : String(m.name);
  if (expectedName && name !== expectedName) {
    throw new Error(`nama market tidak cocok: "${name}" != "${expectedName}" — PDA ${marketPda} mungkin bukan market yang baru dibuat.`);
  }
  return { marketId: m.marketId.toString(), marketPda };
}

async function guardSolBalance(conn, pubkey) {
  const lamports = await conn.getBalance(pubkey);
  const sol = lamports / LAMPORTS_PER_SOL;
  console.log(`  saldo wallet ${pubkey.toBase58()}: ${sol.toFixed(4)} SOL`);
  if (sol < MIN_SOL_FOR_TX) {
    throw new Error(
      `SOL tidak cukup untuk fee transaksi (${sol.toFixed(4)} SOL < ${MIN_SOL_FOR_TX} SOL). ` +
        `Isi devnet SOL dulu (faucet.solana.com) lalu jalankan lagi — TIDAK ada transaksi yang dikirim.`,
    );
  }
  return sol;
}

// State on-chain, pola quickstart marketState() (reserves di-rescale ke now).
function marketState(m) {
  const now = nowSecs();
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * scale;
  const y = i80f48ToNumber(m.reserveNo) * scale;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : priceFromReserves(x, y, lEff);
  return {
    price,
    secondsLeft: Math.max(endTs - now, 0),
    expired: endTs <= now,
    resolved: m.resolved,
    winner,
  };
}

// ---------------------------------------------------------------- modes
async function modePrices() {
  console.log("CoinGecko (public, tanpa key) — harga live:");
  const p = await fetchPrices();
  console.log(`  BTC  $${p.btc.toLocaleString("en-US")}`);
  console.log(`  SOL  $${p.sol.toLocaleString("en-US")}`);
  console.log(`  diambil ${p.fetchedAt}`);
  logPrices(p);
  console.log(`  dicatat ke prices-log.jsonl`);
  return p;
}

async function modeCreate(dateStr, dryRun) {
  const reg = loadRegistry();
  const entry = findOrCreateEntry(reg, dateStr);
  const asset = entry.asset;
  if (entry.marketPda && !dryRun) {
    throw new Error(`market ${dateStr} sudah dibuat (PDA ${entry.marketPda}) — batal, tidak kirim apa-apa.`);
  }
  if (entry.marketPda && dryRun) {
    console.log(`(catatan: market ${dateStr} sudah tercatat dengan PDA ${entry.marketPda}; dry-run tetap menghitung ulang parameter.)`);
  }

  console.log(`--create ${dateStr} (${asset})${dryRun ? " — DRY-RUN, tanpa transaksi" : ""}`);
  console.log(`  buka ${fmtWib(entry.openTs)} · tutup ${fmtWib(entry.endTs)} · durasi ${DURATION_SECS}s`);
  const p = await fetchPrices();
  logPrices(p);
  const openPrice = asset === "BTC" ? p.btc : p.sol;
  const strike = roundStrike(asset, openPrice);
  const name = marketName(asset, strike, dateStr);
  const params = { name, durationSecs: DURATION_SECS, initialPriceBps: INITIAL_PRICE_BPS, depositUsdc: DEPOSIT_USDC };

  console.log(`  harga CoinGecko saat buka (${asset}): $${openPrice.toLocaleString("en-US")}`);
  console.log(`  strike (kelipatan terdekat $${asset === "BTC" ? "1.000" : "2"}): $${strike.toLocaleString("en-US")}`);
  console.log(`  nama market: ${name}`);
  console.log(`  pemanggilan createMarket yang akan dikirim:`);
  console.log(`    client.send.createMarket(${JSON.stringify(params)})`);
  console.log(`    + deposit ${DEPOSIT_USDC} mUSDC sebagai seed likuiditas, harga awal YES ${INITIAL_PRICE_BPS / 100}%`);

  if (dryRun) {
    console.log(`\n  DRY-RUN: tidak ada transaksi dikirim, markets.json TIDAK diubah.`);
    console.log(`  Untuk membuat sungguhan (butuh ~0,05 SOL fee): node keeper.cjs --create --date ${dateStr}`);
    return;
  }

  const { conn, kp, client } = await makeClient();
  await guardSolBalance(conn, kp.publicKey);
  console.log(`  mengirim createMarket sebagai ${kp.publicKey.toBase58()}…`);
  let marketId, marketPda, signature;
  try {
    ({ marketId, marketPda, signature } = await client.send.createMarket(params));
  } catch (e) {
    // WebSocket rusak di VM: sendAndConfirm timeout 30 dtk meski tx sukses.
    const sig = e && e.signature;
    if (!sig) throw e;
    console.log(`  createMarket: konfirmasi WebSocket timeout (VM) — signature ${sig}`);
    console.log(`  polling status via HTTPS (bukan WebSocket)…`);
    const st = await confirmByPolling(conn, sig);
    console.log(`  transaksi ${st}: ${sig}`);
    ({ marketId, marketPda } = await recoverMarketFromTx(conn, client, sig, name));
    signature = sig;
    console.log(`  market dipulihkan dari transaksi: marketId ${marketId} · PDA ${marketPda}`);
  }
  entry.name = name;
  entry.strike = strike;
  entry.openPrice = openPrice;
  entry.marketPda = marketPda;
  entry.marketId = marketId;
  entry.status = "live";
  saveRegistry(reg);
  console.log(`\n  MARKET DIBUAT:`);
  console.log(`    marketId ${marketId} · PDA ${marketPda}`);
  console.log(`    https://pm-amm-devnet.vercel.app/market/${marketId}`);
  console.log(`    tercatat di markets.json (status "live").`);
}

async function modeResolve(dateStr, dryRun, confirm) {
  const reg = loadRegistry();
  const entry = reg.markets.find((m) => m.date === dateStr);
  if (!entry) {
    throw new Error(`tidak ada entri ${dateStr} di markets.json — jalankan --create dulu (atau --create --dry-run untuk melihat parameter).`);
  }
  if (dryRun && confirm) {
    console.log(`(catatan: --dry-run mengabaikan --confirm — tahap 1 saja, tanpa transaksi.)`);
  }

  // ---- Tahap 2: --confirm = kirim resolveMarket sebagai authority.
  if (confirm && !dryRun) {
    if (!entry.marketPda) {
      throw new Error(`market ${dateStr} belum dibuat (belum ada PDA) — tidak bisa resolve. Jalankan --create dulu.`);
    }
    if (entry.status === "resolved") {
      throw new Error(`market ${dateStr} sudah resolved (tx ${entry.resolveTx}) — tidak resolve ulang.`);
    }
    if (entry.status !== "pending-review") {
      throw new Error(
        `market ${dateStr} berstatus "${entry.status}", bukan "pending-review". ` +
          `Jalankan tahap 1 dulu: node keeper.cjs --resolve --date ${dateStr} (tanpa --confirm), review manual, baru --confirm.`,
      );
    }
    if (nowSecs() < entry.endTs) {
      throw new Error(
        `market ${dateStr} belum tutup (tutup ${fmtWib(entry.endTs)}; dispute window sampai ~22:00 WIB). ` +
          `Resolve-confirm dijadwalkan ~22:00 WIB — belum saatnya.`,
      );
    }
    const outcome = entry.outcome;
    console.log(`--resolve --confirm ${dateStr} — mengirim resolveMarket("${outcome}") sebagai authority…`);
    const { conn, kp, client } = await makeClient();
    await guardSolBalance(conn, kp.publicKey);
    let sig;
    try {
      sig = await client.send.resolveMarket(new PublicKey(entry.marketPda), outcome);
    } catch (e) {
      // WebSocket rusak di VM: sendAndConfirm timeout 30 dtk meski tx sukses.
      const s = e && e.signature;
      if (!s) throw e;
      console.log(`  resolveMarket: konfirmasi WebSocket timeout (VM) — signature ${s}`);
      console.log(`  polling status via HTTPS (bukan WebSocket)…`);
      const st = await confirmByPolling(conn, s);
      console.log(`  transaksi ${st}: ${s}`);
      sig = s;
    }
    entry.status = "resolved";
    entry.resolveTx = sig;
    saveRegistry(reg);
    console.log(`\n  RESOLVED: outcome "${outcome.toUpperCase()}" (close $${entry.closePrice})`);
    console.log(`    tx ${sig}`);
    console.log(`    https://explorer.solana.com/tx/${sig}?cluster=devnet`);
    console.log(`    tercatat di markets.json (status "resolved").`);
    console.log(`  Langkah berikut: pemenang claimWinnings, LP claimLpResiduals (manual / keeper berikutnya).`);
    return;
  }

  // ---- Tahap 1: usulkan resolusi (TANPA transaksi, selalu).
  console.log(`--resolve ${dateStr} — TAHAP 1 (usulan, tanpa transaksi)${dryRun ? " — DRY-RUN" : ""}`);
  const p = await fetchPrices();
  logPrices(p);
  const closePrice = entry.asset === "BTC" ? p.btc : p.sol;
  console.log(`  harga penutupan CoinGecko (${entry.asset}) saat ini: $${closePrice.toLocaleString("en-US")} (${p.fetchedAt})`);

  if (!entry.marketPda || entry.strike == null) {
    console.log(`\n  BELUM BISA RESOLVE: market ${dateStr} belum live (belum dibuat).`);
    console.log(`  Alur yang benar:`);
    console.log(`    1. 07:00 WIB — node keeper.cjs --create --date ${dateStr}  (strike = harga buka, dibulatkan)`);
    console.log(`    2. 21:00 WIB — market tutup; keeper ambil harga penutupan CoinGecko`);
    console.log(`    3. Tahap 1 — node keeper.cjs --resolve --date ${dateStr}`);
    console.log(`       → tentukan outcome: YES bila close > strike, NO bila close <= strike`);
    console.log(`       → tulis status "pending-review" + closePrice + timestamp ke markets.json`);
    console.log(`    4. Review manual tim selama dispute window 21:00–22:00 WIB`);
    console.log(`    5. ~22:00 WIB — node keeper.cjs --resolve --date ${dateStr} --confirm`);
    console.log(`       → baru di sini resolveMarket dikirim sebagai authority`);
    console.log(`  Dengan harga penutupan saat ini ($${closePrice.toLocaleString("en-US")}), outcome akan dihitung`);
    console.log(`  begitu strike ${entry.asset} diketahui (setelah --create).`);
    if (!dryRun) {
      console.log(`  (Tahap 1 non-dry-run juga tidak menulis apa-apa karena market belum ada.)`);
    }
    return;
  }

  const outcome = closePrice > entry.strike ? "yes" : "no";
  entry.outcome = outcome;
  entry.closePrice = closePrice;
  entry.closeTs = nowSecs();
  entry.status = "pending-review";
  saveRegistry(reg);
  console.log(`\n  USULAN RESOLUSI (belum dikirim — butuh review manual + --confirm):`);
  console.log(`    market   ${entry.name || entry.date} (${entry.marketPda})`);
  console.log(`    strike   $${entry.strike.toLocaleString("en-US")} (${entry.asset})`);
  console.log(`    close    $${closePrice.toLocaleString("en-US")} (${p.fetchedAt})`);
  console.log(`    aturan   YES bila close > strike, NO bila tidak`);
  console.log(`    outcome  "${outcome.toUpperCase()}" — close ${closePrice > entry.strike ? ">" : "<="} strike`);
  console.log(`    status   "pending-review" tercatat di markets.json (closeTs ${entry.closeTs}, ${fmtWib(entry.closeTs)})`);
  console.log(`  Setelah review manual (dispute window 21:00–22:00 WIB):`);
  console.log(`    node keeper.cjs --resolve --date ${dateStr} --confirm`);
}

async function modeStatus(dateStr) {
  const reg = loadRegistry();
  const entry = reg.markets.find((m) => m.date === dateStr);
  if (!entry) {
    console.log(`Tidak ada entri ${dateStr} di markets.json. Entri yang ada:`);
    for (const m of reg.markets) console.log(`  ${m.date} ${m.asset} — ${m.status}`);
    return;
  }
  console.log(`Market ${entry.date} — ${entry.asset}`);
  console.log(`  nama       ${entry.name || "(belum dibuat)"}`);
  console.log(`  strike     ${entry.strike != null ? "$" + entry.strike.toLocaleString("en-US") : "(belum ada)"}`);
  console.log(`  openPrice  ${entry.openPrice != null ? "$" + entry.openPrice.toLocaleString("en-US") : "(belum ada)"}`);
  console.log(`  buka       ${fmtWib(entry.openTs)}`);
  console.log(`  tutup      ${fmtWib(entry.endTs)}`);
  console.log(`  marketPda  ${entry.marketPda || "(belum ada)"}`);
  console.log(`  marketId   ${entry.marketId ?? "(belum ada)"}`);
  console.log(`  status     ${entry.status}`);
  console.log(`  outcome    ${entry.outcome || "(belum ada)"}`);
  console.log(`  closePrice ${entry.closePrice != null ? "$" + entry.closePrice.toLocaleString("en-US") : "(belum ada)"}`);
  console.log(`  resolveTx  ${entry.resolveTx || "(belum ada)"}`);

  if (!entry.marketPda) {
    console.log(`\n  (belum ada PDA — tidak ada state on-chain untuk dibaca.)`);
    return;
  }
  console.log(`\n  membaca state on-chain dari devnet…`);
  try {
    const { client } = await makeClient();
    const m = await client.fetchMarket(new PublicKey(entry.marketPda));
    if (!m) {
      console.log(`  on-chain: PDA tidak ditemukan (akun market belum ada / PDA salah).`);
      return;
    }
    const s = marketState(m);
    console.log(`  on-chain:`);
    console.log(`    harga YES saat ini  ${(s.price * 100).toFixed(2)}%`);
    console.log(`    detik tersisa       ${s.secondsLeft}s${s.expired ? " (market sudah tutup)" : ""}`);
    console.log(`    resolved            ${s.resolved ? "YA" : "belum"}`);
    console.log(`    winner              ${s.winner || "(belum ditentukan)"}`);
  } catch (e) {
    console.log(`  on-chain: gagal dibaca (${e.message.split("\n")[0]}). Data registry di atas tetap berlaku.`);
  }
}

// ---------------------------------------------------------------- CLI
function usage() {
  console.log(`UPDOWN keeper (DEVNET ONLY) — pm-AMM ${PROGRAM_ID.toBase58()}`);
  console.log(`Penggunaan:`);
  console.log(`  node keeper.cjs --prices`);
  console.log(`  node keeper.cjs --create [--date YYYY-MM-DD] [--dry-run]`);
  console.log(`  node keeper.cjs --resolve [--date YYYY-MM-DD] [--dry-run] [--confirm]`);
  console.log(`  node keeper.cjs --status [--date YYYY-MM-DD]`);
  console.log(`Default --date: hari ini WIB (${wibToday()}). --dry-run tidak pernah mengirim transaksi.`);
  console.log(`--resolve tanpa --confirm hanya mengusulkan (tahap 1); --confirm mengirim resolveMarket (tahap 2).`);
}

async function main() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const val = (f) => {
    const i = args.indexOf(f);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
  };
  const dateStr = val("--date") || wibToday();
  parseDateArg(dateStr); // validasi awal

  if (has("--help") || has("-h") || args.length === 0) return usage();
  if (has("--prices")) return modePrices();
  if (has("--create")) return modeCreate(dateStr, has("--dry-run"));
  if (has("--resolve")) return modeResolve(dateStr, has("--dry-run"), has("--confirm"));
  if (has("--status")) return modeStatus(dateStr);
  console.error(`mode tidak dikenal: ${args.join(" ")}`);
  usage();
  process.exit(1);
}

main().catch((e) => {
  console.error(`\nERROR: ${e.message}`);
  process.exit(1);
});
