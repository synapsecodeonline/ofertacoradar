"use client";

import { useEffect, useState } from "react";
import { getAlert, getLastEmail, saveAlert, saveLastEmail } from "@/lib/alerts-client";

// Captura de "avise-me" para termo de busca sem resultado.
// - termo novo: campo de email -> POST /api/notify (grava SearchAlert
//   e dispara o scrape on-demand) + salva no localStorage
// - termo ja cadastrado neste navegador: so mostra status, nao pede
//   email de novo
// NAO usa <form>: no autocomplete ele fica DENTRO do form da busca —
// form aninhado e invalido e o submit cairia na busca.
// Usado no autocomplete (SearchBar) e no estado vazio da home.
export default function AlertSignup({
  query,
  autoFocus = false,
}: {
  query: string;
  autoFocus?: boolean;
}) {
  const [email, setEmail] = useState("");
  const [saved, setSaved] = useState(() => getAlert(query) != null);
  const [lastEmail] = useState(() => getLastEmail());
  const [useSaved, setUseSaved] = useState(() => getLastEmail() != null);
  const [state, setState] = useState<"idle" | "loading" | "ok" | "err">(
    "idle",
  );
  const [msg, setMsg] = useState("");

  // termo mudou (outro dropdown/outro estado vazio): reseta o form
  // mas mantem o "ja cadastrado" se existir para o novo termo
  useEffect(() => {
    setSaved(getAlert(query) != null);
    setState("idle");
    setMsg("");
    setEmail("");
  }, [query]);

  const effectiveEmail = () =>
    useSaved && lastEmail ? lastEmail : email.trim().toLowerCase();

  async function submit() {
    if (state === "loading") return;
    if (!effectiveEmail()) {
      setState("err");
      setMsg("Digite um e-mail válido.");
      return;
    }
    setState("loading");
    setMsg("");
    try {
      const res = await fetch("/api/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: effectiveEmail(), query }),
      });
      const data = await res.json();
      if (data.ok) {
        const em = effectiveEmail();
        saveAlert(query, em);
        saveLastEmail(em);
        setSaved(true);
        setState("ok");
        setMsg(
          "Feito! Estamos garimpando as lojas — te avisamos por e-mail assim que aparecer uma oferta.",
        );
      } else {
        setState("err");
        setMsg(data.error ?? "Não foi possível salvar agora.");
      }
    } catch {
      setState("err");
      setMsg("Erro de conexão. Tente de novo.");
    }
  }

  if (state === "ok") {
    return (
      <p
        role="status"
        className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
      >
        {msg}
      </p>
    );
  }

  if (saved) {
    return (
      <p
        role="status"
        className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
      >
        “{query}” já está na nossa fila de cadastro — te avisamos por
        e-mail assim que aparecer.
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-bold text-zinc-700 dark:text-zinc-200">
        Não achamos “{query}” — quer que a gente procure nas lojas?
      </p>
      {useSaved && lastEmail ? (
        <div className="space-y-1.5">
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Vamos garimpar e avisar{" "}
            <span className="font-semibold text-zinc-700 dark:text-zinc-200">
              {lastEmail}
            </span>
            .
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={state === "loading"}
              className="flex-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
            >
              {state === "loading" ? "..." : "Cadastrar"}
            </button>
            <button
              type="button"
              onClick={() => setUseSaved(false)}
              className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-500 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              Outro e-mail
            </button>
          </div>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <label htmlFor="alert-signup-email" className="sr-only">
            Seu e-mail
          </label>
          <input
            id="alert-signup-email"
            type="email"
            required
            autoFocus={autoFocus}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void submit();
              }
            }}
            placeholder="seu@email.com"
            className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={state === "loading"}
            className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
          >
            {state === "loading" ? "..." : "Cadastrar"}
          </button>
        </div>
      )}
      {state === "err" && (
        <p role="alert" className="text-[11px] font-semibold text-red-600">
          {msg}
        </p>
      )}
    </div>
  );
}
