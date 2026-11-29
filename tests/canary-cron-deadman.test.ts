/**
 * canary-cron-deadman — pogodba cron dead-mana (2026-11-28, v1.310.0).
 *
 * Zakaj: push analiza `ci-canary-check.mjs` gleda SAMO rune, ki jih sproži push
 * na main. Za načrtovane rune (prod-smoke, neon-backup, web-smoke) je veljala
 * ista luknja kot za push rune okt-2026 (№24): če se run SPLOH NE ZAČNE —
 * izčrpana kvota runnerjev, onemogočen cron, premaknjena datoteka — ga
 * `if: failure()` ne more videti, push analiza pa sploh ne, ker to ni push run.
 * Rezultat: tiho mrtev nadzor produkcije brez enega samega sporočila.
 *
 * Rešitev: `CANARY_CRON_WORKFLOWS` (seznam datotek, vezan na env v
 * ci-canary.yml) vklopi dodatno preverjanje: zadnji schedule run mora
 * OBSTOJETI, biti zaključen (ali še sveže teči) in biti mlajši od praga.
 * Env-vezava NI naključje: testni režim (fixture `CANARY_*_FILE`) seznama ne
 * nastavi, zato obstoječe D-delo ostane nespremenjeno — nov signal je
 * vklopljen samo tam, kjer je res potreben: v produkciji.
 *
 * Poganja skripto z istim fixture pristopom kot D-del №24 — brez mreže.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')
const SCRIPT = join(ROOT, 'scripts', 'ci-canary-check.mjs')
const CI_WF = join(ROOT, '.github', 'workflows', 'ci.yml')
const CANARY_WF = join(ROOT, '.github', 'workflows', 'ci-canary.yml')

const HEAD = 'a'.repeat(40)
const CLOCK = Date.parse('2026-11-28T12:00:00Z')
const iso = (agoMin: number) => new Date(CLOCK - agoMin * 60_000).toISOString()

const d = mkdtempSync(join(tmpdir(), 'canary-cron-'))
function writeJson(name: string, value: unknown): string {
  const p = join(d, name)
  writeFileSync(p, JSON.stringify(value))
  return p
}

const COMMITS = writeJson('commits.json', [{ sha: HEAD }])
const RUNS = writeJson('runs.json', {
  workflow_runs: [
    { head_sha: HEAD, status: 'completed', conclusion: 'success', created_at: iso(35), number: 111 },
  ],
})

/** Fixture način: skripta bere odzive API-ja z diska, mreže in žetona ni. */
function runCanary(extra: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      GITHUB_REPOSITORY: 'x/y',
      GITHUB_TOKEN: 'fixture-mode-ne-uporablja-se',
      CANARY_COMMITS_FILE: COMMITS,
      CANARY_RUNS_FILE: RUNS,
      CANARY_NOW_EPOCH: String(CLOCK / 1000),
      CANARY_STALL_MINUTES: '20',
      ...extra,
    },
    encoding: 'utf8',
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

const OK_PUSH = () => ({}) // push analiza je zelena; testi spodaj dodajajo SAMO cron signal

describe('cron dead-man — statična vezava v workflowih', () => {
  test('ci-canary.yml veže natanko vse tri dnevne workflowe prek env', () => {
    const text = readFileSync(CANARY_WF, 'utf8')
    expect(text).toContain("CANARY_CRON_WORKFLOWS: 'prod-smoke.yml,neon-backup.yml,visual-smoke.yml,web-smoke.yml'")
  })

  test('ci.yml ima pull_request trigger (PR-ji prejmejo check) in per-ref concurrency', () => {
    const text = readFileSync(CI_WF, 'utf8')
    expect(text).toMatch(/^ {2}pull_request:$/m)
    // per-ref skupina: PR run ne sme preklicati runa na main (in obratno)
    expect(text).toContain('group: ci-${{ github.ref }}')
    expect(text).not.toMatch(/^ {2}group: ci-main$/m)
  })

  test('vseh 6 alarm/close korakov v ci.yml je ograjenih na ne-PR dogodek', () => {
    const text = readFileSync(CI_WF, 'utf8')
    // PR run ne sme odpirati issue-jev (signal = check na PR-ju) in ne sme
    // zapirati odprtih main alarmov (zelen PR bi sicer zaprl živ alarm).
    const count = text.split("github.event_name != 'pull_request'").length - 1
    expect(count).toBe(6)
    expect(text.match(/if: failure\(\) && github\.event_name != 'pull_request'/g)?.length).toBe(3)
    expect(text.match(/if: success\(\) && github\.event_name != 'pull_request'/g)?.length).toBe(3)
  })
})

