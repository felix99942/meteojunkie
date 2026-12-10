/**
 * Weihnachtszeit nach Ortszeit des Besuchers: 1.12. bis einschließlich 6.1.
 * Mütze im Schriftzug (`BrandName`) und Schlitten über der Startseite
 * (`ChristmasSleigh`) hängen daran und verschwinden von selbst.
 */
export function isChristmasSeason(d: Date = new Date()): boolean {
  const m = d.getMonth()
  return m === 11 || (m === 0 && d.getDate() <= 6)
}

/**
 * Ruhelage des Mützenzipfels als Bildschirmwinkel (0° = rechts, 90° = unten):
 * Knick → Bommel liegt im SVG bei 44°, die ganze Mütze ist um 10° geneigt.
 */
const TAIL_REST_DEG = 54
/**
 * Im Sturm streckt sich der Zipfel (CSS: Ende um bis zu −40° zurückgedreht,
 * `.brand-hat-tip`), Knick → Bommel liegt dann bei 19° + 10° Neigung.
 */
const TAIL_STRAIGHT_DEG = 29
/** Darunter hängt der Zipfel einfach, darüber weht er mit (m/s, 10 m). */
const CALM_MS = 3
/** Ab hier zeigt er GENAU in die Richtung, in die der Wind weht. */
const STORM_MS = 13

export interface HatWindPose {
  /** Drehung des Zipfels aus seiner (je nach Wind gestreckten) Lage, Grad im Uhrzeigersinn */
  lean: number
  /** Ausschlag des Baumelns, 1 = Flaute */
  flutter: number
  /** Dauer einer Pendelperiode in s */
  period: number
  /** Windstärke 0–1 für das Zipfelende: streckt es und vergrößert seine Schwingweite */
  flap: number
}

/**
 * Wohin der Bommel weht: der Zipfel dreht aus seiner Ruhelage in die Richtung,
 * in die der Wind WEHT (u nach Osten, v nach Norden — auf dem Schirm ist
 * Norden oben), anteilig nach Windstärke; dazu baumelt er weiter und etwas
 * schneller, das Ende mit dem Bommel schwingt verzögert nach (fließend wie
 * Stoff — bewusst KEIN schnelles Zucken, das wirkte unnatürlich). Die Startseite ist Mercator, Richtungen sind dort winkeltreu.
 */
export function hatWindPose(u: number, v: number): HatWindPose {
  const speed = Math.hypot(u, v)
  const s = Math.min(1, Math.max(0, (speed - CALM_MS) / (STORM_MS - CALM_MS)))
  if (s === 0) return { lean: 0, flutter: 1, period: 3.2, flap: 0 }
  const windDeg = (Math.atan2(-v, u) * 180) / Math.PI
  const rest = TAIL_REST_DEG + (TAIL_STRAIGHT_DEG - TAIL_REST_DEG) * s
  const diff = ((((windDeg - rest) % 360) + 540) % 360) - 180
  return { lean: diff * s, flutter: 1 + 0.8 * s, period: 3.2 - 2.1 * s, flap: s }
}
