// Auto-atendente do Chatwoot — responde mensagens recebidas via OpenRouter.
// Recebe webhooks do Agent Bot (message_created), chama a LLM e responde
// como o bot na conversa. Node puro, sem dependências.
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

// Intenções que exigem atendimento humano — o bot responde avisando a
// transferência e atribui a conversa ao time "Atendimento Humano".
const HUMAN_INTENT = /\b(humano|atendente|pessoa real|falar com (alguém|alguem|pessoa|atendente)|atendimento humano|reclama(ç|c)(ã|a)o|processo|advogad[oa]|procon|reembolso|chargeback|cancelar (minha )?(compra|pedido)|golpe|fraude|me roubaram|me enganaram|raiva|pessimo|péssimo)\b/i;

const seen = new Set();
const MAX_SEEN = 5000;

// inboxId -> channel_type ('Channel::Whatsapp', 'Channel::WebWidget'...)
// preenchido pelo syncAgentBot; conversa -> inbox via CONV_INBOX.
const INBOX_CHANNEL = new Map();
const CONV_INBOX = new Map();
const CONV_INBOX_MAX = 5000;

// Ultimas ofertas mostradas por conversa — alimenta o intent "oferta N"
// (toque no botao/lista interativa do WhatsApp volta como texto).
const lastOffers = new Map(); // displayId -> { items, ts }
const LAST_OFFERS_TTL = 15 * 60 * 1000;
const LAST_OFFERS_MAX = 1000;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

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

// Acende/apaga o "digitando..." que o widget mostra pro cliente.
// Usa o token de USUARIO (CW_TOKEN) — o endpoint toggle_typing_status
// exige usuário autenticado, o token do agent bot não tem permissão.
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

// Stopwords PT + termos de intencao ("barata", "oferta") — a busca
// usa AND entre termos, entao essas palavras derrubariam o match.
const STOP = new Set((
  'a o as os um uma uns umas de do da dos das em no na nos nas por pra para com sem sob sobre ate entre que qual quais como onde quando porque tem tem sao é eh ser estar esta estao ter ha mais menos muito pouco todo toda todos todas outro outra outros outras ja ainda so melhor pior quanto quantos quantas pode podem voce vcs seu sua seus suas meu minha este esta esse essa isso isto aquele aquela gostaria queria quero saber sobre existe vende achou achei procurando buscar busca oferta ofertas preco barato barata baratos baratas promocao desconto cupom vender voces custa custam vale valem blz pf ai aqui agora hoje ola oi opa pro la'.split(' ')
));

function keywords(q) {
  return q.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => (w.length >= 3 || /\d/.test(w)) && !STOP.has(w))
    .slice(0, 5);
}

