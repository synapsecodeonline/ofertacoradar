"use client";

import { useEffect } from "react";

// Injeta um produto em destaque como custom attributes do contato no
// Chatwoot. A campanha "oferta do momento" (trigger time_on_page ~8s)
// renderiza esses campos via Liquid na mensagem automatica.
// Re-sorteia a cada 10min para a proxima conversa pegar oferta nova.

declare global {
  interface Window {
    $chatwoot?: {
      setCustomAttributes: (attrs: Record<string, unknown>) => void;
    };
  }
}

const ROTATE_MS = 10 * 60 * 1000;

function brl(v: unknown): string | null {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

async function pushProduct() {
  const cw = window.$chatwoot;
  if (!cw?.setCustomAttributes) return;
  try {
    const res = await fetch("/api/destaque", { cache: "no-store" });
    const { product } = (await res.json()) as {
      product: {
        id: number;
        title: string;
        price: unknown;
        oldPrice: unknown;
        discountPct: number | null;
        merchant: string | null;
      } | null;
    };
    if (!product) return;
    cw.setCustomAttributes({
      produto_titulo: product.title.slice(0, 200),
      produto_preco: brl(product.price),
      produto_de: brl(product.oldPrice),
      produto_desconto: product.discountPct ?? "",
      produto_loja: product.merchant ?? "",
      // Passa pelo /ir/ para registrar clique e comissionar.
      produto_url: `${window.location.origin}/ir/${product.id}`,
    });
  } catch {
    // silencioso — o chat nao pode quebrar por causa da oferta
  }
}

export default function ChatwootProductSync() {
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    const start = () => {
      if (stopped) return;
      void pushProduct();
      timer = setInterval(() => void pushProduct(), ROTATE_MS);
    };

    // Espera o SDK subir (chatwoot:ready) ou o objeto existir (fallback
    // caso o evento ja tenha disparado antes do listener registrar).
    if (window.$chatwoot) {
      start();
    } else {
      window.addEventListener("chatwoot:ready", start, { once: true });
      const poll = setInterval(() => {
        if (window.$chatwoot) {
          clearInterval(poll);
          start();
        }
      }, 2000);
      const stopPoll = setTimeout(() => clearInterval(poll), 30_000);
      return () => {
        stopped = true;
        window.removeEventListener("chatwoot:ready", start);
        clearInterval(poll);
        clearTimeout(stopPoll);
        if (timer) clearInterval(timer);
      };
    }

    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
    };
  }, []);

  return null;
}
