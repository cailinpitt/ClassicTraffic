#!/bin/bash
# Nightly safety-net sync of the website data trees to R2. Run from cron once a day.
#
# The every-5-minutes push (run-push-web-data.sh) copies these trees with rclone
# --size-only, which compares file sizes only (sizes come from the list response, so
# unchanged files cost no per-file HEADs). A content change that happens to keep the
# same file size would be missed by that, so this job runs a full copy that also
# compares modtimes (rclone stores them in the X-Amz-Meta-Mtime object metadata) and
# re-uploads any such files. Steady-state cost is ~27k object reads/day.

set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
REMOTE="${RCLONE_REMOTE:-r2classictraffic:classictraffic-data}"
# rclone binary: prefer RCLONE_BIN, then the upstream build in ~/bin (see
# run-push-web-data.sh for why), then rclone on PATH.
RCLONE="${RCLONE_BIN:-$HOME/bin/rclone}"
[ -x "$RCLONE" ] || RCLONE=rclone
LOG_DIR="$DIR/cron"
LOG_FILE="$LOG_DIR/full-sync-$(date +%Y-%m-%d).log"
OUT="$LOG_DIR/web-data"

mkdir -p "$OUT"
exec 9>"$LOG_DIR/web-data.lock"
flock -n 9 || exit 0

sync_tree() {
  local sub="$1" ttl="$2"
  [ -d "$OUT/$sub" ] || return 0
  timeout 600 "$RCLONE" copy "$OUT/$sub" "$REMOTE/$sub" --s3-no-check-bucket \
    --header-upload "Cache-Control: public, max-age=$ttl" || return 1
}

EXIT_CODE=0
printf "=== %s ===\n" "$(date)" >> "$LOG_FILE"
{
  sync_tree cameras 900 || EXIT_CODE=1
  sync_tree states 300 || EXIT_CODE=1
  sync_tree days 300 || EXIT_CODE=1
} >> "$LOG_FILE" 2>&1

find "$LOG_DIR" -name "full-sync-*.log" -mtime +7 -delete 2>/dev/null || true
exit $EXIT_CODE
