#!/usr/bin/env bash
# Patch no bundle do dashboard Chatwoot: nome do contato na lista de
# conversas nao trunca mais — wrap normal em vez de ellipsis/nowrap.
#
# Por que existe: o Chatwoot nao tem opcao de CSS custom pro dashboard
# e o CSS mora dentro do JS fingerprintado (vite). O patch e um sed
# na classe utilitaria do elemento .conversation--user.
#
# PERDA O PATCH se o container chatwoot-rails for recriado/upgradado —
# rode este script de novo depois (ou pos-upgrade de imagem).
# Rodar no HOST da VPS (onde esta o docker):
#   bash deploy/chatwoot/patch-conv-name.sh
set -euo pipefail

CONTAINER="${CHATWOOT_CONTAINER:-chatwoot-rails}"
MARK_OLD='capitalize pt-0.5 text-ellipsis overflow-hidden whitespace-nowrap flex-1 min-w-0'
MARK_NEW='capitalize pt-0.5 whitespace-normal break-words flex-1 min-w-0'

docker exec "$CONTAINER" sh -c '
  set -e
  patched=0
  already=0
  for f in /app/public/vite/assets/*.js; do
    if grep -q "capitalize pt-0.5 whitespace-normal break-words flex-1 min-w-0" "$f"; then
      already=1
    fi
    if grep -q "pt-0.5 text-ellipsis overflow-hidden whitespace-nowrap" "$f"; then
      sed -i "s/capitalize pt-0.5 text-ellipsis overflow-hidden whitespace-nowrap flex-1 min-w-0/capitalize pt-0.5 whitespace-normal break-words flex-1 min-w-0/g" "$f"
      echo "patched: $f"
      patched=1
    fi
  done
  if [ "$patched" = "1" ]; then exit 0; fi
  [ "$already" = "1" ] && { echo "ja esta patchado"; exit 0; }
  echo "marker nao encontrado — bundle mudou (upgrade?), revisar classes"; exit 1
'
echo "OK — hard refresh (Ctrl+F5) no dashboard pra pegar o asset novo."
