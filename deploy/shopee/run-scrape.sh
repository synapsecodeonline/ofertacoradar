#!/usr/bin/env bash
# Scrape Shopee agendado: roda o shopee-scrape com cota pequena por
# execucao (Shopee e agressiva anti-bot — melhor varias execucoes
# curtas do que uma longa).
set -u
cd /app

LOG=/app/logs/shopee-scrape.log
mkdir -p /app/logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) [docker] =====" >> "$LOG"
# "$@" primeiro: args do dispatcher (admin) tem precedencia — o arg()
# dos scrapers usa a 1a ocorrencia da flag.
npx tsx --env-file=.env scripts/shopee-scrape.ts "$@" --pages "${SHOPEE_PAGES:-1}" --max-new "${SHOPEE_MAX_NEW:-10}" --delay "${SHOPEE_DELAY:-5000}" >> "$LOG" 2>&1
SC=$?
echo "scrape exit=$SC $(date -Is)" >> "$LOG"
# propaga a falha — sem isso o echo final devolvia exit 0 e o
# dispatcher achava que tinha dado tudo certo
exit $SC
