# Pendências — Ofertaço Radar

> Atualizado em 30/12/2026. Itens agrupados por o que
> depende de você, de terceiros, ou de código.

## ⏳ Dependem de ação sua / terceiros

- [x] ~~Conta Resend~~ — domínio `ofertacoradar.com.br` verificado;
      envio liberado com `RESEND_FROM=kit@ofertacoradar.com.br`.
- [x] ~~Domínio próprio~~ — `ofertacoradar.com.br` + `www` self-hosted via
      Traefik/Let's Encrypt no VPS Hostinger → container `site-web`. SSL automático;
      `NEXT_PUBLIC_SITE_URL` atualizado; Search Console verificado e sitemap
      processado (índice + sub-sitemaps de 1000 URLs).
- [x] ~~Mercado Livre~~ — OAuth concluído, mas o ML bloqueia preços de
      terceiros (403 PolicyAgent). API desligada via `ML_SYNC=0`. **Scraping
      com sessão logada funciona**: `scripts/ml-login.ts` + `ml-scrape.ts` via
      `ml-cron.sh` (Docker `deploy/ml/`). Comissão via `matt_tool`/`matt_word`
      no `/ir/`. Se o log mostrar "sessao provavelmente expirou", refazer login.
- [ ] **Awin** — código pronto (`aw:`), mas oculto até aprovação dos
      anunciantes. Depois: configurar `AWIN_FEEDS` + `AWIN_AFFID` no `.env`.
- [ ] **Meta Pixel** — `NEXT_PUBLIC_META_PIXEL_ID` está vazio; criar pixel no
      Meta Events Manager e preencher para ads no Facebook/Instagram.
- [x] **Conta Meta/Instagram API** — token System User + app ID obtidos
      (22/12/2026); `instagram_content_publish` funcionando.
      `scripts/instagram-coupon.ts` já publica feed/story/reel de cupom.
      Pendente: integrar ao kit diário (postar o reel-*.mp4 gerado por
      `daily-kit.ts` automaticamente) e agendar cupons no cron.
- [ ] **Amazon PA-API** — aguarda conta de associado atingir 10 vendas/30 dias
      (`AMZ_API_KEY`/`AMZ_API_SECRET`). Até lá `amz:` é alimentado por scrape
      Docker (`deploy/amazon/`, cron 7h via `amz-cron.sh` — precisa PC ligado
      e IP residencial).
- [ ] **Chatwoot — canais adicionais** — stack no ar em
      `chat.ofertacoradar.com.br` com bot IA "Ofertaço Radar" respondendo no
      widget do site. Pendente: inbox WhatsApp Cloud API + credenciais Meta;
      Telegram (bot token); **FCM** pro app do celular receber push (hoje só
      refresh manual); filtro de email pra ignorar conversas de remetentes
      `@google.com`/`@cloudflare.net`/`chatwoot@`.
- [ ] **Merchant Center** — feed corrigido em 25/11 (proxy `/api/img` p/
      `image_link`, títulos sem texto promocional, descrição ≤2500).
      Amostra de diagnóstico criada em 02/12: `/feed/google.xml?limit=10`
      (10 produtos) pra isolar erros de aprovação em pequena escala.
      Aguardar reprocessamento do Google (dias). Se persistir reprovação por
      "site de afiliados", é limitação do modelo — não corrigível por feed.
- [x] ~~**Dados legais — razão social/CNPJ**~~ — TIAGO DE SOUZA MARQUES
      RODRIGUES TECNOLOGIA DA INFORMACAO LTDA, CNPJ 64.146.787/0001-87
      publicado no footer (todas as páginas) e nas duas políticas
      (nov/2026). Revisão jurídica das políticas segue recomendada, mas
      o site está identificado.