// Match por PALAVRA inteira no titulo/categoria — substring pura
// deixava "Gamer" casar com "game" e "video" em descricao qualquer.
function fold(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
}
function wordHit(haystack, term) {
  const re = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?([^a-z0-9]|$)`);
  return re.test(haystack);
}
// Sinonimos de categoria: "video game" precisa casar console cuja
// categoria e "games" mesmo sem a palavra "video" no titulo.
const CAT_SYNONYMS = {
  games: ['game', 'games', 'jogo', 'jogos', 'videogame', 'video', 'videogames', 'console', 'playstation', 'xbox', 'nintendo', 'ps4', 'ps5'],
};
// JOGO DE SINONIMOS — intencao do usuario -> vocabulario equivalente.
// re: detecta a intencao na mensagem; vocab: termos que provam que o
// produto e do grupo (match exato); search: queries extras p/ o
// /api/search trazer consoles quando pedem "video game", etc.
const SYN_GROUPS = [
  {
    re: /\b(video ?games?|videogames?|games?|jogos?|console|consola|playstation|ps[45]|xbox|nintendo)\b/i,
    vocab: ['video game', 'videogame', 'game', 'games', 'jogo', 'jogos', 'console', 'consola', 'playstation', 'xbox', 'nintendo', 'ps4', 'ps5'],
    // hardware = termos que indicam o CONSOLE em si — dao bonus no
    // ranking ("video game" quer console primeiro, nao so jogo).
    hardware: ['console', 'consola'],
    // Queries extras — trazem o console de verdade, nao so jogo.
    // AND por marca pega consoles; termos soltos cobrem variacoes
    // ("consola sony", "ps5" sem a palavra console no titulo).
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

// Verificacao pos-busca: com grupo de sinonimos, o produto e "exato"
// se bater QUALQUER termo do vocabulario (console vale p/ "video
// game"). Sem grupo, TODOS os termos da busca precisam bater.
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

// Score de relevancia em 3 camadas:
//  1. termos EXATOS da busca do usuario (peso 10) — "playstation"
//     ranqueia produto PlayStation acima de Nintendo Switch;
//  2. vocabulario do grupo de sinonimos (peso 1);
//  3. bonus de hardware do grupo (console/consola, peso 3) — "video
//     game" traz console antes de jogo.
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

async function searchProducts(q) {
  // 1 retry em erro de rede/5xx/429 — o túnel/cloudflare falha
  // esporadicamente e uma busca vazia derruba o bot pro caminho da LLM.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${SITE_URL}/api/search?q=${encodeURIComponent(q.slice(0, 120))}`, {
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = await res.json();
        return { products: data.products || [], suggestions: data.suggestions || [] };
      }
      if (res.status !== 429 && res.status < 500) {
        log(`search "${q}": HTTP ${res.status}`);
        return { products: [], suggestions: [] };
      }
      log(`search "${q}": HTTP ${res.status} (retry)`);
    } catch (e) {
      log(`search "${q}": ${e.message} (retry)`);
    }
    await new Promise(r => setTimeout(r, 400));
  }
  return { products: [], suggestions: [] };
}

