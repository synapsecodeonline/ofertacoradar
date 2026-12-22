#!/usr/bin/env bash
# Post automatico no Instagram no padrao do kit (/api/card).
# Uso: ig-auto-cron.sh feed|story|reel|insights
# Horarios por midia no crontab (picos de engajamento BR):
#   reel  8h   — descoberta/manha
#   feed  12h30— almoco
#   story 15h / 18h / 21h — stories ao longo do dia
set -u
cd "$(dirname "$0")/.." || exit 1
MEDIA="${1:-feed}"

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.ig-auto.lock
flock -n 9 || exit 0

LOG=logs/ig-auto.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) media=$MEDIA =====" >> "$LOG"
if [ "$MEDIA" = "insights" ]; then
  npx tsx --env-file=.env --env-file=.env.local scripts/ig-auto.ts --insights >> "$LOG" 2>&1
else
  npx tsx --env-file=.env --env-file=.env.local scripts/ig-auto.ts --media "$MEDIA" >> "$LOG" 2>&1
fi
echo "ig-auto($MEDIA) exit=$? $(date -Is)" >> "$LOG"

# Limpa midias antigas (IG ja baixou na publicacao)
find media -type f -mtime +2 -delete 2>/dev/null
