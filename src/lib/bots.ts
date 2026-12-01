// Detecta user-agents de bots/crawlers que nao sao visitantes reais.
// Pageviews e cliques deles nao devem entrar nas estatisticas do admin.
const BOT_UA =
  /headless|bot\b|crawler|spider|slurp|facebookexternalhit|discordbot|skypeuripreview|linkedinbot|pinterest|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|amazonbot|google-inspectiontool|googleother|lighthouse|pagespeed|pingdom|uptimerobot|statuscake|curl\/|wget\/|python-requests|httpclient|go-http-client|java\//i;

// Apps de mensagem: o preview de link usa UA puro ("WhatsApp/2.x",
// "TelegramBot (like TwitterBot)") sem engine de browser — esse e bot.
// Ja o navegador INTERNO do app envia UA completo de browser com o
// nome do app no fim ("... Mobile Safari/537.36 WhatsApp/2.x") —
// esse e visitante real e nao pode ser filtrado (foi o que escondeu
// cliques reais vindos de links compartilhados no WhatsApp).
const MESSAGING_APP = /whatsapp|telegrambot/i;
const BROWSER_ENGINE = /mozilla|applewebkit|chrome|safari|gecko|edg|opr\//i;

// UA sintetico de scraper observado em producao (dez/2026):
// "Linux; Android 10; K) AppleWebKit... Chrome/158 Mobile" — "K" nao
// e um device Android real; bots de scraping giram UAs genericos de
// browser que passam pelo BOT_UA. Cliques dele vinham em rajadas de
// dezenas de produtos na mesma sessao.
const FAKE_ANDROID_UA = /android 10; k\)/i;

export function isBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  if (BOT_UA.test(userAgent)) return true;
  if (FAKE_ANDROID_UA.test(userAgent)) return true;
  if (MESSAGING_APP.test(userAgent) && !BROWSER_ENGINE.test(userAgent))
    return true;
  return false;
}
