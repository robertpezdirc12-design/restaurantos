// Prisma 7 — konfiguracijska datoteka (NOVO v7; shema ne sme več vsebovati
// `url = env(...)`, zato je URL preseljen sem).
//
// ZAKAJ FALLBACK NAMESTO `env()` helperja: `env('DATABASE_URL')` iz
// `prisma/config` THROWA (`PrismaConfigEnvError`), če spremenljivke ni v
// `process.env`, in c12 loader ima `dotenv: false` — `.env` se NE naloži
// niti pri `generate`. Okolja kot `typecheck-prod` in `postinstall` namenoma
// nimajo DATABASE_URL (glej komentar v .github/workflows/ci.yml) in bi z
// `env()` padla. Fallback je zato nujen; povezava se itak ne vzpostavi pri
// `generate`/`validate`.
//
// Izbira sheme sledi obstoječi postinstall logiki (scripts/prisma-postinstall.cjs):
// `file:` URL → lokalna SQLite zrcalna shema, sicer produkcijska Postgres shema.
// Vsi ukazi v repoju sicer nosijo eksplicitni `--schema`/`--to-schema`, zato
// je to le default, ki prepreči padec, ko flaga ni.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'prisma/config'

const url = process.env.DATABASE_URL || 'file:./db/dev.db'
const schema = url.startsWith('file:')
  ? 'prisma/schema.sqlite.prisma'
  : 'prisma/schema.prisma'

function resolveCliSqliteUrl(rawUrl: string): string {
  if (!rawUrl.startsWith('file:')) return rawUrl
  const qIdx = rawUrl.indexOf('?')
  const rawPath = qIdx >= 0 ? rawUrl.slice(5, qIdx) : rawUrl.slice(5)
  const query = qIdx >= 0 ? rawUrl.slice(qIdx) : ''
  if (!rawPath || rawPath.startsWith(':memory:') || path.isAbsolute(rawPath) || /^[A-Za-z]:[/\\]/.test(rawPath)) {
    return rawUrl
  }
  if (existsSync(path.resolve(process.cwd(), rawPath))) return rawUrl
  const legacyPath = path.resolve(process.cwd(), 'prisma', rawPath)
  if (existsSync(legacyPath)) return `file:${legacyPath.replace(/\\/g, '/')}${query}`
  return rawUrl
}

export default defineConfig({
  schema,
  datasource: { url: resolveCliSqliteUrl(url) },
})
