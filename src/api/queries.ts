// TanStack-Query-Hooks über dem Batching-Layer. Cache-Key ist die einzelne
// Serie (Punkt × Modell × Variable) — so teilen sich Panels mit gleichem Punkt
// Serien aus dem Cache, und neue Serien werden vom Batcher gebündelt geholt.
// Lange staleTime: Modellläufe ändern sich nur alle 1–6 h (SPEC §6).

import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import {
  fetchAirQuality,
  fetchDeterministicSeries,
  fetchEnsembleSeries,
  fetchGridField,
  fetchHourlySeries,
  fetchProfile,
  type EnsembleSeries,
  type GridField,
  type HourlySeries,
  type Profile,
} from './openmeteo'
import { loadSonde, loadSondeIndex, type SondeData, type SondeIndex } from './sondes'
import type { DomainPreset } from '../config/domains'
import type { AirQualityData } from '../config/airQuality'
import type { AirStation, MeasuredRow } from '../config/airMeasured'
import { fetchMeasuredAt, loadAtStations } from './airMeasured'
import { getEnsembleModel } from '../config/ensemble'
import { runMetaDataset } from '../config/ensembleRun'
import { MOCK_MODE } from './mock'
import { getModel } from '../config/models'
import { supportsPressureLevels } from '../config/levels'
import type { LatLon } from '../state/workbench'
import { loadSynop } from './synop'
import type { SynopData } from '../config/synop'

export const SERIES_STALE_TIME_MS = 30 * 60 * 1000 // 30 min
export const SERIES_GC_TIME_MS = 6 * 60 * 60 * 1000 // 6 h

/** Eine Query pro Modell — alle im selben Tick gestartet, damit der Batcher sie zu einem Request bündelt. */
export function useMeteogramSeries(
  location: LatLon | null,
  models: string[],
  variable: string,
): UseQueryResult<HourlySeries>[] {
  return useQueries({
    queries: models.map((model) => ({
      queryKey: [
        'hourly',
        location ? location.lat.toFixed(4) : null,
        location ? location.lon.toFixed(4) : null,
        model,
        variable,
      ],
      queryFn: () => fetchHourlySeries(location!.lat, location!.lon, model, variable),
      // Modelle ohne diese Variable gar nicht erst anfragen (kostet Budget);
      // die UI zeigt „n. v." statt einer leeren Serie
      enabled: location !== null && getModel(model).availableVariables.includes(variable),
      staleTime: SERIES_STALE_TIME_MS,
      gcTime: SERIES_GC_TIME_MS,
      // Punktserien gehen direkt an Open-Meteo; unter Last kommt „service is
      // overloaded". Ein paar gestaffelte Retries fangen die transiente Überlast ab.
      retry: 3,
      retryDelay: (attempt: number) => Math.min(8000, 1000 * 2 ** attempt),
    })),
  })
}

/**
 * Eine Punktserie OHNE Registry-Gate — für Größen, die bewusst nicht in
 * `availableVariables` stehen (Drucklevel wie `wind_speed_700hPa`, oder
 * `surface_pressure`). Der Aufrufer gattet selbst über `enabled` (Föhn: live
 * geprüfte Modellliste in config/foehn.ts). Derselbe Query-Key wie
 * `useMeteogramSeries`, derselbe Batcher — teilt sich also Cache und Request.
 */
export function usePointSeries(
  location: LatLon | null,
  model: string,
  variable: string,
  enabled = true,
): UseQueryResult<HourlySeries> {
  return useQuery({
    queryKey: [
      'hourly',
      location ? location.lat.toFixed(4) : null,
      location ? location.lon.toFixed(4) : null,
      model,
      variable,
    ],
    queryFn: () => fetchHourlySeries(location!.lat, location!.lon, model, variable),
    enabled: location !== null && enabled,
    staleTime: SERIES_STALE_TIME_MS,
    gcTime: SERIES_GC_TIME_MS,
    retry: 3,
    retryDelay: (attempt: number) => Math.min(8000, 1000 * 2 ** attempt),
  })
}

/** Vertikalprofile: eine Query pro Modell, gegatet auf Drucklevel-Support. */
export function useProfiles(
  location: LatLon | null,
  models: string[],
): UseQueryResult<Profile>[] {
  return useQueries({
    queries: models.map((model) => ({
      queryKey: [
        'profile',
        location ? location.lat.toFixed(4) : null,
        location ? location.lon.toFixed(4) : null,
        model,
      ],
      queryFn: () => fetchProfile(location!.lat, location!.lon, model),
      enabled: location !== null && supportsPressureLevels(model),
      staleTime: SERIES_STALE_TIME_MS,
      gcTime: SERIES_GC_TIME_MS,
      retry: 3,
      retryDelay: (attempt: number) => Math.min(8000, 1000 * 2 ** attempt),
    })),
  })
}

