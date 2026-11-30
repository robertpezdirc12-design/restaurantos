#!/usr/bin/env bun
/**
 * Task 45: Schema drift check s "known-issue" allowlist.
 *
 * Pokaže se kot CI korak v .github/workflows/ci.yml (job neon-smoke) in
 * primerja produkcijsko kopijo sheme (Neon ephemeral branch od prod) z
 * prisma/schema.prisma. Razlikuje TRI izide:
 *
 *   1. brez drifta          → exit 0 (zelena)
 *   2. SAMO znani pending drift → exit 0 + ::warning:: anotacija (rumena)
 *      — trenutno issue-13: Location.premisesId nullable (Task 44), produkcija
 *      čaka na uporabniški DDL korak (admin ruta /api/admin/migrate-issue13).
 *      Rdeči CI na vsakem commitu bi učil tim ignoriranja rdečega CI in
 *      utišal prave regresije; allowlist to odpravi, VSAK drug drift pa
 *      ostane hard fail.
 *   3. nepričakovan drift ALI infra napaka → exit 1 (rdeča, blokator)
 *
 * Uporaba:
 *   bun scripts/drift-check.ts <from-url> <schema.prisma>
 *
 * Exit kodi prisma migrate diff --exit-code:
 *   0 = brez razlik · 2 = razlike obstajajo (SQL na stdout) · 1 = napaka
 *
 * Pisanje v $GITHUB_STEP_SUMMARY in GitHub anotacije se izvede le, če
 * spremenljivka obstaja (lokalni zagon izpiše vse na stdout).
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

/** Normaliziran SQL stavek: brez komentarjev/praznih vrstic, en sam presledek. */
export function parseStatements(sql: string): string[] {
  const withoutComments = sql
    .split('\n')
    .map((line) => line.replace(/^\s*--.*$/, ''))
    .join('\n')
  return withoutComments
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/**
 * Issue-13 (Task 44): Location.premisesId je v datamodelu `String? @unique`,
 * produkcija pa še vedno NOT NULL DEFAULT ''. Prisma diff generira (lokalno
 * replikirano, deterministično):
 *
 *   -- AlterTable
 *   ALTER TABLE "Location" ALTER COLUMN "premisesId" DROP NOT NULL,
 *   ALTER COLUMN "premisesId" DROP DEFAULT;
 *
 * (prav tako sprejmemo razdvojeni dva stavka — enaka semantika)
 */
export function isIssue13Statement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Location"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = m[1]
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
  if (clauses.length === 0) return false
  return clauses.every((c) =>
    /^ALTER\s+COLUMN\s+"premisesId"\s+(DROP\s+NOT\s+NULL|DROP\s+DEFAULT)$/i.test(c),
  )
}

export interface KnownDrift {
  id: string
  reason: string
  matches(stmt: string): boolean
}

/**
 * Task 66 (v1.64.0): stroški kategorije — stolpec "category" na AccountsPayable
 * je v fazi DDL-drafta (main schema.prisma polja ŠE nima; dev zrcalo ga ima).
 * Diff (Neon → main schema) lahko generira DVA smeri, odvisno od faze:
 *  - faza B (uporabnik je apliciral DDL, main schema še brez polja):
 *      ALTER TABLE "AccountsPayable" DROP COLUMN "category";
 *  - faza C' (naslednja naloga doda polje v main schema, DDL še ni apliciran):
 *      ALTER TABLE "AccountsPayable" ADD COLUMN "category" TEXT NOT NULL DEFAULT '';
 * Matcher je STROG (po vzoru isIssue13Statement): tabela + VSAKA klavzula mora
 * biti točno ADD/DROP COLUMN "category" — kombiniran ALTER z dodatnimi stolpci
 * ostane unexpected. Narekovaji preprečujejo lažne ujeme ("AccountsPayableLine",
 * "category_id"). Ko sta polje in DDL usklajena (faza C), drift izgine in vnos
 * postane mrtva koda.
 */
export function isStroskiKategorijeStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"AccountsPayable"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = m[1]
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
  if (clauses.length === 0) return false
  return clauses.every((c) => /^(ADD|DROP)\s+COLUMN\s+"category"(\s|$)/i.test(c))
}

/**
 * Issue #18 (v1.103.0): tolerance tristranskega ujemanja — 4 stolpci na
 * RestaurantSettings. Dvosmerno (kot stroski-kategorije): pred DDL jih main
 * schema nima (brez drifta, če jih baza še ne ima); PO uporabniškem DDL in
 * PRED umikom iz mirror sheme diff generira DROP COLUMN ×4; po uskladitvi
 * izgine. Matcher je STROG: tabela + vsaka klavzula ADD/DROP enega od 4 imen.
 * Split klavzul je OKLEPAJNO-ZAVEDEN (DECIMAL(5,2) vsebuje vejico!).
 */
export function isApToleranceStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"RestaurantSettings"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  const cols = [
    'apMatchQtyTolerancePct', 'apMatchPriceTolerancePct',
    'apMatchVatTolerancePct', 'apMatchAmountToleranceCents',
  ]
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+"(\w+)"(\s|$)/i.exec(c)
    return !!mm && cols.includes(mm[2])
  })
}

/**
 * Issue #7 (v1.104.0): alergeni — en vir resnice. 10 stolpcev na 3 tabelah
 * (InventoryItem 4 + MenuItem 5 + OrderItem 2). Dvosmerno (kot ap-tolerance):
 * pred DDL jih main schema ima, baza pa ne → diff ADD COLUMN; po uporabniškem
 * DDL (in pred umikom iz mirror/main) lahko generira DROP COLUMN. Matcher je
 * STROG po tabeli: vsaka klavzula ADD/DROP mora biti stolpec IZ RAVNO TE
 * tabele (InventoryItem ≠ MenuItem stolpci se mešati ne smejo).
 */
const ALLERGEN_TRUTH_COLUMNS: Record<string, string[]> = {
  InventoryItem: ['allergens', 'allergensCrossContact', 'allergensConfirmedAt', 'allergensConfirmedById'],
  MenuItem: ['allergensOverride', 'allergensConfirmedAt', 'allergensConfirmedById', 'allergenReviewFlag', 'allergenReviewReason'],
  OrderItem: ['allergenSnapshot', 'allergenWarning'],
}

export function isAllergenTruthStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"(\w+)"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const table = m[1]
  const allowed = ALLERGEN_TRUTH_COLUMNS[table]
  if (!allowed) return false
  const clauses = splitTopLevelClauses(m[2])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    // IF NOT EXISTS je dovoljen vmes (naša DDL ruta ga izdaje; prisma diff ne)
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    if (mm) return allowed.includes(mm[2])
    // Issue #2 (faza B po DDL, CI run 38964400094): DDL ruta je allergensConfirmedAt
    // ustvarila kot goli TIMESTAMP (µs natančnost), prisma DateTime pa generira
    // TIMESTAMP(3) (ms — aplikacija piše izključno ms). Dokler normalizacija ni
    // aplicirana, diff zahteva SET DATA TYPE TIMESTAMP(3) (varna prirezava µs→ms).
    const tp =
      /^ALTER\s+COLUMN\s+"allergensConfirmedAt"\s+SET\s+DATA\s+TYPE\s+TIMESTAMP\(3\)$/i.exec(c)
    return !!tp && allowed.includes('allergensConfirmedAt')
  })
}


/**
 * Issue #15 (v1.105.0): lot governance — 9 stolpcev na InventoryBatch
 * (alertDate/removalDate/holdReason/holdAt/holdById/holdRef/releaseAt/
 * releaseById/releaseNote). Dvosmerno (kot allergen-truth): pred DDL jih
 * main schema ima, baza ne → ADD COLUMN; po DDL (in pred umikom iz mirror/
 * main, če bo kdaj) DROP COLUMN. Matcher STROG po tabeli: samo InventoryBatch
 * in samo lot-governance stolpci.
 */
const LOT_GOVERNANCE_COLUMNS = [
  'alertDate', 'removalDate', 'holdReason', 'holdAt', 'holdById', 'holdRef',
  'releaseAt', 'releaseById', 'releaseNote',
]

const LOT_GOVERNANCE_TIMESTAMP_COLS = ['alertDate', 'removalDate', 'holdAt', 'releaseAt']

export function isLotGovernanceStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"(\w+)"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  if (m[1] !== 'InventoryBatch') return false
  const clauses = splitTopLevelClauses(m[2])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    if (mm) return LOT_GOVERNANCE_COLUMNS.includes(mm[2])
    // Issue #2 (faza B po DDL, CI run 38964400094): lot-governance DDL ruta je
    // 4 časovne stolpce ustvarila kot goli TIMESTAMP (µs), prisma DateTime pa
    // generira TIMESTAMP(3) (ms). Dokler normalizacija ni aplicirana, diff
    // zahteva SET DATA TYPE TIMESTAMP(3) (varna prirezava µs→ms).
    const tp = /^ALTER\s+COLUMN\s+"(\w+)"\s+SET\s+DATA\s+TYPE\s+TIMESTAMP\(3\)$/i.exec(c)
    return !!tp && LOT_GOVERNANCE_TIMESTAMP_COLS.includes(tp[1])
  })
}

