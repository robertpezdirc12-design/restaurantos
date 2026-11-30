// Prisma 7 zahteva driver adapter — `new PrismaClient()` brez adapterja
// vrže "PrismaClient requires a driver adapter". Ta izbira glede na
// DATABASE_URL:
//   `file:`       → libsql (lokalna/CI SQLite datoteka; better-sqlite3 je
//                   odpadel, ker se ne da zgraditi v peskovniku — node-gyp
//                   headers so blokirani)
//   `postgresql:` → pg (produkcijski Neon)
//
// timestampFormat: query engine (Prisma 6) je `DateTime` shranjeval kot
// INTEGER (epoch ms). Privzeti način libsql adapterja (Prisma 7) je ISO8601
// TEXT — na obstoječih bazah bi se mešala oba formata in SQLite `ORDER BY`
// razvršča NUMBER pred TEXT, kar bi ZLOMILO vrstni red po `createdAt`
// (demo-login bi izbral račun po naključju, poročila bi vrstila napačno).
// `unixepoch-ms` ohrani v6 format → obstoječe baze ostanejo konsistentne.
//
// Oba adapterja sta v dependencies — Next.js bundler in bun test vidita oba.
// Uporabljajo jo db.ts, local-setup, seed in seed-demo.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaLibSql } from '@prisma/adapter-libsql'

/**
 * Prisma 6 je relativne `file:` poti (npr. `file:./db/dev.db`) razreševal glede
 * na `prisma/`, Prisma 7 + libsql pa jih razrešuje glede na delovno mapo (koren).
 * Če relativna pot glede na delovno mapo še ne obstaja, obstaja pa obstoječa
 * lokalna baza iz Prisma 6 v `prisma/`, jo preusmerimo nanjo.
 */
export function resolveSqliteUrl(url: string, cwd: string = process.cwd()): string {
  if (!url.startsWith('file:')) return url
  const qIdx = url.indexOf('?')
  const rawPath = qIdx >= 0 ? url.slice(5, qIdx) : url.slice(5)
  const query = qIdx >= 0 ? url.slice(qIdx) : ''
  if (!rawPath || rawPath.startsWith(':memory:') || path.isAbsolute(rawPath) || /^[A-Za-z]:[/\\]/.test(rawPath)) {
    return url
  }
  const cwdPath = path.resolve(cwd, rawPath)
  if (existsSync(cwdPath)) return url
  const legacyPath = path.resolve(cwd, 'prisma', rawPath)
  if (existsSync(legacyPath)) {
    return `file:${legacyPath.replace(/\\/g, '/')}${query}`
  }
  return url
}

export function createPrismaAdapter(url: string) {
  return url.startsWith('file:')
    ? new PrismaLibSql({ url: resolveSqliteUrl(url) }, { timestampFormat: 'unixepoch-ms' })
    : new PrismaPg({ connectionString: url })
}
