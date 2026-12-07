#!/usr/bin/env bash
# Wrapper do scrape Shopee para cron.
# Preferencia: container Docker (deploy/shopee). Fallback: execucao local.
# Shopee precisa de sessao logada (shopee-login.ts) — se o log
# mostrar 3 bloqueios seguidos, refaca o login.
set -u
cd "$(dirname "$0")/.." || exit 1

SHOPEE_DIR="deploy/shopee"
if docker info >/dev/null 2>&1; then
  docker compose -f "$SHOPEE_DIR/docker-compose.yml" --profile scrape run --rm scrape >> logs/shopee-cron.log 2>&1
  exit $?
fi

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:$PATH"

mkdir -p logs
LOG=logs/shopee-scrape.log
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) [local] =====" >> "$LOG"
npx tsx --env-file=.env scripts/shopee-scrape.ts --pages "${SHOPEE_PAGES:-1}" --max-new "${SHOPEE_MAX_NEW:-10}" --delay "${SHOPEE_DELAY:-5000}" >> "$LOG" 2>&1
echo "scrape exit=$? $(date -Is)" >> "$LOG"
