"use client";

import { Suspense, useEffect, useRef, useState } from "react";

// Barra de progresso no TOPO (estilo YouTube): aparece em qualquer
// navegacao interna (clique, form GET, voltar/avancar, router.push)
// e some quando a pagina nova ASSENTA — DOM sem mutacoes ha ~500ms
// sustentado por ~800ms + rede same-origin zerada. NAO espera
// imagens/fontes: a barra e so feedback, nunca bloqueia a tela —
// scroll e cliques seguem livres o ciclo inteiro.
// A prova de "carregou" e o DOM (o router nao passa por window.fetch
// de forma observavel): enquanto o stream RSC entrega, o DOM muda.
// Deteccao identica a do antigo NavProgress: listeners de
// click/submit/popstate/pushState/replaceState + watcher de URL.
// F5/primeira visita e coberta pela barra de boot inline no layout.
function TopBar() {
  const [pct, setPct] = useState(0); // 0..1
  const [visible, setVisible] = useState(false);
  const [session, setSession] = useState(0); // reinicia settle/watchdog por nav
  const pendingNav = useRef(false);
  const navTarget = useRef<string | null>(null);
  const startedAt = useRef(0);
  const pendingNet = useRef(0);
  const pctRef = useRef(0);
  const finishing = useRef(false);

  const setProgress = (v: number) => {
    pctRef.current = v;
    setPct(v);
  };

  // Loop de animacao: enquanto carrega, avanca em direcao a 90%
  // (deceleracao — comeca rapido, vai desacelerando). No finish,
  // dispara pra 100% e some.
  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    const tick = () => {
      if (finishing.current) {
        const next = pctRef.current + (1 - pctRef.current) * 0.18;
        setProgress(next >= 0.995 ? 1 : next);
        if (pctRef.current >= 0.995) {
          // completa -> fade out -> desmonta
          setTimeout(() => setVisible(false), 220);
          return;
        }
      } else {
        // trickle: avanca ~4% do que falta por frame (~60fps)
        setProgress(pctRef.current + (0.9 - pctRef.current) * 0.035);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  const begin = (target?: string) => {
    finishing.current = false;
    startedAt.current = Date.now();
    pendingNav.current = true;
    navTarget.current = target ?? null;
    setProgress(0.08);
    setVisible(true);
    setSession((s) => s + 1);
  };

  const finish = () => {
    if (!visible || finishing.current) return;
    finishing.current = true;
    pendingNav.current = false;
    navTarget.current = null;
  };

  const hide = () => {
    finishing.current = false;
    pendingNav.current = false;
    navTarget.current = null;
    setVisible(false);
    setProgress(0);
  };

  // Contador de rede same-origin COMPLETA: fetch() resolve nos
  // headers, mas o body pode demorar — clonamos e drenamos. XHR
  // idem. Cross-origin nao segura a barra.
  useEffect(() => {
    const isSame = (u: string) =>
      !u || u.startsWith("/") || u.startsWith(window.location.origin);

    const origFetch = window.fetch;
    window.fetch = (...args: Parameters<typeof fetch>) => {
      const input = args[0];
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (!isSame(url)) return origFetch(...args);
      pendingNet.current++;
      const release = () => pendingNet.current--;
      return origFetch(...args).then(
        (res) => {
          try {
            const body = res.clone().body;
            if (!body) {
              release();
              return res;
            }
            const reader = body.getReader();
            (async () => {
              try {
                while (!(await reader.read()).done) {
                  /* drena ate o fim do stream */
                }
              } catch {
                /* abortado */
              } finally {
                try {
                  reader.releaseLock();
                } catch {
                  /* noop */
                }
                release();
              }
            })();
          } catch {
            release();
          }
          return res;
        },
        (err) => {
          release();
          throw err;
        },
      );
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const pendingXhr = new WeakSet<XMLHttpRequest>();
    XMLHttpRequest.prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      (this as any).__navUrl = String(url);
      return (origOpen as any).apply(this, [method, url, ...rest]);
    };
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...a: unknown[]) {
      const u = String((this as any).__navUrl || "");
      if (isSame(u)) {
        pendingXhr.add(this);
        pendingNet.current++;
        const done = () => {
          if (pendingXhr.delete(this)) pendingNet.current--;
        };
        this.addEventListener("loadend", done, { once: true });
        this.addEventListener("error", done, { once: true });
        this.addEventListener("abort", done, { once: true });
      }
      return (origSend as any).apply(this, a);
    };

    return () => {
      window.fetch = origFetch;
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.send = origSend;
    };
  }, []);

  useEffect(() => {
    // SEM begin() na montagem: F5/primeira visita e coberta pela
    // barra de boot inline do layout (some no window.load).

    const maybeStart = (e: Event) => {
      const me = e as MouseEvent;
      if (me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;

      let url: URL | null = null;
      if (e.type === "click") {
        const a = (e.target as HTMLElement | null)?.closest?.("a");
        if (!a || a.target === "_blank") return;
        const href = a.getAttribute("href");
        if (!href || href.startsWith("#")) return;
        try {
          url = new URL(href, window.location.href);
        } catch {
          return;
        }
      } else {
        const f = e.target;
        if (!(f instanceof HTMLFormElement)) return;
        if ((f.method || "get").toLowerCase() !== "get") return;
        try {
          url = new URL(
            f.getAttribute("action") || window.location.href,
            window.location.href,
          );
          const fd = new FormData(f);
          for (const [k, v] of fd.entries()) {
            if (typeof v === "string" && v) url.searchParams.set(k, v);
          }
          url.searchParams.delete("pagina");
        } catch {
          return;
        }
      }
      if (!url || url.origin !== window.location.origin) return;
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      )
        return;
      begin(url.pathname + url.search);
    };
    document.addEventListener("click", maybeStart);
    document.addEventListener("submit", maybeStart);

    const onPop = () =>
      begin(window.location.pathname + window.location.search);
    window.addEventListener("popstate", onPop);

    const wrap = (fn: History["pushState"]) =>
      function (this: History, ...a: Parameters<History["pushState"]>) {
        try {
          const u = new URL(String(a[2] ?? ""), window.location.href);
          if (
            u.pathname !== window.location.pathname ||
            u.search !== window.location.search
          ) {
            begin(u.pathname + u.search);
          }
        } catch {
          begin();
        }
        return fn.apply(this, a);
      };
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = wrap(origPush) as History["pushState"];
    history.replaceState = wrap(origReplace) as History["replaceState"];

    // Rede de seguranca: watcher de URL a cada 200ms pega qualquer
    // troca de tela que escape dos listeners (router.push interno,
    // location.assign, redirects).
    let lastUrl = window.location.pathname + window.location.search;
    const urlIv = setInterval(() => {
      const cur = window.location.pathname + window.location.search;
      if (cur === lastUrl) return;
      lastUrl = cur;
      if (!pendingNav.current) {
        begin(cur);
      } else if (navTarget.current && navTarget.current !== cur) {
        navTarget.current = cur;
      }
    }, 200);

    return () => {
      document.removeEventListener("click", maybeStart);
      document.removeEventListener("submit", maybeStart);
      window.removeEventListener("popstate", onPop);
      history.pushState = origPush;
      history.replaceState = origReplace;
      clearInterval(urlIv);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Assentamento da navegacao: DOM quieto ~500ms + rede zerada,
  // sustentado ~800ms. Sem espera de imagem — e so uma barra.
  useEffect(() => {
    if (!visible || finishing.current) return;

    let matched = false;
    let lastMut = Date.now();
    const obs = new MutationObserver(() => {
      lastMut = Date.now();
    });
    obs.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const t0 = Date.now();
    let readySince = 0;

    const iv = setInterval(() => {
      if (finishing.current) {
        clearInterval(iv);
        obs.disconnect();
        return;
      }
      const elapsed = Date.now() - t0;
      if (elapsed > 8_000) {
        clearInterval(iv);
        obs.disconnect();
        finish(); // failsafe: completa e some
        return;
      }
      const cur = window.location.pathname + window.location.search;
      if (!matched) {
        const waitMs = Date.now() - startedAt.current;
        if (
          navTarget.current === null ||
          navTarget.current === cur ||
          waitMs > 3000
        ) {
          matched = true;
          pendingNav.current = false;
          navTarget.current = null;
          lastMut = Date.now();
        } else {
          return;
        }
      }
      if (Date.now() - startedAt.current < 400) return;
      const domQuiet = Date.now() - lastMut > 500;
      const allReady = domQuiet && pendingNet.current === 0;
      if (!allReady) {
        readySince = 0;
        return;
      }
      if (!readySince) readySince = Date.now();
      if (Date.now() - readySince > 800) {
        clearInterval(iv);
        obs.disconnect();
        finish();
      }
    }, 300);

    return () => {
      clearInterval(iv);
      obs.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, session]);

  // trava de seguranca final
  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(hide, 12_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, session]);

  if (!visible) return null;
  return (
    <div
      role="progressbar"
      aria-label="Carregando página"
      className="pointer-events-none fixed inset-x-0 top-0 z-[210] h-[3px]"
    >
      {/* trilho */}
      <div className="absolute inset-0 bg-emerald-500/15" />
      {/* preenchimento com brilho */}
      <div
        className="absolute inset-y-0 left-0 bg-gradient-to-r from-emerald-500 via-emerald-400 to-teal-300 shadow-[0_0_10px_rgba(52,211,153,.8)] transition-[width] duration-150 ease-out"
        style={{ width: `${pct * 100}%` }}
      />
      {/* cabeça brilhante na ponta */}
      <div
        className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-emerald-300 shadow-[0_0_8px_rgba(110,231,183,1)] transition-[left] duration-150 ease-out"
        style={{ left: `calc(${pct * 100}% - 4px)` }}
      />
    </div>
  );
}

export default function TopProgress() {
  return (
    <Suspense fallback={null}>
      <TopBar />
    </Suspense>
  );
}
