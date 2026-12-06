# programs/ — Program on-chain (PLACEHOLDER)

Belum ada program di sini. Keputusan W2 yang menentukan isinya:

- **Opsi A (kemungkinan besar): tidak perlu program sendiri.**
  Produk memakai program pm-AMM ($PREDICT) yang sudah ada — frontend
  memanggilnya via SDK/IDL. Folder ini tetap kosong / hanya berisi catatan.
- **Opsi B: program pendamping (mis. escrow/registry market sendiri).**
  Bila riset W2 menunjukkan perlu program Anchor sendiri, buat di sini
  dengan `anchor init` — JANGAN tulis program final sebelum riset W2.

Aturan: devnet saja, tanpa dana nyata.

## Keputusan (prep, 26 Nov 2026 — ADR-001, lihat docs/adr-001-anchor-vs-web3js.md)
Opsi A DITERIMA: tidak ada program sendiri. Produk memakai program pm-AMM
yang sudah ter-deploy di devnet via @pm-amm/sdk. Folder ini tetap kosong.
