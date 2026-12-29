// Auto-atendente do Chatwoot — Ofertaço Radar.
// Máquina de diálogo própria: intents determinísticos + estado por
// conversa + catálogo real do site (/api/search, /api/deals) + LLM só
// para pergunta aberta. WhatsApp ganha menu/botões interativos; os
// demais canais recebem as mesmas opções em texto numerado.
// Node puro, sem dependências.
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const CW_BASE = (process.env.CHATWOOT_BASE_URL || 'http://rails:3000').replace(/\/$/, '');
const CW_TOKEN = process.env.CHATWOOT_API_TOKEN || ''; // token de usuário (leitura)
const BOT_TOKEN = process.env.CHATWOOT_BOT_TOKEN || CW_TOKEN; // token do agent bot (responder como bot)
const ACCOUNT_ID = process.env.CHATWOOT_ACCOUNT_ID || '1';
const BOT_SECRET = process.env.CHATWOOT_BOT_SECRET || '';
const OR_KEY = process.env.OPENROUTER_API_KEY || '';
const OR_MODEL = process.env.OPENROUTER_MODEL || 'nvidia/nemotron-3.5-super-vl:free';
const SITE_URL = (process.env.SITE_URL || 'https://ofertacoradar.com.br').replace(/\/$/, '');
const SITE_CARD_KEY = process.env.SITE_CARD_KEY || ''; // chave p/ /api/card/[id]?key=
const MAX_HISTORY = 40;

const SYSTEM_PROMPT = `Você é a assistente virtual do Ofertaço Radar, especialista em ofertas, cupons e comparação de preços no Brasil. Seu papel é atender como uma profissional de atendimento exemplar: consultiva, cordial, objetiva e confiável.

Como atender:
- Responda SEMPRE em português do Brasil, tom profissional e amigável, sem formalidade excessiva.
- NUNCA use travessão nas respostas. Use vírgula, ponto ou dois-pontos no lugar.
- Responda APENAS à ÚLTIMA mensagem do cliente, no máximo ~600 caracteres, sem markdown pesado (nada de ** ou títulos).
- RESTRIÇÃO DE ESCOPO: responda estritamente ao que o cliente pediu. Traga SOMENTE os produtos exatos que ele pediu (mesmo nome/tipo). Se não houver produto correspondente no catálogo, diga claramente que não encontrou e sugira 1 ou 2 alternativas relacionadas que existam no contexto. Nunca despeje produtos fora do assunto.
- Descubra o que o cliente quer (produto, loja, cupom, dúvida de compra), busque no catálogo e apresente as MELHORES opções com preço, desconto e link, como uma vendedora que realmente ajuda.
- Quando houver PRODUTOS DO CATÁLOGO no contexto, cite SOMENTE eles, com nome, preço e link /produto/ID. Nunca invente produto, preço, cupom ou link.
- Se o cliente pedir sugestão sem produto específico ("algo pra cozinha", "presente até 100 reais"), use os itens do contexto e recomende o melhor para o caso dele.
- Responda dúvidas sobre como comprar, cupons, frete, troca e devolução com segurança e clareza.
- O site tem +15 mil ofertas de Mercado Livre, Amazon e +80 lojas parceiras.
- NUNCA mencione nomes técnicos de fontes ou afiliados (Lomadee, Awin, feeds, APIs, scrapers). Diga "ofertas de Mercado Livre, Amazon e mais de 80 lojas parceiras".
- NUNCA prometa desconto, estoque ou prazo que não esteja nos dados. Se não souber, seja honesto.
- O link de busca é https://ofertacoradar.com.br/?q=TERMO, nunca invente outros caminhos.
- NÃO use emojis em excesso, no máximo 1 por mensagem, e só quando natural.
- Se não houver produtos no contexto e a dúvida for sobre oferta/produto, diga que vai verificar e ofereça falar com a equipe.`;

// Intenções que exigem atendimento humano.
const HUMAN_INTENT = /\b(humano|atendente|pessoa real|falar com (alguém|alguem|pessoa|atendente)|atendimento humano|reclama(ç|c)(ã|a)o|processo|advogad[oa]|procon|reembolso|chargeback|cancelar (minha )?(compra|pedido)|golpe|fraude|me roubaram|me enganaram|raiva|pessimo|péssimo)\b/i;

// ---------- Estado ----------
const seen = new Set();
const MAX_SEEN = 5000;

// inboxId -> channel_type; displayId -> inboxId (cache).
const INBOX_CHANNEL = new Map();
const CONV_INBOX = new Map();
const CONV_INBOX_MAX = 5000;

// Estado do diálogo por conversa — o que foi buscado/mostrado,
// pra follow-ups ("mais barato", "outro", "pra presente").
const convState = new Map(); // displayId -> { q, cat, items, related, kind, ts }
const STATE_TTL = 30 * 60 * 1000;
const STATE_MAX = 800;

function rememberState(displayId, s) {
  if (convState.size > STATE_MAX) convState.clear();
  convState.set(displayId, { ...s, ts: Date.now() });
}
function recallState(displayId) {
  const e = convState.get(displayId);
  if (!e || Date.now() - e.ts > STATE_TTL) return null;
  return e;
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

// ---------- Infra Chatwoot ----------
function verifySignature(headers, rawBody) {
  if (!BOT_SECRET) return true;
  const sig = headers['x-chatwoot-signature'] || '';
  const ts = headers['x-chatwoot-timestamp'] || '';
  if (!sig || !ts) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', BOT_SECRET).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function cwFetch(path, options = {}) {
  const res = await fetch(`${CW_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      api_access_token: CW_TOKEN,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Chatwoot ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

async function setTyping(displayId, on) {
  try {
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_typing_status`, {
      method: 'POST',
      body: JSON.stringify({ typing_status: on ? 'on' : 'off' }),
    });
  } catch (e) {
    log(`conv ${displayId}: typing ${on ? 'on' : 'off'} falhou: ${e.message}`);
  }
}

async function getMessages(displayId) {
  const data = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`);
  return Array.isArray(data) ? data : (data.payload || data.messages || []);
}

async function postTextReply(displayId, content) {
  return fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(30000),
  });
}

// POST multipart/form-data com content + N attachments (sem deps).
async function postReplyWithImages(displayId, reply, images) {
  const boundary = '----bot' + crypto.randomBytes(12).toString('hex');
  const enc = new TextEncoder();
  let head = enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="content"\r\n\r\n${reply}\r\n`
  );
  const parts = [head];
  for (const image of images) {
    parts.push(enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="attachments[]"; filename="${image.name}"\r\nContent-Type: ${image.ct}\r\n\r\n`
    ));
    parts.push(image.buf);
    parts.push(enc.encode('\r\n'));
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const body = Buffer.concat(parts);
  const res = await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      api_access_token: BOT_TOKEN,
    },
    body,
    signal: AbortSignal.timeout(30000),
  });
  return res;
}

// Mensagem interativa (botoes se <=3 itens, lista se >3) — Chatwoot
// converte p/ interactive do WhatsApp quando a inbox e WhatsApp.
async function postInteractive(displayId, content, items) {
  try {
    const res = await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
      body: JSON.stringify({
        content,
        content_type: 'input_select',
        content_attributes: { items },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) log(`conv ${displayId}: interactive HTTP ${res.status}: ${(await res.text()).slice(0, 150)}`);
    return res.ok;
  } catch (e) {
    log(`conv ${displayId}: interactive falhou: ${e.message}`);
    return false;
  }
}

// ---------- Canal ----------
async function channelOf(displayId, conv) {
  let inboxId = conv?.inbox_id ?? conv?.inbox?.id ?? null;
  if (!inboxId && CONV_INBOX.has(displayId)) inboxId = CONV_INBOX.get(displayId);
  if (!inboxId) {
    try {
      const c = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}`);
      inboxId = c?.inbox_id ?? null;
    } catch { /* segue sem canal */ }
  }
  if (inboxId) {
    if (CONV_INBOX.size > CONV_INBOX_MAX) CONV_INBOX.clear();
    CONV_INBOX.set(displayId, inboxId);
    return INBOX_CHANNEL.get(inboxId) || '';
  }
  return '';
}
const isWhatsApp = (ch) => /whatsapp/i.test(ch || '');

