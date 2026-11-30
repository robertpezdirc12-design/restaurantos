# Poročila — pravila (RestaurantOS)

> **GAPWAVE v1.311.0 — PRAVILA POROČIL** (PRIMERJAVA §41–42, POSitive: »the only way
> the numbers are ever wrong is by our mistakes«). Ta dokument je **avtoritativni**
> opis tega, KAJ štejejo poročila, in KAJ NE. Spremembe pravil = sprememba tega
> dokumenta + komentar v kodi na mestu izračuna.

## 1. Kaj NE šteje v prihodek (X/Z, izvozi, dashboard)

| Izključitev | Kje je implementirano |
|---|---|
| **Stornirani računi** (`Receipt.isStorno = true`) | `reports/export` §zz: `stornos` ločeni; `gross/net/discounts` iz **ne-storno** receiptov |
| **Stornirane postavke** (`OrderItem.voided = true`) | food-cost variabla: `voided: false` |
| **Odpri/odprti računi** (gosti še sedijo) | X/Z: `openChecks` je **aditivni** blok — obstoječa polja `grossSales/netSales` so **izključno poravnana**; skupaj z odprtimi = `grossWithOpen/netWithOpen` |
| **Preklicana naročila** (`Order.cancelledAt != null`) | sources API + food-cost osnova (`paymentStatus: paid/partial` + `paidAt` v obdobju) |
| **Napitnine** (`tip`) | **NI prihodek** — `tipsTotal` je ločeno; prihodek = `subtotal` (neto) receipta |
| **Odpad/kalo** (`WasteRecord`) | `wasteTotal` ločeno — odhodek, ne prihodek |
| **Agregatorski neto** | pravilo POSitive: prihodek je neto, ki ga vidiš v izplačilu (kot za `orderSource: delivery`); tu velja **isti znesek receipta** (brez skritih provizij — integracija provizij ni v tem valu) |

**Kdaj je številka "napačna"?** Po tem dokumentu — samo če:
1. je vhodni receipt pravilno storniran, pa je štet med ne-storno (napaka podatkov), ali
2. se je spremenila receptura/CENIK brez beleženja (spodaj §3), ali
3. je bil kliknjen DDL šele sredi dneva in kampanje (§4) za prejšnje ure manjkajo.

## 2. Osnova "plačanega" (paid) — ENA osnova za vsa poročila

Vsa poročila o prodaji štejejo **plačana** naročila:

```
paidAt v obdobju [from, to]  ∧  paymentStatus ∈ {paid, partial}
```

- `partial` je **plačano** za prihodek, ker je denar na računu (kot POSitive:
  odprta/neporavnana naročila **niso** prihodek).
- **Izjema — odprti računi (X/Z §27)**: naročila **brez** `paidAt` in brez
  `cancelledAt` so v **ločenem aditivnem bloku**, nikoli v `grossSales/netSales`.
- `Receipt.createdAt` je glasilo računa (blagajniški čas); `Order.paidAt` je čas
  poravnave — X/Z upošteva **receipt čas** (dnevni obračun), food-cost/sources/
  labor pa **paidAt** (denar na računu). Obe okni sta dokumentirani pri izračunu.

## 3. Strošek (COGS) — `recipe_basis_current` (theoretical)

**Naša izbira, dokumentirana razlika od POSitive:** pri POSitive je strošek
**fixiran ob prodaji** (slika recepta/cenika v trenutku prodaje). Pri nas:

- COGS = količina prodanega × **trenutni** BOM strošek iz `recipeItem` →
  `InventoryItem.costPerUnit` (prek `recipeCostFromRows` — ista osnova kot
  food-cost varianca in menu-engineering).
- **Zato sprememba cenika/recepture retroaktivno spremeni "stari" COGS** v
  tekočih obdobjih. To **NI napaka poročila** — je lastnost `recipe_basis_current`.
- Ko bodo **snapshoti ob prodaji** (`cost_snapshot`), se ta odstavek spremeni in
  osnova postane `cost_snapshot`; do takrat **ne obljubljamo** zgodovinske
  nespremenljivosti stroška.
- Osnova je v **X/Z CSV-ju** izrecno napisana (`COGS (strošek prodanega, recepture)`),
  v UI pa `acct.xzCogsBasis`.

**Kje se COGS uporablja:**

| Poročilo | Osnova |
|---|---|
| X/Z (`section=zz`) + X/Z CSV | COGS = plačani receipti obdobja → prodane postavke (ne-void) → trenutni recepti; `profit = netSales − COGS`; `marginPct = profit/netSales` (null, če ni netSales) |
| Food-cost variabla | strošek **prodanih** postavk (ne-void) po trenutnih receptih |
| Menu-engineering | BOM strošek/dish po trenutnih receptih |

## 4. UTM / viri naročil (`Order.utmJson`)

- Zajem: **prvi stik** z `web` portalom (link `s/[token]?utm_*`), shranjen kot
  **1 JSON stolpec** `Order.utmJson` (4 polja, ≤64 zn, sanitizirano —
  `src/lib/utm.ts`).
- **Nikoli ne piše/bere v Order prek tipiziranega modela** (`schema.prisma` ga
  do prod DDL namenoma **nima** — P2022 disciplina; `schema.sqlite.prisma` ga ima
  za lokalne teste) — **samo raw SQL v try/catch**; pred DDL je stolpec odsoten →
  **zajem tiho pade**, naročilo **vedno** ustvari.
- **DDL**: `POST /api/admin/migrate-utm` (ali gumb v Shemah) — idempotenten,
  auditiran; **šele takrat** se kampanje prikažejo v virih (card + CSV).
- Kampanjski ključ: `utmCampaignKey()` — spoj **`source/medium/campaign`**
  z `/` (polja `utm_source`, `utm_medium`, `utm_campaign`; `utm_content` NI
  del ključa — vrednost je samo v `content` stolpcu/tooltipu; manjkajoča
  polja preskočena, prazen rezultat → `null`). Sanitizacija: belistena 4
  polja (`source/medium/campaign/content`), kontrolni znaki odstranjeni,
  ≤64 znakov na polje (popravek doc-truth po reviziji kliknega DDL —
  stari zapis »prva sestavina … ≤128« je bil napačen).

## 5. Kje so pravila implementirana (kazalo)

| Pravilo | Datoteka |
|---|---|
| X/Z izračun (receipti, storni, odprti, COGS) | `src/app/api/reports/export/route.ts` (`section=zz`) |
| X/Z sestava (primerjava, marža) | `src/lib/xz-report.ts` |
| X/Z UI blok dobičkovnosti | `src/components/tabs/backoffice-tab.tsx` (`xz-margin-block`) |
| Viri + kampanje API | `src/app/api/reports/sources/route.ts` |
| UTM sanitizacija/zajem | `src/lib/utm.ts`, `src/app/s/[token]/page.tsx`, `src/app/api/public/web-portal/route.ts` |
| DDL migracija | `src/app/api/admin/migrate-utm/route.ts`, `src/lib/schema-migrations.ts` |
| Food-cost (stara osnova) | `src/app/api/reports/food-cost-variance/route.ts` |

*Starejša pravila (računi, napitnine, plačila) so tudi v `docs/RAČUNOVODSTVO.md`
in komentarjih `reports/export`; ta dokument je za **poročila**.*
