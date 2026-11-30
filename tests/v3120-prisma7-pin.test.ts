import { describe, test, expect } from 'bun:test'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * v1.313.0 — Prisma 6 → 7 (7.10.1) pin pogodba.
 *
 * Migracija je empirično potrjena lokalno (engine cache + db push +6261
 * testov); ta test zaklene STANJE, da se ne razpusti tiho:
 *  - exact pin `prisma` / `@prisma/client` 7.10.1 (NE ^ range — driver
 *    adapterji morajo biti iste verzije kot CLI),
 *  - oba driver adapterja v dependencies (pg za Neon, libsql za SQLite —
 *    better-sqlite3 je bil zavrnjen: node-gyp headers blokirani),
 *  - `prisma.config.ts` obstaja in uporablja FALLBACK, ne `env()` (ki throwa
 *    brez spremenljivke; c12 loader nima dotenv),
 *  - shemi NE vsebujeta `url = env(...)` (v7 prepovedano),
 *  - `timestampFormat: 'unixepoch-ms'` — brez tega v7 piše DateTime kot TEXT
 *    na obstoječe INTEGER baze → SQLite `ORDER BY` razvršča NUMBER pred TEXT
 *    (demo-login izbira po naključju, veriga audit logov pade),
 *  - `--skip-generate` in `--to-schema-datamodel` (v6 flaga) niso več nikje.
 */

const ROOT = join(import.meta.dir, '..')
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')

const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> }

describe('v1.313.0 — Prisma 7 pin pogodba', () => {
  test('prisma in @prisma/client sta exact 7.10.1 (brez ^)', () => {
    expect(pkg.dependencies.prisma).toBe('7.10.1')
    expect(pkg.dependencies['@prisma/client']).toBe('7.10.1')
  })

  test('oba driver adapterja sta v dependencies (pg + libsql, ista verzija)', () => {
    expect(pkg.dependencies['@prisma/adapter-pg']).toBe('7.10.1')
    expect(pkg.dependencies['@prisma/adapter-libsql']).toBe('7.10.1')
    // better-sqlite3 NI dovoljen: node-gyp headers so blokirani v peskovniku
    expect(pkg.dependencies['better-sqlite3']).toBeUndefined()
  })

  test('prisma.config.ts obstaja, izbere shemo po file: in ima fallback (ne env())', () => {
    expect(existsSync(join(ROOT, 'prisma.config.ts'))).toBe(true)
    const cfg = read('prisma.config.ts')
    expect(cfg).toContain('defineConfig')
    expect(cfg).toContain("startsWith('file:')")
    // env() iz prisma/config THROWA (PrismaConfigEnvError) — fallback je nujen
    expect(cfg).toContain("process.env.DATABASE_URL || 'file:./db/dev.db'")
    // ne sme uvoziti env helperja iz prisma/config (komentarji ga smejo omenjati)
    expect(cfg).not.toContain("import { env }")
    expect(cfg).not.toContain("import { defineConfig, env }")
  })

  test('obesi shemi NE vsebujeta url = env(...) (v7 prepovedano)', () => {
    for (const s of ['prisma/schema.prisma', 'prisma/schema.sqlite.prisma']) {
      expect(read(s)).not.toContain('url      = env(')
      expect(read(s)).not.toContain('url = env(')
    }
  })

  test('libsql adapter uporablja timestampFormat unixepoch-ms (v6 kompatibilno shranjevanje)', () => {
    const a = read('src/lib/prisma-adapter.ts')
    expect(a).toContain("timestampFormat: 'unixepoch-ms'")
    //4 site gradijo adapter prek createPrismaAdapter (ne surovi new PrismaClient)
    expect(read('src/lib/db.ts')).toContain('createPrismaAdapter')
    expect(read('src/lib/local-setup.ts')).toContain('createPrismaAdapter')
    expect(read('prisma/seed.ts')).toContain('createPrismaAdapter')
    expect(read('prisma/seed-demo.ts')).toContain('createPrismaAdapter')
  })

  test('v6 flaga nista več nikje (ci, gitlab, lokalna orodja)', () => {
    const places = [
      '.github/workflows/ci.yml',
      '.gitlab-ci.yml',
      'scripts/demo-start.ts',
      'src/lib/local-setup.ts',
      'src/lib/selfhost-kit.ts',
      'src/lib/local-migrate.ts',
      'scripts/drift-check.ts',
    ]
    for (const p of places) {
      const src = read(p)
      // flag kot KODA (string argument) — zgodovinski omembi v6 v komentarjih
      // sta dovoljeni (v6: `--to-schema-datamodel`), uporaba v ukazu ni
      expect(src).not.toMatch(/['"]--skip-generate['"]/)
      expect(src).not.toMatch(/['"]--to-schema-datamodel['"]/)
    }
    // drift-check uporablja zamenjavo za --from-url
    expect(read('scripts/drift-check.ts')).toContain('--from-config-datasource')
  })

  test('worklog vrh nosi Task ID tega vala', () => {
    const wl = read('worklog.md')
    expect(wl.slice(0, 20000)).toContain('Task ID: v1.313.0-14-major-dependencies')
  })
})
