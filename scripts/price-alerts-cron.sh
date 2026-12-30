#!/usr/bin/env bash
# Cron diario: "avise-me se o preco baixar" — compara o preco atual
# dos produtos com Subscriber.productId contra o baseline gravado em
# ScriptState (pal:{id}) e dispara email Resend quando ha queda >=
# PRICE_ALERTS_DROP_MIN (default 2%). flock evita execucoes
# sobrepostas.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.price-alerts.lock
flock -n 9 || exit 0

LOG=logs/price-alerts.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npx tsx --env-file=.env scripts/price-alerts.ts >> "$LOG" 2>&1
echo "price-alerts exit=$? $(date -Is)" >> "$LOG"
