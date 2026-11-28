#!/usr/bin/env node
/**
 * CI canary — dead-man za izpad, ki ga `if: failure()` ne more videti
 * (audit okt-2026 №24, v1.151.0).
 *
 * Zakaj obstaja: alarm iz №16 je vezan na to, da se job IZVEDE in napako
 * vrne. Trije načini, kako CI izgine, tega pogoja ne izpolnijo nikoli:
 *   (a) job nikoli ne dobi runnerja (prazna hosted kvota — dokazano pri №15,
 *       kjer je zrcalo mirilo 31 verzij),
 *   (b) workflow datoteka je pokvarjena ali onemogočena, zato run ne nastane,
 *   (c) run ostane `queued`/`in_progress` za vedno,
 *   (d) run se konča kot `cancelled` ali `startup_failure` — tak run sam sebe ne
 *       more alarmirati, ker se ob preklicu njegovi koraki z `if: failure()` ne
 *       izvedejo. Izmerjeno 22.–23. 10. (v1.171.0): trije zaporedni `gitlab-sync`
 *       runi (#42, #43, #44) so končali `cancelled`, canary pa jih je tiho
 *       proglašal za »pokrite z lastnim alarmom« — in je vrnil 0.
 * V vseh štirih primerih je pipeline ne-rdeč in ne-zelen — preprosto nedosegljiv.
 *
 * Kanarija torej ne preverja vsebine gradnje, ampak eno samo dejstvo PER
 * WORKFLOW: za vsak push run na zadnjem commitu velja, da je zaključen z
 * `success` ali z `failure` (slednji ima svoj alarm) — vse ostalo je izpad.
 * Če ga ni ali pa je `cancelled`/`startup_failure`, vrne izhod 1 in s tem sproži
 * `./.github/actions/ci-alarm`.
 *
 * Zaključen `failure` run NAMERNO ostane tih: njegov lastni alarm korak je
 * takrat gotovo tekel, podvajanje pa bi signal samo utopilo v hrup.
 *
 * Poganja ga `node` (ne `bun`), ker na hosted runnerju bun ni nameščen.
 * Testni režim: CANARY_COMMITS_FILE / CANARY_RUNS_FILE prebereta JSON odziva
 * z diska, da lahko test presoji vsak izid brez mreže in brez žetona.
 */
import { readFileSync, appendFileSync } from 'node:fs'

const API = process.env.GITHUB_API_URL || 'https://api.github.com'
const REPO = process.env.GITHUB_REPOSITORY || ''
const TOKEN = process.env.GITHUB_TOKEN || ''
const BRANCH = process.env.CANARY_BRANCH || 'main'
const STALL_MIN = Number(process.env.CANARY_STALL_MINUTES || 20)
const NOW_MS = process.env.CANARY_NOW_EPOCH ? Number(process.env.CANARY_NOW_EPOCH) * 1000 : Date.now()
const SUMMARY = process.env.GITHUB_STEP_SUMMARY || ''

function say(line) {
  console.log(line)
  if (SUMMARY) {
    try {
      appendFileSync(SUMMARY, `${line}\n`)
    } catch {
      // povzetek je dodaten dokaz, nikoli pogoj za odločitev
    }
  }
}

function alarm(msg) {
  say(`ALARM: ${msg}`)
  process.exit(1)
}

