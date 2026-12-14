#!/bin/bash
# Schedules today's sunset post for every state. Run daily at midnight via cron:
#   0 0 * * * /home/cailin/Development/ClassicTraffic/schedule-sunsets.sh
# Use --dry-run to print the schedule instead.

set -euo pipefail

DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
source "$DIR/scripts/schedule-lib.sh"
init_log_file sunsets-schedule

log "Scheduling sunset posts"

TIMES=$(/usr/bin/node "$DIR/scripts/sunset-times.js")
while read -r STATE START SUNSET; do
  schedule_at "$(date -d "@$START" +%H:%M)" "$DIR/run-bot.sh $STATE --lock-key $STATE-sunset --event sunset --sun-at $SUNSET"
done <<< "$TIMES"

log "Done scheduling"

rotate_logs sunsets-schedule
