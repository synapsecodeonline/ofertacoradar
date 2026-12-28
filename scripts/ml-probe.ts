// Sonda read-only: a API do ML retorna produtos com as credenciais atuais?
// Uso: npx tsx --env-file=.env scripts/ml-probe.ts [query]
import { fetchMercadoLivrePage } from "../src/lib/mercadolivre";

async function main() {
  const q = process.argv[2] ?? "notebook";
  const r = await fetchMercadoLivrePage(q, 0);
  if (!r) {
    console.log("SEM TOKEN/RESPOSTA — fetchMercadoLivrePage retornou null");
    process.exit(2);
  }
  console.log(`query="${q}" total=${r.total} items=${r.items.length}`);
  for (const p of r.items.slice(0, 3)) {
    console.log(`- ${p.title?.slice(0, 60)} | R$ ${p.price} | img:${!!p.imageUrl} | id:${p.externalId}`);
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
