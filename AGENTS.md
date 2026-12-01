<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Comandos

- `npm run dev` — dev server
- `npm run build` / `npm run start` — build e produção
- `npm run sync` — importa ofertas para o Postgres via Prisma
- `npm run checklinks` — varredura única: remove (deleta) produtos cujo link do parceiro está morto (404/página "não encontrada"); `ml:` não é checado (anti-bot)
- `npm run db:push` — aplica mudanças do `prisma/schema.prisma`
- Banco: **PostgreSQL local dedicado `pg-site`** (container `pg-site-postgres` via compose `deploy/pg/` (projeto `pg-site`, serviço `postgres`), rede `ofertacorador-db`, volume `pg-site-data`) — substituiu o Supabase em nov/2026. Prisma 6 `prisma-client-js`, schema em `@@schema("ofertacoradar")` — as tabelas vivem no schema `ofertacoradar` (não `public`); `search_path=ofertacoradar,public` está setado no banco e na role.
- `DATABASE_URL` host = `127.0.0.1:5432` (scripts/scrapers no PC); container `site-web` recebe override `pg-site:5432` via `deploy/site/docker-compose.yml`. `connection_limit=5`. O sync em background usa `syncPrisma` (`src/lib/db.ts`) com pool próprio `connection_limit=2` para não competir com as queries da página — `src/lib/syncer.ts` e `src/lib/mercadolivre.ts` importam `syncPrisma as prisma`.
- **Catalogo cheio (~22k+)**: `SYNC_QUOTA_*` no `.env` controla o teto por fonte no `scripts/sync.ts` (sync manual completo); o syncer continuo (`src/lib/syncer.ts`) nao tem cota — importa tudo das orgs afiliadas. `ML_MAX_OFFSET=1000` (busca ML ~33 pag/query × 47 queries). Upsert tem validacao dura: url http(s), price>0, imageUrl/affiliateUrl http(s) — invalido nem entra. `npm run retention` (semanal) agora tambem purga produtos com `endsAt` vencido. `npm run purge:inactive` remove inativos legados.
- **Egress**: era problema do Supabase (pooler cobrava por byte — 63GB/mês medido). Hoje o banco é local, sem custo de egress, mas as regras continuam valendo por performance: listagens SEMPRE usam `CARD_SELECT` (`src/lib/card-select.ts`, so os campos do card — `description`/urls ficam de fora); feed/sitemap usam cache em memoria `memoTtl` (`src/lib/memo.ts`, container longevo); kit usa `KIT_SELECT`. Nao voltar a `findMany` sem select em rotas publicas.
- **Base so tem produtos ativos**: "desativar" = deletar a linha via `src/lib/product-purge.ts` (`purgeProducts`/`purgeProductsByIds` — apaga PriceHistory junto; Click sai em cascade). Link morto tambem grava tombstone em `ScriptState` key `dead-links` (cap 20k) para o feed nao recriar — `upsertByExternalId` barra externalId tombado. `scripts/purge-inactive.ts` limpa inativos legados.
- Syncs `maybeSync*` (Lomadee/ML/Awin/Amazon) têm **backoff de 10min após falha** (`errorBackoffActive` em `src/lib/sync-lock.ts`, chave `${key}:err`) — sem isso cada pageview/cron retentava na hora e a retry storm sufocava o pool, travando a home. `force=true` ignora o backoff.
- `NEXT_PUBLIC_SITE_URL` — domínio canônico usado em sitemap/metadata/JSON-LD (fallback: localhost)
- `.env.example` documenta todas as env vars (sem valores). Ao adicionar var nova, registrar lá.
- **Admin = senha única** (`ADMIN_PASSWORD` → cookie `admin_session` HMAC, 30 dias; rotas em `src/app/api/admin/login|logout|session`, helpers em `src/lib/adminAuth.ts`). Supabase Auth foi removido — não reintroduzir. Toda rota `/api/admin/*`, `/api/card`, `/api/instagram/kit` e as paginas `/admin/*` usam `isAdmin()` de `src/lib/admin.ts`. Endpoints publicos (`/api/pv`, `/api/notify`, `/api/search`) tem rate limit in-memory em `src/lib/ratelimit.ts`.
- Testes: `npm test` (vitest, `src/**/*.test.ts`).
- Loading: **barra de progresso no topo, nunca overlay** — nada bloqueia a tela (scroll/cliques livres). Boot (F5/primeira visita): script inline no `layout.tsx` injeta uma barrinha fixed no topo (z-190, `pointer-events:none`) que trickle até ~92% e some no `window.load` (failsafe 8s). Navegação interna: `TopProgress` (`src/components/TopProgress.tsx`, z-210) cobre cliques, forms GET, `popstate` e `pushState/replaceState` + watcher de URL a cada 200ms; o início é amarrado à URL de destino (`navTarget`). O router do Next NÃO passa por `window.fetch` de forma observável — a prova de "carregou" é o DOM: MutationObserver em `document.documentElement` quieto ~500ms + rede same-origin zerada (contador de fetch/XHR com body drenado), sustentado ~800ms; **NÃO espera imagens** (CDN do ML/Amazon pendura — era a causa dos ~30s do overlay antigo); failsafe 8s + watchdog 12s. NÃO existem `loading.tsx`/skeletons nem overlay fullscreen.
- Widget Chatwoot: `src/components/ChatwootWidget.tsx` (`next/script` afterInteractive, montado no root layout). URL/token via `NEXT_PUBLIC_CHATWOOT_BASE_URL`/`NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` (default `chat.ofertacoradar.com.br`). **Oferta no chat**: campanhas "Oferta em destaque" (display_id 2=apex, 3=www; `trigger_rules {url, time_on_page:8}` — `url` é OBRIGATÓRIO, sem ele o filtro do widget quebra) mostram card ~8s após entrar (só widget fechado e visitante SEM conversa prévia; exige clique p/ criar a conversa). `scripts/chatwoot-offer.ts` (cron 15min via `chatwoot-offer-cron.sh`) sorteia produto do top-1500 c/ desconto excluindo os últimos ~150 exibidos (`logs/.chatwoot-offer-seen`) e faz PATCH na `message` das campanhas via API (`CHATWOOT_API_TOKEN` do `deploy/chatwoot/.env`) — mensagem é ESTÁTICA com produto embutido (não usar Liquid: o card mostra o template cru). Widget cacheia campanhas 1h.
- **IP de casa**: `scripts/check-stats-ip.sh` (cron 6h17) compara o IP público atual com `STATS_EXCLUDE_IPS` do `.env`; se mudou, adiciona e recria o `site-web` (env_file é runtime, sem rebuild). Log em `logs/stats-ip.log`.
- **Estatísticas**: pageviews (`Event`) e cliques (`Click`) ignoram bots (`isBot`), admin logado (cookie `admin_session`), IPs em `STATS_EXCLUDE_IPS` (csv, ex: IP público de casa — `src/lib/excludedIps.ts`) e cookie `stats_off` (opt-out via `/api/stats-off`, 1 ano). Hits filtrados NÃO somem: gravam `Event` tipo `click_filtered:{bot|ip|ua|optout|admin}` / `pageview_filtered:{motivo}` — KPIs usam match exato `"click"`/`"pageview"` então não poluem, mas permitem forense de compras sem clique visível. `isBot` só filtra apps de mensagem (WhatsApp/Telegram) quando o UA NÃO tem engine de browser — o navegador interno do WhatsApp conta como visitante real.
- **`NEXT_PUBLIC_*` é inlinada no bundle em build-time**: no Docker (`deploy/site/`), rebuild exige `docker compose --env-file .env -f deploy/site/docker-compose.yml up -d --build`.

