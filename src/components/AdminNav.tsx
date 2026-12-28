"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// Navegacao principal do admin — pills compactas que quebram linha
// no mobile (flex-wrap) em vez de estourar pra direita.
// Itens de pagina tem estado ativo; downloads (assantes/exportar)
// e o link pro site ficam no fim, visualmente neutros.
const ITEMS = [
  { href: "/admin", label: "Painel", end: true },
  { href: "/admin/servicos", label: "Status" },
  { href: "/admin/kit", label: "Kit IG" },
  { href: "/admin/instagram", label: "Métricas IG" },
  { href: "/admin/tt", label: "TikTok" },
];

const DOWNLOADS = [
  { href: "/api/admin/subscribers", label: "Assinantes" },
  { href: "/api/admin/export", label: "Exportar CSV" },
];

export default function AdminNav() {
  const pathname = usePathname();
  const isActive = (href: string, end?: boolean) =>
    end ? pathname === href : pathname.startsWith(href);

  const cls = (active: boolean) =>
    `rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
      active
        ? "bg-emerald-600 text-white shadow-sm"
        : "border border-zinc-200 bg-white text-zinc-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
    }`;

  return (
    <nav className="flex flex-wrap items-center gap-1.5">
      {ITEMS.map((it) => (
        <Link key={it.href} href={it.href} className={cls(isActive(it.href, it.end))}>
          {it.label}
        </Link>
      ))}
      <span className="mx-1 hidden h-4 w-px bg-zinc-200 dark:bg-zinc-700 sm:inline-block" />
      {DOWNLOADS.map((it) => (
        <a
          key={it.href}
          href={it.href}
          className="rounded-full px-3 py-1.5 text-xs font-bold text-zinc-400 transition-colors hover:text-emerald-600 dark:text-zinc-500"
        >
          {it.label} ↓
        </a>
      ))}
      <Link
        href="/"
        className="rounded-full px-3 py-1.5 text-xs font-bold text-zinc-400 transition-colors hover:text-emerald-600 dark:text-zinc-500"
      >
        ← Site
      </Link>
    </nav>
  );
}
