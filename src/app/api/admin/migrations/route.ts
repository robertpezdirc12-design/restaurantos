import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { requireCentralRole, isResponse, ok, fail } from '@/lib/api'
import { nid } from '@/lib/map'
import { SCHEMA_MIGRATIONS, schemaMigrationsStatus } from '@/lib/schema-migrations'
import { POST as issue3POST } from '../migrate-issue3/route'
import { POST as issue4POST } from '../migrate-issue4/route'
import { POST as issue1s6POST } from '../migrate-issue1-s6/route'
import { POST as issue1s7POST } from '../migrate-issue1-s7/route'
import { POST as issue10POST } from '../migrate-issue10/route'
import { POST as issue11POST } from '../migrate-issue11/route'
import { POST as issue12POST } from '../migrate-issue12/route'
import { POST as issue13POST } from '../migrate-issue13/route'
import { POST as haccpPlansPOST } from '../migrate-haccp-plans/route'
import { POST as stroskiKategorijePOST } from '../migrate-stroski-kategorije/route'
import { POST as cleanerRolePOST } from '../migrate-cleaner-role/route'
import { POST as paylinkPOST } from '../migrate-paylink/route'
import { POST as paylinkSplitPOST } from '@/app/api/admin/migrate-paylink-split/route'
import { POST as paylinkSessionPOST } from '@/app/api/admin/migrate-paylink-session/route'
import { POST as issue38POST } from '../migrate-issue38/route'
import { POST as apTolerancePOST } from '../migrate-ap-tolerance/route'
import { POST as allergenTruthPOST } from '../migrate-allergen-truth/route'
import { POST as lotGovernancePOST } from '../migrate-lot-governance/route'
import { POST as exceptionPolicyPOST } from '../migrate-exception-policy/route'
import { POST as exceptionReasonsPOST } from '../migrate-exception-reasons/route'
import { POST as cashMovementsPOST } from '../migrate-cash-movements/route'
import { POST as haccpOpsPOST } from '../migrate-haccp-ops/route'
import { POST as reservationWidgetPOST } from '../migrate-reservation-widget/route'
import { POST as managerCallPOST } from '../migrate-manager-call/route'
import { POST as kdsStationsPOST } from '../migrate-kds-stations/route'
import { POST as prepLabelsPOST } from '../migrate-prep-labels/route'
import { POST as payrollPeriodsPOST } from '../migrate-payroll-periods/route'
import { POST as stockTransfersPOST } from '../migrate-stock-transfers/route'
import { POST as einvoiceOutboxPOST } from '../migrate-einvoice-outbox/route'
import { POST as crmCampaignsPOST } from '../migrate-crm-campaigns/route'
import { POST as webPortalPOST } from '../migrate-web-portal/route'
import { POST as orderItemSeatsPOST } from '../migrate-order-item-seats/route'
import { POST as payrollSurchargeRatesPOST } from '../migrate-payroll-surcharge-rates/route'
import { POST as equipmentMaintenancePOST } from '../migrate-equipment-maintenance/route'
import { POST as inventoryEanPOST } from '../migrate-inventory-ean/route'
import { POST as documentsPOST } from '../migrate-documents/route'
import { POST as couponsWaitlistPOST } from '../migrate-coupons-waitlist/route'
import { POST as receiptSnapshotPOST } from '../migrate-receipt-snapshot/route'
import { POST as reservationComboPOST } from '../migrate-reservation-combo/route'
import { POST as checklistRunsPOST } from '../migrate-checklist-runs/route'
import { POST as receiptDisplayPolicyPOST } from '../migrate-receipt-display-policy/route'
import { POST as kdsTicketSequencePOST } from '../migrate-kds-ticket-sequence/route'
import { POST as kdsExpoFirePOST } from '../migrate-kds-expo-fire/route'
import { POST as jobTipPointsPOST } from '../migrate-job-tip-points/route'
import { POST as gapwaveUtmPOST } from '../migrate-utm/route'

/**
 * Task 65 (v1.63.0) — Migracijska konzola: status + en klik za vse DDL korake.
 *
 * Do zdaj je centralna vloga morala vsak produkcijski DDL korak izvesti ročno
 * (9 rut /api/admin/migrate-*). Konzola združi:
 *  - GET  — status vsake migracije (idempotentne probe iz src/lib/schema-migrations.ts)
 *  - POST — uporabi eno ({id}) ali vse čakajoče (brez body): za VSAKO delegira na
 *           obstoječo migrate rutо (ENAK DDL vir + ENAK audit chain — tukaj se DDL
 *           NE podvaja). Napaka ene migracije ne ustavi ostalih (rezultat po posamezni).
 *
 * Samo za centralne vloge (requireCentralRole — DB vloga owner/admin; N4 audit P1).
 * Audit: SCHEMA_MIGRATION_CONSOLE (delegirane rute pišejo svoje SCHEMA_MIGRATION_*).
 */

