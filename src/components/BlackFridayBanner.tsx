"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

// Black Friday 2026: sexta depois do Thanksgiving (26/nov) = 27/nov.
// O banner some depois de 30/nov — fora da janela ele nao faz sentido.
const BF_START = new Date("2026-11-27T00:00:00-03:00").getTime();
const BF_END = new Date("2026-12-01T00:00:00-03:00").getTime();

function useCountdown(target: number) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (now == null) return null;
  const diff = Math.max(0, target - now);
  return {
    d: Math.floor(diff / 86_400_000),
    h: Math.floor(diff / 3_600_000) % 24,
    m: Math.floor(diff / 60_000) % 60,
    s: Math.floor(diff / 1000) % 60,
  };
}

export default function BlackFridayBanner() {
  const cd = useCountdown(BF_START);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // SSR/hidratacao: esconde ate montar e so dentro da janela do BF
  if (!mounted || !cd) return null;
  const now = Date.now();
  if (now >= BF_END) return null;
  const live = now >= BF_START;

  const cells = live
    ? [
        { v: "AO VIVO", l: "Black Friday" },
        { v: "até", l: "descontos de" },
        { v: "80%", l: "em ofertas" },
      ]
    : [
        { v: String(cd.d).padStart(2, "0"), l: "dias" },
        { v: String(cd.h).padStart(2, "0"), l: "horas" },
        { v: String(cd.m).padStart(2, "0"), l: "min" },
        { v: String(cd.s).padStart(2, "0"), l: "seg" },
      ];

  return (
    <Link
      href="/?ordem=desconto"
      className="group relative mb-6 block overflow-hidden rounded-3xl bg-zinc-950 px-5 py-6 text-center shadow-2xl shadow-black/40 sm:mb-8 sm:px-8 sm:py-8"
    >
      {/* brilhos de fundo — amarelo BF + verde da marca */}
      <div
        aria-hidden
        className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 rounded-full bg-yellow-400/20 blur-3xl transition-transform duration-700 group-hover:scale-125"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-20 -right-10 h-64 w-64 rounded-full bg-emerald-500/20 blur-3xl transition-transform duration-700 group-hover:scale-125"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-yellow-300/60 to-transparent"
      />

      <div className="relative">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.35em] text-yellow-300 sm:text-xs">
          {live ? "⚡ Black Friday começou" : "A contagem regressiva começou"}
        </p>
        <h2 className="mt-1 bg-gradient-to-r from-yellow-200 via-yellow-400 to-amber-300 bg-clip-text text-4xl font-black tracking-tight text-transparent sm:text-6xl">
          BLACK FRIDAY
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm font-medium text-zinc-300 sm:text-base">
          As maiores ofertas do ano estão sendo garimpadas todo dia —
          confira antes que acabe.
        </p>

        <div className="mx-auto mt-5 flex max-w-lg items-stretch justify-center gap-2 sm:gap-3">
          {cells.map((c) => (
            <div
              key={c.l}
              className="min-w-[3.2rem] flex-1 rounded-2xl border border-white/10 bg-white/5 px-2 py-2.5 backdrop-blur-sm sm:min-w-[4.5rem] sm:px-3 sm:py-3"
            >
              <div className="font-mono text-xl font-black tabular-nums text-yellow-300 sm:text-3xl">
                {c.v}
              </div>
              <div className="mt-0.5 text-[9px] font-bold uppercase tracking-widest text-zinc-400 sm:text-[10px]">
                {c.l}
              </div>
            </div>
          ))}
        </div>

        <span className="mt-5 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-6 py-2.5 text-sm font-extrabold text-zinc-950 shadow-lg shadow-emerald-500/30 transition-transform group-hover:scale-105">
          Ver ofertas da Black Friday
          <span aria-hidden>→</span>
        </span>
      </div>
    </Link>
  );
}
