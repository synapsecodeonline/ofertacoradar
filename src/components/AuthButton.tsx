"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function AuthButton() {
  const router = useRouter();
  const [admin, setAdmin] = useState(false);

  useEffect(() => {
    fetch("/api/admin/session", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { admin?: boolean }) => setAdmin(!!j.admin))
      .catch(() => {});
  }, []);

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" });
    setAdmin(false);
    router.refresh();
  }

  // Visitante nao ve botao de login — so admin logado ve Painel/Sair.
  if (!admin) return null;

  return (
    <span className="flex items-center gap-1.5">
      <Link
        href="/admin"
        className="inline-flex h-8 items-center rounded-full border border-zinc-200 px-3 text-xs font-bold text-zinc-600 transition-colors hover:border-emerald-400 hover:text-emerald-600 dark:border-zinc-700 dark:text-zinc-300"
      >
        Painel
      </Link>
      <button
        type="button"
        onClick={logout}
        className="inline-flex h-8 items-center rounded-full bg-emerald-100 px-3 text-xs font-bold text-emerald-800 transition-colors hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-200"
      >
        Sair
      </button>
    </span>
  );
}
