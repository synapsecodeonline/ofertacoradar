"use client";

import { useEffect, useState } from "react";

// Aviso de banco fora do ar — so aparece para admin logado.
// Verifica a cada 60s via /api/health.
export default function DbStatusBanner() {
  const [down, setDown] = useState(false);

  useEffect(() => {
    let mounted = true;
    let isAdmin = false;

    const check = async () => {
      try {
        if (!isAdmin) {
          const s = await fetch("/api/admin/session", { cache: "no-store" });
          const j = (await s.json().catch(() => ({}))) as { admin?: boolean };
          isAdmin = !!j.admin;
          if (!isAdmin) {
            if (mounted) setDown(false);
            return;
          }
        }
        const res = await fetch("/api/health", { cache: "no-store" });
        const json = (await res.json().catch(() => ({ ok: false }))) as {
          ok?: boolean;
        };
        if (mounted) setDown(!(res.ok && json.ok === true));
      } catch {
        if (mounted) setDown(true);
      }
    };

    check();
    const t = setInterval(check, 60_000);
    return () => {
      mounted = false;
      clearInterval(t);
    };
  }, []);

  if (!down) return null;

  return (
    <div className="border-b border-amber-300 bg-amber-100 px-4 py-2 text-center text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
      Banco de dados indisponível no momento — ofertas e páginas podem não
      carregar. O sistema continua tentando reconectar.
    </div>
  );
}
