// Wetternews in den Modellkarten: Liste der Extremereignisse (rechts über der
// Karte) und je Ereignis ein Marker auf dem Globus. Ein Klick in Liste ODER auf
// den Marker wählt das Ereignis; was dann mit der Karte geschieht (hinfliegen,
// Größe und Termin setzen), entscheidet GlobePanel über `onSelect`.

import { HAZARD_STYLE, levelLabel, mapNote, splitNews, whenLabel, type NewsDoc, type NewsEvent } from '../config/news'

function Item({ e, selected, onSelect }: { e: NewsEvent; selected: boolean; onSelect: (e: NewsEvent) => void }) {
  const st = HAZARD_STYLE[e.hazard]
  return (
    <li className={`news-item${selected ? ' is-selected' : ''}`}>
      <button type="button" className="news-item-main" onClick={() => onSelect(e)} aria-pressed={selected}>
        <span className={`news-badge news-level-${e.level}`} style={{ background: st.color }} aria-hidden="true">
          {st.glyph}
        </span>
        <span className="news-text">
          <span className="news-kicker">
            <span style={{ color: st.color }}>{e.kind}</span> · {whenLabel(e)} · {levelLabel(e)}
          </span>
          <span className="news-headline">{e.headline}</span>
          {e.detail && <span className="news-detail">{e.detail}</span>}
          {selected && mapNote(e) && <span className="news-detail news-note">{mapNote(e)}</span>}
        </span>
      </button>
      {e.url && (
        <a className="news-link" href={e.url} target="_blank" rel="noreferrer" title="Bericht bei GDACS">
          ↗
        </a>
      )}
    </li>
  )
}

export function WeatherNewsPanel({
  doc,
  error,
  selectedId,
  onSelect,
  onClose,
}: {
  doc: NewsDoc | null
  error: string | null
  selectedId: string | null
  onSelect: (e: NewsEvent) => void
  onClose: () => void
}) {
  const parts = doc ? splitNews(doc) : null
  return (
    <aside className="news-panel" aria-label="Wetternews">
      <header className="news-head">
        <strong>Wetternews</strong>
        <button type="button" className="news-close" onClick={onClose} title="Schließen">
          ×
        </button>
      </header>
      {error && <p className="news-empty">Wetternews nicht ladbar: {error}</p>}
      {!doc && !error && <p className="news-empty">lädt …</p>}
      {parts && (
        <div className="news-scroll">
          <h3 className="news-section" title="Feste Schwellen, z. B. ≥ 100 mm Regen in 24 h, Böen ≥ 110 km/h, ≥ 40 °C, ≤ −40 °C, Neuschnee ≥ 40 cm, Kerndruck ≤ 960 hPa. Nur wo im Umkreis von 300 km ein Ort liegt. Noch KEIN Vergleich mit dem Klima des Ortes.">
            Vorhersage · {doc!.forecast.model}, Lauf {doc!.forecast.runId.slice(6, 8)}.{doc!.forecast.runId.slice(4, 6)}. {doc!.forecast.runId.slice(8)} UTC
          </h3>
          {parts.forecast.length ? (
            <ul className="news-list">
              {parts.forecast.map((e) => (
                <Item key={e.id} e={e} selected={e.id === selectedId} onSelect={onSelect} />
              ))}
            </ul>
          ) : (
            <p className="news-empty">Keine Extremwerte über den Schwellen in den nächsten fünf Tagen.</p>
          )}
          <h3 className="news-section" title="Global Disaster Alert and Coordination System (UN/EU): tropische Wirbelstürme, Überschwemmungen, Dürren, Waldbrände der letzten zwei Wochen">
            Meldungen · GDACS
          </h3>
          {!doc!.gdacs.ok ? (
            <p className="news-empty">GDACS war beim letzten Abruf nicht erreichbar.</p>
          ) : parts.reports.length ? (
            <ul className="news-list">
              {parts.reports.map((e) => (
                <Item key={e.id} e={e} selected={e.id === selectedId} onSelect={onSelect} />
              ))}
            </ul>
          ) : (
            <p className="news-empty">Keine aktuellen Meldungen.</p>
          )}
          <p className="news-foot">
            Stand {doc!.generated.slice(11, 16)} UTC · automatisch aus Modell- und Meldungsdaten, ohne redaktionelle Prüfung
          </p>
        </div>
      )}
    </aside>
  )
}
