#!/usr/bin/env bash
# Cron (30min): sorteia produto em destaque e atualiza a mensagem das
# campanhas do widget Chatwoot (card de oferta no chat).
# O widget cacheia campanhas por 1h — a troca aparece em ate ~1h.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.chatwoot-offer.lock
flock -n 9 || exit 0

LOG=logs/chatwoot-offer.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npx tsx --env-file=.env --env-file=deploy/chatwoot/.env scripts/chatwoot-offer.ts >> "$LOG" 2>&1
