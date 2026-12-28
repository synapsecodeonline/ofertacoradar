#!/usr/bin/env bash
# Post automatico no TikTok via Content Posting API.
# Uso: tt-auto-cron.sh video|photo
# Horarios no crontab (fuso do servidor — ajustar p/ BRT se preciso).
set -u
cd "$(dirname "$0")/.." || exit 1
MEDIA="${1:-video}"

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.tt-auto.lock
flock -n 9 || exit 0

LOG=logs/tt-auto.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) media=$MEDIA =====" >> "$LOG"
npx tsx --env-file=.env --env-file=.env.local scripts/tt-auto.ts --media "$MEDIA" >> "$LOG" 2>&1
echo "tt-auto($MEDIA) exit=$? $(date -Is)" >> "$LOG"

find media -type f -mtime +2 -delete 2>/dev/null
