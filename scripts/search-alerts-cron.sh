#!/usr/bin/env bash
# Cron diario: processa SearchAlert ("avise-me quando tiver").
# Para cada termo sem resultado roda scrape direcionado ML+Amazon
# e dispara email Resend quando o produto entra no catalogo.
# flock evita execucoes sobrepostas (scrapes podem levar ~40min).
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.search-alerts.lock
flock -n 9 || exit 0

LOG=logs/search-alerts.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npx tsx --env-file=.env scripts/search-alerts.ts >> "$LOG" 2>&1
echo "alerts exit=$? $(date -Is)" >> "$LOG"
