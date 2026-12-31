# Contexto para a IA (Ofertaço Radar) — uso no Kaggle

Este arquivo é o briefing do projeto para qualquer IA/agente que vá mexer
no código a partir da VM do Kaggle (Ollama `qwen3-coder:30b` via SSH, ou
Devin via túnel SSH). **`AGENTS.md` é a fonte de verdade completa** — leia
antes de qualquer mudança. Este arquivo resume o essencial operacional.

## O que é

Agregador brasileiro de ofertas — reúne produtos/cupons de dezenas de
lojas (Mercado Livre, Amazon, Magalu, Shopee...) via afiliados, com
preços verificados diariamente, alertas de preço e SEO programático.

Produção: VPS Hostinger + Docker → ver `NEXT_PUBLIC_SITE_URL` no `.env` ·
Repositório: `github.com/synapsecodeonline/ofertacoradar` (público).

## Stack e layout

- **Next.js 16** (App Router, `cacheComponents` OFF) + Prisma 6 +
  PostgreSQL (`pg-site`, schema `ofertacoradar`) + Tailwind.
- `src/app/` — páginas públicas (`/`, `/ofertas`, `/categoria/[slug]`,
  `/categoria/[slug]/[tipo]`, `/loja/[slug]`, `/busca/[termo]`, `/queda`,
  `/ranking`, `/categorias`, `/buscas`, `/produto/[id]`), APIs
  (`/api/pv`, `/api/notify`, `/api/search`, `/api/ir`, `/api/admin/*`),
  feeds (`/feed/google.xml`, `/sitemap.xml`, `/sitemaps/*`).
- `src/lib/` — lógica: `upsert.ts` (ingest), `syncer.ts` (sync contínuo),
  `feed.ts`/`mercadolivre.ts`/`amazon.ts`/`awin.ts` (fontes),
  `price-drops.ts`, `ranking.ts`, `searches.ts`, `search-terms.ts`,
  `categories.ts`, `lojas.ts`, `format.ts`, `memo.ts` (`memoTtl`),
  `db.ts` (`prisma` web / `syncPrisma` pool separado).
- `scripts/` — jobs agendados no cron da VPS (syncs, alertas, digest,
  retenção, backups).

## Comandos

```bash
npm install
npm run dev
npm run build        # obrigatório antes de commitar
npx tsc --noEmit     # typecheck (rode `npx next typegen` se reclamar de PageProps)
npm test             # vitest — 110+ testes
npm run db:push      # aplica mudanças do schema (CUIDADO: produção)
```

## Regras duras (resumo — detalhes no AGENTS.md)

- **`memoTtl` só cacheia strings** — serialize objetos com `JSON.stringify`.
- Listagens públicas SEMPRE usam `CARD_SELECT` (`src/lib/card-select.ts`);
  escopo público = prefixos `prod-lomadee:`/`camp-lomadee:`/`ml:`/`aw:`/`amz:`,
  `isRx:false`, preço>0, `endsAt` não vencido, `imageUrl` não nulo.
- `Product.searchText` é mantido por trigger — **nunca preencher manual**.
- `saneOldPrice()` em TODO ingest; `cleanTitle()`/`cleanCouponTitle()` em
  TODA superfície que mostra título.
- Base só tem produtos ativos — desativar = deletar via `product-purge.ts`
  (tombstones em `ScriptState` `dead-links` barram recriação).
- Admin = senha única (`ADMIN_PASSWORD` → cookie HMAC); rate limits
  in-memory em endpoints públicos; `isBot`/IP excluído/`stats_off` filtram
  estatísticas mas gravam `*_filtered` para forense.
- `NEXT_PUBLIC_*` é inline em build-time — mudança de env exige rebuild.
- Syncs têm locks + heartbeat + backoff de erro em `src/lib/sync-lock.ts`
  — não contornar.

## Como trabalhar neste repo via Kaggle

1. `git clone https://github.com/synapsecodeonline/ofertacoradar` (público).
2. A VM do Kaggle **não tem Postgres nem o `.env` de produção** — o app
   não sobe completo lá. Use a VM para: escrever código, rodar
   `npx tsc --noEmit`, `npm test`, `npm run build` (build não precisa de
   banco), e revisão/debaters de arquitetura.
3. Para validar contra dados reais, gere `git diff > melhorias.patch` e o
   Devin aplica + testa localmente na máquina com o banco.
4. Nunca commitar `.env`, dumps de banco ou segredos.

