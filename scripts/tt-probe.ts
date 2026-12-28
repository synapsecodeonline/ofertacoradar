// Sonda: creator_info do TikTok (privacidade disponivel, conta)
import { ttApi } from "../src/lib/tiktok";

async function main() {
  const d = await ttApi("/post/publish/creator_info/query/", { method: "POST", body: {} });
  console.log(JSON.stringify(d, null, 1).slice(0, 2000));
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
