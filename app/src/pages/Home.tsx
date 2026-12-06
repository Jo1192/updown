// UPDOWN — halaman utama (bahasa Indonesia).
// Prediction market harian BTC/SOL di pm-AMM, Solana devnet saja.
//
// Data harga & posisi dibaca on-chain (read-only client). Trade memakai
// Phantom atau Burner wallet (devnet). Polling harga 20 detik, dijeda saat
// tab hidden, dan diperlambat (backoff) bila RPC devnet melempar 429.
// Resolusi market TIDAK ada di UI — hanya keeper (lihat MARKETS.md).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mapAnchorError } from "@pm-amm/sdk";
import { getConnection } from "../lib/solana";
import {
  REFERENCE_APP_URL,
  buyNo,
  buyYes,
  claimFaucet,
  claimLpResiduals,
  claimWinnings,
  formatPct,
  formatUsdc,
  getLpPosition,
  getPosition,
  getPublicStats,
  listUpdownMarkets,
  makeClient,
  makeReadOnlyClient,
  quoteBuy,
  quoteSell,
  redeemPair,
  sellNo,
  sellYes,
  type Position,
  type PublicStats,
  type UpdownMarket,
} from "../lib/pmmm";
import {
  clearBurnerWallet,
  connectBurner,
  connectPhantom,
  getSolBalance,
  isPhantomAvailable,
  type ConnectedWallet,
} from "../lib/wallet";

// ---- util -----------------------------------------------------------------

const POLL_MS = 20_000; // ≥ 15 detik
const MAX_BACKOFF_MS = 120_000;

function shortAddr(pk: string): string {
  return `${pk.slice(0, 4)}…${pk.slice(-4)}`;
}

function fmtWib(tsSecs: number): string {
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(tsSecs * 1000));
}

