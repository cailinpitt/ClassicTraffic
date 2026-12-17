#!/bin/bash
# Usage: ./run-road-trip.sh [--highway I-75] [--mode thread|stitched|coast] [--auto] [--holiday-only] [extra args]
# If --highway is omitted, road-trip.js picks the least recently attempted highway.
# --auto: on US holiday travel days, pick a long, not-recently-run highway and post the end-to-end video.
# --holiday-only: exit quietly (no run, no telemetry) when today isn't in a holiday travel window.
# Runs a road trip with logging and Grafana Loki telemetry

set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
LOG_DIR="$DIR/cron"

# Parse --highway from args for use in lock key and logging
HIGHWAY=""
HIGHWAY_NEXT=0
for arg in "$@"; do
  if [[ "$HIGHWAY_NEXT" == "1" ]]; then
    HIGHWAY="$arg"
    HIGHWAY_NEXT=0
  fi
  if [[ "$arg" == "--highway" ]]; then
    HIGHWAY_NEXT=1
  fi
done

for arg in "$@"; do
  if [[ "$arg" == "--holiday-only" ]]; then
    /usr/bin/node -e "process.exit(require('$DIR/roadtrip/holidays.js').holidayWindow(new Date()) ? 0 : 1)" || exit 0
  fi
done

LOG_FILE="$LOG_DIR/road-trip-$(date +%Y-%m-%d).log"

mkdir -p "$LOG_DIR"

LOCKFILE="$LOG_DIR/road-trip.lock"
exec 9>"$LOCKFILE"
if ! flock -n 9; then
  echo "$(date): Road trip already running, skipping" >> "$LOG_FILE"
  exit 0
fi

read -r GRAFANA_LOKI_URL GRAFANA_USER GRAFANA_API_KEY < <(
  timeout 10 /usr/bin/node -e "const k=require('$DIR/keys.js'); console.log(k.grafana.lokiUrl, k.grafana.user, k.grafana.apiKey)"
)

cd "$DIR"

START_TIME=$(date +%s)
RUN_START="$(date)"
printf "\n\n=== $RUN_START ===\n" >> "$LOG_FILE" 2>&1
STDERR_FILE=$(mktemp)
EXIT_CODE=0

timeout 7200 /usr/bin/node "$DIR/roadtrip/road-trip.js" "$@" >> "$LOG_FILE" 2>"$STDERR_FILE" || EXIT_CODE=$?
cat "$STDERR_FILE" >> "$LOG_FILE"

RUN_OUTPUT=$(awk -v m="=== $RUN_START ===" '$0 == m {f=1; next} f' "$LOG_FILE")

# Report the highway road-trip.js actually chose (it picks when --highway is omitted)
if [[ -z "$HIGHWAY" ]]; then
  HIGHWAY=$(printf '%s\n' "$RUN_OUTPUT" | sed -n 's/.*Road Trip: \([^ ]*\) (.*/\1/p' | head -1)
fi
DURATION=$(( $(date +%s) - START_TIME ))

TIMESTAMP=$(date +%s%N)
TS=$(($(date +%s) * 1000))
PAYLOAD=$(RUN_OUTPUT="$RUN_OUTPUT" /usr/bin/node -e "
  const fs = require('fs');
  const logData = { state: 'road-trip', highway: '${HIGHWAY}', exit_code: $EXIT_CODE, duration_seconds: $DURATION, ts: $TS };
  // A thread can succeed with states missing from it
  const out = process.env.RUN_OUTPUT;
  const failed = [...new Set([...out.matchAll(/^\[(\w+)\] (?:Capture|Post) error/gm)].map(m => m[1]))];
  logData.states_posted = +(out.match(/^Posted: (\d+) states/m)?.[1] ?? 0);
  logData.states_failed = failed.length;
  logData.failed_states = failed.join(', ');
  if ($EXIT_CODE !== 0) {
    const raw = fs.readFileSync('$STDERR_FILE', 'utf8').trim();
    // Keep both ends: the message is at the top, ffmpeg's reason at the bottom.
    logData.error = raw.length > 2000 ? raw.slice(0, 700) + ' ... ' + raw.slice(-1300) : raw;
  }
  console.log(JSON.stringify({
    streams: [{
      stream: { job: 'classictraffic', state: 'road-trip', highway: '${HIGHWAY}' },
      values: [['$TIMESTAMP', JSON.stringify(logData)]]
    }]
  }));
")
rm -f "$STDERR_FILE"
curl -s --max-time 30 -X POST "${GRAFANA_LOKI_URL}/loki/api/v1/push" \
  -u "${GRAFANA_USER}:${GRAFANA_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" \
  > /dev/null 2>&1 || true

find "$LOG_DIR" -name "road-trip-*.log" -mtime +7 -delete 2>/dev/null || true

exit $EXIT_CODE