// Busca no catálogo do site (/api/search) — devolve um bloco de
// contexto p/ a LLM com os produtos encontrados p/ a última msg.
// Roda TODAS as variantes em paralelo (msg inteira, keywords juntas,
// cada keyword) e MESCLA os resultados — assim "ar condicionado e
// celular" traz os dois tipos, nao so o primeiro termo. Cada variante
// contribui no max 3 itens p/ nenhum termo dominar o contexto.
async function catalogContext(query) {
  const q = String(query || '').trim();
  if (q.length < 3) return { context: '', items: [], related: [] };
  const kws = keywords(q);
  const singles = [...kws].sort((a, b) => b.length - a.length).slice(0, 3);
  // Jogo de sinonimos: "video game" tambem busca "console",
  // "playstation"... — consoles entram no resultado junto com jogos.
  const group = synGroup(q);
  const tries = [
    q, ...(group ? group.search : []), kws.join(' '), ...singles,
  ].filter((v, i, a) => v && a.indexOf(v) === i);
  const results = await Promise.all(
    tries.map(t => searchProducts(t).catch(() => ({ products: [], suggestions: [] })))
  );
  // Merge round-robin: cada variante/sinonimo contribui 1 item por
  // rodada — nenhum termo domina o top-3 e consoles aparecem junto
  // com jogos quando o usuario pede "video game".
  const seen = new Set();
  const items = [];
  const related = [];
  const push = (p, cap) => {
    if (seen.has(p.id) || cap.length >= 6) return;
    seen.add(p.id);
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
  log(`catalogo "${q}": ${items.length} fortes, ${related.length} relacionados`);
  if (!items.length && !related.length) return { context: '', items: [], related: [] };
  // Verificacao pos-busca: item "forte" so fica se TODOS os termos da
  // busca batem no titulo/categoria como palavra inteira (ou sinonimo
  // de categoria — "video game" casa console cuja categoria e games).
  // Caso real: "Tem video game?" trazia headset "Gamer" como forte.
  const verified = [];
  const demoted = [];
  for (const p of items) {
    (verifyProductMatch(p, kws, q) ? verified : demoted).push(p);
  }
  if (demoted.length) {
    log(`catalogo "${q}": ${demoted.length} rebaixado(s) p/ relacionado`);
    for (const p of demoted) if (related.length < 6 && !related.some(r => r.id === p.id)) related.push(p);
  }
  // O produto EXATO pesquisado vem primeiro: ordena por quantos
  // termos do vocabulario batem (estavel — empate mantem a ordem
  // round-robin das buscas).
  const strongItems = verified
    .map((p, i) => ({ p, i, s: matchScore(p, kws, q) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(x => x.p);
  const offerItems = strongItems.length ? strongItems : related.slice(0, 3);
  const label = strongItems.length ? 'PRODUTOS DO CATÁLOGO' : 'ITENS RELACIONADOS (menos relevantes)';
  const lines = offerItems.map(p => {
    const price = p.price != null
      ? `R$ ${Number(p.price).toFixed(2).replace('.', ',')}`
      : 'consulte o site';
    const off = p.discountPct ? ` (${Math.round(p.discountPct)}% off)` : '';
    const store = p.merchant ? ` @ ${p.merchant}` : '';
    return `- ${p.title} | ${price}${off}${store} | link: ${SITE_URL}/produto/${p.id}`;
  });
  return {
    context: `\n\n${label} (resultados reais para "${q}"):\n${lines.join('\n')}`,
    items: strongItems,
    related: related.filter(p => !strongItems.some(s => s.id === p.id)),
    offerItems,
  };
}

// Baixa a imagem do produto p/ anexar na resposta (Chatwoot aceita
// attachments em messages#create via multipart). null = sem imagem.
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

// Card do produto renderizado pelo site (/api/card/[id]?key=) —
// PNG 1080x1080 igual ao card do email/site. null se falhar.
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

// Resposta deterministica quando ha produtos no catalogo — dados
// 100% reais (titulo/preco/loja/link vem do banco, nao da LLM).
// A IA so entra quando NAO ha produto (duvida geral).
function replyLines(items) {
  return items.slice(0, 3).map((p, i) => {
    const price = p.price != null
      ? `R$ ${Number(p.price).toFixed(2).replace('.', ',')}`
      : 'consulte o site';
    const old = p.oldPrice != null && p.price != null && p.oldPrice > p.price
      ? ` (era R$ ${Number(p.oldPrice).toFixed(2).replace('.', ',')})`
      : '';
    const off = p.discountPct ? ` -${Math.round(p.discountPct)}%` : '';
    const store = p.merchant ? ` na ${p.merchant}` : '';
    return `${i + 1}️⃣ ${p.title} - ${price}${old}${off}${store}\n👉 ${SITE_URL}/produto/${p.id}`;
  });
}

function productReply(query, items) {
  return `Achei essas ofertas de "${query}":\n\n${replyLines(items).join('\n\n')}\n\nQuer que eu busque outras opções ou tire alguma dúvida?`;
}

function relatedReply(query, items) {
  return `Não achei "${query}" exato no catálogo, mas esses itens relacionados podem servir:\n\n${replyLines(items).join('\n\n')}\n\nSe nenhum servir, me fala outro modelo/marca que eu procuro!`;
}

async function askLLM(history, context = '', channel = '') {
  const waHint = isWhatsApp(channel)
    ? '\n- CANAL WHATSAPP: responda em no máximo ~300 caracteres, use *negrito* do WhatsApp (nunca **), sem markdown, sem listas longas. Texto curto de celular.'
    : '';
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OR_KEY}` },
    body: JSON.stringify({
      model: OR_MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT + waHint + context }, ...history],
      max_tokens: 250,
      temperature: 0.4,
      reasoning: { enabled: false },
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const msg = data.choices?.[0]?.message || {};
  return (msg.content || '').trim();
}

// Filtros para canal de email: só responde emails RECENTES (o import
// IMAP inicial trouxe o histórico inteiro da caixa — sem isso o bot
// responderia newsletters e conversas antigas como se fossem novas).
function emailSkipReason(payload) {
  const email = (payload.content_attributes || {}).email;
  if (!email) return null; // não é mensagem de email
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

// Time que recebe as conversas escaladas pelo bot. Cacheado após
// syncAgentBot (roda no boot e a cada 10min).
let humanTeamId = null;

async function ensureHumanTeam() {
  try {
    const teams = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/teams`);
    const list = Array.isArray(teams) ? teams : (teams.payload || []);
    let team = list.find(t => /humano|atendimento/i.test(t.name || ''));
    if (!team) {
      const created = await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/teams`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Atendimento Humano' }),
      });
      team = created;
      log(`team "Atendimento Humano" criado (id ${team.id})`);
    }
    humanTeamId = team.id || null;
  } catch (e) {
    log(`ensureHumanTeam: ${e.message}`);
  }
}

// Atribui a conversa ao time humano (e tira do bot: status open já basta —
// o agent bot só responde message_created de incoming).
async function assignToHuman(displayId) {
  if (!humanTeamId) await ensureHumanTeam();
  if (!humanTeamId) { log(`conv ${displayId}: sem team p/ escalar`); return; }
  try {
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/assignments`, {
      method: 'POST',
      body: JSON.stringify({ team_id: humanTeamId }),
    });
    log(`conv ${displayId}: escalada p/ time humano (${humanTeamId})`);
  } catch (e) {
    log(`conv ${displayId}: assign falhou: ${e.message}`);
  }
}

const HUMAN_REPLY = 'Claro! Vou te transferir para um de nossos atendentes humanos agora mesmo. 🙂 Já estou avisando a equipe. Em instantes alguém continua seu atendimento por aqui.';

// ---------- Intents deterministicos + UX por canal ----------

// Descobre o canal da conversa (widget/whatsapp/telegram/email) — o
// webhook nem sempre traz inbox_id, entao cacheia apos 1 fetch.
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

// WhatsApp usa *negrito* (nao **), nao tem markdown e mobile pede texto
// curto. Widget/Telegram continuam com o formato atual.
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
  s = s.replace(/[\s\-–—:;,.]+$/u, '');
  return s || 'Oferta';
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

// Seletor "toque numa oferta" — mostra os MESMOS itens numerados do
// texto (replyLines exibe 3). O toque volta como "N) Nome..." e cai
// no intent PICK_RE, que busca o item exato guardado em lastOffers.
function offerPickerItems(items) {
  return items.slice(0, 3).map((p, i) => ({
    title: shortTitle(`${i + 1}) ${p.title}`, 20),
    value: `pick_${i}`,
  }));
}

async function sendOfferPicker(displayId, items) {
  const opts = offerPickerItems(items);
  if (!opts.length) return;
  // O corpo lista as MESMAS opcoes em texto ("1) Nome") — assim o
  // cliente ve as opcoes mesmo sem tocar no botao, e pode responder
  // "1" / "1)" digitado que cai no mesmo intent PICK_RE.
  const lines = opts.map(o => o.title).join('\n');
  await postInteractive(displayId, `Escolha uma oferta:\n\n${lines}`, opts);
}

function rememberOffers(displayId, items) {
  if (lastOffers.size > LAST_OFFERS_MAX) lastOffers.clear();
  lastOffers.set(displayId, { items, ts: Date.now() });
}
function recallOffers(displayId) {
  const e = lastOffers.get(displayId);
  if (!e || Date.now() - e.ts > LAST_OFFERS_TTL) return null;
  return e.items;
}

const MENU_ITEMS = [
  { title: '🔥 Ofertas do dia', value: 'menu_deals' },
  { title: '🔎 Buscar produto', value: 'menu_search' },
  { title: '🙋 Falar com humano', value: 'menu_human' },
];

// Menu principal — botoes do Business API no WhatsApp, e o MESMO
// menu numerado em texto dentro do corpo (opcoes visiveis sempre).
const MENU_LINES = '1️⃣ Ofertas do dia\n2️⃣ Buscar produto\n3️⃣ Falar com humano';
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

// "Ofertas do dia" — puxa /api/deals do site (top descontos diversificado
// por loja) e responde com linhas + seletor interativo.
async function sendDeals(displayId, wa) {
  try {
    const res = await fetch(`${SITE_URL}/api/deals`, { signal: AbortSignal.timeout(15000) });
    const data = res.ok ? await res.json() : { products: [] };
    const items = (data.products || []).slice(0, 6);
    if (!items.length) {
      const msg = 'Hoje não consegui carregar as ofertas do momento. Me fala um produto que eu procuro no catálogo, ou digita "ofertas" de novo em instantes!';
      await postTextReply(displayId, msg);
      return;
    }
    rememberOffers(displayId, items);
    const reply = `Estas são as ofertas mais quentes agora:\n\n${replyLines(items).join('\n\n')}`;
    // 1 imagem por produto (card do site; fallback foto original).
    const cards = (await Promise.all(items.slice(0, 3).map(async p => {
      const card = await fetchCardImage(p.id);
      return card || (p.imageUrl ? await fetchProductImage(p.imageUrl) : null);
    }))).filter(Boolean);
    const posted = cards.length
      ? await postReplyWithImages(displayId, reply, cards)
      : await postTextReply(displayId, reply);
    if (!posted.ok) log(`conv ${displayId}: deals reply HTTP ${posted.status}`);
    if (wa) await sendOfferPicker(displayId, items);
  } catch (e) {
    log(`conv ${displayId}: deals falhou: ${e.message}`);
    await postTextReply(displayId, 'Deixa eu verificar as ofertas e já te retorno. Enquanto isso, me fala um produto que eu procuro!').catch(() => {});
  }
}

async function postTextReply(displayId, content) {
  return fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(30000),
  });
}

