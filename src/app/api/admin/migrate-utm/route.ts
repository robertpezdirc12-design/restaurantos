import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requireCentralRole, isResponse, ok, fail } from '@/lib/api'
import { writeAudit } from '@/lib/audit-chain'

/**
 * GAPWAVE v1.311.0 (PRIMERJAVA — UTM kampanje) — enkratna produkcijska
 * migracija: Order.utmJson (prvi stik oglaševalske kampanje za spletna
 * naročila). Neon Postgres nima stolpca dokler lastnik ne klikne te rute
 * (Enterprise → Shema migracije → en klik); dev SQLite gre prek `prisma db push`.
 *
 * Samo za centralne vloge (requireCentralRole — DB vloga owner/admin; N4 audit P1).
 * Idempotentno (ADD COLUMN IF NOT EXISTS — enaka politika kot migrate-issue3).
 * Brez prostoformskega SQL — izvajajo se IZKLJUČNO fiksne, aditivne ALTER izjave.
 * Audit: SCHEMA_MIGRATION_GAPWAVE_UTM.
 */
const DDL = [
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "utmJson" TEXT NOT NULL DEFAULT '{}'`,
]

export async function POST(req: NextRequest) {
  const user = await requireCentralRole(req)
  if (isResponse(user)) return user

  try {
    const applied: string[] = []
    for (const ddl of DDL) {
      try {
        await db.$executeRawUnsafe(ddl)
        applied.push(ddl.slice(0, 80))
      } catch (e) {
        const msg = (e as Error).message || ''
        if (msg.includes('already exists')) continue // idempotentno — preskoči
        throw e
      }
    }

    await writeAudit(db, {
      userId: user.sub,
      action: 'SCHEMA_MIGRATION_GAPWAVE_UTM',
      entityType: 'Database',
      entityId: 'production',
      details: `Order.utmJson — izvedenih: ${applied.length}/${DDL.length}`,
    })

    return ok({ results: [{ id: 'gapwave_utm', applied, skipped: applied.length === 0 }] })
  } catch (e) {
    return fail(`Migracija ni uspela: ${(e as Error).message}`, 500)
  }
}
