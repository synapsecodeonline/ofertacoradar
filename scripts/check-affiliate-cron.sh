#!/usr/bin/env bash
# Cron diario: valida que links ML/Amazon chegam na loja com os
# parametros de comissao (matt_tool/matt_word, tag). Alerta por
# email se quebrar. flock evita sobreposicao.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.check-affiliate.lock
flock -n 9 || exit 0

LOG=logs/affiliate-check.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npx tsx --env-file=.env scripts/check-affiliate.ts >> "$LOG" 2>&1
echo "affcheck exit=$? $(date -Is)" >> "$LOG"