// Detalhe de UMA oferta (toque no seletor / "oferta 2").
async function sendSingleOffer(displayId, wa, item) {
  const price = item.price != null
    ? `R$ ${Number(item.price).toFixed(2).replace('.', ',')}`
    : 'consulte o site';
  const old = item.oldPrice != null && item.price != null && item.oldPrice > item.price
    ? ` (era R$ ${Number(item.oldPrice).toFixed(2).replace('.', ',')})`
    : '';
  const off = item.discountPct ? ` -${Math.round(item.discountPct)}%` : '';
  const store = item.merchant ? ` na ${item.merchant}` : '';
  const reply = `${item.title}\n${price}${old}${off}${store}\n👉 ${SITE_URL}/produto/${item.id}`;
  const card = await fetchCardImage(item.id).catch(() => null);
  if (card) {
    await postReplyWithImages(displayId, reply, [card]).catch(() => postTextReply(displayId, reply));
  } else {
    await postTextReply(displayId, reply);
  }
  // Fecha o ciclo com as opcoes de proximo passo (botoes + texto).
  if (wa) await sendMainMenu(displayId, true, false).catch(() => {});
}

// Intents deterministicos — retornam true se responderam.
// Ordem importa: comandos curtos primeiro, FAQ por ultimo (apos busca).
const GREETING_RE = /^(oi+|ol[áa]|opa|eae|e ai|bom dia|boa tarde|boa noite|hey|hello|hi|salve|tudo bem|td bem|tudo bom)[\s!.,?🙂😊😄]*$/i;
const MENU_RE = /^(menu|op[çc][õo]es|ajuda|help|o que voc[êe]s? (fazem|faz|venden|vendem)|quais servi[çc]os)\b/i;
const ASK_PRODUCT_RE = /^(buscar produto|quero buscar|procurar|o que (voc[êe]|vc) (procura|busca|quer)|me (diz|fala) o que)/i;
// So dispara quando a msg INTEIRA e pedido de ofertas — "ofertas de
// fone bluetooth" tem que cair na busca de produto, nao no top geral.
const DEALS_RE = /^(?:(?:ver|quero ver|mostrar?|me mostra|me mande?|quero|tem|quais sao|quais são)\s+)?(?:(?:as|umas|melhores?|top)\s+)?(?:ofertas?|promo(ç|c)(õ|o)es|descontos?|melhores pre[çc]os|black ?friday)(?:\s+(?:do dia|de hoje|agora|da semana))?[\s!.?]*$/i;
// "Oferta 2"/"produto 1" OU o formato do seletor "2) Nome" / "2" sozinho.
const PICK_RE = /\b(?:oferta|item|produto|op[çc][ãa]o)\s*#?\s*(\d{1,2})\b|^\s*(\d{1,2})\s*(?:[).-]\s*|\s*$)/i;

