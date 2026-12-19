#!/bin/bash
# Usage: ./run-meta.sh <script-name> [extra args passed to node]
# Runs a script in meta/ with per-script locking and dated logging under cron/
# Example: ./run-meta.sh engagement-repost

set -uo pipefail

SCRIPT="$1"
shift
DIR="$(cd "$(dirname "$0")" && pwd)"

LOCK_KEY="meta-$SCRIPT"
LOG_DIR="$DIR/cron"
LOG_FILE="$LOG_DIR/$LOCK_KEY-$(date +%Y-%m-%d).log"

mkdir -p "$LOG_DIR"

# Prevent overlapping runs
LOCKFILE="$LOG_DIR/$LOCK_KEY.lock"
exec 9>"$LOCKFILE"
if ! flock -n 9; then
  echo "$(date): [$$] meta script $SCRIPT already running, skipping" >> "$LOG_FILE"
  exit 0
fi

# Load Grafana credentials from keys.js (single node invocation)
read -r GRAFANA_LOKI_URL GRAFANA_USER GRAFANA_API_KEY < <(
  timeout 10 /usr/bin/node -e "const k=require('$DIR/keys.js'); console.log(k.grafana.lokiUrl, k.grafana.user, k.grafana.apiKey)"
)

cd "$DIR"

START_TIME=$(date +%s)
printf "\n\n=== $(date) ===\n" >> "$LOG_FILE" 2>&1
OUTPUT_FILE=$(mktemp)
EXIT_CODE=0
timeout "${META_TIMEOUT:-600}" /usr/bin/node "$DIR/meta/$SCRIPT.js" "$@" > "$OUTPUT_FILE" 2>&1 || EXIT_CODE=$?
cat "$OUTPUT_FILE" >> "$LOG_FILE"
DURATION=$(( $(date +%s) - START_TIME ))

# Push run telemetry to Grafana Loki under its own job so meta runs don't skew
# the per-state panels. Each "Reposted <state> [url]" line also becomes one entry in
# job=classictraffic-reposts, with the score from the candidate line for that URL.
TIMESTAMP=$(date +%s%N)
TS=$(($(date +%s) * 1000))
PAYLOAD=$(/usr/bin/node -e "
  const fs = require('fs');
  const out = fs.readFileSync('$OUTPUT_FILE', 'utf8');
  const candidates = {};
  for (const m of out.matchAll(/^\s+\[([^\]]+)\] score=(\d+) \((\d+)L\/(\d+)R\/(\d+)C\) (\S+)/gm)) {
    candidates[m[6]] = { score: +m[2], likes: +m[3], reposts: +m[4], replies: +m[5], url: m[6] };
  }
  const reposted = [...out.matchAll(/^Reposted (\S+)(?: (\S+))?/gm)].map(m => ({ state: m[1], url: m[2] }));
  const repostedStates = reposted.map(r => r.state);
  const logData = {
    script: '$SCRIPT', exit_code: $EXIT_CODE, duration_seconds: $DURATION,
    reposted: repostedStates.length, reposted_states: repostedStates.join(', '), ts: $TS,
  };
  // Accounts whose feed couldn't be read; the run still exits 0
  logData.fetch_failed = [...out.matchAll(/^\[\S+\] fetch failed/gm)].length;
  if ($EXIT_CODE !== 0) {
    const raw = out.trim();
    logData.error = raw.length > 2000 ? raw.slice(-2000) : raw;
  }
  const streams = [{
    stream: { job: 'classictraffic-meta', script: '$SCRIPT' },
    values: [['$TIMESTAMP', JSON.stringify(logData)]]
  }];
  if (repostedStates.length) {
    streams.push({
      stream: { job: 'classictraffic-reposts' },
      values: reposted.map(({ state, url }, i) => [
        String(BigInt('$TIMESTAMP') + BigInt(i)),
        JSON.stringify({ state, ...(url && candidates[url]), ts: $TS }),
      ]),
    });
  }
  console.log(JSON.stringify({ streams }));
")
rm -f "$OUTPUT_FILE"
curl -s --max-time 30 -X POST "${GRAFANA_LOKI_URL}/loki/api/v1/push" \
  -u "${GRAFANA_USER}:${GRAFANA_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" \
  > /dev/null 2>&1 || true

# Rotate: delete logs for this lock key older than 7 days
find "$LOG_DIR" -name "$LOCK_KEY-*.log" -mtime +7 -delete 2>/dev/null || true

exit $EXIT_CODE