## Notas

- Next.js 16 com `cacheComponents` desligado (renderização dinâmica simples).
- Fontes de afiliado (prefixo em `Product.externalId`): `camp-lomadee:` = oferta/cupom **Lomadee**, `prod-lomadee:` = produto **Lomadee**, `ml:` = produto **Mercado Livre**, `aw:` = produto **Awin**. `LOMADEE_API_KEY` (API Lomadee) ou `FEED_URL` (XML/JSON genérico → `fetchFeed`, também Lomadee). API tem precedência.
- Sync Lomadee roda em **dois ciclos independentes** na `SyncState`: `main` (catálogo: `brands → campaigns → products → done`, atualiza preços) e `links` (validação HTTP de links/imagens, ciclo próprio ~30min) — a validação de links NÃO pode voltar pro ciclo principal (eram ~17h e seguravam os preços ~1x/dia).
- API Lomadee: limite de 20 itens/página em brands/campaigns, rate limit 60 req/min, 500 intermitente em algumas páginas (sync pula e segue). Paginação: campaigns/orders usam `meta`, brands usa `pagination`, products usa `count`.
- Feed XML: campos mapeados de forma tolerante (title/name, price/preco, link/url, image/imagem etc.).
- Atenção: API de produtos retorna URL direta da loja; link comissionado pode exigir feed XML lomadeezado ou shortener (`POST /affiliate/shortener/url`).
- Redirect de afiliado: `/ir/[id]` registra clique e redireciona para `affiliateUrl` (ou `url`; produtos `prod-lomadee:` sem affiliateUrl geram `lmdee.link` via shortener, cacheado em `TrackedLink`).
- **Sem duplicatas, nunca** — `upsertByExternalId` bloqueia criar produto
  com título idêntico (case-insensitive) já ativo de OUTRA fonte
  (camp- isento: cupons de lojas diferentes não são o mesmo produto);
  `npm run dedup` (semanal no `recategorize-cron.sh`) consolida duplicatas
  cross-source por título normalizado + cluster de preço ±20%,
  mantendo a fonte com comissão própria (ml:/amz: > aw:/camp- > prod-).