/**
 * Ensemble-Plume an EINEM Punkt. Teurer als eine Meteogramm-Serie (51
 * Mitglieder ≈ 5 gewichtete Locations), deshalb bewusst genau eine Query je
 * Panel — kein Modellvergleich über mehrere Ensembles. Lange staleTime: der
 * IFS-Lauf wechselt nur alle 6 h.
 */
export function useEnsembleSeries(
  location: LatLon | null,
  model: string,
  variable: string,
): UseQueryResult<EnsembleSeries> {
  const info = getEnsembleModel(model)
  return useQuery({
    queryKey: [
      'ensemble',
      location ? location.lat.toFixed(4) : null,
      location ? location.lon.toFixed(4) : null,
      model,
      variable,
    ],
    queryFn: () =>
      fetchEnsembleSeries(
        location!.lat,
        location!.lon,
        model,
        variable,
        info.forecastDays,
        info.members,
      ),
    enabled: location !== null,
    staleTime: SERIES_STALE_TIME_MS,
    gcTime: SERIES_GC_TIME_MS,
    // Ein Retry kostet hier gleich wieder ~5 Calls — sparsamer als bei Punktserien.
    retry: 1,
    retryDelay: 2000,
  })
}

/**
 * Wie `useEnsembleSeries`, aber mit ausdrücklicher Tageszahl und Memberzahl —
 * für Ensembles außerhalb der Ensemble-Registry (Lokal-EPS im Föhn-Bereich).
 * `getEnsembleModel` fällt für unbekannte IDs still auf IFS zurück und setzte
 * dann 15 Tage und 51 Member an. Die Tageszahl steht mit im Query-Key.
 */
export function useEnsembleSeriesFor(
  location: LatLon | null,
  model: string,
  variable: string,
  forecastDays: number,
  members: number,
): UseQueryResult<EnsembleSeries> {
  return useQuery({
    queryKey: [
      'ensemble',
      location ? location.lat.toFixed(4) : null,
      location ? location.lon.toFixed(4) : null,
      model,
      variable,
      forecastDays,
    ],
    queryFn: () =>
      fetchEnsembleSeries(location!.lat, location!.lon, model, variable, forecastDays, members),
    enabled: location !== null,
    staleTime: SERIES_STALE_TIME_MS,
    gcTime: SERIES_GC_TIME_MS,
    retry: 1,
    retryDelay: 2000,
  })
}

/**
 * Hauptlauf (deterministisch) zum Ensemble — eine gewichtete Location, also
 * ~20 % Aufschlag auf die Plume. Ohne ihn fehlt der Bezugspunkt: liegt der
 * Hauptlauf im Median oder am Rand der Verteilung?
 */
export function useDeterministicSeries(
  location: LatLon | null,
  ensembleModelId: string,
  variable: string,
): UseQueryResult<HourlySeries> {
  const info = getEnsembleModel(ensembleModelId)
  return useQuery({
    queryKey: [
      'deterministic',
      location ? location.lat.toFixed(4) : null,
      location ? location.lon.toFixed(4) : null,
      info.deterministicModel,
      variable,
      info.deterministicDays,
    ],
    queryFn: () =>
      fetchDeterministicSeries(
        location!.lat,
        location!.lon,
        info.deterministicModel,
        variable,
        // NICHT forecastDays: die Forecast-API deckelt bei 16 Tagen und
        // quittiert mehr mit einem Fehler (siehe config/ensemble.ts)
        info.deterministicDays,
      ),
    enabled: location !== null,
    staleTime: SERIES_STALE_TIME_MS,
    gcTime: SERIES_GC_TIME_MS,
    retry: 2,
    retryDelay: (attempt: number) => Math.min(8000, 1000 * 2 ** attempt),
  })
}

/**
 * Kartenfeld (volle Zeitreihe fürs ganze Gitter) — lazy: der Hook wird nur von
 * gemounteten Karten-Panels aufgerufen, und `enabled` gattet Coverage/Skala.
 * Felder sind groß (~1–2 MB), daher kürzere gcTime als bei Punktserien.
 */
export function useGridField(
  domain: DomainPreset,
  model: string,
  variable: string,
  enabled: boolean,
): UseQueryResult<GridField> {
  return useQuery({
    queryKey: ['grid', domain.id, `${domain.gridLat}x${domain.gridLon}`, model, variable],
    queryFn: () => fetchGridField(domain, model, variable),
    enabled,
    staleTime: SERIES_STALE_TIME_MS,
    gcTime: 60 * 60 * 1000, // 1 h
    // kein Query-Retry: Backoff bei Rate-Limits macht der Fetch-Layer selbst,
    // ein Retry obendrauf würde erneut das volle Gitter-Budget kosten
    retry: false,
  })
}

