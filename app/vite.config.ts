// Vite config — alias Buffer ke paket `buffer` yang sudah terinstal, supaya
// @solana/web3.js + @anchor-lang/core + @pm-amm/sdk jalan di browser.
// Tanpa paket baru: `buffer` 6.0.3 sudah ada di node_modules repo root.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      buffer: "buffer",
    },
  },
  define: {
    // Beberapa dep (web3.js / anchor) masih merujuk `global` (Node).
    global: "globalThis",
  },
  optimizeDeps: {
    include: ["buffer"],
  },
});
