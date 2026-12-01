import { describe, test, expect } from 'bun:test'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { resolveDatabaseUrl, createDb, PG_BUILD_PLACEHOLDER } from '../src/lib/db'
import { resolveSqliteUrl } from '../src/lib/prisma-adapter'
import {
  LOT_GOVERNANCE_COLUMNS,
  lotGovernanceColumnsReady,
  resetLotGovernanceProbe,
  __resetLotGovernanceCacheForTests,
} from '../src/lib/lot-governance'

/**
 * v1.313.1 — Prisma 6 → 7 (7.10.1) pin pogodba.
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

describe('v1.313.1 — Prisma 7 pin pogodba', () => {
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

  test('v6 flaga nista več nikje (ci, gitlab, dockerfile, lokalna orodja)', () => {
    const places = [
      '.github/workflows/ci.yml',
      '.gitlab-ci.yml',
      'deploy/Dockerfile',
      'scripts/demo-start.ts',
      'src/lib/local-setup.ts',
      'src/lib/local-migrate.ts',
      'scripts/drift-check.ts',
    ]
    for (const p of places) {
      const src = read(p)
      // flag kot KODA (string argument ali shell argument) — zgodovinski omembi v6
      // v komentarjih sta dovoljeni (v6: `--to-schema-datamodel`), uporaba v ukazu ni
      expect(src).not.toMatch(/['"]--skip-generate['"]/)
      expect(src).not.toMatch(/['"]--to-schema-datamodel['"]/)
      if (p === 'deploy/Dockerfile') {
        expect(src).not.toContain('--skip-generate')
      }
    }
    // selfhost-kit.ts sme omenjati --skip-generate izključno kot prepovedan niz
    const kit = read('src/lib/selfhost-kit.ts')
    const requiredBlock = kit.slice(kit.indexOf('DOCKERFILE_REQUIRED'), kit.indexOf('DOCKERFILE_FORBIDDEN'))
    expect(requiredBlock).not.toContain('--skip-generate')
    expect(kit.slice(kit.indexOf('DOCKERFILE_FORBIDDEN'))).toContain("'--skip-generate'")

    // drift-check uporablja --from-config-datasource in posreduje DATABASE_URL: fromUrl
    const drift = read('scripts/drift-check.ts')
    expect(drift).toContain('--from-config-datasource')
    expect(drift).toMatch(/env:\s*\{\s*\.\.\.process\.env,\s*DATABASE_URL:\s*fromUrl\s*\}/)
  })

  test('db.ts fail-fast v oblačni produkciji brez DATABASE_URL; fallback dovoljen samo lokalno / v dev / pri build fazi', () => {
    expect(() => resolveDatabaseUrl({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(/DATABASE_URL/)
    expect(() => resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL: '   ' } as NodeJS.ProcessEnv)).toThrow(
      /DATABASE_URL/,
    )
    expect(() =>
      resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL: ' file:./db/dev.db ' } as NodeJS.ProcessEnv),
    ).toThrow(/presledkov/)
    expect(resolveDatabaseUrl({ NODE_ENV: 'production', RESTAURANTOS_LOCAL: '1' } as NodeJS.ProcessEnv)).toBe(
      'file:./db/dev.db',
    )
    expect(
      resolveDatabaseUrl({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' } as NodeJS.ProcessEnv),
    ).toBe('file:./db/dev.db')
    expect(resolveDatabaseUrl({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toBe('file:./db/dev.db')
    expect(
      resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://neon/db' } as NodeJS.ProcessEnv),
    ).toBe('postgresql://neon/db')
  })

  test('createDb v phase-production-build brez DATABASE_URL poskusi Postgres placeholder pred SQLite fallbackom (visual-smoke fix)', () => {
    const buildEnv = { NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' } as NodeJS.ProcessEnv

    // 1. Postgres-generiran klient: sprejme postgresql:// placeholder brez poskusa SQLite fallbacka
    const pgTried: string[] = []
    const pgPick = createDb(buildEnv, (u) => {
      pgTried.push(u)
      return { tag: u } as never
    })
    expect(pgTried).toEqual([PG_BUILD_PLACEHOLDER])
    expect(pgPick.adapterUrl).toBe(PG_BUILD_PLACEHOLDER)

    // 2. SQLite-generiran klient: zavrne postgresql:// in varno pade nazaj na file:./db/dev.db
    const sqliteTried: string[] = []
    const sqlitePick = createDb(buildEnv, (u) => {
      sqliteTried.push(u)
      if (u.startsWith('postgresql://')) throw new Error('adapter mismatch')
      return { tag: u } as never
    })
    expect(sqliteTried).toEqual([PG_BUILD_PLACEHOLDER, 'file:./db/dev.db'])
    expect(sqlitePick.adapterUrl).toBe('file:./db/dev.db')

    // 3. Eksplicitni lokalni build (RESTAURANTOS_LOCAL=1): preskoci Postgres placeholder
    const localTried: string[] = []
    const localPick = createDb({ ...buildEnv, RESTAURANTOS_LOCAL: '1' } as NodeJS.ProcessEnv, (u) => {
      localTried.push(u)
      return { tag: u } as never
    })
    expect(localTried).toEqual(['file:./db/dev.db'])
    expect(localPick.adapterUrl).toBe('file:./db/dev.db')

    // 4. Empirični zagon modula v čistem podprocesu pod phase-production-build brez DATABASE_URL
    const r = spawnSync(
      process.execPath,
      [
        '-e',
        "delete process.env.DATABASE_URL; delete process.env.RESTAURANTOS_LOCAL; import('./src/lib/db.ts').then(m => { if (!m.db) process.exit(2); })",
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' },
      },
    )
    expect(r.status).toBe(0)
  })

  test('prisma-adapter resolveSqliteUrl ohrani CWD pot in reši legacy prisma/ bazo samo če CWD še ne obstaja', () => {
    const dir = mkdtempSync(join(tmpdir(), 'v3120-sqlite-url-'))
    try {
      mkdirSync(join(dir, 'prisma', 'db'), { recursive: true })
      writeFileSync(join(dir, 'prisma', 'db', 'dev.db'), '')
      expect(resolveSqliteUrl('file:./db/dev.db', dir)).toBe(
        `file:${join(dir, 'prisma', 'db', 'dev.db').replace(/\\/g, '/')}`,
      )

      mkdirSync(join(dir, 'db'), { recursive: true })
      writeFileSync(join(dir, 'db', 'dev.db'), '')
      expect(resolveSqliteUrl('file:./db/dev.db', dir)).toBe('file:./db/dev.db')
      expect(resolveSqliteUrl('file::memory:', dir)).toBe('file::memory:')
      expect(resolveSqliteUrl('postgresql://localhost/app', dir)).toBe('postgresql://localhost/app')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('lotGovernanceColumnsReady preverja sistemski katalog brez aborta Postgres transakcije (25P02)', async () => {
    const origUrl = process.env.DATABASE_URL
    __resetLotGovernanceCacheForTests()
    try {
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app'
      const queries: string[] = []
      const pgPreDdlTx = {
        $queryRawUnsafe: async (q: string) => {
          queries.push(q)
          return [] // pre-DDL: noben stolpec še ne obstaja, brez SQL napake
        },
      }
      expect(await lotGovernanceColumnsReady(pgPreDdlTx)).toBe(false)
      expect(queries[0]).toContain('information_schema.columns')
      expect(queries[0]).not.toContain('FROM "InventoryBatch"')

      __resetLotGovernanceCacheForTests()
      const pgReadyTx = {
        $queryRawUnsafe: async () => LOT_GOVERNANCE_COLUMNS.map((c) => ({ column_name: c })),
      }
      expect(await lotGovernanceColumnsReady(pgReadyTx)).toBe(true)

      __resetLotGovernanceCacheForTests()
      process.env.DATABASE_URL = 'file:./db/ci-fresh.db'
      const sqliteQueries: string[] = []
      const sqliteTx = {
        $queryRawUnsafe: async (q: string) => {
          sqliteQueries.push(q)
          return LOT_GOVERNANCE_COLUMNS.map((name) => ({ name }))
        },
      }
      expect(await lotGovernanceColumnsReady(sqliteTx)).toBe(true)
      expect(sqliteQueries[0]).toContain('PRAGMA table_info("InventoryBatch")')

      // Zastarel pre-DDL probe ne sme povoziti novejšega reset + true rezultata
      __resetLotGovernanceCacheForTests()
      let releaseSlow!: () => void
      const slowPreDdl = {
        $queryRawUnsafe: () =>
          new Promise<unknown[]>((res) => {
            releaseSlow = () => res([])
          }),
      }
      const inFlight = lotGovernanceColumnsReady(slowPreDdl)
      resetLotGovernanceProbe()
      expect(await lotGovernanceColumnsReady(sqliteTx)).toBe(true)
      releaseSlow()
      expect(await inFlight).toBe(false)
      expect(await lotGovernanceColumnsReady({ $queryRawUnsafe: async () => [] })).toBe(true)
    } finally {
      __resetLotGovernanceCacheForTests()
      if (origUrl === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = origUrl
    }
  })

  test('seed.ts in seed-demo.ts zavrneta prazen DATABASE_URL (brez tihega pisanja v dev.db)', () => {
    for (const script of ['prisma/seed.ts', 'prisma/seed-demo.ts']) {
      const r = spawnSync(process.execPath, [script], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: '   ' },
      })
      expect(r.status).not.toBe(0)
      expect(`${r.stdout ?? ''}${r.stderr ?? ''}`).toContain('DATABASE_URL')
    }
  })

  test('worklog vrh nosi Task ID tega vala', () => {
    const wl = read('worklog.md')
    expect(wl.slice(0, 20000)).toContain('Task ID: v1.314.32-systematic-audit-fixes-01')
  })
})