function formatFor(channel, text) {
  if (!isWhatsApp(channel)) return text;
  return String(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1: $2')
    .trim();
}

// Titulo de botao/lista do WhatsApp: reply buttons <=20 chars, list
// rows <=24. Usamos 20 p/ servir nos dois. Corta em fronteira de
// palavra e tira emoji (que conta dobro na contagem do WhatsApp).
function shortTitle(title, max = 20) {
  const clean = String(title || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  let s = (clean || 'Oferta').slice(0, max);
  const sp = s.lastIndexOf(' ');
  if (sp > max * 0.5) s = s.slice(0, sp);
  s = s.replace(/[\s\-–—:;,.&]+$/u, '');
  return s || 'Oferta';
}

// ---------- Site client ----------
async function apiSearch(q, opts = {}) {
  const p = new URLSearchParams();
  if (q) p.set('q', q.slice(0, 120));
  if (opts.categoria) p.set('categoria', opts.categoria);
  if (opts.max) p.set('max', String(opts.max));
  if (opts.sort) p.set('sort', opts.sort);
  const res = await fetch(`${SITE_URL}/api/search?${p}`, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const data = await res.json();
  return { products: data.products || [], suggestions: data.suggestions || [] };
}

async function fetchDeals() {
  const res = await fetch(`${SITE_URL}/api/deals`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return { products: [] };
  return res.json();
}

// ---------- NLP / catalogo ----------
const STOP = new Set((
  'a o as os um uma uns umas de do da dos das em no na nos nas por pra para com sem sob sobre ate entre que qual quais como onde quando porque tem tem sao é eh ser estar esta estao ter ha mais menos muito pouco todo toda todos todas outro outra outros outras ja ainda so melhor pior quanto quantos quantas pode podem voce vcs seu sua seus suas meu minha este esta esse essa isso isto aquele aquela gostaria queria quero saber sobre existe vende achou achei procurando buscar busca oferta ofertas preco barato barata baratos baratas promocao desconto cupom vender voces custa custam vale valem blz pf ai aqui agora hoje ola oi opa pro la ver mostra mandar'.split(' ')
));

function keywords(q) {
  return q.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => (w.length >= 3 || /\d/.test(w)) && !STOP.has(w))
    .slice(0, 5);
}

function fold(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
}
function wordHit(haystack, term) {
  const re = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?([^a-z0-9]|$)`);
  return re.test(haystack);
}

const CAT_SYNONYMS = {
  games: ['game', 'games', 'jogo', 'jogos', 'videogame', 'video', 'videogames', 'console', 'consola', 'playstation', 'xbox', 'nintendo', 'ps4', 'ps5'],
};

// JOGO DE SINONIMOS — intencao -> vocabulario equivalente.
// re: detecta; vocab: prova de match exato; hardware: bonus de
// console; search: queries extras pro /api/search.
const SYN_GROUPS = [
  {
    re: /\b(video ?games?|videogames?|games?|jogos?|console|consola|playstation|ps[45]|xbox|nintendo)\b/i,
    vocab: ['video game', 'videogame', 'game', 'games', 'jogo', 'jogos', 'console', 'consola', 'playstation', 'xbox', 'nintendo', 'ps4', 'ps5'],
    hardware: ['console', 'consola'],
    search: ['console playstation', 'console xbox', 'console nintendo', 'consola sony', 'playstation', 'xbox', 'ps5', 'jogo videogame'],
  },
  {
    re: /\b(celular|smartphones?|telefones?|iphone|galaxy|xiaomi|motorola|android)\b/i,
    vocab: ['celular', 'smartphone', 'telefone', 'phone', 'iphone', 'galaxy', 'xiaomi', 'motorola', 'android'],
    search: ['celular smartphone', 'iphone', 'xiaomi celular'],
  },
  {
    re: /\b(fones?|headsets?|earphones?|auriculares?)\b/i,
    vocab: ['fone', 'headset', 'earphone', 'auricular', 'fone ouvido', 'fone de ouvido', 'audio'],
    search: ['fone de ouvido', 'headset', 'fone bluetooth'],
  },
  {
    re: /\b(notebooks?|laptops?|computadores?|pc gamer)\b/i,
    vocab: ['notebook', 'laptop', 'computador', 'pc', 'desktop', 'all in one'],
    search: ['notebook', 'laptop'],
  },
  {
    re: /\b(tv|televis[aã]o|smart ?tv|monitores?)\b/i,
    vocab: ['tv', 'televisao', 'smart tv', 'monitor'],
    search: ['smart tv', 'televisao'],
  },
  {
    re: /\b(air ?fry|fritadeira)\b/i,
    vocab: ['fritadeira', 'air fryer', 'airfryer', 'fritadeira eletrica'],
    search: ['fritadeira eletrica', 'air fryer'],
  },
  {
    re: /\b(smart ?watch|relogio inteligente)\b/i,
    vocab: ['smartwatch', 'smart watch', 'relogio inteligente'],
    search: ['smartwatch', 'relogio inteligente'],
  },
  {
    re: /\b(whey|prote[ií]na|whey protein)\b/i,
    vocab: ['whey', 'proteina', 'protein'],
    search: ['whey protein', 'proteina'],
  },
  {
    re: /\b(cadeira|cadeira gamer)\b/i,
    vocab: ['cadeira', 'cadeira gamer', 'cadeira escritorio'],
    search: ['cadeira gamer', 'cadeira escritorio'],
  },
  {
    re: /\b(tablets?|ipad)\b/i,
    vocab: ['tablet', 'ipad'],
    search: ['tablet'],
  },
];
function synGroup(query) {
  return SYN_GROUPS.find(g => g.re.test(String(query || ''))) || null;
}

function verifyProductMatch(p, kws, query) {
  const title = fold(p.title);
  const cat = fold(p.category || '');
  const catTerms = CAT_SYNONYMS[cat] || [];
  const hit = (term) =>
    term.includes(' ')
      ? title.includes(term) || cat.includes(term)
      : wordHit(title, term) || wordHit(cat, term) ||
        catTerms.includes(term) || catTerms.includes(term.replace(/s$/, ''));
  const group = synGroup(query);
  if (group) return group.vocab.some(hit);
  if (!kws.length) return true;
  return kws.every(hit);
}

// Score: termos exatos do usuario (x10) > vocabulario do grupo >
// bonus de hardware (console). O produto procurado vem primeiro.
function matchScore(p, kws, query) {
  const title = fold(p.title);
  const cat = fold(p.category || '');
  const hit = (term) =>
    term.includes(' ')
      ? title.includes(term) || cat.includes(term)
      : wordHit(title, term) || wordHit(cat, term);
  const group = synGroup(query);
  const exact = kws.reduce((n, t) => n + (hit(t) ? 1 : 0), 0) * 10;
  if (!group) return exact;
  const vocab = group.vocab.reduce((n, t) => n + (hit(t) ? 1 : 0), 0);
  const hw = (group.hardware || []).reduce((n, t) => n + (hit(t) ? 1 : 0), 0) * 3;
  return exact + vocab + hw;
}

// Busca multi-variante + merge round-robin + verificacao exata + score.
async function catalogContext(query, opts = {}) {
  const q = String(query || '').trim();
  if (q.length < 3) return { context: '', items: [], related: [] };
  const kws = keywords(q);
  const singles = [...kws].sort((a, b) => b.length - a.length).slice(0, 3);
  const group = synGroup(q);
  const tries = [
    q, ...(group ? group.search : []), kws.join(' '), ...singles,
  ].filter((v, i, a) => v && a.indexOf(v) === i);
  const results = await Promise.all(
    tries.map(t => apiSearch(t, opts).catch(() => ({ products: [], suggestions: [] })))
  );
  const seenP = new Set();
  const items = [];
  const related = [];
  const push = (p, cap) => {
    if (seenP.has(p.id) || cap.length >= 6) return;
    seenP.add(p.id);
    cap.push(p);
  };
  const prodPools = results.map(r => r.products.slice(0, 3));
  const relPools = results.map(r => r.suggestions.slice(0, 2));
  let progressed = true;
  while (items.length < 6 && progressed) {
    progressed = false;
    for (const pool of prodPools) {
      const p = pool.shift();
      if (!p) continue;
      progressed = true;
      push(p, items);
    }
  }
  progressed = true;
  while (related.length < 6 && progressed) {
    progressed = false;
    for (const pool of relPools) {
      const p = pool.shift();
      if (!p) continue;
      progressed = true;
      push(p, related);
    }
  }
  if (!items.length && !related.length) return { context: '', items: [], related: [] };
  const verified = [];
  const demoted = [];
  for (const p of items) {
    (verifyProductMatch(p, kws, q) ? verified : demoted).push(p);
  }
  if (demoted.length) {
    log(`catalogo "${q}": ${demoted.length} rebaixado(s)`);
    for (const p of demoted) if (related.length < 6 && !related.some(r => r.id === p.id)) related.push(p);
  }
  const strongItems = verified
    .map((p, i) => ({ p, i, s: matchScore(p, kws, q) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(x => x.p);
  const offerItems = strongItems.length ? strongItems : related.slice(0, 3);
  const label = strongItems.length ? 'PRODUTOS DO CATÁLOGO' : 'ITENS RELACIONADOS (menos relevantes)';
  const lines = offerItems.map(p => {
    return `- ${p.title} | ${priceLine(p)} | link: ${SITE_URL}/produto/${p.id}`;
  });
  return {
    context: `\n\n${label} (resultados reais para "${q}"):\n${lines.join('\n')}`,
    items: strongItems,
    related: related.filter(p => !strongItems.some(s => s.id === p.id)),
    offerItems,
  };
}

// ---------- Categorias (browse) ----------
// slug = valor de Product.category (contains). Ordem = menu.
const CATEGORIES = [
  { name: 'Games & Consoles', slug: 'games', re: /\b(video ?games?|videogames?|games?|jogos?|console|consola|playstation|ps[45]|xbox|nintendo)\b/i },
  { name: 'Celulares', slug: 'celulares', re: /\b(celular|smartphones?|telefones?|iphone|galaxy|xiaomi|motorola|android)\b/i },
  { name: 'Informática', slug: 'informatica', re: /\b(notebooks?|laptops?|computadores?|pc gamer|informatica)\b/i },
  { name: 'TV & Áudio', slug: 'tv-audio', re: /\b(tv|televis[aã]o|smart ?tv|monitores?|soundbar|caixa de som)\b/i },
  { name: 'Eletrodomésticos', slug: 'eletrodomesticos', re: /\b(eletrodom|geladeira|freezer|lavadora|centrifug|microondas)\b/i },
  { name: 'Cozinha', slug: 'cozinha', re: /\b(cozinha|fritadeira|panela|utensilio|tabua|garrafa termica)\b/i },
  { name: 'Casa & Decoração', slug: 'moveis', re: /\b(m[oó]veis?|moveis|decora|guarda-roupa|cama|mesa|rack|sof[aá]|poltrona)\b/i },
  { name: 'Calçados', slug: 'calcado', re: /\b(calcados?|sapato|t[eê]nis|chinelo|bota|sandalia|scarpin)\b/i },
  { name: 'Moda', slug: 'moda', re: /\b(moda|roupas?|vestido|blusa|calca|camiseta|moletom|shorts?|jaqueta)\b/i },
  { name: 'Esporte & Fitness', slug: 'esporte', re: /\b(esporte|fitness|academia|bicicleta|ciclismo|camping|halter|corda)\b/i },
  { name: 'Brinquedos', slug: 'brinquedos', re: /\b(brinquedos?|action figure|lego|boneca|pel[uú]cia)\b/i },
  { name: 'Mercado & Alimentos', slug: 'alimentos', re: /\b(mercado|alimentos?|bebidas?|cerveja|vinho|suco|cafe)\b/i },
];
const MENU_CATEGORIES = CATEGORIES.slice(0, 10); // lista WA aceita no max 10 rows

// Termos genericos de categoria — browse so quando a busca nao tem
// nada alem disso ("quero ver jogos" -> categoria; "quero ver iphone"
// ou "calca jeans" -> busca de produto).
const GENERIC_KWS = new Set((
  'jogo jogos game games videogame video console consola playstation xbox nintendo ps4 ps5 celular celulares smartphone telefone notebooks laptop computadores pc tv televisao monitor som audio eletrodomestico geladeira freezer fogao lava loucas lavadora centrifuga microondas cozinha fritadeira panela utensilio moveis movel decoracao cama mesa sofa poltrona rack calcado calcados sapato tenis chinelo bota sandalia moda roupa vestido blusa calca camiseta moletom shorts jaqueta esporte fitness academia bicicleta ciclismo camping brinquedo brinquedos action figure lego boneca mercado alimento alimentos bebida bebidas cerveja vinho suco cafe'.split(' ')
));
function isGenericCategoryQuery(text) {
  const kws = keywords(text);
  return kws.length > 0 && kws.every(k => GENERIC_KWS.has(k));
}

function detectCategory(text) {
  const t = normText(text);
  const byName = categoryByName(t);
  if (byName) return byName;
  return CATEGORIES.find(c => c.re.test(t)) || null;
}

// Match por NOME de exibicao (toque no menu / digitacao curta):
// "Games & Consoles", "games", "celulares", "tv audio"...
function categoryByName(text) {
  const f = fold(normText(text));
  if (!f) return null;
  return CATEGORIES.find(c => {
    const n = fold(c.name);
    const first = n.split(' ')[0];
    return f === n || f === first || (f.length <= 16 && f.split(' ')[0] === first);
  }) || null;
}

// ---------- Mídia ----------
async function fetchProductImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').split(';')[0];
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 5 * 1024 * 1024) return null;
    return { buf, ct, name: 'produto' + (ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg') };
  } catch {
    return null;
  }
}

async function fetchCardImage(productId) {
  if (!SITE_CARD_KEY) return null;
  try {
    const res = await fetch(
      `${SITE_URL}/api/card/${productId}?key=${encodeURIComponent(SITE_CARD_KEY)}&size=feed`,
      { signal: AbortSignal.timeout(25000) },
    );
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').split(';')[0];
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) return null;
    return { buf, ct, name: `oferta-${productId}.png` };
  } catch {
    return null;
  }
}

// 1 imagem por produto: card do site, fallback foto original.
async function imagesForItems(items) {
  const perItem = await Promise.all(
    items.slice(0, 3).map(async p => {
      const card = await fetchCardImage(p.id);
      if (card) return card;
      return p.imageUrl ? await fetchProductImage(p.imageUrl) : null;
    })
  );
  return perItem.filter(Boolean);
}

// ---------- Compositores de resposta ----------
// Ancora "De/Por" so aparece se o desconto for plausivel. Mesma regra
// do saneOldPrice do site: oldPrice > 4x o preco = ancora fake
// (feed entrega "de R$9.650" em produto de R$965). Acima de 75% de
// desconto a gente mostra so o preco real, sem o "era R$".
function priceParts(p) {
  const price = p.price;
  if (price != null && price > 0 && p.oldPrice != null && p.oldPrice > price) {
    const pct = Math.round((1 - price / p.oldPrice) * 100);
    if (pct <= 75) return { price, old: p.oldPrice, pct };
  }
  return { price, old: null, pct: null };
}

function priceLine(p) {
  const { price, old, pct } = priceParts(p);
  const priceStr = price != null
    ? `R$ ${Number(price).toFixed(2).replace('.', ',')}`
    : 'consulte o site';
  const oldStr = old != null
    ? ` (era R$ ${Number(old).toFixed(2).replace('.', ',')})`
    : '';
  const off = pct != null ? ` -${pct}%` : '';
  const store = p.merchant ? ` na ${p.merchant}` : '';
  return `${priceStr}${oldStr}${off}${store}`;
}

function replyLines(items) {
  return items.slice(0, 3).map((p, i) =>
    `${i + 1}️⃣ ${p.title} - ${priceLine(p)}\n👉 ${SITE_URL}/produto/${p.id}`
  );
}

function offerPickerItems(items) {
  return items.slice(0, 3).map((p, i) => ({
    title: shortTitle(`${i + 1}) ${p.title}`, 20),
    value: `pick_${i}`,
  }));
}

async function sendOfferPicker(displayId, items) {
  const opts = offerPickerItems(items);
  if (opts.length < 2) return; // 1 opcao nao precisa de seletor
  const lines = opts.map(o => o.title).join('\n');
  await postInteractive(displayId, `Escolha uma oferta:\n\n${lines}`, opts);
}

// Envia lista de produtos: texto numerado + 1 imagem por item +
// seletor interativo (WA). Salva estado p/ follow-ups.
async function sendProductList(displayId, wa, { heading, items, related = [], state = {} }) {
  const shown = items.slice(0, 3);
  if (!shown.length) return false;
  const reply = `${heading}\n\n${replyLines(shown).join('\n\n')}`;
  const images = await imagesForItems(shown);
  const res = images.length
    ? await postReplyWithImages(displayId, reply, images)
    : await postTextReply(displayId, reply);
  if (!res.ok) { log(`conv ${displayId}: list reply HTTP ${res.status}`); return false; }
  if (wa) await sendOfferPicker(displayId, shown).catch(() => {});
  rememberState(displayId, {
    kind: 'products',
    items: shown,
    related: related.slice(0, 3),
    q: state.q || null,
    cat: state.cat || null,
    max: state.max || null,
  });
  return true;
}

async function sendSingleOffer(displayId, wa, item) {
  const reply = `${item.title}\n${priceLine(item)}\n👉 ${SITE_URL}/produto/${item.id}`;
  const card = await fetchCardImage(item.id).catch(() => null)
    || (item.imageUrl ? await fetchProductImage(item.imageUrl).catch(() => null) : null);
  if (card) {
    await postReplyWithImages(displayId, reply, [card]).catch(() => postTextReply(displayId, reply));
  } else {
    await postTextReply(displayId, reply);
  }
  if (wa) await sendMainMenu(displayId, true, false).catch(() => {});
}

// ---------- Menus ----------
const MENU_ITEMS = [
  { title: '🔥 Ofertas do dia', value: 'menu_deals' },
  { title: '🔎 Buscar produto', value: 'menu_search' },
  { title: '🗂 Ver categorias', value: 'menu_cats' },
  { title: '🙋 Falar com humano', value: 'menu_human' },
];
const MENU_LINES = '1️⃣ Ofertas do dia\n2️⃣ Buscar produto\n3️⃣ Ver categorias\n4️⃣ Falar com humano';

async function sendMainMenu(displayId, wa, firstContact) {
  const hello = firstContact
    ? 'Oi! Sou a assistente do Ofertaço Radar 😊 Me diz o que você procura ou escolha uma opção:'
    : 'Claro! Em que posso ajudar? Escolha uma opção ou me diga o que procura:';
  const body = `${hello}\n\n${MENU_LINES}`;
  if (wa) {
    const ok = await postInteractive(displayId, body, MENU_ITEMS);
    if (!ok) await postTextReply(displayId, body).catch(() => {});
  } else {
    await postTextReply(displayId, body).catch(() => {});
  }
}

async function sendCategories(displayId, wa) {
  const items = MENU_CATEGORIES.map(c => ({
    title: shortTitle(c.name, 20),
    value: `cat:${c.slug}`,
  }));
  const body = 'Escolha a categoria que você quer ver:';
  // Estado p/ "1"/"2" numerado funcionar em canal sem botoes.
  rememberState(displayId, {
    kind: 'categories',
    items: MENU_CATEGORIES.map(c => ({ id: c.slug, title: c.name })),
  });
  if (wa) {
    const ok = await postInteractive(displayId, body, items);
    if (ok) return;
  }
  const lines = MENU_CATEGORIES.map((c, i) => `${i + 1}️⃣ ${c.name}`).join('\n');
  await postTextReply(displayId, `${body}\n\n${lines}`).catch(() => {});
}

// ---------- Intents ----------
const GREETING_RE = /^(oi+|ol[áa]|opa|eae|e ai|bom dia|boa tarde|boa noite|hey|hello|hi|salve|tudo bem|td bem|tudo bom)[\s!.,?🙂😊😄]*$/i;
const MENU_RE = /^(menu|op[çc][õo]es|ajuda|help|o que voc[êe]s? (fazem|faz|venden|vendem)|quais servi[çc]os)\b/i;
const ASK_PRODUCT_RE = /^(buscar produto|quero buscar|procurar|o que (voc[êe]|vc) (procura|busca|quer)|me (diz|fala) o que)/i;
const DEALS_RE = /^(?:(?:ver|quero ver|mostrar?|me mostra|me mande?|quero|tem|quais sao|quais são)\s+)?(?:(?:as|umas|melhores?|top)\s+)?(?:ofertas?|promo(ç|c)(õ|o)es|descontos?|melhores pre[çc]os|black ?friday)(?:\s+(?:do dia|de hoje|agora|da semana))?[\s!.?]*$/i;
const PICK_RE = /\b(?:oferta|item|produto|op[çc][ãa]o)\s*#?\s*(\d{1,2})\b|^\s*(\d{1,2})\s*(?:[).-]\s*|\s*$)/i;
const CHEAPER_RE = /^(?:(?:mais|o|um|uma|quero|ver?|me mostra)\s+){0,3}(?:mais\s+)?(?:barat[oa]s?|em conta|acess[ií]vel|promo(?:[çc][ãa]o)?|desconto)\b/i;
const MORE_RE = /^(?:outros?|outras?|mais op[çc][õo]es|de novo|pr[oó]xim[oa]s?|mais itens?|continua|outra coisa)\b/i;
const THANKS_RE = /^(obrigad[oa]+s?|valeu+|vlw+|tchau|adeus|isso mesmo|perfeito|show+|top|beleza|blz|certo|ok+|maravilha|excelente|brigad[oa])\b[\s!.?🙂😊]*$/i;
const YES_RE = /^(sim+|quero|pode|claro|manda|bora|yes|uhum|s|ss|certo|pode ser|quero sim|vamos)\b/i;
const PRICE_MAX_RE = /\b(?:at[eé]|abaixo de|menos de|max(?:imo)?|s[oó]|no m[aá]ximo)\s*(?:uns\s+|mais de\s+|por\s+|de\s+)?R?\$?\s*(\d{1,5})\b/i;
const PRICE_MIN_RE = /\b(?:mais de|acima de|min(?:imo)?|a partir de|no m[ií]nimo)\s*(?:uns\s+|por\s+|de\s+)?R?\$?\s*(\d{1,5})\b/i;
const OCCASION_RE = /\b(?:pra|para)\s+(?:um\s+|uma\s+)?(presente|mulher|homem|crian[cç]a|beb[eê]|idoso|idosa|casa|cozinha|pet|animal|escrit[oó]rio|viagem|praia|festa|anivers[aá]rio|natal|black friday)\b/i;
const BROWSE_RE = /\b(ver|mostra|mostrar|manda|explorar|browse|gosto de ver|quero ver)\b/i;

const FAQ = [
  { re: /\bfrete|envio|entrega|demora|chega(r|ndo)?\b/i, text: 'O frete é calculado pela loja no checkout, conforme seu CEP. Cada oferta leva direto à página do produto na loja parceira, onde você vê prazo e custo de entrega antes de comprar.' },
  { re: /\bpagamento|\bpix\b|cart[ãa]o|boleto|parcela/i, text: 'As formas de pagamento variam por loja: a maioria aceita Pix, cartão de crédito e boleto. No checkout da loja parceira aparecem todas as opções disponíveis.' },
  { re: /\btroca|devolu|arrepend|defeito|estragad|quebrad/i, text: 'Trocas e devoluções seguem o Código de Defesa do Consumidor (7 dias de arrependimento em compra online) e a política de cada loja. Como a compra é feita no site da loja, o atendimento dela cuida do processo.' },
  { re: /\bconfi[áa]vel|golpe|seguro|[ée] real|verdade/i, text: 'Somos um agregador de ofertas: monitoramos promoções reais de Mercado Livre, Amazon e mais de 80 lojas parceiras. O link de cada oferta leva à página oficial da loja, onde a compra acontece com total segurança.' },
  { re: /\bhor[áa]rio|funciona|como funciona/i, text: 'O Ofertaço Radar funciona 24h: você busca a oferta, clica e é direcionado à loja parceira para concluir a compra. A gente responde por aqui no chat e no WhatsApp.' },
];

// Normaliza p/ matching: tira keycaps ("2️⃣"), emojis/pontuacao
// inicial e minuscula. Digitos comuns ("2) oferta") sao preservados.
function normText(s) {
  return String(s || '')
    .replace(/\d\uFE0F?\u20E3/g, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim();
}
function faqReply(text) {
  const hit = FAQ.find(f => f.re.test(text));
  return hit ? hit.text : null;
}

const PRODUCT_HINT = /\b(t[eê]m|vende|venden|procuro|busco|buscando|quero|preciso|procurando|achou|algum|alguma|presente|oferta)\b/i;
const QUESTION_START = /^(como|qual|quais|onde|quando|por ?qu|quanto|cuanto|[eé]|est[aá]|d[úu]vida|ajuda|por que|cade|cad[êe]|funciona)/i;
const META_TERMS = new Set(['site', 'url', 'link', 'pagina', 'endereco', 'contato', 'whatsapp', 'instagram', 'tiktok', 'email', 'horario', 'atendimento']);
function looksLikeProductQuery(text) {
  const t = normText(text);
  const kws = keywords(t).filter(k => !META_TERMS.has(k));
  if (!kws.length) return false;
  if (PRODUCT_HINT.test(t)) return true;
  if (QUESTION_START.test(t.toLowerCase())) return false;
  return true;
}

function notFoundReply(query) {
  const q = String(query || '').slice(0, 60).trim();
  const link = `${SITE_URL}/?q=${encodeURIComponent(q)}`;
  return `Não encontrei "${q}" no catálogo agora 😕\n\nMas posso te ajudar de outros jeitos:\n1️⃣ Me diz a marca ou modelo que eu procuro de novo\n2️⃣ Busca direta no site: ${link}\n\nOu escolhe uma categoria no menu!`;
}

// ---------- Ações dos intents ----------
async function actionDeals(displayId, wa) {
  try {
    const data = await fetchDeals();
    const items = (data.products || []).slice(0, 6);
    if (!items.length) {
      await postTextReply(displayId, 'Hoje não consegui carregar as ofertas do momento. Me fala um produto que eu procuro no catálogo!');
      return;
    }
    await sendProductList(displayId, wa, {
      heading: 'Estas são as ofertas mais quentes agora:',
      items,
      state: { kind: 'deals' },
    });
  } catch (e) {
    log(`conv ${displayId}: deals falhou: ${e.message}`);
    await postTextReply(displayId, 'Deixa eu verificar as ofertas e já te retorno. Enquanto isso, me fala um produto que eu procuro!').catch(() => {});
  }
}

async function actionCategory(displayId, wa, cat, opts = {}) {
  try {
    const found = await apiSearch('', { categoria: cat.slug, max: opts.max || 0, sort: opts.sort || null });
    const items = (found.products || []).slice(0, 6);
    if (!items.length) {
      await postTextReply(displayId, `Não achei ofertas em ${cat.name.toLowerCase()} agora 😕 Quer que eu procure um produto específico ou veja outra categoria?`);
      return;
    }
    const priceNote = opts.max ? ` até R$ ${Number(opts.max).toLocaleString('pt-BR')}` : '';
    await sendProductList(displayId, wa, {
      heading: `Estas são as ofertas de ${cat.name}${priceNote}:`,
      items,
      state: { cat: cat.slug, max: opts.max || null },
    });
  } catch (e) {
    log(`conv ${displayId}: categoria ${cat.slug} falhou: ${e.message}`);
    await postTextReply(displayId, 'Deixa eu verificar essa categoria e já te retorno!').catch(() => {});
  }
}

async function actionProductSearch(displayId, channel, query) {
  const wa = isWhatsApp(channel);
  const found = await catalogContext(query);
  const noCatalog = !found.items.length && !found.related.length;
  if (found.items.length) {
    await sendProductList(displayId, wa, {
      heading: `Achei estas ofertas de "${String(query).slice(0, 60)}":`,
      items: found.items,
      related: found.related,
      state: { q: query },
    });
    return;
  }
  if (found.related.length) {
    await sendProductList(displayId, wa, {
      heading: `Não achei "${String(query).slice(0, 60)}" exato no catálogo, mas estes itens relacionados podem servir:`,
      items: found.related,
      state: { q: query },
    });
    return;
  }
  // Nada no catalogo: honesto se era busca de produto, senao FAQ/LLM.
  const faq = faqReply(query);
  const reply = faq
    || (looksLikeProductQuery(query)
      ? notFoundReply(query)
      : await askLLM(displayId, channel));
  const clean = String(reply).replace(/\s*—\s*/g, ', ').replace(/—/g, '-').trim();
  if (clean) await postTextReply(displayId, formatFor(channel, clean)).catch(() => {});
}

// ---------- LLM (pergunta aberta) ----------
async function askLLM(displayId, channel, extraCtx = '') {
  // Monta historico da conversa + estado atual (ofertas ja mostradas)
  // pra LLM responder follow-ups com contexto real.
  const messages = await getMessages(displayId).catch(() => []);
  const chat = (messages || [])
    .filter(m => !m.private && (m.message_type === 0 || m.message_type === 1 || m.message_type === 'incoming' || m.message_type === 'outgoing') && (m.content || (m.attachments && m.attachments.length)))
    .slice(-MAX_HISTORY)
    .map(m => ({
      role: (m.message_type === 0 || m.message_type === 'incoming') ? 'user' : 'assistant',
      content: String(m.content || '[mídia/anexo]').slice(0, 2000),
    }));
  const st = recallState(displayId);
  const stateCtx = st?.items?.length
    ? `\n\nOFERTAS JA APRESENTADAS NESTA CONVERSA:\n${st.items.map(p => `- ${p.title} | ${priceLine(p)} | ${SITE_URL}/produto/${p.id}`).join('\n')}`
    : '';
  const waHint = isWhatsApp(channel)
    ? '\n- CANAL: responda curto e natural para WhatsApp (*negrito* nativo, sem markdown).'
    : '';
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OR_KEY}` },
    body: JSON.stringify({
      model: OR_MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT + waHint + stateCtx + extraCtx }, ...chat],
      max_tokens: 250,
      temperature: 0.4,
      reasoning: { enabled: false },
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return (data.choices?.[0]?.message?.content || '').trim();
}

// ---------- Escalação humana ----------
let humanTeamId = null;
let humanAgentId = null;
let humanAgentName = null;
async function ensureHumanTeam() {
  try {
    // Atendente humano (usuario real) — a conversa atribuida a ele
    // aparece na caixa "Mine" do app/site do Chatwoot.
    if (!humanAgentId) {
      const agents = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/agents`);
      const list = Array.isArray(agents) ? agents : (agents.payload || []);
      const agent = list.find(a => a.id && !/bot/i.test(a.name || '')) || list[0];
      if (agent?.id) {
        humanAgentId = agent.id;
        humanAgentName = agent.name || agent.available_name || null;
        log(`atendente humano: ${humanAgentName} (id ${agent.id})`);
      }
    }
    const teams = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/teams`);
    const list = Array.isArray(teams) ? teams : (teams.payload || []);
    let team = list.find(t => /humano|atendimento/i.test(t.name || ''));
    if (!team) {
      team = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/teams`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Atendimento Humano' }),
      });
      log(`team "Atendimento Humano" criado (id ${team.id})`);
    }
    humanTeamId = team.id || null;
  } catch (e) {
    log(`ensureHumanTeam: ${e.message}`);
  }
}
async function assignToHuman(displayId) {
  if (!humanAgentId && !humanTeamId) await ensureHumanTeam();
  // 1) Assignee = atendente humano (aparece no app dele).
  if (humanAgentId) {
    try {
      await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/assignments`, {
        method: 'POST',
        body: JSON.stringify({ assignee_id: humanAgentId }),
      });
      log(`conv ${displayId}: atribuida ao atendente ${humanAgentId}`);
    } catch (e) {
      log(`conv ${displayId}: assign agent falhou: ${e.message}`);
    }
  }
  // 2) Team "Atendimento Humano" (fallback/organização).
  if (humanTeamId) {
    try {
      await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/assignments`, {
        method: 'POST',
        body: JSON.stringify({ team_id: humanTeamId }),
      });
      log(`conv ${displayId}: escalada p/ time humano (${humanTeamId})`);
    } catch (e) {
      log(`conv ${displayId}: assign team falhou: ${e.message}`);
    }
  }
  if (!humanAgentId && !humanTeamId) log(`conv ${displayId}: sem agent/team p/ escalar`);
}

// Sempre com o nome do atendente que vai assumir.
function humanReplyText() {
  const who = humanAgentName || 'um de nossos atendentes';
  return `Claro! Já transferi sua conversa para ${who}, que vai continuar o atendimento por aqui mesmo. 🙂 Em instantes ele te responde.`;
}

// ---------- Copilot caseiro ----------
// Quando a conversa esta com humano, o bot nao responde ao cliente,
// mas deixa uma NOTA PRIVADA com sugestao de resposta gerada por IA
// (catalogo real + historico). So o atendente ve — ele decide se usa.
const assistCooldown = new Map(); // displayId -> ts
const ASSIST_COOLDOWN = 90 * 1000;

async function aiAssistNote(displayId, channel, query) {
  const now = Date.now();
  if (now - (assistCooldown.get(displayId) || 0) < ASSIST_COOLDOWN) return;
  const q = normText(query);
  // msgs que nao pedem resposta nao geram nota
  if (q.length < 3 || THANKS_RE.test(q.toLowerCase()) || YES_RE.test(q.toLowerCase())) return;
  assistCooldown.set(displayId, now);
  if (assistCooldown.size > 500) assistCooldown.clear();

  let extra = '';
  if (looksLikeProductQuery(query)) {
    const found = await catalogContext(query).catch(() => null);
    if (found?.context) extra = found.context;
  }
  const draft = await askLLM(displayId, channel, extra).catch(() => '');
  if (!draft) return;
  const note = `🤖 *Sugestão da IA* — use, edite ou ignore.\n\n${draft}`;
  const res = await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
    body: JSON.stringify({ content: note, private: true }),
    signal: AbortSignal.timeout(30000),
  });
  log(`conv ${displayId}: nota de sugestao IA ${res.ok ? 'postada' : 'HTTP ' + res.status}`);
}

// Desatribui a conversa (volta pro bot / fila geral).
async function unassignConversation(displayId) {
  try {
    const res = await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/assignments`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', api_access_token: CW_TOKEN },
      signal: AbortSignal.timeout(15000),
    });
    log(`conv ${displayId}: unassign -> ${res.status}`);
    return res.ok;
  } catch (e) {
    log(`conv ${displayId}: unassign falhou: ${e.message}`);
    return false;
  }
}

