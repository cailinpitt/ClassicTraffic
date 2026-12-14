#!/bin/bash
# Usage: ./run-storm-watch.sh [extra args passed to node]
# Runs scripts/storm-watch.js with locking, dated logging and Grafana Loki telemetry.

set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
LOCK_KEY="storm-watch"
LOG_DIR="$DIR/cron"
LOG_FILE="$LOG_DIR/$LOCK_KEY-$(date +%Y-%m-%d).log"

mkdir -p "$LOG_DIR"

exec 9>"$LOG_DIR/$LOCK_KEY.lock"
if ! flock -n 9; then
  echo "$(date): [$$] storm watch already running, skipping" >> "$LOG_FILE"
  exit 0
fi

read -r GRAFANA_LOKI_URL GRAFANA_USER GRAFANA_API_KEY < <(
  timeout 10 /usr/bin/node -e "const k=require('$DIR/keys.js'); console.log(k.grafana.lokiUrl, k.grafana.user, k.grafana.apiKey)"
)

cd "$DIR"

START_TIME=$(date +%s)
printf "\n\n=== $(date) ===\n" >> "$LOG_FILE" 2>&1
OUTPUT_FILE=$(mktemp)
EXIT_CODE=0
timeout 900 /usr/bin/node "$DIR/scripts/storm-watch.js" "$@" > "$OUTPUT_FILE" 2>&1 || EXIT_CODE=$?
cat "$OUTPUT_FILE" >> "$LOG_FILE"
DURATION=$(( $(date +%s) - START_TIME ))

TIMESTAMP=$(date +%s%N)
TS=$(($(date +%s) * 1000))
PAYLOAD=$(/usr/bin/node -e "
  const out = require('fs').readFileSync('$OUTPUT_FILE', 'utf8');
  const started = [...out.matchAll(/^Started (\S+) (.+?) on /gm)].map(m => m[1] + ': ' + m[2]);
  const logData = { exit_code: $EXIT_CODE, duration_seconds: $DURATION, started: started.length, started_states: started.join(', '), ts: $TS };
  // Lookups that failed without failing the run
  logData.lookup_errors = [...out.matchAll(/cameras unavailable \(|^Zone \S+: /gm)].length;
  if ($EXIT_CODE !== 0) {
    const raw = out.trim();
    logData.error = raw.length > 2000 ? raw.slice(-2000) : raw;
  }
  console.log(JSON.stringify({
    streams: [{ stream: { job: 'classictraffic-storm' }, values: [['$TIMESTAMP', JSON.stringify(logData)]] }],
  }));
")
rm -f "$OUTPUT_FILE"
curl -s --max-time 30 -X POST "${GRAFANA_LOKI_URL}/loki/api/v1/push" \
  -u "${GRAFANA_USER}:${GRAFANA_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" \
  > /dev/null 2>&1 || true

find "$LOG_DIR" -name "$LOCK_KEY-*.log" -mtime +7 -delete 2>/dev/null || true

exit $EXIT_CODE
