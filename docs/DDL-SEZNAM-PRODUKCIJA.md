# DDL SEZNAM — stanje produkcije (Neon) na dan 28. 11. 2026

> **Vir resnice za dnevno delo je konzola** `Enterprise → Shema migracije (DDL)` —
> sonde (`tableExists`/`columnExists`) berejo neposredno producijsko bazo.
> Ta dokument je **napoved/analiza**, kaj mora konzola pokazati, in razlaga, zakaj
> so nekateri vnosov med "znanimi drifti" v CI, ne pa med čakajočimi kliki.
>
> **Dodatek v1.312.x:** `gapwave-utm` (`Order.utmJson`) sledi enaki **„mirror DA / main NE"
> (P2022 zastrupitev)** disciplini kot A.1–A.4: v `v1.311.0` je prisotnost v `schema.prisma`
> povzročila `P2022` na `/api/tables`, `/api/orders`, `/api/kitchen` (Prisma je izbiral
> neobstoječ stolpec), zato ga `main` shema prevzame šele **po** lastnikovem kliku (glej A.5).

## Metodologija

1. **CI drift anotacije** — `neon-smoke` teče na vsak push (`prisma migrate diff --from-url <prod>
   --to-schema-datamodel prisma/schema.prisma`); znani drifti so `KNOWN` (zeleno), nepričakovani → rdeče.
   Seznam spodaj je iz anotacij teka **run 43411774344 na `fc2d9dd` (main HEAD, 13. 11. 2026) —
   7 znanih / 0 nepričakovanih**; identičen tudi na prejšnjem pushu `222131b` (10. 11.).
2. **Worklog** (dokazila o aplikacijah: `konzola ok:200, allApplied:true, pending:0`).
3. **Analiza `prisma/schema.prisma`** — kaj main shema ima/nima (smer drifta: main ima + prod nima =
   `ADD` = čakajoči klik; main nima + prod ima = `DROP` = klik že narejen, main še ni prevzel).

---

## A. PENDING — čaka lastnikov klik (5)

| # | ID migracije | Stolpec/tabela | Dokazi, da NI apliciran |
|---|--------------|----------------|--------------------------|
| 1 | `receipt-display-policy` | `RestaurantSettings.hideZeroReceiptItems` | main shema **nima** stolpca; **ni ga med CI anotacijami** (če bi prod imel in main ne → `DROP` drift bi obstajal); worklog v1.263: *„hideZeroReceiptItems na produkciji ŠE NI aplikiran"* — kasnejšega zapisa o aplikaciji **ni** |
| 2 | `kds-ticket-sequence` | `Order.ticketSequence` | enaka logika; worklog v1.264: *„ŠE NI apliciran"* |
| 3 | `kds-expo-fire` | `Location.kdsExpoFireEnabled` | enaka logika; worklog v1.265: *„ŠE NI aplikiran"* |
| 4 | `job-tip-points` | `Job.tipPoints` | enaka logika; worklog v1.266: *„ŠE NI aplikiran"* (tudi v1.266 zapis: *„main shema ga nima = 0 nepričakovanih stavkov"* — namerno, da tipizirane poizvedbe ne padejo P2022) |
| 5 | `gapwave-utm` | `Order.utmJson` | **tiho pending** (vzorec A.1–A.4: `schema.sqlite.prisma` ima, `schema.prisma` namenoma **NIMA** do klika, da prepreči P2022 na `/api/tables`, `/api/orders`, `/api/kitchen`). Route: `POST /api/admin/migrate-utm` (`Shema migracije → gapwave-utm`). Po kliku bo `neon-smoke` javil KNOWN `DROP` (`isUtmStatement`), dokler `schema.prisma` ne prevzame stolpca. |