// FAQ — respostas curtas e precisas p/ duvidas comuns (roda DEPOIS da
// busca no catalogo: se achou produto, produto ganha).
const FAQ = [
  { re: /\bfrete|envio|entrega|demora|chega(r|ndo)?\b/i, text: 'O frete é calculado pela loja no checkout, conforme seu CEP. Cada oferta leva direto à página do produto na loja parceira, onde você vê prazo e custo de entrega antes de comprar.' },
  { re: /\bpagamento|\bpix\b|cart[ãa]o|boleto|parcela/i, text: 'As formas de pagamento variam por loja: a maioria aceita Pix, cartão de crédito e boleto. No checkout da loja parceira aparecem todas as opções disponíveis.' },
  { re: /\btroca|devolu|arrepend|defeito|estragad|quebrad/i, text: 'Trocas e devoluções seguem o Código de Defesa do Consumidor (7 dias de arrependimento em compra online) e a política de cada loja. Como a compra é feita no site da loja, o atendimento dela cuida do processo.' },
  { re: /\bconfi[áa]vel|golpe|seguro|[ée] real|verdade/i, text: 'Somos um agregador de ofertas: monitoramos promoções reais de Mercado Livre, Amazon e mais de 80 lojas parceiras. O link de cada oferta leva à página oficial da loja, onde a compra acontece com total segurança.' },
  { re: /\bhor[áa]rio|funciona|como funciona/i, text: 'O Ofertaço Radar funciona 24h: você busca a oferta, clica e é direcionado à loja parceira para concluir a compra. A gente responde por aqui no chat e no WhatsApp.' },
];

