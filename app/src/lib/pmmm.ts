// UPDOWN — lapisan pm-AMM (implementasi nyata, @pm-amm/sdk 0.2.0).
//
// Konstanta TERVERIFIKASI (devnet):
// - Program pm-AMM: GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y
// - mUSDC devnet (6 desimal): 3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
// - RPC devnet: https://api.devnet.solana.com
// - Faucet: POST https://pm-amm-devnet.vercel.app/api/faucet
//
// Aturan satuan (SDK):
// - send.createMarket / depositLiquidity pakai USDC human.
// - send.swap & send.redeemPair pakai RAW 6-dp (5 mUSDC = 5_000_000).
// - Quote WAJIB pakai pm-amm-helpers.ts (quoteSwap + minOutput) — hand-roll
//   reserve basi → SlippageExceeded (6007). Fee 2% pada leg USDC.
// - resolveMarket TIDAK diekspos di sini: resolve hanya keeper (lihat MARKETS.md).

import type { AnchorProvider } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  PmAmmClient,
  decodeName,
  type MarketAccount,
} from "@pm-amm/sdk";
import {
  marketState,
  minOutput,
  quoteSwap,
  type MarketState,
  type SwapQuote,
} from "./pm-amm-helpers";

export const PMAMM_PROGRAM_ID =
  import.meta.env.VITE_PMAMM_PROGRAM_ID ??
  "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const USDC_MINT_DEVNET =
  import.meta.env.VITE_USDC_MINT_DEVNET ??
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const NETWORK = import.meta.env.VITE_NETWORK ?? "devnet";
export const DEVNET_RPC =
  import.meta.env.VITE_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
export const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
export const REFERENCE_APP_URL = "https://pm-amm-devnet.vercel.app";

export const PROGRAM_ID_PK = new PublicKey(PMAMM_PROGRAM_ID);
export const USDC_MINT_PK = new PublicKey(USDC_MINT_DEVNET);

export const FEE_BPS = 200; // 2% pada leg USDC
export const USDC_DECIMALS = 6;

export type { MarketState, SwapQuote };

/** Kembalikan true bila program ID pm-AMM sudah terisi & valid. */
export function isPmammConfigured(): boolean {
  try {
    return new PublicKey(PMAMM_PROGRAM_ID).toBase58() === PMAMM_PROGRAM_ID;
  } catch {
    return false;
  }
}

/** Client signing dari AnchorProvider (Phantom / burner). */
export function makeClient(provider: AnchorProvider): PmAmmClient {
  return PmAmmClient.fromProvider(provider, PROGRAM_ID_PK, USDC_MINT_PK);
}

/** Client read-only (tanpa wallet) — untuk harga, daftar market, statistik. */
export function makeReadOnlyClient(connection: Connection): PmAmmClient {
  return PmAmmClient.readOnly(connection, PROGRAM_ID_PK, USDC_MINT_PK);
}

export function humanToRaw(amountHuman: number): number {
  return Math.round(amountHuman * 1_000_000);
}

export function rawToHuman(raw: number): number {
  return raw / 1_000_000;
}

