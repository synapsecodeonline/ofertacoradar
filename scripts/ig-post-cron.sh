#!/usr/bin/env bash
# Post automatico no Instagram: escolhe uma oferta do catalogo (--pick),
# gera feed+story+reel e publica via Graph API. Roda 2x/dia no cron
# (almoco e noite — horarios de maior engajamento no BR). flock evita
# execucoes sobrepostas; logs/.ig-post-seen deduplica os produtos.
set -u
cd "$(dirname "$0")/.." || exit 1

NODE_DIR="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)"
export PATH="$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

exec 9>/tmp/.ig-post.lock
flock -n 9 || exit 0

LOG=logs/ig-post.log
mkdir -p logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ] && tail -c 524288 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

echo "===== $(date -Is) =====" >> "$LOG"
npx tsx --env-file=.env --env-file=.env.local scripts/instagram-coupon.ts --pick --post >> "$LOG" 2>&1
echo "ig-post exit=$? $(date -Is)" >> "$LOG"

# Limpa midias antigas (feed/story/reel sao regerados a cada post)
find media -type f -mtime +2 -delete 2>/dev/null
