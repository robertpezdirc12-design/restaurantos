# worklog — AKTIVNI DEL

> **Novi delovni zapisi: NA VRH te datoteke** (najnovejše zgoraj, kot doslej).
> **Zgodovina** (vsi zapisi pred temi 10): **[worklog-ARCHIVE.md](./worklog-ARCHIVE.md)**.

---

Task ID: v1.314.32-systematic-audit-fixes-01

## Sistemski pregled: prvi potrjeni popravki (audit se nadaljuje)

**Stanje:** to je prvi val pregleda, ne zaključek sistematičnega pregleda celotnega programa.

- **Lint vrata:** `npm run lint` je pred popravkom padel na 39 napakah v neizsledeni `.shots/` mapi — lokalni Playwright zajemi/pomožni `.cjs` skripti, ki jih `.gitignore` že izključuje. Dodan `.shots/**` med ESLint izključitve; `tests/eslint-config.test.ts` potrjuje, da se zajemi ignorirajo, `src/lib/auth.ts` pa ostane v lint obsegu.
- **Testna čiščenja:** polni tek je izpisal tri zastarele `Payment.orderId` filtre, čeprav se `Payment` veže na `Check` prek `checkId`. Napačna/podvojena čiščenja popravljena; `issue26` zdaj izbriše plačila prek čekov pred brisanjem čekov. `tests/audit-prisma-cleanup.test.ts` preverja shemo in preprečuje ponovitev.
- **Validacija miz:** `POST /api/tables` je sprejel decimalne številke, negativno/neveljavno kapaciteto ali neštevilske koordinate; to je povzročalo neustrezne zapise oziroma Prisma 500 namesto 400. Dodan `src/lib/table-input.ts` in skupna POST/PATCH validacija: PostgreSQL Int številka **1–2147483647**, sedeži **1–30**, koordinate končne številke; privzete vrednosti POST so ohranjene. `tests/audit-table-validation.test.ts` pokriva neveljavne vnose, privzete in mejne vrednosti.
- Različica in Docker pin dvignjena na **1.314.32**; posodobljenih **301** aktivnih različic testnih pinov in **63** aktivnih Task ID pinov na `v1.314.32-systematic-audit-fixes-01`.
- Fokusni preveritveni teki: table API **4/0 (34 pričakovanj)**; skupaj table API + zgodovinski kontrakt `v229` **33/0 (137 pričakovanj)**; testna teardown/relation regresija `issue3`/`issue26`/`issue70` **75/0**; ESLint regresija **1/0**.
- **Verifikacija prvega vala (pred cleanup triage):** `bun test ./tests/ --timeout 30000` **6339/0** (304 datotek, 141940 pričakovanj); `npm run typecheck`, `npm run lint`, `npm run build`, secrets scan, schema-drift (142/142 modelov) in `git diff --check` uspešni. Build izpiše znani Turbopack filesystem-tracing warning (`src/lib/prisma-adapter.ts:38`) in Node SQLite experimental warning. Takratni polni tek je še izpisal ujete fixture-sweep FK napake; naslednji auditni korak spodaj jih je odpravil.
- **Cleanup triage (nadaljevanje audita):** debug polni tek je pred popravkom prestal **6340/0** (304 datotek, 141949 pričakovanj), vendar je razkril 36 ujetih FK napak. Koren je bil vrstni red, ne iskalna hevristika: `FIELD_SWEEP` je brisal artikel po imenu/organizacijo po slugu pred lokacijskimi otroki; ID-prehod je prezgodaj brisal `InventoryItem`, `Supplier` in `Employee`. Starši so zdaj odloženi do drugega ID-prehoda; organizacija in poimenski artikel sta pozna FIELD vnosa. Usklajen je še vrstni red AP/supplier, lotov/priprav/odpadov/artiklov ter zaposlenih/lokacijskih otrok. Dodan je regresijski sweep test za te Restrict relacije.
- **Pregled visokorizičnih poti (audit se nadaljuje):** pri `receipts/[id]/storno`/`furs/issue` potrjeni `receipts.storno`, lokacijski guard na izvirnem računu in odštevanje zaloge samo za `checkScope.itemIds`; v tem rezu ni potrjene napake. Pri `purchase-orders/[id]/receive` je potrjena vrzel: legacy PO brez lokacije + platform ADMIN (`user.loc=null`) + brez `body.locationId` je ustvaril globalni prevzem, čeprav se je spremenila lokacijska zaloga. Ruta zdaj vrne **400** pred zapisom; regresija preveri brez GRN/AP/status/količinskih sprememb in ohrani uspeh z izrecno veljavno lokacijo (**201**).
- **Stock cost race:** `transfers/[id]/receive` je uteženo povprečno ceno izračunal iz stare količine/cene, nato zapisal `quantity increment` in novo ceno; vzporedni GRN (ki ne zaklepa vrstice Location) je lahko pustil napačno vrednost zaloge. Dodan `applyWeightedStockIncrease`: CAS na količino, ceno in lokacijo, ponovno branje/preračun do 5 poskusov; GRN CAS zdaj primerja tudi ceno/lokacijo. Skriptirani regresijski primer simulira GRN spremembo med branjem in CAS ter potrdi svež izračun.
- **Batch-preparations scope/atomicity:** `GET ?bomFor`, kandidati/napovedi in `POST` niso dosledno uporabljali lokacijskega obsega; `PATCH [id]` ni varoval lokacije, njegova pot `complete` pa ni imela enkratnega DRAFT claima (dvojni klic je lahko dvakrat odpisal/prevzel zalogo). Dodani `guardResource`, lokacijski filtri za sezname/napovedi/BOM, validacija lokacije izhodnega in vseh vhodnih artiklov, transakcijski DRAFT claim za complete/cancel ter CAS za input ledger in output weighted cost. Novi test preveri skriti tuji BOM/kandidat, 403 brez stranskih učinkov za tujo pripravo in natanko en uspešen sočasni `complete`.
- **Verifikacija audit vala:** fokus **186/0 (1106 pričakovanj, 7 datotek)**; batch-prep regresija **4/0 (20 pričakovanj)**. Končni `SWEEP_DEBUG_ERRORS=1 bun test ./tests/ --timeout 30000`: **6346/0**, **142002 pričakovanj**, 305 datotek, **0 `[sweep-error]`**. `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check`, secrets scan in schema-drift (142/142 modelov) so uspešni. Ostali so znani nenevarni lint Babel deoptimization, SQLite experimental in Turbopack filesystem-tracing warningi; sistemski pregled ostaja odprt.
- **Odpremna stale-state/CAS vrzel:** `DRAFT` je lahko po nastanku reference na serijo odpremljen tudi po karanteni/odpoklicu, premiku, preteku ali removalDate; stari CAS je preverjal le `quantityRemaining >= requested`, item ledger pa je količino sklepal iz branja po odštetju. `dispatch` zdaj CAS-odšteje item iz natanko prebrane količine/cene/lokacije in ledger vrednosti vzame iz iste uspešne različice; serijo ob odpremi ponovno validira ter CAS primerja količino, lokacijo, status, rok in (če je DDL pripravljen) removalDate. `POST /api/transfers` uporablja izrecen osnovni select za serijo, da ne zahteva lot-governance stolpcev pred migracijo. Dodana regresija za pet zastarelih stanj serij ter skriptirani sočasni GRN- in premik-lokacije CAS testi.
- **Dodatni pregled odpada/serij/inventure:** `allocateBatchesTx` je po začetnem branju CAS-odštel serijo samo po količini, zato sta lahko poznejša karantena/odpoklic ali premik serije izgubila proti zastarelemu SELECT-u; ob treh neuspešnih FEFO CAS-poskusih pa je količino brez serije štel dvakrat. Zdaj CAS primerja količino, lokacijo, status, rok in (če je DDL pripravljen) datum odstranitve, pred ponovitvijo ponovno preveri uporabnost; FEFO preskoči blokirano/premaknjeno serijo, eksplicitna izbira vrne 409, neuspešni ostanek se obračuna natanko enkrat. Dodani skriptirani regresijski testi za karanteno, odpoklic, lokacijski premik in ponavljajoče trke.
- **Waste location/cost CAS:** odštevek odpada je primerjal le `quantity >= requested`; zdaj CAS pripenja natančno količino, ceno in prvotno lokacijo, po konfliktu ponovno bere, obračuna svežo ceno in nikoli ne preide na premaknjeno lokacijo. Reverzija preveri, da artikel še pripada lokaciji zapisa (legacy `locationId=null` ostane podprt) in zahteva uspešen lokacijski CAS znotraj iste transakcije kot claim; sicer vrne 409 in rollback-a claim/zalogo/ledger. Regresija potrjuje, da uporabnik A ne more z reverzijo spremeniti artikla, ki je zdaj na B.
- **Stocktake approval CAS:** potrjevanje je prej nastavljalo agregat po `id` brez lokacijske/količinske primerjave. Zdaj preveri, da artikel še pripada lokaciji popisa, rebalance lotov omeji na isto lokacijo in agregat nastavi z CAS na svežo količino + lokacijo; trk rollback-a celotno odobritev in vrne 409. Regresija premakne artikel po snapshotu in potrdi, da ostanejo zaloga, lot, ledger in status `SUBMITTED` nespremenjeni.
- **Verifikacija te iteracije:** fokus `audit-batch-allocate-cas`, `audit-waste-stock-cas`, `issue52-55-58-59-inventory-integrity`, `v242-zalozni-val` **64/0 (329 pričakovanj)**; `npm run typecheck` uspešen; ESLint za izvorne datoteke brez napak (testi so po konfiguraciji ignorirani); `git diff --check` čisto. Polni suite in končna preverjanja še niso ponovljeni po tej iteraciji.
- **Verifikacija nadaljevanja:** `tests/issue8-stock-transfers.test.ts` + `tests/v156-receive-stock-cas.test.ts` **71/0 (539 pričakovanj)**; zadnji polni tek PRED to iteracijo `SWEEP_DEBUG_ERRORS=1 bun test ./tests/ --timeout 30000` **6349/0**, **142058 pričakovanj**, 305 datotek, **0 `[sweep-error]`**. `npm run lint`, `npm run build`, secrets scan in schema-drift (142/142 modelov) so uspešni za predhodno iteracijo; sistematični audit se nadaljuje.
- **Lot-governance stale-state in lokacije:** `hold`, `release` in `recall` zdaj v transakciji izvajajo CAS `updateMany`, ki pripne status, količino, lokacijo, lot governance sled in lokacijo povezanega artikla; izgubljen CAS vrne 409, audit zapis pa se zapiše v isti transakciji kot sprememba. Za te poti se lokacija izpelje iz serije ali — pri legacy seriji brez `locationId` — iz artikla in preveri z `guardResource`; neskladje lokacije serije/artikla se zavrne. Enaka guard in lokacijska konsistentnost sta dodani v sledljivostni GET in PATCH datumov, PATCH pa ima tudi CAS.
- **Regresije lot-governance:** testi silijo stale prehode za vse tri akcije, premikajo artikel med preverjanjem obsega in CAS-om, preverjajo že neskladno lokacijo, legacy `locationId=null` za hold/release/recall/trace/PATCH ter prazne serije (EXHAUSTED ostane EXHAUSTED; ponovni hold ohrani QUARANTINE). Teardown zdaj izbriše tudi predponske legacy lot-fixture, ki nimajo lokacije.
- **Sveža verifikacija po tem koraku:** zaporedni fokus `issue15-lot-governance`, `audit-batch-allocate-cas`, `audit-waste-stock-cas`, `issue52-55-58-59-inventory-integrity`, `v242-zalozni-val` **96/0 (504 pričakovanj)**; ponovljen izoliran `issue15` z `SWEEP_DEBUG_ERRORS=1` je zelen brez `[sweep-error]`. `npm run typecheck`, `npm run lint` (samo znani Babel deoptimization note) in `git diff --check` so uspešni. Polni suite, build, secrets scan in schema-drift po tej iteraciji še niso ponovljeni; sistematični audit se nadaljuje.
- **LOT_ALERT tenant-scope vrzel:** dnevni cron je pri legacy seriji z `InventoryBatch.locationId=null` izpustil `locationId` iz `pushEvent` cilja, kar je pustilo obvestilo vsem managerjem/skladiščnikom; serija z neskladno lokacijo artikla je lahko dobila napačen cilj. Zdaj legacy serija podeduje lokacijo `InventoryItem`, neskladne ali povsem nevezane serije se fail-closed preskočijo, vsaka push skupina pa nosi preverjeni `locationId`. Test injicira dispatcher in dokazuje, da legacy lot lokacije A prispeva samo v združeni push za A.
- **Verifikacija LOT_ALERT popravka:** `SWEEP_DEBUG_ERRORS=1 bun test ./tests/issue15-lot-governance.test.ts --timeout 30000` **33/0 (184 pričakovanj)** brez `[sweep-error]`; `npm run typecheck`, `npm run lint` (znani Babel deoptimization note) in `git diff --check` uspešni. Polni suite/build/secrets/schema-drift se še niso ponovili; sistematični audit ostaja odprt.
- **LOW_STOCK scope + dispatch claim:** skupine so lokacijsko omejene; artikel ima prednostno svojo neprazno lokacijo, legacy artikel pa podeduje samo preverjeno lokacijo naročila; artikli brez veljavnega obsega se izpustijo. Stanje alarma se CAS-zahteva pred dispatchom, ohranja se inflow re-arm pravilo. Tako LOW_STOCK kot LOT_ALERT zdaj deterministično bootstrappata marker z atomskim `upsert` namesto konkurenčnega `create`.
- **Preverjanje po alert popravkih:** fokusna inventory/alert/scope/CAS regresijska zbirka **90/0 (452 pričakovanj)**; polni suite `SWEEP_DEBUG_ERRORS=1 bun test ./tests/ --timeout 30000` **6367/0 (142176 pričakovanj, 307 datotek)**. `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check`, secrets scan in schema-drift uspešni (142/142 modelov). Lint je izpisal le Babel deoptimization opombo; build uspešno, z znanimi Node SQLite experimental in Turbopack filesystem-tracing opozorili; secrets scan: brez najdb; schema seznam brez drifta. Sistematični audit ostaja odprt; spremembe niso commitane ali pushane.
- **Manual inventory PATCH race + lot-ledger vrzel:** ročni delta/setQty je prej spreminjal agregat po ločenem branju, zato so sočasni premiki lahko zapisali zastarel `previousQty`/ceno; lokacijski guard tudi ni bil vezan na sam zapis. Dodan `applyInventoryAdjustment` CAS nad natanko prebrano količino, minimumom, ceno, lokacijo in EAN; relativni delta ob trku preračuna sveže do 5 poskusov, absolutni setQty ostane LWW, vendar ledger zabeleži dejansko zamenjano stanje. Lokacijski premik se fail-closed zavrne. Ročni shrink zdaj FEFO zmanjša uporabne serije in v isti transakciji zapiše `StockBatchAllocation`; ročni priliv brez GRN je v `StockTransaction.note` izrecno brez-serijski. Dodani 6 skriptirani CAS regresij + endpoint testi za natančen decrement in rebalanco lota; §5 R4 dokumentiran kot race-hardened.
- **Verifikacija manual PATCH popravka:** fokus `audit-inventory-adjust-cas` + `issue52-55-58-59-inventory-integrity` **38/0 (193 pričakovanj)**; polni `SWEEP_DEBUG_ERRORS=1 bun test ./tests/ --timeout 30000` **6375/0 (142214 pričakovanj, 308 datotek)**. `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check`, secrets scan in schema-drift uspešni (142/142 modelov). Ostali so znani Babel deoptimization, SQLite experimental, Turbopack filesystem-tracing warningi in ujeti fixture/SQLite `information_schema` diagnostični izpisi; brez failing testov ali secrets najdb. Audit se nadaljuje.
- **README posodobitev:** opis stanja jasno loči zaključeno zunanjo revizijo od še aktivnega sistematičnega pregleda zalog/serij; povzetek zalog vključuje FEFO/lokacijske/CAS varovalke, ocena testov zaokrožena na 6.000+.
- **Stocktake/lot lock order:** potrditev popisa je lot CAS izvajala pred aggregate item CAS, medtem ko prodaja, odpad in ročni popravek zaklepajo najprej artikel in nato lot — na Postgresu je to dopuščalo deadlock pri sočasni inventuri in odjemu. Stocktake zdaj najprej CAS-zahteva točno količino/lokacijo artikla, šele nato izvaja FEFO rebalanco; ob katerikoli poznejši napaki se celotna transakcija še vedno rollback-a. Dodan strukturni regression test za vrstni red zaklepanja.
- **Zadnja lokalna verifikacija po lock-order popravku:** `audit-batch-allocate-cas` + `v242-zalozni-val` **32/0 (165 pričakovanj)**; polni suite **6376/0 (142216 pričakovanj, 308 datotek)**; typecheck, lint, build, secrets scan, schema-drift (142/142) in `git diff --check` uspešni. En vzporedni test+lint poskus je zaradi tekmovalnih virov dal 1 hook timeout in ubil ESLint; suite in lint sta bila nato vsak posebej ponovljena ter oba uspešna. Build ohranja znana SQLite/Turbopack opozorila.
- **PO prejem — lokacijska vrzel za legacy/globalni artikel:** `applyReceiveToStock` je neskladje zavrnil le, ko sta bila `InventoryItem.locationId` in ciljna lokacija oba nastavljena; lokacijski GRN je zato lahko prirastel globalni artikel (`locationId=null`), medtem ko je ustvaril lokalno serijo/GRN/AP. Helper zdaj zahteva natanko ujemajočo se, neničelno lokacijo. Neumeščen artikel vrne 400 in rollback-a celoten prevzem; dodana sta helper regresija in endpoint test za količino/ceno, serijo, StockTransaction, GoodsReceipt/vrstice, PO status/količine in AP brez stranskih učinkov.
- **Stocktake — variance cutoff race:** mreža StockTransaction se je brala pred item CAS; prodaja, ki se je zavezala v oknu pred CAS, je bila vidna v sveži agregatni količini, ne pa v neto gibanju, zato je lahko variansa napačno postala »nepojasnjena«. Potrditev zdaj v stabilnem ID vrstnem redu CAS-claim-a vse štete agregatne vrstice (tudi nespremenjene količine), šele nato enkrat prebere movement ledger in nato FEFO lot-e. Sočasen pisec se zato bodisi vključi v cutoff bodisi naleti na konflikt; item→ledger→lot red je regresijsko varovan.
- **Verifikacija po teh dveh popravkih:** fokus **77/0 (382 pričakovanj, 4 datoteke)**; polni suite **6378/0 (142234 pričakovanj, 308 datotek)**; `npm run typecheck`, `npm run lint`, `npm run build`, secrets scan, schema-drift **142/142** in `git diff --check` uspešni. Build ima le znani SQLite experimental/Turbopack filesystem-tracing opozorili. Sistemski audit ostaja odprt.

---

Task ID: v1.314.31-lang-toggle-w32

## Jezikovni preklop val 32: razdelki nastavitev settings.* (v1.314.31)

**Nadaljevanje strategije A** (valovi 1–31). Val 32 prevaja **vseh 8 staff ključev `settings.*`** v EN/DE/IT — dostopno ime hitre navigacije in naslove sedmih razdelkov nastavitev. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2865 → **2873/2873/2873**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 32 valovih je prevedenih **2598 staff ključev**, do polne paritete ostane **1511**. Naslednji načrtovani sklop: `set.*` (37 ključev; preverjeni fallback `set.company`).

