#!/usr/bin/env bash
# Cron semanal (domingo 6h): recategoriza produtos, retencao de
# dados e dedup cross-source. Migrado do GitHub Actions
# (recategorize.yml) — la rodava no Supabase legado; aqui usa o
# pg-site local. flock evita execucoes sobrepostas.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.recategorize.lock
flock -n 9 || exit 0

LOG=logs/recategorize.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npm run recategorize -- --apply >> "$LOG" 2>&1
echo "recategorize exit=$? $(date -Is)" >> "$LOG"
npm run retention >> "$LOG" 2>&1
echo "retention exit=$? $(date -Is)" >> "$LOG"
npm run dedup >> "$LOG" 2>&1
echo "dedup exit=$? $(date -Is)" >> "$LOG"