- [ ] **TikTok — auditoria do app de produção** — integração 100%
      funcional no sandbox (OAuth Login Kit + Direct Post, posts
      SELF_ONLY no perfil @ofertacoradar com conta privada). App
      "Synapse Code" (produção) **resubmetido 28/12** com demo video
      completo (OAuth + consent + publish + post, gravado no celular).
      `tt-auto-cron.sh video` **já instalado** (4x/dia — posta privado
      agora, público automático após aprovação). Pós-aprovação: trocar
      `TT_CLIENT_KEY`/`TT_CLIENT_SECRET` no `.env` da VPS → re-autorizar
      em `/api/tt-auth/start` → voltar conta pública. **Bio do TikTok**:
      adicionar `ofertacoradar.com.br` manualmente no perfil (não há API).
      TikTok Shop: exige 1.000 seguidores (BR) — checar contagem no app.
      Docs técnicas completas no AGENTS.md (seção TikTok).
- [ ] **Shopee afiliado** — cadastro em análise há semanas; mesmo após
      aprovado, a Open API exige liberação manual (portal do afiliado →
      "Meu API" → status Válido → App ID + Senha). Scraper próprio já
      pronto: `scripts/shopee-scrape.ts` + `deploy/shopee/` + dispatch
      `shopee` no admin (28/12).
- [ ] **Mercado Livre — novas credenciais** — app novo em revisão no
      DevCenter; `ML_CLIENT_ID`/`ML_CLIENT_SECRET` atuais retornam
      `invalid_client` (mortas). Quando aprovarem: mandar Client ID +
      Secret → atualizar `.env` → rodar `scripts/ml-probe.ts` → se
      retornar produtos, ligar `ML_SYNC=1` e desligar `ml-cron.sh` +
      dispatch `ml`.
- [ ] **Chatwoot — adicionar usuário ao time "Atendimento Humano"** —
      pendente desde a migração pra VPS.

## ⏳ Deploy pendente (30/12 — commits já no `main`)

- [ ] **VPS `/opt/ofertacoradar`**: `git pull` → `npm run db:push`
      (**obrigatório** — cria `PriceAlert` c/ `targetPrice` e índice
      `Click.createdAt`; sem isso `/api/notify` quebra) →
      `docker compose --env-file .env up -d --build` → adicionar
      `price-alerts-cron.sh` no crontab (sugestão: 10h, após search-alerts).

## 🔧 Melhorias técnicas pendentes

- [x] ~~**Disco Supabase (500MB free)**~~ — **resolvido pela migração pro
      Postgres local `pg-site`** (nov/2026): banco dedicado em Docker,
      `@@schema("ofertacoradar")`, dump em `backups/`. Retenções continuam
      ativas (`npm run retention` semanal). Workflow `db-disk.yml` obsoleto
      (candidato a remoção).
- [x] ~~**Egress Supabase (5GB/mês) estourou**~~ — virou irrelevante com o
      banco local; as otimizações (`CARD_SELECT`, `KIT_SELECT`, `memoTtl`)
      permanecem por performance.
- [ ] **~600 produtos em "outros"** — maioria banners de campanha sem sinal
      textual. Retorno decrescente; reavaliar só se incomodar.
- [x] ~~**Recategorizar periodicamente**~~ — semanal no cron do VPS
      (`recategorize-cron.sh`, dom 6h).
- [ ] **Rodízio de música do kit** — já existe via `music/*.mp3`; adicionar
      mais faixas conforme o gosto.
- [x] ~~**Migração para VPS**~~ — **concluída 09/12/2026**: site + Chatwoot +
      Postgres + crons/scrapers rodando na VPS Hostinger (187.127.8.18).
      PC local pode ficar desligado.
- [ ] **SITE_HEALTHCHECK_URL** — `scripts/site-health.sh` (cron */5min) já
      está no ar mas é no-op até criar um check no healthchecks.io e
      preencher a URL no `.env` (mesmo formato do KIT_HEALTHCHECK_URL).

## 📈 SEO / crescimento (backlog)

- [ ] **Search Console** — sitemap processado; acompanhar indexação e
      corrigir páginas com erro.