// Normaliza p/ matching: tira emojis/pontuacao inicial, keycaps
// ("2️⃣" de lista copiada) e minuscula. Digitos comuns ("2) oferta")
// sao preservados — sao o intent PICK_RE.
function normText(s) {
  return String(s || '')
    .replace(/\d\uFE0F?\u20E3/g, '') // keycap "2️⃣"
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim();
}

async function deterministicReply(displayId, wa, rawText, userMsgCount) {
  const text = normText(rawText);
  const low = text.toLowerCase();

  if (ASK_PRODUCT_RE.test(low)) {
    await postTextReply(displayId,
      'Claro! Me diz qual produto você procura (marca, modelo ou tipo) que eu acho as melhores ofertas.');
    return true;
  }

  const pick = low.match(PICK_RE);
  if (pick) {
    const num = Number(pick[1] || pick[2]);
    const bare = !pick[1]; // formato "2) ..."/"2" — exige conferir o titulo
    const tail = bare ? low.slice(pick[0].length).trim() : '';
    // "2) alguma coisa" solto (sem lista anterior) e texto normal,
    // nao escolha de oferta — so "oferta/item/produto N" forca busca.
    let items = recallOffers(displayId);
    if (bare && !items) return false;
    if (!items) {
      try {
        const r = await fetch(`${SITE_URL}/api/deals`, { signal: AbortSignal.timeout(15000) });
        items = r.ok ? ((await r.json()).products || []) : [];
      } catch { items = []; }
    }
    const item = items[num - 1];
    if (item) {
      // Pick "nu" ("2. ja paguei") so vale se o texto seguinte lembrar
      // o titulo do item — senao e frase normal com numero.
      if (bare && tail) {
        const ft = fold(item.title);
        const tt = fold(tail).slice(0, 14);
        const ok = tt.length >= 3 && (ft.startsWith(tt) || ft.includes(tt));
        if (!ok) return false;
      }
      await sendSingleOffer(displayId, wa, item);
      return true;
    }
    // Numero solto fora da faixa ("100", "7") nao e escolha de oferta.
    if (bare && (num < 1 || num > items.length)) return false;
    await postTextReply(displayId, 'Essa opção expirou. Me fala de novo o que você procura que eu busco!');
    return true;
  }

  if (DEALS_RE.test(low)) {
    await sendDeals(displayId, wa);
    return true;
  }

  if (GREETING_RE.test(low) || MENU_RE.test(low)) {
    await sendMainMenu(displayId, wa, userMsgCount <= 2);
    return true;
  }

  return false;
}

function faqReply(text) {
  const hit = FAQ.find(f => f.re.test(text));
  return hit ? hit.text : null;
}

