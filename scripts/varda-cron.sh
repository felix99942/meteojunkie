#!/usr/bin/env bash
# Ein Varda-Lauf für den systemd-Timer (scripts/systemd/varda-ingest.*):
# rechnen (scripts/varda-ingest.py), dann nach R2 hochladen. Läuft auf dem
# Laptop, nicht im Deploy — GitHub Actions hat keine GPU.
#
# Einstellungen und Zugangsdaten aus ~/.config/meteojunkie/varda.env (chmod 600):
#   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, CLOUDFLARE_ACCOUNT_ID   für den Upload
#   VARDA_HOME, VARDA_WORK, VARDA_LD_LIBRARY_PATH                   optional
# Fehlen die R2-Angaben, wird nur gerechnet (lokal sichtbar über `npm run dev`).
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE="${VARDA_ENV:-$HOME/.config/meteojunkie/varda.env}"
# shellcheck disable=SC1090
[[ -f "$ENV_FILE" ]] && set -a && source "$ENV_FILE" && set +a

# Ohne Netz kein Lauf — sauber beenden statt mit Fehler. NICHT nm-online:
# direkt nach dem Aufwachen meldet NetworkManager noch den Zustand von vor
# der Bereitschaft, nm-online kehrt sofort zurück, und der erste Abruf
# scheiterte an der Namensauflösung (so am 03.11. und 04.11., jeder Lauf
# tot). Gewartet wird deshalb, bis der Host der Startwerte WIRKLICH antwortet.
net_ok() { curl -sfI --max-time 10 -o /dev/null https://data.geo.admin.ch/api/stac/v1/; }
for _ in $(seq 60); do net_ok && break; sleep 10; done
if ! net_ok; then
  echo "kein Netz nach 10 Minuten — kein Lauf"
  exit 0
fi

VARDA_HOME="${VARDA_HOME:-$HOME/varda-test}"
export VARDA_HOME
export PATH="$HOME/.local/bin:$PATH"

# Auf die fällige Analyse warten: sie erscheint 2:43–2:45 h nach dem Termin
# (gemessen), der Timer startet knapp danach. Käme sie einmal später, fände der
# Lauf nur den schon gerechneten Stand, und der Termin fiele ganz aus. Fällig ist
# der jüngste 6-h-Termin, der mindestens 2 h zurückliegt. Bis zu 45 Minuten, danach
# gilt, was da ist. Mit Argumenten (--run …) wird nicht gewartet.
if [[ $# -eq 0 ]]; then
  ref=$(date -u -d '2 hours ago' +%Y%m%d%H)
  due="${ref:0:8}$(printf %02d $(( 10#${ref:8:2} / 6 * 6 )))"
  for _ in $(seq 22); do
    have=$("$VARDA_HOME/.venv-fc/bin/python" scripts/varda-ingest.py --latest 2>/dev/null || true)
    [[ -n "$have" && ! "$have" < "$due" ]] && break
    echo "Analyse $due noch nicht da (neueste: ${have:-unbekannt}) — warte"
    sleep 120
  done
fi

# SPEICHER: Varda braucht gemessen 24–27 GB RAM plus 3–8 GB Swap, der Laptop hat
# 30 + 7 GB — es bleibt kaum Luft. Am 02.12.2026 lief daneben ein 12-GB-Prozess,
# der Kernel schoss Varda ab (OOM), und der Termin fiel aus. Deshalb vor JEDEM
# Versuch warten, bis RAM + freier Swap reichen (höchstens 30 min, dann trotzdem —
# lieber ein Versuch als keiner). Dass das Skript den Abschuss überhaupt überlebt
# und erneut versuchen kann, macht `OOMPolicy=continue` im Dienst: sonst beendet
# systemd nach einem OOM die ganze Unit samt diesem Skript.
VARDA_MIN_MEM_GB="${VARDA_MIN_MEM_GB:-28}"
mem_gb() { awk '/^(MemAvailable|SwapFree):/ { kb += $2 } END { print int(kb / 1048576) }' /proc/meminfo; }
wait_for_memory() {
  for _ in $(seq 30); do
    (( $(mem_gb) >= VARDA_MIN_MEM_GB )) && return 0
    echo "nur $(mem_gb) GB frei (RAM + Swap), Varda braucht ~$VARDA_MIN_MEM_GB — warte"
    sleep 60
  done
  echo "nach 30 min nur $(mem_gb) GB frei — versuche es trotzdem"
}
run_varda() {
  wait_for_memory
  "$VARDA_HOME/.venv-fc/bin/python" scripts/varda-ingest.py "$@"
}

# Erzeugungszeit statt Laufkennung: ein neu gerechneter Lauf mit derselben
# Kennung (vorher nur ein Probelauf mit --lead 12) muss trotzdem hoch
stamp() { grep -o '"generated":"[^"]*"' public/nwp/varda/meta.json 2>/dev/null || true; }
before=$(stamp)
# Bis zu drei Versuche, je 10 Minuten Abstand: scheitert der Abruf (Analyse doch
# noch lückenhaft, Netz kurz weg) oder schiesst der Kernel den Lauf ab, fiele sonst
# der ganze Termin aus. Vor jedem Versuch wird wieder auf Speicher gewartet.
# Ein Wiederholversuch nach 5 Minuten reichte nicht (09.12. 00 UTC): beim ersten
# Versuch fehlte der KENDA-Analyse noch der Druck (`KeyError: 'P'`), obwohl
# `--latest` den Termin schon meldete, beim zweiten riss der Download ab, und
# der Termin fiel aus.
VARDA_ATTEMPTS="${VARDA_ATTEMPTS:-3}"
attempt=1
until run_varda "$@"; do
  if (( attempt >= VARDA_ATTEMPTS )); then
    echo "Lauf $VARDA_ATTEMPTS-mal gescheitert — Termin fällt aus"
    exit 1
  fi
  attempt=$(( attempt + 1 ))
  echo "Lauf gescheitert — Versuch $attempt von $VARDA_ATTEMPTS in 10 Minuten"
  sleep 600
done
after=$(stamp)

if [[ "$before" == "$after" ]]; then
  echo "kein neuer Lauf — nichts hochzuladen"
  exit 0
fi
if [[ -z "${R2_ACCESS_KEY_ID:-}" ]]; then
  echo "keine R2-Zugangsdaten in $ENV_FILE — nur lokal abgelegt"
  exit 0
fi
# Punktwerte für die Verifikation nur KOPIEREN (Worker übernimmt und löscht)
scripts/upload-data.sh nwp/varda --copy verify/points/varda
# hochgeladen = erledigt: sonst lüde jeder Lauf alle früheren Punktdateien
# wieder hoch, und der Worker übernähme längst gelöschte noch einmal
rm -f public/verify/points/varda/*.json