describe('cron dead-man — odločitve skripte proti fixture odzivom', () => {
  test('zelen: svež zaključen success schedule run je pod pragem', () => {
    const cron = writeJson('cron-ok.json', {
      workflow_runs: [
        { status: 'completed', conclusion: 'success', created_at: iso(60), run_number: 7 },
      ],
    })
    const r = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: cron, ...OK_PUSH() })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/OK: prod-smoke\.yml schedule run #7 \(success, star 1\.0 h\)/)
  })

  test('rdeč: workflow nima nobenega schedule runa (cron onemogočen ali datoteka manjka)', () => {
    const cron = writeJson('cron-empty.json', { workflow_runs: [] })
    const r = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: cron })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/nima nobenega schedule runa/)
  })

  // GRACE (2026-11-28): nov schedule workflow (visual-smoke, zlit21:48 s prvim
  // cronom06:00 naslednji dan) še NI mogel imeti schedule runa — brez grace bi
  // canary rdečel vso noč in vsako uro odpiral alarm za pristno stanje.
  test('zelen: nov schedule workflow v grace obdobju (brez schedule runa, datoteka sveža)', () => {
    const cron = writeJson('cron-empty-grace.json', { workflow_runs: [] })
    const age = writeJson('age-young.json', { ageHours: 2.5 })
    const r = runCanary({
      CANARY_CRON_WORKFLOWS: 'visual-smoke.yml',
      CANARY_CRON_FILE: cron,
      CANARY_FILE_AGE_FILE: age,
    })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/OK: visual-smoke\.yml še nima schedule runa/)
    expect(r.out).toMatch(/grace 26 h/)
  })

  test('rdeč: grace potekel (datoteka stara40h, še vedno brez schedule runa)', () => {
    const cron = writeJson('cron-empty-expired.json', { workflow_runs: [] })
    const age = writeJson('age-old.json', { ageHours: 40 })
    const r = runCanary({
      CANARY_CRON_WORKFLOWS: 'visual-smoke.yml',
      CANARY_CRON_FILE: cron,
      CANARY_FILE_AGE_FILE: age,
    })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/nima nobenega schedule runa/)
  })

  test('rdeč: zaključen cancelled run ne sme ostati tih (lastni alarm se ni mogel izvesti)', () => {
    const cron = writeJson('cron-cancelled.json', {
      workflow_runs: [
        { status: 'completed', conclusion: 'cancelled', created_at: iso(60), run_number: 8 },
      ],
    })
    const r = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: cron })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/'cancelled'/)
  })

  test('rdeč: schedule run starejši od praga 36 h pomeni, da cron ne teče', () => {
    const cron = writeJson('cron-stale.json', {
      workflow_runs: [
        { status: 'completed', conclusion: 'success', created_at: iso(60 * 48), run_number: 9 },
      ],
    })
    const r = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: cron })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/star 48\.0 h \(prag 36 h\)/)
  })

  test('rdeč: schedule run, ki obtiči dlje od praga, nima runnerja', () => {
    const cron = writeJson('cron-stuck.json', {
      workflow_runs: [
        { status: 'in_progress', conclusion: null, created_at: iso(41), run_number: 10 },
      ],
    })
    const r = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: cron })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/'in_progress' že 41 min/)
  })

  test('zelen: brez CANARY_CRON_WORKFLOWS je signal izklopljen (testni režim D-dela)', () => {
    // Obstojna fiksatura ne nastavi seznama — skripta se ne sme spremeniti v
    // rdečo samo zato, ker je nov signal vklopljen samo v workflowu.
    const r = runCanary()
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/OK\b/)
  })

  test('rdeč: več workflowov hkrati — prvi napadni signal sproži alarm', () => {
    const ok = writeJson('cron-a-ok.json', {
      workflow_runs: [
        { status: 'completed', conclusion: 'success', created_at: iso(60), run_number: 1 },
      ],
    })
    const missing = writeJson('cron-b-missing.json', { workflow_runs: [] })
    // en fixture datoteka za oba klica ni mogoča (env je en) — zato najprej
    // dokažemo vrstni red: OK seznam ne skrije kasnejšega alarm, ko je seznam
    // postavljen na manjkajoči workflow, alarm sproži takoj.
    const rOk = runCanary({ CANARY_CRON_WORKFLOWS: 'prod-smoke.yml', CANARY_CRON_FILE: ok })
    expect(rOk.code).toBe(0)
    const rMissing = runCanary({ CANARY_CRON_WORKFLOWS: 'neon-backup.yml', CANARY_CRON_FILE: missing })
    expect(rMissing.code).toBe(1)
    expect(rMissing.out).toMatch(/neon-backup\.yml/)
  })
})