- [x] ~~**Páginas de categoria**~~ — feito em 30/12: `/categoria/[slug]`,
      `/categoria/[slug]/[tipo]` (subtipos), `/loja/[slug]`, `/busca/[termo]`,
      `/queda`, `/ranking`, `/categorias`, `/buscas` — todas no sitemap com
      JSON-LD. Acompanhar indexação no Search Console.
- [ ] **`/api/card/[id]` como og:image por produto** — cards bonitos já são
      gerados; usar como imagem de prévia nos compartilhamentos.
- [~] **Reconciliar conversões** — Lomadee automatizado:
      `scripts/lomadee-orders.ts` (cron 12h30) cruza pedidos da API com
      cliques das 72h anteriores (`logs/orders.log`). ML/Amazon não têm API
      de conversões — confirmar vendas nos painéis de afiliados de cada um.
- [x] **Google Shopping feed** — `/feed/google.xml` no Merchant Center;
      correções de imagem/título aplicadas em 25/11 (ver item acima).

## ✅ Recentemente concluído (referência)

- **TikTok Content Posting API (sandbox)** — OAuth + Direct Post
  funcionando de ponta a ponta (28/12): token em `ScriptState`
  `tt-token` com refresh automático, vídeo estático do card via
  `PULL_FROM_URL` no domínio verificado, fallback SELF_ONLY (app não
  auditado exige conta privada), status fetch corrigido (POST JSON, não
  GET). Demo video regravado completo no celular (`demo-tiktok-v3.mp4`
  na home do PC — OAuth + consent + publish + post privado) e app de
  produção resubmetido à auditoria (28/12). Cron `tt-auto` 4x/dia
  instalado; link do TikTok adicionado ao site (footer/sobre/ofertas).
- **Vídeos sem zoom** — `zoompan`/Ken Burns removido de `tt-auto.ts`,
  `ig-auto.ts`, `daily-kit.ts` e `instagram-coupon.ts` — cards agora
  estáticos + música (a pedido, 28/12).
- **Admin mobile + KPI** — `AdminNav` compartilhado (Painel/Status/
  Kit IG/Métricas IG + utilitários, `flex-wrap` no mobile); KPI
  "Conversão 7d" substituído por "Comissão 30d" (`getRevenueReport`,
  API de pedidos Lomadee); banner Réveillon no lugar do de Natal.
- **Auditoria de comissões** — todos os produtos com cobertura de
  comissão confirmada (prod-lomadee via shortener `/ir/`, camp/amz com
  `affiliateUrl`, ml com `matt_tool_id`).
- **Confiabilidade comercial (análise 05/12)** — `saneOldPrice()` no ingest
  descarta âncora >4× ou item usado/seminovo (backfill zerou 7k âncoras
  inválidas; desconto ≥80% passou a zero — era tudo fake); `Product.isRx`
  + `src/lib/meds.ts` tiram fármacos de prescrição de toda listagem
  pública (home, busca, categoria, feed GMC, sitemap, kit — 114
  produtos); `cleanCouponTitle()` limpa títulos de cupom; seletor
  "Ordenar" visível na home; páginas `/sobre` + `/termos` + e-mail
  kit@ no footer; **newsletter**: `NewsletterForm` no footer →
  `Subscriber`, digest semanal (`digest-cron.sh` dom 19h,
  `scripts/weekly-digest.ts`) + `/api/unsubscribe`.
- **Anti-bot em camadas** — Cloudflare proxy ativado + Bot Fight Mode
  (02/12), rate limit agregado por IP no `/ir/` (20/min + 120/h somando
  sessões — pega `sid` rotativo), UA sintético "Android 10; K" no
  `isBot`, card "Robôs / filtrados" no `/admin` com breakdown 24h/7d.
  Scrapers de 01–02/12 mapeados e contidos; burst das 7h55 de 02/12
  removido do banco (40 cliques + 4 pageviews).
- **Segurança admin** — login com rate limit 10/5min por IP, cookie
  `Secure`, security headers globais no `next.config.ts`.
