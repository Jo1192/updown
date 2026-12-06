// Koneksi Solana devnet — placeholder, tanpa wallet sungguhan.
// Wallet connect (wallet-adapter) ditambah saat build 1–8 Des.

import { Connection, clusterApiUrl } from "@solana/web3.js";

export const RPC_URL =
  import.meta.env.VITE_SOLANA_RPC_URL ?? clusterApiUrl("devnet");

let connection: Connection | null = null;

/** Koneksi RPC devnet (singleton). Dipakai setelah `npm install`. */
export function getConnection(): Connection {
  if (!connection) {
    connection = new Connection(RPC_URL, "confirmed");
  }
  return connection;
}
