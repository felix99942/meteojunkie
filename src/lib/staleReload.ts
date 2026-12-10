// AUTOMATISCHES NEULADEN einer veralteten Seite (seit 2026-12-10, auf Wunsch): Bildschirme,
// auf denen meteojunkie den ganzen Tag offen bleibt, sollen nicht auf einem alten Stand
// stehen bleiben. Veraltet ist die Seite, wenn
//   1. ein neuer Stand ausgeliefert ist (`build.json` nennt einen anderen Commit als den
//      eingebauten) — neuer Code, neue Modelle, behobene Fehler;
//   2. der UTC-Tag gewechselt hat — das Zeitraster der Vorhersagebereiche ist beim Laden
//      fixiert (`config/time.ts`, SPEC §10) und passt danach nicht mehr zum Lauf;
//   3. die Seite älter als MAX_AGE_H ist — fängt alles, was eigene Abfrage-Takte
//      verpassen (z. B. nach der Bereitschaft des Laptops).
// Neu geladen wird erst, wenn es NIEMANDEN stört: Tab im Hintergrund, oder IDLE_MIN lang
// keine Eingabe. Wer gerade daran arbeitet, wird nicht unterbrochen. Einstellungen
// übersteht das Neuladen über `lib/resume.ts`.

import { BUILD } from '../config/build'
import { saveResume } from './resume'

export const MAX_AGE_H = 6
export const IDLE_MIN = 10
/** Abstand der Prüfungen. */
export const CHECK_MIN = 10
/** Nie öfter als so — schützt vor einer Schleife, falls ein alter Stand gecacht ankommt. */
export const MIN_GAP_MIN = 30

export type StaleReason = 'build' | 'day' | 'age'

export function staleReason(o: {
  loadedAt: number
  now: number
  builtCommit: string
  deployedCommit: string | null
}): StaleReason | null {
  if (o.deployedCommit && o.builtCommit !== 'unbekannt' && o.deployedCommit !== o.builtCommit) return 'build'
  if (Math.floor(o.now / 86_400_000) !== Math.floor(o.loadedAt / 86_400_000)) return 'day'
  if (o.now - o.loadedAt >= MAX_AGE_H * 3_600_000) return 'age'
  return null
}

/** Darf JETZT neu geladen werden, ohne jemanden zu stören? */
export function quietNow(o: { hidden: boolean; now: number; lastInput: number; lastReload: number | null }): boolean {
  if (o.lastReload != null && o.now - o.lastReload < MIN_GAP_MIN * 60_000) return false
  return o.hidden || o.now - o.lastInput >= IDLE_MIN * 60_000
}

const LAST_RELOAD_KEY = 'meteojunkie:last-auto-reload'

async function deployedCommit(): Promise<string | null> {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}build.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!r.ok) return null
    const j = (await r.json()) as { commit?: unknown }
    return typeof j.commit === 'string' ? j.commit : null
  } catch {
    // offline, abgemeldet (dann kommt die Anmeldeseite statt JSON) o. Ä.: nichts ableiten
    return null
  }
}

/** Einmal beim Start der App. Im Entwicklungsserver aus (dort gibt es kein build.json). */
export function startStaleReload(): void {
  if (import.meta.env.DEV || typeof window === 'undefined') return
  const loadedAt = Date.now()
  let lastInput = loadedAt
  let busy = false
  const input = () => {
    lastInput = Date.now()
  }
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const)
    window.addEventListener(ev, input, { passive: true, capture: true })

  const check = async () => {
    if (busy) return
    busy = true
    try {
      const now = Date.now()
      const reason = staleReason({ loadedAt, now, builtCommit: BUILD.commit, deployedCommit: await deployedCommit() })
      if (!reason) return
      const last = Number(sessionStorage.getItem(LAST_RELOAD_KEY)) || null
      if (!quietNow({ hidden: document.hidden, now: Date.now(), lastInput, lastReload: last })) return
      console.info(`[reload] Seite veraltet (${reason}) — lade neu`)
      sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()))
      saveResume()
      window.location.reload()
    } finally {
      busy = false
    }
  }

  // Nach einer Bereitschaft holen die Browser den versäumten Takt beim Aufwachen nach
  setInterval(() => void check(), CHECK_MIN * 60_000)
  // In den Hintergrund gewechselt: der beste Moment, niemand sieht das Neuladen
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void check()
  })
}