async function getJson(endpoint, fixtureEnv, label) {
  const fixture = process.env[fixtureEnv]
  if (fixture) {
    let raw
    try {
      raw = readFileSync(fixture, 'utf8')
    } catch {
      alarm(`odziva API-ja (${label}) v testnem režimu ni bilo mogoče prebrati: ${fixture}`)
    }
    try {
      return JSON.parse(raw)
    } catch {
      alarm(`odziv API-ja (${label}) v testnem režimu ni veljaven JSON: ${fixture}`)
    }
  }
  if (!REPO || !TOKEN) {
    alarm(`manjka GITHUB_REPOSITORY ali GITHUB_TOKEN, testni datoteki pa nista nastavljeni (${fixtureEnv})`)
  }
  let res
  try {
    res = await fetch(`${API}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'restaurantos-ci-canary',
      },
    })
  } catch (e) {
    alarm(`API klic (${label}) ni mogel biti izveden: ${e.message}`)
  }
  if (!res.ok) alarm(`API klic (${label}) vrnil status ${res.status}`)
  return res.json()
}

/** Starost (h) zadnje spremembe workflow datoteke — GRACE za nov schedule
 * workflow (v tem bloku, glej zgoraj). Napaka/pomanjkanje → null (konzervativno:
 * alarm ostane, kot pred grace-om). Kliče se SAMO v produkciji (brez fixture). */
async function workflowFileAgeH(wf) {
  try {
    const res = await fetch(
      `${API}/repos/${REPO}/commits?path=${encodeURIComponent('.github/workflows/' + wf)}&per_page=1`,
      {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'restaurantos-ci-canary',
        },
      },
    )
    if (!res.ok) return null
    const arr = await res.json()
    const t = Array.isArray(arr) && arr[0]?.commit?.committer?.date
      ? Date.parse(arr[0].commit.committer.date)
      : NaN
    return Number.isFinite(t) ? (NOW_MS - t) / 3600000 : null
  } catch {
    return null
  }
}

const commits = await getJson(`/repos/${REPO}/commits?sha=${encodeURIComponent(BRANCH)}&per_page=1`, 'CANARY_COMMITS_FILE', 'commits')
/* Glava veje JE SEZNAM, ne posamezen zapis: `/commits?sha=…` vrne `[{ sha, … }]`.
 * Izmerjeno 23. 10. (`gh api … --jq 'type'` → `array`); neobstoječa veja vrne
 * HTTP 404, ne praznega seznama. Neposredno `commits.sha` je bila sedma luknja:
 * na seznamu je vedno `undefined`, zato je canary na vsakem načrtovanem runu
 * javil »prazen odgovor« — odgovor pa prazen nikoli ni bil. */
const head = Array.isArray(commits) ? commits[0]?.sha : undefined
if (!head) {
  const oblika = Array.isArray(commits) ? `seznam z ${commits.length} elementov` : `odgovor tipa ${typeof commits} namesto seznam-a`
  alarm(`zadnjega commita na veji ${BRANCH} ni bilo mogoče določiti: /commits je vrnil ${oblika}`)
}

const runs = await getJson(
  `/repos/${REPO}/actions/runs?branch=${encodeURIComponent(BRANCH)}&event=push&per_page=30`,
  'CANARY_RUNS_FILE',
  'actions/runs',
)
const list = runs && Array.isArray(runs.workflow_runs) ? runs.workflow_runs : null
if (!list) alarm('odziv /actions/runs nima polja workflow_runs — oblika API-ja se je spremenila')
if (list.length === 0) alarm(`na veji ${BRANCH} ni nobenega zabeleženega push runa — CI nikoli ni tekel`)

const mine = list.filter((r) => r.head_sha === head)
if (mine.length === 0) {
  alarm(
    `zadnji commit ${String(head).slice(0, 7)} na veji ${BRANCH} nima nobenega CI runa ` +
      `(workflow je onemogočen, pokvarjen, ali job nikoli ni dobil runnerja)`,
  )
}

const byCreated = (a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a)
/** Pravi API odgovor ima `run_number`; `number` je samo v starejših fixturah. */
const runNo = (r) => r.run_number ?? r.number
const open = mine.filter((r) => r.status !== 'completed')

if (open.length > 0) {
  const oldest = open.reduce((a, b) => (Date.parse(a.created_at) <= Date.parse(b.created_at) ? a : b))
  const ageMin = Math.floor((NOW_MS - Date.parse(oldest.created_at)) / 60000)
  if (ageMin > STALL_MIN) {
    alarm(
      `run #${runNo(oldest)} (status: ${oldest.status}) čaka ali teče že ${ageMin} min ` +
        `— najverjetneje ni dobil runnerja (prazna hosted kvota ali nedosegljiv self-hosted)`,
    )
  }
  say(`OK: run #${runNo(oldest)} je še v teku (${ageMin} min, prag ${STALL_MIN} min)`)
  process.exit(0)
}

