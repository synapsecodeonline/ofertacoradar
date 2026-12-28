// Sonda: tenta video/init com SELF_ONLY e despeja resposta crua
import { getTTToken } from "../src/lib/tiktok";

async function main() {
  const t = await getTTToken();
  if (!t) { console.log("sem token"); return; }
  const r = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
    method: "POST",
    headers: { Authorization: `Bearer ${t.access_token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({
      post_info: { title: "teste sonda", privacy_level: "SELF_ONLY" },
      source_info: { source: "PULL_FROM_URL", video_url: "https://ofertacoradar.com.br/assets/logo.png" },
    }),
  });
  console.log("HTTP", r.status);
  console.log(JSON.stringify(await r.json(), null, 1));
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