## Sessões paralelas (rodar vários projetos ao mesmo tempo)

Cada notebook `kaggle/kaggle-ollama.ipynb` é **independente**: importar e
rodar os 3 notebooks abre 3 VMs separadas no Kaggle, cada uma com seu
próprio Ollama, sshd e túnel Pinggy. As portas internas (11434, 2222)
são iguais mas **nunca conflitam** — são máquinas diferentes.

- A célula de clone grava `/kaggle/working/PROJETO.txt` e a célula **PG-1**
  imprime `>>> PROJETO:` junto do `tcp://host:porta` — use isso para saber
  qual túnel SSH pertence a qual repo.
- **Cota de GPU é compartilhada** (~30h/semana por conta): 3 sessões
  T4×2 drenam ~3× mais rápido. Para uso esporádico ok; para uso pesado,
  escalone.
- **Pinggy grátis pode limitar túneis simultâneos** — se a PG-1 do 2º/3º
  notebook falhar ou não imprimir endereço, rode a célula de novo; cada
  túnel é independente e expira em ~60min.
- Sessões interativas simultâneas podem ficar na fila do Kaggle — se uma
  VM demorar para subir GPU, é normal; o modelo (~20GB) baixa em minutos
  no datacenter do Kaggle.

## Como usar a IA (Gemini API — sem GPU, sem Ollama)

