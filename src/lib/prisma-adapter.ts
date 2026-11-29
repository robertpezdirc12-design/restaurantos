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
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaLibSql } from '@prisma/adapter-libsql'

export function createPrismaAdapter(url: string) {
  return url.startsWith('file:')
    ? new PrismaLibSql({ url }, { timestampFormat: 'unixepoch-ms' })
    : new PrismaPg({ connectionString: url })
}
