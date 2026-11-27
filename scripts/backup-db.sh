#!/usr/bin/env bash
# Backup diario do Postgres local (pg-site) — dump custom (-Fc).
# Roda pg_dump DENTRO do container, valida o arquivo com
# `pg_restore --list` e so copia pro host se estiver integro
# (evita os dumps de 0 bytes que ja apareceram em backups/).
# Retencao: mantem os ultimos BACKUP_KEEP dumps datados.
set -u
cd "$(dirname "$0")/.." || exit 1

CONTAINER="pg-site-postgres"
DB_USER="${POSTGRES_USER:-ofertacorador}"
DB_NAME="${POSTGRES_DB:-ofertacorador}"
DEST="backups"
KEEP=14
LOG="logs/backup.log"
mkdir -p "$DEST" logs
log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

exec 9>"logs/.backup-db.lock"
flock -n 9 || { log "outra execucao em andamento — saindo"; exit 0; }

TS=$(date '+%Y%m%d-%H%M')
TMP="/tmp/ofertacoradar-$TS.dump"
OUT="$DEST/ofertacoradar-$TS.dump"

docker exec "$CONTAINER" pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc -f "$TMP" \
  || { log "ERRO: pg_dump falhou"; docker exec "$CONTAINER" rm -f "$TMP"; exit 1; }

# integridade: lista o indice do dump; dump corrompido/vazio falha aqui
ENTRIES=$(docker exec "$CONTAINER" pg_restore --list "$TMP" 2>/dev/null | grep -c ";")
SIZE=$(docker exec "$CONTAINER" stat -c %s "$TMP" 2>/dev/null || echo 0)
if [ "${ENTRIES:-0}" -lt 10 ] || [ "${SIZE:-0}" -lt 100000 ]; then
  log "ERRO: dump invalido (entries=$ENTRIES size=$SIZE) — descartado"
  docker exec "$CONTAINER" rm -f "$TMP"
  exit 1
fi

docker cp "$CONTAINER:$TMP" "$OUT" || { log "ERRO: docker cp falhou"; exit 1; }
docker exec "$CONTAINER" rm -f "$TMP"
chmod 644 "$OUT" 2>/dev/null || true
log "OK: $OUT ($SIZE bytes, $ENTRIES entradas)"

# rotacao: remove dumps datados alem dos KEEP mais recentes
ls -1t "$DEST"/ofertacoradar-*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old" && log "rotacao: removido $old"
done
