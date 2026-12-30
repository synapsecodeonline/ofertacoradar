import { formatPrice } from "@/lib/format";

// Grafico de historico de preco — SVG puro, server-rendered, sem deps.
// Visual de "escada" (step): o preco fica constante ate a proxima
// medicao, igual os graficos de historico do Buscape/Zoom.

export type PricePoint = { price: number; recordedAt: Date };

const W = 640;
const H = 180;
const PAD_X = 8;
const PAD_Y = 18;

function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * mag;
}

export default function PriceChart({
  points,
  currency,
}: {
  points: PricePoint[];
  currency: string;
}) {
  if (points.length < 2) return null;

  const sorted = [...points].sort(
    (a, b) => a.recordedAt.getTime() - b.recordedAt.getTime(),
  );
  // Remove pontos duplicados de preco no mesmo instante (ruido de sync)
  const dedup = sorted.filter(
    (p, i) => i === 0 || p.recordedAt.getTime() !== sorted[i - 1].recordedAt.getTime(),
  );
  if (dedup.length < 2) return null;

  const prices = dedup.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || max * 0.05 || 1;
  const yMax = niceCeil(max + range * 0.15);
  const yMin = Math.max(0, min - range * 0.15);
  const span = yMax - yMin || 1;
  const t0 = dedup[0].recordedAt.getTime();
  const t1 = dedup[dedup.length - 1].recordedAt.getTime();
  const tSpan = t1 - t0 || 1;

  const x = (t: number) => PAD_X + ((t - t0) / tSpan) * (W - PAD_X * 2);
  const y = (p: number) => PAD_Y + (1 - (p - yMin) / span) * (H - PAD_Y - 8);

  // Path em degraus: horizontal ate o proximo ponto, depois vertical.
  let d = `M ${x(dedup[0].recordedAt.getTime()).toFixed(1)} ${y(dedup[0].price).toFixed(1)}`;
  for (let i = 1; i < dedup.length; i++) {
    const px = x(dedup[i].recordedAt.getTime());
    const py = y(dedup[i].price);
    d += ` L ${px.toFixed(1)} ${y(dedup[i - 1].price).toFixed(1)} L ${px.toFixed(1)} ${py.toFixed(1)}`;
  }

  const area = `${d} L ${x(t1).toFixed(1)} ${H - 8} L ${x(t0).toFixed(1)} ${H - 8} Z`;
  const last = dedup[dedup.length - 1];
  const first = dedup[0];
  const drop = first.price > 0 ? ((first.price - last.price) / first.price) * 100 : 0;
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;

  const fmtDay = (t: number) =>
    new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs font-semibold text-zinc-500 dark:text-zinc-400">
        <span>
          Menor preço:{" "}
          <b className="text-emerald-600 dark:text-emerald-400">
            {formatPrice(min, currency)}
          </b>
        </span>
        <span>
          Média no período:{" "}
          <b>{formatPrice(avg, currency)}</b>
        </span>
        {drop > 1 && (
          <span className="text-emerald-600 dark:text-emerald-400">
            ↓ {drop.toFixed(0)}% desde o início do histórico
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-40 w-full"
        role="img"
        aria-label={`Histórico de preço: menor ${formatPrice(min, currency)}, atual ${formatPrice(last.price, currency)}`}
      >
        {/* linha do menor preco */}
        <line
          x1={PAD_X}
          x2={W - PAD_X}
          y1={y(min)}
          y2={y(min)}
          stroke="#10b981"
          strokeOpacity="0.25"
          strokeDasharray="4 4"
        />
        <path d={area} fill="#10b981" fillOpacity="0.08" />
        <path
          d={d}
          fill="none"
          stroke="#059669"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {/* ponto inicial e atual */}
        <circle cx={x(t0)} cy={y(first.price)} r="3.5" fill="#059669" />
        <circle cx={x(t1)} cy={y(last.price)} r="4" fill="#059669" stroke="#fff" strokeWidth="1.5" />
        {/* labels de data */}
        <text x={PAD_X} y={H - 1} fontSize="10" fill="#a1a1aa">
          {fmtDay(t0)}
        </text>
        <text x={W - PAD_X} y={H - 1} fontSize="10" fill="#a1a1aa" textAnchor="end">
          {fmtDay(t1)}
        </text>
      </svg>
      <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
        {dedup.length} medições desde {fmtDay(t0)} — preços coletados
        automaticamente nas sincronizações diárias.
      </p>
    </div>
  );
}
