import { PHONE_QUERY } from './useIsPhone'

/**
 * Handy: Quellenzeilen (`.attribution`) sind eingeklappt — eine Zeile je Quelle, der Anfang
 * („Datenquelle: Open-Meteo …") bleibt sichtbar, ein Tipp klappt alle Zeilen desselben Blocks auf
 * (`.is-open`, Darstellung im Handy-CSS). Ganz ausblenden ginge nicht: die Namensnennung ist
 * Lizenzbedingung (CC BY 4.0, GeoNutzV) und muss ohne Suchen erkennbar bleiben.
 *
 * EIN Listener am Dokument statt eines Umbaus in rund 15 Komponenten — die Zeilen entstehen
 * dort sehr verschieden, gemeinsam ist ihnen nur die Klasse. Links darin bleiben Links.
 */
export function installAttributionFold(): void {
  const phone = window.matchMedia(PHONE_QUERY)
  document.addEventListener('click', (e) => {
    if (!phone.matches) return
    const target = e.target as Element | null
    if (!target || target.closest('a')) return
    const line = target.closest('.attribution')
    if (!line) return
    const open = !line.classList.contains('is-open')
    const block = line.parentElement
    const lines = block ? block.querySelectorAll(':scope > .attribution') : [line]
    for (const l of lines) l.classList.toggle('is-open', open)
  })
}
