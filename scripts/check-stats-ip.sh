#!/usr/bin/env bash
# Cron diario: mantem STATS_EXCLUDE_IPS atualizado com o IP publico
# atual. Se o provedor trocou o IP, adiciona o novo na lista do .env
# e recria o container site-web (env_file e runtime — nao precisa
# rebuild). IPs antigos ficam na lista (CGNAT pode reusar).
set -u
cd "$(dirname "$0")/.." || exit 1

ENV_FILE=".env"
LOG="logs/stats-ip.log"
mkdir -p logs
log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

CURRENT=$(curl -s --max-time 10 https://api.ipify.org || true)
if ! [[ "$CURRENT" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  log "ERRO: nao consegui obter IP publico ('$CURRENT')"
  exit 1
fi

CURRENT_LIST=$(grep '^STATS_EXCLUDE_IPS=' "$ENV_FILE" | cut -d= -f2- | tr ',' ' ')
if [[ " $CURRENT_LIST " == *" $CURRENT "* ]]; then
  exit 0  # IP ja esta na lista — nada a fazer
fi

# adiciona o IP novo a lista existente
NEW_LIST=$(echo "$CURRENT_LIST $CURRENT" | tr ' ' ',' | sed 's/,,*/,/g; s/^,//; s/,$//')
sed -i "s|^STATS_EXCLUDE_IPS=.*|STATS_EXCLUDE_IPS=$NEW_LIST|" "$ENV_FILE"
log "IP mudou/novo: $CURRENT — lista agora: $NEW_LIST"

# recria site-web com o novo env (sem rebuild — env_file e runtime)
docker compose --env-file .env -f deploy/site/docker-compose.yml up -d >> "$LOG" 2>&1 \
  && log "site-web recriado com STATS_EXCLUDE_IPS atualizado" \
  || log "ERRO ao recriar site-web"