/** Split na vejice ZUNAJ oklepajev (DECIMAL(5,2) ne razbije klavzul). */
function splitTopLevelClauses(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/**
 * Task 64 (v1.62.0): HaccpPlan tabela — prisma diff generira CREATE TABLE +
 * 2× CREATE INDEX + ADD CONSTRAINT (FK na Location). Vsi 4 stavki vsebujejo
 * "HaccpPlan" (noben drug model se nanjo veže), zato je matcher preprost in
 * strog hkrati: samo DDL-ključne besede + ime tabele.
 */
export function isHaccpPlanStatement(stmt: string): boolean {
  if (!/"HaccpPlan"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/** v1.85.1 (P0-2): PayLink tabela — isti vzorec kot HaccpPlan (vsi stavki vsebujejo ime). */
export function isPayLinkStatement(stmt: string): boolean {
  if (!/"PayLink"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/** v1.87.0 (P1-6): split po gostih — ALTER TABLE ADD COLUMN + DROP INDEX nad PayLink. */
export function isPayLinkSplitStatement(stmt: string): boolean {
  if (!/"PayLink"/.test(stmt)) return false
  return /^(ALTER\s+TABLE|DROP\s+INDEX)\b/i.test(stmt)
}

/**
 * v1.98.0 (issue #37): aditivni stolpec PayLink."sessionId" — kanonična Stripe
 * Checkout seja povezave (strežniška vezava plačila na KONKRETNO povezavo).
 * Prepozna ALTER TABLE "PayLink" z SAMO tem dodatnim stolpcem.
 */
export function isPayLinkSessionStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"PayLink"\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"sessionId"\s+TEXT\b/i.exec(stmt)
  return !!m
}

/**
 * v1.94.0 (issue #31–36): aditivna MFA stolpca nad Employee — mfaLastTotpCounter
 * (TOTP replay zaščita, RFC 6238 §5.2) + mfaRecoveryVersion (CAS za atomarno
 * porabo recovery kod). Prepozna ALTER TABLE "Employee" z SAMO tema dvema
 * dodatnima stolpcema (druge spremembe Employee ostanejo nepričakovani drift).
 */
export function isIssue31_36MfaStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Employee"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = m[1]
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
  if (clauses.length === 0) return false
  return clauses.every((c) =>
    /^ADD\s+COLUMN\s+"(mfaLastTotpCounter|mfaRecoveryVersion)"(\s|$)/i.test(c)
  )
}

/**
 * v1.100.0 (issue #38): aditivni tenant ključ EventLog."locationId" (+ index).
 * Prepozna ALTER TABLE "EventLog" z SAMO tem dodatnim stolpcem (drugo = nepričakovan drift)
 * in CREATE INDEX EventLog_locationId_idx.
 */
export function isIssue38EventTenantStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"EventLog"\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"locationId"\s+TEXT\b/i.exec(stmt)
  if (m) return true
  return /^CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"EventLog_locationId_idx"\s+ON\s+"EventLog"\s+\("locationId"\)/i.test(stmt)
}

/**
 * Issue #19 (v1.107.0): politika finančnih izjem — 9 stolpcev na
 * RestaurantSettings (pragovi odobritve + obveznost razloga) IN katalog
 * razlogov izjem — 2 stolpca na VoidReason (kind + requireComment).
 * Dvosmerno (kot ap-tolerance): pred DDL jih main schema nima; po DDL in
 * pred uskladitvijo shem diff generira DROP COLUMN. Matcherja STROGA po
 * tabeli (RestaurantSettings ≠ VoidReason stolpci se ne mešajo).
 */
const EXCEPTION_POLICY_COLUMNS = [
  'excDiscountApprovalPct', 'excDiscountApprovalAmountCents', 'excVoidApprovalAmountCents',
  'excStornoApprovalAmountCents', 'excCancelApprovalAmountCents', 'excRequireReasonDiscount',
  'excRequireReasonCancel', 'excRequireReasonStorno', 'excRequireReasonVoid',
]

export function isExceptionPolicyStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"RestaurantSettings"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && EXCEPTION_POLICY_COLUMNS.includes(mm[2])
  })
}

const EXCEPTION_REASON_COLUMNS = ['kind', 'requireComment']

export function isExceptionReasonsStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"VoidReason"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && EXCEPTION_REASON_COLUMNS.includes(mm[2])
  })
}

/**
 * Issue #16 (v1.108.0): blagajniški premiki denarja — NOVA tabela CashMovement
 * (knjiga neprodajnih premikov predala; HaccpPlan vzorec: vsi stavki vsebujejo
 * ime tabele) + 2 politika stolpca na RestaurantSettings (prag variance +
 * slepi popis) + 3 povzetek stolpca na ZReport (paidIn/paidOut/guestRefund).
 * Dvosmerno (kot allergen-truth): pred DDL ADD COLUMN, po DDL DROP COLUMN.
 * Matcher STROG: CashMovement samo CREATE/ALTER stavki; RestaurantSettings in
 * ZReport samo njihovi cash- stolpci.
 */
const CASH_POLICY_COLS = ['cashVarianceThresholdCents', 'cashBlindCount']
const ZREPORT_CASH_COLS = ['cashPaidIn', 'cashPaidOut', 'cashGuestRefund']

function allClausesCashColumn(clauses: string[], allowed: string[]): boolean {
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && allowed.includes(mm[2])
  })
}

export function isCashMovementStatement(stmt: string): boolean {
  // 1) nova tabela: vsi stavki vsebujejo "CashMovement" (HaccpPlan vzorec)
  if (/"CashMovement"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  // 2) RestaurantSettings politika stolpca
  let m = /^ALTER\s+TABLE\s+"RestaurantSettings"\s+([\s\S]+)$/i.exec(stmt)
  if (m) return allClausesCashColumn(splitTopLevelClauses(m[1]), CASH_POLICY_COLS)
  // 3) ZReport povzetek stolpca
  m = /^ALTER\s+TABLE\s+"ZReport"\s+([\s\S]+)$/i.exec(stmt)
  if (m) return allClausesCashColumn(splitTopLevelClauses(m[1]), ZREPORT_CASH_COLS)
  return false
}

/**
 * Issue #2 (CI run 38964400094 — prvi neon-smoke po DDL valovih 13.–16. 10.
 * 2026): ZDRUŽENI RestaurantSettings stavek. prisma migrate diff vse
 * manjkajoče/odvečne stolpce ENE tabele združi v EN ALTER TABLE stavek,
 * ne glede na to, iz katere funkcije izhajajo. Posamične faze (pred DDL /
 * po DDL) pokrivajo ap-tolerance, exception-policy in cash-movements svoje
 * vnose; PO apliciranju VEČ DDL korakov pred uskladitvijo main sheme pa
 * diff generira ENEGA združenega DROP COLUMN ×15, ki ga posamični matcher
 * ne pokriva. Ta matcher sprejme ZDRUŽENO obliko: unija 15 dokumentiranih
 * pending stolpcev. STROG: tabela RestaurantSettings, VSAKA klavzula je
 * ADD/DROP COLUMN izključno iz unije — vsak drug (nov, nedokumentiran)
 * stolpec ostane hard fail. Ko naslednja schema naloga prevzame polja v
 * prisma/schema.prisma (že so v prisma/schema.sqlite.prisma), drift izgine
 * in vnos postane mrtva koda (vzorec stroski-kategorije, faza B→C).
 */
const SETTINGS_PENDING_MERGED_COLUMNS = new Set<string>([
  'apMatchQtyTolerancePct', 'apMatchPriceTolerancePct',
  'apMatchVatTolerancePct', 'apMatchAmountToleranceCents',
  ...CASH_POLICY_COLS,
  ...EXCEPTION_POLICY_COLUMNS,
  // PRIMERJAVA §37 (v1.263.0): prikazovna politika računa (posamični
  // fazni vnos spodaj; tu samo za ZDRUŽENE stavke več pending valov)
  'hideZeroReceiptItems',
])

export function isRestaurantSettingsPendingMergedStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"RestaurantSettings"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && SETTINGS_PENDING_MERGED_COLUMNS.has(mm[2])
  })
}

/**
 * PRIMERJAVA §37 (v1.263.0) — prikazovna politika računa (receipt-display-
 * policy): 1 stolpec na RestaurantSettings (hideZeroReceiptItems — skrivanje
 * ničelnih postavk na natisnjenem odjemalskem računu, Square Vol 16).
 * Dvosmerna faza kot exception-policy: pred DDL ADD COLUMN, po DDL in pred
 * uskladitvijo main sheme DROP COLUMN — oba strogo SAMO tega stolpca.
 */
export function isReceiptDisplayPolicyStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"RestaurantSettings"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && mm[2] === 'hideZeroReceiptItems'
  })
}

/**
 * PRIMERJAVA §38 (v1.264.0) — ROČNO ZAPOREDJE LISTKOV NA KDS (kds-ticket-
 * sequence): 1 stolpec na Order (ticketSequence INTEGER NULL — ena globalna
 * sekvenca per lokacija, Square Vol 16 »Draggable ticket reordering on KDS«).
 * Dvosmerna faza kot receipt-display-policy: pred DDL ADD COLUMN, po DDL in
 * pred uskladitvijo main sheme DROP COLUMN — oba strogo SAMO tega stolpca
 * na tabeli Order (prvi Order-stolpec v družini — prej so bili vsi pending
 * stolpci na RestaurantSettings/HaccpEntry/OderItem; stroga klavzularna
 * preverba prepreči kamuflažo drugih Order sprememb).
 */
export function isKdsTicketSequenceStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Order"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && mm[2] === 'ticketSequence'
  })
}

/**
 * PRIMERJAVA §39 (v1.265.0) — EXPO POŽIG ZADRŽANIH TEČAJEV S KDS
 * (kds-expo-fire): 1 stolpec na Location (kdsExpoFireEnabled BOOLEAN
 * NOT NULL DEFAULT FALSE — per-lokacijska nastavitev »Dovoli požig s
 * KDS«, Square Vol 16 »Fire held courses from an Expo KDS«). Dvosmerna
 * faza kot receipt-display-policy: pred DDL ADD COLUMN, po DDL in pred
 * uskladitvijo main sheme DROP COLUMN — oba strogo SAMO tega stolpca
 * na tabeli Location (prvi Location-stolpec v pending družini; stroga
 * klavzularna preverba prepreči kamuflažo drugih Location sprememb).
 */
