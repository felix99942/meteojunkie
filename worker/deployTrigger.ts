// Löst den Deploy (GitHub Actions, .github/workflows/deploy.yml) von AUSSEN aus,
// sobald ECMWF einen neuen Lauf vollständig bereitstellt.
//
// Warum: die Cron-Termine des Workflows sind bei GitHub nur Wünsche. Gemessen am
// 29./30.11.2026 startete zwischen ~03 und ~10/11 UTC KEIN geplanter Lauf (stündlicher
// Cron plus vier Zusatztermine) — der 00-UTC-Lauf von ECMWF lag um 07:34 UTC komplett
// auf data.ecmwf.int, auf der Seite stand er erst um 12:23 UTC. Ein `workflow_dispatch`
// über die API wird dagegen sofort gestartet.
//
// Ablauf (alle 10 min im Cron des Workers): neuester VOLLSTÄNDIGER Lauf bei ECMWF —
// dieselbe Regel wie `run_complete` in scripts/ecmwf-ingest.py, also die letzte Datei
// des Laufs — gegen die `runId` der meta.json in R2. Liegt R2 zurück, wird
// ausgelöst. Damit ein Lauf, der den Rückstand nicht behebt (Ingest gescheitert),
// nicht alle 10 Minuten einen neuen Deploy anwirft, merkt sich der Worker in R2,
// WAS er wann ausgelöst hat (`trigger/deploy.json`, kein öffentlicher Pfad): derselbe
// Rückstand wird höchstens MAX_TRIES-mal ausgelöst, und erneut erst, wenn der
// Deploy dazu FERTIG ist (Abfrage der Workflow-Läufe bei GitHub, `deployFinished`)
// — spätestens aber nach RETRY_MS, falls GitHub nicht antwortet. Vorher wartete er
// immer die vollen 75 min: am 08.12. scheiterte der Abruf des 00-UTC-Laufs (ECMWF
// lahm), der Deploy war ~08:15 UTC durch, der zweite Versuch kam erst 08:50.
//
// Braucht das Worker-Secret GITHUB_DISPATCH_TOKEN (fine-grained Token, nur dieses
// Repo, Recht „Actions: Read and write"). Fehlt es, tut das Modul nichts.

import type { R2BucketLike } from './r2'

export interface DispatchEnv {
  GITHUB_DISPATCH_TOKEN?: string
}

const ECMWF = 'https://data.ecmwf.int/forecasts'
const REPO = 'felix99942/meteojunkie'
const WORKFLOW = 'deploy.yml'
const REF = 'master'
const STATE_KEY = 'trigger/deploy.json'
/** Ein Deploy dauert gemessen ~25–55 min; erst danach gilt ein Rückstand als nicht behoben. */
export const RETRY_MS = 75 * 60 * 1000
export const MAX_TRIES = 3

const HOUR_MS = 3600 * 1000

/** Lauf-Kennung wie in meta.json `runId`: YYYYMMDDHH */
export function runId(t: number): string {
  return new Date(t).toISOString().replace(/[-T:]/g, '').slice(0, 10)
}

interface Source {
  /** Verzeichnis unter nwp/ in R2 */
  model: string
  /** Abstand der genommenen Läufe in h (12: 00/12 UTC, 6: auch 06/18 UTC) — wie `cycle_h` im Ingest */
  cycleH: number
  /** Die Dateien, deren Index da sein muss, damit der Lauf vollständig ist */
  lastFiles(run: number): string[]
}

function base(run: number, res: string, step: number): string {
  const id = runId(run)
  return `${ECMWF}/${id.slice(0, 8)}/${id.slice(8)}z/ifs/${res}/oper/${id}0000-${step}h-oper-fc`
}

// Muss zu RES in scripts/ecmwf-ingest.py passen: letzter Schritt 360 h (0,25°) bzw.
// 144 h (0,1°, Boden und Druckflächen getrennt). ecmwf-hres-asia entsteht im selben
// Ingest wie ecmwf-hres und braucht keinen eigenen Eintrag. 0,1° nimmt seit 2026-12-08
// auch 06/18 UTC (ebenfalls bis +144 h), der Globus bleibt bei 00/12.
const SOURCES: Source[] = [
  { model: 'ecmwf-ifs', cycleH: 12, lastFiles: (r) => [base(r, '0p25', 360) + '.index'] },
  {
    model: 'ecmwf-hres',
    cycleH: 6,
    lastFiles: (r) => [base(r, '0p1', 144) + '-sfc.index', base(r, '0p1', 144) + '-pl.index'],
  },
]

/** Die beiden jüngsten Läufe im Takt `cycleH` bis `now`, neuester zuerst. */
export function candidateRuns(now: number, cycleH = 12): number[] {
  const step = cycleH * HOUR_MS
  const latest = Math.floor(now / step) * step
  return [latest, latest - step]
}

export interface TriggerState {
  /** Was zuletzt ausgelöst wurde, z. B. "ecmwf-ifs=2026113000" */
  key: string
  tries: number
  last: number
}

