import { PrismaClient, Prisma } from '@prisma/client'
import { createPrismaAdapter } from './prisma-adapter'

// Query log je IZBIREN (audit okt-2026 №23). Pri prižganem logu celoten testni
// proračun natisne 17.044.192 B (59.255 `prisma:query` vrstic), kar je nad
// 4.194.304 B omejitvijo GitLab-jevega jobskega loga: quality-gate umre sredi
// testov, zato se `check-secrets.sh` in `check-schema-drift.cjs` nikoli ne
// izvedeta. V produkciji isti izpis nosi obliko vsakega posega v log drain.
// Prejšnja vrednost `['query']` je bila hkrati edina stopnja, zato Prisma
// svojih `warn`/`error` sporočil ni pisala nikoli.
// Ročno razhroščevanje lokalno: PRISMA_LOG_QUERIES=1.
const LOG_LEVELS: Prisma.LogLevel[] =
  process.env.PRISMA_LOG_QUERIES === '1' ? ['query', 'warn', 'error'] : ['warn', 'error']

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DATABASE_URL
  const url = raw?.trim()
  if (url) {
    if (raw !== url) {
      throw new Error('[db] DATABASE_URL ne sme vsebovati vodilnih ali končnih presledkov.')
    }
    return url
  }
  if (
    env.NODE_ENV === 'production' &&
    env.RESTAURANTOS_LOCAL !== '1' &&
    env.NEXT_PHASE !== 'phase-production-build'
  ) {
    throw new Error('[db] DATABASE_URL mora biti nastavljen v oblačni produkciji.')
  }
  return 'file:./db/dev.db'
}

export const PG_BUILD_PLACEHOLDER = 'postgresql://placeholder:placeholder@localhost:5432/placeholder'

// Prisma 7: driver adapter je obvezen (glej ./prisma-adapter).
export function createDb(
  env: NodeJS.ProcessEnv = process.env,
  buildClient: (url: string) => PrismaClient = (u) =>
    new PrismaClient({
      adapter: createPrismaAdapter(u),
      log: LOG_LEVELS,
    }),
): { client: PrismaClient; adapterUrl: string } {
  const url = resolveDatabaseUrl(env)
  if (
    !env.DATABASE_URL?.trim() &&
    env.NEXT_PHASE === 'phase-production-build' &&
    env.RESTAURANTOS_LOCAL !== '1'
  ) {
    // Next.js build brez DATABASE_URL (npr. CI visual-smoke) lahko gradi z
    // obema generiranima klientoma: Postgres (`schema.prisma`) ali SQLite
    // zrcalo (`schema.sqlite.prisma`). Brez tega poskusa bi fallback `file:`
    // izbral PrismaLibSql proti Postgres klientu in vrgel ob Collecting page data.
    try {
      return { client: buildClient(PG_BUILD_PLACEHOLDER), adapterUrl: PG_BUILD_PLACEHOLDER }
    } catch {
      return { client: buildClient(url), adapterUrl: url }
    }
  }
  return { client: buildClient(url), adapterUrl: url }
}

export const db = globalForPrisma.prisma ?? createDb().client

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db