/* Odločitev je PER WORKFLOW, ne po enem samem najnovejšem runu.
 * Razlog, izmerjen 22.–23. 10.: na tipu je bil zelen `ci.yml`, `sync.yml` pa je
 * vsakič končal `cancelled`, ker ga je v `concurrency` skupini držal zablokiran
 * `queued` job. En `cancelled` run ne more alarmirati sam sebe — njegovi koraki
 * z `if: failure()` se na preklicanem runu ne izvedejo nikoli — zato sme biti
 * tih samo zaključen run, ki je dejansko tekel: `success` ali `failure`. */
const SELF_ALARMING = new Set(['success', 'failure'])

/* ═══ Cron dead-man (2026-11-28) ═══
 * Push analiza zgoraj gleda SAMO rune, ki jih sproži push na main. Za
 * NAČRTOWANE rune (prod-smoke, neon-backup, web-smoke) velja enaka luknja kot
 * za push rune okt-2026: če se run SPLOH NE ZAČNE (izčrpana kvota runnerjev,
 * onemogočen cron, pokvarjena/premaknjena datoteka), ga `if: failure()` ne
 * more videti — in tudi push analiza ga ne, ker to ni push run. Rezultat:
 * mesece miren rdeč ali tiho mrtev nadzor, brez enega mesaja.
 * Canary zato dodatno preverja seznam iz `CANARY_CRON_WORKFLOWS` (datoteke
 * workflowov, ločene z vejico): zadnji schedule run mora OBSTOJATI, biti
 * zaključen (ali še sveže teči) in biti mlajši od `CANARY_CRON_MAX_HOURS`.
 * Zakaj je seznam vezan na env: testni režim (fixture prek `CANARY_*_FILE`)
 * ga ne nastavi, zato se obstoječe fiksature in odločitve D-dela ne spremenijo
 * — nov signal je vklopljen samo tam, kjer je res potreben: v workflowu. */