// Varredura: conversa aberta ha mais de BOT_RESUME_HOURS sem nenhuma
// atividade e atribuida a humano -> devolve pro bot (proximo msg do
// cliente ja e atendida pela IA).
const RESUME_MS = Math.max(0.25, Number(process.env.BOT_RESUME_HOURS || 2)) * 3600 * 1000;
async function sweepHumanConversations() {
  try {
    const data = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations?status=open&assignee_type=User`);
    const list = data?.data?.payload || data?.payload || [];
    const now = Date.now() / 1000;
    for (const c of list) {
      const a = c?.meta?.assignee;
      if (!a?.id || c?.meta?.assignee_type === 'AgentBot') continue;
      const ts = c.last_activity_at || c.timestamp || 0;
      const idleH = (now - ts) / 3600;
      if (idleH * 3600 * 1000 > RESUME_MS) {
        log(`sweep: conv ${c.id} parada ha ${idleH.toFixed(1)}h com ${a.name} -> devolve pro bot`);
        await unassignConversation(c.id);
      }
    }
  } catch (e) {
    log('sweep ERRO:', e.message);
  }
}

// ---------- Handler principal ----------
async function handleIncoming(payload) {
  const conv = payload.conversation || {};
  const displayId = conv.id;
  if (!displayId) { log('sem conversation.id, ignorando'); return; }

  const messages = await getMessages(displayId);
  const chat = (messages || [])
    .filter(m => !m.private && (m.message_type === 0 || m.message_type === 1 || m.message_type === 'incoming' || m.message_type === 'outgoing') && (m.content || (m.attachments && m.attachments.length)))
    .slice(-MAX_HISTORY)
    .map(m => ({
      role: (m.message_type === 0 || m.message_type === 'incoming') ? 'user' : 'assistant',
      content: String(m.content || '[mídia/anexo]').slice(0, 2000),
    }));
  if (!chat.length) { log(`conv ${displayId}: sem mensagens de texto`); return; }
  const last = chat[chat.length - 1];
  if (last.role === 'assistant') { log(`conv ${displayId}: última msg já é resposta, skip`); return; }

  // Se a conversa ja esta atribuida a um atendente humano, o bot fica
  // em silencio — humano assumiu, IA nao pode responder por cima.
  let convInfo = conv;
  try {
    const full = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}`);
    if (full && typeof full === 'object') convInfo = { ...conv, ...full };
  } catch { /* payload do webhook ja tem o suficiente */ }
  const assigneeId = convInfo.assignee_id ?? convInfo.meta?.assignee?.id ?? null;
  const assigneeType = convInfo.assignee_type ?? convInfo.meta?.assignee_type ?? null;
  // So silencia quando o dono e HUMANO (User). AgentBot somos nos mesmos.
  const humanAssigned = !!assigneeId && assigneeType !== 'AgentBot';
  if (humanAssigned && convInfo.status !== 'resolved') {
    log(`conv ${displayId}: atribuida a humano (${assigneeType} ${assigneeId}), bot em silencio + nota IA`);
    const ch = await channelOf(displayId, convInfo).catch(() => '');
    await aiAssistNote(displayId, ch, last.content).catch(() => {});
    return;
  }
  if (humanAssigned && convInfo.status === 'resolved') {
    // Conversa resolvida pelo humano: devolve pro bot e atende de novo.
    log(`conv ${displayId}: resolvida com humano -> devolve pro bot`);
    await unassignConversation(displayId);
  }

  const channel = await channelOf(displayId, convInfo);
  const wa = isWhatsApp(channel);
  const userMsgCount = chat.filter(m => m.role === 'user').length;
  let text = normText(last.content);
  let low = text.toLowerCase();
  // Se o canal devolver o `value` do botao interativo em vez do titulo,
  // traduz p/ texto equivalente antes dos intents.
  const VALUE_MAP = {
    menu_deals: 'ofertas do dia',
    menu_search: 'buscar produto',
    menu_cats: 'ver categorias',
    menu_human: 'quero falar com atendente humano',
  };
  if (VALUE_MAP[low]) { text = VALUE_MAP[low]; low = text; }
  const catSlug = low.match(/^cat:([a-z-]+)$/);
  if (catSlug) {
    const c = CATEGORIES.find(x => x.slug === catSlug[1]);
    if (c) { text = c.name; low = text.toLowerCase(); }
  }
  const state = recallState(displayId);

  // 1) Escalação humana — sempre primeiro.
  if (HUMAN_INTENT.test(last.content || '') || HUMAN_INTENT.test(low)) {
    log(`conv ${displayId}: intenção humana -> escala`);
    await ensureHumanTeam(); // resolve nome/id do atendente p/ a msg
    const humanReply = formatFor(channel, humanReplyText());
    await postReplyWithImages(displayId, humanReply, []).catch(async () => {
      await postTextReply(displayId, humanReply);
    });
    await assignToHuman(displayId);
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'open' }),
    }).catch(() => {});
    return;
  }

  await setTyping(displayId, true);
  try {
    let handled = false;
    let cat = null;

    // 2) Saudação pura -> menu principal.
    if (GREETING_RE.test(low)) {
      await sendMainMenu(displayId, wa, userMsgCount <= 2);
      handled = true;
    }
    // 3) "Ver categorias" -> lista de categorias.
    else if (/categorias|ver cat|menu de cat/i.test(low)) {
      await sendCategories(displayId, wa);
      handled = true;
    }
    // 4) Categoria: toque no menu (nome) ou browse explícito e generico
    //    ("quero ver jogos"); "quero ver iphone" cai na busca de produto.
    else if ((cat = categoryByName(text)) || (BROWSE_RE.test(low) && isGenericCategoryQuery(text) && (cat = detectCategory(text)))) {
      await actionCategory(displayId, wa, cat);
      handled = true;
    }
    // 5) Menu genérico ("menu", "ajuda", "opções").
    else if (MENU_RE.test(low)) {
      await sendMainMenu(displayId, wa, false);
      handled = true;
    }
    // 6) Ofertas do dia.
    else if (DEALS_RE.test(low)) {
      await actionDeals(displayId, wa);
      handled = true;
    }
    // 7) Filtro de preço: "até 100", "menos de 50" — reusa última busca/categoria.
    else if (PRICE_MAX_RE.test(low) || PRICE_MIN_RE.test(low)) {
      const maxM = low.match(PRICE_MAX_RE);
      const minM = low.match(PRICE_MIN_RE);
      const max = maxM ? Number(maxM[1]) : 0;
      const min = minM ? Number(minM[1]) : 0;
      if (!state) {
        await postTextReply(displayId, 'Pra filtrar por preço, primeiro me diz o produto ou a categoria que você procura!');
        handled = true;
      } else if (state.cat) {
        const cat = CATEGORIES.find(c => c.slug === state.cat);
        if (cat) { await actionCategory(displayId, wa, cat, { max }); handled = true; }
      } else if (state.q) {
        // refaz a busca com teto de preço e reordena
        const found = await catalogContext(state.q, { max: max || undefined });
        let items = found.items.length ? found.items : found.related;
        if (min) items = items.filter(p => (p.price || 0) >= min);
        if (items.length) {
          await sendProductList(displayId, wa, {
            heading: `Ofertas de "${String(state.q).slice(0, 50)}"${max ? ` até R$ ${max}` : ''}${min ? ` a partir de R$ ${min}` : ''}:`,
            items,
            state: { q: state.q, max: max || null },
          });
          handled = true;
        }
      } else if (state?.items?.length) {
        // Sem busca/categoria: filtra o que já foi mostrado.
        let items = state.items.filter(p => (!max || (p.price || 1e18) <= max) && (!min || (p.price || 0) >= min));
        if (items.length) {
          await sendProductList(displayId, wa, {
            heading: `Dessas, até ${max ? `R$ ${max}` : 'esse preço'}:`,
            items,
            state: { q: state.q, cat: state.cat },
          });
          handled = true;
        }
      }
      if (!handled) {
        await postTextReply(displayId, 'Não consegui filtrar agora. Me fala o produto de novo que eu busco com o preço que você quer!');
        handled = true;
      }
    }
    // 7) "Mais barato" — reordena o que já foi mostrado.
    else if (CHEAPER_RE.test(low)) {
      if (state?.items?.length) {
        const cheap = [...state.items].sort((a, b) => (a.price || 1e9) - (b.price || 1e9));
        await sendProductList(displayId, wa, {
          heading: 'As mais baratas dessas:',
          items: cheap,
          state: { q: state.q, cat: state.cat },
        });
        handled = true;
      } else {
        await postTextReply(displayId, 'Mais barato do quê? Me diz o produto ou a categoria primeiro!');
        handled = true;
      }
    }
    // 8) "Outros / de novo" — próxima leva.
    else if (MORE_RE.test(low)) {
      if (state?.q) {
        const found = await apiSearch(state.q, { sort: 'preco' }).catch(() => ({ products: [] }));
        const fresh = (found.products || []).filter(p => !state.items.some(s => s.id === p.id));
        if (fresh.length) {
          await sendProductList(displayId, wa, {
            heading: 'Mais estas:',
            items: fresh,
            state: { q: state.q },
          });
          handled = true;
        }
      } else if (state?.cat) {
        const cat = CATEGORIES.find(c => c.slug === state.cat);
        if (cat) { await actionCategory(displayId, wa, cat, { sort: 'preco' }); handled = true; }
      }
      if (!handled) {
        await postTextReply(displayId, 'Não tenho mais opções salvas. Me diz o que você procura que eu busco de novo!');
        handled = true;
      }
    }
    // 9) Escolha numerada / toque no seletor.
    else if (PICK_RE.test(low)) {
      const pick = low.match(PICK_RE);
      const num = Number(pick[1] || pick[2]);
      const bare = !pick[1];
      const tail = bare ? low.slice(pick[0].length).trim() : '';
      // Lista de categorias: "1"/"2" escolhe a categoria.
      if (state?.kind === 'categories') {
        const catPick = CATEGORIES.find(c => c.slug === state.items[num - 1]?.id);
        if (catPick) { await actionCategory(displayId, wa, catPick); handled = true; }
        else handled = false;
      } else {
        let items = state?.items;
        if (bare && !items) { handled = false; }
        else {
          if (!items) {
            try {
              const d = await fetchDeals();
              items = (d.products || []).slice(0, 6);
            } catch { items = []; }
          }
          const item = items[num - 1];
          if (item) {
            if (bare && tail) {
              const ft = fold(item.title);
              const tt = fold(tail).slice(0, 14);
              if (!(tt.length >= 3 && (ft.startsWith(tt) || ft.includes(tt)))) {
                handled = false; // "2. ja paguei" nao e escolha
              } else {
                await sendSingleOffer(displayId, wa, item);
                handled = true;
              }
            } else {
              await sendSingleOffer(displayId, wa, item);
              handled = true;
            }
          } else if (!(bare && (num < 1 || num > items.length))) {
            await postTextReply(displayId, 'Essa opção expirou. Me fala de novo o que você procura que eu busco!');
            handled = true;
          } else handled = false;
        }
      }
    }
    // 10) "Sim" depois de lista -> mostra relacionados; sem contexto -> menu.
    else if (YES_RE.test(low)) {
      if (state?.related?.length) {
        await sendProductList(displayId, wa, {
          heading: 'Então estas relacionadas:',
          items: state.related,
          state: { q: state.q, cat: state.cat },
        });
      } else {
        await sendMainMenu(displayId, wa, false);
      }
      handled = true;
    }
    // 11) Agradecimento/despedida.
    else if (THANKS_RE.test(low)) {
      await postTextReply(displayId, 'Disponha! Se precisar de mais alguma oferta ou tiver qualquer dúvida, é só chamar por aqui. Boas compras! 🙂');
      handled = true;
    }
    // 12) Botão "Buscar produto" do menu.
    else if (ASK_PRODUCT_RE.test(low)) {
      await postTextReply(displayId, 'Claro! Me diz qual produto você procura (marca, modelo ou tipo) que eu acho as melhores ofertas.');
      handled = true;
    }
    // 13) Ocasião: "pra presente", "pra mulher" — nova busca.
    else {
      const occ = low.match(OCCASION_RE);
      if (occ) {
        const term = occ[1];
        await actionProductSearch(displayId, channel, state?.q ? `${term} ${state.q}` : term);
        handled = true;
      }
    }

    // 14) Busca de produto (caminho principal).
    if (!handled) {
      await actionProductSearch(displayId, channel, last.content);
    }

    // Abre a conversa depois de qualquer resposta do bot.
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'open' }),
    }).catch(() => {});
    log(`conv ${displayId}: respondeu (${channel || 'sem canal'})`);
  } finally {
    await setTyping(displayId, false);
  }
}