- **Feed GMC `?limit=N`** — amostra pequena (`?limit=10`) pra diagnóstico
  de aprovação no Merchant Center.
- **Rastreio de conversões Lomadee** — hits filtrados das estatísticas
  (`bot`/`ip`/`ua`/`optout`/`admin`) agora gravam `Event`
  `click_filtered:*`/`pageview_filtered:*` com sessão, referer e UTMs —
  nada fica invisível. `isBot` parou de descartar o navegador interno do
  WhatsApp (só o preview de link é bot). Reconciliação diária de pedidos
  Lomadee × cliques em `scripts/lomadee-orders.ts`.
- **Limpeza diaria de disco** — `scripts/cleanup.sh` no cron 5h45 da VPS
  (builder prune >24h, dangling images, journal, /tmp). Primeira execucao
  recuperou ~8 GB (disco 81%→62%). Credenciais OAuth do ML morreram —
  catálogo ml:/amz: depende 100% dos scrapes (ML 9h, Amazon 7h).
- **Higiene de estatísticas (09/12)** — clique em `/ir/` sem `ocr_sid`
  virou `click_filtered:nosid` (scraper direto no redirect: ~94% dos
  cliques eram fake; ~5k removidos do banco). Copiar cupom grava
  `Event` `coupon_copy` via `POST /api/coupon` — cobre o resgate sem
  clique que gerava vendas Lomadee "invisíveis" (UP Kids).
- **Títulos limpos em todo lugar** — `cleanTitle()` (`src/lib/format.ts`)
  remove pontuação pendurada (`/`, `.`, `!`) e espaços duplos; aplicado no
  reel/cards/email (via `toKitItem`), página do produto, busca, card OG
  `/api/bf`, cards `/api/card` e feed Google.
- **Kit sem temas** — o email diário virou misto de ofertas (top do
  catálogo inteiro), estrutura inalterada; temas semanais removidos.
- **CNPJ/razão social** — `TIAGO DE SOUZA MARQUES RODRIGUES TECNOLOGIA DA
  INFORMACAO LTDA` (CNPJ 64.146.787/0001-87) no footer e políticas.
- **Resiliência** — backup automático do `pg-site` diário 4h15 (dump
  validado + rotação 14, restore testado), monitor de uptime
  `site-health.sh` */5min → healthchecks.io, 52 testes vitest (upsert,
  purge, bots, format, ratelimit, categories).
- **100% fora do Supabase/Vercel/PC local** — Postgres `pg-site` na VPS +
  auth por senha única (`ADMIN_PASSWORD` → cookie HMAC) + site self-hosted
  em Docker na VPS Hostinger + Traefik/Let's Encrypt. Workflows do GitHub
  Actions removidos (jobs rodam no crontab do VPS).
- **Sync de preços desacoplado** — ciclo `main` (catálogo/preços) e ciclo
  `links` (validação HTTP) independentes na `SyncState`; preços atualizam
  ~1x por ciclo completo em vez de ~1x/dia.
- **Feed GMC corrigido** — `image_link` via proxy `/api/img` (anti-SSRF,
  cache 24h), `cleanTitle()` remove texto promocional, `esc()` sanitiza XML.
- **Chatwoot + bot IA** — inbox "Ofertaço Radar", AgentBot renomeado, bot
  abre conversas (`pending` → `open`), confirma gravação da resposta (retry
  2x + log), auto-conecta a todas as inboxes a cada 10min.
- **Loader único** — overlay full-screen cobre boot (script inline) e
  navegação interna; `loading.tsx`/skeletons removidos.
- **Identidade visual** — tagline "Radar de Ofertas", logo UFO no header e
  nos banners de lançamento (feed 2160² + stories 2160×3840).
- **Kit diário automático** 8h BRT → email Resend com reel + cards.
- GA4 (`G-3MCVT83YZN`) coletando. Backup pré-lançamento em
  `backups/prelaunch-20261125.dump`.