const HANDLERS: Record<string, (req: NextRequest) => Promise<Response>> = {
  'issue3': issue3POST,
  'issue4': issue4POST,
  'issue1-s6': issue1s6POST,
  'issue1-s7': issue1s7POST,
  'issue10': issue10POST,
  'issue11': issue11POST,
  'issue12': issue12POST,
  'issue13': issue13POST,
  'haccp-plans': haccpPlansPOST,
  'stroski-kategorije': stroskiKategorijePOST,
  'cleaner-role': cleanerRolePOST,
  'paylink': paylinkPOST,
  'paylink-split': paylinkSplitPOST,
  'paylink-session': paylinkSessionPOST,
  'issue38': issue38POST,
  'ap-tolerance': apTolerancePOST,
  'allergen-truth': allergenTruthPOST,
  'lot-governance': lotGovernancePOST,
  'exception-policy': exceptionPolicyPOST,
  'exception-reasons': exceptionReasonsPOST,
  'cash-movements': cashMovementsPOST,
  'haccp-ops': haccpOpsPOST,
  'reservation-widget': reservationWidgetPOST,
  'manager-call': managerCallPOST,
  'kds-stations': kdsStationsPOST,
  'prep-labels': prepLabelsPOST,
  'payroll-periods': payrollPeriodsPOST,
  'stock-transfers': stockTransfersPOST,
  'einvoice-outbox': einvoiceOutboxPOST,
  'crm-campaigns': crmCampaignsPOST,
  'web-portal': webPortalPOST,
  'order-item-seats': orderItemSeatsPOST,
  'payroll-surcharge-rates': payrollSurchargeRatesPOST,
  'equipment-maintenance': equipmentMaintenancePOST,
  'inventory-ean': inventoryEanPOST,
  'documents': documentsPOST,
  'coupons-waitlist': couponsWaitlistPOST,
  'receipt-snapshot': receiptSnapshotPOST,
  'reservation-combo': reservationComboPOST,
  'checklist-runs': checklistRunsPOST,
  'receipt-display-policy': receiptDisplayPolicyPOST,
  'kds-ticket-sequence': kdsTicketSequencePOST,
  'kds-expo-fire': kdsExpoFirePOST,
  'job-tip-points': jobTipPointsPOST,
  'gapwave-utm': gapwaveUtmPOST,
}

interface ConsoleResult {
  id: string
  ok: boolean
  status: number
  detail?: string
}

export async function GET(req: NextRequest) {
  const user = await requireCentralRole(req)
  if (isResponse(user)) return user

  const status = await schemaMigrationsStatus()
  return ok({
    migrations: SCHEMA_MIGRATIONS.map((m) => {
      const s = status.find((x) => x.id === m.id)
      return { id: m.id, descKey: m.descKey, endpoint: m.endpoint, applied: s?.applied ?? false, error: s?.error }
    }),
    pending: status.filter((s) => !s.applied).length,
    allApplied: status.every((s) => s.applied),
  })
}

export async function POST(req: NextRequest) {
  const user = await requireCentralRole(req)
  if (isResponse(user)) return user

  let target: string | null = null
  try {
    const body = (await req.json()) as { id?: string } | null
    target = body?.id ?? null
  } catch { /* brez body = vse čakajoče */ }
  if (target !== null && !HANDLERS[target]) {
    return fail(`Neznana migracija: ${String(target).slice(0, 60)}`, 400)
  }

  const status = await schemaMigrationsStatus()
  const appliedMap = new Map(status.map((s) => [s.id, s]))

  if (target !== null && appliedMap.get(target)?.applied) {
    return ok({ alreadyApplied: true, applied: [] as ConsoleResult[], pending: status.filter((s) => !s.applied).length })
  }

  const targets = SCHEMA_MIGRATIONS.filter((m) => (target === null || m.id === target) && !appliedMap.get(m.id)?.applied)

  // Delegacija na obstoječe rute — isti DDL vir, isti audit chain.
  // Nova Headers brez content-length/typa: notranja POST zahteva nima body-ja.
  const innerHeaders = new Headers(req.headers)
  innerHeaders.delete('content-length')
  innerHeaders.delete('content-type')

  const results: ConsoleResult[] = []
  for (const m of targets) {
    try {
      const inner = new NextRequest(req.url, { method: 'POST', headers: innerHeaders })
      const res = await HANDLERS[m.id](inner)
      const j = (await res.json().catch(() => ({}))) as { error?: string }
      results.push({ id: m.id, ok: res.ok, status: res.status, detail: j.error })
    } catch (e) {
      results.push({ id: m.id, ok: false, status: 500, detail: (e as Error).message })
    }
  }

  await db.auditLog
    .create({
      data: {
        id: nid(),
        userId: user.sub,
        action: 'SCHEMA_MIGRATION_CONSOLE',
        entityType: 'Schema',
        entityId: target ?? 'all_pending',
        details: JSON.stringify({
          requested: target ?? 'all',
          targets: targets.map((t) => t.id),
          results,
        }),
      },
    })
    .catch(() => null)

  const fresh = await schemaMigrationsStatus()
  return ok({
    applied: results,
    pending: fresh.filter((s) => !s.applied).length,
    allApplied: fresh.every((s) => s.applied),
  })
}
