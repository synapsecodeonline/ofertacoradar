"use client";

import { useState } from "react";

// Badge de cupom clicavel: copia o codigo pro clipboard e registra
// um evento "coupon_copy" — mede intencao de resgate sem exigir o
// clique no card (usuario que so copia o codigo nunca passa pelo /ir/).
export function CouponCopyButton({
  productId,
  code,
  className,
}: {
  productId: number;
  code: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function onClick(e: React.MouseEvent) {
    // dentro de um <Link>: impede a navegacao pro /ir/ — o objetivo
    // aqui e copiar o cupom, nao sair do site
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // clipboard API falhou (permissao/http) — fallback textarea
      const ta = document.createElement("textarea");
      ta.value = code;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    fetch("/api/coupon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: productId }),
      keepalive: true,
    }).catch(() => {});
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title="Clique para copiar o cupom"
      className={className}
    >
      {copied ? "copiado!" : code}
    </button>
  );
}
