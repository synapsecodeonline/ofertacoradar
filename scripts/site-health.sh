#!/usr/bin/env bash
# Monitor de uptime do site — cron a cada 5min.
# Se /api/health responder 200, pinga o check do healthchecks.io.
# Se falhar, pinga /fail (alerta imediato). Se o PC estiver desligado
# o cron nem roda — o HC alerta pela ausencia de ping (dead man's switch).
#
# Setup: criar um check em healthchecks.io e colocar a URL ping em
# SITE_HEALTHCHECK_URL no .env (mesmo formato do KIT_HEALTHCHECK_URL).
set -u
cd "$(dirname "$0")/.." || exit 1

# carrega so a var necessaria sem depender de dotenv
HC_URL=$(grep '^SITE_HEALTHCHECK_URL=' .env 2>/dev/null | cut -d= -f2- | tr -d '"'"'"' \r')
LOG="logs/site-health.log"
mkdir -p logs
log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

[ -z "$HC_URL" ] && exit 0  # monitor nao configurado — no-op silencioso

if curl -sf --max-time 15 "https://ofertacoradar.com.br/api/health" >/dev/null; then
  curl -sf --max-time 10 "$HC_URL" >/dev/null || log "ERRO: ping HC falhou (site OK)"
else
  curl -sf --max-time 10 "$HC_URL/fail" >/dev/null || log "ERRO: ping HC/fail falhou"
  log "site DOWN — /api/health nao respondeu"
fi