**Vseh 5 (A.1–A.5) je „tiho" pending** — drift-check jih pred klikom **ne vidi**, ker main shema stolpcev namenoma
nima (vzorec „P2022 zastrupitev": glavna shema prevzame polja šele **po** lastnikovem kliku).
Graceful degradacija deluje povsod (raw SQL `try/catch` + `columnExists`/`ddlPending` sonde).
Konzola `Enterprise → Shema migracije` bere neposredno bazo (`information_schema`) in vseh 5 pokaže kot čakajoče. Klik je **aditiven in idempotenten** (`ADD COLUMN IF NOT EXISTS`).

**Klik:** `Enterprise → Shema migracije → receipt-display-policy / kds-ticket-sequence /
kds-expo-fire / job-tip-points / gapwave-utm` (ali „Uporabi vse čakajoče" — pokrije vse5 hkrati).

---

## B. APLICIRANI — NI klika potreben, čeprav CI kaže drift (7)

To so vnosov, ki jih **neon-smoke anotira** („Schema drift (KNOWN): …"). Drift je **faza po DDL**,
ne čakajoči klik:

| # | ID | Drift smer (zakaj CI anotira) | Delovni zapis o aplikaciji |
|---|-----|-------------------------------|----------------------------|
| 1 | `exception-reasons` | `DROP COLUMN kind, requireComment` na `VoidReason` — prod **ima**, main še **ni prevzel** | v1.107: *„DDL exception-policy/exception-reasons apliciran"* |
| 2 | `settings-pending-merged` | združen `DROP` ×~15 stolpcev `RestaurantSettings` (ap-tolerance + exception-policy + cash-policy) — prod **ima**, main še **ni prevzel** | v1.103/v1.107/v1.108 aplicirani (konzola `allApplied:true`) |
| 3 | `allergen-truth` | `SET DATA TYPE TIMESTAMP(3)` na `allergensConfirmedAt` (µs→ms normalizacija — DDL ruta je ustvarila goli `TIMESTAMP`) | v1.104: *„DDL allergen-truth aplikiran"* |
| 4 | `lot-governance` | `SET DATA TYPE TIMESTAMP(3)` na 4 časovne stolpce `InventoryBatch` (ista normalizacija) | v1.105: *„DDL APLICIRAN … allApplied:true, pending:0"* |
| 5 | `haccp-ops` | `ALTER COLUMN planId DROP NOT NULL` na `HaccpEntry` (faza B — ruta je ustvarila `NOT NULL DEFAULT ''`, main ima `String?`) | v1.109: *„DDL haccp-ops APLICIRAN … allApplied:true"* |
| 6 | `cash-movements` | 2× `DROP` stolpcev: `RestaurantSettings` (cashVariance/cashBlind) + `ZReport` (cashPaidIn/PaidOut/GuestRefund) — prod **ima**, main še **ni prevzel** | v1.108: *„DDL APLICIRAN … allApplied:true, pending:0"* |
| 7 | `stroski-kategorije` | `DROP COLUMN category` na `AccountsPayable` — prod **ima**, main še **ni prevzel** | v1.64+ (klik „Uporabi vse čakajoče" ob kasnejših valovih — anotacija potrjuje, da prod stolpec ima) |

**Kaj s tem:** lastnik **nič ne klikne**. Konzola mora za te vnose kazati **„Uporabljeno"**.
Drifti so v `KNOWN_DRIFTS` dovoljeni (zelen CI) in izginejo, ko bo glavna `prisma/schema.prisma`
prevzela polja (naloga razvijalca — glej oddelek D).

---

## C. APLICIRANI + USKLAJENI — brez drifta, konzola „Uporabljeno" (4 + vsi ostali)

- `payroll-surcharge-rates`, `equipment-maintenance`, `inventory-ean`, `documents`
  — worklog v1.278: *„že usklajeni v prejšnjih valih — če konzola še kaže čakajoče DDL, potrditi"*;
  potrjeno: **ni jih med anotacijami** + main shema ima objekte → prod ima + main ima = brez drifta.
- **Ostali vnosov registra `SCHEMA_MIGRATIONS` (skupaj44)** — npr. `issue-13`, `haccp-plans`, `paylink`,
  `reservation-widget`, `kds-monitor`, `invoice-pairs`, `checklist-runs`, `reservation-combo`,
  `receipt-snapshot`, `coupons-waitlist`, `prep-labels`, … — **ni jih med anotacijami** →
  aplicirani in usklajeni (brez drifta).

**Izjema:** če konzola za katero od teh kaže „čaka", **zaupaj konzoli** (sonde berejo prod neposredno)
in klikni — je aditivno in idempotentno.

---

## D. Za razvijalca (NE lastnikov klik) — uskladitev main sheme

Ko bodo ti koraki narejeni, drift anotacije na `fc2d9dd` izginejo:

1. **Prevzem DROP stolpcev v `prisma/schema.prisma`** (prod že ima, main nima):
   `VoidReason.kind/requireComment`, `RestaurantSettings` (16 stolpcev: apMatch×4, cash×2,
   exc×9, hideZeroReceiptItems — le če bo4. klik narejen), `ZReport` cash×3, `AccountsPayable.category`.
2. **Normalizacija tipov**: `allergensConfirmedAt` +4 časovni stolpci `InventoryBatch` → `TIMESTAMP(3)`
   (varna prirezava µs→ms) ali ustrezna postopna migracija.
3. **`HaccpEntry.planId`**: `DROP NOT NULL` uskladitev (faza B→C).

---

## E. Hitri seznam za lastnika (povzetek)

```
KLIKNI (5):  receipt-display-policy · kds-ticket-sequence · kds-expo-fire · job-tip-points
            + gapwave-utm (vsi 5 „tiho" pending — mirror DA / main NE do klika)
NE KLIKNI:  vseh7 anotiranih (exception-reasons, settings-pending-merged, allergen-truth,
             lot-governance, haccp-ops, cash-movements, stroski-kategorije) = že aplicirani
             + vseh40 drugih vnosov registra (44 skupaj − 4 pending; + gapwave-utm = A.5 → 45 skupaj)
POTRDI:      če konzola za stare4 (payroll-surcharge-rates, equipment-maintenance,
             inventory-ean, documents) kaj drugega kot „Uporabljeno" → klikni (varno)
```

---

*Pripravljeno: 28. 11. 2026 · analiza: CI anotacije run 43411774344 @ `fc2d9dd` + worklog.md + `prisma/schema.prisma` + `scripts/drift-check.ts` (KNOWN_DRIFTS).*