export function formatUsdc(raw: number, digits = 2): string {
  return (raw / 1_000_000).toLocaleString("id-ID", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatPct(price01: number, digits = 1): string {
  return `${(price01 * 100).toFixed(digits)}%`;
}

// ---- Market UPDOWN -------------------------------------------------------

export interface UpdownMarket {
  pda: PublicKey;
  marketId: number;
  name: string;
  account: MarketAccount;
  state: MarketState;
  /** "BTC" | "SOL" — diparse dari nama, "" bila tidak cocok template. */
  asset: string;
  /** Strike harga (USD) — diparse dari nama, null bila tidak ada. */
  strike: number | null;
  /** Nomor hari (Dec N) — diparse dari nama, null bila tidak ada. */
  day: number | null;
}

const NAME_RE =
  /UPDOWN\s*·\s*(BTC|SOL)\s+above\s+\$([\d.,]+)\s*[—-]\s*Dec\s+(\d+)/i;

/** Parse "UPDOWN · BTC above $60.000 — Dec 2" → { asset, strike, day }. */
export function parseUpdownName(name: string): {
  asset: string;
  strike: number | null;
  day: number | null;
} {
  const m = NAME_RE.exec(name);
  if (!m) return { asset: "", strike: null, day: null };
  return {
    asset: m[1].toUpperCase(),
    // "$60.000" (id) / "$60,000" (en) → 60000: hapus pemisah ribuan.
    strike: Number(m[2].replace(/[.,]/g, "")),
    day: Number(m[3]),
  };
}

export function toUpdownMarket(
  pda: PublicKey,
  account: MarketAccount,
): UpdownMarket {
  const name = decodeName(account.name);
  const parsed = parseUpdownName(name);
  return {
    pda,
    marketId: account.marketId.toNumber(),
    name,
    account,
    state: marketState(account),
    asset: parsed.asset,
    strike: parsed.strike,
    day: parsed.day,
  };
}

/**
 * Semua market UPDOWN di program (fetchAllMarkets(443)), diurutkan endTs naik.
 * Mengembalikan [] bila belum ada market — bukan error.
 */
export async function listUpdownMarkets(
  client: PmAmmClient,
): Promise<UpdownMarket[]> {
  const all = await client.fetchAllMarkets(443);
  return all
    .filter((e) => decodeName(e.account.name).startsWith("UPDOWN"))
    .map((e) => toUpdownMarket(e.publicKey, e.account))
    .sort((a, b) => a.account.endTs.toNumber() - b.account.endTs.toNumber());
}

/** Satu market berdasarkan PDA; null bila tidak ada / bukan market. */
export async function getMarket(
  client: PmAmmClient,
  pda: PublicKey,
): Promise<UpdownMarket | null> {
  const account = await client.fetchMarket(pda);
  if (!account) return null;
  return toUpdownMarket(pda, account);
}

// ---- Posisi ---------------------------------------------------------------

export interface Position {
  /** Saldo token YES (raw 6dp). */
  yesRaw: number;
  /** Saldo token NO (raw 6dp). */
  noRaw: number;
  /** Saldo mUSDC (raw 6dp). */
  usdcRaw: number;
  yes: number;
  no: number;
  usdc: number;
}

async function tokenBalanceRaw(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<number> {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    const bal = await connection.getTokenAccountBalance(ata);
    return Number(bal.value.amount);
  } catch {
    return 0; // ATA belum ada = saldo 0
  }
}

/** Saldo YES/NO + mUSDC seorang wallet di satu market. */
export async function getPosition(
  client: PmAmmClient,
  marketPda: PublicKey,
  owner: PublicKey,
): Promise<Position> {
  const connection = client.connection;
  const [yesRaw, noRaw, usdcRaw] = await Promise.all([
    tokenBalanceRaw(connection, client.yesMint(marketPda), owner),
    tokenBalanceRaw(connection, client.noMint(marketPda), owner),
    tokenBalanceRaw(connection, USDC_MINT_PK, owner),
  ]);
  return {
    yesRaw,
    noRaw,
    usdcRaw,
    yes: rawToHuman(yesRaw),
    no: rawToHuman(noRaw),
    usdc: rawToHuman(usdcRaw),
  };
}

// ---- Quote + trade ---------------------------------------------------------

export interface TradeResult {
  signature: string;
  quote: SwapQuote;
  /** Jumlah yang dibayar/dijual (raw 6dp). */
  amountInRaw: number;
  /** Jumlah yang diterima (raw 6dp, bersih fee). */
  amountOutRaw: number;
}

export function quoteBuy(
  market: MarketAccount,
  side: "yes" | "no",
  amountUsdcHuman: number,
): { quote: SwapQuote; minOut: number; amountInRaw: number } {
  const amountInRaw = humanToRaw(amountUsdcHuman);
  const quote = quoteSwap(
    market,
    side === "yes" ? "usdcToYes" : "usdcToNo",
    amountInRaw,
  );
  return { quote, minOut: minOutput(quote), amountInRaw };
}

export function quoteSell(
  market: MarketAccount,
  side: "yes" | "no",
  amountTokensHuman: number,
): { quote: SwapQuote; minOut: number; amountInRaw: number } {
  const amountInRaw = humanToRaw(amountTokensHuman);
  const quote = quoteSwap(
    market,
    side === "yes" ? "yesToUsdc" : "noToUsdc",
    amountInRaw,
  );
  return { quote, minOut: minOutput(quote), amountInRaw };
}

async function swapWithQuote(
  client: PmAmmClient,
  marketPda: PublicKey,
  direction: "usdcToYes" | "usdcToNo" | "yesToUsdc" | "noToUsdc",
  amountInRaw: number,
): Promise<TradeResult> {
  const account = await client.fetchMarket(marketPda);
  if (!account) throw new Error("Market tidak ditemukan");
  const quote = quoteSwap(account, direction, amountInRaw);
  const signature = await client.send.swap(
    marketPda,
    direction,
    amountInRaw,
    minOutput(quote),
  );
  return {
    signature,
    quote,
    amountInRaw,
    amountOutRaw: quote.out,
  };
}

/** Beli token YES dengan mUSDC (human, mis. 5 = 5 mUSDC). */
export async function buyYes(
  client: PmAmmClient,
  marketPda: PublicKey,
  amountUsdcHuman: number,
): Promise<TradeResult> {
  return swapWithQuote(client, marketPda, "usdcToYes", humanToRaw(amountUsdcHuman));
}

/** Beli token NO dengan mUSDC (human). */
export async function buyNo(
  client: PmAmmClient,
  marketPda: PublicKey,
  amountUsdcHuman: number,
): Promise<TradeResult> {
  return swapWithQuote(client, marketPda, "usdcToNo", humanToRaw(amountUsdcHuman));
}

/** Jual token YES → mUSDC (jumlah token human). */
export async function sellYes(
  client: PmAmmClient,
  marketPda: PublicKey,
  amountTokensHuman: number,
): Promise<TradeResult> {
  return swapWithQuote(client, marketPda, "yesToUsdc", humanToRaw(amountTokensHuman));
}

/** Jual token NO → mUSDC (jumlah token human). */
export async function sellNo(
  client: PmAmmClient,
  marketPda: PublicKey,
  amountTokensHuman: number,
): Promise<TradeResult> {
  return swapWithQuote(client, marketPda, "noToUsdc", humanToRaw(amountTokensHuman));
}

// ---- Settle ----------------------------------------------------------------

/** Klaim kemenangan setelah market resolve (1 token menang = 1 mUSDC). */
export async function claimWinnings(
  client: PmAmmClient,
  marketPda: PublicKey,
): Promise<string> {
  return client.send.claimWinnings(marketPda);
}

/**
 * Tukar pasangan YES+NO yang sama jumlahnya → mUSDC (1 pasang = 1 mUSDC).
 * `amountMicro` RAW 6-dp.
 */
export async function redeemPair(
  client: PmAmmClient,
  marketPda: PublicKey,
  amountMicro: number,
): Promise<string> {
  return client.send.redeemPair(marketPda, amountMicro);
}

/** Klaim sisa LP (residual) untuk LP market — dipakai creator/keeper. */
export async function claimLpResiduals(
  client: PmAmmClient,
  marketPda: PublicKey,
): Promise<string> {
  return client.send.claimLpResiduals(marketPda);
}

/** Posisi LP (null bila wallet bukan LP di market ini). */
export async function getLpPosition(
  client: PmAmmClient,
  marketPda: PublicKey,
  owner: PublicKey,
) {
  return client.fetchLpPosition(marketPda, owner);
}

// ---- Faucet ----------------------------------------------------------------

export interface FaucetResult {
  ok: boolean;
  signature?: string;
  sol?: number;
  error?: string;
  /** Bila faucet menolak karena limit 1 klaim/jam. */
  rateLimited?: boolean;
}

/** Klaim 1.000 mUSDC (+ SOL) dari faucet devnet. Limit: 1 klaim/jam/wallet. */
export async function claimFaucet(
  wallet: PublicKey | string,
): Promise<FaucetResult> {
  const pubkey = typeof wallet === "string" ? wallet : wallet.toBase58();
  let res: Response;
  try {
    res = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: pubkey }),
    });
  } catch (e) {
    return { ok: false, error: `Gagal menghubungi faucet: ${(e as Error).message}` };
  }
  let body: { signature?: string; sol?: number; error?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // abaikan — body bukan JSON
  }
  if (!res.ok) {
    const msg = body.error ?? `Faucet menolak (HTTP ${res.status})`;
    return {
      ok: false,
      error: msg,
      rateLimited: res.status === 429 || /hour|limit|1 per/i.test(msg),
    };
  }
  return { ok: true, signature: body.signature, sol: body.sol };
}

