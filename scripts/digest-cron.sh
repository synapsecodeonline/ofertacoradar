#!/usr/bin/env bash
# Cron semanal (domingo ~19h): digest de ofertas por email para a
# lista Subscriber. flock evita execucoes sobrepostas.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.weekly-digest.lock
flock -n 9 || exit 0

LOG=logs/weekly-digest.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npm run digest:weekly >> "$LOG" 2>&1
echo "digest exit=$? $(date -Is)" >> "$LOG"
