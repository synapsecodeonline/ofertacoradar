#!/usr/bin/env bash
# Limpeza diaria de disco na VPS — roda via cron (ver AGENTS.md).
# Remove so o que e regeneravel/descartavel:
#   - build cache docker com +24h (imagens/containers/volumes intactos)
#   - imagens dangling (sem tag)
#   - journals do systemd com +7d
#   - /tmp com +2d
# Log em logs/cleanup.log.
set -u
cd "$(dirname "$0")/.." || exit 1

LOG=logs/cleanup.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

{
  echo "===== $(date -Is) ====="
  echo "-- antes: $(df -h / | awk 'NR==2{print $3"/"$2" ("$5")"}')"
  docker builder prune -af --filter "until=24h" 2>&1 | tail -2
  docker image prune -f 2>&1 | tail -1
  journalctl --vacuum-time=7d 2>&1 | tail -1
  find /tmp -maxdepth 1 -mindepth 1 -mtime +2 -exec rm -rf {} + 2>/dev/null
  echo "-- depois: $(df -h / | awk 'NR==2{print $3"/"$2" ("$5")"}')"
} >> "$LOG" 2>&1