// Distingue "busca de produto" de "pergunta" — so busca de produto
// ganha a resposta deterministica de nao-encontrado. Perguntas vai
// pra FAQ/LLM (que sabem responder sem catalogo).
const PRODUCT_HINT = /\b(t[eê]m|vende|venden|procuro|busco|buscando|quero|preciso|procurando|achou|algum|alguma|presente|oferta)\b/i;
const QUESTION_START = /^(como|qual|quais|onde|quando|por ?qu|quanto|cuanto|[eé]|est[aá]|d[úu]vida|ajuda|por que|cade|cad[êe]|voc[êe]s? (s[aã]o|[eé]s?|fazem|vendem)|vc (s[aã]o|[eé]|faz)|funciona)/i;
const META_TERMS = new Set(['site', 'url', 'link', 'pagina', 'endereco', 'contato', 'whatsapp', 'instagram', 'tiktok', 'email', 'horario', 'atendimento']);
function looksLikeProductQuery(text) {
  const t = normText(text);
  const kws = keywords(t).filter(k => !META_TERMS.has(k));
  if (!kws.length) return false;
  if (PRODUCT_HINT.test(t)) return true;
  if (QUESTION_START.test(t.toLowerCase())) return false;
  return true;
}

// Resposta honesta quando o catalogo nao tem o produto — nunca deixa
// a LLM inventar. Oferece busca alternativa e link direto.
function notFoundReply(query) {
  const q = String(query || '').slice(0, 60).trim();
  const link = `${SITE_URL}/?q=${encodeURIComponent(q)}`;
  return `Não encontrei "${q}" no catálogo agora 😕\n\nMas posso te ajudar de outros jeitos:\n1️⃣ Me diz a marca ou modelo que eu procuro de novo\n2️⃣ Busca direta no site: ${link}\n\nOu toca em "Ofertas do dia" pra ver os campeões de desconto!`;
}