// ---- Statistik publik (on-chain, jujur) ------------------------------------

export interface PublicStats {
  /** Jumlah market UPDOWN yang pernah dibuat. */
  marketCount: number;
  /** Jumlah transaksi yang menyentuh PDA market UPDOWN (getSignaturesForAddress). */
  totalTxs: number;
  /** Wallet unik (fee payer) dari transaksi yang berhasil diparse. */
  uniqueWallets: number;
  /** true bila sebagian transaksi gagal diparse (angka uniqueWallets = batas bawah). */
  partial: boolean;
}

/**
 * Hitung statistik dari chain — TIDAK ada angka karangan.
 * - totalTxs: getSignaturesForAddress per market PDA (maks 100/market).
 * - uniqueWallets: fee payer dari transaksi yang berhasil di-parse
 *   (maks 40 tx/market, chunk 10 — hemat RPC devnet yang rate-limit keras).
 * Bila RPC gagal, lempar error — pemanggil menampilkan "belum tersedia", bukan 0 palsu.
 */
export async function getPublicStats(
  client: PmAmmClient,
  markets: UpdownMarket[],
): Promise<PublicStats> {
  const connection = client.connection;
  let totalTxs = 0;
  const wallets = new Set<string>();
  let partial = false;

  for (const m of markets) {
    const sigs = await connection.getSignaturesForAddress(m.pda, { limit: 100 });
    totalTxs += sigs.length;
    const sample = sigs.slice(0, 40);
    for (let i = 0; i < sample.length; i += 10) {
      const chunk = sample.slice(i, i + 10);
      try {
        const txs = await connection.getTransactions(
          chunk.map((s) => s.signature),
          { maxSupportedTransactionVersion: 0 },
        );
        for (const tx of txs) {
          if (!tx) {
            partial = true;
            continue;
          }
          // Message (legacy) → getAccountKeys() = PublicKey[];
          // MessageV0 → getAccountKeys() = { staticAccountKeys: PublicKey[] }.
          const keys = tx.transaction.message.getAccountKeys() as
            | PublicKey[]
            | { staticAccountKeys: PublicKey[] };
          const payer = Array.isArray(keys)
            ? keys[0]
            : keys.staticAccountKeys[0];
          if (payer) wallets.add(payer.toBase58());
        }
      } catch {
        partial = true;
      }
    }
  }

  return {
    marketCount: markets.length,
    totalTxs,
    uniqueWallets: wallets.size,
    partial,
  };
}
