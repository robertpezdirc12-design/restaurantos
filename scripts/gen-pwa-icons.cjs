#!/usr/bin/env node
/**
 * OPS-4 (v1.67.0) — generator PWA ikon (tablica/PWA val).
 * Renderira inline SVG (blagajna/lončnica v brand emerald) v PNG velikosti,
 * ki jih zahteva manifest (192/512) + apple-touch-icon (180).
 * Zagon: node scripts/gen-pwa-icons.cjs (idempotentno; overwrite).
 *
 * ZAMENJVA VIR (2026-11-28): obliko je v Figma narisal lastnikov Figma agent
 * (https://www.figma.com/design/oSwa5qvPWqWHjARPeuJmSq/Untitled?node-id=0-1,
 *  frame "pwa-icon"2:3:512×512, rx112, #047857; cloche2:33 = handle2:34
 *  krog36 @ (238,146) + dome2:35 polkrog300×150 @ (106,174) +
 *  serving-tray2:36 capsule300×24 @ (106,342) — vse belo).
 * SVG rekonstruiran iz Figma bounding boxov (S3 export CDN je v peskovniku
 * blokiran); geometrija = točni koordinati, oblike primitive (krog/polkrog/
 * capsule) kot v datoteki.
 */
const sharp = require('sharp')
const fs = require('fs')
const path = require('path')

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#047857"/>
  <g fill="#ffffff">
    <!-- cloche (Figma2:33): handle krog + dome polkrog + serving-tray capsule -->
    <circle cx="256" cy="164" r="18"/>
    <path d="M106 324a150 150 0 0 1 300 0z"/>
    <rect x="106" y="342" width="300" height="24" rx="12"/>
  </g>
</svg>
`

async function main() {
  const pub = path.join(__dirname, '..', 'public')
  fs.mkdirSync(pub, { recursive: true })
  const sizes = [
    ['pwa-icon-192.png', 192],
    ['pwa-icon-512.png', 512],
    ['apple-touch-icon.png', 180],
  ]
  for (const [name, size] of sizes) {
    await sharp(Buffer.from(svg)).resize(size, size).png().toFile(path.join(pub, name))
    console.log('generated', name, size)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