- `Product.discountPct` — % de desconto calculado no sync (alimenta ordenação "Maior desconto" e relacionadas). Manter atualizado em `scripts/sync.ts` e `src/lib/syncer.ts`.
- **Títulos de exibição**: `cleanTitle()` em `src/lib/format.ts` colapsa espaços e remove pontuação pendurada no fim (`/`, `.`, `!`, `?` etc.) — feeds entregam título sujo e o texto saía feio no reel/cards/site. Usar em TODA superfície que mostra `product.title` ao usuário (ProductCard, página do produto, SearchBar, `/api/card`, `/api/bf`, `toKitItem` do instagramKit, feed google.xml). O `/feed/google.xml` tem um `cleanTitle` LOCAL extra que também remove texto promocional (GMC reprova) — não confundir os dois.
- **Disco**: era limite do Supabase free (500MB) — resolvido com a migração pro `pg-site` local. `upsert.ts` só insere PriceHistory quando o preço MUDA, e `npm run retention` (semana, no `recategorize-cron.sh`) apaga PriceHistory>180d (exceto o menor preço — página usa só `_min`), Event>90d, Click>180d. O workflow `db-disk.yml` ficou obsoleto (monitorava disco do Supabase).
- **Backup**: dump completo em `backups/` (`ofertacorador-full.dump` + `prelaunch-*.dump`). **Automático**: `scripts/backup-db.sh` (cron 4h15) faz pg_dump -Fc dentro do container, valida com `pg_restore --list` e copia p/ `backups/ofertacoradar-AAAAMMDD-HHMM.dump`, mantendo os últimos 14. Manual: `docker exec pg-site-postgres pg_dump -U ofertacorador -d ofertacorador -Fc -f /tmp/x.dump && docker cp pg-site-postgres:/tmp/x.dump backups/` (user/db `ofertacorador` ≠ schema `ofertacoradar` — nomes da infra são com 'o', as tabelas com 'a'). Restore testado nov/2026: `pg_restore` em banco novo funciona direto.
- Home tem abas/ordenação/filtros via query params: `aba` (ofertas|lojas|ml|awin — cada aba e uma fonte, sem misturar), `q`, `categoria`, `loja`, `ordem` (desconto|recentes|terminando|populares), `pagina`, `bf` (1 = visão Black Friday: só `discountPct >= 10`). URLs `/ir/` ficam fora do sitemap e são `Disallow` no robots.
- **Busca por keywords** usa `Product.searchText` — coluna mantida por trigger `product_searchtext` (concatena title+description+merchant, `lower` + `unaccent`; função `ofertacoradar.f_unaccent`). NÃO preencher manualmente no create/update. Índice `product_searchtext_trgm` (GIN pg_trgm) acelera os ILIKEs. `src/lib/search-terms.ts` (`searchTerms`/`foldTerm`) gera os termos AND. Bundle da home cacheado 2min via `memoTtl` (chave `home:*`); `/api/search` cacheia 60s por termo.
- Rotinas agendadas: **cron local** (`crontab -l`) — `amz-cron.sh` 7h, `ml-cron.sh` 9h, `search-alerts-cron.sh` 11h, `check-affiliate-cron.sh` 12h, `lomadee-orders-cron.sh` 12h30 (reconcilia pedidos Lomadee x cliques — `scripts/lomadee-orders.ts`, snapshot em ScriptState `lomadee-orders`), `scrape-dispatch.sh` 1min, `kit-cron.sh` 8h, `recategorize-cron.sh` dom 6h (recategorize+retention+dedup), `backup-db.sh` 4h15, `site-health.sh` */5min (uptime → healthchecks.io via `SITE_HEALTHCHECK_URL`), `chatwoot-offer-cron.sh` */15min, `check-stats-ip.sh` 6h17. **NÃO usar GitHub Actions pros jobs de banco**: `secrets.DATABASE_URL` aponta pro Supabase legado (banco errado — split-brain); kit/recategorize migrados pro cron local em nov/2026 — `.github/workflows/` foi removido junto com o Supabase/Vercel.
- Queries pesadas do kit (`ORDER BY discountPct` em ~20k produtos) cobertas pelo índice `Product_kit_discount_idx` + `withRetry` no `daily-kit.ts` — statement_timeout do Postgres é transitório quando o sync compete.
- Cards do kit (`/api/card/[id]`, anexos do email): o `next/og` **não embute webp** (imagens `ml:` são .webp — saíam sem foto). A rota baixa a imagem com UA de browser + retry, converte webp/avif/svg p/ PNG via `sharp` (dependência explícita) e passa **data URI** pro renderer — nunca depender de `<img src>` remoto no satori. Logo da loja idem. Cache em memória 6h/400 urls (`imgCache` na rota). `?requireImage=1` → 404 se não houver foto utilizável; o `daily-kit.ts` valida cada item com esse param, substitui falhas por candidatos do pool e **só envia o email com exatamente 4 produtos com foto** (senão aborta + healthcheck /fail).
- Tabelas: o schema Prisma usa `@@schema("ofertacoradar")` em todos os models — criar tabelas novas com `CREATE SCHEMA ofertacoradar` já existente + `CREATE TABLE ofertacoradar."X"`. `db push` funciona no Postgres local (sem pooler). `search_path=ofertacoradar,public` cobre queries sem qualificação.
- Scrape **Mercado Livre** (`ml:`) é via **sessão logada + Playwright**
  (`scripts/ml-scrape.ts`), NÃO pela API — o ML bloqueia preços de
  terceiros (403 PolicyAgent) e busca anônima (account-verification).
  Sessão: `scripts/ml-login.ts` salva o perfil persistente
  `~/.config/ofertacoradar/ml-profile2` (expira — refazer login quando
  o scrape logar "sessao provavelmente expirou"). Cron local
  `scripts/ml-cron.sh` (crontab 9h) → `deploy/ml/` (mesma imagem
  Playwright do `deploy/amazon/`). URLs: `lista.mercadolivre.com.br/{slug}`
  (slug com hífens, offset `_Desde_N` de 48), queries em `QUERIES`.
  `ML_SYNC=0` desliga o loop de API (queima rate limit à toa — sem uso).
  Comissão ML: `/ir/` monta `/{slug}/p/{catalogId}?matt_tool_id&matt_event_ts&matt_d2id&matt_tracing_id&tracking_id` (padrão do painel de afiliados ML; `matt_tool`/`matt_word` legados vão junto como hedge).
  Scrapers registram resultado em `ScriptState` `scrape:{ml|amz}`
  (`reportScrape` em `src/lib/scrape-state.ts`) e o botão no
  `/admin/servicos` grava `scrape-request:{src}` — o dispatcher
  local `scripts/scrape-dispatch.sh` (cron 1min, flock) executa no
  host (Docker ou fallback local) e limpa o pedido. Mesmo esquema
  pro Amazon (`deploy/amazon/`).