function fmtCountdown(totalSecs: number): string {
  const s = Math.max(totalSecs, 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function fmtUsd(n: number): string {
  return `$${n.toLocaleString("en-US")}`;
}

function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const mapped = mapAnchorError(e);
  const base = mapped ? `${mapped.name} (${mapped.code})` : msg;
  if (/SlippageExceeded|6007/i.test(base)) {
    return "Harga bergerak saat transaksi diproses (SlippageExceeded) — coba lagi, quote dihitung ulang dari chain.";
  }
  if (/insufficient|0x1$|not enough/i.test(base)) {
    return "Saldo tidak cukup (mUSDC atau SOL untuk fee). Klaim faucet dulu.";
  }
  if (/User rejected|rejected/i.test(base)) {
    return "Transaksi dibatalkan di wallet.";
  }
  if (/429|too many requests|rate limit/i.test(base)) {
    return "RPC devnet sibuk (429) — tunggu sebentar lalu coba lagi.";
  }
  return base.length > 300 ? `${base.slice(0, 300)}…` : base;
}

// ---- log trade lokal (untuk estimasi P&L, jujur: hanya trade di browser ini) -

interface TradeLogEntry {
  market: string;
  side: "yes" | "no";
  kind: "buy" | "sell";
  spentRaw: number;
  receivedRaw: number;
  ts: number;
  sig: string;
}

const TRADE_LOG_KEY = "updown-trades-v1";

function loadTradeLog(): TradeLogEntry[] {
  try {
    const raw = localStorage.getItem(TRADE_LOG_KEY);
    const arr = raw ? (JSON.parse(raw) as TradeLogEntry[]) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function appendTradeLog(e: TradeLogEntry): void {
  const log = loadTradeLog();
  log.push(e);
  localStorage.setItem(TRADE_LOG_KEY, JSON.stringify(log.slice(-200)));
}

// ---- gaya ------------------------------------------------------------------

const S: Record<string, React.CSSProperties> = {
  page: {
    fontFamily: "system-ui, -apple-system, sans-serif",
    maxWidth: 920,
    margin: "0 auto",
    padding: "1rem 1rem 3rem",
    color: "#1a1a1a",
    background: "#fafafa",
    minHeight: "100vh",
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    gap: "0.75rem",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "1rem",
  },
  badge: {
    display: "inline-block",
    background: "#fef3c7",
    color: "#92400e",
    border: "1px solid #f59e0b",
    borderRadius: 999,
    padding: "0.15rem 0.6rem",
    fontSize: "0.8rem",
    fontWeight: 600,
  },
  banner: {
    background: "#fffbeb",
    border: "1px solid #f59e0b",
    borderRadius: 12,
    padding: "0.9rem 1rem",
    marginBottom: "1rem",
    fontSize: "0.95rem",
    lineHeight: 1.5,
  },
  card: {
    background: "#fff",
    border: "1px solid #e5e5e5",
    borderRadius: 12,
    padding: "1rem 1.1rem",
    marginBottom: "1rem",
  },
  h2: { margin: "0 0 0.5rem", fontSize: "1.15rem" },
  priceRow: { display: "flex", gap: "1rem", flexWrap: "wrap", margin: "0.75rem 0" },
  priceBox: {
    flex: 1,
    minWidth: 140,
    borderRadius: 10,
    padding: "0.75rem",
    textAlign: "center",
  },
  input: {
    width: "100%",
    padding: "0.6rem",
    fontSize: "1rem",
    borderRadius: 8,
    border: "1px solid #ccc",
    boxSizing: "border-box",
  },
  btn: {
    padding: "0.6rem 1rem",
    fontSize: "0.95rem",
    borderRadius: 8,
    border: "1px solid #999",
    background: "#fff",
    cursor: "pointer",
  },
  btnPrimary: {
    padding: "0.6rem 1rem",
    fontSize: "0.95rem",
    borderRadius: 8,
    border: "1px solid #15803d",
    background: "#16a34a",
    color: "#fff",
    cursor: "pointer",
    fontWeight: 600,
  },
  btnDanger: {
    padding: "0.6rem 1rem",
    fontSize: "0.95rem",
    borderRadius: 8,
    border: "1px solid #b91c1c",
    background: "#dc2626",
    color: "#fff",
    cursor: "pointer",
    fontWeight: 600,
  },
  btnDisabled: { opacity: 0.5, cursor: "not-allowed" },
  note: { fontSize: "0.85rem", color: "#555", lineHeight: 1.5 },
  err: {
    background: "#fef2f2",
    border: "1px solid #fca5a5",
    color: "#991b1b",
    borderRadius: 8,
    padding: "0.6rem 0.8rem",
    fontSize: "0.9rem",
    marginTop: "0.5rem",
  },
  ok: {
    background: "#f0fdf4",
    border: "1px solid #86efac",
    color: "#166534",
    borderRadius: 8,
    padding: "0.6rem 0.8rem",
    fontSize: "0.9rem",
    marginTop: "0.5rem",
  },
  grid2: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" },
  statRow: { display: "flex", gap: "1rem", flexWrap: "wrap" },
  statBox: {
    flex: 1,
    minWidth: 120,
    background: "#f8fafc",
    border: "1px solid #e2e8f0",
    borderRadius: 10,
    padding: "0.75rem",
    textAlign: "center",
  },
};

// ---- komponen ---------------------------------------------------------------

export default function Home() {
  const readOnlyClient = useMemo(
    () => makeReadOnlyClient(getConnection()),
    [],
  );

  const [markets, setMarkets] = useState<UpdownMarket[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rpcNote, setRpcNote] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [solBal, setSolBal] = useState<number | null>(null);
  const [position, setPosition] = useState<Position | null>(null);

  const [buySide, setBuySide] = useState<"yes" | "no">("yes");
  const [buyAmount, setBuyAmount] = useState("5");
  const [sellSide, setSellSide] = useState<"yes" | "no">("yes");
  const [sellAmount, setSellAmount] = useState("");
  const [txBusy, setTxBusy] = useState(false);
  const [txMsg, setTxMsg] = useState<string | null>(null);
  const [txErr, setTxErr] = useState<string | null>(null);

  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetMsg, setFaucetMsg] = useState<string | null>(null);
  const [faucetErr, setFaucetErr] = useState<string | null>(null);

  const [stats, setStats] = useState<PublicStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const statsLoadedOnce = useRef(false);

  const pollDelayRef = useRef(POLL_MS);

  // Market hari ini: yang masih buka (belum resolve & belum tutup), endTs terdekat.
  const today = useMemo(() => {
    const open = (markets ?? []).filter(
      (m) => !m.state.resolved && m.state.secondsLeft > 0,
    );
    return open[0] ?? null;
  }, [markets]);

  const latestClosed = useMemo(() => {
    const closed = (markets ?? []).filter(
      (m) => m.state.resolved || m.state.secondsLeft === 0,
    );
    return closed[closed.length - 1] ?? null;
  }, [markets]);

  const archive = useMemo(() => {
    return [...(markets ?? [])]
      .filter((m) => m.state.resolved || m.state.secondsLeft === 0)
      .sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber());
  }, [markets]);

  // ---- refresh ------------------------------------------------------------

  const refreshMarkets = useCallback(async () => {
    try {
      const list = await listUpdownMarkets(readOnlyClient);
      setMarkets(list);
      setLoadError(null);
      setRpcNote(null);
      pollDelayRef.current = POLL_MS;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/429|too many requests|rate limit/i.test(msg)) {
        pollDelayRef.current = Math.min(pollDelayRef.current * 2, MAX_BACKOFF_MS);
        setRpcNote(
          `RPC devnet sibuk (429) — polling diperlambat ke ${pollDelayRef.current / 1000} detik. Data terakhir tetap ditampilkan.`,
        );
      } else {
        setLoadError(msg);
      }
      throw e;
    }
  }, [readOnlyClient]);

  // Polling 20 detik, dijeda saat tab hidden, backoff saat 429.
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const loop = async () => {
      if (stopped) return;
      if (!document.hidden) {
        try {
          await refreshMarkets();
        } catch {
          // sudah dicatat di refreshMarkets
        }
      }
      if (!stopped) timer = window.setTimeout(loop, pollDelayRef.current);
    };
    void loop();
    const onVis = () => {
      if (!document.hidden) void refreshMarkets();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refreshMarkets]);

  // Countdown live (lokal, 1 detik).
  useEffect(() => {
    const id = window.setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      1000,
    );
    return () => window.clearInterval(id);
  }, []);

  const refreshBalances = useCallback(async () => {
    if (!wallet || !today) return;
    try {
      const [pos, sol] = await Promise.all([
        getPosition(readOnlyClient, today.pda, wallet.publicKey),
        getSolBalance(wallet.publicKey),
      ]);
      setPosition(pos);
      setSolBal(sol);
    } catch {
      // posisi gagal dibaca — biarkan nilai lama, jangan tampilkan 0 palsu
    }
  }, [wallet, today, readOnlyClient]);

  useEffect(() => {
    setPosition(null);
    setSolBal(null);
    void refreshBalances();
  }, [refreshBalances]);

  // Statistik publik — dihitung sekali saat market pertama kali termuat,
  // selanjutnya hanya lewat tombol refresh (hemat RPC).
  const refreshStats = useCallback(async () => {
    if (!markets) return;
    setStatsLoading(true);
    try {
      setStats(await getPublicStats(readOnlyClient, markets));
      setStatsError(null);
    } catch (e) {
      setStatsError(friendlyError(e));
    } finally {
      setStatsLoading(false);
    }
  }, [markets, readOnlyClient]);

  useEffect(() => {
    if (markets && !statsLoadedOnce.current) {
      statsLoadedOnce.current = true;
      void refreshStats();
    }
  }, [markets, refreshStats]);

  // ---- wallet ---------------------------------------------------------------

  async function handleConnectPhantom() {
    setWalletMsg(null);
    try {
      const w = await connectPhantom();
      setWallet(w);
      setWalletMsg(
        `Phantom terhubung: ${shortAddr(w.publicKey.toBase58())}. Pastikan Phantom di jaringan Devnet.`,
      );
    } catch (e) {
      setWalletMsg(friendlyError(e));
    }
  }

  async function handleConnectBurner() {
    setWalletMsg(null);
    try {
      const w = await connectBurner();
      setWallet(w);
      // Danai otomatis bila saldo mUSDC masih 0 (faucet: 1 klaim/jam/wallet).
      const firstMarket = today ?? (await listUpdownMarkets(readOnlyClient))[0] ?? null;
      const pos = firstMarket
        ? await getPosition(readOnlyClient, firstMarket.pda, w.publicKey).catch(() => null)
        : null;
      if (pos && pos.usdcRaw === 0) {
        const r = await claimFaucet(w.publicKey);
        setWalletMsg(
          r.ok
            ? `Wallet demo (burner, devnet saja) dibuat: ${shortAddr(w.publicKey.toBase58())}. Faucet mengirim 1.000 mUSDC${r.sol ? ` + ${r.sol} SOL` : ""}.`
            : `Wallet demo dibuat: ${shortAddr(w.publicKey.toBase58())}. Faucet gagal: ${r.error ?? "coba tombol faucet di bawah."}`,
        );
      } else {
        setWalletMsg(
          `Wallet demo (burner, devnet saja): ${shortAddr(w.publicKey.toBase58())}.`,
        );
      }
    } catch (e) {
      setWalletMsg(friendlyError(e));
    }
  }

  function handleDisconnect() {
    void wallet?.disconnect();
    setWallet(null);
    setPosition(null);
    setSolBal(null);
    setWalletMsg(null);
  }

  // ---- trade -----------------------------------------------------------------

  async function refreshAfterTx() {
    await refreshMarkets();
    await refreshBalances();
  }

  async function doBuy() {
    if (!wallet || !today) return;
    const amt = Number(buyAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setTxErr("Masukkan jumlah mUSDC yang valid (> 0).");
      return;
    }
    setTxBusy(true);
    setTxErr(null);
    setTxMsg(null);
    try {
      const client = makeClient(wallet.provider);
      const res =
        buySide === "yes"
          ? await buyYes(client, today.pda, amt)
          : await buyNo(client, today.pda, amt);
      appendTradeLog({
        market: today.pda.toBase58(),
        side: buySide,
        kind: "buy",
        spentRaw: res.amountInRaw,
        receivedRaw: res.amountOutRaw,
        ts: Date.now(),
        sig: res.signature,
      });
      setTxMsg(
        `Berhasil beli ${formatUsdc(res.amountOutRaw)} ${buySide.toUpperCase()} dengan ${formatUsdc(res.amountInRaw)} mUSDC (fee ${formatUsdc(res.quote.fee)}). Tx: ${res.signature.slice(0, 12)}…`,
      );
      await refreshAfterTx();
    } catch (e) {
      setTxErr(friendlyError(e));
    } finally {
      setTxBusy(false);
    }
  }

  async function doSell() {
    if (!wallet || !today) return;
    const amt = Number(sellAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setTxErr("Masukkan jumlah token yang valid (> 0).");
      return;
    }
    setTxBusy(true);
    setTxErr(null);
    setTxMsg(null);
    try {
      const client = makeClient(wallet.provider);
      const res =
        sellSide === "yes"
          ? await sellYes(client, today.pda, amt)
          : await sellNo(client, today.pda, amt);
      appendTradeLog({
        market: today.pda.toBase58(),
        side: sellSide,
        kind: "sell",
        spentRaw: res.amountInRaw,
        receivedRaw: res.amountOutRaw,
        ts: Date.now(),
        sig: res.signature,
      });
      setTxMsg(
        `Berhasil jual ${formatUsdc(res.amountInRaw)} ${sellSide.toUpperCase()} → ${formatUsdc(res.amountOutRaw)} mUSDC (fee ${formatUsdc(res.quote.fee)}). Tx: ${res.signature.slice(0, 12)}…`,
      );
      await refreshAfterTx();
    } catch (e) {
      setTxErr(friendlyError(e));
    } finally {
      setTxBusy(false);
    }
  }

  async function doClaim() {
    if (!wallet || !today) return;
    setTxBusy(true);
    setTxErr(null);
    setTxMsg(null);
    try {
      const sig = await claimWinnings(makeClient(wallet.provider), today.pda);
      setTxMsg(`Kemenangan diklaim! Tx: ${sig.slice(0, 12)}…`);
      await refreshAfterTx();
    } catch (e) {
      setTxErr(friendlyError(e));
    } finally {
      setTxBusy(false);
    }
  }

  async function doRedeemPair() {
    if (!wallet || !today || !position) return;
    const amt = Math.min(position.yesRaw, position.noRaw);
    if (amt <= 0) {
      setTxErr("Butuh YES dan NO sekaligus untuk redeem pair.");
      return;
    }
    setTxBusy(true);
    setTxErr(null);
    setTxMsg(null);
    try {
      const sig = await redeemPair(makeClient(wallet.provider), today.pda, amt);
      setTxMsg(
        `Redeem pair berhasil: ${formatUsdc(amt)} pasang → ${formatUsdc(amt)} mUSDC. Tx: ${sig.slice(0, 12)}…`,
      );
      await refreshAfterTx();
    } catch (e) {
      setTxErr(friendlyError(e));
    } finally {
      setTxBusy(false);
    }
  }

  async function doClaimLp() {
    if (!wallet || !today) return;
    setTxBusy(true);
    setTxErr(null);
    setTxMsg(null);
    try {
      const client = makeClient(wallet.provider);
      const lp = await getLpPosition(client, today.pda, wallet.publicKey);
      if (!lp) {
        setTxMsg("Wallet ini bukan LP di market ini — tidak ada sisa LP.");
        return;
      }
      const excess = Number(lp.excessYes.toString()) + Number(lp.excessNo.toString());
      if (excess <= 0) {
        setTxMsg("Tidak ada sisa LP (residual) untuk diklaim di market ini.");
        return;
      }
      const sig = await claimLpResiduals(client, today.pda);
      setTxMsg(`Sisa LP diklaim! Tx: ${sig.slice(0, 12)}…`);
      await refreshAfterTx();
    } catch (e) {
      setTxErr(friendlyError(e));
    } finally {
      setTxBusy(false);
    }
  }

  async function doFaucet() {
    if (!wallet) {
      setFaucetErr("Hubungkan wallet dulu (Phantom atau Wallet Demo).");
      return;
    }
    setFaucetBusy(true);
    setFaucetErr(null);
    setFaucetMsg(null);
    const r = await claimFaucet(wallet.publicKey);
    if (r.ok) {
      setFaucetMsg(
        `Berhasil! 1.000 mUSDC dikirim ke ${shortAddr(wallet.publicKey.toBase58())}${r.sol ? ` + ${r.sol} SOL untuk fee` : ""}. Tx: ${r.signature ? r.signature.slice(0, 12) + "…" : "—"}`,
      );
      await refreshBalances();
    } else {
      setFaucetErr(
        r.rateLimited
          ? `Faucet menolak: ${r.error ?? "limit 1 klaim/jam"}. Coba lagi 1 jam setelah klaim terakhir.`
          : `Faucet gagal: ${r.error ?? "tidak diketahui"}`,
      );
    }
    setFaucetBusy(false);
  }

  // ---- quote (dihitung ulang dari state market terbaru) -----------------------

  const buyQuote = useMemo(() => {
    if (!today) return null;
    const amt = Number(buyAmount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    try {
      return quoteBuy(today.account, buySide, amt);
    } catch {
      return null;
    }
  }, [today, buyAmount, buySide]);

  const sellQuote = useMemo(() => {
    if (!today) return null;
    const amt = Number(sellAmount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    try {
      return quoteSell(today.account, sellSide, amt);
    } catch {
      return null;
    }
  }, [today, sellAmount, sellSide]);

  // P&L — hanya dari trade yang tercatat di browser ini (jujur, bukan tebakan).
  const pnl = useMemo(() => {
    if (!today || !position) return null;
    const log = loadTradeLog().filter((t) => t.market === today.pda.toBase58());
    if (log.length === 0) return null;
    const buyCost = log
      .filter((t) => t.kind === "buy")
      .reduce((a, t) => a + t.spentRaw, 0);
    const sellProceeds = log
      .filter((t) => t.kind === "sell")
      .reduce((a, t) => a + t.receivedRaw, 0);
    const currentValue =
      position.yesRaw * today.state.price +
      position.noRaw * (1 - today.state.price);
    return {
      valueRaw: currentValue,
      pnlRaw: currentValue + sellProceeds - buyCost,
      trades: log.length,
    };
  }, [today, position]);

  const hero = today ?? latestClosed;
  const heroSecondsLeft = hero
    ? Math.max(hero.account.endTs.toNumber() - now, 0)
    : 0;

  // ---- render -----------------------------------------------------------------

  return (
    <main style={S.page}>
      <header style={S.header}>
        <div>
          <h1 style={{ margin: 0, fontSize: "1.6rem" }}>UPDOWN</h1>
          <div style={S.note}>
            Prediksi harian BTC/SOL di pm-AMM · Solana devnet · dana demo
          </div>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
          <span style={S.badge}>DEVNET</span>
          {wallet ? (
            <>
              <span style={S.note}>
                {wallet.kind === "burner" ? "Wallet Demo" : "Phantom"}:{" "}
                {shortAddr(wallet.publicKey.toBase58())}
                {solBal !== null && ` · ${solBal.toFixed(3)} SOL`}
                {position && ` · ${formatUsdc(position.usdcRaw)} mUSDC`}
              </span>
              <button style={S.btn} onClick={handleDisconnect}>
                Putus
              </button>
            </>
          ) : (
            <>
              <button style={S.btnPrimary} onClick={handleConnectPhantom}>
                Hubungkan Phantom
              </button>
              <button style={S.btn} onClick={handleConnectBurner}>
                Wallet Demo (tanpa wallet)
              </button>
            </>
          )}
        </div>
      </header>

      {walletMsg && <div style={S.ok}>{walletMsg}</div>}

      <div style={S.banner}>
        <strong>Kejujuran resolusi:</strong> Resolusi semi-otomatis via keeper
        (harga penutupan CoinGecko, dispute window 1 jam, review manual) —{" "}
        <strong>BUKAN oracle on-chain</strong>. Devnet, dana demo — mUSDC di
        sini tidak bernilai dan tidak bisa ditarik ke uang sungguhan.
      </div>

      {rpcNote && (
        <div style={{ ...S.note, marginBottom: "1rem", color: "#92400e" }}>
          {rpcNote}
        </div>
      )}
      {loadError && (
        <div style={S.err}>Gagal memuat market: {friendlyError(loadError)}</div>
      )}

      {/* ---- Hero: Market of the Day ---- */}
      <section style={S.card}>
        {markets === null ? (
          <p>Memuat market dari devnet…</p>
        ) : !hero ? (
          <>
            <h2 style={S.h2}>Belum ada market UPDOWN</h2>
            <p style={S.note}>
              Market pertama dibuka 2 Des 2026 pukul 07:00 WIB. Satu market per
              hari, tutup 21:00 WIB.
            </p>
          </>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem" }}>
              <h2 style={S.h2}>{hero.name}</h2>
              <span style={S.badge}>
                {today
                  ? `Tutup dalam ${fmtCountdown(heroSecondsLeft)}`
                  : hero.state.resolved
                    ? `Hasil: ${hero.state.winner === "yes" ? "YES" : "NO"} menang`
                    : "Market tutup — menunggu resolve keeper"}
              </span>
            </div>

            <div style={S.priceRow}>
              <div style={{ ...S.priceBox, background: "#f0fdf4", border: "1px solid #86efac" }}>
                <div style={{ fontSize: "0.85rem", color: "#166534" }}>YES</div>
                <div style={{ fontSize: "1.7rem", fontWeight: 700 }}>
                  {formatPct(hero.state.price)}
                </div>
                <div style={S.note}>≈ {formatUsdc(Math.round(hero.state.price * 1_000_000))} mUSDC / token</div>
              </div>
              <div style={{ ...S.priceBox, background: "#fef2f2", border: "1px solid #fca5a5" }}>
                <div style={{ fontSize: "0.85rem", color: "#991b1b" }}>NO</div>
                <div style={{ fontSize: "1.7rem", fontWeight: 700 }}>
                  {formatPct(1 - hero.state.price)}
                </div>
                <div style={S.note}>≈ {formatUsdc(Math.round((1 - hero.state.price) * 1_000_000))} mUSDC / token</div>
              </div>
            </div>

            <p style={S.note}>
              {hero.asset && hero.strike !== null ? (
                <>
                  Strike <strong>{fmtUsd(hero.strike)}</strong> — YES menang
                  bila harga penutupan {hero.asset}/USD di atas strike. Strike
                  ditetapkan saat market dibuka (07:00 WIB) dari harga CoinGecko,
                  dibulatkan ke kelipatan terdekat (BTC $1.000 / SOL $2).
                </>
              ) : (
                <>Harga YES/NO live dari pm-AMM (devnet).</>
              )}
              <br />
              Buka {fmtWib(hero.account.startTs.toNumber())} WIB · Tutup{" "}
              {fmtWib(hero.account.endTs.toNumber())} WIB · Harga penutupan:{" "}
              <strong>CoinGecko</strong> (dispute 1 jam, review manual, lalu
              keeper resolve ~22:00 WIB).
            </p>

            <p style={S.note}>
              <a
                href={`${REFERENCE_APP_URL}/market/${hero.marketId}`}
                target="_blank"
                rel="noreferrer"
              >
                Lihat market ini di aplikasi referensi pm-AMM ↗
              </a>
            </p>

            {hero.state.resolved && (
              <div style={S.ok}>
                Market sudah di-resolve:{" "}
                <strong>{hero.state.winner === "yes" ? "YES" : "NO"} menang</strong>.
                1 token pemenang = 1 mUSDC. {wallet && position
                  ? "Gunakan tombol Klaim di bawah bila kamu memegang token pemenang."
                  : "Hubungkan wallet untuk klaim kemenanganmu."}
              </div>
            )}
          </>
        )}
      </section>

      {/* ---- Trade + posisi ---- */}
      {today && (
        <div style={S.grid2}>
          <section style={S.card}>
            <h2 style={S.h2}>Trade</h2>
            {!wallet && (
              <p style={S.note}>
                Hubungkan Phantom atau pakai Wallet Demo untuk trade. Harga
                dihitung ulang dari chain tiap quote.
              </p>
            )}
            <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
              <button
                style={buySide === "yes" ? S.btnPrimary : S.btn}
                onClick={() => setBuySide("yes")}
              >
                Beli YES
              </button>
              <button
                style={buySide === "no" ? S.btnDanger : S.btn}
                onClick={() => setBuySide("no")}
              >
                Beli NO
              </button>
            </div>
            <label style={S.note}>
              Jumlah (mUSDC)
              <input
                style={{ ...S.input, marginTop: "0.25rem" }}
                type="number"
                min="0"
                step="0.5"
                value={buyAmount}
                onChange={(e) => setBuyAmount(e.target.value)}
                placeholder="5"
              />
            </label>
            <div style={{ display: "flex", gap: "0.4rem", margin: "0.5rem 0" }}>
              {[1, 5, 10, 50].map((v) => (
                <button key={v} style={S.btn} onClick={() => setBuyAmount(String(v))}>
                  {v}
                </button>
              ))}
            </div>
            {buyQuote && (
              <div style={S.note}>
                Kamu terima ≈{" "}
                <strong>
                  {formatUsdc(buyQuote.quote.out)} {buySide.toUpperCase()}
                </strong>
                <br />
                Fee 2%: {formatUsdc(buyQuote.quote.fee)} mUSDC · Harga rata-rata
                ≈{" "}
                {buyQuote.quote.out > 0
                  ? (buyQuote.amountInRaw / buyQuote.quote.out).toFixed(3)
                  : "—"}{" "}
                mUSDC / {buySide.toUpperCase()}
                <br />
                Min. diterima (slippage 1%): {formatUsdc(buyQuote.minOut)}{" "}
                {buySide.toUpperCase()}
              </div>
            )}
            <div style={{ marginTop: "0.75rem" }}>
              <button
                style={{
                  ...(buySide === "yes" ? S.btnPrimary : S.btnDanger),
                  ...(txBusy || !wallet ? S.btnDisabled : {}),
                }}
                disabled={txBusy || !wallet}
                onClick={doBuy}
              >
                {txBusy ? "Memproses…" : `Beli ${buySide.toUpperCase()}`}
              </button>
            </div>

            <hr style={{ margin: "1rem 0", border: "none", borderTop: "1px solid #eee" }} />
            <h3 style={{ margin: "0 0 0.5rem", fontSize: "1rem" }}>
              Jual posisi (sebelum close)
            </h3>
            <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
              <button
                style={sellSide === "yes" ? S.btnPrimary : S.btn}
                onClick={() => setSellSide("yes")}
              >
                Jual YES
              </button>
              <button
                style={sellSide === "no" ? S.btnDanger : S.btn}
                onClick={() => setSellSide("no")}
              >
                Jual NO
              </button>
            </div>
            <label style={S.note}>
              Jumlah token {sellSide.toUpperCase()}
              <input
                style={{ ...S.input, marginTop: "0.25rem" }}
                type="number"
                min="0"
                step="0.5"
                value={sellAmount}
                onChange={(e) => setSellAmount(e.target.value)}
                placeholder={position ? String(sellSide === "yes" ? position.yes : position.no) : "0"}
              />
            </label>
            {sellQuote && (
              <div style={{ ...S.note, marginTop: "0.5rem" }}>
                Kamu terima ≈{" "}
                <strong>{formatUsdc(sellQuote.quote.out)} mUSDC</strong>
                <br />
                Fee 2%: {formatUsdc(sellQuote.quote.fee)} mUSDC · Min. diterima
                (slippage 1%): {formatUsdc(sellQuote.minOut)} mUSDC
              </div>
            )}
            <div style={{ marginTop: "0.75rem" }}>
              <button
                style={{
                  ...(sellSide === "yes" ? S.btnPrimary : S.btnDanger),
                  ...(txBusy || !wallet ? S.btnDisabled : {}),
                }}
                disabled={txBusy || !wallet}
                onClick={doSell}
              >
                {txBusy ? "Memproses…" : `Jual ${sellSide.toUpperCase()}`}
              </button>
            </div>

            {txErr && <div style={S.err}>{txErr}</div>}
            {txMsg && <div style={S.ok}>{txMsg}</div>}
          </section>

          <section style={S.card}>
            <h2 style={S.h2}>Posisi saya</h2>
            {!wallet ? (
              <p style={S.note}>Hubungkan wallet untuk melihat posisi.</p>
            ) : !position ? (
              <p style={S.note}>Memuat posisi…</p>
            ) : (
              <>
                <div style={S.note}>
                  YES: <strong>{formatUsdc(position.yesRaw)}</strong> · NO:{" "}
                  <strong>{formatUsdc(position.noRaw)}</strong> · mUSDC:{" "}
                  <strong>{formatUsdc(position.usdcRaw)}</strong>
                </div>
                {pnl ? (
                  <div style={{ ...S.note, marginTop: "0.5rem" }}>
                    Nilai posisi saat ini:{" "}
                    <strong>{formatUsdc(Math.round(pnl.valueRaw))} mUSDC</strong>
                    <br />
                    P&amp;L (dari {pnl.trades} trade tercatat di browser ini):{" "}
                    <strong
                      style={{ color: pnl.pnlRaw >= 0 ? "#166534" : "#991b1b" }}
                    >
                      {pnl.pnlRaw >= 0 ? "+" : ""}
                      {formatUsdc(Math.round(pnl.pnlRaw))} mUSDC
                    </strong>
                  </div>
                ) : (
                  <p style={S.note}>
                    P&amp;L muncul setelah trade pertama tercatat di browser ini.
                  </p>
                )}
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.75rem" }}>
                  <button
                    style={{ ...S.btn, ...(txBusy || (position.yesRaw === 0 && position.noRaw === 0) ? S.btnDisabled : {}) }}
                    disabled={txBusy || (position.yesRaw === 0 && position.noRaw === 0)}
                    onClick={doRedeemPair}
                  >
                    Redeem pair YES+NO
                  </button>
                  <button
                    style={{ ...S.btn, ...(txBusy ? S.btnDisabled : {}) }}
                    disabled={txBusy}
                    onClick={doClaimLp}
                  >
                    Cek &amp; klaim sisa LP
                  </button>
                </div>
                <p style={S.note}>
                  Redeem pair: 1 YES + 1 NO = 1 mUSDC, kapan saja. Klaim sisa LP
                  hanya bila wallet ini penyedia likuiditas market ini.
                </p>
                {today.state.resolved && (
                  <button
                    style={{
                      ...S.btnPrimary,
                      ...(txBusy ? S.btnDisabled : {}),
                    }}
                    disabled={txBusy}
                    onClick={doClaim}
                  >
                    {txBusy ? "Memproses…" : "Klaim kemenangan"}
                  </button>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* ---- Faucet ---- */}
      <section style={S.card}>
        <h2 style={S.h2}>Faucet devnet — 1.000 mUSDC gratis</h2>
        <p style={S.note}>
          Satu klaim per jam per wallet. Faucet juga mengirim SOL devnet untuk
          fee transaksi. Dana ini demo dan tidak bernilai.
        </p>
        <button
          style={{ ...S.btnPrimary, ...(faucetBusy || !wallet ? S.btnDisabled : {}) }}
          disabled={faucetBusy || !wallet}
          onClick={doFaucet}
        >
          {faucetBusy ? "Mengklaim…" : "Klaim 1.000 mUSDC"}
        </button>
        {!wallet && (
          <p style={S.note}>Hubungkan wallet dulu (Phantom atau Wallet Demo).</p>
        )}
        {faucetMsg && <div style={S.ok}>{faucetMsg}</div>}
        {faucetErr && <div style={S.err}>{faucetErr}</div>}
        <details style={{ ...S.note, marginTop: "0.75rem" }}>
          <summary style={{ cursor: "pointer" }}>
            Cara ganti Phantom ke Devnet
          </summary>
          <ol>
            <li>Buka ekstensi Phantom → klik ikon ⚙️ (Settings).</li>
            <li>Pilih “Change Network” / “Developer Settings”.</li>
            <li>Pilih <strong>Devnet</strong> (bukan Mainnet Beta).</li>
            <li>Refresh halaman ini, lalu hubungkan Phantom lagi.</li>
          </ol>
          <p>
            Wallet Demo (burner) dibuat di browser ini dan sudah di Devnet —
            secret key-nya tersimpan di localStorage perangkatmu saja. Jangan
            pernah kirim dana mainnet ke alamat burner.
          </p>
          <button
            style={S.btn}
            onClick={() => {
              clearBurnerWallet();
              if (wallet?.kind === "burner") handleDisconnect();
              setWalletMsg("Wallet demo dihapus dari browser ini.");
            }}
          >
            Hapus wallet demo dari browser
          </button>
        </details>
      </section>

      {/* ---- Statistik publik ---- */}
      <section style={S.card}>
        <h2 style={S.h2}>Statistik publik (data on-chain)</h2>
        {statsLoading && <p style={S.note}>Menghitung dari chain…</p>}
        {statsError && (
          <div style={S.err}>
            Statistik belum tersedia: {statsError} — coba tombol refresh.
          </div>
        )}
        {stats && (
          <div style={S.statRow}>
            <div style={S.statBox}>
              <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>{stats.marketCount}</div>
              <div style={S.note}>Market UPDOWN</div>
            </div>
            <div style={S.statBox}>
              <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>{stats.totalTxs}</div>
              <div style={S.note}>Transaksi on-chain (per market PDA)</div>
            </div>
            <div style={S.statBox}>
              <div style={{ fontSize: "1.4rem", fontWeight: 700 }}>{stats.uniqueWallets}</div>
              <div style={S.note}>Wallet unik{stats.partial ? " (batas bawah)" : ""}</div>
            </div>
          </div>
        )}
        {!stats && !statsLoading && !statsError && (
          <p style={S.note}>Statistik belum dihitung.</p>
        )}
        <p style={S.note}>
          Dihitung langsung dari chain (getSignaturesForAddress per market PDA;
          wallet unik dari fee payer transaksi yang berhasil di-parse). Bila
          belum ada data, angka tampil 0 — bukan karangan.
        </p>
        <button style={S.btn} onClick={refreshStats} disabled={statsLoading}>
          {statsLoading ? "Menghitung…" : "Refresh statistik"}
        </button>
      </section>

      {/* ---- Arsip ---- */}
      <section style={S.card}>
        <h2 style={S.h2}>Arsip market kemarin</h2>
        {archive.length === 0 ? (
          <p style={S.note}>
            Belum ada market yang tutup. Arsip muncul setelah market pertama
            selesai (2 Des 21:00 WIB).
          </p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.9rem" }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid #ddd" }}>
                <th style={{ padding: "0.4rem" }}>Market</th>
                <th style={{ padding: "0.4rem" }}>Hasil</th>
                <th style={{ padding: "0.4rem" }}>Harga penutupan</th>
                <th style={{ padding: "0.4rem" }}>Tutup</th>
              </tr>
            </thead>
            <tbody>
              {archive.map((m) => (
                <tr key={m.pda.toBase58()} style={{ borderBottom: "1px solid #eee" }}>
                  <td style={{ padding: "0.4rem" }}>
                    <a
                      href={`${REFERENCE_APP_URL}/market/${m.marketId}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {m.name}
                    </a>
                  </td>
                  <td style={{ padding: "0.4rem" }}>
                    {m.state.resolved
                      ? m.state.winner === "yes"
                        ? "YES menang"
                        : "NO menang"
                      : "Menunggu resolve"}
                  </td>
                  <td style={{ padding: "0.4rem" }}>
                    {m.state.resolved
                      ? m.state.winner === "yes"
                        ? "YES 100% · NO 0%"
                        : "YES 0% · NO 100%"
                      : "—"}
                  </td>
                  <td style={{ padding: "0.4rem" }}>
                    {fmtWib(m.account.endTs.toNumber())} WIB
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <footer style={S.note}>
        UPDOWN · Program pm-AMM devnet{" "}
        <code>GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y</code> · mUSDC{" "}
        <code>3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ</code> · RPC{" "}
        <code>api.devnet.solana.com</code>
        <br />
        {isPhantomAvailable()
          ? "Phantom terdeteksi di browser ini."
          : "Phantom tidak terdeteksi — pakai Wallet Demo bila tidak ada Phantom."}
      </footer>
    </main>
  );
}
