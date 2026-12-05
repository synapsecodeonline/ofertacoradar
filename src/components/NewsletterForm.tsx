"use client";

import { useState } from "react";

// Captura geral de e-mail ("receba ofertas por email"). POST /api/notify
// sem productId/query grava na tabela Subscriber — o digest semanal
// (scripts/weekly-digest.ts) envia as ofertas da semana pra essa lista.
export default function NewsletterForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "ok" | "err">(
    "idle",
  );
  const [msg, setMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (state === "loading") return;
    setState("loading");
    setMsg("");
    try {
      const res = await fetch("/api/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (data.ok) {
        setState("ok");
        setMsg("Pronto! Você vai receber nossas ofertas por e-mail.");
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
        className="text-xs font-semibold text-emerald-600 dark:text-emerald-400"
      >
        {msg}
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="flex w-full max-w-xs flex-col gap-2">
      <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">
        Receba ofertas por e-mail
      </p>
      <div className="flex gap-2">
        <label htmlFor="newsletter-email" className="sr-only">
          Seu e-mail
        </label>
        <input
          id="newsletter-email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="seu@email.com"
          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-zinc-700 dark:bg-zinc-900"
        />
        <button
          type="submit"
          disabled={state === "loading"}
          className="shrink-0 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
        >
          {state === "loading" ? "..." : "Quero"}
        </button>
      </div>
      {state === "err" && (
        <p role="alert" className="text-[11px] font-semibold text-red-600">
          {msg}
        </p>
      )}
    </form>
  );
}
