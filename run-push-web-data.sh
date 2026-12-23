#!/bin/bash
# Publishes the website's data to R2. Run from cron every few minutes.
# Needs an rclone remote for the bucket; override with RCLONE_REMOTE=remote:bucket

set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
REMOTE="${RCLONE_REMOTE:-r2classictraffic:classictraffic-data}"
# rclone binary: prefer RCLONE_BIN, then the upstream build in ~/bin (the distro
# rclone 1.60.1 does a post-upload versionId HEAD that R2 answers 501 to; harmless
# but noisy, and it costs a retry HEAD per upload), then rclone on PATH.
RCLONE="${RCLONE_BIN:-$HOME/bin/rclone}"
[ -x "$RCLONE" ] || RCLONE=rclone
LOG_DIR="$DIR/cron"
LOG_FILE="$LOG_DIR/web-data-$(date +%Y-%m-%d).log"
OUT="$LOG_DIR/web-data"

mkdir -p "$OUT"
exec 9>"$LOG_DIR/web-data.lock"
flock -n 9 || exit 0

publish() {
  /usr/bin/node "$DIR/scripts/export-web-data.js" "$OUT" || return 1
  [ -f "$OUT/latest.json" ] || return 0
  # Camera index and per-camera files (rebuilt at most every half hour; the exporter
  # rewrites only files whose content changed, and rclone skips the rest). The first
  # upload is thousands of small files and may take several runs, so it never holds
  # back latest.json.
  # --size-only: compare sizes only (sizes come from the list response, so unchanged
  # files cost no per-file HEADs; rclone stores mtimes in X-Amz-Meta-Mtime object
  # metadata, which is only readable via HEAD). A content change that happens to keep
  # the same file size is caught by the nightly run-full-web-data-sync.sh.
  if [ -d "$OUT/cameras" ]; then
    timeout 240 "$RCLONE" copy "$OUT/cameras" "$REMOTE/cameras" --s3-no-check-bucket \
      --size-only --transfers 16 --checkers 32 \
      --header-upload "Cache-Control: public, max-age=900" || true
  fi
  # Per-state stats pages (only files that changed are rewritten)
  if [ -d "$OUT/states" ]; then
    timeout 120 "$RCLONE" copy "$OUT/states" "$REMOTE/states" --s3-no-check-bucket \
      --size-only --header-upload "Cache-Control: public, max-age=300" || true
  fi
  # Past days first, so latest.json never gets ahead of them
  timeout 120 "$RCLONE" copy "$OUT/days" "$REMOTE/days" --s3-no-check-bucket \
    --size-only --header-upload "Cache-Control: public, max-age=300" || return 1
  if [ -f "$OUT/stats.json" ]; then
    timeout 120 "$RCLONE" copyto "$OUT/stats.json" "$REMOTE/stats.json" --s3-no-check-bucket \
      --header-upload "Cache-Control: public, max-age=300" || true   # never hold back latest.json
  fi
  /usr/bin/node "$DIR/scripts/export-status.js" "$OUT" && timeout 60 "$RCLONE" copyto "$OUT/status.json" "$REMOTE/status.json" --s3-no-check-bucket \
    --header-upload "Cache-Control: public, max-age=60" || true   # status never holds back latest.json
  [ -f "$OUT/map.json" ] && { timeout 60 "$RCLONE" copyto "$OUT/map.json" "$REMOTE/map.json" --s3-no-check-bucket \
    --header-upload "Cache-Control: public, max-age=300" || true; }
  for f in "$OUT"/wrapped-20*.json; do
    [ -f "$f" ] && { timeout 120 "$RCLONE" copyto "$f" "$REMOTE/$(basename "$f")" --s3-no-check-bucket \
      --header-upload "Cache-Control: public, max-age=3600" || true; }
  done
  timeout 120 "$RCLONE" copyto "$OUT/latest.json" "$REMOTE/latest.json" --s3-no-check-bucket \
    --header-upload "Cache-Control: public, max-age=60"
}

START_TIME=$(date +%s)
EXIT_CODE=0
printf "=== %s ===\n" "$(date)" >> "$LOG_FILE"
publish >> "$LOG_FILE" 2>&1 || EXIT_CODE=$?

/usr/bin/node "$DIR/scripts/loki-event.js" classictraffic-web '{}' \
  "{\"exit_code\": $EXIT_CODE, \"duration_seconds\": $(( $(date +%s) - START_TIME ))}" >> "$LOG_FILE" 2>&1

find "$LOG_DIR" -name "web-data-*.log" -mtime +7 -delete 2>/dev/null || true
exit $EXIT_CODE