const cronWfs = (process.env.CANARY_CRON_WORKFLOWS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const CRON_MAX_H = Number(process.env.CANARY_CRON_MAX_HOURS || 36)
for (const wf of cronWfs) {
  const cr = await getJson(
    `/repos/${REPO}/actions/workflows/${encodeURIComponent(wf)}/runs?event=schedule&per_page=1`,
    'CANARY_CRON_FILE',
    `schedule runi ${wf}`,
  )
  const newest = cr && Array.isArray(cr.workflow_runs) ? cr.workflow_runs[0] : null
  if (!newest) {
    /* GRACE (2026-11-28): NOV schedule workflow še ni mogel imeti schedule
     * runa — prvi cron stik je lahko do24h po zlitju (dnevni interval; primer:
     * visual-smoke zlit21:48, prvi cron naslednji dan06:00). Brez grace bi
     * canary rdečel vso noč in vsako uro odpiral alarm za PRISTNO stanje.
     * Starost datoteke: fixture CANARY_FILE_AGE_FILE (testi) → sicer API
     * (produkcija) → sicer null = OBSTOJEČE vedenje (alarm; D-del pin-i
     * ostanejo nespremenjeni, ker fixture brez starosti grace ne dobi). */
    let ageH = null
    if (process.env.CANARY_FILE_AGE_FILE) {
      try {
        const age = JSON.parse(readFileSync(process.env.CANARY_FILE_AGE_FILE, 'utf8')).ageHours
        if (typeof age === 'number' && Number.isFinite(age)) ageH = age
      } catch {
        ageH = null
      }
    } else if (!process.env.CANARY_CRON_FILE) {
      ageH = await workflowFileAgeH(wf)
    }
    const graceH = Number(process.env.CANARY_CRON_GRACE_HOURS || 26)
    if (ageH !== null && ageH < graceH) {
      say(
        `OK: ${wf} še nima schedule runa (datoteka spremenjena pred ${ageH.toFixed(1)} h ` +
          `< grace ${graceH} h — prvi cron še ni mogel steči)`,
      )
      continue
    }
    alarm(
      `načrtovan workflow ${wf} nima nobenega schedule runa — cron je onemogočen, ` +
        `datoteka manjka/premaknjena ali GitHub Actions ne izvajajo načrtovanja`,
    )
  }
  const no = newest.run_number ?? newest.number
  const ageH = (NOW_MS - Date.parse(newest.created_at)) / 3600000
  if (newest.status !== 'completed') {
    const ageMin = Math.round(ageH * 60)
    if (ageMin > STALL_MIN) {
      alarm(
        `${wf}: schedule run #${no} je '${newest.status}' že ${ageMin} min (prag ${STALL_MIN} min) ` +
          `— najverjetneje ni dobil runnerja (prazna kvota) in čaka v vrsti`,
      )
    }
    say(`OK: ${wf} schedule run #${no} je še v teku (${ageMin} min)`)
    continue
  }
  if (!SELF_ALARMING.has(newest.conclusion)) {
    alarm(
      `${wf}: schedule run #${no} je zaključen z '${newest.conclusion}' — tak run ne izvede ` +
        `svojih 'if: failure()' korakov, zato njegov lastni alarm nikoli ne zaživi`,
    )
  }
  if (ageH > CRON_MAX_H) {
    alarm(
      `${wf}: zadnji schedule run #${no} je star ${ageH.toFixed(1)} h (prag ${CRON_MAX_H} h) — ` +
        `cron najverjetneje ne teče; zadnji zaključen run je bil predolgo nazaj`,
    )
  }
  say(`OK: ${wf} schedule run #${no} (${newest.conclusion}, star ${ageH.toFixed(1)} h)`)
}

const newestPerWorkflow = new Map()
for (const r of mine) {
  const key = r.name || String(r.workflow_id ?? 'neimenovan')
  const prev = newestPerWorkflow.get(key)
  if (!prev || Date.parse(r.created_at) > Date.parse(prev.created_at)) {
    newestPerWorkflow.set(key, r)
  }
}

const unable = [...newestPerWorkflow.values()].filter((r) => !SELF_ALARMING.has(r.conclusion))
if (unable.length > 0) {
  const w = unable.reduce((a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a))
  alarm(
    `run #${runNo(w)} (workflow: ${w.name || 'neimenovan'}) je zaključen z '${w.conclusion}' — tak run ` +
      `ne izvede svojih 'if: failure()' korakov, zato njegov lastni alarm nikoli ne zaživi. ` +
      `Najverjetnejši vzrok je concurrency skupina, ki jo drži job v 'queued' stanju ` +
      `(cancel-in-progress: false); diagnostic: gh api 'repos/<repo>/actions/runs?status=queued' in nato ` +
      `preveri jobs posameznega runa.`,
  )
}

const failed = [...newestPerWorkflow.values()].filter((r) => r.conclusion === 'failure')
if (failed.length > 0) {
  const f = failed.reduce((a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a))
  say(`OK (tih): run #${runNo(f)} (workflow: ${f.name || 'neimenovan'}) je zaključen z failure — njegov lastni alarm ga že pokriva, canary ne sme podvajati`)
  process.exit(0)
}
say(
  `OK: zadnji commit na veji ${BRANCH} ima zaključen uspešen run za vsak od ${newestPerWorkflow.size} workflowov na tipu: ` +
    [...newestPerWorkflow.values()].map((r) => `#${runNo(r)} (${r.name || 'neimenovan'})`).join(', '),
)
