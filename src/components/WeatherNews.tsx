// Wetternews in den Modellkarten: Liste der Extremereignisse (rechts über der
// Karte) und je Ereignis ein Marker auf dem Globus. Ein Klick in Liste ODER auf
// den Marker wählt das Ereignis; was dann mit der Karte geschieht (hinfliegen,
// Größe und Termin setzen), entscheidet GlobePanel über `onSelect`.
//
// Drei Reiter: Vorhersage (ECMWF), Meldungen (GDACS), Nachrichten (Schlagzeilen aus
// RSS-Feeds). Passende Schlagzeilen stehen zusätzlich direkt beim Ereignis.

import { useEffect, useMemo, useState } from 'react'
import {
  agoLabel,
  allNews,
  articlesByEvent,
  HAZARD_STYLE,
  levelLabel,
  mapNote,
  whenLabel,
  type NewsArticle,
  type NewsDoc,
  type NewsEvent,
} from '../config/news'

type Tab = 'forecast' | 'reports' | 'articles'

/** So viele Schlagzeilen laufen höchstens durch, die neuesten */
const TICKER_MAX = 20

/**
 * Laufband UNTEN IN DER KARTE, nur bei eingeschalteten Wetternews und nur mit
 * NACHRICHTEN (Schlagzeilen der Redaktionen) — keine Modell-Extreme, keine
 * GDACS-Meldungen (beides auf Wunsch). Ein Klick öffnet eine Kurzansicht über
 * dem Band: Quelle, Alter, Titel, der Anreißtext des Feeds und der Link zum
 * Artikel; passt die Schlagzeile zu einem Ereignis, fliegt ein Knopf dorthin.
 * Solange die Kurzansicht offen ist oder die Maus darüber steht, hält das Band.
 * Inhalt doppelt, Animation um −50 % → nahtlos endlos; Tempo aus der
 * Textlänge (~11 Zeichen/s). „Bewegung reduzieren": Band steht, wischbar.
 */