// Filtros para canal de email (mesma logica de antes).
function emailSkipReason(payload) {
  const email = (payload.content_attributes || {}).email;
  if (!email) return null;
  const dateStr = email.date;
  if (dateStr) {
    const t = Date.parse(dateStr);
    if (!Number.isNaN(t) && Date.now() - t > 15 * 60 * 1000) return 'email antigo (importação)';
  }
  const from = String((email.from || [])[0] || payload.sender?.email || '');
  if (/@ofertacoradar\.com\.br/i.test(from)) return 'domínio próprio';
  if (/no-?reply|newsletter|marketing|mailer-daemon|postmaster/i.test(from)) return 'remetente automatizado';
  if (email.auto_reply === true || payload.additional_attributes?.auto_reply === true) return 'auto-resposta';
  const subject = String(email.subject || '');
  if (/automated response|automatic reply|out of office|unmonitored|delivery status|undelivered/i.test(subject)) return 'auto-resposta por assunto';
  return null;
}

// Conecta o Agent Bot a TODAS as inboxes da conta.
async function syncAgentBot() {
  try {
    await ensureHumanTeam();
    const bots = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/agent_bots`);
    const bot = (Array.isArray(bots) ? bots : []).find(b => b.name === 'Ofertaço Radar') || bots[0];
    if (!bot) { log('sync: nenhum agent bot encontrado'); return; }
    const inboxes = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/inboxes`);
    const list = Array.isArray(inboxes) ? inboxes : (inboxes.payload || []);
    for (const inbox of list) {
      INBOX_CHANNEL.set(inbox.id, inbox.channel_type || '');
      const res = await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/inboxes/${inbox.id}/set_agent_bot?agent_bot=${bot.id}`, {
        method: 'POST',
        headers: { api_access_token: CW_TOKEN },
        signal: AbortSignal.timeout(15000),
      });
      log(`sync: inbox ${inbox.id} (${inbox.name}) -> ${res.status}`);
    }
    await sweepHumanConversations();
  } catch (e) {
    log('sync ERRO:', e.message);
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.endsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"ok":true}');
  }
  if (req.method !== 'POST' || !req.url.endsWith('/hook')) {
    res.writeHead(404); return res.end();
  }
  let body = '';
  req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', async () => {
    if (!verifySignature(req.headers, body)) {
      res.writeHead(401); return res.end('bad signature');
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    try {
      const payload = JSON.parse(body);
      if (payload.event !== 'message_created') return;
      const isIncoming = payload.message_type === 0 || payload.message_type === 'incoming';
      if (!isIncoming || payload.private) return;
      const skip = emailSkipReason(payload);
      if (skip) { log(`skip: ${skip}`); return; }
      const mid = payload.id;
      if (seen.has(mid)) return;
      seen.add(mid);
      if (seen.size > MAX_SEEN) seen.clear();
      await handleIncoming(payload);
    } catch (e) {
      log('ERRO:', e.message);
    }
  });
});

server.listen(PORT, () => {
  log(`bot ouvindo na porta ${PORT} (model=${OR_MODEL})`);
  syncAgentBot();
  setInterval(syncAgentBot, 10 * 60 * 1000);
});
