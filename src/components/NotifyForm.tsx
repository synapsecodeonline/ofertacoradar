"use client";

import { useState } from "react";

// "199,90" | "199.90" | "1.299" | "1299" -> numero. Heuristica pt-BR:
// virgula e decimal; ponto sozinho so e milhar quando tem exatamente
// 3 digitos depois ("1.299" -> 1299, mas "199.90" -> 199.90).
function parseTarget(raw: string): number | null {
  let s = raw.trim().replace(/[^\d.,]/g, "");
  if (!s) return null;
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 10_000_000 ? n : null;
}

export default function NotifyForm({
  productId,
  currentPrice,
}: {
  productId: number;
  currentPrice?: number | null;
}) {
  const [email, setEmail] = useState("");
  const [target, setTarget] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "ok" | "err">(
    "idle",
  );
  const [msg, setMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (state === "loading") return;
    const targetPrice = target.trim() ? parseTarget(target) : null;
    if (target.trim() && targetPrice == null) {
      setState("err");
      setMsg("Preço-alvo inválido — use algo como 199,90.");
      return;
    }
    setState("loading");
    setMsg("");
    try {
      const res = await fetch("/api/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, productId, targetPrice }),
      });
      const data = await res.json();
      if (data.ok) {
        setState("ok");
        setMsg(
          data.alreadyAtPrice
            ? "Esse produto já está nesse preço — aproveite agora!"
            : targetPrice != null
              ? "Pronto! Avisamos quando chegar no seu preço."
              : "Pronto! Avisamos você se o preço baixar.",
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
        className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
      >
        {msg}
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <p className="text-sm font-bold text-zinc-700 dark:text-zinc-200">
        🔔 Avise-me se o preço baixar
      </p>
      <div className="flex gap-2">
        <label htmlFor="notify-email" className="sr-only">
          Seu e-mail
        </label>
        <input
          id="notify-email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="seu@email.com"
          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-zinc-700 dark:bg-zinc-900"
        />
        <button
          type="submit"
          disabled={state === "loading"}
          className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
        >
          {state === "loading" ? "..." : "Avisar"}
        </button>
      </div>
      <label className="block text-xs font-semibold text-zinc-500 dark:text-zinc-400">
        Ou defina um preço-alvo (opcional)
        <input
          type="text"
          inputMode="decimal"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={
            currentPrice != null
              ? `ex: ${currentPrice.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
              : "ex: 199,90"
          }
          className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-zinc-700 dark:bg-zinc-900"
        />
      </label>
      {state === "err" && (
        <p role="alert" className="text-xs font-semibold text-red-600">
          {msg}
        </p>
      )}
    </form>
  );
}
