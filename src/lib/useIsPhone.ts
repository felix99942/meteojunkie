// Handy-Ansicht: erkannt an der BILDSCHIRMBREITE, nicht am Gerät.
//
// Unter `PHONE_MAX_PX` gilt die Handy-Ansicht — alle Smartphones auch im
// Hochformat der großen Modelle; Tablets und Desktop liegen darüber. Ein
// Desktopfenster, das man so schmal zieht, bekommt sie ebenfalls, und das ist
// richtig: dort passt sie genauso besser. Die DESKTOP-ANSICHT bleibt dadurch
// unberührt — jede Handy-Regel hängt an derselben Grenze, im CSS als
// `@media (max-width: 760px)`.

import { useSyncExternalStore } from 'react'

export const PHONE_MAX_PX = 760
/**
 * Zweiter Fall (2026-12-16): das QUER gehaltene Handy — 844 × 390 ist breiter als die Grenze und
 * bekäme sonst die Desktop-Ansicht mit auf 390 px Höhe zusammengedrückten Diagrammen. Erkannt an
 * geringer Höhe UND Touch-Bedienung; ein Desktop mit Maus fällt nie darunter. Im CSS steht
 * dieselbe Bedingung an jedem Handy-Block.
 */
export const PHONE_QUERY = `(max-width: ${PHONE_MAX_PX}px), (max-height: 500px) and (pointer: coarse)`
export const LANDSCAPE_QUERY = '(orientation: landscape)'

function subscribe(cb: () => void): () => void {
  const mq = window.matchMedia(PHONE_QUERY)
  mq.addEventListener('change', cb)
  return () => mq.removeEventListener('change', cb)
}

const snapshot = () => window.matchMedia(PHONE_QUERY).matches

/** true in der Handy-Ansicht; reagiert auf Drehen und Größenänderung. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}

function subscribeLandscape(cb: () => void): () => void {
  const mq = window.matchMedia(LANDSCAPE_QUERY)
  mq.addEventListener('change', cb)
  return () => mq.removeEventListener('change', cb)
}

/** true im Querformat (nur zusammen mit `useIsPhone` sinnvoll: Handy quer gedreht). */
export function useIsLandscape(): boolean {
  return useSyncExternalStore(subscribeLandscape, () => window.matchMedia(LANDSCAPE_QUERY).matches, () => false)
}