**Testi in varovala:**
- izvorni set `settings.*`: **8/8** enak v SL/HR; EN/DE/IT dobijo isti set in ujemajoče placeholderje;
- natančne EN/DE/IT oznake nastavitev in dostopno ime hitre navigacije so preverjeni;
- fallback se premakne z `settings.secGeneral` na naslednji neprevedeni staff ključ **`set.company`**, ki varno pade na SL;
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.31` / `v1.314.31-lang-toggle-w32`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **166/0** (3532 pričakovanj); `bun test ./tests/ --timeout 30000` **6333/0** (301 datotek, 141895 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ciljni ESLint za slovarje EN/DE/IT in različico **0 napak**; polni `npm run lint` uspešen po izključitvi neizsledene mape `.shots/**` (Playwright pripomočki, ne aplikacijska koda); `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts:38` ter Nodeovo eksperimentalno opozorilo za SQLite. Slovarji EN/DE/IT **2873**, SL/HR **4384** nespremenjena; `settings.*` 8/8, natančne oznake in `set.company` fallback pokriti.

---

Task ID: v1.314.30-lang-toggle-w31

## Jezikovni preklop val 31: odpiralni čas in posebni dnevi oh.* (v1.314.30)

**Nadaljevanje strategije A** (valovi 1–30). Val 31 prevaja **vseh 40 staff ključev `oh.*`** v EN/DE/IT — dnevi tedna, tedenski odpiralni urnik, odmori, posebni dnevi in slovenski prazniki. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2825 → **2865/2865/2865**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 31 valovih je prevedenih **2590 staff ključev**, do polne paritete ostane **1519**. Naslednja predpona: `settings.*` (8 ključev; preverjeni fallback `settings.secGeneral`).

**Testi in varovala:**
- izvorni set `oh.*`: **40/40** enak v SL/HR in prej odsoten v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `oh.*` ključev je pokrita za vseh pet jezikov; poziv za praznike uporablja lokalizirano množinsko obliko `noun.praznikSL.*`;
- fallback se premakne z `oh.weekTitle` na preverjeni naslednji neprevedeni ključ **`settings.secGeneral`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.30` / `v1.314.30-lang-toggle-w31`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **164/0** (3447 pričakovanj); `bun test ./tests/ --timeout 30000` **6331/0** (301 datotek, 141810 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za slovarje EN/DE/IT in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts:38` ter Nodeovo eksperimentalno opozorilo za SQLite. Slovarji EN/DE/IT **2865**, SL/HR **4384** nespremenjena; `oh.*` 40/40, placeholderji/interpolacija ter `settings.secGeneral` fallback pokriti.

---

Task ID: v1.314.29-lang-toggle-w30

## Jezikovni preklop val 30: evidenca odpada waste.* (v1.314.29)

**Nadaljevanje strategije A** (valovi 1–29). Val 30 prevaja **vseh 45 staff ključev `waste.*`** v EN/DE/IT — razlogi za odpis, količine in zaloga, evidenca stroškov, razveljavitev vnosa ter povrnitev zaloge. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2780 → **2825/2825/2825**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 30 valovih je prevedenih **2550 staff ključev**, do polne paritete ostane **1559**. Naslednja predpona: `oh.*` (40 ključev; preverjeni fallback `oh.weekTitle`).

**Testi in varovala:**
- izvorni set `waste.*`: **45/45** enak v SL/HR in prej odsoten v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `waste.*` ključev je pokrita za vseh pet jezikov; števec zapisov uporablja lokalizirano množinsko obliko `noun.zapis.*`;
- fallback se premakne z `waste.title` na preverjeni naslednji neprevedeni ključ **`oh.weekTitle`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.29` / `v1.314.29-lang-toggle-w30`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **162/0** (3218 pričakovanj); `bun test ./tests/ --timeout 30000` **6329/0** (301 datotek, 141581 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za slovarje EN/DE/IT in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts`. Slovarji EN/DE/IT **2825**, SL/HR **4384** nespremenjena; `waste.*` 45/45, placeholderji/interpolacija in `oh.weekTitle` fallback pokriti.

---

Task ID: v1.314.28-lang-toggle-w29

## Jezikovni preklop val 29: napitninski bazen tips.* (v1.314.28)

**Nadaljevanje strategije A** (valovi 1–28). Val 29 prevaja **vseh 42 staff ključev `tips.*`** v EN/DE/IT — dnevni bazen napitnin, delitev po urah/točkah, izplačila ter nespremenljiva hash-veriga in revizijska sled. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2738 → **2780/2780/2780**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 29 valovih je prevedenih **2505 staff ključev**, do polne paritete ostane **1604**. Naslednja predpona: `waste.*` (45).

**Testi in varovala:**
- izvorni set `tips.*`: **42/42** enak v SL/HR in prej odsoten v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `tips.*` ključev je pokrita za vseh pet jezikov; `tips.pointsSum` vstavi lokalizirano množinsko obliko `noun.tocka.*`;
- fallback se premakne z `tips.title` na preverjeni naslednji neprevedeni ključ **`waste.title`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.28` / `v1.314.28-lang-toggle-w29`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **160/0** (2982 pričakovanj); `bun test ./tests/ --timeout 30000` **6327/0** (301 datotek, 141345 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za spremenjene i18n slovarje in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts`. Slovarji EN/DE/IT **2780**, SL/HR **4384** nespremenjena; `tips.*` 42/42, placeholderji/interpolacija in `waste.title` fallback pokriti.

---

Task ID: v1.314.27-lang-toggle-w28

## Jezikovni preklop val 28: računovodstvo in X/Z poročilo acct.* (v1.314.27)

**Nadaljevanje strategije A** (valovi 1–27). Val 28 prevaja **vseh 50 staff ključev `acct.*`** v EN/DE/IT — računovodski izvoz ter X/Z pregled prodaje, DDV, odprtih računov in rentabilnosti. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2688 → **2738/2738/2738**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 28 valovih je prevedenih **2463 staff ključev**, do polne paritete ostane **1646**. Naslednja predpona: `tips.*` (42).

**Testi in varovala:**
- izvorni set `acct.*`: **50/50** enak v SL/HR in prej odsoten v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `acct.*` ključev je pokrita za vseh pet jezikov, vključno s številko mize in številom dodatnih odprtih računov;
- fallback se premakne z `acct.title` na preverjeni naslednji neprevedeni ključ **`tips.title`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.27` / `v1.314.27-lang-toggle-w28`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **158/0** (2773 pričakovanj); `bun test ./tests/ --timeout 30000` **6325/0** (301 datotek, 141136 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za spremenjene i18n slovarje in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts`. Slovarji EN/DE/IT **2738**, SL/HR **4384** nespremenjena; `acct.*` 50/50, placeholderji/interpolacija in `tips.title` fallback pokriti.

---

Task ID: v1.314.26-lang-toggle-w27

## Jezikovni preklop val 27: blagajniški premiki cmv.* (v1.314.26)

**Nadaljevanje strategije A** (valovi 1–26). Val 27 prevaja **vseh 51 staff ključev `cmv.*`** v EN/DE/IT — denarne premike predala, slepi popis, razloge, razveljavitve in kompenzacijske zapise. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2637 → **2688/2688/2688**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 27 valovih je prevedenih **2413 staff ključev**, do polne paritete ostane **1696**. Naslednja predpona: `acct.*` (50).

**Testi in varovala:**
- izvorni set `cmv.*`: **51/51** enak v SL/HR in prej odsoten v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `cmv.*` ključev je pokrita za vseh pet jezikov; števec razveljavljenih premikov uporabi lokalizirani samostalnik `noun.razveljavitvenPremik.*`;
- fallback se premakne z `cmv.title` na preverjeni naslednji neprevedeni ključ **`acct.title`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.26` / `v1.314.26-lang-toggle-w27`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **156/0** (2549 pričakovanj); `bun test ./tests/ --timeout 30000` **6323/0** (301 datotek, 140912 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za spremenjene i18n slovarje in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts`. Slovarji EN/DE/IT **2688**, SL/HR **4384** nespremenjena; `cmv.*` 51/51, placeholderji/interpolacija in `acct.title` fallback pokriti.

---

Task ID: v1.314.25-lang-toggle-w26

## Jezikovni preklop val 26: popusti disc.* (v1.314.25)

**Nadaljevanje strategije A** (valovi 1–25). Val 26 prevaja **vseh 52 staff ključev `disc.*`** v EN/DE/IT — popuste, promocijske kode, Happy Hour, kategorije, omejitve uporabe in dneve. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2585 → **2637/2637/2637**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 26 valovih je prevedenih **2362 staff ključev**, do polne paritete ostane **1747**. Naslednja predpona: `cmv.*` (51).

**Testi in varovala:**
- izvorni set `disc.*`: **52/52** enak v SL/HR in preveden v EN/DE/IT; točni ključi in placeholderji se preverjajo;
- interpolacija vseh `disc.*` ključev je pokrita za vseh pet jezikov; `disc.uses` ostaja skupna predloga `{w} {n}/{m}`, samostalnik se lokalizira prek `noun.uporaba.*`;
- fallback se premakne z `disc.active` na preverjeni naslednji neprevedeni ključ **`cmv.title`** (v EN/DE/IT manjka in varno pade na SL);
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.25` / `v1.314.25-lang-toggle-w26`.

**Verifikacija:** fokusni i18n/audit/Task-ID testi **154/0** (2320 pričakovanj); `bun test ./tests/ --timeout 30000` **6321/0** (301 datotek, 140685 pričakovanj); `npm run typecheck` in `npm run build` uspešna; secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint za spremenjene i18n slovarje in različico **0 napak**; `git diff --check` OK. Build izpiše znano Turbopack opozorilo o dinamičnem filesystem tracing v `src/lib/prisma-adapter.ts`. Slovarji EN/DE/IT **2637**, SL/HR **4384** nespremenjena; `disc.*` 52/52, placeholderji/interpolacija in `cmv.title` fallback pokriti.

---

Task ID: v1.314.24-lang-toggle-w25

## Jezikovni preklop val 25: dostava dost.* (v1.314.24)

**Nadaljevanje strategije A** (valovi 1–24). Val 25 prevaja **vseh 53 staff ključev `dost.*`** — dostavna naročila, statuse, platforme Glovo/Wolt, voznike in dostavne cone. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. Nadaljuje se na isti veji in v PR #196.

**Števci:** EN/DE/IT 2532 → **2585/2585/2585**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 25 valovih je prevedenih **2310 staff ključev**, do polne paritete ostane **1799**. Naslednja skupina: `disc.*` (52).

**Testi in varovala:**
- izvorni set `dost.*`: **53/53** enak v SL/HR in prej odsoten v EN/DE/IT; placeholderji so paritetni;
- fallback se premakne z `dost.autoAccept.title` na preverjeni neprevedeni ključ **`disc.active`**;
- SHARED `dost.itemsCount` ostane nevtralna `{n} {w}` predloga; samostalnik se lokalizira prek `noun.artikel.*`;
- SHARED `dost.phonePlaceholder` ostane `+386 …` kot primer slovenske telefonske predpone, enako kot obstoječi CRM primeri;
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.24` / `v1.314.24-lang-toggle-w25`.

**Verifikacija:** `bun test ./tests/ --timeout 30000` **6319/0** (301 datotek, 140427 pričakovanj); fokusni i18n/audit testi **140/0** (1993 pričakovanj); `npm run typecheck` in `npm run build` uspešna (znano Turbopack opozorilo za dinamični filesystem tracing v `prisma-adapter.ts`); secrets scan OK; schema drift **142 modelov, brez drifta**; ESLint 0 napak v spremenjeni aplikacijski TS; `git diff --check` OK. Slovarji EN/DE/IT **2585**; SL/HR **4384** nespremenjena; `dost.*` 53/53 ter placeholderji, interpolacija, shared izjeme in `disc.active` fallback pokriti.

---

Task ID: v1.314.23-lang-toggle-w24

## Jezikovni preklop val 24: HACCP kontrolni načrti haccpPlan.* (v1.314.23)

**Nadaljevanje strategije A** (valovi 1–23). Val 24 prevaja **vseh 53 staff ključev `haccpPlan.*`** — nastavitve kontrolnih načrtov, meritve, pragove, urnike in verifikacijo. SL/HR ostaneta nespremenjena; `lbl.public.*` ostaja izven obsega. W23 ostaja v odprtem PR #196; val 24 nadaljuje na isti aktivni veji.

**Števci:** EN/DE/IT 2479 → **2532/2532/2532**; SL/HR nespremenjena (**4384/4384 pariteta**). Po 24 valovih je prevedenih **2257 staff ključev**, do polne paritete ostane **1852**. Naslednja skupina: `dost.*` (53), nato `disc.*` (52).

**Testi in varovala:**
- izvorni set `haccpPlan.*`: **53/53** enak v SL/HR in prej odsoten v EN/DE/IT; placeholderji so paritetni;
- fallback se premakne z `haccpPlan.title` na preverjeni neprevedeni ključ **`dost.autoAccept.title`**;
- SHARED `haccpPlan.stepsCount` je nevtralna `{n} {w}` predloga v vseh jezikih; samostalnik se pravilno lokalizira prek `noun.korak.*`;
- SHARED samo v EN: `haccpPlan.rangeMin` = `Minimum`, naraven tehnični izraz; DE/IT uporabljata prevedeni `Mindestwert`/`Minimo`;
- audit §8, aktivni testni pini, aplikacijska različica, Docker pin in Task ID so posodobljeni na `1.314.23` / `v1.314.23-lang-toggle-w24`.

**Verifikacija:** `bun test ./tests/ --timeout 30000` = **6317 pass / 0 fail** (301 datotek, 140135 expect); ciljna i18n testa = **124 pass / 0 fail** (1626 expect); `npm run typecheck` OK; `npm run build` OK (obstoječe Turbopack opozorilo o dinamičnem filesystem tracing v `prisma-adapter.ts`); `check-secrets` OK; `check-schema-drift.py` **142/142** brez drifta; ESLint za spremenjene TypeScript datoteke **0 napak** (111 opozoril, ker so testne datoteke ignorirane); `git diff --check` OK. Polni `npm run lint` za ta val ni bil ponovljen; W23 zabeleži znano omejitev `.shots/*.cjs`. Slovarji EN/DE/IT so **2532/2532/2532**, `haccpPlan.*` **53/53** v vsakem jeziku; SL/HR ostaneta **4384/4384**.

---

Task ID: v1.314.22-lang-toggle-w23

## Jezikovni preklopec val 23: zaposleni emp.* (v1.314.22)

**Nadaljevanje strategije A** (valovi 1–22; PR #195 je združen). Triindvajseti val prevaja **vseh 57 staff ključev `emp.*`** — upravljanje zaposlenih, bootstrap profil, lokacije, PIN-i in dovoljenja. `lbl.public.*` ostaja izven obsega; slovarja SL/HR nista spreminjana. Stanje produkcijske objave vala 22 ni potrjeno: zadnje znano preverjanje Vercel je vrnilo `build-rate-limit` za merge SHA `0e3de0b`.

**Števci:** EN/DE/IT 2422 → **2479/2479/2479**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po 23 valovih **2204 staff ključi** prevedeni; do polne paritete ostane **1905**. Naslednja skupina: `haccpPlan.*` (53), `dost.*` (53), `disc.*` (52)…

**Testi in varovala:**
- potrjen izvorni set `emp.*`: **57/57** enak v SL/HR in prej odsoten v EN/DE/IT; placeholderji so paritetni;
- fallback `emp.bootstrapActive` → **`haccpPlan.title`** (preverjeno, da ključ manjka v vseh treh ciljnih slovarjih; SL/HR ga vsebujeta);
- SHARED EN/DE/IT `emp.bootPinPlaceholder` (`PIN (4–8)`) in `emp.permsCount` (`{n} {w}`, samostalnik lokalizira `tN` prek `noun.*`);
- audit §8 števec **2422 → 2479**, +57 `emp.*` in nova predpona; `lbl.public.*` nespremenjen;
- posodobljena aplikacijska različica, Docker pin, vsi aktivni testi različic in Task ID `v1.314.22-lang-toggle-w23`.

**Verifikacija:** `bun test ./tests/ --timeout 30000` = **6315 pass / 0 fail** (301 datotek, 139959 expect); ciljna i18n testa = **122 pass / 0 fail** (1450 expect); `npm run typecheck` 0; `npm run build` OK (obstoječe opozorilo o dinamičnem filesystem tracing v `prisma-adapter.ts`); `check-secrets` OK; `check-schema-drift.py` **142/142**; ESLint za spremenjene i18n slovarje in različico 0. Polni `npm run lint` še vedno izpiše **39 napak v ignoriranih `.shots/*.cjs` datotekah** (`@typescript-eslint/no-require-imports`); te datoteke niso del sprememb. Slovarji EN/DE/IT so **2479/2479/2479**, `emp.*` **57/57** v vsakem jeziku, placeholderji usklajeni; SL/HR ostaneta **4384/4384**. `haccpPlan.title` preverjeno manjka v EN/DE/IT in se varno prevede prek SL fallbacka.

---

Task ID: v1.314.21-lang-toggle-w22

## Jezikovni preklopec val 22: etikete in roki uporabe lbl.* (v1.314.21)

**Nadaljevanje strategije A** (valovi 1–21 zlit s PR #174–#194; produkcija na `18dcc98` = val 21). Dvaindvajseti val pokriva **vseh 60 preostalih staff ključev `lbl.*`** — izdelava/tisk etiket za pripravljeno hrano, serije, potrjena pravila in roki uporabe, skenirni statusi ter razveljavitev.

**Števci:** EN/DE/IT 2362 → **2422/2422/2422**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po 22 valovih **2147 staff ključev** prevedenih; do polne paritete ostane **1962**. Naslednja največja skupina: **emp 57**, nato haccpPlan 53, dost 53, disc 52, cmv 51, acct 50…

**Testi:**
- fallback `lbl.title` → **`emp.bootstrapActive`** (lbl preveden; `emp.*` preverjen z `bun -e`: 57 še neprevedenih ključev);
- SHARED DE `lbl.print.item` = SL `Artikel` (EN `Item`, IT `Articolo`); IT deduje DE set;
- doc §8 števec **2362 → 2422** in +60 v `v1.314.21`;
- sweep `1.314.20` → **`1.314.21`** + Task ID `v1.314.21-lang-toggle-w22` + zgodovinski val21 zapisi ohranjeni;
- code review popravki: imena jezikovnih gumbov združijo vidno kodo z lokaliziranim imenom; strežniško izrisani `LanguageToggle` test pokrije `aria-label`/`aria-pressed`, EN/DE/IT pa prevode; aktivni W22 Task ID ostane pripet na vrh workloga, zgodovinski vrstni red pa se preverja nad celotnim worklogom in arhivom z varovalom prisotnosti.

**Verifikacija:** `bun test ./tests/ --timeout 30000` = **6313 pass / 0 fail** (301 datotek, 139773 expect); `npx tsc --noEmit` 0; ESLint 0; `next build` OK (obstoječe opozorilo o dinamičnem filesystem tracing v `prisma-adapter.ts`); `check-secrets` OK; `check-schema-drift` **142/142**. `LanguageToggle` SSR-test preverja dejanski markup in `aria-pressed`; EN/DE/IT dostopna imena so lokalizirana in vključujejo vidno jezikovno kodo. Jezikovni repro: EN `Sign in` → klik HR `Prijava` → klik DE `Anmelden`. `lbl.*` pariteta **60/60** za EN/DE/IT, slovarji **2422/2422/2422**, 0 manjkajočih, 0 neprevedenih razen dokumentiranega DE `Artikel`, 0 placeholder razlik; naslednji fallback `emp.bootstrapActive`.

---

## Jezikovni preklopec val 21: shema migracij mig.* (v1.314.20)

**Nadaljevanje strategije A** (valovi 1–20 zlit s PR #174–#193; produkcija na `ff93ef9` = val 20). Enaindvajseti val pokriva **vseh 60 preostalih `mig.*` ključev** — DDL shema, stanje/čakalna vrsta migracij ter opisi sprememb podatkovne sheme.

**Števci:** EN/DE/IT 2302 → **2362/2362/2362**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po enaindvajsetih valovih **2087 staff ključev** prevedenih; preostalih **2022 ključev do polne paritete**. Naslednja največja skupina: **lbl 60** (preostalih staff etiket), nato emp 57, haccpPlan 53…

**Testi:**
- fallback `mig.title` → **`lbl.title`** (mig preveden; `lbl` preverjen z `bun -e`: 60 še neprevedenih ključev);
- SHARED EN+DE `mig.appliedToast` (`{w}: {n}`; nevtralna predloga, `{w}` se lokalizira prek `noun.*`; IT deduje DE);
- doc §8 števec 2302 → **2362**;
- sweep `1.314.19` → **`1.314.20`** + Task ID `v1.314.20-lang-toggle-w21` + 3 zgodovinski popravki (val20 nazaj na 1.314.19).

**Verifikacija:** `bun test ./tests/ --timeout 30000` = **6309 pass / 0 fail** (301 datotek, 139564 expect); `npx tsc --noEmit` 0; ESLint 0; `next build` OK; `check-secrets` OK; `check-schema-drift` **142/142**; jezikovni repro EN/DE/IT → `Sign in`/`Prijava`/`Anmelden`; mig pariteta **60/60** za vsak jezik, slovarji **2362/2362/2362**, 0 manjkajočih, 0 neprevedenih razen dokumentirane nevtralne predloge, 0 placeholder razlik.

**MERGE (v1.314.20, val 21):** PR **#194** zlit v `main` — merge commit **`18dcc98`** (2026-12-01 10:11:55Z). CI PR `46621966731` SUCCESS; main CI `46624154121` SUCCESS (+ `46624154088` SUCCESS; schema-drift opozorilo `stroski-kategorije` je znano, brez nepričakovanih odstopanj).
**🎉 VERCEL PRODUKCIJA = `18dcc98` (#194, val 21):** production deployment **`dpl_2tGF8udUg4YbHafRC4AQZzRV6wfA`**, state READY, `readySubstate: PROMOTED`; **vseh 21 valov (#174–#194) je v produkciji** — EN/DE/IT 2362 ključev.

---

## Jezikovni preklopec val 20: e-računi B2B ei.* (v1.314.19)

**Nadaljevanje strategije A** (valovi 1–19 zlit s PR #174–#192; produkcija na `43e386e` = val 19). Dvajseti val pokriva **vseh 63 preostalih `ei.*` ključev** — e-računi B2B: izdaja/pošiljanje (eSLOG 2.0 SI / UBL 2.1 HR), statusi izmenjave, webhook, filtri, napake, KPD oznaka (HR).

**Števci:** EN/DE/IT 2239 → **2302/2302/2302**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po dvajsetih valovih **2027 staff ključev** prevedenih; preostalih ~2250 (mig 60, lbl 60, emp 57, haccpPlan 53…) še vedno fallbacka na SL.

**Testi:**
- fallback `ei.card` → **`mig.title`** (ei preveden; ključ preverjen z `bun -e` PRED zamenjavo — `mig.schema.desc` NE obstaja, uporabljen obstoječ `mig.title`);
- SHARED EN+DE `ei.filter.status`/`ei.detail.status` ("Status" ×2; IT "Stato");
- doc §8 EN števec 2239 → **2302**;
- sweep `1.314.18` → **`1.314.19`** + Task ID `v1.314.19-lang-toggle-w20` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val19 nazaj na 1.314.18).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.19, val 20):** PR **#193** zlit v `main` — merge commit **`ff93ef9`** (2026-12-01 09:53:17Z). CI prilagoditve `46618872581` SUCCESS; glavni main CI `46621024839` SUCCESS (+ `46621024803` SUCCESS).
**🎉 VERCEL PRODUKCIJA = `ff93ef9` (#193, val 20):** webhook je sam sprožil deploy 4 s po mergeu (09:53:21Z) — production deployment **`dpl_88fzydhQVWAiDiebqj6NosQmt3Sr`**, state READY, `readySubstate: PROMOTED`. **Vseh 20 valov (#174–#193) je v produkciji** — jezikovni preklopec deluje v EN/DE/IT za vseh 2302 ključev. Prejšnja `43e386e` (#192) zamenjana; kvota NI bila porabljena.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 20 valov zlitih in v produkciji (#174–#193); EN/DE/IT **2302/2302/2302** (skupaj 2027 prevedenih); preostali valovi: **mig 60**, lbl 60, emp 57, haccpPlan 53… (merilo: največje skupine).

---

## Jezikovni preklopec val 19: ročna hiša hh.* (v1.314.18)

**Nadaljevanje strategije A** (valovi 1–18 zlit s PR #174–#191; produkcija na `8ae92d2` = val 18). Devetnajsti val pokriva **vseh 63 preostalih `hh.*` ključev** — ročna hiša: natakarjev tok (naročilo → kuhinja → plačilo → plačilna povezava/QR), filtri miz (proste/zasedene/za pospravit), opozorila o neposlanih postavkah, napitnine.

**Števci:** EN/DE/IT 2176 → **2239/2239/2239**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po devetnajstih valovih **1964 staff ključev** prevedenih; preostalih ~2300 (ei 63, mig 60, lbl 60, emp 57…) še vedno fallbacka na SL.

**Testi:**
- fallback `hh.title` → **`ei.card`** (hh preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED EN+DE `hh.title`/`hh.unfired`/`hh.orderBarReady`/`hh.eor` ("Handheld"/"{n} {w}"/"EOR: {code}");
- doc §8 EN števec 2176 → **2239**;
- sweep `1.314.17` → **`1.314.18`** + Task ID `v1.314.18-lang-toggle-w19` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val18 nazaj na 1.314.17).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.18, val 19):** PR **#192** zlit v `main` — merge commit **`43e386e`** (2026-12-01 09:24:51Z). CI prilagoditve `46614660782` SUCCESS; glavni main CI `46616203005` SUCCESS (+ `46616203345` SUCCESS).
**🎉 VERCEL PRODUKCIJA = `43e386e` (#192, val 19):** webhook je sam sprožil deploy 3 s po mergeu (09:24:54Z) — production deployment **`dpl_5XboHc17APUo7JfvNwMs5prHPPzh`**, state READY, `readySubstate: PROMOTED`. **Vseh 19 valov (#174–#192) je v produkciji** — jezikovni preklopec deluje v EN/DE/IT za vseh 2239 ključev. Prejšnja `8ae92d2` (#191) zamenjana; kvota NI bila porabljena.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 19 valov zlitih in v produkciji (#174–#192); EN/DE/IT **2239/2239/2239** (skupaj 1964 prevedenih); preostali valovi: **ei 63**, mig 60, lbl 60, emp 57, haccpPlan 53… (merilo: največje skupine).

---

## Jezikovni preklopec val 18: delovni čas tc.* (v1.314.17)

**Nadaljevanje strategije A** (valovi 1–17 zlit s PR #174–#190; produkcija na `a1f7ad1` = val 17). Osemnajsti val pokriva **vseh 65 preostalih `tc.*` ključev** — delovni čas: prijava/odjava izmene, odmori, ročni vnosi, potrditve ekipe, tipi odsotnosti (navadno/nadure/bolniška/dopust/praznik).

**Števci:** EN/DE/IT 2111 → **2176/2176/2176**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po osemnajstih valovih **1901 staff ključev** prevedenih; preostalih ~2400 (hh 63…) še vedno fallbacka na SL.

**Testi:**
- fallback `tc.typeRegular` → **`hh.title`** (tc preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED EN+DE `tc.okClockOutPay` (" ({pay})");
- doc §8 EN števec 2111 → **2176**;
- sweep `1.314.16` → **`1.314.17`** + Task ID `v1.314.17-lang-toggle-w18` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val17 nazaj na 1.314.16).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.17, val 18):** PR **#191** zlit v `main` — merge commit **`8ae92d2`** (2026-12-01 08:58:08Z). CI prilagoditve `46610151998` SUCCESS; glavni main CI `46611867510` SUCCESS (+ `46611867584` SUCCESS).
**🎉 VERCEL PRODUKCIJA = `8ae92d2` (#191, val 18):** webhook je sam sprožil deploy 3 s po mergeu (08:58:11Z) — production deployment **`dpl_De9gw5d1jndRS2bQeA52N3dA4PiY`**, state READY, `readySubstate: PROMOTED`. **Vseh 18 valov (#174–#191) je v produkciji** — jezikovni preklopec deluje v EN/DE/IT za vseh 2176 ključev. Prejšnja `a1f7ad1` (#190) zamenjana; kvota NI bila porabljena.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 18 valov zlitih in v produkciji (#174–#191); EN/DE/IT **2176/2176/2176** (skupaj 1901 prevedenih); preostali valovi: **hh 63** in manjše skupine (merilo: največje skupine).

---

## Jezikovni preklopec val 17: klic vodje callv.* (v1.314.16)

**Nadaljevanje strategije A** (valovi 1–16 zlit s PR #174–#189). Sedemnajsti val pokriva **vseh 67 preostalih `callv.*` ključev** — klic vodje: zahteve osebja, prevzem/razrešitev, eskalacije, push dostava, nastavitve, statistika.

**Števci:** EN/DE/IT 2044 → **2111/2111/2111**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po sedemnajstih valovih **1836 staff ključev** prevedenih; preostalih ~2450 (tc 65, hh 63…) še vedno fallbacka na SL.

**Testi:**
- fallback `callv.new` → **`tc.typeRegular`** (callv preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED EN +`callv.card.age`; DE +`callv.card.age` (IT deduje DE; DE `{n} Min.` različen od SL `{n} min`, EN/IT enaka);
- doc §8 EN števec 2044 → **2111**;
- sweep `1.314.15` → **`1.314.16`** + Task ID `v1.314.16-lang-toggle-w17` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val16 nazaj na 1.314.15).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.16, val 17):** PR **#190** zlit v `main` — merge commit **`a1f7ad1`** (2026-12-01 08:30:51Z). CI prilagoditve `46551370464` SUCCESS; glavni main CI `46607639452` SUCCESS (+ `46607639485` SUCCESS).
**🎉 VERCEL PRODUKCIJA = `a1f7ad1` (#190, val 17):** webhook je sam sprožil deploy 4 s po mergeu (08:30:55Z) — production deployment **`dpl_bavqDNKZ5c8qbBPEs4dojTyZooQq`**, state READY, `readySubstate: PROMOTED`. **Vseh 17 valov (#174–#190) je v produkciji** — jezikovni preklopec deluje v EN/DE/IT za vseh 2111 ključev. Prejšnja `fd516e3` (#187) zamenjana; kvota NI bila porabljena (webhook je zadel sam).
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 17 valov zlitih in v produkciji (#174–#190); EN/DE/IT **2111/2111/2111** (skupaj 1836 prevedenih); preostali valovi: **tc 65**, hh 63… (merilo: največje skupine).

---

## Jezikovni preklopec val 16: inventura/zaloga inv.* (v1.314.15)

**Nadaljevanje strategije A** (valovi 1–15 zlit s PR #174–#188). Šestnajsti val pokriva **vseh 71 preostalih `inv.*` ključev** — inventura/zaloga: artikli/sestavine/recepture, dobavitelji, EAN, samodejni 86 ob izpraznitvi, prilagoditve zaloge, filtri.

**Števci:** EN/DE/IT 1973 → **2044/2044/2044**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po šestnajstih valovih **1769 staff ključev** prevedenih; preostalih ~2500 (callv 67, tc 65, hh 63…) še vedno fallbacka na SL.

**Testi:**
- fallback `inv.itemCount` → **`callv.new`** (inv preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED EN +`inv.minShort`/`inv.editEan`; DE +`inv.phone`/`inv.editEan`/`inv.minShort` (IT deduje DE);
- doc §8 EN števec 1973 → **2044**;
- sweep `1.314.14` → **`1.314.15`** + Task ID `v1.314.15-lang-toggle-w16` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val15 nazaj na 1.314.14).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.15, val 16):** PR **#189** zlit v `main` — merge commit **`80a1e41`** (2026-12-01 00:52:04Z). CI prilagoditve `46546247340` SUCCESS; glavni main CI `46548716458` SUCCESS (+ `46548716438` SUCCESS).
**Vercel stanje po mergeu:** produkcija **`fd516e3`** (#187, val 14) — webhook za #188/#189 še ni prišel (2× čakanje + `list_deployments`); `create_deployment` ob 00:20Z → **402 še porabljen** (reset okoli 23:50Z 1.12., 24 h od zadnjega uspešnega). **NE ponavljati danes**; webhook lahko pride sam (kot za #187). 14 valov v produkciji; valovi 15–16 na `main`, čakajo deploy.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 16 valov zlitih (#174–#189), 14 v produkciji; EN/DE/IT **2044/2044/2044** (skupaj 1769 prevedenih); preostali valovi: **callv 67**, tc 65, hh 63… (merilo: največje skupine).

---

## Jezikovni preklopec val 15: HACCP kontrole haccp.* (v1.314.14)

**Nadaljevanje strategije A** (valovi 1–14 zlit s PR #174–#187; produkcija na `fd516e3` = val 14). Petnajsti val pokriva **vseh 72 preostalih `haccp.*` ključev** — HACCP kontrole: termini/načrt, meritve (temperatura/čiščenje/hlajenje/prevzem/usposabljanje), korektivni ukrepi, verifikacija odstopanj, revizijska zgodovina.

**Števci:** EN/DE/IT 1901 → **1973/1973/1973**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po petnajstih valovih **1698 staff ključev** prevedenih; preostalih ~2600 (inv 71, callv 67, tc 65, hh 63…) še vedno fallbacka na SL.

**Testi:**
- fallback `haccp.type.TEMPERATURE` → **`inv.itemCount`** (haccp preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED IT set +`haccp.type.TEMPERATURE` (IT == SL „Temperatura"; EN „Temperature", DE „Temperatur");
- doc §8 EN števec 1901 → **1973**;
- sweep `1.314.13` → **`1.314.14`** + Task ID `v1.314.14-lang-toggle-w15` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val14 nazaj na 1.314.13).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.14, val 15):** PR **#188** zlit v `main` — merge commit **`dc32dfb`** (2026-12-01 00:18:23Z). CI prilagoditve `46542621996` SUCCESS; glavni main CI `46544102367` SUCCESS (+ `46544102231` SUCCESS).
**Vercel stanje po mergeu:** produkcija **`fd516e3`** (#187, val 14) — webhook za #188 še ni prišel (čakanje 60 s + ponovni `list_deployments`); `create_deployment` poskušen ob 00:20Z 1.12. → **402 `api-deployments-free-per-day` še vedno porabljen** (reset ni ob polnoči UTC) → **NE ponavljati danes**; webhook lahko pride sam (kot za #187). 14 valov je v produkciji; val 15 pride, ko webhook sprosti deploy.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 15 valov zlitih (#174–#188), 14 v produkciji; EN/DE/IT **1973/1973/1973** (skupaj 1698 prevedenih); preostali valovi: **inv 71**, callv 67, tc 65, hh 63… (merilo: največje skupine).

---

## Jezikovni preklopec val 14: darilne kartice gc.* (v1.314.13)

**Nadaljevanje strategije A** (valovi 1–13 zlit s PR #174–#186). Štirinajsti val pokriva **vseh 73 preostalih `gc.*` ključev** — darilne kartice: izdaja/polnjenje/unovčenje, saldo/ledger, deaktivacija/reactivacija, statistika, iskanje.

**Števci:** EN/DE/IT 1828 → **1901/1901/1901**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po štirinajstih valovih **1626 staff ključev** prevedenih; preostalih ~2700 (haccp 72, inv 71, callv 67, tc 65, hh 63…) še vedno fallbacka na SL.

**Testi:**
- fallback `gc.stActive` → **`haccp.type.TEMPERATURE`** (gc preveden; ključ preverjen z `bun -e` PRED zamenjavo);
- SHARED DE set +`gc.thSaldo` (DE/IT == SL „Saldo"; IT deduje DE set);
- doc §8 EN števec 1828 → **1901**;
- sweep `1.314.12` → **`1.314.13`** + Task ID `v1.314.13-lang-toggle-w14` (63 worklog testov + APP_VERSION) + 3 zgodovinski popravki (val13 nazaj na 1.314.12).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.13, val 14):** PR **#187** zlit v `main` — merge commit **`fd516e3`** (2026-11-30 23:50:22Z). CI prilagoditve `46539135311` SUCCESS; glavni main CI `46540128304` SUCCESS (+ `46540128259` SUCCESS).
**🎉 VERCEL PRODUKCIJA SPROŠČENA:** webhook je končno prišel (2026-11-30 23:50:26Z, takoj po mergeu #187) — production deployment **`dpl_HFm7SK2E6Cni7vvnPro5XTdnp896`** na commit **`fd516e3`** (#187, val 14), state READY, `readySubstate: PROMOTED`. **Vsih 14 valov (#174–#187) je zdaj v produkciji** — jezikovni preklopec deluje na celotnem dashboardu v EN/DE/IT za vseh 1901 ključev. Prejšnja produkcija `e15898f` (#178, val 5) je bila zamenjana; kvota `create_deployment` NI bila porabljena (webhook je zadel sam).
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Sign in"/"Prijava"/"Anmelden".
**Napredek:** 14 valov zlitih in v produkciji (#174–#187); EN/DE/IT **1901/1901/1901** (skupaj 1626 prevedenih); preostali valovi: **haccp 72**, inv 71, callv 67, tc 65, hh 63… (merilo: največje skupine).

---

## Jezikovni preklopec val 13: serije/rok uporabe bat.* (v1.314.12)

**Nadaljevanje strategije A** (valovi 1–12 zlit s PR #174–#185). Trinajsti val pokriva **vseh 76 preostalih `bat.*` ključev** — serije/rok uporabe: FEFO, karantena/odpoklic/sprostitev, sledljivost do prodanih jedi, opozorilni/odstranitveni datumi, filtri, sledenje.

**Števci:** EN/DE/IT 1752 → **1828/1828/1828**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po trinajstih valovih **1553 staff ključev** prevedenih; preostalih ~2800 (gc 73, haccp 72, inv 71, callv 67…) še vedno fallbacka na SL.

**Testi:**
- fallback `bat.title` → **`gc.stActive`** (bat preveden; `gc.title` NE obstaja — preverjeno z `bun -e` PRED zamenjavo, uporabljen obstoječ ključ);
- SHARED DE set +`bat.colItem`/`bat.tr.date`/`bat.tr.doc` (Artikel/Datum/Dokument);
- doc §8 EN števec 1752 → **1828**;
- sweep `1.314.11` → **`1.314.12`** + Task ID `v1.314.12-lang-toggle-w13` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.12, val 13):** PR **#186** zlit v `main` — merge commit **`65a3a58`** (2026-11-30 23:28:06Z). CI prilagoditve `46535637991` SUCCESS; glavni main CI `46536877837` SUCCESS (+ `46536878094` SUCCESS).
**Časovni popravki v tem valu (prehod UTC/Ljubljana meje 2026-12-01):** `furs-post.test.ts` — pričakovana številka računa prek `localYearMonth(new Date(), 'Europe/Ljubljana')` (API uporablja lokalni koledar lokacije, default `Europe/Ljubljana`); `issue22-payroll.test.ts` B3 — „prihodnost" primer dinamičen (`now+5d` / `now−10d`) namesto hardkodiranega `2026-12-01` (ob prehodu meje je padel v 201). Oba sta bila časovno odvisna in sta se prvič razkrila ob polnoči lokalno.
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Lots / expiry"/"Chargen / Verfallsdatum"/"Lotti / scadenza".
**Vercel stanje po mergeu:** produkcija **še `e15898f`** (#178, val 5) — webhook za #179–#186 še ni prišel; kvota `api-deployments-free-per-day` (402) še porabljena danes (2026-11-30) → **NE `create_deployment` danes**; jutri (2026-12-01) se kvota sprosti. Pospushna worklog na veji.
**Napredek:** 13 valov zlitih (#174–#186); EN/DE/IT **1828/1828/1828** (skupaj 1553 prevedenih); preostali valovi: **gc 73**, haccp 72, inv 71, callv 67, tc 65, hh 63… (merilo: največje skupine). Produktivni preklop na Vercel potem, ko bo webhook sproščen (ali jutri ročno `create_deployment`).

---

## Jezikovni preklopec val 12: food-cost varianca fc.* (v1.314.11)

**Nadaljevanje strategije A** (valovi 1–11 zlit s PR #174–#184). Dvanajsti val pokriva **vseh 77 preostalih `fc.*` ključev** — food-cost varianca: dejansko proti teoretični porabi, razčlenitev (prilagoditev/priprava/vračilo/primanjkljaj/odpis/nepojasnjeno), KPI (dejanski/teoretični %), opozorila o nepopolnih podatkih, izvorni dokumenti.

**Števci:** EN/DE/IT 1675 → **1752/1752/1752**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po dvanajstih valovih **1477 staff ključev** prevedenih; preostalih ~2900 (bat 76, gc 73, haccp 72, inv 71, callv 67…) še vedno fallbacka na SL.

**Testi:**
- fallback `fc.title` → **`bat.title`** (fc preveden);
- SHARED/DE/IT seti +`fc.csv` (CSV), DE +`fc.th.item` (Artikel);
- doc §8 EN števec 1675 → **1752**;
- sweep `1.314.10` → **`1.314.11`** + Task ID `v1.314.11-lang-toggle-w12` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` + tsc + eslint + build + secrets + drift + audit-doc-truth.

**MERGE (v1.314.11, val 12):** PR **#185** zlit v `main` — merge commit **`d8546d5`** (2026-11-30 22:52:05Z, squash-združen z nazivom val 12). CI prilagoditve `46530966832` SUCCESS; glavni main CI `46531283143` SUCCESS (+ `46531283296` SUCCESS).
**Verifikacija na veji (pred merge):** `bun test` **6309/0** (301 datoteka), tsc 0, eslint 0, next build OK, `check-secrets` OK, `check-schema-drift` 142/142 OK, repro EN/DE/IT → "Food-cost variance"/"Food-Cost-Varianz"/"Varianza food cost".
**Vercel stanje po mergeu:** produkcija **še `e15898f`** (#178, val 5) — webhook za #179–#185 še ni prišel; dnevna kvota `api-deployments-free-per-day` (402) še porabljena → **NE `create_deployment` danes**; webhook lahko sprosti sam. Pospushna worklog na veji.
**Napredek:** 12 valov zlitih (#174–#185); EN/DE/IT **1752/1752/1752** (skupaj 1477 prevedenih); preostali valovi: **bat 76**, gc 73, haccp 72, inv 71, callv 67, tc 65, hh 63… (merilo: največje skupine). Produktivni preklop na Vercel potem, ko bo webhook sproščen.

---

## Jezikovni preklopec val 11: strošek dela in kritje lcov.* (v1.314.10)

**Nadaljevanje strategije A** (valovi 1–10 zlit s PR #174–#183). Enajsti val pokriva **vseh 93 preostalih `lcov.*` ključev** — strošek dela in pokritost izmen: KPI (Labor %, SPH, strošek/naročilo), ure/dnevi, kakovost podatkov (dq.*), napoved prodaje brez AI, opozorila.

**Števci:** EN/DE/IT 1582 → **1675/1675/1675**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po enajstih valovih **1400 staff ključev** prevedenih; preostalih ~2980 (fc 77, bat 76, gc 73, haccp 72, inv 71…) še vedno fallbacka na SL.

**Testi:**
- fallback `lcov.title` → **`fc.title`** (lcov preveden);
- SHARED/DE/IT seti +lcov (izposojenke CSV/Labor %/SPH, razponi ur), DE +`lcov.colDate`/`lcov.fcDate`, IT +`lcov.footCurrencies`;
- doc §8 EN števec 1582 → **1675**;
- sweep `1.314.9` → **`1.314.10`** + Task ID `v1.314.10-lang-toggle-w11` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.10, val 11):** PR **#184** zlit → merge commit **`3a3fafd`** (2026-11-30T22:37:03Z) → main CI **`46528867667` SUCCESS**.

**Vercel (webhook zamuda — NADALJEVANJE):** production = še `e15898f` (#178, val 5) — webhook NI prišel za #179–#184; ročni deploy onemogočen (kvota 402, ne ponavljati danes). **Vali 6–11 so v mainu (CI zelen), v produkciji ko webhook pride.**

---

## Jezikovni preklopec val 10: medlokacijski prenosi trf.* (v1.314.9)

**Nadaljevanje strategije A** (valovi 1–9 zlit s PR #174–#182). Deseti val pokriva **vseh 96 preostalih `trf.*` ključev** — medlokacijski prenosi: osnutek → odpremnica → prevzem (tri koraki), serije (batch) z blokiranjem, varianca (manjkajoče/poškodovano), statusi, validacije vrstic.

**Števci:** EN/DE/IT 1486 → **1582/1582/1582**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po desetih valovih **1307 staff ključev** prevedenih; preostalih ~3070 (lcov 93, fc 77, bat 76, gc 73…) še vedno fallbacka na SL.

**Testi:**
- fallback `trf.title` → **`lcov.title`** (trf preveden);
- SHARED/DE/IT seti +`trf.status` (Status) + `trf.fromTo` (format);
- doc §8 EN števec 1486 → **1582**;
- sweep `1.314.8` → **`1.314.9`** + Task ID `v1.314.9-lang-toggle-w10` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.9, val 10):** PR **#183** zlit → merge commit **`95837f5`** (2026-11-30T22:15:30Z) → main CI **`46525243841` SUCCESS**.

**Vercel (webhook zamuda — NADALJEVANJE):** production = še `e15898f` (#178, val 5) — webhook NI prišel za #179–#183; ročni deploy onemogočen (kvota 402, ne ponavljati danes). **Vali 6–10 so v mainu (CI zelen), v produkciji ko webhook pride.**

---

## Jezikovni preklopec val 9: rezervacije resv.* (v1.314.8)

**Nadaljevanje strategije A** (valovi 1–8 zlit s PR #174–#181). Deveti val pokriva **vseh 108 preostalih `resv.*` ključev** — rezervacije: samodejno dodeljevanje miz (kombinacije miz), ritem prihodov (pacing), opomniki 24 h (množinski potrditveni dialog), statusi (potrjena/prišel/no-show), javni widget (rotacija povezave, namestitev), viri.

**Števci:** EN/DE/IT 1378 → **1486/1486/1486**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po devetih valovih **1211 staff ključev** prevedenih; preostalih ~3170 (trf 96, lcov 93, fc 77, bat 76…) še vedno fallbacka na SL.

**Testi:**
- fallback `resv.upcoming` → **`trf.title`** (resv preveden);
- SHARED/DE/IT seti +`resv.sourcePhone` (DE == SL "Telefon");
- doc §8 EN števec 1378 → **1486**;
- sweep `1.314.7` → **`1.314.8`** + Task ID `v1.314.8-lang-toggle-w9` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.8, val 9):** PR **#182** zlit → merge commit **`16d34a7`** (2026-11-30T21:53:47Z) → main CI **`46521491398` SUCCESS**.

**Vercel (webhook zamuda — NADALJEVANJE):** production = še `e15898f` (#178, val 5) — webhook NI prišel za #179–#182; ročni deploy onemogočen (kvota 402, ne ponavljati danes). **Vali 6–9 so v mainu (CI zelen), v produkciji ko webhook pride.**

---

## Jezikovni preklopec val 8: gostje in CRM crm.* (v1.314.7)

**Nadaljevanje strategije A** (valovi 1–7 zlit s PR #174–#180). Osmeri val pokriva **vseh 115 preostalih `crm.*` ključev** — gostje in CRM: soglasja GDPR z dokazom izrecnega dejanja, segmenti (pogosti/novi/neaktivni/VIP/zvestoba), kampanje (odobritev/načrtovanje/testna pošiljka), duplikat profilov z združevanjem (MAX agregati), meritve pošiljk, kanali SMS/WhatsApp, statusi.

**Števci:** EN/DE/IT 1263 → **1378/1378/1378**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po osmih valovih **1103 staff ključev** prevedenih; preostalih ~3280 (resv 108, trf 96, lcov 93, fc 77…) še vedno fallbacka na SL.

**Testi:**
- fallback `crm.reload` → **`resv.upcoming`** (crm preveden; `crm.title`/`resv.title` ne obstajata — uporabljen obstoječ ključ);
- SHARED/DE/IT seti +crm (formati `{n} {w}`/`{w}: {n}`, znamke SMS/WhatsApp, `Segment`/`Kanal`);
- doc §8 EN števec 1263 → **1378**;
- sweep `1.314.6` → **`1.314.7`** + Task ID `v1.314.7-lang-toggle-w8` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.7, val 8):** PR **#181** zlit → merge commit **`f869c31`** (2026-11-30T21:38:54Z) → main CI **`46518943450` SUCCESS**.

**Vercel (webhook zamuda — NADALJEVANJE):** production = še `e15898f` (#178, val 5) — webhook NI prišel za #179/#180/#181; ročni deploy onemogočen (kvota 402, ne ponavljati danes). **Vali 6–8 so v mainu (CI zelen), v produkciji ko webhook pride.**

---

## Jezikovni preklopec val 7: obračun plač payr.* (v1.314.6)

**Nadaljevanje strategije A** (valovi 1–6 zlit s PR #174–#179). Sedmi val pokriva **vseh 129 preostalih `payr.*` ključev** — obračun plač: obdobja (ustvari/zaključi/ponovno odpri), vnos ure z ID-ji, podatkovne izjeme (7 vrst), plačne postavke po delovnih mestih, noge doplačil (noč/nedelja/praznik/nadure), napitnine, izvozi CSV/JSON.

**Števci:** EN/DE/IT 1134 → **1263/1263/1263**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po sedmih valovih **988 staff ključev** prevedenih; preostalih ~3390 (crm 115, resv 108, trf 96, lcov 93…) še vedno fallbacka na SL.

**Testi:**
- fallback `payr.desc` → **`crm.reload`** (payr preveden; `crm.desc` ne obstaja — uporabljen obstoječ ključ);
- SHARED/DE/IT seti +`payr.status`/`payr.hash`/`payr.format` (izposojenke), DE +`payr.day` (Datum), IT +`payr.byType` (Tipi);
- doc §8 EN števec 1134 → **1263**;
- sweep `1.314.5` → **`1.314.6`** + Task ID `v1.314.6-lang-toggle-w7` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.6, val 7):** PR **#180** zlit → merge commit **`9dca38c`** (2026-11-30T21:19:56Z) → main CI **`46515609647` SUCCESS**.

**Vercel (webhook zamuda — NADALJEVANJE):** production = še `e15898f` (#178, val 5) — webhook NI prišel za #179/#180; ročni deploy onemogočen (kvota 402, ne ponavljati danes). Val 6 in 7 sta v mainu (CI zelena), v produkciji ko webhook pride.

---

## Jezikovni preklopec val 6: nabavni tok proc.* (v1.314.5)

**Nadaljevanje strategije A** (valovi 1–5 zlit s PR #174–#178). Šesti val pokriva **vseh 130 preostalih `proc.*` ključev** — celoten nabavni tok: dobavitelji (kontakt/IBAN/pogoji), naročila (osnutek → oddaja → odobritev → preklic), vrstice z validacijami, prevzemi z OCR dobavnic (sken EAN), statusi, zgodovina nabavnih cen, sporočila.

**Števci:** EN/DE/IT 1004 → **1134/1134/1134**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po šestih valovih **859 staff ključev** prevedenih; preostalih ~3520 (payr 129, crm 115, resv 108, trf 96…) še vedno fallbacka na SL.

**Testi:**
- fallback veriga premaknjena z `proc.desc` — **proc preveden** → naslednji val (payr/crm/resv) potrebuje nov nepreveden fallback ključ (npr. `payr.*`);
- SHARED/DE/IT seti +`proc.linesCount`/`proc.receiptMany`/`proc.iban` (formati/izposojenke), DE +`proc.contact`/`proc.article` (Kontakt/Artikel = SL);
- doc §8 EN števec 1004 → **1134**;
- sweep `1.314.4` → **`1.314.5`** + Task ID `v1.314.5-lang-toggle-w6` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.5, val 6):** PR **#179** zlit → merge commit **`8119554`** (2026-11-30T20:57:06Z) → main CI **`46511523360` SUCCESS**.

**Vercel (webhook zamuda):** production = še `e15898f` (#178, val 5) ~5 min po mergeu; ročni deploy onemogočen (kvota `api-deployments-free-per-day`, 402 — ne ponavljati danes). Val 6 pride v produkcijo, ko webhook končno pride.

---

## Jezikovni preklopec val 5: množinske oblike noun.* (v1.314.4)

**Nadaljevanje strategije A** (valovi 1–4 zlit s PR #174–#177). Peti val pokriva **vseh 148 preostalih `noun.*` ključev** — 37 besed × 4 množinske oblike (`.1/.2/.34/.n`) za `tN`/`tN2` števnike (gost/račun/postavka/miza/oseba/listek…). EN/DE/IT poznajo 2 množinski obliki: `.1` = ednina, `.2/.34/.n` = množina (brez deljenih oblik — ena vrednost za vse množinske števnike).

**Števci:** EN/DE/IT 856 → **1004/1004/1004**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po petih valovih **729 staff ključev** prevedenih; preostalih ~3490 (proc 130, payr 129, crm 115, resv 108…) še vedno fallbacka na SL.

**Testi:**
- fallback veriga ostane na **`proc.desc`** (noun preveden — proc še ne);
- 0 enakih vrednosti s SL (brez novih SHARED) — pariteta preverjena;
- doc §8 EN števec 856 → **1004**;
- sweep `1.314.3` → **`1.314.4`** + Task ID `v1.314.4-lang-toggle-w5` (63 worklog testov + APP_VERSION).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 14/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.4, val 5):** PR **#178** zlit → merge commit **`e15898f`** (2026-11-30T20:33:13Z) → main CI **`46507353203` SUCCESS** → **Vercel production `dpl_9Y17vbhDUjK1kGLAucPVvJRFxyXs` = `e15898f`, READY, PROMOTED** (webhook samodejen, ~75 s — **Git integration spet deluje**; #176/#177 zamuda končana).

---

## Jezikovni preklopec val 4: kuhinjski zaslon KDS (v1.314.3)

**Nadaljevanje strategije A** (valovi 1–3 zlit s PR #174/#175/#176). Četrti val pokriva **največjo preostalo vidno površino: kuhinjski zaslon (KDS)** —185 ključev `kds.*`: stolpci (novi/pripravljeni), tap/dotik napredka, 86 razprodano, postaje + konfiguracija usmerjanja, zamade z razlogi, osnutki (draft tickets), statistika priprave (heatmap), profili postaj, pragovi starosti.

**Števci:** EN/DE/IT 671/657/657 → **856/856/856**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po štirih valovih **581 staff ključev** prevedenih; preostalih ~3640 (noun 148, proc 130, payr 129, crm 115, resv 108…) še vedno fallbacka na SL.

**Testi:**
- fallback `kds.all` → **`proc.desc`** (kds preveden — številske skupine še niso);
- SHARED/DE/IT seti razširjeni (kds formati/kratice: `{n} {w}`, `{m} min`, `{h} h`, `Min`/`Max`, DE `Artikel`);
- doc §8 EN števec 671 → **856**;
- sweep `1.314.2` → **`1.314.3`** + Task ID `v1.314.3-lang-toggle-w4` (63 worklog testov + APP_VERSION testi).

**Verifikacija:** celoten `bun test` (6309/0) + tsc 0 + lint 0 + build 0 + secrets 0 + drift 0 + audit-doc-truth 130/0; repro EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.3, val 4):** PR **#177** zlit → merge commit **`a9199b4`** (2026-11-30T20:09:07Z) → main CI **`46502981553` SUCCESS**.

**INCIDENT (NADALJEVANJE #176):** Vercel Git integration spet NI prejela webhooka (~8 min po mergeu `a9199b4`; production = še `6c047e7` = val 3). Ročni `create_deployment` ZAVRNJEN: **HTTP 402 `api-deployments-free-per-day`** (free plan, >100 deployov/dan — kvota potrjena tudi za danes, poskus čez 24 h). **Stanje: main = `a9199b4` (val 4 zlit, CI zelen), produkcija = `6c047e7` (val 3)** — aplikacija dela; val 4 pride v produkcijo, ko webhook končno pride (ali ko poteče kvota). *Ne ponavljati create_deployment danes.*

---

## Jezikovni preklopec val 3: plačilo in čakalna vrsta (v1.314.2)

**Nadaljevanje strategije A** (valovi1–2 zlit s PR #174/#175). Tretji val pokriva **dve najbolj vidni preostali površini**: plačilni zaslon POS in čakalno listo.

| Skupina | Ključi | Vsebina |
|---|---|---|
| `payment.*` | 82 | celoten POS zaključek: načini plačila, delitev (račun/sedeži/gostje), darilne kartice, terminal, napitnine, FURS, tisk |
| `wl.*` | 72 | čakalna vrsta: prijava, obvestila (SMS), usaditev/sprostitev, statistika, prazna stanja |

**Števci:** EN 517 → **671**, DE/IT 503 → **657**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po treh valovih **396 staff ključev** prevedenih; preostalih ~3830 (KDS 185, noun 148, proc 130, payr 129, crm 115, resv 108…) še vedno fallbacka na SL.

**Testi:**
- `SHARED_WITH_SL` +5 (val3): `payment.eor`, `payment.pointsOf`, `payment.seatShort`, `wl.leftCount`, `wl.partyN` (formati/kratice);
- `DE_SHARED` +5 (val3): `payment.checkShort` (`T{n}`), `payment.eor`, `payment.pointsOf`, `wl.leftCount`, `wl.partyN` (DE nima `seatShort` enakega — `P{n}`); `IT_SHARED` + `payment.seatShort`;
- fallback veriga ostane na `kds.all` (KDS še nepreveden);
- `docs/RESTAURANTOS-AUDIT.md` §8 — EN števec 517 → 671 + POSODOBITEV v1.314.2;
- **64 worklog-slice testov** sweepanih na `Task ID: v1.314.2-lang-toggle-w3`; zgodovinski `v1.314.1` komentarji (2) nespremenjeni.

**Verifikacija:** suite **6309/0**, tsc 0, lint 0, build 0, secrets 0, drift 0 (142 modelov), `bun audit` **0/810**; happy-dom repro: EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.2):** PR **#176** zlit → merge commit **`6c047e7`** (2026-11-30T19:18:51Z) → main CI **`46493847899` SUCCESS** → **Vercel production ročno pospešeno** (spodaj).

**INCIDENT — Vercel Git integration NI prejela webhooka:** po mergeu `6c047e7` (~20 min) NI bilo `deployment` eventa za main (primerjava: #175 je bil deployan v **4 s**; #176 NI nikoli). GitHub deployment zapis za ta sha se ni pojavil, `list_deployments` je kazal zadnji production = `da6f57c` (#175). **Rešitev:** ročni production deploy prek Vercel connectorja `create_deployment` (`git_source` = github/main, `target` = production) → `dpl_4sp2YqEf2uPX3mvr6NQvU9JizaRq` = **`6c047e7`, READY, PROMOTED** (build65 s, alias `restaurantos-…vercel.app` assignan). *Vzrok webhook zamude neznan* (app dela — preview deploy veje `856453e` je istočasno uspel); naslednji merge preveriti, ali se je integracija »zbudila« — če ne, ponoviti ročni deploy.

---

Task ID: v1.314.1-lang-toggle-w2

## Jezikovni preklopec val 2: osnovni operativni zasloni (v1.314.1)

**Nadaljevanje strategije A** (uporabnik: »postopno prevesti« — prvi val v1.314.0 zlit s PR #174). Drugi val pokriva **osnovne operativne zaslone osebja**, ki jih uporabnik vidi takoj po prijavi:

| Skupina | Ključi | Vsebina |
|---|---|---|
| `orders.*` | 20 | seznam naročil, filtri, prazna stanja, oddaja |
| `tables.*` | 38 | mize: mreža/tloris, QR, urejanje, statusi, legenda |
| `status.*` | 14 | statusi miz/naročil (Zasedena/Prosta/…) |
| `header.*` | 13 | glava: odjava, offline/online, sinhronizacija, demo |
| `menu.*` | 36 | urejanje menija: dialog alergenov, zaloge, postaje |

**Števci:** EN 396 → **517**, DE/IT 382 → **503**; SL/HR nespremenjena (**4384/4384 pariteta**). Skupaj po dveh valovih **242 staff ključev** prevedenih; preostalih ~3990 (116 skupin — KDS 185, proc 130, payr 129, crm 115, resv 108…) še vedno fallbacka na SL.

**Testi (zaklenjeno staro vedenje, spet posodobljeno):**
- `i18n.test.ts` + `i18n-guest.test.ts` — fallback veriga preusmerjena z `orders.none` (zdaj preveden) na **`kds.all`** (KDS še ni preveden);
- `SHARED_WITH_SL`/`DE`/`IT` razširjeni s **zakonito enakimi** vrednostmi vala 2: `header.demoBadge` (DEMO), `header.offline`/`online`, `menu.catCount`, `menu.stationBar` (Bar), `orders.moreItems` (format), `tables.guestsShort`/`seats` (formati) + `tables.elapsedMin` (`{m} min` — EN/IT; DE ima `{m} Min.`);
- `docs/RESTAURANTOS-AUDIT.md` §8 — EN števec 396 → 517 + POSODOBITEV v1.314.1;
- **64 worklog-slice testov** sweepanih na `Task ID: v1.314.1-lang-toggle-w2` (63 + v3120); zgodovinski `v1.314.0` komentarji (3) nespremenjeni.

**Verifikacija:** suite **6309/0**, tsc 0, lint 0, build 0, secrets 0, drift 0 (142 modelov), `bun audit` **0/810**; happy-dom repro: EN → "Sign in", DE → "Anmelden".

**MERGE (v1.314.1):** PR **#175** zlit → merge commit **`da6f57c`** (2026-11-30T18:53:55Z) → main CI **`46489317777` SUCCESS** → Vercel prod deployment **`8175295368` success** — **produkcija = `da6f57c`** (val 2 aktivni na Vercelu: naročila/mize/statusi/glava/meni v EN/DE/IT). PR CI zelen v prvi izvedbi (lekcija `@ts-nocheck` iz vala 1 deluje).

---

Task ID: v1.314.0-lang-toggle

## Jezikovni preklopec: EN/DE/IT na staff straneh (v1.314.0)

**Uporabnikova najdba (Vercel produkcija, računalnik):** »na vercelu kliknam spremeni jezik v hrvaški ali nemški in tako naprej ne deluje« — simptom = **nič se ne spremeni**.

**Diagnoza (dokazano, ne ugibanje):**
1. Produkcija NI zastarel deploy (Vercel `dpl_FPTJbVLTUyEoa4PHakk1xuT5ruNk` = `f2436eb` = zadnji commit, PROMOTED).
2. Koda preklopa JE delujoča — repro z happy-dom + React19 (`scripts/lang-toggle-repro.tsx`): klik → `locale` + `localStorage 'restaurantos.locale'` + `aria-pressed` + `documentElement.lang` se spremenijo; `I18nProvider`/`GuestI18nProvider` pravilno postavljeni (toggle znotraj).
3. **Vzrok = slovarji:** EN/DE/IT so bili **namenoma gostovski** (275/261 ključev — samo `guest.*`/`pay.*`/`resv.public.*`/`lbl.public.*`/`web.store.*`). Na prijavi in dashboardu je **4381–4384 od 4384 staff ključev manjkalo** → `t()` fallback na SL → **klik EN/DE/IT = nič vidnega**. HR je poln (84 % ključev različnih od SL), a na prijavi izgleda enak, ker so ključne besede **istovetne** ("Prijava"="Prijava", "E-pošta"="E-pošta", "PIN"="PIN" — hrvaško in slovensko sta si pri teh enaki).

**Popravek — strategija A (uporabnik izbral »postopno prevesti«):** v EN/DE/IT slovarje dodanih **121 staff ključev**:
- `login.*` (34) — cela prijava: naslov, gumbi, MFA toka, aktivacija naprave, napake;
- `tabs.*` (42) — glavna navigacija dashboarda;
- `common.*` (21) — gumbi (Shrani/Prekliči/…);
- `dash.*` (16) — KPI kartice;
- `nav.*` (8) — predal navigacije z iskanjem.

Števci: **EN 275 → 396, DE 261 → 382, IT 261 → 382**; SL/HR nespremenjena (**4384/4384 pariteta**). Preostalih ~4200 staff ključev še vedno fallbacka na SL — **namenoma** (sledi v sledečih valovih; delna pokritost je varna, nikoli mešana znotraj enega ključa).

**Dokaz delovanja (happy-dom repro):** klik EN → `login.title` "Prijava" → **"Sign in"**; DE → **"Anmelden"**; IT → **"Accedi"**; HR → "Prijava" (pravilno — ista beseda) + `login.deviceAnother` → "Aktiviraj još jedan uređaj" itd.

**Testi posodobljeni (staro vedenje je bilo zaklenjeno):**
- `tests/i18n.test.ts` — test »EN je DELNI slovar« zdaj zahteva prevedene skupine (`Save`/`Sign in`/`Tables`/`Anmelden`/`Accedi`) in fallback na `orders.none` (izven prevedenih skupin);
- `tests/i18n-guest.test.ts` — `SHARED_WITH_SL`/`DE_SHARED_WITH_SL`/`IT_SHARED_WITH_SL` razširjeni s **zakonito enakimi** vrednostmi (brand `RestaurantOS`, `PIN`, `HACCP`, formati `{n} {w} · {sum}`, znak `—`, IT `saldo`); »fallback veriga« preusmerjena z `common.save` (zdaj preveden) na `orders.none`;
- `docs/RESTAURANTOS-AUDIT.md` §8 — EN števec 275 → 396 + POSODOBITEV v1.314.0;
- **64 worklog-slice testov** sweepanih na `Task ID: v1.314.0-lang-toggle` (63 + v3120);
- zgodovinske reference (dependency-advisories ×4, v3120 Prisma-pin ×2, SECURITY-BOUNDARY) **nespremenjene** — dogodek se je zgodil v v1.313.1.

**Verifikacija:** suite **6309/0**, tsc 0, lint 0, build 0, secrets 0, drift 0 (142 modelov). Repro skripta `scripts/lang-toggle-repro.tsx` ostane v repo (happy-dom `--no-save`, ni v package.json).

**MERGE (v1.314.0):** PR **#174** zlit → merge commit **`9d9d153`** (2026-11-30T18:24:07Z) → main CI **`46483887279` SUCCESS** → Vercel prod deployment **`8174607277` success** (18:25:37Z) — **produkcija = `9d9d153`** (jezikovni preklopec aktivni na Vercelu). *PR CI je prvič padel* (`tsc` exit2 — `TS2307 Cannot find module 'happy-dom'`: repro skripta importa happy-dom, ki NI v package.json/bun.lock in ga CI `--frozen-lockfile` ne namesti; lokalno sem ga imel prek `--no-save`) → popravek `@ts-nocheck` + navodilo za poganjanje (`fc67bb8`) → drugi run **SUCCESS**. Lekcija: orodne skripte z `--no-save` odvisnostmi morajo biti tipovno ohlapne (`@ts-nocheck`) ali pa odvisnost v lockfileu.

---

Task ID: v1.313.1-nodemailer-patch
Agent: glavni agent (Arena)
Task: **v1.313.1 — nodemailer10.6.1→10.6.2 (patch)** — edina preostala nadgradnja iz `npm outdated` po valu14 majors (prisma8-rc in typescript7 = namenoma preskočena z utemeljitvijo).

Work Log:
- **Stanje po14 majors**:0 odprtih PR/issue-jev, main CI zelen; `npm outdated` = samo3 zaostanki — prisma8.0.0-rc.36 (RC — preskočeno), typescript7 (typescript-eslint peer <6.1.0 — preskočeno), nodemailer10.6.2 (PATCH — ta val).
- **nodemailer@10.6.2** (`npm install --no-package-lock` + `bun install --lockfile-only` → lock855 paketov): uporaba v `src/lib/daily-email.ts` (tip `SendMailOptions`) in `src/lib/reminders.ts` (default `nodemailer` + `Transporter`) — patch brez API sprememb; tsc0 takoj.
- **Sweep**:113 datotek1.313.0 →1.313.1 (brez worklog zgodovine/package-lock).
- **Verifikacija**: **suite 6309 pass / 0 fail** (1 prehodni flake — ponovni tečaj zelen), tsc0, lint0 (2 stara warninga), build0, check-secrets OK, check-schema-drift OK (142 modelov).
- **POSLABI FLAKE ODSTRANJEN (sistemski fix)**: `prisma7-nadgradnja-x` je po pospushna dodatkih padel na offset **15015 > 15000** → oba worklog-slice testa (409/410) padla deterministično. **68 uporab `slice(0,15000)` v64 testih** → okno povečano na **`slice(0,60000)`** (dovolj za ~15 valov naprej; nodemailer Task ID je na offsetu201). Odstranjen tudi edini "flake" vzorec.
- **LINT0**:2 stara warninga `no-location-assign-relative-destination` pokrita z **utemeljenim** `eslint-disable` — `page.tsx` OAuth (Google consent MORA biti full-page; client router ne obdeluje302) in `client.ts`401-handler (reload pobriše ves client state, kar router.push ne).
- MERGE: **PR #171 ZLIT** (`4f9c110`,2026-11-30T15:22:29Z, --merge po lastnikovem glasu). PR CI =6/6 SUCCESS (tests, typecheck-prod, neon-smoke, sync, Vercel Preview, cubic).
- MERGE2: **PR #172 ZLIT** (`62a80ac`,2026-11-30T16:00:03Z) — worklog okno + lint disable. PR CI =6/6 SUCCESS; MAIN CI run `46456759958` SUCCESS (3m36s); VERCEL PROD deployment `8171027987` → "Deployment has completed" / success (16:01:30Z).
- **BUN AUDIT →0 (š3→0)**: (1) **zod4.3.5→4.6.7** (direct, GHSA-mrhx-c7xc-m3w5 high); (2) **effect3.20.0→3.22.5** override (transitive prisma, GHSA-7589-6fvf-x4pw high ReDoS); (3) **minimatch10.2.6** (typescript-eslint8.72→**8.74.0** override, rabi `minimatch@^11.0.1` fixed; GHSA-g3hv-75wg-m249 moderate). Doc: nova "Zaprto v v1.313.1" sekcija. Verifikacija: suite6309/0, tsc0, lint0, build0, secrets/drift OK, `bun audit` = **No vulnerabilities (810 paketov)**. Med potjo: npm install spet regeneriral postgres client → ponoven `prisma generate --schema schema.sqlite.prisma`.
- MERGE3: **PR #173 ZLIT** (`f2436eb`,2026-11-30T16:38:02Z) — bun audit3→0. PR CI =6/6 SUCCESS; MAIN CI run `46464150025` SUCCESS (3m56s); VERCEL PROD deployment `8172010025` → "Deployment has completed" / success (16:39:04Z).
- MAIN CI: run `46449577896` SUCCESS (4m16s) — vsi3 jobi; samo KNOWN drifti.
- VERCEL PROD: deployment `8170048909` (Production) → "Deployment has completed" / success (15:23:46Z).
- **STANJE DEPENDENCYJEV KONČANO**: `npm outdated` = samo2 namenoma preskočena (prisma8.0.0-rc.36 = RC; typescript7 = typescript-eslint peer <6.1.0). Standing loop prazen — preostanek workloga = lastniško (B-razred: ghp_2Di4 revoke,4 DDL kliki, Buildkite, VERCEL_TOKEN_B64, OSS-11 znamka) + izločeno (chat-prevod, offline pay) + čaka odobritev (OSS-4, OSS-7 WhatsApp).

Task ID: v1.313.0-14-major-dependencies
Agent: glavni agent (Arena)
Task: **v1.313.0 — 14 major dependency nadgradenj (uporabnik: ask_user "Da, začni s 14 majors")** — razvrstitev iz `npm outdated`: točno 14 major zaostankov.

Work Log:
- **Definicija "14 majors"**: typescript5.9.3→7.0.2, eslint9.39.5→10.16.0, prisma7.10.1→8.0.0-rc.36(RC), postgres3.4.7→4.2.0, recharts2.15.4→3.11.3, lucide-react0.525→1.84, framer-motion12.43→14.14, @hookform/resolvers5.9.2→7.0.10, @mdxeditor/editor3.55→4.5, @tanstack/react-table8.21→9.3, react-day-picker9.14→10.0.2, react-resizable-panels3.0.6→4.27, react-syntax-highlighter15.6.6→16.1.2, web-push3.6.7→4.0.0.
- **TIER A —6 mrtvih odstranjenih** (grep: 0 uporabe v kodi; `npm uninstall --no-package-lock` + `bun install --lockfile-only`): @hookform/resolvers, @mdxeditor/editor, @tanstack/react-table, framer-motion, react-syntax-highlighter, postgres → lock **1038→856 paketov**.
- **TIER B —7 nadgrajenih** (vsi zeleni):
  - **web-push@4** — ESM named exports (brez default) → `push.ts`: `import { generateVAPIDKeys, setVapidDetails, sendNotification }`.
  - **react-day-picker@10** — ClassNames: `table:` → `month_grid:` (calendar.tsx).
  - **react-resizable-panels@4** — `PanelGroup`→`Group`, `PanelResizeHandle`→`Separator` (resizable.tsx).
  - **recharts@3** — chart.tsx: TooltipContentProps (payload/label iz contexta), DefaultLegendContentProps, `key` iz kanoničnega stringa (dataKey je lahko funkcija).
  - **lucide-react@1** — BREZ sprememb (tsc0 takoj).
  - **eslint@10** — flat config kompatibilen; `npm run lint` = 0 errors (2 stari warningi).
  - **typescript@6.0.3** — tsc0.
- **PRESTAČENO2 z utemeljitvijo:**
  - **prisma8.0.0-rc.36** = release candidate (ne nameščamo; pin7.10.1 ostane — glede v1.312.0).
  - **typescript7** = typescript-eslint peer `>=4.8.4 <6.1.0` — TS7 ni podprt v ekosistemu (Next16/typescript-eslint8); nadgrajeno na **6.0.3** = največji podprt major.
- **Sweep**: 113 datotek 1.312.0 → 1.313.0 (brez worklog zgodovine/package-lock).
- **Verifikacija**: tsc0, lint0 (2 stara warninga), build0 (web-push4 ESM fix), suite6268/0, check-secrets OK, check-schema-drift OK (142 modelov) — lokalno. Napake med potjo: (1) web-push4 default import → named imports; (2) sweep `Task ID` string → popravljenih63 testov na dejanski ID vala; (3) `js-yaml` ni več transitiv (eslint10 brez @eslint/eslintrc) → test conditional na obe stanji (installed + resolved); (4) `npm install` brez DATABASE_URL regenerira postgres client → lokalno ponoven `prisma generate --schema schema.sqlite.prisma`; (5) TIER B nadgradnje niso bile v bun.lock (CI frozen-lockfile padec) → `bun install --lockfile-only` (883 paketov); (6) merge recovery: remote arena veja (#163/#165) + origin/main (#166 wave-410) → konflikti rešeni (14 testov na1.313.0, worklog rekonstruiran, SECURITY-BOUNDARY združen).
- MERGE: **PR #167 ZLIT** (`93a7c7f`,2026-11-30T14:44:44Z, --merge po lastnikovem glasu — ask_user "da"). PR CI =6/6 SUCCESS (tests, typecheck-prod, neon-smoke, sync, Vercel Preview Comments, cubic).
- MAIN CI po mergeju: run `46442381038` SUCCESS (4m20s) — vsi3 jobi (tests, typecheck-prod, neon-smoke) success; samo KNOWN drifti (0 nepričakovanih).
- VERCEL PROD: deployment `8169072637` (Production) → "Deployment has completed" / success (14:46:54Z).
- **14 MAJORS KONČANO**: TIER A6/6 odstranjenih (lock1038→883), TIER B7/7 nadgrajenih (2 preskočena z utemeljitvijo: prisma8-rc = RC, typescript7 = typescript-eslint peer <6.1.0 → TS6.0.3 = največji podprt major).

Task ID: v1.312.0-410-prisma7-safety-hardening
Agent: glavni agent (Arena)
Task: Val `410` — Prisma 7 `DriverAdapterError` varnost, posredovanje infra napak v `migrate-*`/runtime rutah, `404`/`409` zaščita `.delete()`/unique mutacij in čiščenje UI `fetch`/hook/lint opozoril.

Work Log:
- PRISMA 7 NAPAKOVNA PLAST (`src/lib/db-error.ts`): dodana `isNotFoundError`, `isUniqueConstraintError` (`P2002`, `UniqueConstraintViolation`, `23505`/`2067`/`1555`), `isForeignKeyError` (`P2003`, `ForeignKeyConstraintViolation`, `RestrictViolation`, `23503`/`787`), klasifikacija `DriverAdapterError` v `describeDbError()` in `[driver=...]` zapis v `logDbError()`.
- MIGRACIJSKE RUTE (`src/app/api/admin/migrate-*/route.ts`, 34 rut): vseh 23 zgolj-DDL rut ter 11 `information_schema` rut nadgrajenih iz slepega `catch` na `isMissingSchemaError()` + `logDbError()` → `500` ob infrastrukturnih odpovedih (ohranjeni vsi pin testi DDL/revizije).
- RUNTIME & MUTACIJSKA VARNOST (34 rut): `menus`, `menus/[id]`, `prep-stations`, `prep-stations/[id]`, `kitchen/stats`, `timeclock/[id]`, `locations`, `locations/[id]`, `public/web-portal`, `sync`, `jobs`, `suppliers`, `discounts`, `discounts/[id]`, `employees/[id]`, `devices`, `devices/[id]`, `devices/enroll`, `enterprise`, `recipes`, `reservations/reminders`, `documents/[id]`, `equipment/[id]`, `haccp/plans/[id]`, `labels/rules`, `modifier-groups/[id]`, `modifiers/[id]`, `opening-hours/special`, `orders/[id]/{checks,courses}`, `shifts/no-sale-reasons`, `staff-shifts`, `void-reasons`, `waitlist` — varovano prepoznavanje manjkajoče sheme, `logDbError()`, ter `P2025 → 404` / `P2002|P2003 → 409`.
- UI `fetch()` + HOOKI + LINT: varno `.json().catch(() => null)` pred `!res.ok` na `display` (+ `connect`/`unpair`), `kiosk`, `m/[token]`, `pay/[token]`, `r/[token]`, `s/[token]` in `enterprise-tab`; očiščenih 10 ne-pripetih `react-hooks/exhaustive-deps` opozoril (ohranjen pin `backoffice-tab:1059`), 13 opozoril v `src/lib/` in 6 v urejenih API rutah.

---

Task ID: v1.312.0-409-dashboard-pospushna-verifikacija
Agent: glavni agent (Arena)
Task: Pospushna verifikacija PR #163 (`9225fb75`) in odprava dveh živih/CI regresij (`Order.utmJson` P2022 + `visual-smoke` #164).

Work Log:
- POSPUSHNA VERIFIKACIJA `9225fb75`: `main` CI `4/4` SUCCESS (`46324947316`), Vercel prod `dpl_DQgEAeSuEKXnmh2EMK7NFVtMeusV` READY/PROMOTED, `/api/health` 200 (`1.312.0`, `mode:"cloud"`), `web-smoke` (`46390058431`) in `prod-smoke` (`46390058536`) SUCCESS. Živi 37-endpointni pregled odkril 2 napaki: (1) `/api/tables`, `/api/orders`, `/api/kitchen` → HTTP `500` (`40/45` migracij apliciranih; 5 čakajočih: `receipt-display-policy`, `kds-ticket-sequence`, `kds-expo-fire`, `job-tip-points`, `gapwave-utm` PG `42703`); (2) `visual-smoke` (`46390058575`, issue `#164`) padel na `Collecting page data` (`/api/admin/cleanup-demo`).
- POPRAVEK #1 — `Order.utmJson` P2022 zastrupitev (`prisma/schema.prisma`, `scripts/drift-check.ts`, `tests/gapwave-utm-margin.test.ts`, `docs/{DDL-SEZNAM-PRODUKCIJA,POROCILA-PRAVILA}.md`): `v1.311.0` je `utmJson` dodal v `schema.prisma`, zato je vsak Prisma `db.order.*`/`include:{Order}` brez izrecnega `select` izbiral neobstoječ stolpec na Neonu; odstranjen iz `schema.prisma` po vzorcu `"mirror DA / main NE"` (A.1–A.4), `isUtmStatement` nadgrajen v dvosmerni `(ADD|DROP)` matcher, dostop ostane izključno raw SQL `try/catch` (`web-portal`, `reports/sources`).
- POPRAVEK #2 — `visual-smoke` build zlom (`src/lib/db.ts`, `tests/v3120-prisma7-pin.test.ts`): ob `prisma generate --schema prisma/schema.prisma` + `next build` brez `DATABASE_URL` (`NEXT_PHASE === 'phase-production-build'`, `RESTAURANTOS_LOCAL !== '1'`) je fallback `file:./db/dev.db` ustvaril `PrismaLibSql` proti `postgres` klientu (`PrismaClientInitializationError`); `createDb()` v fazi build najprej poskusi `PG_BUILD_PLACEHOLDER` in ob SQLite klientu pade nazaj na `url`, medtem ko runtime fail-fast pogodba `resolveDatabaseUrl` ostane nespremenjena.
- POPRAVEK #3 — Prisma 7 `DriverAdapterError` v `isMissingSchemaError` (`src/lib/prisma-missing.ts`, `migrate-kds-stations/route.ts`, `tests/prisma-missing.test.ts`): predogled PR #165 je že popravil `/api/tables` in `/api/orders` (`200`), `/api/kitchen` pa je ostal na `500` in `/api/jobs` je lažno javljal `tipPointsDdlActive: true`. V Prisma 7 driver adapterji `P2010` zapakirajo PG `42703`/`42P01` v `meta.driverAdapterError.cause` (`kind`, `originalCode`) namesto Prisma 6 `meta.code`/`meta.message`, zato je `isMissingSchemaError()` vračal `false`, probi pa so se obnašali kot READY in povzročili surov `42703` padec v `readTicketSequences`/`expoFireEnabledFor`. Posodobljeno za oba Prisma 6 in Prisma 7 formata + poenoten `columnExists` v `migrate-kds-stations`.