async function handleIncoming(payload) {
  const conv = payload.conversation || {};
  const displayId = conv.id; // webhook_data usa display_id como id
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
  // Se a última mensagem já é do atendente/bot, não duplica resposta
  const last = chat[chat.length - 1];
  if (last.role === 'assistant') { log(`conv ${displayId}: última msg já é resposta, skip`); return; }

  const channel = await channelOf(displayId, conv);
  const wa = isWhatsApp(channel);
  const userMsgCount = chat.filter(m => m.role === 'user').length;

  // Escalação humana: pedido explícito, reclamação ou assunto sensível —
  // o bot se despede e a conversa vai pro time "Atendimento Humano".
  if (HUMAN_INTENT.test(last.content || '')) {
    log(`conv ${displayId}: intenção humana detectada -> escala`);
    const humanReply = formatFor(channel, HUMAN_REPLY);
    await postReplyWithImages(displayId, humanReply, []).catch(async () => {
      await fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
        body: JSON.stringify({ content: humanReply }),
      });
    });
    await assignToHuman(displayId);
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'open' }),
    }).catch(() => {});
    return;
  }

  // Acende o "digitando..." no widget enquanto processa (busca no
  // catálogo + LLM + cards) — o cliente vê que o bot está trabalhando.
  await setTyping(displayId, true);
  try {
    // Intents deterministicos (menu, ofertas do dia, "oferta N",
    // "buscar produto") — resposta instantanea, sem LLM.
    if (await deterministicReply(displayId, wa, last.content, userMsgCount)) {
      await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_status`, {
        method: 'POST',
        body: JSON.stringify({ status: 'open' }),
      }).catch(() => {});
      log(`conv ${displayId}: intent deterministico (${channel || 'sem canal'})`);
      return;
    }

    const found = await catalogContext(last.content);
    // Com produtos no catalogo: resposta deterministica (RAG estrito —
    // nunca deixa a LLM inventar preco/produto). Sem match forte mas
    // com relacionados: sugere-os como tal. FAQ cobre duvidas comuns.
    // Sem nada: LLM responde.
    const noCatalog = !found.items.length && !found.related.length;
    const faq = noCatalog ? faqReply(last.content) : null;
    const rawReply = found.items.length
      ? productReply(last.content.slice(0, 60), found.items)
      : found.related.length
        ? relatedReply(last.content.slice(0, 60), found.related.slice(0, 3))
        : faq
          || (looksLikeProductQuery(last.content)
            ? notFoundReply(last.content)
            : await askLLM(chat, found.context, wa));
    // Rede de seguranca: NUNCA deixa travessao vazar pro cliente —
    // a LLM as vezes ignora o prompt e titulos de produto tambem
    // podem trazer o caractere. No WhatsApp converte md p/ formato nativo.
    const reply = rawReply
      ? formatFor(channel, String(rawReply).replace(/\s*—\s*/g, ', ').replace(/—/g, '-').trim())
      : rawReply;
    if (!reply) { log(`conv ${displayId}: LLM retornou vazio`); return; }

    // Anexa 1 imagem POR produto (card do site; se falhar, a foto
    // original) — toda oferta mostrada chega com imagem.
    const cardItems = found.items.length ? found.items : found.related.slice(0, 3);
    let images = [];
    if (cardItems.length) {
      const perItem = await Promise.all(
        cardItems.slice(0, 3).map(async p => {
          const card = await fetchCardImage(p.id);
          if (card) return card;
          return p.imageUrl ? await fetchProductImage(p.imageUrl) : null;
        })
      );
      images = perItem.filter(Boolean);
    }
    if (images.length) log(`conv ${displayId}: ${images.length} anexo(s) de produto`);

    // Posta a resposta e CONFERE se virou mensagem de verdade — houve um
    // caso (conv 96) em que o POST retornou 200 mas a mensagem nao foi
    // gravada. Se nao aparecer em ~3s, tenta mais uma vez.
    const postReply = (useImg) =>
      useImg && images.length
        ? postReplyWithImages(displayId, reply, images)
        : fetch(`${CW_BASE}/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', api_access_token: BOT_TOKEN },
            body: JSON.stringify({ content: reply }),
            signal: AbortSignal.timeout(30000),
          });

    let posted = false;
    for (let attempt = 0; attempt < 2 && !posted; attempt++) {
      const res = await postReply(attempt === 0);
      if (!res.ok) {
        log(`conv ${displayId}: POST reply ${res.status} (tentativa ${attempt + 1})`);
        continue;
      }
      await new Promise(r => setTimeout(r, 3000));
      const msgs = await getMessages(displayId).catch(() => []);
      posted = (msgs || []).some(m =>
        (m.message_type === 1 || m.message_type === 'outgoing') &&
        String(m.content || '') === reply
      );
      if (!posted) log(`conv ${displayId}: reply nao gravado (tentativa ${attempt + 1})`);
    }
    if (!posted) { log(`conv ${displayId}: FALHOU gravar resposta`); return; }

    // Seletor interativo de ofertas (so WhatsApp): guarda os itens p/
    // o intent "oferta N" e manda botoes/lista de toque.
    const pickerItems = found.items.length ? found.items : found.related.slice(0, 3);
    if (wa && pickerItems.length) {
      rememberOffers(displayId, pickerItems);
      await sendOfferPicker(displayId, pickerItems).catch(() => {});
    } else if (wa && noCatalog) {
      // Nao achou nada (ou foi FAQ): fecha com o menu de opcoes.
      await sendMainMenu(displayId, true, false).catch(() => {});
    }

    // Conversa nova do widget nasce "pending" e fica invisivel no filtro
    // "Open" padrao do inbox — abre depois que o bot responde.
    await cwFetch(`/api/v1/accounts/${ACCOUNT_ID}/conversations/${displayId}/toggle_status`, {
      method: 'POST',
      body: JSON.stringify({ status: 'open' }),
    }).catch(() => {});
    log(`conv ${displayId}: respondeu (${reply.length} chars)`);
  } finally {
    await setTyping(displayId, false);
  }
}

// Conecta o Agent Bot a TODAS as inboxes da conta (widget, whatsapp,
// telegram, instagram...) — roda no boot e a cada 10min, assim canais
// novos passam a ser atendidos pelo bot automaticamente.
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
      if (!isIncoming || payload.private) return; // só msgs recebidas de clientes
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
