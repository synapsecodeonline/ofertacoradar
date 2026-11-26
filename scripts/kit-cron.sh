#!/usr/bin/env bash
# Cron diario 8h: gera e envia o kit diario (4 ofertas com foto)
# via Resend. Migrado do GitHub Actions (kit.yml) — la rodava no
# banco ERRADO (Supabase legado); aqui usa o pg-site local.
# flock evita execucoes sobrepostas.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.kit-daily.lock
flock -n 9 || exit 0

LOG=logs/kit-daily.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npm run kit:daily >> "$LOG" 2>&1
echo "kit exit=$? $(date -Is)" >> "$LOG"