export function NewsTicker({ doc, onShowEvent }: { doc: NewsDoc; onShowEvent: (e: NewsEvent) => void }) {
  const [openUrl, setOpenUrl] = useState<string | null>(null)
  const now = useMemo(() => Date.now(), [doc])
  const articles = useMemo(() => (doc.articles?.articles ?? []).slice(0, TICKER_MAX), [doc])
  const eventById = useMemo(() => new Map(allNews(doc).map((e) => [e.id, e])), [doc])
  useEffect(() => {
    if (!openUrl) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenUrl(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openUrl])
  if (!articles.length) return null
  const open = articles.find((a) => a.url === openUrl)
  const openEvent = open?.events.map((id) => eventById.get(id)).find(Boolean)
  const chars = articles.reduce((n, a) => n + a.title.length + a.source.length + 20, 0)
  const seconds = Math.max(25, Math.round(chars / 11))

  const run = (copy: number) => (
    <span className="news-ticker-run" aria-hidden={copy > 0 || undefined}>
      {articles.map((a) => {
        const ev = a.events.map((id) => eventById.get(id)).find(Boolean)
        return (
          <button
            key={a.url}
            type="button"
            tabIndex={copy > 0 ? -1 : undefined}
            lang={a.lang}
            className={`news-ticker-item${a.url === openUrl ? ' is-selected' : ''}`}
            onClick={() => setOpenUrl((u) => (u === a.url ? null : a.url))}
            title="Kurztext und Link anzeigen"
          >
            {ev && (
              <span className="news-badge news-badge-small" style={{ background: HAZARD_STYLE[ev.hazard].color }} aria-hidden="true">
                {HAZARD_STYLE[ev.hazard].glyph}
              </span>
            )}
            <span className="news-ticker-source">{a.source}</span>
            <span className="news-ticker-text">{a.title}</span>
            <span className="news-ticker-when">{agoLabel(a.date, now)}</span>
          </button>
        )
      })}
    </span>
  )

  return (
    <>
      {open && (
        <div className="news-brief" role="dialog" aria-label="Kurztext" lang={open.lang}>
          <div className="news-brief-meta">
            {open.source} · {agoLabel(open.date, now)}
            <button type="button" className="news-close" onClick={() => setOpenUrl(null)} title="Schließen (Esc)">
              ×
            </button>
          </div>
          <strong className="news-brief-title">{open.title}</strong>
          {open.summary ? <p className="news-brief-text">{open.summary}</p> : <p className="news-brief-text news-brief-none">Kein Kurztext im Feed der Redaktion.</p>}
          <div className="news-brief-actions">
            <a href={open.url} target="_blank" rel="noreferrer" className="news-brief-link">
              Ganzer Artikel bei {open.source} ↗
            </a>
            {openEvent && (
              <button type="button" className="news-goto" onClick={() => onShowEvent(openEvent)} title={openEvent.headline}>
                <span className="news-badge news-badge-small" style={{ background: HAZARD_STYLE[openEvent.hazard].color }} aria-hidden="true">
                  {HAZARD_STYLE[openEvent.hazard].glyph}
                </span>
                auf der Karte: {openEvent.kind}{' '}
                {openEvent.place && openEvent.place !== 'Landesinneres' ? openEvent.place : (openEvent.country ?? '')}
              </button>
            )}
          </div>
          <span className="news-brief-url">{new URL(open.url).hostname.replace(/^www\./, '')}</span>
        </div>
      )}
      <div className="news-ticker" role="region" aria-label="Nachrichten-Laufband">
        <span className="news-ticker-label">
          <span className="news-ticker-dot" aria-hidden="true" />
          News
        </span>
        <div className="news-ticker-window">
          <div className={`news-ticker-track${open ? ' is-paused' : ''}`} style={{ animationDuration: `${seconds}s` }}>
            {run(0)}
            {run(1)}
          </div>
        </div>
      </div>
    </>
  )
}

/** „01.12. 14:05" aus einem ISO-Zeitstempel — die Dateien können verschieden alt sein */
function stamp(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}. ${iso.slice(11, 16)}`
}

function ArticleLink({ a, now }: { a: NewsArticle; now: number }) {
  return (
    <a className="news-article" href={a.url} target="_blank" rel="noreferrer" lang={a.lang}>
      <span className="news-article-meta">
        {a.source} · {agoLabel(a.date, now)}
      </span>
      <span className="news-article-title">{a.title} ↗</span>
    </a>
  )
}

function Item({
  e,
  selected,
  onSelect,
  articles,
  now,
}: {
  e: NewsEvent
  selected: boolean
  onSelect: (e: NewsEvent) => void
  articles: NewsArticle[] | undefined
  now: number
}) {
  const st = HAZARD_STYLE[e.hazard]
  // Eingeklappt nur die neueste Schlagzeile, beim gewählten Ereignis bis zu vier
  const shown = articles?.slice(0, selected ? 4 : 1) ?? []
  return (
    <li className={`news-item${selected ? ' is-selected' : ''}`}>
      <div className="news-item-row">
        <button type="button" className="news-item-main" onClick={() => onSelect(e)} aria-pressed={selected}>
          <span className={`news-badge news-level-${e.level}`} style={{ background: st.color }} aria-hidden="true">
            {st.glyph}
          </span>
          <span className="news-text">
            <span className="news-kicker">
              <span style={{ color: st.color }}>{e.kind}</span> · {whenLabel(e)} · {levelLabel(e)}
              {articles?.length ? <span className="news-has-articles"> · {articles.length} in den Nachrichten</span> : null}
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
      </div>
      {shown.length > 0 && (
        <div className="news-item-articles">
          {shown.map((a) => (
            <ArticleLink key={a.url} a={a} now={now} />
          ))}
        </div>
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
  const [tab, setTab] = useState<Tab>('forecast')
  const byEvent = useMemo(() => (doc ? articlesByEvent(doc) : new Map<string, NewsArticle[]>()), [doc])
  const eventById = useMemo(() => new Map((doc ? allNews(doc) : []).map((e) => [e.id, e])), [doc])
  // Einmal je geladenem Stand: das Alter der Schlagzeilen muss nicht sekündlich nachlaufen
  const now = useMemo(() => (doc ? Date.now() : 0), [doc])
  const fc = doc?.forecast.forecast
  const reports = doc?.gdacs?.events ?? []
  const articles = doc?.articles?.articles ?? []

  const tabs: { id: Tab; label: string; n: number | null; title: string }[] = [
    {
      id: 'forecast',
      label: 'Vorhersage',
      n: doc?.forecast.events.length ?? null,
      title:
        'Extremwerte im ECMWF-Lauf der nächsten fünf Tage, feste Schwellen (z. B. ≥ 100 mm Regen in 24 h, Böen ≥ 110 km/h, ≥ 40 °C, ≤ −40 °C, Neuschnee ≥ 40 cm, Kerndruck ≤ 960 hPa). Nur wo im Umkreis von 300 km ein Ort liegt. Noch KEIN Vergleich mit dem Klima des Ortes.',
    },
    {
      id: 'reports',
      label: 'Meldungen',
      n: doc?.gdacs ? reports.length : null,
      title: 'Global Disaster Alert and Coordination System (UN/EU): tropische Wirbelstürme, Überschwemmungen, Dürren, Waldbrände der letzten zwei Wochen',
    },
    {
      id: 'articles',
      label: 'Nachrichten',
      n: doc?.articles ? articles.length : null,
      title: `Wetter-Schlagzeilen der letzten Tage aus ${doc?.articles?.feeds.join(', ') ?? 'Nachrichten-Feeds'} — nur Titel und Link, der Artikel liegt bei der Redaktion`,
    },
  ]

  const list = (events: NewsEvent[]) => (
    <ul className="news-list">
      {events.map((e) => (
        <Item key={e.id} e={e} selected={e.id === selectedId} onSelect={onSelect} articles={byEvent.get(e.id)} now={now} />
      ))}
    </ul>
  )

  return (
    <aside className="news-panel" aria-label="Wetternews">
      <header className="news-head">
        <strong>Wetternews</strong>
        <button type="button" className="news-close" onClick={onClose} title="Schließen">
          ×
        </button>
      </header>
      <div className="news-tabs globe-seg" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === tab}
            className={t.id === tab ? 'is-active' : ''}
            onClick={() => setTab(t.id)}
            title={t.title}
          >
            {t.label}
            {t.n != null && <span className="news-tab-n">{t.n}</span>}
          </button>
        ))}
      </div>
      {error && <p className="news-empty">Wetternews nicht ladbar: {error}</p>}
      {!doc && !error && <p className="news-empty">lädt …</p>}
      {doc && (
        <div className="news-scroll">
          {tab === 'forecast' && (
            <>
              <p className="news-sub">
                {fc!.model}, Lauf {fc!.runId.slice(6, 8)}.{fc!.runId.slice(4, 6)}. {fc!.runId.slice(8)} UTC · nächste 5 Tage
              </p>
              {doc.forecast.events.length ? (
                list(doc.forecast.events)
              ) : (
                <p className="news-empty">Keine Extremwerte über den Schwellen in den nächsten fünf Tagen.</p>
              )}
            </>
          )}
          {tab === 'reports' &&
            (!doc.gdacs ? (
              <p className="news-empty">Noch keine GDACS-Meldungen abgerufen.</p>
            ) : reports.length ? (
              <>
                <p className="news-sub">GDACS, Stand {stamp(doc.gdacs.generated)} UTC</p>
                {list(reports)}
              </>
            ) : (
              <p className="news-empty">Keine aktuellen Meldungen.</p>
            ))}
          {tab === 'articles' &&
            (!doc.articles ? (
              <p className="news-empty">Noch keine Nachrichten abgerufen.</p>
            ) : articles.length ? (
              <>
                <p className="news-sub">Stand {stamp(doc.articles.generated)} UTC · Titel und Link, Artikel bei der Redaktion</p>
                <ul className="news-list">
                  {articles.map((a) => {
                    const ev = a.events.map((id) => eventById.get(id)).find(Boolean)
                    return (
                      <li key={a.url} className={`news-item news-article-item${ev && ev.id === selectedId ? ' is-selected' : ''}`}>
                        <ArticleLink a={a} now={now} />
                        {ev && (
                          <button type="button" className="news-goto" onClick={() => onSelect(ev)} title={ev.headline}>
                            <span className="news-badge news-badge-small" style={{ background: HAZARD_STYLE[ev.hazard].color }} aria-hidden="true">
                              {HAZARD_STYLE[ev.hazard].glyph}
                            </span>
                            auf der Karte: {ev.kind} {ev.place && ev.place !== 'Landesinneres' ? ev.place : (ev.country ?? '')}
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </>
            ) : (
              <p className="news-empty">Keine Wetter-Schlagzeilen in den letzten Tagen.</p>
            ))}
          <p className="news-foot">Automatisch aus Modell-, Melde- und Nachrichtendaten, ohne redaktionelle Prüfung.</p>
        </div>
      )}
    </aside>
  )
}