export function isKdsExpoFireStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Location"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && mm[2] === 'kdsExpoFireEnabled'
  })
}

/**
 * PRIMERJAVA §40 (v1.266.0) — NAPITNINSKE TOČKE PO VLOGI (job-tip-points):
 * 1 stolpec na Job (tipPoints INTEGER NOT NULL DEFAULT 0 — privzete točke
 * vlogi za delitev napitnin, Square Vol 16 »Split pooled tips by points
 * assigned to each role«). Dvosmerna faza kot receipt-display-policy:
 * pred DDL ADD COLUMN, po DDL in pred uskladitvijo main sheme DROP COLUMN
 * — oba strogo SAMO tega stolpca na tabeli Job (prvi Job-stolpec v
 * pending družini; stroga klavzularna preverba prepreči kamuflažo
 * drugih Job sprememb).
 */
export function isJobTipPointsStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Job"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && mm[2] === 'tipPoints'
  })
}

/** Issue #20 (v1.109.0): HACCP operativni tok — HaccpEntry/HaccpPlan novi
 * stolpci + NOVA tabela HaccpAction (strogo po tabelah, vzorec cash-movements). */
const HACCP_OPS_ENTRY_COLS = new Set([
  'planId', 'planName', 'planVersion', 'ruleSnapshot', 'measureKind', 'numericValue',
  'unit', 'occurrenceKey', 'dueAt', 'entryState', 'source', 'closedAt',
])
const HACCP_OPS_PLAN_COLS = new Set([
  'measureKind', 'unit', 'direction', 'okLimit', 'warnLimit', 'rangeMin', 'rangeMax',
  'critical', 'requiresVerification', 'dueTime', 'weekday', 'monthDay', 'version',
])

function allClausesHaccpColumn(clauses: string[], allowed: Set<string>): boolean {
  return clauses.length > 0 && clauses.every((c) => {
    const m = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c.trim())
    return m !== null && allowed.has(m[2])
  })
}

export function isHaccpOpsStatement(stmt: string): boolean {
  // 1) nova tabela HaccpAction + indeksi
  if (/"HaccpAction"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  // 2) HaccpEntry novi stolpci (CREATE INDEX ISTO imena tabel dovoljena zgoraj)
  //    + planId nullability uskladitev (issue #2, faza B po DDL): DDL ruta je
  //    planId ustvarila kot TEXT NOT NULL DEFAULT '', main schema pa ima planId
  //    String? @default("") — dokler ni usklajeno, diff zahteva
  //    ALTER COLUMN "planId" DROP NOT NULL (sprostitev omejitve, brez
  //    podatkovne spremembe). Vsak drug HaccpEntry stolpec/klavzula → fail.
  let m = /^ALTER\s+TABLE\s+"HaccpEntry"\s+([\s\S]+)$/i.exec(stmt)
  if (m) {
    const clauses = splitTopLevelClauses(m[1])
    return (
      clauses.length > 0 &&
      clauses.every((c) => {
        const col = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c.trim())
        if (col) return HACCP_OPS_ENTRY_COLS.has(col[2])
        const nullab = /^ALTER\s+COLUMN\s+"planId"\s+DROP\s+(?:NOT\s+NULL|DEFAULT)$/i.exec(c.trim())
        return !!nullab
      })
    )
  }
  // 3) HaccpPlan novi stolpci
  m = /^ALTER\s+TABLE\s+"HaccpPlan"\s+([\s\S]+)$/i.exec(stmt)
  if (m) return allClausesHaccpColumn(splitTopLevelClauses(m[1]), HACCP_OPS_PLAN_COLS)
  return false
}

/** Issue #13 (v1.110.0): javni rezervacijski widget — NOVA tabela
 * ReservationWidget (strogo po tabeli — vzorec HaccpAction; nova tabela
 * se ne prekriva z nobenim obstoječim matcherjem). */
