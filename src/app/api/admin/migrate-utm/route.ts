import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requireCentralRole, isResponse, ok, fail } from '@/lib/api'
import { writeAudit } from '@/lib/audit-chain'
import { isMissingSchemaError } from '@/lib/prisma-missing'
import { describeDbError, logDbError } from '@/lib/db-error'

/**
 * GAPWAVE v1.311.0 (PRIMERJAVA — UTM kampanje) — enkratna produkcijska
 * migracija: Order.utmJson (prvi stik oglaševalske kampanje za spletna
 * naročila). Neon Postgres nima stolpca dokler lastnik ne klikne te rute
 * (Enterprise → Shema migracije → en klik); dev SQLite gre prek `prisma db push`.
 *
 * Samo za centralne vloge (requireCentralRole — DB vloga owner/admin; N4 audit P1).
 * Idempotentno (ADD COLUMN IF NOT EXISTS — enaka politika kot migrate-issue3).
 * BREZ prostoformskega SQL — izvajajo se IZKLJUČNO fiksne, aditivne ALTER izjave.
 *
 * Issue#3 vzorec (kot migrate-job-tip-points, v266): pre-probe stolpca →
 * alreadyApplied (BREZ drugega audita pri ponovnem klicu) + tableExists
 * guard → 409 s prijaznim sporočilom (namesto surove PG napake). Audit
 * SCHEMA_MIGRATION_GAPWAVE_UTM se zapiše SAMO ob pravem izvajanju.
 */
const DDL = [
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "utmJson" TEXT NOT NULL DEFAULT '{}'`,
]

async function utmColumnPresent(): Promise<boolean> {
  try {
    await db.$queryRawUnsafe(`SELECT "utmJson" FROM "Order" LIMIT 1`)
    return true
  } catch (e) {
    if (isMissingSchemaError(e)) return false
    throw e
  }
}

async function orderTableExists(): Promise<boolean> {
  try {
    await db.$queryRawUnsafe('SELECT 1 FROM "Order" LIMIT 1')
    return true
  } catch (e) {
    if (isMissingSchemaError(e)) return false
    throw e
  }
}

export async function POST(req: NextRequest) {
  const user = await requireCentralRole(req)
  if (isResponse(user)) return user

  try {
    // Pre-probe: stolpec že obstaja → alreadyApplied, BREZ audita (idempotentno).
    if (await utmColumnPresent()) {
      return ok({ results: [{ id: 'gapwave_utm', applied: [], skipped: true }], alreadyApplied: true })
    }
    if (!(await orderTableExists())) {
      return fail('Tabela Order ne obstaja — baza ni inicializirana.', 409)
    }

    const applied: string[] = []
    for (const ddl of DDL) {
      try {
        await db.$executeRawUnsafe(ddl)
        applied.push(ddl.slice(0, 80))
      } catch (e) {
        const msg = (e as Error).message || ''
        if (msg.includes('already exists')) continue // dirktni race — idempotentno
        throw e
      }
    }

    if (applied.length > 0) {
      await writeAudit(db, {
        userId: user.sub,
        action: 'SCHEMA_MIGRATION_GAPWAVE_UTM',
        entityType: 'Database',
        entityId: 'production',
        details: `Order.utmJson — izvedenih: ${applied.length}/${DDL.length}`,
      })
    }

    return ok({
      results: [{ id: 'gapwave_utm', applied, skipped: applied.length === 0 }],
      alreadyApplied: applied.length === 0,
    })
  } catch (e) {
    logDbError('migrate-utm', e)
    const d = describeDbError(e)
    return fail(`Infrastrukturna napaka pri preverbi/migraciji (${d.code}/${d.category}).`, 500)
  }
}
