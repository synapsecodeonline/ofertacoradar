import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { isAdmin } from "@/lib/admin";
import AdminNav from "@/components/AdminNav";
import TtPostClient from "./TtPostClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "TikTok", robots: { index: false } };

// Postagem manual no TikTok com revisao + consentimento do usuario —
// fluxo que o Content Posting API exige (e que o reviewer pediu no
// video demo de auditoria).
export default async function AdminTtPage() {
  if (!(await isAdmin())) redirect("/login");

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight">Postar no TikTok</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Revisão do conteúdo e consentimento antes de publicar — exigido pela Content Posting API.
        </p>
      </header>
      <div className="mb-6">
        <AdminNav />
      </div>
      <TtPostClient />
    </div>
  );
}
