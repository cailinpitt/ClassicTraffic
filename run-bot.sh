#!/bin/bash
# Usage: ./run-bot.sh <state> [--lock-key <key>] [extra args passed to node]
# Runs a bot with logging and Grafana Loki telemetry

set -euo pipefail

STATE="$1"
shift
DIR="$(cd "$(dirname "$0")" && pwd)"

# Parse optional --lock-key before forwarding remaining args to node
LOCK_KEY="$STATE"
EXTRA_ARGS=()
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--lock-key" ]]; then
    LOCK_KEY="$2"
    shift 2
  else
    EXTRA_ARGS+=("$1")
    shift
  fi
done

LOG_DIR="$DIR/cron"
LOG_FILE="$LOG_DIR/$LOCK_KEY-$(date +%Y-%m-%d).log"

mkdir -p "$LOG_DIR"

# Runs that never start are reported separately, so they don't skew run panels
report_skip() {
  timeout 30 /usr/bin/node "$DIR/scripts/loki-event.js" classictraffic-skips \
    "{\"state\":\"$LOCK_KEY\"}" "{\"state\":\"$LOCK_KEY\",\"reason\":\"$1\"}" 9>&- >> "$LOG_FILE" 2>&1 || true
}

# Prevent overlapping runs: if this bot is already running, skip this invocation
LOCKFILE="$LOG_DIR/$LOCK_KEY.lock"
exec 9>"$LOCKFILE"
if ! flock -n 9; then
  echo "$(date): [$$] Bot $LOCK_KEY already running, skipping" >> "$LOG_FILE"
  report_skip locked
  exit 0
fi
export RUN_ID="$$"

# Load Grafana credentials from keys.js (single node invocation)
read -r GRAFANA_LOKI_URL GRAFANA_USER GRAFANA_API_KEY < <(
  timeout 10 /usr/bin/node -e "const k=require('$DIR/keys.js'); console.log(k.grafana.lokiUrl, k.grafana.user, k.grafana.apiKey)"
)

# Check if bot is enabled via LaunchDarkly
FLAG_EXIT=0
timeout 10 /usr/bin/node "$DIR/scripts/check-flag.js" "$STATE" 2>/dev/null || FLAG_EXIT=$?
if [ "$FLAG_EXIT" -eq 1 ]; then
  echo "$(date): Bot $STATE is disabled via feature flag, skipping" >> "$LOG_FILE"
  report_skip disabled
  exit 0
fi

# Run from project root so relative paths (e.g. ./cron/recent.json) resolve correctly
cd "$DIR"

# Run bot, capturing stderr separately so errors can be included in Grafana on failure
START_TIME=$(date +%s)
printf "\n\n=== $(date) ===\n" >> "$LOG_FILE" 2>&1
STDERR_FILE=$(mktemp)
EXIT_CODE=0
BOT_TIMEOUT=$(timeout 10 /usr/bin/node "$DIR/states/$STATE.js" --get-timeout 2>/dev/null) || true
if ! [[ "$BOT_TIMEOUT" =~ ^[0-9]+$ ]]; then BOT_TIMEOUT=7200; fi
timeout "$BOT_TIMEOUT" /usr/bin/node "$DIR/states/$STATE.js" "${EXTRA_ARGS[@]}" >> "$LOG_FILE" 2>"$STDERR_FILE" || EXIT_CODE=$?
cat "$STDERR_FILE" >> "$LOG_FILE"
DURATION=$(( $(date +%s) - START_TIME ))

# Push run telemetry to Grafana Loki
# Use node to build the payload so error strings are properly JSON-escaped
TIMESTAMP=$(date +%s%N)
TS=$(($(date +%s) * 1000))
PAYLOAD=$(/usr/bin/node -e "
  const fs = require('fs');
  const logData = { state: '$LOCK_KEY', exit_code: $EXIT_CODE, duration_seconds: $DURATION, ts: $TS };
  if ($EXIT_CODE !== 0) {
    const raw = fs.readFileSync('$STDERR_FILE', 'utf8').trim();
    // Keep both ends: the message is at the top, ffmpeg's reason at the bottom.
    logData.error = raw.length > 2000 ? raw.slice(0, 700) + ' ... ' + raw.slice(-1300) : raw;
  }
  console.log(JSON.stringify({
    streams: [{
      stream: { job: 'classictraffic', state: '$LOCK_KEY' },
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

# Rotate: delete logs for this lock key older than 7 days
find "$LOG_DIR" -name "$LOCK_KEY-*.log" -mtime +7 -delete 2>/dev/null || true

exit $EXIT_CODE