/**
 * Index der gemessenen Radiosondenaufstiege (statisches Asset aus dem Ingest).
 * Ändert sich höchstens mit dem nächsten Deploy — eine Stunde frisch genügt.
 * `null` = keine Messungen vorhanden (lokal ohne Ingest).
 */
export function useSondeIndex(): UseQueryResult<SondeIndex | null> {
  return useQuery({
    queryKey: ['sondes', 'index'],
    queryFn: loadSondeIndex,
    staleTime: 60 * 60 * 1000,
    gcTime: SERIES_GC_TIME_MS,
  })
}

/**
 * Weltweite SYNOP-Meldungen der Stationsebene im Globus. Der Ingest läuft mit
 * dem Deploy (stündlich), alle 10 min nachsehen genügt; geholt wird nur,
 * solange die Ebene an ist.
 */
export function useSynop(enabled: boolean): UseQueryResult<SynopData | null> {
  return useQuery({
    queryKey: ['synop', 'latest'],
    queryFn: loadSynop,
    enabled,
    staleTime: 10 * 60 * 1000,
    refetchInterval: enabled ? 10 * 60 * 1000 : false,
    gcTime: SERIES_GC_TIME_MS,
  })
}

/** Ein einzelner Aufstieg — unveränderlich, einmal geladen genügt. */
export function useSonde(file: string | null): UseQueryResult<SondeData> {
  return useQuery({
    queryKey: ['sondes', 'file', file],
    queryFn: () => loadSonde(file as string),
    enabled: file != null,
    staleTime: Infinity,
    gcTime: SERIES_GC_TIME_MS,
  })
}

/**
 * Luftqualität am Punkt (ein Abruf für alle Größen). CAMS Europa rechnet EINEN
 * Lauf am Tag — eine Stunde Frische ist deshalb großzügig, und jeder Ort wird
 * je Sitzung praktisch nur einmal geholt.
 */
export function useAirQuality(location: LatLon | null): UseQueryResult<AirQualityData> {
  return useQuery({
    queryKey: ['air-quality', location?.lat.toFixed(4) ?? null, location?.lon.toFixed(4) ?? null],
    queryFn: () => fetchAirQuality(location!.lat, location!.lon),
    enabled: location !== null,
    staleTime: 60 * 60 * 1000,
    gcTime: SERIES_GC_TIME_MS,
    retry: 2,
    retryDelay: (attempt: number) => Math.min(8000, 1000 * 2 ** attempt),
  })
}

/** Österreichische Luftgüte-Messstellen (statisches Asset, ändert sich nicht in der Sitzung). */
export function useAtAirStations(enabled: boolean): UseQueryResult<AirStation[]> {
  return useQuery({
    queryKey: ['air-at-stations'],
    queryFn: loadAtStations,
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
  })
}

/**
 * Gemessene Stundenmittel ganz Österreichs ab `fromDay` — EIN Abruf für alle
 * Stationen, der Ort wird erst danach ausgewählt; ein Ortswechsel kostet
 * deshalb nichts. Neue Stunden kommen stündlich, daher 20 min Frische.
 */
export function useMeasuredAt(fromDay: string, enabled: boolean): UseQueryResult<MeasuredRow[]> {
  return useQuery({
    queryKey: ['air-at-measured', fromDay],
    queryFn: () => fetchMeasuredAt(fromDay),
    enabled,
    staleTime: 20 * 60 * 1000,
    gcTime: SERIES_GC_TIME_MS,
    retry: 1,
  })
}

/**
 * Laufstart des jüngsten Ensemble-Laufs laut Open-Meteo (`meta.json`, ms) —
 * oder null (unbekannt, Fehler, Mock). Ob der Wert frisch genug ist,
 * entscheidet `pickRunInit`; siehe `config/ensembleRun.ts`.
 */
export function useEnsembleRunMeta(modelId: string): UseQueryResult<number | null> {
  const dataset = runMetaDataset(modelId)
  return useQuery({
    queryKey: ['ensemble-run-meta', dataset],
    queryFn: async () => {
      if (!dataset || MOCK_MODE !== 'off') return null
      const res = await fetch(`https://ensemble-api.open-meteo.com/data/${dataset}/static/meta.json`)
      if (!res.ok) return null
      const j = (await res.json()) as { last_run_initialisation_time?: number }
      return typeof j.last_run_initialisation_time === 'number' ? j.last_run_initialisation_time * 1000 : null
    },
    staleTime: 10 * 60 * 1000,
    retry: 1,
  })
}