- **Cotas diárias**: ML `--max-new 10`/dia (9h) e Amazon `--max-new 10`/dia
  (7h) — os defaults estão em `deploy/{ml,amazon}/run-scrape.sh` e nos
  fallbacks `scripts/{ml,amz}-cron.sh`; `--queries` do admin/dispatcher
  continua fundo e sem cota baixa (o admin passa `--max-new` explícito).
- **"Avise-me quando tiver"** (`SearchAlert`): busca sem resultado mostra
  `AlertSignup` (autocomplete do `SearchBar` + estado vazio da home) →
  `POST /api/notify {email, query}` → `after()` dispara
  `maybeQueueAlertScrape` (`src/lib/alert-scrape.ts`) que enfileira
  `scrape-request:{ml,amz}` pro dispatcher local (cap
  `SEARCH_ALERTS_AUTOSCRAPE_MAX`=3 termos/dia) →
  `scripts/search-alerts.ts` (cron 11h via `search-alerts-cron.sh`, flock)
  procura no catálogo; se não achar roda scrape direcionado ML+Amazon com o
  termo (`--queries`, ML `--pages 3 --max-new 15`, AMZ `--max-new 10`) e
  reprocura; achou → email Resend (`RESEND_*`) com top 3 ofertas e marca
  `notifiedAt`. `attempts` (max `SEARCH_ALERTS_TRIES`=5) evita loop eterno;
  `SEARCH_ALERTS_MAX`=4 termos c/ scrape por execução. Status em
  `ScriptState` key `search-alerts`.
  No navegador: `src/lib/alerts-client.ts` (localStorage `alertas-busca`,
  TTL 24h) guarda os termos cadastrados — mesmo termo não pede email de
  novo, termo novo reutiliza o último email (`alerta-email-ultimo`), e o
  `removeAlert` no autocomplete limpa o termo quando o produto aparece
  no catálogo. SEM aviso de saída (modal/beforeunload foram descartados —
  browser não permite UI custom em beforeunload).