A IA roda via **Gemini API** (Google AI Studio — modelo oficial do Kaggle
Models, endpoint OpenAI-compatible gratuito). A célula 1 do notebook grava
`/kaggle/working/.iakey` a partir do secret `GOOGLE_API_KEY` (peça grátis em
https://aistudio.google.com) e usa o secret `GH_TOKEN` para configurar o
`git credential.helper` (push automático, sem pedir senha).

**Não precisa de GPU** — Settings do notebook: Accelerator **None**,
Internet ON. A VM sobe em segundos e não consome cota de GPU.

### Chat simples (sem ferramentas)

```bash
cd /kaggle/working/ofertacoradar
bash kaggle/ia-cli.sh chat "sua pergunta"        # resposta direta
bash kaggle/ia-cli.sh chat --ctx "pergunta"      # injeta CONTEXTO/README/AGENTS
python3 kaggle/ia.py --ctx --prompt-file /tmp/p.txt --out /tmp/r.txt   # file-based
```

### Agente (executa comandos, edita arquivos, testa, commita)

```bash
bash kaggle/ia-cli.sh agent                      # chat interativo agente
bash kaggle/ia-cli.sh agent "adicione testes para X"   # one-shot
```

Ferramentas: `shell`, `read_file`, `write_file`, `git commit/push`.
O system prompt injeta `kaggle/CONTEXTO.md` + `AGENTS.md` + `README.md`
automaticamente — o modelo já "conhece" o projeto.

### Trocar de modelo

Default `gemini-2.5-flash`. Outros modelos Gemini:

```bash
IA_MODEL=gemini-2.5-pro bash kaggle/ia-cli.sh agent
IA_MODEL=gemini-2.0-flash bash kaggle/ia-cli.sh chat "..."
```

Se aparecer erro 429 (rate limit do free tier), troque de modelo ou
espere alguns minutos.

### Ollama local (fallback opcional — não é mais o padrão)

Só se quiser modelo open local: `bash kaggle/ia-cli.sh local pull
qwen3-coder:30b`, `bash kaggle/ia-cli.sh local run qwen3-coder:30b`,
`bash kaggle/ia-cli.sh agent-local "tarefa"`. Exige GPU T4x2 e download
de ~18GB — evite, o Gemini API é melhor e mais rápido.

## Acesso SSH + chat — passo a passo completo

### 1. Subir a VM (no Kaggle, por projeto)

1. Abra `kaggle/kaggle-ollama.ipynb` deste repo no Kaggle
   (File → Import Notebook, ou baixe o arquivo e suba).
2. Settings (painel direito): **Accelerator = None**, **Internet = ON**.
3. Rode as células **na ordem**: **1** (token+teste), **clone**, **6b**,
   **SSH-1** e **TS-1/TS-2** (ou PG-1).
   > **VM reiniciou?** — rode **APENAS a última célula (MAGICA)**: ela sobe
   > token + repo + sshd + túnel Pinggy de uma vez. As células 1-7 só
   > precisam rodar na primeira vez.

### 2. Escolher o acesso SSH — Tailscale (recomendado) ou Pinggy

#### A) Tailscale — IP fixo, NUNCA expira (recomendado)

Requer conta grátis em **login.tailscale.com** (uma vez só) e o Tailscale
instalado no PC (`sudo apt install tailscale && sudo tailscale up` ou app
oficial). Depois, no Kaggle:

1. Rode as células **TS-1** e **TS-2** (seção Tailscale do notebook).
2. O TS-1 imprime um link `login.tailscale.com/a/xxxxx` — abra no
   navegador e aprove (1x por VM).
3. O TS-2 imprime o **IP fixo** `100.x.x.x` e expõe o sshd via
   `tailscale serve`.

> **Atenção**: o container do Kaggle não tem `/dev/net/tun`, então o
> daemon roda em **modo userspace** (`--tun=userspace-networking`) e o
> acesso SSH é via `tailscale serve --tcp=2222` — as células já fazem
> isso automaticamente. Não tente `tailscaled` sem essa flag.

Conexão (o IP é permanente enquanto a VM viver — sem túnel, sem expirar):

```bash
kaggle-ssh 100.x.x.x            # porta 2222 assumida automaticamente
# ou salve o IP uma vez e use:  kaggle-ssh ts
```

#### B) Pinggy — fallback (expira ~60min, endereço muda)

A célula **PG-1** imprime o túnel:

```
tcp://xxxxx-34-26-133-182.run.pinggy-free.link:36839
>>> PROJETO: <NOME DO PROJETO> — repo: <repo>
```

Conexão (copie o `tcp://` **novo** a cada vez — o antigo nunca mais resolve):

```bash
kaggle-ssh tcp://<HOST>:<PORTA>
# ex: kaggle-ssh tcp://qwwjt-34-26-133-182.run.pinggy-free.link:40975
```

### 3. Conversar com a IA

```bash
cd /kaggle/working/ofertacoradar
bash kaggle/ia-cli.sh chat --ctx "leia o CONTEXTO e o README e me resuma as regras"
bash kaggle/ia-cli.sh agent      # agente com ferramentas reais
```

### 4. Rodar os 3 projetos ao mesmo tempo

Cada notebook = **VM separada**: repo clonado, sshd e túnel próprios.
Sem GPU, cada VM é leve — pode rodar os 3 em paralelo sem gastar cota
de GPU nenhuma. Cada PG-1 imprime `>>> PROJETO:` identificando qual
túnel é de qual repo.

## Repo público — clone automático (3 tentativas)

Este repo é **público** no GitHub. A célula de clone e a MAGICA tentam
nesta ordem, todas automáticas:

1. `git clone` anônimo (`GIT_TERMINAL_PROMPT=0`, 3 retries) — funciona da
   maioria dos lugares, mas o GitHub às vezes responde **401 para git
   vinda de IP de datacenter** (foi o que aconteceu no Kaggle).
2. `git clone` com o secret **`GH_TOKEN`** dos Kaggle Secrets
   (Add-ons → Secrets → Add Secret → name `GH_TOKEN`, value = Personal
   Access Token do GitHub com escopo `repo`). **Recomendado cadastrar** —
   é o caminho garantido (o `GH_TOKEN` também alimenta git push e clone).
3. **Tarball do `codeload.github.com`** — baixa o repo como `.tar.gz`
   (host diferente, não pede auth), extrai e monta um `git init` local
   para `git diff`/patch continuarem funcionando.

Se as 3 falharem, a célula imprime `repo NAO clonado` — rode a célula de
clone de novo ou verifique o secret `GH_TOKEN`.

## Deploy na VPS

A VM não tem a chave SSH da VPS por padrão — para o agente fazer deploy
(`ssh vps 'cd /opt/... && git pull && docker compose up -d'`), guarde a
chave privada da VPS em `/kaggle/working/.vps_key` (chmod 600) e peça ao
agente para usar `ssh -i /kaggle/working/.vps_key`.

## Outros backends openai-compat

O `ia-agent.py`/`ia.py` aceitam qualquer API OpenAI-compatible via env:

```bash
IA_BACKEND=openai IA_API_BASE=<url> IA_API_KEY=<key> IA_MODEL=<model> \
  python3 kaggle/ia-agent.py "tarefa"
```

Funciona com Groq, Gemini (endpoint OpenAI-compat), OpenRouter etc.
O backend padrão do `ia-cli.sh` já é a Gemini API — sem flags extras.
