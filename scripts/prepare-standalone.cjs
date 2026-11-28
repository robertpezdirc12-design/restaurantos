#!/usr/bin/env node
// Pripravi Next.js standalone mapo za `npm start`.
//
// Problem: `next build` v .next/standalone NE kopira `public/` in `.next/static`
// (Next to prepusti gostitelju — Vercel jih servira sam, deploy/Dockerfile pa
// kopira z COPY). Brez teh dveh kopij lokalni `npm start` vrne404 za vse
// statične poti (manifest, ikone, logo, robots) — strani so videti "pokvarjene",
// čeprav aplikacija deluje.
//
// Rešitev: pred zagonom strežnika enkratno posnemi obe mapi (idempotentno).
// Ugotovljeno2026-11-28 ob preizkusu "ali sploh deluje" (build200, statika404).
const fs = require('node:fs')
const path = require('node:path')

const root = process.cwd()
const pairs = [
  ['public', '.next/standalone/public'],
  ['.next/static', '.next/standalone/.next/static'],
]

for (const [from, to] of pairs) {
  const src = path.join(root, from)
  const dst = path.join(root, to)
  if (!fs.existsSync(src)) {
    console.error(`[prepare-standalone] manjka vir: ${from} (najprej \`npm run build\`)`)
    process.exit(1)
  }
  fs.rmSync(dst, { recursive: true, force: true })
  fs.cpSync(src, dst, { recursive: true })
  console.log(`[prepare-standalone] ${from} → ${to}`)
}