Task ID: v1.312.0-409-dashboard-val
Agent: glavni agent (Arena)
Task: Val `409 wave / dashboard` — strukturirana HTTP 409 obnova na odjemalcu + varovalke miz in popolna lokacijska ožičitev dashboarda/poročil.

Work Log:
- 409 KLIENT (`src/lib/client.ts`): `ApiError(status, message, data, code)` + `isConflictError(err)` + varno razčlenjevanje ne-JSON napak v `api()` (`isNetworkError()` v `offline-queue.ts` ostane imun na HTTP napake).
- 409 STREŽNIK (`src/app/api/tables/route.ts`, `src/app/api/tables/[id]/route.ts`): `POST /api/tables` ob duplikatu številke in `P2002` vrača `409` (namesto `400`/`500`); `PATCH /api/tables/[id]` ujame `P2002`/`P2025`; `DELETE /api/tables/[id]` zavrne brisanje mize z aktivnim/zadržanim naročilom s `409` (+ `P2025 → 404`).
- 409 UI OBNOVA (`src/app/dashboard/page.tsx`, `src/app/handheld/page.tsx`, `src/components/tabs/finance-tab.tsx`): ob `isConflictError(err)` se takoj osvežijo stale naročilo/izstavki/račun (`refreshOrderConflict`, `refreshPayingConflict`), tloris/mize/rezervacije (`load()`, `teRefreshRows()`), handheld stanje (`load(true)`) in stanje izmene (`onReload()`).
- DASHBOARD LOKACIJSKI FILTER: `locationParamScope` dodan še v 7 API točk + izvoz (`reports/financial`, `reports/food-cost`, `reports/tempo`, `reports/revenue-centers`, `reports/exceptions`, `reports/ai-insights`, `reports/labor-forecast` + `labor-forecast-data.ts`, `reports/export`); ožičenih vseh 7 poročilnih kartic (`FoodCostVarianceCard`, `TempoInsightsCard`, `RevenueCentersCard`, `ExceptionsReportCard`, `LaborForecastCard`, `AiInsightsCard`, `AccountingExportCard`) + takojšen refetch `/api/reports/financial` in `/api/menus` ob preklopu `viewLoc` v glavi dashboarda.
- TESTI: dodan `tests/v3120-wave409-dashboard.test.ts` (ApiError/409, live SQLite mize 409, live SQLite izolacija `?locationId=` za vseh 8 rut, UI/worklog pini); `4384/4384` i18n in `APP_VERSION 1.312.0` nedotaknjena.