export function isReservationWidgetStatement(stmt: string): boolean {
  if (!/"ReservationWidget"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/** Issue #21 (v1.111.0): klic vodje iz POS-a — NOVA tabela ManagerCall
 * (strogo po tabeli — vzorec ReservationWidget/HaccpAction). */
export function isManagerCallStatement(stmt: string): boolean {
  if (!/"ManagerCall"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/** HOTFIX v1.219.1: Kuponi P2-10b + WaitlistEntry.notifyStatus (zamaskiran DDL, B-4).
 *  WaitlistEntry je STROG na ADD COLUMN (DROP istega stolpca = hard fail —
 *  enako konservativno kot issue-13 mešane klavzule). */
export function isCouponsWaitlistStatement(stmt: string): boolean {
  if (/"Coupon"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  if (/^ALTER\s+TABLE\s+"WaitlistEntry"\s+ADD\s+COLUMN\s+"notifyStatus"/i.test(stmt)) return true
  return false
}

/** Issue #14 (v1.112.0): KDS poimenovane postaje — NOVI tabeli StationTask +
 * MenuItemStation + STOLPCA Modifier.prepStationId / PrepStation.isExpo
 * (strogo po tabelah/stolpcih — vzorec ManagerCall). */
export function isKdsStationsStatement(stmt: string): boolean {
  if (/"StationTask"|"MenuItemStation"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  if (/"Modifier"/.test(stmt) && /"prepStationId"/.test(stmt)) return true
  if (/"PrepStation"/.test(stmt) && /"isExpo"/.test(stmt)) return true
  return false
}

/** Issue #24 (v1.114.0): etikete pripravljene hrane — NOVI tabeli PrepLabel + LabelShelfRule. */
export function isPrepLabelsStatement(stmt: string): boolean {
  if (/"PrepLabel"|"LabelShelfRule"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  return false
}

/** N-27-3 (v1.197.0): noge doplačil obračuna — NOVA tabela PayrollSurchargeRate
 * (strogo po tabeli — vzorec PayrollPeriod/EInvoiceOutbox). */
export function isPayrollSurchargeRateStatement(stmt: string): boolean {
  if (!/"PayrollSurchargeRate"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/** OSS-1 (v1.200.0): vzdrževanje opreme — NOVI tabeli Equipment +
 * EquipmentMaintenancePlan (strogo po tabelah — vzorec PrepLabels). */
export function isEquipmentMaintenanceStatement(stmt: string): boolean {
  if (/"Equipment"|"EquipmentMaintenancePlan"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  return false
}

/**
 * OSS-9 (v1.202.0): EAN pri nabavi — aditivni stolpec InventoryItem."ean".
 * Dvosmerno STROG matcher (vzorec isApToleranceStatement/isIssue13Statement):
 * tabela "InventoryItem" + VSAKA klavzula mora biti točno ADD/DROP COLUMN
 * "ean" — kombiniran ALTER z drugimi stolpci (alergeni ×4 živijo na isti
 * tabeli!) ostane unexpected. Prazna privzeta vrednost v ADD klavzuli je
 * dovoljena (DEFAULT ''). Ko lastnik aplicira DDL (konzola Enterprise →
 * Shema migracije → EAN) in je shema usklajena, drift izgine (mrtva koda).
 */
export function isInventoryEanStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"InventoryItem"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every((c) => /^ADD\s+COLUMN\s+"ean"(\s|\s+TEXT|$)/i.test(c) || /^DROP\s+COLUMN\s+"ean"(\s|$)/i.test(c))
}

/**
 * HOTFIX v1.239.1: RAČUNSKA CELICA (v1.239.0, PRIMERJAVA §16 C) — aditivna
 * stolpca Receipt."checkId" (mehka referenca na izstavek, kot stornoOf) +
 * Receipt."itemsJson" (posnetek postavk ob izdaji, precedens KotDocument.
 * itemsJson; PG JSONB, SQLite String v mirror shemi). Matcher je STROGO
 * enosmernen ADD (vzorec isInventoryEanStatement, brez DROP faze — main
 * shema je stolpce prevzela v ISTI verziji kot DDL ruta, zato DROP nikoli
 * legitimno ne nastane): tabela "Receipt" + VSAKA klavzula točno ADD COLUMN
 * "checkId"|"itemsJson" — kombiniran ALTER z drugimi stolpci Receipt ostane
 * unexpected. Ko lastnik aplicira DDL (konzola Enterprise → Shema migracije
 * → receipt-snapshot) je shema usklajena in drift izgine (mrtva koda).
 */
export function isReceiptSnapshotStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Receipt"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every(
    (c) => /^ADD\s+COLUMN\s+"checkId"(\s|$)/i.test(c) || /^ADD\s+COLUMN\s+"itemsJson"(\s|$)/i.test(c),
  )
}

/**
 * v1.245.0 (PRIMERJAVA §19): kombinacije miz — aditivni stolpec
 * Reservation."comboTableIds" (vse mize kombinacijske rezervacije kot
 * ',id1,id2,'; prazno = enostavna rezervacija). Matcher STROGO enosmernen
 * ADD (main shema je stolpec prevzela v isti verziji — DROP faza ne
 * obstaja). Ko je DDL apliciran na produkciji, drift izgine (mrtva koda).
 */
export function isReservationComboStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Reservation"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  return clauses.every(
    (c) => /^ADD\s+COLUMN\s+"comboTableIds"(\s|$)/i.test(c),
  )
}

/**
 * v1.246.0 (PRIMERJAVA §20): OPERATIVNI VAL — nova tabela ChecklistRun
 * (digitalni checklisti: ena vrstica na pojavitev predloge, itemResults
 * Json PO POSTAVKI { kind, value, at, byId, byName } — »who completed what«;
 * stanje open/completed izpelje strežnik iz pokritosti postavk). Matcher je
 * ime tabeli vezan ("ChecklistRun") — vzorec isDocumentsStatement (OSS-2):
 * CREATE TABLE/INDEX + ALTER SAMO z ADD COLUMN klavzulami (strogo enosmerno
 * aditivno — vzorec reservation-combo); DROP TABLE/COLUMN ali karkoli drugega
 * ostane unexpected. Ko je DDL apliciran, drift izgine.
 */
export function isChecklistRunsStatement(stmt: string): boolean {
  if (!/"ChecklistRun"/.test(stmt)) return false
  if (/^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX)\b/i.test(stmt)) return true
  const m = /^ALTER\s+TABLE\s+"ChecklistRun"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  return clauses.length > 0 && clauses.every((c) => /^ADD\s+COLUMN\s+"/i.test(c))
}

/**
 * OSS-2 (v1.203.0): dokumenti s priponkami — NOVA tabela Document (SOP-i,
 * pogodbe, recepture, navodila; vsebina kot bytea — read-only disk na
 * produkciji, datoteke NIKOLI ne grejo na lokalni disk). Matcher je ime tabeli
 * vezan ("Document") — samo CREATE TABLE/INDEX (+ALTER zaradi bodočih
 * aditivnih korakov na isti tabeli); drugi stavki ostanejo unexpected.
 */
export function isDocumentsStatement(stmt: string): boolean {
  if (/"Document"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  return false
}

/** Issue #22 (v1.115.0): obračun plač — NOVI tabeli PayrollPeriod + PayrollExport. */
export function isPayrollPeriodsStatement(stmt: string): boolean {
  if (/"PayrollPeriod"|"PayrollExport"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  return false
}

/** Issue #8 (v1.116.0): medlokacijski prenosi — NOVI tabeli StockTransfer + StockTransferItem. */
export function isStockTransfersStatement(stmt: string): boolean {
  if (/"StockTransfer"|"StockTransferItem"/.test(stmt)) {
    return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
  }
  return false
}

/** Issue #4 (v1.125.0): odhodni B2B e-računi — NOVA tabela EInvoiceOutbox
 * (strogo po tabeli — vzorec StockTransfer/ManagerCall). */
export function isEInvoiceOutboxStatement(stmt: string): boolean {
  if (!/"EInvoiceOutbox"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

export function isCrmCampaignsStatement(stmt: string): boolean {
  if (!/"GuestConsent"|"Campaign"|"CampaignSend"/.test(stmt)) return false
  return /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|CREATE\s+INDEX|ALTER\s+TABLE)\b/i.test(stmt)
}

/**
 * GAPWAVE v1.311.0 (PRIMERJAVA — UTM kampanje): Order.utmJson (1 stolpec).
 * Dvosmerno STROG matcher (vzorec isKdsTicketSequenceStatement/isJobTipPointsStatement):
 * main shema stolpca nima do produkcijskega DDL klika (P2022 disciplina), zato
 * po kliku diff generira DROP COLUMN "utmJson" dokler ga main shema ne prevzame.
 */
export function isUtmStatement(stmt: string): boolean {
  const m = /^ALTER\s+TABLE\s+"Order"\s+([\s\S]+)$/i.exec(stmt)
  if (!m) return false
  const clauses = splitTopLevelClauses(m[1])
  if (clauses.length === 0) return false
  // NE \b za zaključnim navedkom: med `"` in presledkom ni meje besede —
  // bi zavrnila tudi pravi stavek (CI neon-smoke je to dokazal).
  return clauses.every((c) => {
    const mm = /^(ADD|DROP)\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"(\w+)"(\s|$)/i.exec(c)
    return !!mm && mm[2] === 'utmJson'
  })
}

/** Register znanih, dokumentiranih pending driftov. Novi vnosi dodajaj tukaj. */
export const KNOWN_DRIFTS: KnownDrift[] = [
  {
    id: 'issue-13',
    reason:
      'Location.premisesId nullable migracija (Task 44) — produkcija čaka na uporabniški ' +
      'DDL korak: admin ruta /api/admin/migrate-issue13 (docs/RESTAURANTOS-AUDIT.md §13). ' +
      'Produkcija deluje normalno (aditivno-varno).',
    matches: isIssue13Statement,
  },
  {
    id: 'haccp-ops',
    reason:
      'HACCP operativni tok (issue #20, v1.109.0) — 12 novih stolpcev na HaccpEntry ' +
      '(vezava na načrt, strukturirana meritev, cikel odstopanja), 13 novih stolpcev ' +
      'na HaccpPlan (pravila meritev, termin, različica) + NOVA tabela HaccpAction ' +
      '(append-only revizijski dogodki). Produkcija čaka DDL korak: admin ruta ' +
      '/api/admin/migrate-haccp-ops (konzola Enterprise → Shema migracije → en klik). ' +
      'Rute graceful degradirajo (capability probe → 503 s prijaznim sporočilom); ' +
      'obstoječi tokovi (načrti brez novih polj, ad-hoc vnosi, zgodovina) delujejo ' +
      'nespremenjeno. Ko je DDL apliciran, drift izgine in vnos postane mrtva koda. ' +
      'POZOR (issue #2, faza B po DDL): planId je DDL ruta ustvarila kot TEXT NOT ' +
      'NULL DEFAULT \'\', main schema pa ima planId String? @default("") — dokler ' +
      'uskladitev nullability ni aplicirana, diff zahteva ALTER COLUMN "planId" ' +
      'DROP NOT NULL (sprostitev omejitve, brez podatkovne spremembe).',
    matches: isHaccpOpsStatement,
  },
  {
    id: 'haccp-plans',
    reason:
      'HaccpPlan tabela (Task 64, v1.62.0) — produkcija čaka DDL korak: admin ruta ' +
      '/api/admin/migrate-haccp-plans (issue-13 vzorec, requireCentralRole). Rute ' +
      '/api/haccp/plans** graceful degradirajo (capability probe → ddlPending/503); ' +
      'nobena živa funkcionalnost ne uporablja nove tabele. Ko je DDL apliciran, ' +
      'drift izgine in ta vnos postane mrtva koda (brez spremembe workflowa).',
    matches: isHaccpPlanStatement,
  },
  {
    id: 'paylink',
    reason:
      'PayLink tabela (v1.85.0, P0-2 — javna plačilna povezava /pay/<token>) — ' +
      'produkcija čaka DDL korak: admin ruta /api/admin/migrate-paylink (konzola ' +
      'Enterprise → Shema migracije → en klik). Rute /api/orders/[id]/paylink in ' +
      '/api/public/pay/[token] graceful degradirajo (capability probe → 503 s ' +
      'prijaznim sporočilom); PayLink povezave se ZAČNEJO uporabljati šele po DDL ' +
      '(ustvari jih osebje — pred tem ne obstajajo). Ko je DDL apliciran, drift ' +
      'izgine in ta vnos postane mrtva koda.',
    matches: isPayLinkStatement,
  },
  {
    id: 'paylink-split',
    reason:
      'PayLink split po gostih (P1-6, v1.87.0 — N povezav na naročilo) — ' +
      'produkcija čaka DDL korak: admin ruta /api/admin/migrate-paylink-split ' +
      '(konzola Enterprise → Shema migracije → en klik; DROP orderId unique + ' +
      'splitIndex/splitCount/approvalCode stolpci). Do DDL obstoječe PayLink ' +
      'poizvedbe delujejo (stolpci imajo varne defaulte v Prisma klientu — ' +
      'poizvedbe z novimi stolpci vrnejo P2022/P2010 → rute 503 degradirajo ' +
      'prek payLinkReady probe). Ko je DDL apliciran, drift izgine.',
    matches: isPayLinkSplitStatement,
  },
  {
    id: 'paylink-session',
    reason:
      'PayLink kanonična Stripe seja (issue #37, v1.98.0 — sessionId stolpec) — ' +
      'produkcija čaka DDL korak: admin ruta /api/admin/migrate-paylink-session ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL javna /pay ruta ' +
      '503 degradira prek payLinkReady probe (prijazno sporočilo, nižje je že ' +
      'paylink/paylink-split predpogoj). Ko je DDL apliciran, drift izgine.',
    matches: isPayLinkSessionStatement,
  },
  {
    id: 'stroski-kategorije',
    reason:
      'Stroški kategorije — stolpec AccountsPayable."category" (Task 66, v1.64.0, ' +
      'DDL draft): admin ruta /api/admin/migrate-stroski-kategorije (konzola ' +
      'Enterprise → en klik). Faza je dvosmerna (glej isStroskiKategorijeStatement): ' +
      'po uporabniškem DDL (stolpec v Neonu, main schema še brez) diff generira ' +
      'DROP COLUMN; po naslednji nalogi (polje v main schema, DDL še ne apliciran) ' +
      'ADD COLUMN. Nobena živa poizvedba ne uporablja stolpca v obeh fazah — ' +
      'produkcija deluje normalno. Ko je oboje usklajeno, drift izgine (mrtva koda).',
    matches: isStroskiKategorijeStatement,
  },
  {
    id: 'issue31-36-mfa',
    reason:
      'MFA utrjevanje (v1.94.0, issue #31–36) — Employee.mfaLastTotpCounter ' +
      '(RFC 6238 §5.2 TOTP replay zaščita) + Employee.mfaRecoveryVersion (CAS ' +
      'atomarna poraba recovery kod): produkcija čaka DDL korak — admin ruta ' +
      '/api/admin/migrate-issue31-36 (konzola Enterprise → Shema migracije → ' +
      'en klik). Do DDL: običajne prijave BREZ MFA so neprizadete (pisajo samo ' +
      'obstoječa polja), MFA poti (enroll/enable/disable, prijava mfaEnabled ' +
      'računov) pa pišejo v nove stolpce → P2022 → 500. DDL aplicirajmo TAKOJ ' +
      'po deployu (idempotentno, IF NOT EXISTS).',
    matches: isIssue31_36MfaStatement,
  },
  {
    id: 'issue38-event-tenant',
    reason:
      'Tenant ključ dogodkovne vrste (v1.100.0, issue #38 P1) — ' +
      'EventLog."locationId" (kanonična lokacija dogodka, strežniško izpeljana ' +
      'iz preverjene entitete; NULL = legacy/sistemski dogodek, viden samo ' +
      'bootstrap operatorju) + index EventLog_locationId_idx: produkcija čaka ' +
      'DDL korak — admin ruta /api/admin/migrate-issue38 (konzola Enterprise → ' +
      'Shema migracije → en klik). Do DDL: /api/events GET/.dispatch in ' +
      'publishEvent vračajo P2022 → dogodkovna vrsta miruje (evidenca se ' +
      'zapiše šele po DDL — poslovni tokovi niso prizadeti, publishEvent ' +
      'nikoli ne meče). DDL aplicirajmo TAKOJ po deployu (idempotentno, ' +
      'IF NOT EXISTS).',
    matches: isIssue38EventTenantStatement,
  },
  {
    id: 'ap-tolerance',
    reason:
      'Tolerance tristranskega ujemanja (v1.103.0, issue #18 P1) — 4 stolpci na ' +
      'RestaurantSettings (apMatchQtyTolerancePct / apMatchPriceTolerancePct / ' +
      'apMatchVatTolerancePct / apMatchAmountToleranceCents): produkcija čaka DDL ' +
      'korak — admin ruta /api/admin/migrate-ap-tolerance (konzola Enterprise → ' +
      'Shema migracije → en klik). Dvosmerna faza (kot stroski-kategorije): po ' +
      'DDL in pred uskladitvijo main sheme diff generira DROP COLUMN ×4. Do DDL ' +
      'match motor teče na STROGIH privzetkih (0 % / 2 c — graceful), pisanje ' +
      'toleranc prek PUT /api/settings vrne 503. Nobena tipizirana poizvedba ' +
      'stolpcev ne uporablja (raw SQL + probe, vzorec stroski-kategorije).',
    matches: isApToleranceStatement,
  },
  {
    id: 'allergen-truth',
    reason:
      'Alergeni — en vir resnice (v1.104.0, issue #7 P1) — 10 stolpcev na 3 obstoječih ' +
      'tabelah (InventoryItem.allergens/allergensCrossContact/allergensConfirmedAt/ById; ' +
      'MenuItem.allergensOverride/allergensConfirmedAt/ById/allergenReviewFlag/Reason; ' +
      'OrderItem.allergenSnapshot/allergenWarning): produkcija čaka DDL korak — admin ruta ' +
      '/api/admin/migrate-allergen-truth (konzola Enterprise → Shema migracije → en klik). ' +
      'Dvosmerna faza (kot ap-tolerance): po DDL in pred uskladitvijo shem diff generira ' +
      'DROP COLUMN. POZOR — vroče tabele (MenuItem/InventoryItem/OrderItem): v oknu ' +
      'deploy→DDL tipizirane poizvedbe (naročila/KDS/meni) vrnejo P2022 (client pozna ' +
      'stolpce, baza jih še ne) — DDL apliciramo TAKOJ po deployu (vzorec issue31-36/38), ' +
      'produkcija nima živega prometa v tem oknu. POZOR (issue #2, faza B po DDL): ' +
      'allergensConfirmedAt je DDL ruta ustvarila kot goli TIMESTAMP (µs), prisma ' +
      'DateTime pa generira TIMESTAMP(3) — dokler normalizacija ni aplicirana, diff ' +
      'zahteva SET DATA TYPE TIMESTAMP(3) (varna prirezava µs→ms, aplikacija piše ms).',
    matches: isAllergenTruthStatement,
  },
  {
    id: 'lot-governance',
    reason:
      'Lot governance (v1.105.0, issue #15 P1) — 9 stolpcev na InventoryBatch ' +
      '(alertDate/removalDate/holdReason/holdAt/holdById/holdRef/releaseAt/releaseById/' +
      'releaseNote): produkcija čaka DDL korak — admin ruta /api/admin/migrate-lot-governance ' +
      "(konzola Enterprise → Shema migracije → en klik). DDL vključuje tudi podatkovno " +
      "normalizacijo legacy status='active' → 'ACTIVE' (receive pot ≤ v1.104: SQLite " +
      'case-sensitive primerjava jih je izpustila iz FEFO). Dvosmerna faza (kot ' +
      'allergen-truth): po DDL in pred uskladitvijo shem diff generira DROP COLUMN ×9. ' +
      'Vroča pot (FEFO ob plačilu) je zaščitena s capability-probe (lotGovernanceColumnsReady) ' +
      '— pre-DDL teče legacy where/select, prodaja ne pada na šemo. POZOR (issue #2, ' +
      'faza B po DDL): 4 časovni stolpci (alertDate/removalDate/holdAt/releaseAt) so ' +
      'DDL ruta ustvarila kot goli TIMESTAMP (µs), prisma DateTime generira ' +
      'TIMESTAMP(3) — dokler normalizacija ni aplicirana, diff zahteva SET DATA TYPE ' +
      'TIMESTAMP(3) (varna prirezava µs→ms, aplikacija piše ms).',
    matches: isLotGovernanceStatement,
  },
  {
    id: 'exception-policy',
    reason:
      'Politika finančnih izjem (v1.107.0, issue #19 P1/P2) — 9 stolpcev na ' +
      'RestaurantSettings (excDiscountApprovalPct/AmountCents + zneskovni pragovi ' +
      'void/storno/cancel + obveznost razloga discount/cancel/storno/void): produkcija ' +
      'čaka DDL korak — admin ruta /api/admin/migrate-exception-policy (konzola ' +
      'Enterprise → Shema migracije → en klik). Dvosmerna faza (kot ap-tolerance): po ' +
      'DDL in pred uskladitvijo main sheme diff generira DROP COLUMN ×9. Do DDL rute ' +
      'tečejo na varnih privzetkih (graceful — 15 % prag + razlog za preklic/storno/void), ' +
      'pisanje politike prek PUT /api/settings vrne 503. Nobena tipizirana poizvedba ' +
      'stolpcev ne uporablja (raw SQL + probe, vzorec ap-tolerance).',
    matches: isExceptionPolicyStatement,
  },
  {
    id: 'exception-reasons',
    reason:
      'Katalog razlogov izjem (v1.107.0, issue #19 P1/P2) — 2 stolpca na obstoječem ' +
      'VoidReason (kind: void|discount|cancel|storno|any + requireComment): produkcija ' +
      'čaka DDL korak — admin ruta /api/admin/migrate-exception-reasons (konzola ' +
      'Enterprise → Shema migracije → en klik). Dvosmerna faza (kot ap-tolerance). ' +
      'Do DDL: katalog razlogov je uporabljiv SAMO za void (dosedanja semantika — ' +
      'findUnique pot), druge vrste izjem uporabijo prosto besedilo. Po DDL ' +
      'validateExceptionReason preklopi na kind-aware poizvedbo.',
    matches: isExceptionReasonsStatement,
  },
  {
    id: 'cash-movements',
    reason:
      'CashMovement tabela + RestaurantSettings politika (cashVarianceThresholdCents/cashBlindCount) ' +
      '+ ZReport povzetek (cashPaidIn/cashPaidOut/cashGuestRefund) — issue #16 (v1.108.0), ' +
      'produkcija čaka DDL korak: admin ruta /api/admin/migrate-cash-movements (konzola ' +
      'Enterprise → Shema migracije → en klik). Rute /api/shifts/movements** in ' +
      '/api/shifts/no-sale-reasons graceful degradirajo (503/ddlPending); zaključek izmene ' +
      'deluje nespremenjeno (premiki se ne upoštevajo do DDL). Ko je DDL apliciran, drift ' +
      'izgine in vnos postane mrtva koda.',
    matches: isCashMovementStatement,
  },
  {
    id: 'reservation-widget',
    reason:
      'Javni rezervacijski widget (v1.110.0, issue #13 P1/P2) — NOVA tabela ' +
      'ReservationWidget (ena vrstica na lokacijo: skrivnostni token javne povezave ' +
      '/r/<token>, vklop, politika terminov; locationId skalar brez FK — EventLog vzorec): ' +
      'produkcija čaka DDL korak — admin ruta /api/admin/migrate-reservation-widget ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL javni ruti widgeta ' +
      '(/api/public/reservations, /r/<token>) odgovarjata 404 (graceful — povezava se ' +
      'začne uporabljati šele po DDL, ustvari jo osebje prek nastavitev); interni ' +
      'rezervacijski tok POS se ne dotakne. Ko je DDL apliciran, drift izgine in ' +
      'vnos postane mrtva koda.',
    matches: isReservationWidgetStatement,
  },
  {
    id: 'manager-call',
    reason:
      'Klic vodje iz POS-a (v1.111.0, issue #21 P1/P2) — NOVA tabela ManagerCall ' +
      '(življenjski cikel zahtev za pomoč: OPEN → ESCALATED (krogi, max 3) / ' +
      'ACKNOWLEDGED → IN_PROGRESS → RESOLVED / CANCELLED; skalarne vezave brez FK, ' +
      'snapshot imen, dostavna evidenca, idempotencyKey — EventLog/ReservationWidget ' +
      'vzorec): produkcija čaka DDL korak — admin ruta /api/admin/migrate-manager-call ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL rute /api/manager-call** ' +
      'graceful degradirajo (503/ddlPending — POS tok se ne dotakne). Ko je DDL ' +
      'apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isManagerCallStatement,
  },
  {
    id: 'kds-stations',
    reason:
      'KDS poimenovane postaje (v1.112.0, issue #14 P1/P2) — NOVI tabeli ' +
      'StationTask (postavka × postaja: usmerjanje ob FIRE-u, posnetki imen, ' +
      'zaporedje korakov, statusi waiting/pending/preparing/ready/done) in ' +
      'MenuItemStation (dodatne postaje artikla M:N) + STOLPCA ' +
      'Modifier.prepStationId (usmeritev opcije na drugo postajo) in ' +
      'PrepStation.isExpo (izdajna postaja) — skalarne vezave brez FK ' +
      '(EventLog/ManagerCall vzorec): produkcija čaka DDL korak — admin ruta ' +
      '/api/admin/migrate-kds-stations (konzola Enterprise → Shema migracije → ' +
      'en klik). Do DDL /api/kitchen additive polja (stations/tasks/' +
      'stationStats) in usmerjanje v fire ruti se tiho izpraznijo/preskočijo ' +
      '(graceful — queue + stationTargets + POS/KDS tok se ne dotaknejo). Ko je ' +
      'DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isKdsStationsStatement,
  },
  {
    id: 'prep-labels',
    reason:
      'Etikete za pripravljeno hrano in odprte serije (v1.114.0, issue #24 P2) — ' +
      'NOVI tabeli PrepLabel (zamrznjen posnetek etikete ob izdaji: naziv, ' +
      'količina, serija, območje, priprava/odprtje, ROK iz potrjenega pravila, ' +
      'alergeni, odgovorna oseba, QR token skrivnost, printCount) in ' +
      'LabelShelfRule (potrjeno pravilo roka po pripravi/odprtju po artiklu, ' +
      'revizijska sled) — skalarne vezave brez FK (StationTask/PrintJob ' +
      'vzorec): produkcija čaka DDL korak — admin ruta /api/admin/migrate-prep-labels ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL /api/labels* ' +
      'rute vračajo 503 (graceful — serije/priprava/tisk tokovi se ne dotaknejo). ' +
      'Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isPrepLabelsStatement,
  },
  {
    id: 'payroll-periods',
    reason:
      'Obračun plač pripravljeni podatki (v1.115.0, issue #22 P2) — NOVI tabeli ' +
      'PayrollPeriod (agregatni zaklep nad obstoječo evidenco časa: obdobje po ' +
      'lokaciji s časovnim pasom, status draft/closed, zaklep/ponovno odprtje s ' +
      'razlogom, števci vnosi/potrjene ure/izjeme, centni zneski bruto plače in ' +
      'napitnin) in PayrollExport (zabeležka vsakega izvoza: zaporedna številka, ' +
      'format, contentHash + rowDigest brez PII vsebine) + indeksi — skalarne ' +
      'vezave brez FK (PrepLabel/PrintJob vzorec): pred aplikacijo na produkcijo ' +
      'je drift pričakovan — DDL korak: admin ruta /api/admin/migrate-payroll-periods ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL /api/payroll* ' +
      'rute vračajo 503 (graceful — timeclock/tips/urnik tokovi se ne dotaknejo). ' +
      'Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isPayrollPeriodsStatement,
  },
  {
    id: 'stock-transfers',
    reason:
      'Medlokacijski prenosi zalog (v1.116.0, issue #8 P2) — NOVI tabeli ' +
      'StockTransfer (glava: številka TRF-dan-zaporedna, izvorna/ciljna ' +
      'lokacija kot skalar, status DRAFT/DISPATCHED/RECEIVED/PARTIAL/CANCELLED, ' +
      'idempotencyKey @@unique(from+key), odprem/prevzem/preklic sled) in ' +
      'StockTransferItem (snapshot imena/enote, količine requested/dispatched/' +
      'received/damaged, izvorna serija, razrešen ciljni artikel; transferId ' +
      'FK Cascade) + indeksi — skalarne vezave brez FK na Location/' +
      'InventoryItem (PrepLabel/PayrollPeriod vzorec). Do DDL ' +
      '/api/admin/migrate-stock-transfers /api/transfers* rute vračajo 503 ' +
      '(graceful degradacija). Ko je DDL apliciran ' +
      '(Enterprise → Shema migracije), drift izgine in vnos postane mrtva koda.',
    matches: isStockTransfersStatement,
  },
  {
    id: 'einvoice-outbox',
    reason:
      'Odhodni B2B e-računi SI/HR (v1.125.0, issue #4 P1) — NOVA tabela ' +
      'EInvoiceOutbox (kanonični zapis izmenjave: AR vezava SetNull, država/profil ' +
      '(eSLOG 2.0 SI / UBL 2.1 HR), vrsta dokumenta račun/dobropis, valuta, ' +
      'zneski, xmlPayload + xmlHash dokaz poslane vsebine, idempotencyKey ' +
      '@unique, statusni življenjski cikel draft→validated→queued→sent→' +
      'delivered→accepted/rejected (+ failed/needs_review retry poti), ' +
      'externalRef, processedEvents webhook dedup) — AR in Location dobita SAMO ' +
      'prisma back-relacijo (0 DDL na obstoječih tabelah): produkcija čaka DDL ' +
      'korak — admin ruta /api/admin/migrate-einvoice-outbox (konzola ' +
      'Enterprise → Shema migracije → en klik). Do DDL /api/einvoices* rute ' +
      '503 degradirajo (graceful — POS/fiskalizacija/nabava tokovi se ne ' +
      'dotaknejo); izvoz reports/export bloka receivablesByStatus/' +
      'einvoicesByStatus se tiho izprazni (isMissingSchemaError). Ko je DDL ' +
      'apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isEInvoiceOutboxStatement,
  },
  {
    id: 'crm-campaigns',
    reason:
      'CRM gostov in kampanje (v1.126.0, issue #11 P2) — NOVE tabele ' +
      'GuestConsent (append-only sled marketing soglasja — kanal email/sms ' +
      'LOČENO, vir, različica besedila, dokaz izrecnega dejanja; GDPR člen 7), ' +
      'Campaign (življenjski cikel osnutek→odobritev→načrt→pošiljanje→zaključek, ' +
      'števci izključno iz vrstic) in CampaignSend (idempotenca ' +
      '@@unique(campaignId+guestId), enkratni žeton za javno enklik odjavo, ' +
      'statusi SAMO z dokazom — SMTP sprejem = sent_to_provider, NE dostava) — ' +
      'skalarne vezave brez FK (EventLog vzorec; 0 DDL na obstoječih tabelah). ' +
      'Produkcija čaka DDL korak: admin ruta /api/admin/migrate-crm-campaigns ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL /api/crm* rute ' +
      'vračajo 503/graceful napako (gostje, zvestoba, rezervacije tokovi se ne ' +
      'dotaknejo). Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isCrmCampaignsStatement,
  },
  {
    id: 'settings-pending-merged',
    reason:
      'RestaurantSettings pending stolpci — ZDRUŽENI stavek več DDL valov (issue #2, ' +
      'CI run 38964400094): prisma migrate diff vse odvečne/manjkajoče stolpce ENE ' +
      'tabele združi v EN ALTER TABLE stavek, ne glede na funkcijo izvora. ' +
      'ap-tolerance (v1.103.0, issue #18 — 4 stolpci), exception-policy (v1.107.0, ' +
      'issue #19 — 9 stolpcev) in cash-movements (v1.108.0, issue #16 — 2 stolpca) ' +
      'imajo VSAK svoj fazni vnos (admin rute /api/admin/migrate-ap-tolerance, ' +
      '/api/admin/migrate-exception-policy, /api/admin/migrate-cash-movements — ' +
      'konzola Enterprise → Shema migracije → en klik); ko produkcija aplicira VEČ teh DDL korakov pred ' +
      'uskladitvijo main sheme (polja so že v prisma/schema.sqlite.prisma, v ' +
      'prisma/schema.prisma jih prevzame naslednja schema naloga), diff generira ' +
      'ENEGA združenega DROP COLUMN ×15, ki ga posamični matcher ne pokriva. ' +
      'Matcher STROG: tabela RestaurantSettings, vsaka klavzula ADD/DROP COLUMN ' +
      'izključno iz množice 15 dokumentiranih stolpcev — vsak drug (nov, ' +
      'nedokumentiran) stolpec ostane hard fail. Ko main schema prevzame polja, ' +
      'drift izgine in vnos postane mrtva koda (faza B→C, vzorec stroski-kategorije).',
    matches: isRestaurantSettingsPendingMergedStatement,
  },
  {
    id: 'payroll-surcharge-rates',
    reason:
      'Noge doplačil obračuna (N-27-3, v1.197.0) — NOVA tabela PayrollSurchargeRate ' +
      '(ena vrstica na lokacijo; odstotki noč/nedelja/praznik/nadure Decimal(5,2) — ' +
      'UPORABNIŠKI vhod po kolektivni pogodbi lastnika, zakonitost potrdi biro; ' +
      'sistem izračuna ZNESKE iz minut obračuna in posnetkov urnih postavk, ' +
      'izvoz shema payroll-export/3 nosi zneske ob minutah) — skalarne vezave brez ' +
      'FK (PrepLabel/PayrollPeriod vzorec): pred aplikacijo na produkcijo je drift ' +
      'pričakovan — DDL korak: admin ruta /api/admin/migrate-payroll-surcharge-rates ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL /api/payroll/' +
      'surcharge-rates → 503, detail/izvoz degradirata graceful (minute brez ' +
      'zneskov — nič ne izmišljujemo). Ko je DDL apliciran, drift izgine in vnos ' +
      'postane mrtva koda.',
    matches: isPayrollSurchargeRateStatement,
  },
  {
    id: 'equipment-maintenance',
    reason:
      'Vzdrževanje opreme (OSS-1, v1.200.0 — docs/GAP-ANALIZA-odprtokodna-konkurenca.md) — ' +
      'NOVI tabeli Equipment (register naprav po lokaciji: vrsta, serijska, namestitev, ' +
      'status active/broken/retired) in EquipmentMaintenancePlan (servisni načrt: naslov, ' +
      'interval dni, zadnji/naslednji servis, pavza). Overdue zastavice so izpeljane ob ' +
      'brananju (nextDueAt < danes) — brez cron stanja; skalarne vezave brez FK ' +
      '(PayrollSurchargeRate konvencija): pred aplikacijo na produkcijo je drift ' +
      'pričakovan — DDL korak: admin ruta /api/admin/migrate-equipment-maintenance ' +
      '(konzola Enterprise → Shema migracije → en klik). Do DDL /api/equipment* → 503 ' +
      '(migrBox v kartici). Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isEquipmentMaintenanceStatement,
  },
  {
    id: 'inventory-ean',
    reason:
      'EAN pri nabavi (OSS-9, v1.202.0 — docs/GAP-ANALIZA-odprtokodna-konkurenca.md) — ' +
      'aditivni stolpec InventoryItem."ean" (koda dobavitelja: GS1 EAN-13/8/UPC-A ali ' +
      'interna alphanumeric koda; čisti sloj src/lib/ean.ts; duplikat check 409 v ' +
      'aplikačnem sloju). Vpis v zalogi (nov artikel / urejanje EAN), sken pri prevzemu. ' +
      'Matcher je dvosmerno STROG (ADD/DROP COLUMN "ean") — alergenski stolpci na isti ' +
      'tabeli se ne ujemajo. Pred aplikacijo na produkcijo je drift pričakovan — DDL ' +
      'korak: admin ruta /api/admin/migrate-inventory-ean (konzola Enterprise → Shema ' +
      'migracije → en klik). Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isInventoryEanStatement,
  },
  {
    id: 'documents',
    reason:
      'Dokumenti s priponkami (OSS-2, v1.203.0 — docs/GAP-ANALIZA-odprtokodna-konkurenca.md) — ' +
      'NOVA tabela Document (SOP-i, pogodbe, recepture, navodila po lokaciji; vsebina kot ' +
      'bytea — produkcija ima read-only disk, datoteke NIKOLI ne grejo na lokalni disk; ' +
      'budget 1 MB raw, mime allowlist brez SVG/HTML, download vedno attachment + nosniff; ' +
      'čisti sloj src/lib/documents.ts). Branje = vsi avtenticirani z lokacijskim obsegom, ' +
      'pisanje = settings.manage. Pred aplikacijo na produkcijo je drift pričakovan — DDL ' +
      'korak: admin ruta /api/admin/migrate-documents (konzola Enterprise → Shema ' +
      'migracije → en klik). Ko je DDL apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isDocumentsStatement,
  },
  {
    id: 'coupons-waitlist',
    reason:
      'HOTFIX v1.219.1 (izmerjeno 1. 11. 2026, CI run 41286990715): Kuponi P2-10b ' +
      '(v1.187.0 — rojstnodnevni cron + ročna izdaja + POS unovčenje) in opomniki ' +
      'čakalne vrste (v1.188.0 — WaitlistEntry.notifyStatus za SMS/e-pošto) — DDL ' +
      'korak je bil ZAMASKIRAN celotno obdobje B-4: neon-smoke je padal na Neon ' +
      'kvoti ŽE pred drift preverbo, zato vrata teh 8 stavkov (CREATE TABLE Coupon + ' +
      '5 indeksov + FK + ADD COLUMN notifyStatus) niso nikoli izmerila do resetu ' +
      'kvote 1. 11. 2026. Produkcija čaka DDL korak: admin ruta ' +
      '/api/admin/migrate-coupons-waitlist (konzola Enterprise → Shema migracije → ' +
      'en klik). Do DDL: /api/coupons** vrača 500 (P2021 — Kuponi tab je prazen); ' +
      'POS osnovni tok se ne dotakne (kuponi so dodatna plast popustov). DDL je čisto ' +
      'aditiven (nova tabela + indeksi + nov stolpec s praznim privzetkom). Ko je DDL ' +
      'apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isCouponsWaitlistStatement,
  },
  {
    id: 'receipt-snapshot',
    reason:
      'Računska celica (v1.239.0, PRIMERJAVA-VMESNIKOV-2026 §16 C) — aditivna stolpca ' +
      'Receipt."checkId" (mehka referenca na izstavek Check, vzorec stornoOf — plačilna ' +
      'entiteta ostaja Check) in Receipt."itemsJson" (posnetek postavk ob izdaji ' +
      '[{id,name,qty,price,vatRate,vatAmount,amount}], precedens KotDocument.itemsJson — ' +
      'ponatisk računa izstavka ne izpelje več vrstic iz ŽIVEGA naročila). VROČA POT: ' +
      'izdaja računa (src/lib/furs/issue.ts) piše oba stolpca ob VSAKEM fiskalnem ' +
      'računu — do DDL aplikacija na produkciji izdaja pada na P2022, zato korak ' +
      'apliciramo TAKOJ po deployu (vzorec issue31-36/38). Produkcija čaka DDL korak: ' +
      'admin ruta /api/admin/migrate-receipt-snapshot (konzola Enterprise → Shema ' +
      'migracije → receipt-snapshot, en klik). Matcher STROGO enosmernen ADD (main ' +
      'shema je stolpce prevzela v isti verziji — DROP faza ne obstaja). Ko je DDL ' +
      'apliciran, drift izgine in vnos postane mrtva koda.',
    matches: isReceiptSnapshotStatement,
  },
  {
    id: 'reservation-combo',
    reason:
      'KOMBINACIJSKI VAL (v1.245.0, PRIMERJAVA-VMESNIKOV-2026 §19) — aditivni stolpec ' +
      'Reservation."comboTableIds" (kombinacije miz za velike družbe: vse mize, ki jih ' +
      'rezervacija ZASEDA, kot \',id1,id2,\'; prazno = enostavna rezervacija ene mize — ' +
      'obstoječe vrstice nespremenjene). Strežniški guardi (findTableReservationConflict / ' +
      'assertTableClaimable) blokirajo VSAKO članico kombinacije prek OR contains. VROČA ' +
      'POT: POST /api/reservations in PATCH prehodi berejo/pisjejo stolpec na vsaki ' +
      'rezervaciji z mizo (main shema ga ima od te verzije) — do DDL aplikacije na ' +
      'produkciji te poti padajo na P2022, zato korak apliciramo TAKOJ po deployu ' +
      '(vzorec receipt-snapshot v1.239.1). Produkcija čaka DDL korak: admin ruta ' +
      '/api/admin/migrate-reservation-combo (konzola Enterprise → Shema migracije → ' +
      'reservation-combo, en klik). Matcher STROGO enosmernen ADD (main shema je stolpec ' +
      'prevzela v isti verziji — DROP faza ne obstaja). Ko je DDL apliciran, drift izgine ' +
      'in vnos postane mrtva koda.',
    matches: isReservationComboStatement,
  },
  {
    id: 'checklist-runs',
    reason:
      'OPERATIVNI VAL (v1.246.0, PRIMERJAVA-VMESNIKOV-2026 §20) — nova aditivna tabela ' +
      'ChecklistRun (digitalni checklisti, Lightspeed Tasks marec 2026: ena vrstica na ' +
      'pojavitev predloge — occurrenceKey `${templateId}|YYYY-MM-DD` z dedup @@unique; ' +
      'itemResults Json nosi odziv PO POSTAVKI { kind, value, at, byId, byName } — ' +
      '»who completed what«; stanje open/completed izpelje STREŽNIK iz pokritosti). ' +
      'Predloge živijo v Integration vrstici ops-checklists-config (0 DDL). NI vroče ' +
      'poti: rute /api/checklists/** probajo tabelo (haccp-plans vzorec) — dokler DDL ' +
      'ni apliciran, plošča vrne { checklists: [], ddlPending: true } in pisanja 503; ' +
      'nobena živa funkcionalnost se ne zlomi. Produkcija čaka DDL korak: admin ruta ' +
      '/api/admin/migrate-checklist-runs (konzola Enterprise → Shema migracije → ' +
      'checklist-runs, en klik). Matcher STROGO enosmernen CREATE (main shema je tabelo ' +
      'prevzela v isti verziji — DROP faza ne obstaja). Ko je DDL apliciran, drift izgine ' +
      'in vnos postane mrtva koda.',
    matches: isChecklistRunsStatement,
  },
  {
    id: 'receipt-display-policy',
    reason:
      'Prikazovna politika računa (PRIMERJAVA §37, v1.263.0, Square Vol 16 ' +
      '»Hide $0 items from printed customer receipts«) — 1 stolpec na RestaurantSettings ' +
      '(hideZeroReceiptItems BOOLEAN NOT NULL DEFAULT FALSE): produkcija čaka DDL korak — ' +
      'admin ruta /api/admin/migrate-receipt-display-policy (konzola Enterprise → Shema ' +
      'migracije → en klik). Dvosmerna faza (kot exception-policy): po DDL in pred ' +
      'uskladitvijo main sheme diff generira DROP COLUMN. Do DDL rute tečejo na varnem ' +
      'privzetku (graceful — filter izklopljen, računi byte-identični), pisanje politike ' +
      'prek PUT /api/settings vrne 503. Nobena tipizirana poizvedba stolpca ne uporablja ' +
      '(raw SQL + probe, vzorec exception-policy).',
    matches: isReceiptDisplayPolicyStatement,
  },
  {
    id: 'kds-ticket-sequence',
    reason:
      'Ročno zaporedje listkov na KDS (PRIMERJAVA §38, v1.264.0, Square Vol 16 ' +
      '»Draggable ticket reordering on KDS«) — 1 stolpec na Order ' +
      '(ticketSequence INTEGER NULL; ena globalna sekvenca per lokacija, način ' +
      'Manual/Default per naprava): produkcija čaka DDL korak — admin ruta ' +
      '/api/admin/migrate-kds-ticket-sequence (konzola Enterprise → Shema migracije → ' +
      'en klik). Dvosmerna faza (kot receipt-display-policy): po DDL in pred ' +
      'uskladitvijo main sheme diff generira DROP COLUMN. Do DDL GET /api/kitchen ' +
      'vrača prazno mapo sekvenc + DDL false (vrsta enaka default, graceful), PATCH ' +
      'reorder → 503. Nobena tipizirana poizvedba stolpca ne uporablja (raw SQL + ' +
      'probe, src/lib/kds-ticket-sequence.ts).',
    matches: isKdsTicketSequenceStatement,
  },
  {
    id: 'kds-expo-fire',
    reason:
      'Expo požig zadržanih tečajev s KDS (PRIMERJAVA §39, v1.265.0, Square Vol 16 ' +
      '»Fire held courses from an Expo KDS«) — 1 stolpec na Location ' +
      '(kdsExpoFireEnabled BOOLEAN NOT NULL DEFAULT FALSE; per-lokacijska nastavitev ' +
      '»Dovoli požig s KDS« — dvotapna potrditev z odštevanjem na glavah zadržanih ' +
      'tečajev): produkcija čaka DDL korak — admin ruta ' +
      '/api/admin/migrate-kds-expo-fire (konzola Enterprise → Shema migracije → ' +
      'en klik). Dvosmerna faza (kot receipt-display-policy): po DDL in pred ' +
      'uskladitvijo main sheme diff generira DROP COLUMN. Do DDL GET /api/kitchen ' +
      'vrača prazno mapo expoFireLocations (graceful — KDS nikjer ne pokaže tap ' +
      'tarč), PATCH /api/locations/[id] s kdsExpoFireEnabled → 503. Nobena tipizirana ' +
      'poizvedba stolpca ne uporablja (raw SQL + probe, src/lib/kds-expo-fire.ts).',
    matches: isKdsExpoFireStatement,
  },
  {
    id: 'job-tip-points',
    reason:
      'Napitninske točke po vlogi (PRIMERJAVA §40, v1.266.0, Square Vol 16 ' +
      '»Split pooled tips by points assigned to each role«) — 1 stolpec na Job ' +
      '(tipPoints INTEGER NOT NULL DEFAULT 0; privzete točke VLOGI za delitev ' +
      'napitnin — zaposleni sledijo vlogi tega dne (TimeEntry.jobId → primarna ' +
      'EmployeeJob), vnos prilagodljiv per oseba pred zaključkom dneva): ' +
      'produkcija čaka DDL korak — admin ruta /api/admin/migrate-job-tip-points ' +
      '(konzola Enterprise → Shema migracije → en klik). Dvosmerna faza (kot ' +
      'receipt-display-policy): po DDL in pred uskladitvijo main sheme diff ' +
      'generira DROP COLUMN. Do DDL GET /api/tips predpolni 0 (ročen vnos ' +
      'deluje, graceful), PATCH /api/jobs/[id] s tipPoints → 503. Nobena ' +
      'tipizirana poizvedba stolpca ne uporablja (raw SQL + probe, ' +
      'src/lib/job-tip-points.ts).',
    matches: isJobTipPointsStatement,
  },
  {
    id: 'gapwave-utm',
    reason:
      'UTM kampanje (GAPWAVE v1.311.0, PRIMERJAVA — »by source with campaign UTM ' +
      'tags«) — 1 stolpec na Order (utmJson TEXT NOT NULL DEFAULT ' +
      "'{}' — JSON niz prvega stika oglaševalske kampanje za spletna naročila): " +
      'produkcija čaka DDL korak — admin ruta /api/admin/migrate-utm (konzola ' +
      'Enterprise → Shema migracije → en klik). Dvosmerna faza (kot ' +
      'kds-ticket-sequence / job-tip-points): main shema stolpca do DDL nima ' +
      '(P2022 disciplina — tipizirane Order poizvedbe ne smejo izbrati ' +
      'neobstoječega stolpca), zato po DDL in pred uskladitvijo main sheme diff ' +
      'generira DROP COLUMN. Do DDL web-portal create deluje brez atribucije ' +
      '(best-effort UPDATE po create zgrabi unknown-column in tiho odpade), ' +
      'poročilo »Viri in kampanje« kaže samo orderSource (CSV izvoz kartice ' +
      'izpiše tudi prazen oddelek kampanj). Nobena tipizirana ' +
      'poizvedba stolpca ne uporablja (raw SQL + probe, ' +
      'src/lib/schema-migrations.ts → gapwave-utm).',
    matches: isUtmStatement,
  },
]

export interface DriftClassification {
  known: { id: string; reason: string; statements: string[] }[]
  unexpected: string[]
}

/** Razvrsti drift SQL na znane (allowlist) in nepričakovane (blokator) stavke. */
export function classifyDrift(
  sql: string,
  known: KnownDrift[] = KNOWN_DRIFTS,
): DriftClassification {
  const result: DriftClassification = { known: [], unexpected: [] }
  for (const stmt of parseStatements(sql)) {
    const hit = known.find((k) => k.matches(stmt))
    if (hit) {
      let bucket = result.known.find((k) => k.id === hit.id)
      if (!bucket) {
        bucket = { id: hit.id, reason: hit.reason, statements: [] }
        result.known.push(bucket)
      }
      bucket.statements.push(stmt)
    } else {
      result.unexpected.push(stmt)
    }
  }
  return result
}

export interface DiffResult {
  status: number
  stdout: string
  stderr: string
}

/** Zaženi prisma migrate diff --exit-code in vrni { status, stdout, stderr }. */
export function runDiff(fromUrl: string, schemaPath: string): DiffResult {
  try {
    // Prisma 7: `--from-url` je odstranjen — URL zdaj pride iz prisma.config.ts,
    // zato ga nastavimo v env child procesa in uporabimo `--from-config-datasource`.
    const stdout = execFileSync(
      'bunx',
      [
        'prisma',
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        schemaPath,
        '--script',
        '--exit-code',
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, DATABASE_URL: fromUrl },
      },
    )
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return {
      status: typeof err.status === 'number' ? err.status : -1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    }
  }
}

function summaryAppend(md: string): void {
  const path = process.env.GITHUB_STEP_SUMMARY
  if (path) {
    try {
      appendFileSync(path, md)
    } catch {
      /* summary je nekritičen */
    }
  }
}

function annotation(level: 'warning' | 'error', message: string): void {
  // GitHub workflow command — v lokalnem okolju je neškodljiv izpis
  console.log(`::${level}::${message}`)
}

async function main(): Promise<number> {
  const [fromUrl, schemaPath] = process.argv.slice(2)
  if (!fromUrl || !schemaPath) {
    console.error('uporaba: bun scripts/drift-check.ts <from-url> <schema.prisma>')
    return 2
  }

  const diff = runDiff(fromUrl, schemaPath)

  // 1) brez drifta
  if (diff.status === 0) {
    console.log('✅ No drift: production schema matches prisma datamodel')
    summaryAppend('### ✅ Schema drift check: no drift (production copy matches datamodel)\n')
    return 0
  }

  // 2) infra napaka (npr. P1001 unreachable) — LOČENO od drifta, vedno blokator
  if (diff.status === 1) {
    const msg = `drift check infrastructure failure (prisma exit 1): ${diff.stderr.slice(0, 400).trim()}`
    console.error(`❌ ${msg}`)
    summaryAppend(`### 🔴 Schema drift check: INFRA NAPAKA (ne drift)\n\n\`\`\`\n${diff.stderr.slice(0, 800)}\n\`\`\`\n`)
    annotation('error', msg)
    return 1
  }

  // 3) drift obstaja (prisma exit 2) → klasificiraj
  if (diff.status !== 2) {
    const msg = `drift check: nepričakovan prisma exit ${diff.status}`
    console.error(`❌ ${msg}: ${diff.stderr.slice(0, 300)}`)
    summaryAppend(`### 🔴 Schema drift check: ${msg}\n\n\`\`\`\n${diff.stderr.slice(0, 800)}\n\`\`\`\n`)
    annotation('error', msg)
    return 1
  }

  const cls = classifyDrift(diff.stdout)

  if (cls.unexpected.length === 0 && cls.known.length === 0) {
    // exit 2, a nič parsanega — brani se: tretjaj kot nepričakovan drift
    const raw = diff.stdout.trim()
    const msg = 'prisma je javil drift, a izhoda ni bilo mogoče parsati'
    console.error(`❌ ${msg}. Raw:\n${raw.slice(0, 800)}`)
    summaryAppend(`### 🔴 Schema drift check: ${msg}\n\n\`\`\`\n${raw.slice(0, 1200)}\n\`\`\`\n`)
    annotation('error', msg)
    return 1
  }

  let md = ''
  for (const k of cls.known) {
    const lines = [
      `### ⚠️ Znan pending drift: ${k.id} (dovoljen — NI blokator)`,
      '',
      k.reason,
      '',
      '```sql',
      ...k.statements.slice(0, 20),
      '```',
      '',
    ]
    md += lines.join('\n')
    console.log(lines.join('\n'))
    annotation('warning', `Schema drift (KNOWN): ${k.id} — ${k.statements.length} stavek/ov, nepričakovanih: 0`)
  }

  if (cls.unexpected.length > 0) {
    const lines = [
      '### 🔴 Schema drift: NEPRIČAKOVAN drift — pushaj ne (produkcija tvega)',
      '',
      '```sql',
      ...cls.unexpected.slice(0, 40),
      '```',
      '',
    ]
    md += lines.join('\n')
    console.error(lines.join('\n'))
    annotation('error', `NEPRIČAKOVAN schema drift: ${cls.unexpected.length} stavek/ov`)
  }

  summaryAppend(md)

  if (cls.unexpected.length > 0) return 1

  console.log(
    `✅ Drift check PASSED: samo znani pending drift(i) (${cls.known.map((k) => k.id).join(', ')}) — nepričakovanih 0`,
  )
  return 0
}

// bun test importa module brez zagona main
if (import.meta.main) {
  process.exit(await main())
}