/**
 * Reiner Entscheidungskern: `pending` = was bei ECMWF vollständig ist, aber in R2
 * noch fehlt. Ein NEUER Rückstand löst sofort aus, derselbe erneut, sobald der
 * ausgelöste Deploy fertig ist (`finished`) oder spätestens nach RETRY_MS, und
 * höchstens MAX_TRIES-mal.
 */
export function decide(
  pending: string[],
  state: TriggerState | null,
  now: number,
  finished = false,
): { dispatch: boolean; state: TriggerState | null } {
  if (pending.length === 0) return { dispatch: false, state }
  const key = pending.join(',')
  if (!state || state.key !== key) return { dispatch: true, state: { key, tries: 1, last: now } }
  if (state.tries < MAX_TRIES && (finished || now - state.last >= RETRY_MS))
    return { dispatch: true, state: { key, tries: state.tries + 1, last: now } }
  return { dispatch: false, state }
}

export interface WorkflowRun {
  status: string
  created_at: string
}

/**
 * Ist der Deploy, der seit `since` ausgelöst wurde, durch? Ja, wenn ein Lauf
 * des Workflows NACH `since` angelegt wurde und abgeschlossen ist und keiner
 * mehr wartet oder läuft — ein ausgelöster Lauf kann hinter einem laufenden
 * in der Warteschlange stehen (`concurrency: deploy`), und solange der läuft,
 * kann er den Rückstand noch beheben. Läufe von VOR dem Auslösen zählen nicht:
 * die kannten den neuen Lauf womöglich noch gar nicht.
 */
export function deployFinished(runs: WorkflowRun[], since: number): boolean {
  if (runs.some((r) => r.status !== 'completed')) return false
  return runs.some((r) => Date.parse(r.created_at) >= since)
}

/** Die jüngsten Läufe von deploy.yml; null, wenn GitHub nicht antwortet (dann gilt RETRY_MS). */
async function recentRuns(token: string): Promise<WorkflowRun[] | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=10`, {
      headers: githubHeaders(token),
    })
    if (!res.ok) return null
    const body = (await res.json()) as { workflow_runs?: WorkflowRun[] }
    return body.workflow_runs ?? null
  } catch {
    return null
  }
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'meteojunkie-worker',
  }
}

async function exists(url: string): Promise<boolean> {
  const res = await fetch(url, { method: 'HEAD' })
  return res.ok
}

async function newestComplete(src: Source, now: number): Promise<number | null> {
  for (const run of candidateRuns(now, src.cycleH)) {
    const found = await Promise.all(src.lastFiles(run).map(exists))
    if (found.every(Boolean)) return run
  }
  return null
}

async function readJson<T>(bucket: R2BucketLike, key: string): Promise<T | null> {
  const obj = await bucket.get(key)
  if (!obj || !('text' in obj)) return null
  try {
    return JSON.parse(await obj.text()) as T
  } catch {
    return null
  }
}

export async function triggerDeploy(bucket: R2BucketLike, env: DispatchEnv, now = Date.now()): Promise<string> {
  const token = env.GITHUB_DISPATCH_TOKEN
  if (!token) return 'Deploy-Auslöser: kein GITHUB_DISPATCH_TOKEN — aus'

  const pending: string[] = []
  for (const src of SOURCES) {
    const [run, meta] = await Promise.all([
      newestComplete(src, now),
      readJson<{ runId?: string }>(bucket, `nwp/${src.model}/meta.json`),
    ])
    if (run === null) continue
    const have = meta?.runId ?? ''
    if (runId(run) > have) pending.push(`${src.model}=${runId(run)}`)
  }

  const state = await readJson<TriggerState>(bucket, STATE_KEY)
  // GitHub nur fragen, wenn es auf die Antwort ankommt: derselbe Rückstand ist
  // schon ausgelöst, Versuche übrig, RETRY_MS noch nicht um
  let finished = false
  if (pending.length && state && state.key === pending.join(',') && state.tries < MAX_TRIES && now - state.last < RETRY_MS) {
    const runs = await recentRuns(token)
    finished = runs != null && deployFinished(runs, state.last)
  }
  const d = decide(pending, state, now, finished)
  if (!d.dispatch) return `Deploy-Auslöser: ${pending.length ? `${pending.join(',')} ausstehend, schon ausgelöst` : 'nichts ausstehend'}`

  const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: REF }),
  })
  // Zustand nur bei Erfolg schreiben: ein abgelehnter Aufruf wird beim nächsten Cron wiederholt
  if (res.status !== 204) return `Deploy-Auslöser: GitHub antwortet ${res.status} ${(await res.text()).slice(0, 200)}`
  await bucket.put(STATE_KEY, JSON.stringify(d.state), { httpMetadata: { contentType: 'application/json' } })
  return `Deploy-Auslöser: ${d.state!.key} ausgelöst (Versuch ${d.state!.tries}${finished ? ', voriger Deploy fertig' : ''})`
}