Task ID: v1.312.0-prisma7-review-popravki
Agent: glavni agent (Arena)
Task: Odprava verified najdb pregleda `cubic-dev-ai` iz PR #161 (3×P1, P2, P3) in P3 opombe iz PR #162.

Work Log:
- P1 #1 (`deploy/Dockerfile`, `src/lib/selfhost-kit.ts`): odstranjen Prisma 6 `--skip-generate` iz `deploy/Dockerfile`, prepovedan `--skip-generate` v `DOCKERFILE_FORBIDDEN`, zaostreni pin testi (`v207`, `v287`, `v292`, `v3120`).
- P1 #2 (`src/lib/lot-governance.ts`, `migrate-lot-governance/route.ts`): `lotGovernanceColumnsReady(exec?)` namesto napakotvornega `SELECT ... FROM "InventoryBatch"` znotraj `tx` poizveduje sistemski katalog (`information_schema.columns` na Postgresu, `PRAGMA table_info` na SQLite), da pre-DDL okno na Postgresu ne sproži `25P02` aborta celotne transakcije in SQLite `libsql` ostane brez deadlocka; po DDL aplikaciji se probe cache ponastavi.
- P1 #3 (`src/lib/db.ts`) + P2 (`src/lib/prisma-adapter.ts`, `prisma.config.ts`, `prisma/seed.ts`, `prisma/seed-demo.ts`, `tests/preload-env.ts`): `resolveDatabaseUrl` za oblačno produkcijo fail-fast brez `DATABASE_URL` (fallback `file:./db/dev.db` omejen na dev/test/lokalni profil/build fazo); `seed.ts` in `seed-demo.ts` zavrneta manjkajoč `DATABASE_URL`; `resolveSqliteUrl` v `prisma-adapter.ts` in `resolveCliSqliteUrl` v `prisma.config.ts` ohranita CWD razrešitev z avtomatskim fallbackom na obstoječo Prisma 6 bazo v `prisma/`; `preload-env.ts` brez lažnega opozorila ob `db/ci-fresh.db`.
- P2/P3 dokumentacija in testi (`docs/SECURITY-BOUNDARY.md`, `tests/*`, `worklog.md`): popravljen stavek »zaprla nadgradnja sama« in prestavljeno nadaljevanje `node-forge` pod njegov element; posodobljeni zastareli naslovi/ubežani regexi verzij (14 testov), natančen komentar v `v183`, pin `DATABASE_URL: fromUrl` v `v3120`.

