"use client";

import { useCallback, useEffect, useState } from "react";

interface Creator {
  nickname: string;
  username: string;
  maxVideoDurationSec: number;
  privacyOptions: string[];
  duetDisabled: boolean;
  stitchDisabled: boolean;
  commentDisabled: boolean;
}

interface Product {
  id: number;
  title: string;
  price: number | null;
  oldPrice: number | null;
  currency: string;
  merchant: string | null;
  couponCode: string | null;
  discountPct: number | null;
}

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Público — todo mundo",
  FOLLOWER_OF_CREATOR: "Seguidores",
  MUTUAL_FOLLOW_FRIENDS: "Amigos mútuos",
  SELF_ONLY: "Só eu (privado)",
};

function brl(v: number | null, cur = "BRL") {
  if (v == null) return "";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: cur }).format(v);
}

export default function TtPostClient() {
  const [state, setState] = useState<"loading" | "disconnected" | "ready" | "error">("loading");
  const [creator, setCreator] = useState<Creator | null>(null);
  const [error, setError] = useState("");

  const [product, setProduct] = useState<Product | null>(null);
  const [cardUrl, setCardUrl] = useState("");
  const [picking, setPicking] = useState(false);
  const [title, setTitle] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [commercial, setCommercial] = useState(false);
  const [brandSelf, setBrandSelf] = useState(false);
  const [brandContent, setBrandContent] = useState(false);
  const [consent, setConsent] = useState(false);
  const [draft, setDraft] = useState(false);

  const [posting, setPosting] = useState(false);
  const [postStatus, setPostStatus] = useState<Record<string, unknown> | null>(null);
  const [publishId, setPublishId] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/tt-post");
      const d = await r.json();
      if (!d.connected) {
        setState("disconnected");
        return;
      }
      if (!d.creator) {
        setState("error");
        setError(d.error ?? "falha ao ler conta TikTok");
        return;
      }
      setCreator(d.creator);
      setState("ready");
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const t = new URLSearchParams(window.location.search).get("tt");
    if (t === "ok") load();
  }, [load]);

  async function pickProduct() {
    setPicking(true);
    setError("");
    try {
      const r = await fetch("/api/tt-post?product=1");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "falha");
      setProduct(d.product);
      setCardUrl(`${d.cardUrl}&t=${Date.now()}`);
      const off = d.product.discountPct ? `🔥 ${d.product.discountPct}% OFF em ` : "";
      setTitle(`${off}${d.product.title} — link na bio`);
    } catch (e) {
      setError(String(e));
    } finally {
      setPicking(false);
    }
  }

  async function publish() {
    if (!product || !privacy || !consent) return;
    setPosting(true);
    setError("");
    setPostStatus(null);
    try {
      const r = await fetch("/api/tt-post", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: product.id,
          title,
          privacy_level: privacy,
          draft,
          consent: true,
          disable_comment: !allowComment,
          disable_duet: !allowDuet || !!creator?.duetDisabled,
          disable_stitch: !allowStitch || !!creator?.stitchDisabled,
          brand_content_toggle: commercial && brandContent,
          brand_organic_toggle: commercial && brandSelf,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "falha ao publicar");
      setPublishId(d.publish_id);
      // poll status
      for (let i = 0; i < 20; i++) {
        await new Promise((r2) => setTimeout(r2, 5000));
        const sr = await fetch(`/api/tt-post?publish_id=${encodeURIComponent(d.publish_id)}`);
        const sd = await sr.json();
        setPostStatus(sd.status ?? sd);
        const s = String((sd.status as Record<string, unknown>)?.status ?? "");
        if (s === "PUBLISH_COMPLETE" || s === "FAILED") break;
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setPosting(false);
    }
  }

  if (state === "loading") {
    return <p className="py-16 text-center text-zinc-500">Carregando…</p>;
  }

  if (state === "disconnected") {
    return (
      <div className="rounded-2xl border border-zinc-200 p-8 text-center dark:border-zinc-800">
        <p className="mb-4 text-zinc-600 dark:text-zinc-400">
          Conta TikTok não autorizada. Autorize uma vez para postar.
        </p>
        <a
          href="/api/tt-auth/start"
          className="inline-block rounded-full bg-zinc-900 px-6 py-3 text-sm font-bold text-white hover:bg-zinc-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          Autorizar com TikTok
        </a>
      </div>
    );
  }

  if (state === "error" || !creator) {
    return (
      <div className="rounded-2xl border border-red-200 p-8 text-center text-red-600 dark:border-red-900">
        {error || "erro ao carregar conta"}
        <button onClick={load} className="ml-3 underline">tentar de novo</button>
      </div>
    );
  }

  const statusStr = String(postStatus?.status ?? "");

  return (
    <div className="space-y-6">
      {/* Conta */}
      <div className="flex items-center gap-3 rounded-2xl border border-zinc-200 px-5 py-4 dark:border-zinc-800">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-lg font-black text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
          {(creator.nickname || creator.username || "?").charAt(0).toUpperCase()}
        </div>
        <div>
          <div className="font-bold">{creator.nickname || creator.username}</div>
          <div className="text-xs text-zinc-500">@{creator.username}</div>
        </div>
        <span className="ml-auto rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
          conectado
        </span>
      </div>

      {/* Selecao de oferta */}
      <div className="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-bold">1. Conteúdo</h2>
          <button
            onClick={pickProduct}
            disabled={picking}
            className="rounded-full bg-zinc-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950"
          >
            {picking ? "Sorteando…" : product ? "Outra oferta" : "Sortear oferta"}
          </button>
        </div>
        {product ? (
          <div className="flex gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={cardUrl}
              alt="preview"
              className="h-64 w-36 shrink-0 rounded-xl border border-zinc-200 object-cover dark:border-zinc-700"
            />
            <div className="min-w-0">
              <div className="font-semibold leading-snug">{product.title}</div>
              <div className="mt-1 text-sm text-zinc-500">
                {product.merchant}
                {product.discountPct ? ` · -${product.discountPct}%` : ""}
                {product.price != null ? ` · ${brl(product.price, product.currency)}` : ""}
              </div>
              {product.couponCode && (
                <div className="mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 font-mono text-xs font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  {product.couponCode}
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-zinc-500">Escolha uma oferta para gerar o vídeo (card 9:16, 10s).</p>
        )}
      </div>

      {/* Metadados */}
      <div className="space-y-4 rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
        <h2 className="font-bold">2. Detalhes do post</h2>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-zinc-500">Título</label>
          <textarea
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            rows={2}
            maxLength={2200}
            className="w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-zinc-500">
            Quem pode ver <span className="text-red-500">*</span>
          </label>
          <select
            value={privacy}
            onChange={(e) => setPrivacy(e.target.value)}
            className="w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          >
            <option value="">Selecione a privacidade…</option>
            {creator.privacyOptions.map((o) => (
              <option key={o} value={o}>{PRIVACY_LABELS[o] ?? o}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-zinc-500">Interações</label>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className={`flex items-center gap-2 ${creator.commentDisabled ? "opacity-40" : ""}`}>
              <input type="checkbox" checked={allowComment} disabled={creator.commentDisabled}
                onChange={(e) => setAllowComment(e.target.checked)} />
              Permitir comentários{creator.commentDisabled ? " (desativado na conta)" : ""}
            </label>
            <label className={`flex items-center gap-2 ${creator.duetDisabled ? "opacity-40" : ""}`}>
              <input type="checkbox" checked={allowDuet} disabled={creator.duetDisabled}
                onChange={(e) => setAllowDuet(e.target.checked)} />
              Permitir Duet{creator.duetDisabled ? " (desativado)" : ""}
            </label>
            <label className={`flex items-center gap-2 ${creator.stitchDisabled ? "opacity-40" : ""}`}>
              <input type="checkbox" checked={allowStitch} disabled={creator.stitchDisabled}
                onChange={(e) => setAllowStitch(e.target.checked)} />
              Permitir Stitch{creator.stitchDisabled ? " (desativado)" : ""}
            </label>
          </div>
        </div>
        <div>
          <label className="flex items-center gap-2 text-sm font-bold">
            <input type="checkbox" checked={commercial} onChange={(e) => setCommercial(e.target.checked)} />
            Este conteúdo promove uma marca/produto
          </label>
          {commercial && (
            <div className="mt-2 flex flex-wrap gap-4 pl-6 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={brandSelf} onChange={(e) => setBrandSelf(e.target.checked)} />
                Sua marca
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={brandContent} onChange={(e) => setBrandContent(e.target.checked)} />
                Conteúdo de marca (parceria paga)
              </label>
            </div>
          )}
        </div>
      </div>

      {/* Consent + publicar */}
      <div className="rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />
          <span>
            Autorizo a publicação deste conteúdo no perfil @{creator.username} do TikTok.
            Ao publicar, você concorda com a <a className="underline" href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/pt-BR" target="_blank" rel="noreferrer">Confirmação de Uso de Música do TikTok</a>.
            O post pode levar alguns minutos para aparecer no perfil.
          </span>
        </label>
        <label className="mb-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} className="mt-1" />
          <span>
            Enviar como <strong>rascunho</strong> — cai na caixa de entrada do app TikTok e você finaliza lá (dá pra adicionar link de produto da vitrine/TikTok Shop antes de postar).
          </span>
        </label>
        <button
          onClick={publish}
          disabled={!product || !consent || posting || (!draft && !privacy) || (commercial && !brandSelf && !brandContent)}
          className="mt-1 w-full rounded-xl bg-zinc-900 py-3 text-sm font-bold text-white disabled:opacity-40 dark:bg-emerald-500 dark:text-zinc-950"
        >
          {posting ? "Gerando vídeo e publicando…" : draft ? "Enviar rascunho pro TikTok" : "Publicar no TikTok"}
        </button>
        {!privacy && !draft && <p className="mt-2 text-center text-xs text-zinc-500">Selecione a privacidade para habilitar.</p>}
        {commercial && !brandSelf && !brandContent && (
          <p className="mt-2 text-center text-xs text-amber-600">Marque &quot;Sua marca&quot; ou &quot;Conteúdo de marca&quot;.</p>
        )}
      </div>

      {/* Resultado */}
      {(publishId || postStatus || error) && (
        <div className={`rounded-2xl border p-5 text-sm ${error ? "border-red-200 text-red-600 dark:border-red-900" : "border-zinc-200 dark:border-zinc-800"}`}>
          {error && <p>{error}</p>}
          {publishId && <p className="break-all text-zinc-500">publish_id: {publishId}</p>}
          {postStatus && (
            <p className="mt-1 font-bold">
              Status: {statusStr || JSON.stringify(postStatus).slice(0, 200)}
            </p>
          )}
          {statusStr === "PUBLISH_COMPLETE" && (
            <p className="mt-1 text-emerald-600">Publicado! Veja no perfil do TikTok.</p>
          )}
        </div>
      )}
    </div>
  );
}
