// Einstellungen über ein AUTOMATISCHES Neuladen retten (`lib/staleReload.ts`, seit
// 2026-12-10): Bereich, Ort, Panels, gewählte Modellkarte usw. liegen nur im Speicher
// der Seite — ein Neuladen fing sonst auf der Startseite mit den Vorgaben an, und ein
// Bildschirm, der den ganzen Tag eine Karte zeigen soll, zeigte danach etwas anderes.
//
// Bewusst NUR für das automatische Neuladen: der Stand wird unmittelbar davor in den
// `sessionStorage` (nur dieser Tab) geschrieben und beim Start EINMAL gelesen und sofort
// gelöscht. Ein Neuladen von Hand fängt weiter frisch an — so wie bisher.

import { useEffect, useRef } from 'react'

const STORAGE_KEY = 'meteojunkie:resume'

type Getter = () => unknown

const getters = new Map<string, Getter>()
let pending: Record<string, unknown> = readOnce()

function readOnce(): Record<string, unknown> {
  if (typeof sessionStorage === 'undefined') return {}
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    sessionStorage.removeItem(STORAGE_KEY)
    const v: unknown = raw ? JSON.parse(raw) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Geretteten Wert holen — nur beim ersten Aufbau nach dem Neuladen, danach undefined. */
export function takeResume<T>(key: string, valid: (v: unknown) => v is T): T | undefined {
  if (!(key in pending)) return undefined
  const v = pending[key]
  // erst nach dem laufenden Render vergessen: StrictMode ruft Initialisierer doppelt auf
  queueMicrotask(() => delete pending[key])
  return valid(v) ? v : undefined
}

/** Liefert `getter` beim Neuladen den zu rettenden Wert. Rückgabe: abmelden. */
export function registerResume(key: string, getter: Getter): () => void {
  getters.set(key, getter)
  return () => {
    if (getters.get(key) === getter) getters.delete(key)
  }
}

/** Unmittelbar vor dem automatischen Neuladen: alle angemeldeten Werte ablegen. */
export function saveResume(): void {
  const out: Record<string, unknown> = {}
  for (const [key, get] of getters) {
    try {
      const v = get()
      if (v !== undefined) out[key] = v
    } catch {
      // ein Bereich, der seinen Stand nicht liefern kann, fängt eben frisch an
    }
  }
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(out))
  } catch {
    // voll oder gesperrt: dann ohne Rettung neu laden
  }
}

/** Nur für Tests: Ablage neu einlesen bzw. leeren. */
export function _resetResumeForTests(): void {
  getters.clear()
  pending = readOnce()
}

/**
 * Den aktuellen Wert eines `useState` für das automatische Neuladen anmelden. Der
 * Startwert kommt aus `takeResume` im Initialisierer des `useState`:
 *   const [x, setX] = useState(() => takeResume('bereich.x', isX) ?? VORGABE)
 *   useResume('bereich.x', x)
 */
export function useResume(key: string, value: unknown): void {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  }, [value])
  useEffect(() => registerResume(key, () => ref.current), [key])
}

// Kleine Prüfer für die üblichen Fälle
export const isString = (v: unknown): v is string => typeof v === 'string'
export const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean'
export const oneOf =
  <T extends string>(list: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v)