Task ID: v1.312.0-prisma7-pospushna-verifikacija

Work Log (rekapitulacija):
- MERGE: PR #161 ZLIT (4b63164, 2026-11-29T20:57:15Z, --merge po lastnikovem glasu); PR CI = 7/7 SUCCESS (tests, typecheck-prod, neon-smoke, sync, Vercel preview, Vercel comments, cubic) + dispatch46308743714 SUCCESS.
- MAIN CI po mergeju: run46309383600 SUCCESS (4m13s) — vsi 4 check-i (tests, typecheck-prod, neon-smoke, sync) success; samo KNOWN drifti (0 nepričakovanih).
- VERCEL PROD: deploy na 4b63164 success — prisma7 build dela v produkciji (adapter v server graphu; client bundle očiščen mrtvih db-uvozov, ki bi sicer vlekli pg v browser).
- DVA CI-RAZKRITA INCIDENTA: (1) furs-post500 — `lotGovernanceColumnsReady` je med transakcijo klical globalni query v `inventory.ts`/`deductStockForOrderTx`, `batch-allocate.ts` in `batch-preparations` (cache poln lokalno, prazen v CI) → `tx`; (2) Vercel module-not-found — mrtev db-uvoz v `table-combos`/`reservation-pacing`/`report-views` iz client komponent.
- PREOSTANE (standing loop): **14 majors** (definicije NI v repoju — poiskati/vprašati) → 409 wave → dashboard.

Task ID: v1.312.0-prisma7-nadgradnja-x
Agent: glavni agent (Arena)
Task: v1.312.0 — Prisma 6→7 (7.10.1): driver adapterji, prisma.config.ts, preimenovani migrate flagi, offline engine cache; zaprte HIGH najdbi deepmerge-ts + effect.

