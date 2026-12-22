import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { isAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Instagram", robots: { index: false } };

type PostEntry = {
  ts?: string;
  media?: string;
  productId?: number;
  igMediaId?: string;
  title?: string;
  price?: number | null;
};

type InsightEntry = PostEntry & {
  metrics?: Record<string, number | null>;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const fmt = (v: unknown) => num(v).toLocaleString("pt-BR");

const MEDIA_LABEL: Record<string, string> = {
  feed: "Feed",
  story: "Story",
  reel: "Reel",
};

// Painel de metricas do Instagram: junta posts (ig-posts) com as
// metricas coletadas 20h+ depois (ig-insights) via ScriptState —
// os cron jobs rodam no host e o site le do banco.
export default async function AdminInstagramPage() {
  if (!(await isAdmin())) redirect("/login");

  const [postsRow, insRow] = await Promise.all([
    prisma.scriptState.findUnique({ where: { key: "ig-posts" } }),
    prisma.scriptState.findUnique({ where: { key: "ig-insights" } }),
  ]);

  const posts = (Array.isArray(postsRow?.value) ? postsRow!.value : []) as PostEntry[];
  const insights = (Array.isArray(insRow?.value) ? insRow!.value : []) as InsightEntry[];

  // Junta por igMediaId — insights sobrescrevem/completam o post.
  const byId = new Map<string, InsightEntry>();
  for (const p of posts) if (p.igMediaId) byId.set(p.igMediaId, { ...p });
  for (const i of insights) {
    const cur = byId.get(i.igMediaId ?? "") ?? {};
    byId.set(i.igMediaId ?? "", { ...cur, ...i, metrics: i.metrics });
  }
  const rows = [...byId.values()].sort(
    (a, b) => new Date(b.ts ?? 0).getTime() - new Date(a.ts ?? 0).getTime(),
  );

  const withMetrics = rows.filter((r) => r.metrics);
  const sum = (k: string) => withMetrics.reduce((a, r) => a + num(r.metrics?.[k]), 0);
  const totals = {
    posts: rows.length,
    measured: withMetrics.length,
    reach: sum("reach"),
    views: sum("views"),
    likes: sum("likes"),
    comments: sum("comments"),
    shares: sum("shares"),
    saves: sum("saved"),
    interactions: sum("total_interactions"),
  };
  const engagement =
    totals.reach > 0 ? ((totals.likes + totals.comments + totals.shares + totals.saves) / totals.reach) * 100 : 0;

  // Breakdown por tipo de midia (so os que tem metrica)
  const byMedia = (["reel", "feed", "story"] as const).map((m) => {
    const rs = withMetrics.filter((r) => r.media === m);
    return {
      media: m,
      n: rs.length,
      reach: rs.reduce((a, r) => a + num(r.metrics?.reach), 0),
      interactions: rs.reduce((a, r) => a + num(r.metrics?.total_interactions), 0),
    };
  });

  const kpis = [
    { label: "Posts", value: fmt(totals.posts) },
    { label: "Com métricas", value: fmt(totals.measured) },
    { label: "Alcance", value: fmt(totals.reach) },
    { label: "Views", value: fmt(totals.views) },
    { label: "Curtidas", value: fmt(totals.likes) },
    { label: "Comentários", value: fmt(totals.comments) },
    { label: "Compartilhamentos", value: fmt(totals.shares) },
    { label: "Salvamentos", value: fmt(totals.saves) },
    { label: "Interações", value: fmt(totals.interactions) },
    { label: "Engajamento", value: `${engagement.toFixed(2)}%` },
  ];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/admin" className="text-xs font-semibold text-zinc-500 hover:text-emerald-600">
            ← Admin
          </Link>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight">Instagram</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Posts automáticos do kit + métricas coletadas via Graph API (20h após cada post).
          </p>
        </div>
      </header>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{k.label}</div>
            <div className="mt-1 text-xl font-extrabold tabular-nums">{k.value}</div>
          </div>
        ))}
      </div>

      {byMedia.some((m) => m.n > 0) && (
        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {byMedia.map((m) => (
            <div key={m.media} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900">
              <div className="text-sm font-bold">{MEDIA_LABEL[m.media]}</div>
              <div className="mt-1 text-xs text-zinc-500">
                {m.n} post{m.n === 1 ? "" : "s"} medido{m.n === 1 ? "" : "s"}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <span className="text-zinc-500">Alcance</span>{" "}
                  <strong className="tabular-nums">{fmt(m.reach)}</strong>
                </div>
                <div>
                  <span className="text-zinc-500">Interações</span>{" "}
                  <strong className="tabular-nums">{fmt(m.interactions)}</strong>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="py-16 text-center text-zinc-500">
          Nenhum post registrado ainda — os cron jobs gravam aqui após a primeira publicação.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-700">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50 text-left text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900">
                <th className="px-3 py-2">Data</th>
                <th className="px-3 py-2">Mídia</th>
                <th className="px-3 py-2">Produto</th>
                <th className="px-3 py-2 text-right">Alcance</th>
                <th className="px-3 py-2 text-right">Views</th>
                <th className="px-3 py-2 text-right">Curtidas</th>
                <th className="px-3 py-2 text-right">Coment.</th>
                <th className="px-3 py-2 text-right">Shares</th>
                <th className="px-3 py-2 text-right">Salvamentos</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = r.metrics;
                return (
                  <tr key={r.igMediaId} className="border-b border-zinc-100 last:border-0 dark:border-zinc-800">
                    <td className="whitespace-nowrap px-3 py-2 text-zinc-500">
                      {r.ts ? new Date(r.ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-bold uppercase text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {MEDIA_LABEL[r.media ?? ""] ?? r.media ?? "—"}
                      </span>
                    </td>
                    <td className="max-w-[280px] truncate px-3 py-2">
                      {r.productId ? (
                        <Link href={`/produto/${r.productId}`} className="hover:text-emerald-600 hover:underline">
                          {r.title ?? `#${r.productId}`}
                        </Link>
                      ) : (
                        (r.title ?? "—")
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.reach) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.views) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.likes) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.comments) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.shares) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{m ? fmt(m.saved) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-zinc-500">
        Posts sem métricas ainda estão na fila do coletor (roda 13h30 — métricas só ficam disponíveis ~20h após a publicação).
      </p>
    </div>
  );
}
