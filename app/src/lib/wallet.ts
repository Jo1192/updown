// Wallet untuk UPDOWN (devnet saja).
//
// Dua jalur, tanpa paket wallet-adapter baru:
// 1. Phantom — via window.solana (extension), signTransaction langsung.
// 2. Burner — Keypair.generate() untuk juri tanpa wallet; secretKey disimpan
//    di localStorage (DEVNET SAJA — jangan pernah dipakai di mainnet, dan
//    jangan isi dengan dana sungguhan). Didanai otomatis via faucet API.
//
// Phantom HARUS di mode Devnet (Settings → Change Network → Devnet) —
// kalau tidak, transaksi akan gagal / mengarah ke mainnet.

import { AnchorProvider, Wallet as AnchorWallet } from "@anchor-lang/core";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getConnection } from "./solana";
import { claimFaucet, type FaucetResult } from "./pmmm";

export type WalletKind = "phantom" | "burner";

export interface ConnectedWallet {
  kind: WalletKind;
  publicKey: PublicKey;
  provider: AnchorProvider;
  disconnect: () => Promise<void>;
}

// ---- Phantom (window.solana) ----------------------------------------------

export interface PhantomProvider {
  isPhantom?: boolean;
  publicKey: PublicKey | null;
  isConnected: boolean;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: PublicKey }>;
  disconnect(): Promise<void>;
  signTransaction<T>(tx: T): Promise<T>;
  signAllTransactions<T>(txs: T[]): Promise<T[]>;
}

declare global {
  interface Window {
    solana?: PhantomProvider;
  }
}

export function isPhantomAvailable(): boolean {
  return typeof window !== "undefined" && !!window.solana?.isPhantom;
}

function providerFromPhantom(phantom: PhantomProvider): AnchorProvider {
  // AnchorProvider hanya butuh { publicKey, signTransaction, signAllTransactions }.
  const wallet = {
    publicKey: phantom.publicKey as PublicKey,
    signTransaction: <T>(tx: T) => phantom.signTransaction(tx),
    signAllTransactions: <T>(txs: T[]) => phantom.signAllTransactions(txs),
  };
  return new AnchorProvider(getConnection(), wallet, { commitment: "confirmed" });
}

export async function connectPhantom(): Promise<ConnectedWallet> {
  const phantom = window.solana;
  if (!phantom || !phantom.isPhantom) {
    throw new Error(
      "Phantom tidak ditemukan. Pasang ekstensi Phantom, lalu refresh halaman ini.",
    );
  }
  const { publicKey } = await phantom.connect();
  return {
    kind: "phantom",
    publicKey,
    provider: providerFromPhantom(phantom),
    disconnect: async () => {
      await phantom.disconnect();
    },
  };
}

// ---- Burner wallet (devnet saja, untuk juri tanpa wallet) ------------------

const BURNER_STORAGE_KEY = "updown-burner-secret-v1";

export function loadBurnerKeypair(): Keypair | null {
  try {
    const raw = localStorage.getItem(BURNER_STORAGE_KEY);
    if (!raw) return null;
    const arr = JSON.parse(raw) as number[];
    if (!Array.isArray(arr) || arr.length !== 64) return null;
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  } catch {
    return null;
  }
}

export function createBurnerWallet(): Keypair {
  const kp = Keypair.generate();
  localStorage.setItem(
    BURNER_STORAGE_KEY,
    JSON.stringify(Array.from(kp.secretKey)),
  );
  return kp;
}

export function getOrCreateBurnerWallet(): Keypair {
  return loadBurnerKeypair() ?? createBurnerWallet();
}

export function clearBurnerWallet(): void {
  localStorage.removeItem(BURNER_STORAGE_KEY);
}

/** Danai burner via faucet (1.000 mUSDC + SOL, limit 1 klaim/jam/wallet). */
export async function fundBurnerViaFaucet(
  pubkey: PublicKey,
): Promise<FaucetResult> {
  return claimFaucet(pubkey);
}

export function connectBurner(): ConnectedWallet {
  const kp = getOrCreateBurnerWallet();
  const provider = new AnchorProvider(getConnection(), new AnchorWallet(kp), {
    commitment: "confirmed",
  });
  return {
    kind: "burner",
    publicKey: kp.publicKey,
    provider,
    disconnect: async () => {
      // Burner tetap tersimpan di localStorage (bisa dipakai lagi);
      // hapus permanen via clearBurnerWallet() dari UI.
    },
  };
}

/** Saldo SOL (untuk cek kecukupan fee) — human SOL. */
export async function getSolBalance(pubkey: PublicKey): Promise<number> {
  const lamports = await getConnection().getBalance(pubkey);
  return lamports / 1_000_000_000;
}