Work Log:
- PIN: `prisma` in `@prisma/client` 6.11.1 → **7.10.1** (exact pin); NOVA `@prisma/adapter-pg` + `@prisma/adapter-libsql` 7.10.1 (better-sqlite3 zavrnjen — node-gyp headers blokirani v peskovniku). bun.lock posodobljen (`--lockfile-only`; polni `bun install` lokalno pada na proxy ConnectionClosed — CI nima tega problema).
- CONFIG: NOVA `prisma.config.ts` (typechecked): izbira sheme glede na `url.startsWith('file:')` + `datasource.url` fallback `process.env.DATABASE_URL || 'file:./db/dev.db'` — `env()` helper iz `prisma/config` THROWA brez env spremenljivke (tudi z 2 arg) in c12 loader ima `dotenv: false`.
- SHemi: `url = env("DATABASE_URL")` odstranjen iz OBEH shem (v7 prepovedano).
- ADAPTER: NOVI `src/lib/prisma-adapter.ts` (`createPrismaAdapter`: file: → PrismaLibSql, drugače PrismaPg);4 PrismaClient site → adapter (db.ts z ohranjenim LOG_LEVELS, local-setup, seed, seed-demo). **`timestampFormat: 'unixepoch-ms'`** — v6 (query engine) je shranjeval DateTime kot INTEGER (epoch ms), privzeti v7 adapter kot ISO8601 TEXT; na obstoječih bazah bi se mešala oba formata in SQLite `ORDER BY` razvršča NUMBER pred TEXT (demo-login bi izbral račun po naključju, veriga audit logov bi padla) — `unixepoch-ms` ohrani v6 format.
- FLAGI: `--to-schema-datamodel` → `--to-schema` (ci.yml:80, drift-check, local-migrate F1/F2); `--from-url` → `--from-config-datasource` + DATABASE_URL v child env (drift-check runDiff); `--skip-generate` odstranjen iz ci.yml, .gitlab-ci.yml, demo-start, local-setup, selfhost-kit (v7 ga nima).
- TESTI: mini shema v v183 brez `url = env` (v7 parser zavrne); v227 `bun -e` PrismaClient z adapterjem (2 mesta); pin-i v207×2 / v227 / v287 / v292 posodobljeni; `audit1516`/`audit1719` preživijo (substring brez flaga).
- **TRANSAKCIJSKI DEADLOCK**: `lotGovernanceColumnsReady()` je med transakjo klical globalni `db.$queryRawUnsafe` — libsql adapter deli ISTI client, zato je počakal na lastno transakcijo in padel čez Prisma default5000 ms ("expired transaction", waste POST →500). Popravek: funkcija sprejme opcionalen `exec` (tx) in `allocateBatchesTx` poda `tx`.
- ENGINE (offline db push): engine-relay workflow na arena veji (push-sprožilec — `workflow_dispatch` za ne-default vejo vrne404) → run SUCCESS → lokalni cache `~/.cache/prisma/master/d1b3f377…/schema-engine` + **`schema-engine.sha256` (64 hex brez newline — OBVEZNA, sicer `binaryNeedsToBeDownloaded` downloada)** → `db push` VERIFICIRAN ("Done in 8ms"); relay odstranjen (workflow pin test audit2324).
- DEV.DB migracija:25 `AuditLog.timestamp` ISO-text → integer (ostanki prvega v7 runa PRED `unixepoch-ms` popravkom — mešani formati so lomili `orderBy timestamp desc` v verigi); backup `/tmp/dev.db.bak-prisma7`.
- SECURITY-BOUNDARY: HIGH4 → **2** — `deepmerge-ts`8.0.2 in `effect`3.20.0 je prinesla nadgradnja na Prisma7 (`@prisma/config@7.10.1`); ostajata sprejeti `braces`3.0.3 in `node-forge`1.4.4 (oba brez novejšega popravka); needle besede v dependency-advisories testu OSTANEJO.
- VAL: APP_VERSION 1.312.0 + compose; tests sweep `'1.311.1'`152 + `restaurantos:`71 + escaped `1\.311.1`15 + `Task ID`62 + val/je2 =300+2; zgodovinski `v1.311.1` komentarji (23) OSTANEJO; worklog id62 na `v1.312.0-prisma7-nadgradnja-x`.
- VERIFIKACIJA: **6268 pass / 0 fail** (vključno z dodanim `tests/v3120-prisma7-pin.test.ts`), `tsc` 0, `eslint` 0, `check-secrets` OK, `check-schema-drift` OK (142 modelov obe shemi); PR #161 zlit po lastnikovem glasu.

Task ID: v1.311.1-dashboard-dnevni-graf-popusti-lokacije-x
Agent: glavni agent (Arena)
Task: v1.311.1 — revizija dashboard luknj po verifikaciji trditev: dnevni graf prometa, poročilo izdanih popusti (P1), location filter poročilnih kartic (P2).

