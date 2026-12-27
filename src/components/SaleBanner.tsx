"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

// Pos-Natal: a janela assume o pos-evento ate o Ano Novo (01/jan/2027)
// com countdown pro Reveillon. Fora da janela ele nao aparece.
const SALE_START = new Date("2026-12-26T00:00:00-03:00").getTime();
const SALE_END = new Date("2027-01-02T00:00:00-03:00").getTime();
const REVEILLON = new Date("2027-01-01T00:00:00-03:00").getTime();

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

export default function SaleBanner() {
  const cd = useCountdown(REVEILLON);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // SSR/hidratacao: esconde ate montar e so dentro da janela pos-Natal
  if (!mounted || !cd) return null;
  const now = Date.now();
  if (now < SALE_START || now >= SALE_END) return null;

  const cells = [
    { v: String(cd.d).padStart(2, "0"), l: "dias" },
    { v: String(cd.h).padStart(2, "0"), l: "horas" },
    { v: String(cd.m).padStart(2, "0"), l: "min" },
    { v: String(cd.s).padStart(2, "0"), l: "seg" },
  ];

  return (
    <Link
      href="/ofertas"
      className="group relative mb-6 block overflow-hidden rounded-3xl bg-zinc-950 px-5 py-6 text-center shadow-2xl shadow-black/40 sm:mb-8 sm:px-8 sm:py-8"
    >
      {/* brilhos de fundo — dourado/rosa de fogos + violeta da festa */}
      <div
        aria-hidden
        className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 rounded-full bg-amber-400/20 blur-3xl transition-transform duration-700 group-hover:scale-125"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-20 -right-10 h-64 w-64 rounded-full bg-fuchsia-500/20 blur-3xl transition-transform duration-700 group-hover:scale-125"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-300/60 to-transparent"
      />

      <div className="relative">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.35em] text-amber-300 sm:text-xs">
          Pós-Natal — a festa das ofertas continua
        </p>
        <h2 className="mt-1 bg-gradient-to-r from-amber-200 via-orange-300 to-rose-300 bg-clip-text text-4xl font-black tracking-tight text-transparent sm:text-6xl">
          REVEILLON DE OFERTAS
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm font-medium text-zinc-300 sm:text-base">
          O Natal passou, mas a gente não para de garimpar — ofertas boas
          todo dia, agora com prazo pra garantir antes do Ano Novo.
        </p>

        <div className="mx-auto mt-5 flex max-w-lg items-stretch justify-center gap-2 sm:gap-3">
          {cells.map((c) => (
            <div
              key={c.l}
              className="min-w-[3.2rem] flex-1 rounded-2xl border border-white/10 bg-white/5 px-2 py-2.5 backdrop-blur-sm sm:min-w-[4.5rem] sm:px-3 sm:py-3"
            >
              <div className="font-mono text-xl font-black tabular-nums text-amber-300 sm:text-3xl">
                {c.v}
              </div>
              <div className="mt-0.5 text-[9px] font-bold uppercase tracking-widest text-zinc-400 sm:text-[10px]">
                {c.l}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.25em] text-zinc-500">
          para o Réveillon 🥂
        </p>

        <span className="mt-4 inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-extrabold text-zinc-950 shadow-lg shadow-amber-400/30 transition-transform group-hover:scale-105">
          Ver ofertas da semana
          <span aria-hidden>→</span>
        </span>
      </div>
    </Link>
  );
}
