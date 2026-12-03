#!/bin/sh
# Pings every URL listed below (one per line), logs one line per URL, keeps the last 1000 lines.
URLS="
https://YOUR-BACKEND-URL/health
https://ANOTHER-BACKEND-URL/health
"
LOG="$HOME/ping-backend.log"
for URL in $URLS; do
  echo "$(date -Is) $URL $(curl -s -o /dev/null -m 30 -w '%{http_code}' "$URL")" >> "$LOG"
done
tail -n 1000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