- Scrape Amazon roda em **Docker** (`deploy/amazon/`, imagem `mcr.microsoft.com/playwright` + repo montado): cron `amz-cron.sh` chama `docker compose run --rm scrape` com fallback local se Docker estiver off. Precisa de IP residencial (Amazon bloqueia datacenter) e sessão em `~/.config/ofertacoradar/amz-state.json` (montada no container). Profile `scrape` — não sobe com `up -d`.
- **Site self-hosted local** (`deploy/site/`): Next.js `output: standalone` em Docker (`ofertacoradar-site`), container `site-web` na rede `chatwoot_default`, sem porta publicada — acesso só via tunnel. Subir/rebuild: `docker compose --env-file .env -f deploy/site/docker-compose.yml up -d --build` (o `--env-file` alimenta os build args `NEXT_PUBLIC_*`). Vercel/Supabase removidos — o site é 100% self-hosted neste compose + tunnel.
- **Chatwoot self-hosted local** (`deploy/chatwoot/`, WSL2 + Docker Desktop): compose com `chatwoot/chatwoot:v4.17.1-ce`, **`pgvector/pgvector:pg16`** (obrigatório — schema usa extensão `vector`), redis:7-alpine, caddy. `.env` local (não commitar — tem segredos). Subir: `docker compose up -d`; `SIDEKIQ_CONCURRENCY=2`/`RAILS_MAX_THREADS=3` no `.env` economizam RAM (site de baixo tráfego); migrations: `docker compose exec rails bundle exec rails db:chatwoot_prepare`. Exposição pública via container `chatwoot-tunnel` (cloudflared) com **túnel nomeado** `chat.ofertacoradar.com.br` → `rails:3000` **e `ofertacoradar.com.br`/`www` → `site-web:3000`** (o site Next.js também sai por esse túnel — container `site-web` na rede `chatwoot_default`, sem porta publicada, `NODE_OPTIONS=--max-old-space-size=512`); credenciais em `deploy/chatwoot/cloudflared/` (gitignored). DNS na Cloudflare — registros do site "DNS only" (proxy OFF). O túnel serve `chat.` → rails e `ofertacoradar.com.br`/`www` → site-web (ver `cloudflared/config.yml`).
- **Auto-atendente 24/7** (`deploy/chatwoot/bot/`): container Node sem deps que recebe webhooks do Agent Bot **"Ofertaço Radar"** (`outgoing_url` → `https://chat.ofertacoradar.com.br/bot-hook/hook`, path roteado no `cloudflared/config.yml` → `bot:3000`), chama OpenRouter (`OPENROUTER_*` no `.env`) e responde como AgentBot. Depois de postar, **re-lê a conversa pra confirmar que a mensagem gravou** (o POST pode retornar sucesso sem persistir — retenta 2x e loga `FALHOU gravar resposta`). Também **abre a conversa** (`toggle_status → open`) — conversas `pending` não aparecem no filtro "Open". **Auto-conecta o bot a TODAS as inboxes** a cada 10min via `set_agent_bot` — inbox nova (WhatsApp/Telegram/Instagram) passa a ser atendida sozinha. Tokens no `.env`: `CHATWOOT_API_TOKEN` (user, leitura) e `CHATWOOT_BOT_TOKEN` (agent bot, responder — bots CE só acessam `messages#create`). Captain Tasks (Copilot) usa OpenRouter via `llm.yml`/`llm_models.json` montados no compose; "Ask Copilot" livre é Enterprise-only (não existe no CE).
- **Feed Google Merchant Center** (`/feed/google.xml`): `image_link` passa por **proxy próprio `/api/img?u=`** (server-side, UA browser, cache 24h, anti-SSRF) — resolve URLs com espaços e CDNs que bloqueiam Googlebot. Títulos passam por `cleanTitle()` que remove texto promocional (grátis/oferta/promoção/black friday) — GMC reprova. `identifier_exists=false` (sem GTIN). Descrição ≤2500 chars. Exclusões de imagem problematica (monocromática/morta — reprovações GMC) ficam em `ScriptState` key `gmc-feed-exclude`, lidas por `src/lib/gmc-exclude.ts` e filtradas no feed; alimentado por `scripts/gmc-img-scan.ts` (`SAMPLE=N` testa sem gravar).
- **Estado do Chatwoot** (configurado via `rails runner`, não pela UI): inbox WebWidget "Ofertaço Radar" (website_token `MXgaVtRYrRwZkG5BZQftAYhK`, `allowed_domains` restrito ao domínio, greeting pt-BR, CSAT, email collect, sender professional); **Help Center** portal `central-de-ajuda` (pt_BR, 9 artigos, URL `/hc/central-de-ajuda`) ligado ao inbox — o widget mostra o link sozinho; inbox **"API / Integrações"** (Channel::Api + AgentBot "Ofertaço Radar", token em `CHATWOOT_API_TOKEN` no `.env` do chatwoot — usar `api_access_token` header nas chamadas `/api/v1/accounts/1/...`); labels Site/Cupom/Frete/Pedido/Reclamacao/Duvida; canned responses `oi cupom frete prazo humano`; automation rule "Conversas do site" (conversation_created no inbox 1 → label Site). `ENABLE_ACCOUNT_SIGNUP=false` (só admin entra). **SMTP**: Resend via `smtp.resend.com:587` + `SMTP_ENABLE_STARTTLS_AUTO=true` — porta 465 sem `SMTP_SSL=true` dá timeout (bug corrigido). Canais Meta (WhatsApp/FB/IG) pendentes de credenciais; Telegram precisa de bot token; Captain (IA) precisa de chave LLM.