Work Log:
- VERIFIKA TRDITEV: cel pregled »Mesečni prodajni dashboard« proti kodi (✅15 / ⚠️6 / ❌3); odločitev lastnika = izpolni vse3 luknje (dnevni graf, popusti, lokacije) — D/E sta bila že prej (PR #158).
- DNEVNI GRAF: SalesByHourCard dobi `dailyData` (seštevek `dayBuckets` po dnevu iz že obstoječih `days`) + novi ključ `sbh.dailyTitle`; BarChart pod urnim grafom — 0 novih APIjev.
- POPUSTI API: NOV `GET /api/reports/discounts` — vir = audit `DISCOUNT_APPLIED` (Issue #19 trail edino nosi name/source/by/reasonText; Order nima discountId, OrderItem.discountAmount je mirovni legacy); §2 paid filter (paymentStatus ∈ {paid, partial}); `prevWindow` primerjava; `?locationId` prek locationParamScope; caveat zamenjav (DISCOUNT_REMOVED+APPLIED) dokumentiran v glavi rute.
- POPUSTI UI: `DiscountUsageCard` (analitika-tab, module-level DiscuPivot) — Skupaj + primerjava obdobja +3 pivota (zaposleni / pravilo-razlog / vrsta) + CSV (literal, vzorec tempo); render na zavihku Popusti pod `hasPerm('reports.sales')`.
- LOKACIJSKI FILTER: NOV `LocationFilterContext` + `useLocationFilter` (src/components/location-filter.tsx); provider `value={viewLoc}` okoli `<Tabs>` na dashboardu; NOV `locationParamScope` v lib/api (fail-closed: tuja lokacija → `{locationId:{in:[]}}`, NIKOLI pobeg); param dodan v5 rut (sales-by-hour, staff-performance, labor-cost, sources, menu-engineering); ožičene4 obstoječe kartice (sbh, labor, menu-eng, pour-cost, staff, sources =6) + nova discu. LaborCoverage ima lasten selector, tempo preskočeno (strukturna odprtost), food-cost API nima parametra.
- i18n: +13 ključev sl+hr (`sbh.dailyTitle`1 + `discu.*`12) → 4384/4384; EN/DE/IT nedotaknjene (gostujoče predpone se ne dotikajo).
- VAL: APP_VERSION 1.311.1 + compose image; tests sweep (toBe/APP_VERSION/compose/quoted/'val' +4371→4384 + worklog id); AUDIT live števec 4371→4384 + POSODOBITEV (v1.311.1) (zgodovinski delta4347→4371 ostane).
- PREOSTANE: tests/v3111-dashboard-gaps.test.ts + cel suite + tsc (PG→SQLite nazaj) + eslint → PR → CI → VPRAŠATI za merge.

Task ID: v1.311.0-gapwave-viri-in-marza-x
Agent: glavni agent (Arena)
Task: GAPWAVE val v1.311.0 — 🥇 UTM viri (PRIMERJAVA §41) + 🥈 marža v X/Z (§42) + 🥉 docs pravila poročil.

Work Log:
- SHHEMA + DDL CEREMONIJA: `Order.utmJson String @default("{}")` v OBEH shemah (schema.prisma + schema.sqlite.prisma); lokalni prisma generate + db push → "database in sync". `POST /api/admin/migrate-utm` (Issue#3 vzorec: ADD COLUMN IF NOT EXISTS, requireCentralRole, audit SCHEMA_MIGRATION_GAPWAVE_UTM) + vnos `gapwave-utm` v schema-migrations (probe columnExists) + KNOWN_DRIFTS v scripts/drift-check.ts (matcher isUtmStatement) — DOKUMENTIRANO kot NI "tiho" (main shema stolpec IMA → CI anotira KNOWN ADD; DDL-SEZNAM A.5).
- ZAJEM (Faza B): src/lib/utm.ts (sanitizeUtm/parseUtmJson/utmCampaignKey — 4 belistena polja ≤64 zn); web-portal route: sanitize(body.utm) + post-create raw UPDATE v try/catch ZNOTRAJ if(!replayed) — P2022-varno (tipiziran dostop do utmJson NIKOLI); /s/[token] page: useEffect zajem window.location.search (prvi stik) + utm v POST body.
- API (Faza C): GET /api/reports/sources — requirePermission('reports.sales') + locationScope; bySource/byType prek Prisma groupBy (plačana paid|partial — ista osnova kot food-cost); byCampaign prek $queryRaw s Prisma.sql fragmenti (dialect-neutral PG+SQLite; Prisma.join za IN); catch → byCampaign:[] + campaignsAvailable:false (graceful pred DDL); default obdobje 1. v mesecu→danes.
- UI (Faza C): SourcesCard v analitika-tab (days 7/30/90, data-region="sources-card", kampanje+hint DDL) + export v dashboard-tabs + render na dashboardu pod StaffPerformanceCard (hasPerm reports.sales).
- MARŽA (Faza D): XzReport +cogs/profit/marginPct (recipe_basis_current — theoretical po TRENUTNIH receptih; dokumentirana razlika od POSitive »fixiran ob prodaji«; marginPct null brez netSales); COGS v export route zz = receipti obdobja → orderIds → ne-void postavke → recipeCostFromRows (BOM, per dish) × količina; UI xz-margin-block (backoffice) + CSV blok DOBIČKOVNOST.
- DOCS (Faza E): NOVA docs/POROCILA-PRAVILA.md (kaj NE šteje v prihodek, ENA paid osnova, COGS pravila+zakaj, UTM pravila, kazalo implementacij) + DDL-SEZNAM-PRODUKCIJA A.5 (gapwave-utm NI tiho) + KLIKNI(5).
- i18n (Faza F): +24 ključev sl+hr (vir.*18, acct.xz*5, mig.gapwaveUtm.desc1) → 4371/4371; EN/DE/IT 275 nespremenjeno (testi kličejo slovarja sl+hr).
- VAL: APP_VERSION 1.311.0, compose image, tests sweep (worklog id + 1.310.0→1.311.0), AUDIT števci 4347→4371.
- PREOSTANE: Faza G test tests/gapwave-utm-margin.test.ts + cel suite + tsc + eslint → PR → CI → VPRAŠATI za merge.

Task ID: v1.310.0-nadzorni-val-stabilnosti-x-pospushna-verifikacija
Agent: glavni agent (Arena)
Task: Pospushna verifikacija vala1.310.0 v živo — obvezni dokaz implementacijskega vnosa po mergeju PR #152.

Work Log:
- MERGE: PR #152 ZLIT (ded3be5,2026-11-29T11:13:44Z, --merge po lastnikovem glasu); PR CI =5/5 SUCCESS (tests3m31s, typecheck-prod, neon-smoke, sync, Vercel preview) + dispatch46255745361 SUCCESS.
- MAIN CI po mergeju: run46256199316 SUCCESS (tests4m41s, typecheck-prod44s, neon-smoke33s; samo KNOWN drift exception-reasons —0 nepričakovanih).
- VERCEL PROD: dpl_ByChTF9TkAT7dHw6oY19wfcyafQb READY + PROMOTED na ded3be5 (turbopack, githubDeployment1); kanalična domena restaurantos-theta.vercel.app (restaurantos.app + www čakata na DNS TXT — lastniško).
- ŽIVO: GET /demo služi stran (SSR +5-jezikovni preklop SLHR EN DE IT + vseh12 guest.demo.* nizov + CTA); GET /api/auth/demo-login → {"enabled":true,"expiresAt":null} — vrata odprta BREZ roka (sedanja lastnikova odločitev, Issue #7 opozorilo v logih).
- PREOSTANE (nespremenjeno): lokalni Google A/B (placeholder secret), owner checklist (ghp_2Di4 revoke, Buildkite, VERCEL_TOKEN_B64, teme, Upstash+DNS TXT); chat-prevod in offline pay izločena.

Task ID: v1.310.0-nadzorni-val-stabilnosti-x-pariteta-5-jezikov-luc-ocr-demo
Agent: glavni agent (Arena)
Task: Val »kaj nam manjka vse« (primerjava Pro-Positive → avtorizacija lastnika):15-s luč naročil, OCR dobavnice, javna demo stran /demo,5-jezikovni preklop in verzioniran i18n val.

Work Log:
- FIVE STOLPOV (koda): (1) LUČ — `LAMP_MS = 15000` v backoffice-tab (izvozen pin),1-s ticker `lampNow`, `lampStale()` = PENDING + starost >15 s → rdeč pulzirajoči badge `data-region="delivery-lamp"` v headerju + `ring-2 animate-pulse` na kartici; (2) OCR DOBAVNICE — `ocrScan` v nabava-tab: dinamični `import('tesseract.js')`, `createWorker('eng+slv')` z fallback `eng`, regex št. dokumenta (`dobavnica|invoice|dokument|račun|bill…` + `[A-Z]{2,4}[-/]\d{2,10}`), količine = PO artikla → prvo število → `updateRecvLine({accept})`; gumb + skriti file input (`accept="image/*"`), `data-region="ocr-msg"`; submitReceive ostaja EDINA potrditev; (3) JAVNI /DEMO — `src/app/demo/page.tsx` znotraj `I18nProvider`, GET gate `demo-login`, POST → `ro_user` + `ro_demo='1'` (Issue #90: žeton NI v localStorage; `removeItem` za `ro_bootstrap`/`ro_token`), `router.push('/dashboard')`; (4) PREKLOP — `LanguageToggle` prek `LOCALES.map` = SL|HR|EN|DE|IT (aria-pressed, `pressed()` z EN≡SL); (5) I18N VAL — `APP_VERSION = 1.310.0`.
- I18N (+23 sl/hr, +12 en/de/it): `lang.en/de/it` (3), `dost.lamp` (1), `proc.ocrBtn/ocrBusy/ocrNoText/ocrDoc/ocrQtyOnly/ocrNoDoc/ocrFail` (7), `guest.demo.*` (12 — title, sub, cta, note, closed, disclaimer, f1t/f1b/f2t/f2b/f3t/f3b; HR≠SL, EN/DE/IT≠SL z resničnimi prevodi). Števci: SL/HR 4324 → **4347**, EN/DE/IT 263 → **275**; pariteta dokazana (i18n.test + i18n-guest.test =115 pass /0 fail).
- PIN-I VALA (70 testov + AUDIT + compose): regex-forma `1\.309.0` → `1\.310.0`, živi števec `4324` → `4347`, `docs/RESTAURANTOS-AUDIT.md` §8 (`4347 ključev SL in 4347 HR`, EN275; zgodovinski `261 → 263 ključev` ohranjen za v219), `deploy/docker-compose.yml` `restaurantos:1.310.0`. NOV `tests/positive-parity.test.ts` (14 pinov: verzija, LAMP_MS, OCR,5 jezikov, /demo brez tokenov, ključi v5 slovarjih).
- VERIFIKACIJA: `npx tsc --noEmit` =0; lint na dotaknjenih datotekah =0 (lokalni `eslint .` hrup = `.shots/*.cjs` — gitignored, CI ga ne vidi); `bun test` podlaga (stash) =6212 pass /0 fail.
- IZLOČENO (dokumentirano): chat-prevod (zahteva prevajalskega ponudnika) in offline prodaja (fiskalna omejitev; offline queue za naročila ŽE obstaja — POSitive-OCR/luč/demo/jeziki so bili vrzeli).

Task ID: v1.309.0-c-faza-delitev-workloga-zakljucek
Agent: glavni agent (Arena)
Task: Izvedba drugega »odlično nadaljuj« — delitev workloga izvedena in preizkušena, PR #128 MERGED, main zelen.

Work Log:
- DELITEV WORKLOGA (lastnikova odobritev prek ask_user): worklog.md = AKTIVNI DEL (header +10 najnovejših zapisov,41 KB) + worklog-ARCHIVE.md = ZGODOVINA (header +430 starejših zapisov,2,47 MB). Arhiv ohranja vse ključne nize: STARA pisava imena izdelka (9 vrstic v arhivu), v1.180.1 KANON (2), R4b (115), PIN ODSTRANJEN, _npx, vrstni red v1.216 pred v1.215 (STARI regex gate testov se ne sme prožiti z novimi vnosi — §D šteje točno14/10/1/3). Najnovejši aktivni vnos na vrhu (najnovejše zgoraj) — konvencija ohranjena.
- TESTI (71 datotek prilagojenih, dve fazi): (a)8 ročnih (audit1719 PIN, v1801 §C+§D+ZGODOVINA+=ARCHIVE, v184 glava v1.183, v215 vnos v1.215, v216 vrstni red+R4b, v235 Ž2 indexOf) — branje obeh delov = byte-identičen izvorni dnevnik; (b)63 globalnih prek python enotnega vzorca: read('worklog.md') → + worklog-ARCHIVE.md, okna slice(0,400)→6000 (nov delovni vnos potisnil nadzorni-x — ista družina okna v263→…→v304), slice(0,320000)→600000 (v289–v295: okno zdaj sega čez delitev v1.304→pod v1.281); v169/v181 nepovezana okna povrnjena na400 (stranski učinek zamenjave, odkrit z review diffa).
- CI (trije cikli, vsak z novim vzorcem): 46159122406 ✗ (v235/v242/v272 okna400 — moj vnos potisnil nadzorni-x) → 46160340550 ✗ (v294: prvotni pregled bralcev z `head -8` je zakril65 bralcev dnevnika) → 46161521457 ✓ (tests + typecheck-prod + neon-smoke). Lokalno tsc0 + lint0; datotečni testi zeleni (baza lokalno ni na voljo — Prisma request napake so okoljske).
- PR #128 MERGED (7a355cb,2026-11-28T15:50:34Z): .eslint-cache higiena + DDL seznam + time-bomb issue13 + AuditLog odločitev (i) + delitev workloga +71 testov. main CI po mergeju ✓ 46161985718 (quality gate + sync + pages).
- FIGMA (2. poskus po reconnectu): get_team_projects spet Invalid scope (team123456789 iz linked credential; app explicitly: »Do not repeat this exact call«) — KONEC ponavljanja; edina delujoča pot je neposredni Figma file URL (22-znakovni key) → get_file/get_images. PWA ikone ostanejo (cloche, scripts/gen-pwa-icons.cjs/sharp), zamenjava bo CI-varna takrat ko bo vir na voljo.
- PREOSTANEK nespremenjen (B-razred, lastniško): preklic ghp_2Di4 (github.com/settings/tokens),4 DDL kliki (Shema migracije: receipt-display-policy, kds-ticket-sequence, kds-expo-fire, job-tip-points), Buildkite GitHub App (neon-smoke+sync,23. zaporedni fail), VERCEL_TOKEN_B64 (deploy-mode), OSS-11 znamka (Enterprise → Teme po znamki).

Task ID: v1.309.0-varnostni-a-regresija-odlocitev-i
Agent: glavni agent (Arena)
Task: Izvedba »odlično nadaljuj« — A paket + B regresija zaključena; odločitev (i)/(iii) delegirana in izvedena.

Work Log:
- PR #128 odprt (arena/848affa3-restaurantos → main): .eslint-cache higiena (02770e3) + docs/DDL-SEZNAM-PRODUKCIJA.md (72a52ab) + time-bomb popravek issue13 B3 (2c1648c). CI workflow_dispatch 46155161332 SUCCESS (neon-smoke 7 KNOWN/0 nepričakovanih, typecheck-prod, tests).
- DDL SEZNAM (docs/DDL-SEZNAM-PRODUKCIJA.md): 4 PENDING kliki (receipt-display-policy, kds-ticket-sequence, kds-expo-fire, job-tip-points — main+prod nimata → drift-check jih ne more videti, worklog »ŠE NI aplikiran« brez kasnejšega zapisa) + 7 CI anotiranih = VSI APLICIRANI (exception-reasons v1.107, settings-pending v1.103/107/108, allergen-truth v1.104, lot-governance v1.105, haccp-ops v1.109, cash-movements v1.108, stroski-kategorije v1.64+): drift = DROP/SET DATA TYPE »faza po DDL« (main shema še ni prevzela), NI klik; stare4 (payroll-surcharge-rates, equipment-maintenance, inventory-ean, documents) potrjeno brez drifta = usklajeni.
- REGRESIJA ODKRITA (CI 46154189685): tests/issue13-reservation-widget.test.ts:367 Expected 21 / Received 0 — time-bomb: B3 zakoreninjen date=2026-11-15 (živi API new Date() notri) postal preteklost po 15.11.2026; padel bi tudi na main (zadnji tečaj main 13.11). POPRAVEK 2c1648c: B3 → obstoječi dinamični DATE (jutri), enako kot C sklop. Pregled vseh drugih datumskih bomb v tests/: čisto (ostali so enotski s fiksnim now).
- OKOLJE: bun 1.4.5 prek npm (bun install padel 714× ConnectionClosed čez proxy), odvisnosti npm --no-package-lock, prisma generate prek PRISMA_SCHEMA_ENGINE_BINARY placeholder (binaries.prisma.sh nedostopen iz peskovnika), lokalno tsc 0 + lint 0 (delni node_modules dopolnjen).
- ODLOČITEV (i)/(iii) — lastnikova EKSPPLICITNA delegacija »naredi kot misliš da je prav« (NE tolmačenje nadaljevalnega ukaza; pogodba Task 58 spoštovana): (i) SPREJETO NEŠKODLJIVO. Razlogi: (1) +14/tek (CRON_DAILY_RAN 3 + LOGIN_* 5 + SCHEMA_MIGRATION_* 6) so legitemeni sistemoski dogodki, ne smeti; (2) EventLog družina (v243/v249/v239) je ŽE ustavljena (0 na vseh tekih) — glavni hrupni vir zaprt; (3) meja (iii) bi SKRIVALA resnične forenzične zapise (zlasti SCHEMA_MIGRATION_*) za zanemarljivo korist; (4) demo baza se redno resetira (20+ doslej) — rast je začasna. Kandidat (a) ZAPRT.
- READDIR (b): 24. RESET NI — bun 1.4.5 (ne 1.3.14), oživeli artefakti (public/img, src/lib/category-images.ts, src/app/api/route.ts) vsi ODSOTNI, worktree čist, db/ profil prazen.
- OSS-11/Figma: folder listing zavrnjen (Invalid scope tudi po reconnectu — povezava ne prejme folder scope); neposredni file_key deluje (get_file/get_images). Lastnik Figma datoteke še nima → PWA ikone OSTANEJO (cloche, scripts/gen-pwa-icons.cjs/sharp); logo.svg (Z znak) je osirotel (0 rabe v src/). Kasnejša zamenjava bo varna (testi v217/v219 varujejo le poti/manifest, ne vsebine PNG) — ko bo vir na voljo.
- PREOSTANEK (B-razred): preklic ghp_2Di4 (github.com/settings/tokens — lastnik), Buildkite neon-smoke+sync (23. zaporedni fail; odstranitev GitHub App če neuporabljen), VERCEL_TOKEN_B64 (diag pot deluje; vzrok padca deploy-mode v logih EOF nedostopen).

Task ID: v1.309.0-nadzorni-val-stabilnosti-x-zakljucek-pusha
Agent: glavni agent (Z.ai Code)
Task: Pospushna verifikacija vala v živo — dokaz sledi v CI/deployment/sync teku (obvezni dokaz implementacijskega vnosa).

Work Log:
- PUSH: 222131b porinjen (16bf77c..222131b, žeton seje izključno inline v push ukazu, remote ostaja anonimen; 108 datotek, 320 vstavkov, 307 brisanj, 0 novih datotek; sporočilna datoteka IZVEN repozitorija — lekcija incidenta v1.305.0 zadržana).
- CI (živo, GA — avtoritativna vrata) @ 222131b: 7/7 check-runov SUCCESS — build / tests / neon-smoke / typecheck-prod / sync / deploy / report-build-status. KLJUČNI DOKAZ: tests job ZELEN V PRVEM POSKUSU na sveži ci-fresh.db — »Ran 6168 tests across 290 files. [187.82s]« (enkrat, brez ponovnega teka) + 6168 pass + 0 fail + 137379 expect() calls; DETERMINIZEM: CI 137379 = lokalni 137373 + 14 diskovna − 8 readdir (zgodovina: v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367 / v1.307.0 137355 / v1.308.0 137367 / v1.309.0 137379; diskovna +14 KONSTANTNA; readdir/inode veja okoljska — CI −8 in lokalni +6 ISTEGA vala na obeh straneh 137367, 0 sprememb expect-kode, testov/datotek identični 6168/290). BUILDKITE informativno, NE naša infrastruktura: typecheck-prod (push) uspešna, tests (push) uspešna, neon-smoke (push) ❌ + sync (push) ❌ obstoječa padca (23. zaporedni HEAD, isti vzorec; GA neposredno prizadet).
- PRODUKCIJA: Vercel Git deployment → /api/health → 1.309.0 @ 222131b (status ok, mode cloud, postgresql, database connected, schema ok, latencyMs 286, 23:05:27Z).
- SYNC: GA sync job SUCCESS — log dokazuje »GitHub main: 222131b867c897845a688dba5f0a431bb4c1169e« = »GitLab main: 222131b867c897845a688dba5f0a431bb4c1169e« (identična SHA; štiristranska sinhronizacija ŽIVA: lokalno = GitHub = produkcija = GitLab mirror).
- ALARM CIKEL: tiho — CI zelen v prvem poskusu; #123 (Vercel OPS) ostaja edini odprti issue — B-razred za lastnika.
- VRATA POSPUSHNA: brez ponovnega teka (vrata vala so tekla PRED pushom: tsc 0 / lint 0 / ciljani 532/532 / varuhi 117/117 (v289–v295) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU / klasifikacija končna AuditLog 70 = 5 × 14 ČIST profil — tretji zaporedni čist +14 na sveži osnovi po 20. resetu — + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — peti zaporedni tek po resetu z 0) + seme celo + Counter 80 = 5 × 16; CI jih je neodvisno potrdil 7/7 s 6168/0/0).
- ŽETON ghp_2Di4 še veljaven (29. push: 222131b; ta zaključni = 30.) — lastnik naj ga prekliče po seji.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0 — dokazna osnova 9 × 14 + EventLog 0 na sedmih zaporednih tekih PRED 20. resetom; po resetu prvih pet tekov čistih: 2 × 14 → 3 × 14 → 4 × 14 → 5 × 14 + EventLog 0 na vseh petih) — odločitev ostaja LASTNIKOVA.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen, (b) readdir po morebitnem 24. resetu (trije indikatorji, štirje profili baze), (c) nova navodila; 0 produkcjske kode — samo prevez + worklog.
Task ID: v1.309.0-nadzorni-val-stabilnosti-x
Agent: glavni agent (Z.ai Code)
Task: Izvedba »nadaljuj« — 23. RESET NI (vsi trije indikatorji zeleni): (1) bun 1.4.4 (obnova po 20. resetu obstojna, rezerva bun-1.3.14-rezerva prisotna); (2) 0 oživelih artefaktov (public/img, src/lib/category-images.ts, src/app/api/route.ts vsi ODSOTNI, worktree čist, 0 nezasledženih datotek, issue74 revizija čista); (3) baza NEDOTAKNJENA — AuditLog 56 = 4 × 14 TOČNO (CRON 12 / LOGIN_FAILED 12 / RATE 4 / BOOTSTRAP 4 / KDS 8 / MANAGER_CALL 8 / HACCP 4 / RESERVATION 4 — točno stanje po TEK #1 v1.308.0, 0 novih pisateljev), EventLog 0, seme celo 1/4/12/14/3/1 + 4 naročila, Counter grn:GRN-20261110- 64 = 4 × 16. (a) lastnikova odločitev (i)/(iii) ostaja POGOJNA — »nadaljuj« je nadaljevalni ukaz, NE odločitev (pogodba Task 58); (c) brez novih navodil → NADZORNI VAL X (vzorec v1.296.0/v1.298.0/v1.300.0/…/v1.308.0). 0 produkcjske kode, 0 testnih sprememb — samo prevez 1.309.0 + worklog.

Work Log:
- IZHODIŠČE (živo): štiristransko @ 16bf77c (lokalno = GitHub origin/main; GitLab mirror iz GA sync joba v1.308.0 = 4e89f51; produkcija 1.308.0 cloud/postgresql @ 4e89f51); #123 edini odprt issue; alarm cikel tiho.
- 23. RESET — TRIJE INDIKATORJI (vsi zeleni, reset NI): (1) bun --version = 1.4.4; (2) 0 oživelih artefaktov (public/img, src/lib/category-images.ts, src/app/api/route.ts ODSOTNI, worktree čist); (3) baza NEDOTAKNJENA profil (AuditLog 56 = 4 × 14 — točno stanje zaključka v1.308.0, 0 novih pisateljev; EventLog 0; seme Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4; Counter grn:GRN-20261110- 64 = 4 × 16).
- PREVEZ 1.308.0 → 1.309.0 v ENEM PASU: (1) 61 Task ID vrh pinov → v1.309.0-nadzorni-val-stabilnosti-x; (2) 231 ravnih vrstic 1.308.0 → 1.309.0 (version.ts APP_VERSION 1.309.0 + compose restaurantos:1.309.0 + naslovi testov + expect pini — omejeni vzorci '1.308.0' / restaurantos:1.308.0 / verzija 1.308.0, rekonstruirani iz v1.308.0 diffa: 103 toBe + 69 compose + 26 dvojno-navedenih + 19 APP_VERSION + 14 naslovov testov); (3) 15 ubežnih mešanih 1\.308.0 → 1\.309.0 (oblika ohranjena — samo prva pika escapana); 0 citatov za zaščito (v216:508 navaja 1.304.0/1.292.0 — brez sevanja za OLD=1.308.0; 4 zgodovinski citati v1.299.0 živi; 3 okenske zgodovinske reference v1.306.0 — v295 naslov 6. pojav + v291 komentar-verigi — ZUNAJ sweep vzorcev, prezrte po zasnovi, historija ohranjena); skripta (git ls-files walk, worklog.md izključen, DRY-RUN preverba pred izvedbo): izpis točno 61/231/15/0/107 = pred-izmerjenim pričakovanjem; po-sweep: sweep-forme 0/0 + 3 zgodovinske reference ohranjene, nov pin v točno 61 datotekah; 107 datotek, 0 novih datotek, worklog.md s sweepom NEspremenjen.
- VRATA: tsc 0 / lint 0 / ciljani 532/532 (23 datotek, ZELENO v prvem poskusu — vnos na vrhu PRED ciljano po lekciji v1.302.0; 2123 expect, 9,01 s) / varuhi 117/117 (v289–v295, sedem datotek, 292 expect, 5,68 s — R4b okna 320000 držijo) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU (137373 expect, 6168 testov, 290 datotek, 186,16 s) — brez ponovnega teka.
- DETERMINIZEM expect: lokalni TEK #1 137373 = 137367 + 6 (readdir/inode veja okoljska — vrstni red zbiranja prestavljen, 0 sprememb expect-kode — lekcija v1.298.0; lokalni pas dokumentiran 137359–137373: vidi −8 (v1.308.0) / −2 (v1.306.0 TEK #2) / 0 (v1.303.0–v1.307.0 petkrat) / +6 (ta tek); ista veja CI −6/−12/−26), testov/datotek identični 6168/290; pričakovana CI veja: 137373 + 14 diskovna − readdir (zgodovina v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367 / v1.307.0 137355 / v1.308.0 137367; diskovna +14 konstantna).
- KLASIFIKACIJA (po TEK #1): AuditLog 70 = 5 × 14 TOČNO (sestava CRON_DAILY_RAN 15 = 5 × 3 + LOGIN_FAILED 15 = 5 × 3 + LOGIN_RATE_LIMITED 5 + LOGIN_BOOTSTRAP_USED 5 = 5 × 5 prijava + SCHEMA_MIGRATION_KDS_STATIONS 10 + SCHEMA_MIGRATION_MANAGER_CALL 10 + SCHEMA_MIGRATION_HACCP_OPS 5 + SCHEMA_MIGRATION_RESERVATION_WIDGET 5 = 5 × 6 DDL; tretji zaporedni čist +14 na sveži osnovi po 20. resetu — 4 × 14 → 5 × 14 brez odstopkov) + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — PETI zaporedni tek po resetu z 0) + seme celo (Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4) + Counter grn:GRN-20261110- 80 = 5 × 16 živ dnevni (0 → 16 → 32 → 48 → 64 → 80). ODLOČITVENI PAKET (a): po 20. resetu števec teče znova — prvih pet tekov čistih (2 × 14 → 3 × 14 → 4 × 14 → 5 × 14 + EventLog 0 na vseh petih).
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen; (b) readdir po morebitnem 24. resetu (trije indikatorji, štirje profili baze); (c) nova lastnikova navodila.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4 po seji, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0).
Task ID: v1.308.0-nadzorni-val-stabilnosti-ix-zakljucek-pusha
Agent: glavni agent (Z.ai Code)
Task: Pospushna verifikacija vala v živo — dokaz sledi v CI/deployment/sync teku (obvezni dokaz implementacijskega vnosa).

Work Log:
- PUSH: 4e89f51 porinjen (7560a6f..4e89f51, žeton seje izključno inline v push ukazu, remote ostaja anonimen; 108 datotek, 320 vstavkov, 307 brisanj, 0 novih datotek; sporočilna datoteka IZVEN repozitorija — lekcija incidenta v1.305.0 zadržana).
- CI (živo, GA — avtoritativna vrata) @ 4e89f51: 7/7 check-runov SUCCESS — build / tests / neon-smoke / typecheck-prod / sync / deploy / report-build-status. KLJUČNI DOKAZ: tests job ZELEN V PRVEM POSKUSU na sveži ci-fresh.db — »Ran 6168 tests across 290 files. [169.66s]« (enkrat, brez ponovnega teka) + 6168 pass + 0 fail + 137367 expect() calls; DETERMINIZEM: CI 137367 = lokalni 137359 + 14 diskovna − 6 readdir (zgodovina: v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367 / v1.307.0 137355 / v1.308.0 137367; diskovna +14 KONSTANTNA; readdir/inode veja okoljska — CI −6 in lokalni −8 ISTEGA vala, 0 sprememb expect-kode, testov/datotek identični 6168/290). BUILDKITE informativno, NE naša infrastruktura: typecheck-prod (push) uspešna, tests (push) uspešna, neon-smoke (push) ❌ + sync (push) ❌ obstoječa padca (22. zaporedni HEAD, isti vzorec; GA neposredno prizadet).
- PRODUKCIJA: Vercel Git deployment → /api/health → 1.308.0 @ 4e89f51 (status ok, mode cloud, postgresql, database connected, schema ok, latencyMs 273, 22:44:39Z).
- SYNC: GA sync job SUCCESS — log dokazuje »GitHub main: 4e89f51a3f994df1f248cfcc165e910a59f1fba8« = »GitLab main: 4e89f51a3f994df1f248cfcc165e910a59f1fba8« (identična SHA; štiristranska sinhronizacija ŽIVA: lokalno = GitHub = produkcija = GitLab mirror).
- ALARM CIKEL: tiho — CI zelen v prvem poskusu; #123 (Vercel OPS) ostaja edini odprti issue — B-razred za lastnika.
- VRATA POSPUSHNA: brez ponovnega teka (vrata vala so tekla PRED pushom: tsc 0 / lint 0 / ciljani 532/532 / varuhi 117/117 (v289–v295) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU / klasifikacija končna AuditLog 56 = 4 × 14 ČIST profil — drugi zaporedni čist +14 na sveži osnovi po 20. resetu — + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — četrti zaporedni tek po resetu z 0) + seme celo + Counter 64 = 4 × 16; CI jih je neodvisno potrdil 7/7 s 6168/0/0).
- ŽETON ghp_2Di4 še veljaven (27. push: 4e89f51; ta zaključni = 28.) — lastnik naj ga prekliče po seji.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0 — dokazna osnova 9 × 14 + EventLog 0 na sedmih zaporednih tekih PRED 20. resetom; po resetu štirje teki čisti: 2 × 14 → 3 × 14 → 4 × 14 + EventLog 0 na vseh) — odločitev ostaja LASTNIKOVA.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen, (b) readdir po morebitnem 23. resetu (trije indikatorji, štirje profili baze), (c) nova navodila; 0 produkcjske kode — samo prevez + worklog.
Task ID: v1.308.0-nadzorni-val-stabilnosti-ix
Agent: glavni agent (Z.ai Code)
Task: Izvedba »odlično nadaljuj« — 22. RESET NI (vsi trije indikatorji zeleni): (1) bun 1.4.4 (obnova po 20. resetu obstojna, rezerva bun-1.3.14-rezerva prisotna); (2) 0 oživelih artefaktov (public/img, src/lib/category-images.ts, src/app/api/route.ts vsi ODSOTNI, worktree čist, 0 nezasledženih datotek, issue74 revizija čista); (3) baza NEDOTAKNJENA — AuditLog 42 = 3 × 14 TOČNO (CRON 9 / LOGIN_FAILED 9 / RATE 3 / BOOTSTRAP 3 / KDS 6 / MANAGER_CALL 6 / HACCP 3 / RESERVATION 3 — točno stanje po TEK #1 v1.307.0, 0 novih pisateljev), EventLog 0, seme celo 1/4/12/14/3/1 + 4 naročila, Counter grn:GRN-20261110- 48 = 3 × 16. (a) lastnikova odločitev (i)/(iii) ostaja POGOJNA — »odlično nadaljuj« je potrditveni/nadaljevalni ukaz, NE odločitev (pogodba Task 58); (c) brez novih navodil → NADZORNI VAL IX (vzorec v1.296.0/v1.298.0/v1.300.0/…/v1.307.0). 0 produkcjske kode, 0 testnih sprememb — samo prevez 1.308.0 + worklog.

Work Log:
- IZHODIŠČE (živo): štiristransko @ 7560a6f (lokalno = GitHub origin/main = GitLab mirror iz GA sync joba v1.307.0; produkcija 1.307.0 cloud/postgresql @ 3565aa3); #123 edini odprt issue; alarm cikel tiho.
- 22. RESET — TRIJE INDIKATORJI (vsi zeleni, reset NI): (1) bun --version = 1.4.4; (2) 0 oživelih artefaktov (public/img, src/lib/category-images.ts, src/app/api/route.ts ODSOTNI, worktree čist); (3) baza NEDOTAKNJENA profil (AuditLog 42 = 3 × 14 — točno stanje zaključka v1.307.0, 0 novih pisateljev; EventLog 0; seme Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4; Counter grn:GRN-20261110- 48 = 3 × 16).
- PREVEZ 1.307.0 → 1.308.0 v ENEM PASU: (1) 61 Task ID vrh pinov → v1.308.0-nadzorni-val-stabilnosti-ix; (2) 231 ravnih vrstic 1.307.0 → 1.308.0 (version.ts APP_VERSION 1.308.0 + compose restaurantos:1.308.0 + naslovi testov + expect pini — omejeni vzorci '1.307.0' / restaurantos:1.307.0 / verzija 1.307.0, rekonstruirani iz v1.307.0 diffa: 103 toBe + 69 compose + 26 dvojno-navedenih + 19 APP_VERSION + 14 naslovov testov); (3) 15 ubežnih mešanih 1\.307.0 → 1\.308.0 (oblika ohranjena — samo prva pika escapana); 0 citatov za zaščito (v216:508 navaja 1.304.0/1.292.0 — brez sevanja za OLD=1.307.0; 4 zgodovinski citati v1.299.0 živi; 3 okenske zgodovinske reference v1.306.0 — v295 naslov 6. pojav + v291 komentar-verigi — ZUNAJ sweep vzorcev, prezrte po zasnovi, historija ohranjena); skripta (git ls-files walk, worklog.md izključen, DRY-RUN preverba pred izvedbo): izpis točno 61/231/15/0/107 = pred-izmerjenim pričakovanjem; po-sweep: sweep-forme 0/0 + 3 zgodovinske reference ohranjene, nov pin v točno 61 datotekah; 107 datotek, 0 novih datotek, worklog.md s sweepom NEspremenjen.
- VRATA: tsc 0 / lint 0 / ciljani 532/532 (23 datotek, ZELENO v prvem poskusu — vnos na vrhu PRED ciljano po lekciji v1.302.0; 2123 expect, 8,51 s) / varuhi 117/117 (v289–v295, sedem datotek, 292 expect, 5,36 s — R4b okna 320000 držijo) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU (137359 expect, 6168 testov, 290 datotek, 193,41 s) — brez ponovnega teka.
- DETERMINIZEM expect: lokalni TEK #1 137359 = 137367 − 8 (readdir/inode veja okoljska — vrstni red zbiranja prestavljen, 0 sprememb expect-kode — lekcija v1.298.0; prejšnjih PET zaporednih tekov z 137367: v1.303.0 / v1.304.0 / v1.305.0 / v1.306.0 TEK #1 / v1.307.0; odmik −8 znotraj dokumentiranega pasu — ista veja je CI že videla kot −8/−12/−26), testov/datotek identični 6168/290; pričakovana CI veja: 137359 + 14 diskovna − readdir (zgodovina v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367 / v1.307.0 137355; diskovna +14 konstantna).
- KLASIFIKACIJA (po TEK #1): AuditLog 56 = 4 × 14 TOČNO (sestava CRON_DAILY_RAN 12 = 4 × 3 + LOGIN_FAILED 12 = 4 × 3 + LOGIN_RATE_LIMITED 4 + LOGIN_BOOTSTRAP_USED 4 = 4 × 5 prijava + SCHEMA_MIGRATION_KDS_STATIONS 8 + SCHEMA_MIGRATION_MANAGER_CALL 8 + SCHEMA_MIGRATION_HACCP_OPS 4 + SCHEMA_MIGRATION_RESERVATION_WIDGET 4 = 4 × 6 DDL; drugi zaporedni čist +14 na sveži osnovi po 20. resetu — 3 × 14 → 4 × 14 brez odstopkov) + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — ČETRTI zaporedni tek po resetu z 0) + seme celo (Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4) + Counter grn:GRN-20261110- 64 = 4 × 16 živ dnevni (0 → 16 → 32 → 48 → 64). ODLOČITVENI PAKET (a): po 20. resetu števec teče znova — prvi štirje teki čisti (2 × 14 → 3 × 14 → 4 × 14 + EventLog 0 na vseh štirih).
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen; (b) readdir po morebitnem 23. resetu (trije indikatorji, štirje profili baze); (c) nova lastnikova navodila.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4 po seji, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0).
Task ID: v1.307.0-nadzorni-val-stabilnosti-viii-zakljucek-pusha
Agent: glavni agent (Z.ai Code)
Task: Pospushna verifikacija vala v živo — dokaz sledi v CI/deployment/sync teku (obvezni dokaz implementacijskega vnosa).

Work Log:
- PUSH: 3565aa3 porinjen (d52fb9b..3565aa3, žeton seje izključno inline v push ukazu, remote ostaja anonimen; 108 datotek, 320 vstavkov, 307 brisanj, 0 novih datotek; sporočilna datoteka IZVEN repozitorija — lekcija incidenta v1.305.0 zadržana; prikaz commit vrstice pokazal artefakt »ain 3565aa3« — znan PRIKAZNI artefakt po LEKCIJI O PRIKAZU v1.295.0, sporočilo po bajtih celo 3547 B).
- CI (živo, GA — avtoritativna vrata) @ 3565aa3: 7/7 check-runov SUCCESS — build / tests / neon-smoke / typecheck-prod / sync / deploy / report-build-status. KLJUČNI DOKAZ: tests job ZELEN V PRVEM POSKUSU na sveži ci-fresh.db — »Ran 6168 tests across 290 files. [165.94s]« + 6168 pass + 0 fail + 137355 expect() calls; DETERMINIZEM: CI 137355 = lokalni 137367 + 14 diskovna − 26 readdir (zgodovina: v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367 / v1.307.0 137355; diskovna +14 KONSTANTNA; readdir/inode veja okoljska — opazovanje razširjeno 8–12 → do 26, brez sprememb expect-kode, testov/datotek identični 6168/290; lokalni 137367 ČETRTIČ zapored identičen). BUILDKITE informativno, NE naša infrastruktura: poznana obstoječa padca neon-smoke + sync (push) — 21. HEAD, isti vzorec; GA neposredno prizadet.
- PRODUKCIJA: Vercel Git deployment → /api/health → 1.307.0 @ 3565aa3 (status ok, mode cloud, postgresql, database connected, schema ok, latencyMs 331, 22:07:27Z).
- SYNC: GA sync job SUCCESS — log dokazuje »GitHub main: 3565aa387e7cf31f7ff40ea7a59a2b7f8a499bc3« = »GitLab main: 3565aa387e7cf31f7ff40ea7a59a2b7f8a499bc3« (identična SHA; štiristranska sinhronizacija ŽIVA: lokalno = GitHub = produkcija = GitLab mirror).
- ALARM CIKEL: tiho — CI zelen v prvem poskusu; #123 (Vercel OPS) ostaja edini odprti issue — B-razred za lastnika.
- VRATA POSPUSHNA: brez ponovnega teka (vrata vala so tekla PRED pushom: tsc 0 / lint 0 / ciljani 532/532 / varuhi 117/117 (v289–v295) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU / klasifikacija končna AuditLog 42 = 3 × 14 ČIST profil — prvi čist +14 na sveži osnovi po 20. resetu — + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — tretji zaporedni tek po resetu z 0) + seme celo + Counter 48 = 3 × 16; CI jih je neodvisno potrdil 7/7 s 6168/0/0).
- ŽETON ghp_2Di4 še veljaven (25. push: 3565aa3; ta zaključni = 26.) — lastnik naj ga prekliče po seji.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0 — dokazna osnova 9 × 14 + EventLog 0 na sedmih zaporednih tekih PRED 20. resetom; po resetu trije teki čisti: 2 × 14 → 3 × 14 + EventLog 0) — odločitev ostaja LASTNIKOVA.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen, (b) readdir po morebitnem 22. resetu (trije indikatorji, štirje profili baze), (c) nova navodila; 0 produkcjske kode — samo prevez + worklog.
Task ID: v1.307.0-nadzorni-val-stabilnosti-viii
Agent: glavni agent (Z.ai Code)
Task: Izvedba »nadaljuj kjer si ostal« — 21. RESET NI (vsi trije indikatorji zeleni): (1) bun 1.4.4 (obnova po 20. resetu obstojna; rezerva bun-1.3.14-rezerva prisotna); (2) 0 oživelih artefaktov (worktree čist, 0 nezasledženih datotek, issue74 revizija čista); (3) baza NEDOTAKNJENA — AuditLog 28 = 2 × 14 TOČNO (stanje zaključka v1.306.0, ni novih tekov), EventLog 0, seme celo 1/4/12/14/3/1 + 4 naročila, Counter grn:GRN-20261110- 32 = 2 × 16. (a) lastnikova odločitev (i)/(iii) ostaja POGOJNA — nadaljevalni ukaz NE odločitev (pogodba Task 58); (c) brez novih navodil → NADZORNI VAL IX (vzorec v1.296.0/…/v1.306.0). 0 produkcjske kode — samo prevez 1.307.0 + worklog.

Work Log:
- IZHODIŠČE (živo): štiristransko @ d52fb9b (lokalno = GitHub origin/main = GitLab mirror iz GA sync joba v1.306.0; produkcija 1.306.0 cloud/postgresql @ 398c30e); #123 edini odprt issue; alarm cikel tiho.
- 21. RESET — TRIJE INDIKATORJI (vsi zeleni, reset NI): (1) bun --version = 1.4.4; (2) 0 oživelih artefaktov; (3) baza NEDOTAKNJENA profil (AuditLog 28 = 2 × 14 — CRON_DAILY_RAN 6 / LOGIN_FAILED 6 / LOGIN_RATE_LIMITED 2 / LOGIN_BOOTSTRAP_USED 2 / KDS_STATIONS 4 / MANAGER_CALL 4 / HACCP_OPS 2 / RESERVATION_WIDGET 2 = točno stanje po TEK #2 v1.306.0, 0 novih pisateljev; EventLog 0; seme Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4; Counter 32 = 2 × 16).
- PREVEZ 1.306.0 → 1.307.0 v ENEM PASU: (1) 61 Task ID vrh pinov → v1.307.0-nadzorni-val-stabilnosti-viii; (2) 231 ravnih vrstic 1.306.0 → 1.307.0 (version.ts APP_VERSION 1.307.0 + compose restaurantos:1.307.0 + naslovi testov + expect pini); (3) 15 ubežnih mešanih 1\.306.0 → 1\.307.0 (oblika ohranjena); 0 citatov za zaščito (v216:508 navaja 1.304.0 — brez sevanja; 4 zgodovinski citati v1.299.0 živi; 3 NOVE okenske zgodovinske reference v1.306.0 — v295 naslov »6. pojav« + v291 komentar-verigi — ZUNAJ sweep patternov, prezrte po zasnovi, historija ohranjena); skripta: izpis točno 61/231/15/0/107 = pred-izmerjenim pričakovanjem; po-sweep: sweep-forme 0/0 + 3 zgodovinske reference ohranjene, nov pin v točno 61 datotekah; 107 datotek, 0 novih datotek, worklog.md s sweepom NEspremenjen.
- VRATA: tsc 0 / lint 0 / ciljani 532/532 (23 datotek, ZELENO v prvem poskusu — vnos na vrhu PRED ciljano po lekciji v1.302.0) / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU (137367 expect, 6168 testov, 290 datotek, 183,23 s); varuhi 117/117 (v289–v295, sedem datotek).
- DETERMINIZEM expect: lokalni TEK #1 137367 (ČETRTIČ zapored identičen = v1.303.0/v1.304.0/v1.305.0 lokalni; prevez vrstnega reda zbiranja ni prestavil), testov/datotek identični 6168/290; pričakovana CI veja: 137367 + 14 diskovna − readdir (zgodovina v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367).
- KLASIFIKACIJA (po TEK #1): AuditLog 42 = 3 × 14 TOČNO (sestava CRON_DAILY_RAN 9 = 3 × 3 + LOGIN_FAILED 9 = 3 × 3 + LOGIN_RATE_LIMITED 3 + LOGIN_BOOTSTRAP_USED 3 = 3 × 5 prijava + SCHEMA_MIGRATION_KDS_STATIONS 6 + SCHEMA_MIGRATION_MANAGER_CALL 6 + SCHEMA_MIGRATION_HACCP_OPS 3 + SCHEMA_MIGRATION_RESERVATION_WIDGET 3 = 3 × 6 DDL; prvi čist +14 na sveži osnovi po 20. resetu — 2 × 14 → 3 × 14 brez odstopkov) + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — tretji zaporedni tek po resetu z 0) + seme celo (Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4) + Counter grn:GRN-20261110- 48 = 3 × 16 živ dnevni (0 → 16 → 32 → 48). ODLOČITVENI PAKET (a): po 20. resetu števec teče znova — prvi tek po resetu čist.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen; (b) readdir po morebitnem 22. resetu (trije indikatorji, štirje profili baze); (c) nova lastnikova navodila.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4 po seji, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.306.0).
Task ID: v1.306.0-nadzorni-val-stabilnosti-vii-zakljucek-pusha
Agent: glavni agent (Z.ai Code)
Task: Pospushna verifikacija vala v živo — dokaz sledi v CI/deployment/sync teku (obvezni dokaz implementacijskega vnosa).

Work Log:
- PUSH: 398c30e porinjen (570477f..398c30e, žeton seje izključno inline v push ukazu, remote ostaja anonimen; commit nosi cel val + obnovo po 20. resetu — 108 datotek, 354 vstavkov, 333 brisanj, 0 novih datotek; lekcija incidenta v1.305.0 UPORABLJENA: sporočilna datoteka tokrat IZVEN repozitorija (/home/z), 0 onesnaženja commita; prikaz commit vrstice je pokazal artefakt »ain 398c30e« — znan PRIKAZNI artefakt po LEKCIJI O PRIKAZU v1.295.0, sporočilo po bajtih celo).
- CI (živo, GA — avtoritativna vrata) @ 398c30e: 7/7 check-runov SUCCESS — build / tests / neon-smoke / typecheck-prod / sync / deploy / report-build-status. KLJUČNI DOKAZ: tests job ZELEN V PRVEM POSKUSU na sveži ci-fresh.db — »Ran 6168 tests across 290 files. [162.75s]« + 6168 pass + 0 fail + 137367 expect() calls; DETERMINIZEM: CI 137367 = lokalni TEK #2 137365 + 14 diskovna − 12 readdir (zgodovina: v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373 / v1.306.0 137367; diskovna +14 konstantna; readdir/inode veja okoljska; testov/datotek identični 6168/290). BUILDKITE informativno, NE naša infrastruktura: typecheck-prod (push) uspešna, tests (push) uspešna, neon-smoke (push) ❌ + sync (push) ❌ obstoječa padca (20. zaporedni HEAD, isti vzorec; GA neposredno prizadet).
- PRODUKCIJA: Vercel Git deployment → /api/health → 1.306.0 @ 398c30e (status ok, mode cloud, postgresql, database connected, schema ok, latencyMs 275, 21:22:29Z).
- SYNC: GA sync job SUCCESS — log dokazuje »GitHub main: 398c30ead8862d66111aeae67f7ed96e2965f1d3« = »GitLab main: 398c30ead8862d66111aeae67f7ed96e2965f1d3« (identična SHA; štiristranska sinhronizacija ŽIVA: lokalno = GitHub = produkcija = GitLab mirror).
- ALARM CIKEL: tiho — CI zelen v prvem poskusu; #123 (Vercel OPS) ostaja edini odprti issue — B-razred za lastnika.
- VRATA POSPUSHNA: brez ponovnega teka (vrata vala so tekla PRED pushom: tsc 0 / lint 0 / ciljani 532/532 / varuhi 117/117 po okenski vzdržbi / URADNI TEK #1 6164/3/1 → mehanični popravek → TEK #2 6165/3/0 ZELEN / klasifikacija končna AuditLog 28 = 2 × 14 ČIST profil na sveži osnovi + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — oba teka po resetu z 0) + seme celo + Counter 32 = 2 × 16; CI jih je neodvisno potrdil 7/7 s 6168/0/0).
- ŽETON ghp_2Di4 še veljaven (23. push: 398c30e; ta zaključni = 24.) — lastnik naj ga prekliče po seji.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.305.0 — dokazna osnova 9 × 14 + EventLog 0 na sedmih zaporednih tekih PRED 20. resetom; po resetu prva dva teka čista 2 × 14); odločitev ostaja LASTNIKOVA.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen in posodobljen, (b) readdir po morebitnem 21. resetu (trije indikatorji, štirje profili baze; R4b okno 180000, okenska družina zdaj na 320000 — naslednja vzdržba šele ob naslednjem prekoračenju), (c) nova lastnikova navodila.
- 0 produkcjske kode — obnova bun + reseed + prevez + okenska vzdržba + worklog.

Task ID: v1.306.0-nadzorni-val-stabilnosti-vii
Agent: glavni agent (Z.ai Code)
Task: Izvedba »nadaljuj kjer si ostal« — A-kandidat (b) se je AKTIVIRAL: 20. RESET peskovnika potrjen (vzorec 13. reseta): bun nazaj na pokvarjeno izvorno sliko 1.3.14 (nadgradnja 1.4.4 + rezerva izbrisani), 0 oživelih artefaktov, baza PRAZNA profil. Obnova + NADZORNI VAL VIII (vzorec v1.299.0 za obnovo + v1.296.0/…/v1.305.0 za nadzorni val). (a) lastnikova odločitev (i)/(iii) ostaja POGOJNA — »nadaljuj kjer si ostal« je nadaljevalni ukaz, NE odločitev (pogodba Task 58); (c) brez novih lastnikovih navodil. 0 produkcjske kode — obnova bun + reseed + prevez 1.306.0 + worklog.

Work Log:
- IZHODIŠČE (živo): štiristransko @ 570477f (lokalno = GitHub origin/main = GitLab mirror iz GA sync joba v1.305.0; produkcija 1.305.0 cloud/postgresql @ 3c75490); #123 edini odprt issue; alarm cikel tiho.
- 20. RESET — TRIJE INDIKATORJI (vzorec 13. reseta, vsi preverjeni): (1) bun --version = 1.3.14 — izvorna slika, nadgradnja 1.4.4 + rezerva izbrisani (trivialen skript preživi; dokumentirana okvara je kolekcijska/NAPI-vezana v teku — v280 Č1; pri 12. resetu 2 poloma teka z 194 manjkajočimi testi); (2) OŽIVELIH ARTEFAKTOV NI — public/img/, src/lib/category-images.ts, src/app/api/route.ts vsi ODSOTNI, worktree čist, 0 nezasledženih datotek (issue74 revizija čista); (3) BAZA = PRAZNA profil (tretji dokumentiran profil, enak 13. resetu): shema ohranjena, vse jedrne tabele 0 (AuditLog 0, EventLog 0, Counter prazen, seme 0) — NE onežena (12.), NE nedotaknjena (ne-reset seje). Štirje profili baze ostajajo popolnoma dokumentirani.
- OBNOVA (dokumentirana rezervna pot, vzorec 7.–13. reseta): bun 1.4.4 prek npm registry tarballa @oven/bun-linux-x64@1.4.4 → oven-bun-linux-x64-1.4.4.tgz 52.418.437 B (TOČNO dokumentirana velikost) → binarna v package/bin/bun (POT po lekciji 12. reseta) → /usr/local/bin/bun + rezerva /usr/local/bin/bun-1.3.14-rezerva; bunx symlink cel; z-ai + agent-browser global povezave reset preživele; bun --version = 1.4.4 po obnovitvi; tarball + razpakirana vsebina izbrisani (izven repozitorija, /home/z — brez onesnaženja delovnega drevesa). RESEED standardnega stanja: bun run db:seed (1 lokacija / 4 zaposleni / 12 artiklov / 14 miz / 3 zaloga / 1 rezervacija) + scripts/seed-demo-orders.ts (4 naročila KDS profil) — sveža osnova: AuditLog 0, EventLog 0, Counter prazen, seme 1/4/12/14/3/1 + 4 naročila; drevo čisto po reseedu.
- PREVEZ 1.305.0 → 1.306.0 v ENEM PASU: (1) 61 Task ID vrh pinov → v1.306.0-nadzorni-val-stabilnosti-vii; (2) 231 ravnih vrstic 1.305.0 → 1.306.0 (version.ts APP_VERSION 1.306.0 + compose restaurantos:1.306.0 + naslovi testov + expect pini); (3) 15 ubežnih mešanih 1\.305.0 → 1\.306.0 (oblika ohranjena); 0 citatov za zaščito (v216:508 komentar navaja 1.304.0 — za OLD=1.305.0 ni sevanja; 4 zgodovinski citati v1.299.0 še vedno živi); skripta: izpis točno 61/231/15/0/107 = pred-izmerjenim pričakovanjem; po-sweep: preostanek 0/0, nov pin v točno 61 datotekah; 107 datotek, 0 novih datotek, worklog.md s sweepom NEspremenjen.
- OKENSKA VZDRŽBA (6. pojavev družine v263→v278→v285→v292→v304→v291): URADNI TEK #1 je prvič zadel padec v291 Ç3a (ciljana 23 datotek v291 NE vključuje, zato padec šele pri polnem teku) — rast workloga čez trije valovi (~33k: v1.304.0 zaključek + v1.305.0 oba vnosa + v1.306.0 vnos) je potisnila Ç3a pin '77 = 7×11' (@165087) čez okno 160000 (od v1.298.0); MEHANIČEN popravek po pogodbi v295 Ç2a — dvig DRUŽINSKI: šest varuhov (v289/v290/v291/v292/v293/v294) vseh 19 slice(0, 160000) → 320000 + v295 Ç2a pin toContain → 'slice(0, 320000)' + negacija → not.toContain('slice(0, 160000)') + naslov posodobljen (6. pojav, 19 pinov) + komentar-veriga v v291 Ç3a dopolnjena (zgodovina v1.293.0/v1.295.0/v1.298.0 ohranjena); pini na ISTIH nizih (vzorec v295 Ç2c); 7 datotek, okno podvojeno po konvenciji LEKCIJE razširitev 2; varuhi po dvigu 117/117 ZELENO; v295 sam se NE preverja (negacija ne sme biti samo-referenčna).
- VRATA: tsc 0 / lint 0 / ciljani 532/532 (23 datotek, ZELENO v prvem poskusu — vnos na vrhu PRED ciljano po lekciji v1.302.0) / URADNI TEK #1 6164/3/1 — edini padec v291 Ç3a (6. pojavev okenske družine, zgoraj) → mehanični popravek → URADNI TEK #2 6165/3/0 ZELEN (137365 expect, 6168 testov, 290 datotek, 188,49 s); varuhi 117/117.
- DETERMINIZEM expect: lokalni TEK #1 137367 (TRETJIČ zapored identičen) → TEK #2 137365 (−2) — readdir/inode veja zašla ob dvigu oken (vrstni red zbiranja prestavljen, 0 sprememb expect-kode — lekcija v1.298.0: veja okoljska); testov/datotek identični 6168/290; pričakovana CI veja: diskovna +14 ± readdir.
- KLASIFIKACIJA (po TEK #1 + TEK #2 — SVEŽA OSNOVA po 20. resetu, števec od 0): AuditLog 28 = 2 × 14 TOČNO (sestava CRON_DAILY_RAN 6 = 2 × 3 + LOGIN_FAILED 6 = 2 × 3 + LOGIN_RATE_LIMITED 2 = 2 × 1 + LOGIN_BOOTSTRAP_USED 2 = 2 × 1 = 2 × 5 prijava + SCHEMA_MIGRATION_KDS_STATIONS 4 = 2 × 2 + SCHEMA_MIGRATION_MANAGER_CALL 4 = 2 × 2 + SCHEMA_MIGRATION_HACCP_OPS 2 = 2 × 1 + SCHEMA_MIGRATION_RESERVATION_WIDGET 2 = 2 × 1 = 2 × 6 DDL; +14/tek čist vzorec se nadaljuje na sveži osnovi — prva dva teka po 20. resetu čista) + EventLog 0 (družina v243/v249/v239 OSTAJA ustavljena — oba teka po resetu z 0) + seme celo (Location 1 / Employee 4 / MenuItem 12 / Table 14 / InventoryItem 3 / Reservation 1 / Order 4) + Counter grn:GRN-20261110- 32 = 2 × 16 živ dnevni (0 → 16 → 32; pooblaščen vzorec). ODLOČITVENI PAKET (a): dokazna osnova PRED resetom ostaja zbrana (9 × 14 + EventLog 0 na sedmih zaporednih tekih); po 20. resetu se števec znova — prva dva teka čista.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen (dokazna osnova 9 × 14 + EventLog 0 na sedmih zaporednih tekih pred resetom ostaja zbrana; po resetu se števec testa znova); (b) readdir po morebitnem 21. resetu (trije indikatorji, štirje profili baze; R4b okno 180000); (c) nova lastnikova navodila.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4 po seji, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/…/v1.305.0).

Task ID: v1.305.0-nadzorni-val-stabilnosti-vi-zakljucek-pusha
Agent: glavni agent (Z.ai Code)
Task: Pospushna verifikacija vala v živo — dokaz sledi v CI/deployment/sync teku (obvezni dokaz implementacijskega vnosa).

Work Log:
- PUSH: 3c75490 porinjen (ee5f3a1..3c75490, žeton seje izključno inline v push ukazu, remote ostaja anonimen; commit nosi cel val — 108 datotek, 321 vstavkov, 307 brisanj, 0 novih datotek; VMESEN incident: prvi commit 654baf3 je po pomoti vseboval začasno sporočilno datoteko (109/322+) — POPRAVLJENO z amendom PRED pushom, končna statistika točno 108/321/307, sporočilo po bajtih celo (2553 bajtov, ena vrstica); prikaz commit vrstice je pokazal artefakt »ain 3c75490« — znan PRIKAZNI artefakt po LEKCIJI O PRIKAZU v1.295.0).
- CI (živo, GA — avtoritativna vrata) @ 3c75490: 7/7 check-runov SUCCESS — build / tests / neon-smoke / typecheck-prod / sync / deploy / report-build-status. KLJUČNI DOKAZ: tests job ZELEN V PRVEM POSKUSU na sveži ci-fresh.db — »Ran 6168 tests across 290 files. [173.27s]« + 6168 pass + 0 fail + 137373 expect() calls; DETERMINIZEM: CI 137373 = lokalni TEK #1 137367 + 14 diskovna − 8 readdir — enaka vrednost kot v1.304.0 CI (v1.300.0 137379 / v1.301.0 137367 / v1.302.0 137379 / v1.303.0 137379 / v1.304.0 137373 / v1.305.0 137373; diskovna +14 konstantna; readdir/inode veja okoljska; testov/datotek identični 6168/290). BUILDKITE informativno, NE naša infrastruktura: typecheck-prod (push) uspešna, tests (push) uspešna, neon-smoke (push) ❌ + sync (push) ❌ obstoječa padca (19. zaporedni HEAD, isti vzorec; GA neposredno prizadet); check-runov skupaj 11.
- PRODUKCIJA: Vercel Git deployment → /api/health → 1.305.0 @ 3c75490 (status ok, mode cloud, postgresql, database connected, schema ok, latencyMs 283, 20:45:18Z).
- SYNC: GA sync job SUCCESS — log dokazuje »GitHub main: 3c7549056fabf1c77a5506e348e187757897b775« = »GitLab main: 3c7549056fabf1c77a5506e348e187757897b775« (identična SHA; štiristranska sinhronizacija ŽIVA: lokalno = GitHub = produkcija = GitLab mirror).
- ALARM CIKEL: tiho — CI zelen v prvem poskusu; #123 (Vercel OPS) ostaja edini odprti issue — B-razred za lastnika.
- VRATA POSPUSHNA: brez ponovnega teka (vrata vala so tekla PRED pushom: tsc 0 / lint 0 / ciljani 532/532 / URADNI TEK #1 6165/3/0 ZELEN V PRVEM POSKUSU / klasifikacija končna AuditLog 126 = 9 × 14 ČIST profil + EventLog 0 (družina v243/v249/v239 ostaja ustavljena — sedmi zaporedni tek z 0) + 0 mrtvih števcev + seme celo; CI jih je neodvisno potrdil 7/7 s 6168/0/0).
- ŽETON ghp_2Di4 še veljaven (21. push: 3c75490; ta zaključni = 22.) — lastnik naj ga prekliče po seji.
- AKCIJA ZA LASTNIKA (B-razred): (1) preklic žetona ghp_2Di4, (2) VERCEL_TOKEN_B64 #123, (3) OSS-11, (4) Buildkite neon-smoke+sync, (5) odločitev o preostanku (i)/(iii) po ODLOČITVENEM PAKETU (v1.301.0, posodobljen v1.302.0/v1.303.0/v1.304.0/v1.305.0 — dokazna osnova 9 × 14 + EventLog 0 na SEDMIH zaporednih tekih); odločitev ostaja LASTNIKOVA.
- NASLEDNJI A-KANDIDAT: (a) lastnikova odločitev (i)/(iii) — paket pripravljen in posodobljen (9 × 14 + EventLog 0 na sedmih zaporednih tekih), (b) readdir po morebitnem 20. resetu (trije indikatorji, štirje profili baze; R4b okno 180000 — održava šele pri ~278 kB dodatne rasti), (c) nova lastnikova navodila.
- 0 produkcjske kode — samo prevez + worklog.
