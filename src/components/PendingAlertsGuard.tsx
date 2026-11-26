"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { listAlerts } from "@/lib/alerts-client";

// Aviso de saida enquanto houver buscas cadastradas esperando
// scrape (localStorage "alertas-busca", TTL 24h):
//  - fechar aba / refresh / sair p/ fora: beforeunload nativo
//  - navegacao interna (clique em link, submit GET): modal listando
//    TODOS os termos pendentes — "mostra as opcoes de cadastrar mais"
// O termo sai da lista quando o autocomplete acha produto no
// catalogo (removeAlert no SearchBar) ou expira em 24h.
export default function PendingAlertsGuard() {
  const router = useRouter();
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    const pending = () => listAlerts();

    // Fechamento de aba / refresh / navegacao externa — so o browser
    // consegue segurar, e a mensagem e generica por seguranca.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pending().length === 0) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    // Navegacao interna: intercepta clique em <a> same-origin e
    // submit de form GET. Se houver pendencias, abre o modal em vez
    // de navegar — o usuario escolhe sair ou ficar.
    const isInternalNav = (url: URL) =>
      url.origin === window.location.origin &&
      !url.pathname.startsWith("/ir/") &&
      !url.hash;

    const maybeHold = (url: URL) => {
      if (pending().length === 0) return false;
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      )
        return false;
      setTarget(url.pathname + url.search + url.hash);
      return true;
    };

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a");
      if (!a || a.target === "_blank") return;
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      try {
        const url = new URL(href, window.location.href);
        if (!isInternalNav(url)) return;
        if (maybeHold(url)) {
          e.preventDefault();
          e.stopPropagation();
        }
      } catch {
        /* href invalido */
      }
    };

    const onSubmit = (e: SubmitEvent) => {
      const f = e.target;
      if (!(f instanceof HTMLFormElement)) return;
      if ((f.method || "get").toLowerCase() !== "get") return;
      try {
        const url = new URL(
          f.getAttribute("action") || window.location.href,
          window.location.href,
        );
        const fd = new FormData(f);
        for (const [k, v] of fd.entries()) {
          if (typeof v === "string" && v) url.searchParams.set(k, v);
        }
        if (!isInternalNav(url)) return;
        if (maybeHold(url)) e.preventDefault();
      } catch {
        /* url invalida */
      }
    };

    // capture: roda antes do handler do Next Link / form
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);

  if (!target) return null;
  const pending = listAlerts();

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[300] flex items-center justify-center bg-zinc-950/60 p-4 backdrop-blur-sm"
      onClick={() => setTarget(null)}
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl dark:bg-zinc-900"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-base font-extrabold text-zinc-900 dark:text-white">
          Você tem {pending.length}{" "}
          {pending.length === 1 ? "busca" : "buscas"} em cadastro
        </h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Estamos garimpando as lojas e te avisamos por e-mail quando os
          produtos chegarem:
        </p>
        <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto">
          {pending.map((a) => (
            <li
              key={a.term}
              className="rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              “{a.term}”
            </li>
          ))}
        </ul>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => setTarget(null)}
            className="flex-1 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-emerald-700"
          >
            Continuar na fila
          </button>
          <button
            type="button"
            onClick={() => {
              const t = target;
              setTarget(null);
              router.push(t);
            }}
            className="flex-1 rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-bold text-zinc-600 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Sair mesmo assim
          </button>
        </div>
      </div>
    </div>
  );
}
