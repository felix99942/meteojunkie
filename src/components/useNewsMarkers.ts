// Marker der Wetternews auf der Karte (Liste: components/WeatherNews.tsx).

import maplibregl from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import { HAZARD_STYLE, type NewsEvent } from '../config/news'

/** Ein Marker je Ereignis; der gewählte ist hervorgehoben. */
export function useNewsMarkers(
  map: maplibregl.Map | null,
  events: NewsEvent[] | null,
  selectedId: string | null,
  onSelect: (e: NewsEvent) => void,
) {
  const markers = useRef(new Map<string, HTMLElement>())
  const select = useRef(onSelect)
  select.current = onSelect

  useEffect(() => {
    if (!map || !events) return
    const list: maplibregl.Marker[] = []
    const els = new Map<string, HTMLElement>()
    for (const e of events) {
      const st = HAZARD_STYLE[e.hazard]
      const el = document.createElement('button')
      el.type = 'button'
      el.className = `news-marker news-level-${e.level}`
      el.style.background = st.color
      el.textContent = st.glyph
      el.title = e.headline
      el.addEventListener('click', (ev) => {
        ev.stopPropagation()
        select.current(e)
      })
      list.push(new maplibregl.Marker({ element: el }).setLngLat([e.lon, e.lat]).addTo(map))
      els.set(e.id, el)
    }
    markers.current = els
    return () => {
      for (const m of list) m.remove()
      markers.current = new Map()
    }
  }, [map, events])

  useEffect(() => {
    for (const [id, el] of markers.current) el.classList.toggle('is-selected', id === selectedId)
  }, [selectedId, events])
}
