/* 监控右栏(自 keeper MonitorPanel 移植):主机卡(CPU/内存大字+CPU 2h 曲线+GPU/存储行)
   + URL 探针卡(keeper {rows,bar,value} 协议 / 原始 JSON 拍平)+ 收起态窄轨。
   去 dnd-kit(KeeTerm 不引):卡片序=mon.toml 声明序;数据 15s 后端采集,前端 15s 拉取。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, cn, toast } from "./lib";
import { t } from "./i18n";
import { Activity, Cpu, Image as ImageIcon, Maximize, Minus, Server, Settings, X, type LucideIcon } from "lucide-react";

type Row = { k: string; v: string };
type HostStat = { online?: boolean; rows?: Row[]; hist?: number[] };
type Hosts = Record<string, HostStat>;
type Probe = { name: string; url: string; online: boolean; ts?: number; data?: { rows?: Row[]; bar?: { text: string; pct: number } } | null; hist?: number[] };

function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span title={now.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" })}
      className="ml-auto pr-1 text-[13px] font-medium tabular-nums text-muted-foreground">
      {now.toLocaleTimeString("zh-CN", { hour12: false })}
    </span>
  );
}

/** 利用率分档(keeper 档位):<10 灰、10-85 绿、85-95 黄、≥95 红 */
function utilColor(u: number): string {
  if (u < 10) return "text-muted-foreground";
  if (u < 85) return "text-[#3fb950]";
  if (u < 95) return "text-[#d29922]";
  return "text-[#f85149]";
}
function diskColor(pct: number): string {
  if (pct < 70) return "text-[#3fb950]";
  if (pct < 90) return "text-[#d29922]";
  return "text-[#f85149]";
}

/** 温度分档:<60 绿、60-75 黄、≥75 红 */
function tempColor(c: number): string {
  if (c < 60) return "text-[#3fb950]";
  if (c < 75) return "text-[#d29922]";
  return "text-[#f85149]";
}

function machineRows(src: HostStat) {
  const rows = src.rows || [];
  if (!src.online) {
    const ks = [...Array.from({ length: rows.filter((r) => /^GPU/.test(r.k)).length }, () => "GPU"), "存储", "温度"];
    return ks.map((kk, i) => (
      <div key={`${kk}-${i}`} className="flex justify-between gap-2.5 py-px text-[13px] text-muted-foreground/60">
        <b className="font-normal">{kk}</b><span>–</span>
      </div>
    ));
  }
  return rows
    .filter((r) => /^GPU/.test(r.k) || r.k === "存储" || r.k === "温度")
    .map((r, i) => {
      const mm = r.v.match(/^(\d+)%(.*)$/);
      const tc = r.v.match(/^(\d+)°C$/);
      return (
        <div key={`${r.k}-${i}`} className="flex justify-between gap-2.5 py-px text-[13px]">
          <b className="font-normal">{r.k}</b>
          <span className="overflow-hidden text-ellipsis whitespace-nowrap">
            {tc ? <span className={tempColor(+tc[1])}>{r.v}</span>
              : mm ? (<><span className={/^GPU/.test(r.k) ? utilColor(+mm[1]) : diskColor(+mm[1])}>{mm[1]}%</span>{mm[2]}</>) : r.v}
          </span>
        </div>
      );
    });
}

/** CPU 小曲线:0-100 固定尺度、50% 虚线标尺、按最新值变色 */
function Spark({ hist }: { hist?: number[] }) {
  const w = 84, h = 18;
  if (!hist || hist.length < 3) return (
    <svg width={w} height={h} className="shrink-0 self-center">
      <title>暂无 CPU 曲线数据</title>
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="hsl(var(--secondary))" strokeWidth="1.4" strokeDasharray="3 3" />
    </svg>
  );
  const pts = hist.map((v, i) =>
    `${((i / (hist.length - 1)) * w).toFixed(1)},${(h - (Math.min(v, 100) / 100) * h).toFixed(1)}`).join(" ");
  const cur = hist[hist.length - 1];
  return (
    <svg width={w} height={h} className="shrink-0 self-center">
      <title>{`CPU 近 2h(${hist.length} 拍):最高 ${Math.max(...hist)}% / 最新 ${cur}%`}</title>
      <line x1="0" y1="0.5" x2={w} y2="0.5" stroke="hsl(var(--secondary))" strokeWidth="1" />
      <line x1="0" y1={h - 0.5} x2={w} y2={h - 0.5} stroke="hsl(var(--secondary))" strokeWidth="1" />
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="hsl(var(--border))" strokeDasharray="3 2" strokeWidth="1" />
      <text x={w} y={h / 2 - 1.5} fontSize="7" fill="hsl(var(--muted-foreground))" textAnchor="end">50</text>
      <polyline points={pts} fill="none" stroke={cur > 80 ? "#f85149" : cur > 50 ? "#d29922" : "#3fb950"} strokeWidth="1.4" />
    </svg>
  );
}

/** 卡头 CPU/内存大字:百分比大字按水位变色,内存总量小灰字 */
function KpiInline({ k, v }: { k: string; v: string }) {
  const mm = v.match(/^(\d+)%/);
  if (!mm) return (
    <span className="flex items-baseline gap-0.5 whitespace-nowrap" title={v}>
      <span className="text-[11px] font-normal text-muted-foreground">{k}</span>
      <span className="text-base font-semibold leading-none text-muted-foreground/60">–</span>
    </span>
  );
  const pct = +mm[1];
  const color = pct > 80 ? "#f85149" : pct > 50 ? "#d29922" : "#3fb950";
  const tot = k === "内存" ? /(\d+(?:\.\d+)?[GT])/i.exec(v.slice(mm[0].length))?.[1] : undefined;
  return (
    <span className="flex items-baseline gap-0.5 whitespace-nowrap" title={`${k} ${v}`}>
      <span className="text-[11px] font-normal text-muted-foreground">{k}</span>
      <span className="text-base font-semibold leading-none tabular-nums" style={{ color }}>{pct}%</span>
      {tot && <span className="text-[11px] font-normal leading-none text-muted-foreground">/{tot}</span>}
    </span>
  );
}

function ResCard({ k, src }: { k: string; src: HostStat }) {
  const hasGpu = (src.rows || []).some((r) => /^GPU/.test(r.k));
  const MIcon: LucideIcon = hasGpu ? Cpu : Server;
  let kpis = (src.rows || []).filter((r) => r.k === "CPU" || r.k === "内存");
  if (!src.online) kpis = ["CPU", "内存"].map((kk) => kpis.find((r) => r.k === kk) || { k: kk, v: "–" });
  return (
    <div data-rescard={k} title={k}
      className={cn("flex flex-col cursor-default rounded-[10px] border border-border/70 px-3 py-2", !src.online && "opacity-60 grayscale")}>
      <div className="flex items-center gap-1.5 pb-0.5 text-[13px] font-semibold">
        <span className="whitespace-nowrap">
          <MIcon className={cn("inline size-4 align-[-2px]", src.online ? "text-[#3fb950]" : "text-muted-foreground")} /> {k}
        </span>
        {kpis.length > 0 && (
          <span className="ml-auto flex items-baseline gap-2.5">
            {kpis.map((r) => <KpiInline key={r.k} k={r.k} v={r.v} />)}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2"><Spark hist={src.hist} /></div>
      <div className="flex flex-1 flex-col text-[13px]">{machineRows(src)}</div>
    </div>
  );
}

/** 原始 JSON 探针:拍平显示(点路径),_age_s 结尾数值转相对时间 */
const ageTxt = (s?: number | null): string => {
  if (s == null || s < 0) return "–";
  if (s < 90) return `${Math.round(s)}s 前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}h 前`;
  return `${(s / 86400).toFixed(1)} 天前`;
};
const valTxt = (k: string, v: unknown): string => {
  if (v == null) return "–";
  if (typeof v === "number" && /_age_s$/.test(k)) return ageTxt(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};
function flattenJson(v: unknown, prefix: string, out: { k: string; v: string }[], depth: number) {
  if (v == null || typeof v !== "object" || Array.isArray(v) || depth >= 4) {
    if (prefix) out.push({ k: prefix, v: valTxt(prefix, v) });
    return;
  }
  const ks = Object.keys(v as Record<string, unknown>);
  if (ks.length === 0) { if (prefix) out.push({ k: prefix, v: "{}" }); return; }
  for (const kk of ks) flattenJson((v as Record<string, unknown>)[kk], prefix ? `${prefix}.${kk}` : kk, out, depth + 1);
}

const toneColor = (t?: string) =>
  t === "danger" ? "text-[#f85149]" : t === "warn" ? "text-[#d29922]" : t === "ok" ? "text-[#3fb950]" : undefined;

function ProbeSpark({ hist }: { hist?: number[] }) {
  if (!hist || hist.length < 3) return (
    <svg width={84} height={18} className="shrink-0 self-center">
      <title>暂无曲线数据(value/bar.pct 采点)</title>
      <line x1="0" y1="9" x2="84" y2="9" stroke="hsl(var(--secondary))" strokeWidth="1.4" strokeDasharray="3 3" />
    </svg>
  );
  const w = 84, h = 18;
  const max = Math.max(...hist, 1e-9);
  const pts = hist.map((v, i) => `${((i / (hist.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} className="shrink-0 self-center">
      <title>{`近 2h(${hist.length} 点):峰值 ${max.toFixed(1)} / 最新 ${hist[hist.length - 1].toFixed(1)}`}</title>
      <polyline points={pts} fill="none" stroke="#3fb950" strokeWidth="1.4" />
    </svg>
  );
}

const isRawProbe = (p: Probe) => !!p.data && !(p.data as Record<string, unknown>).rows;

/** 探针协议:高亮项(框架定规则,被监控端按协议输出即可)。
 *  highlights: [{k,v,tone?}] —— 被监控端声明"我最想被一眼看到的指标";
 *  缩略图取第一条(标签=k,值=v);大卡右上角显示第一条,其余置顶加粗。 */
function probeHigh(p: Probe): { k: string; v: string; tone?: string }[] {
  const d = (p.data || {}) as any;
  const hs = Array.isArray(d.highlights) ? d.highlights : [];
  return hs.filter((h: any) => h && typeof h.k === "string" && (typeof h.v === "string" || typeof h.v === "number"))
    .map((h: any) => ({ k: h.k, v: String(h.v), tone: typeof h.tone === "string" ? h.tone : undefined }));
}
/** 缩略图主指标:highlights 第一条 > sum "X/Y" > bar.pct > 在线状态 */
function probeMain(p: Probe): { label: string; text: string; pct: number | null; tone?: string } {
  const h = probeHigh(p)[0];
  if (h) {
    const n = parseFloat(h.v);
    return { label: h.k, text: h.v, pct: /^[\d.]+\s*%$/.test(h.v.trim()) ? n : null, tone: h.tone };
  }
  // 注:非百分比文本(如 "1.0 张/时")只显示不染色,避免把速度当占用率误判成红
  const d = (p.data || {}) as any;
  if (typeof d.sum === "string") {
    const m = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(d.sum.trim());
    if (m) return { label: "当前", text: m[1], pct: parseFloat(m[2]) > 0 ? (parseFloat(m[1]) / parseFloat(m[2])) * 100 : null };
    return { label: "当前", text: d.sum, pct: null };
  }
  if (d.bar?.pct != null) return { label: "状态", text: `${Math.round(d.bar.pct)}%`, pct: Math.round(d.bar.pct) };
  return { label: "状态", text: p.online ? "√" : "–", pct: null };
}

function RawJsonCard({ p }: { p: Probe }) {
  const rows: { k: string; v: string }[] = [];
  flattenJson(p.data, "", rows, 0);
  return (
    <div className="cursor-default rounded-[10px] border border-border/70 px-3 py-2" title={`${p.name} · ${p.url}`}>
      <div className="flex items-center gap-1.5 pb-0.5 text-[13px] font-semibold">
        <ImageIcon className={cn("inline size-4 align-[-2px]", p.online ? "text-[#3fb950]" : "text-muted-foreground")} /> {p.name}
      </div>
      <div className="text-[13px]">
        {!p.online && <div className="flex justify-between gap-2.5 py-px text-muted-foreground/60"><b className="font-normal">状态</b><span>–</span></div>}
        {p.online && rows.map((r, i) => (
          <div key={i} className="flex justify-between gap-2.5 py-px">
            <b className="shrink-0 font-normal text-muted-foreground">{r.k}</b>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={r.v}>{r.v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ProbeCard({ p }: { p: Probe }) {
  const d: any = p.data || {};
  const rows: Row[] = d.rows || [];
  const bar = d.bar;
  return (
    <div className="cursor-default rounded-[10px] border border-border/70 px-3 py-2" title={`${p.name} · ${p.url}`}>
      <div className="flex items-center gap-1.5 pb-0.5 text-[13px] font-semibold">
        <ImageIcon className={cn("inline size-4 align-[-2px]", p.online ? "text-[#3fb950]" : "text-muted-foreground")} /> {p.name}
        {bar && <span className="ml-auto text-base font-semibold leading-none tabular-nums">{Math.round(bar.pct)}%</span>}
        {!bar && typeof d.sum === "string" && <span className="ml-auto text-[13px] font-semibold leading-none tabular-nums">{d.sum}</span>}
      </div>
      <div className="flex items-center gap-2"><ProbeSpark hist={p.hist} /></div>
      <div className="text-[13px]">
        {!p.online && <div className="flex justify-between gap-2.5 py-px text-muted-foreground/60"><b className="font-normal">状态</b><span>–</span></div>}
        {p.online && rows.map((r, i) => (
          <div key={i} className="flex justify-between gap-2.5 py-px">
            <b className="font-normal">{r.k}</b>
            <span className={cn("overflow-hidden text-ellipsis whitespace-nowrap", toneColor((r as any).tone))} title={r.v}>{r.v}</span>
          </div>
        ))}
        {p.online && bar && (
          <div className="relative mt-1 h-3 overflow-hidden rounded-full bg-secondary" title={bar.text}>
            <span className="absolute inset-0 bg-[repeating-linear-gradient(135deg,rgba(255,255,255,0.15)_0_5px,transparent_5px_10px)]" />
            <div className="absolute inset-y-0 left-0 rounded-full bg-[#3fb950]" style={{ width: `${Math.min(100, Math.max(0, bar.pct))}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}

/** 收起态窄轨:一主机一组小格(CPU/内存/GPU/显存,有则显);探针一格=bar.pct/– */
function MiniRail({ hosts, probes, items }: { hosts: Hosts | null; probes: Probe[]; items: string[] }) {
  // 顺序=父级 items(用户拖拽序,probe:url 键空间与展开态一致)
  const byKey = useMemo(() => new Map(probes.map((p) => [probeKey(p), p])), [probes]);
  const vmemPct = (v: string) => {
    const m = /(\d+(?:\.\d+)?)\s*(?:MiB|GiB)\s*\/\s*(\d+(?:\.\d+)?)\s*(?:MiB|GiB)/.exec(v);
    if (!m) return null;
    const t = parseFloat(m[2]);
    return t > 0 ? Math.round((parseFloat(m[1]) / t) * 100) : null;
  };
  const pctOf = (v: string) => { const m = /^(\d+)/.exec(v); return m ? +m[1] : null; };
  const Cell = ({ label, pct, raw, title, color }: { label: string; pct?: number | null; raw?: string; title?: string; color?: string }) => (
    <div title={title} className="flex flex-col items-center leading-none">
      <span className="text-[9px] text-muted-foreground">{label}</span>
      <span className={cn("text-base font-semibold tabular-nums", color ?? "text-muted-foreground")}>
        {raw ?? (pct == null ? "–" : `${pct}%`)}
      </span>
    </div>
  );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center gap-2.5 overflow-y-auto py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map((k) => {
        if (byKey.has(k)) {
          const p = byKey.get(k)!;
          const summary = ((p.data as any)?.rows || []).map((r: Row) => `${r.k} ${r.v}`).join(" · ")
            || (p.data ? Object.entries(p.data as Record<string, unknown>).slice(0, 6).map(([kk, vv]) => `${kk} ${JSON.stringify(vv)}`).join(" · ") : "");
          const title = `${p.name}${p.online ? "" : "(离线)"}:${summary || p.url}`;
          const high = p.online ? probeHigh(p) : [];
          // 染色与主机格一致:tone 直接给色;值形如 "42%" 按占用率分级;其余文本只显示
          const cellOf = (label: string, v: string, tone?: string) => {
            const m = /^([\d.]+)\s*%$/.exec(v.trim());
            const pct = m ? parseFloat(m[1]) : null;
            const c = tone ? toneColor(tone)
              : pct == null ? "text-foreground" : pct > 80 ? "text-red-500" : pct > 50 ? "text-amber-500" : "text-emerald-500";
            return <Cell key={label} label={label} pct={pct} raw={pct == null ? v : undefined} color={c} title={title} />;
          };
          return (
            <div key={k} className="flex w-full flex-col items-center gap-2.5">
              {k !== items[0] && <span className="w-6 border-t border-border/60" aria-hidden />}
              <div className={`max-w-full truncate px-0.5 text-[9px] leading-none ${p.online ? "text-muted-foreground/70" : "text-muted-foreground/40"}`}>{p.name}</div>
              {high.length > 0
                ? high.map(h => cellOf(h.k, h.v, h.tone))
                // 无 highlights:退回 keeper 协议(sum X/Y → X / bar.pct / 在线状态)
                : (() => {
                  const m = p.online ? probeMain(p) : { label: "状态", text: "–", pct: null, tone: undefined };
                  return cellOf(m.label, m.text, m.tone);
                })()}
            </div>
          );
        }
        const src = (hosts || {})[k];
        const rows = src?.rows || [];
        const all = rows.map((x) => `${x.k} ${x.v}`).join(" · ");
        const title = `${k}${src?.online ? "" : "(离线)"}:${all || "—"}`;
        const online = !!src?.online;
        const cellOf = (label: string, v?: string, pOverride?: number | null) => {
          const p = !online ? null : (pOverride != null ? pOverride : (v != null ? pctOf(v) : null));
          const c = p == null ? "text-muted-foreground"
            : p > 80 ? "text-red-500" : p > 50 ? "text-amber-500" : "text-emerald-500";
          return <Cell key={label} label={label} pct={p} color={c} title={title} />;
        };
        const cpu = rows.find((x) => x.k === "CPU");
        const mem = rows.find((x) => x.k === "内存");
        const gpu = rows.find((x) => /^GPU/.test(x.k));
        const vm = online && gpu ? vmemPct(gpu.v) : null;
        const tmp = rows.find((x) => x.k === "温度");
        const tmpC = tmp ? /^(\d+)°C$/.exec(tmp.v) : null;
        return (
          <div key={k} className="flex w-full flex-col items-center gap-2.5">
            {k !== items[0] && <span className="w-6 border-t border-border/60" aria-hidden />}
            <div className={`max-w-full truncate px-0.5 text-[9px] leading-none ${online ? "text-muted-foreground/70" : "text-muted-foreground/40"}`}>{k}</div>
            {cpu && cellOf("CPU", cpu.v)}
            {mem && cellOf("内存", mem.v)}
            {gpu && cellOf("GPU", gpu.v)}
            {vm != null && cellOf("显存", undefined, vm)}
            {tmpC && (
              <div title={title} className="flex flex-col items-center leading-none">
                <span className="text-[9px] text-muted-foreground">温度</span>
                <span className={cn("text-base font-semibold tabular-nums", online ? tempColor(+tmpC[1]) : "text-muted-foreground")}>{tmpC[1]}°</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 卡片键:主机=名,探针=probe:url(同 tab 拖拽统一键空间参与排序) */
const probeKey = (p: Probe) => `probe:${p.url}`;
function readOrder(): string[] {
  try { return JSON.parse(localStorage.getItem("tg_mon_order") || "[]") || []; } catch { return []; }
}

/** 监控栏三态:open=卡片列 / mini=56px 窄轨 / hidden=整栏不渲染;
 *  桌面三态循环切换,手机(<768)两态(无窄轨,open↔hidden) */
export type MonMode = "open" | "mini" | "hidden";

/** 初始态:读 tg_mon_mode 存档;旧 tg_mon_open("1"/"0")迁移;无档手机默认 hidden、桌面 open */
export function readMonMode(): MonMode {
  const mobile = window.innerWidth < 768;
  try {
    const v = localStorage.getItem("tg_mon_mode");
    if (v === "open" || v === "mini" || v === "hidden") {
      if (mobile && v === "mini") return "hidden";   // 手机无缩起态
      return v;
    }
    const old = localStorage.getItem("tg_mon_open");
    if (old === "1") return "open";
    if (old === "0") return mobile ? "hidden" : "mini";
  } catch { /* */ }
  return mobile ? "hidden" : "open";
}

/** 右侧监控栏:头部窗口语义按钮(−缩起/✕关闭;窄轨=□展开/✕关闭)+时钟+配置;
 *  展开=卡片列(左缘把手可拖宽,可拖拽排序)。
 *  mode 由 App 持有(hidden 时 tab 条心电图钮即入口) */
export default function MonitorAside({ mode, onMode }: { mode: MonMode; onMode: (m: MonMode) => void }) {
  useEffect(() => { localStorage.setItem("tg_mon_mode", mode); }, [mode]);
  // 拖宽:左缘把手,宽度连续变化并存档(双击把手回到默认)
  const MIN_W = 200, MAX_W = 520, DEF_W = 264;
  const [w, setW] = useState(() => {
    try { const v = parseInt(localStorage.getItem("tg_mon_w") || "", 10); if (v >= MIN_W && v <= MAX_W) return v; } catch { /* */ }
    return DEF_W;
  });
  useEffect(() => { localStorage.setItem("tg_mon_w", String(w)); }, [w]);
  // 窄屏截宽:展开宽不越过视口(桌面存档的大宽度在手机上截到 vw-64,给终端区留底)
  const [vw, setVw] = useState(() => window.innerWidth);
  useEffect(() => {
    const r = () => setVw(window.innerWidth);
    window.addEventListener("resize", r);
    return () => window.removeEventListener("resize", r);
  }, []);
  const isMobile = vw < 768;
  // 心电图菜单:hover 即展开,移出(按钮↔菜单过渡留 180ms)收起;点外/选项点击也收
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const monBtnRef = useRef<HTMLButtonElement | null>(null);
  const hoverT = useRef(0);
  const openMenu = () => {
    window.clearTimeout(hoverT.current);
    const r = monBtnRef.current?.getBoundingClientRect();
    if (r) setMenuPos({ left: Math.max(8, r.left - 104), top: r.bottom + 2 });   // 菜单宽~112,右缘对齐按钮
    setMenuOpen(true);
  };
  const closeMenuSoon = () => { hoverT.current = window.setTimeout(() => setMenuOpen(false), 180); };
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest("[data-mon-menu]")) setMenuOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);
  const wDrag = useRef<{ id: number; startX: number; startW: number } | null>(null);
  const [wDragging, setWDragging] = useState(false);
  const onWDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    wDrag.current = { id: e.pointerId, startX: e.clientX, startW: w };
    setWDragging(true);
  };
  useEffect(() => {
    if (!wDragging) return;
    const mv = (e: PointerEvent) => {
      const d = wDrag.current;
      if (!d || e.pointerId !== d.id) return;
      setW(Math.round(Math.max(MIN_W, Math.min(MAX_W, d.startW + (d.startX - e.clientX)))));
    };
    const up = () => { wDrag.current = null; setWDragging(false); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wDragging]);
  useEffect(() => {
    if (!wDragging) return;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    return () => { document.body.style.userSelect = ""; document.body.style.cursor = ""; };
  }, [wDragging]);
  const [data, setData] = useState<{ hosts: Hosts; probes: Probe[] } | null>(null);
  const load = () => api<{ hosts: Hosts; probes: Probe[] }>("/api/t/mon")
    .then(setData).catch(() => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);
  const hosts = data?.hosts || {};
  const probes = data?.probes || [];

  // 配置对话框(+ 号):主机(可选 targets)/探针(名称+URL)
  const [cfgOpen, setCfgOpen] = useState(false);
  const [cfg, setCfg] = useState<{ hosts: string[]; probes: { name: string; url: string }[] }>({ hosts: [], probes: [] });
  const [targetNames, setTargetNames] = useState<string[]>([]);
  const openCfg = () => {
    api<{ hosts: string[]; probes: { name: string; url: string }[] }>("/api/t/mon/cfg")
      .then(c => setCfg({ hosts: c.hosts || [], probes: (c.probes || []).map(p => ({ name: p.name, url: p.url })) }))
      .catch(() => toast("读配置失败", true));
    api<{ targets: { name: string }[] }>("/api/t/targets")
      .then(r => setTargetNames((r.targets || []).map((t: any) => t.name))).catch(() => {});
    setCfgOpen(true);
  };
  const saveCfg = () => {
    const names = cfg.hosts.map(h => h.trim()).filter(Boolean);
    api("/api/t/mon/cfg", { method: "POST", body: JSON.stringify(cfg) })
      .then(() => {
        toast(t("已保存"));
        setCfgOpen(false);
        // 前端即时增删卡片(不等后端采集):删=剔除,新=灰占位卡,数据随后端并发轮次填充
        setData(d => {
          const oldH = d?.hosts || {};
          const hosts: Hosts = {};
          for (const n of names) hosts[n] = oldH[n] || { online: false, rows: [], hist: [] };
          const oldP = new Map((d?.probes || []).map(p => [p.url, p]));
          const probes = cfg.probes
            .filter(p => p.name.trim() && p.url.trim())
            .map(p => oldP.get(p.url.trim()) || { name: p.name.trim(), url: p.url.trim(), online: false, data: null, hist: [] });
          return { hosts, probes };
        });
        [1500, 3000, 5000, 8000].forEach(ms => setTimeout(load, ms));
      })
      .catch(e => toast(e instanceof Error ? e.message : String(e), true));
  };

  // 卡片拖拽排序(dnd 式:卡片跟指针纵向移动,其余让位;桌面移 6px/触屏长按 380ms 激活,避开列表滚动)
  const keys = useMemo(() => [...Object.keys(hosts), ...probes.map(probeKey)], [hosts, probes]);
  const [order, setOrder] = useState<string[]>(readOrder);
  useEffect(() => { localStorage.setItem("tg_mon_order", JSON.stringify(order)); }, [order]);
  const items = useMemo(() => {
    const out: string[] = [];
    for (const k of order) if (keys.includes(k) && !out.includes(k)) out.push(k);
    for (const k of keys) if (!out.includes(k)) out.push(k);
    return out;
  }, [order, keys]);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const rectsRef = useRef<{ top: number; center: number; h: number }[]>([]);
  const pressRef = useRef<{ id: number; k: string; from: number; startY: number; armed: boolean; timer: number } | null>(null);
  const dragRef = useRef<{ k: string; from: number; y: number; target: number } | null>(null);
  const [drag, setDragState] = useState<{ k: string; from: number; y: number; target: number } | null>(null);
  const setDrag = (d: { k: string; from: number; y: number; target: number } | null) => { dragRef.current = d; setDragState(d); };
  const measureCards = () => {
    const rs: { top: number; center: number; h: number }[] = [];
    cardRefs.current.forEach(el => { const r = el.getBoundingClientRect(); rs.push({ top: r.top, center: r.top + r.height / 2, h: r.height }); });
    rs.sort((a, b) => a.top - b.top);
    return rs;
  };
  const armCard = () => {
    const p = pressRef.current;
    if (!p || p.armed) return;
    p.armed = true;
    if (p.timer) clearTimeout(p.timer);
    rectsRef.current = measureCards();
    setDrag({ k: p.k, from: p.from, y: 0, target: p.from });
  };
  const onCardDown = (e: React.PointerEvent, k: string, from: number) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pressRef.current = { id: e.pointerId, k, from, startY: e.clientY, armed: false, timer: 0 };
    if (e.pointerType === "touch") {
      pressRef.current.timer = window.setTimeout(() => { armCard(); navigator.vibrate?.(30); }, 380);
    }
  };
  const onCardMove = (e: React.PointerEvent) => {
    const p = pressRef.current;
    if (!p || p.armed || e.pointerId !== p.id) return;
    const dy = Math.abs(e.clientY - p.startY);
    if (e.pointerType === "mouse" && dy > 6) armCard();
    else if (e.pointerType === "touch" && dy > 12) { if (p.timer) clearTimeout(p.timer); pressRef.current = null; }
  };
  useEffect(() => {
    if (!drag) return;
    const mv = (e: PointerEvent) => {
      const p = pressRef.current, d = dragRef.current;
      if (!p || !d) return;
      const y = e.clientY - p.startY;
      const rects = rectsRef.current;
      const centers = rects.map(r => r.center);
      const dc = centers[d.from] + y;
      let target = d.from;
      if (y > 0) { for (let i = rects.length - 1; i > d.from; i--) if (dc > centers[i]) { target = i; break; } }
      else if (y < 0) { for (let i = 0; i < d.from; i++) if (dc < centers[i]) { target = i; break; } }
      setDrag({ ...d, y, target });
    };
    const up = () => {
      const p = pressRef.current, d = dragRef.current;
      if (p?.timer) clearTimeout(p.timer);
      if (p && d && d.target !== d.from) {
        const moved = items[d.from];
        const nx = [...items];
        nx.splice(d.from, 1);
        nx.splice(d.target, 0, moved);
        setOrder(nx);
      }
      pressRef.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null, items]);
  // 拖拽中的触摸滚动拦截
  useEffect(() => {
    const tm = (e: TouchEvent) => { if (dragRef.current) e.preventDefault(); };
    document.addEventListener("touchmove", tm, { passive: false, capture: true });
    return () => document.removeEventListener("touchmove", tm);
  }, []);

  // 隐藏(手机含缩起)=整栏不渲染;入口=tab 条最右的心电图钮(App 层,占位不遮挡,
  // 位置=屏幕最右与小电脑对称;监控栏 open/mini 时其头部心电图天然在最右,入口不重复出现)
  if (mode === "hidden" || (isMobile && mode === "mini")) return null;

  return (
    <div className="relative flex h-full shrink-0 flex-col border-l border-border/70 bg-card"
      style={{ width: mode === "open" ? Math.min(w, Math.max(120, vw - 64)) : 56 }}>
      {/* 左缘拖宽把手(容器 overflow-hidden,贴内缘压住边框线;双击回默认宽) */}
      {mode === "open" && (
        <div onPointerDown={onWDown} onDoubleClick={() => setW(DEF_W)} title={t("拖动调宽 · 双击复位")}
          className={cn("absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize",
            wDragging ? "bg-primary/40" : "hover:bg-primary/30")} />
      )}
      {/* 头部:♥(点击弹配置/缩起/关闭菜单)+标题+时钟;窄轨只 ♥ 一个图标(菜单含展开)。
       *  隐藏后入口=tab 条心电图(=打开)。 */}
      <div className={cn("flex h-9 shrink-0 items-center gap-2 border-b border-border/70 px-2", mode !== "open" && "justify-center px-0")}>
        <button type="button" ref={monBtnRef} data-mon-menu onMouseEnter={openMenu} onMouseLeave={closeMenuSoon}
          title={t("监控栏操作")}
          className={cn("flex cursor-pointer items-center rounded p-1 hover:bg-accent",
            mode === "open" ? "text-[#3fb950]" : "text-foreground hover:text-primary")}>
          <Activity className="inline size-4" />
        </button>
        {mode === "open" && <>
          <span className="text-[13px] font-semibold">{t("监控")}</span>
          <LiveClock />
        </>}
      </div>
      {menuOpen && menuPos && (
        <div data-mon-menu onMouseEnter={() => window.clearTimeout(hoverT.current)} onMouseLeave={closeMenuSoon}
          className="fixed z-50 w-28 rounded-md border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-lg"
          style={{ left: menuPos.left, top: menuPos.top }}>
          <button onClick={() => { setMenuOpen(false); openCfg(); }}
            className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent">
            <Settings className="h-3.5 w-3.5 text-muted-foreground" /><span className="flex-1">{t("配置")}</span>
          </button>
          {mode === "open" && !isMobile && (
            <button onClick={() => { setMenuOpen(false); onMode("mini"); }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent">
              <Minus className="h-3.5 w-3.5 text-muted-foreground" /><span className="flex-1">{t("缩起")}</span>
            </button>
          )}
          {mode !== "open" && (
            <button onClick={() => { setMenuOpen(false); onMode("open"); }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent">
              <Maximize className="h-3.5 w-3.5 text-muted-foreground" /><span className="flex-1">{t("展开")}</span>
            </button>
          )}
          <div className="mx-2 my-1 h-px bg-border/70" />
          <button onClick={() => { setMenuOpen(false); onMode("hidden"); }}
            className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-red-500 hover:bg-accent">
            <X className="h-3.5 w-3.5" /><span className="flex-1">{t("关闭")}</span>
          </button>
        </div>
      )}
      {mode !== "open" ? (
        <MiniRail hosts={hosts} probes={probes} items={items} />
      ) : (
        <div className="thin-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
          {Object.keys(hosts).length === 0 && probes.length === 0 && (
            <div className="py-2 text-center text-[13px] text-muted-foreground">
              暂无监控项<br />
              <button onClick={openCfg} className="text-[12px] text-primary hover:underline">点右上 + 配置</button>
            </div>
          )}
          {items.map((k, idx) => {
            const isDragged = drag?.k === k;
            const shift = (() => {
              if (!drag || isDragged) return 0;
              const h = (rectsRef.current[drag.from]?.h ?? 0) + 8;   // +gap
              if (drag.from < drag.target && idx > drag.from && idx <= drag.target) return -h;
              if (drag.from > drag.target && idx >= drag.target && idx < drag.from) return h;
              return 0;
            })();
            return (
              <div key={k}
                ref={el => { if (el) cardRefs.current.set(k, el); else cardRefs.current.delete(k); }}
                onPointerDown={e => onCardDown(e, k, idx)}
                onPointerMove={onCardMove}
                onPointerUp={() => {
                  const p = pressRef.current;
                  if (p && !p.armed) { if (p.timer) clearTimeout(p.timer); pressRef.current = null; }
                }}
                style={isDragged
                  ? { transform: `translateY(${drag!.y}px)`, zIndex: 10, position: "relative" as const }
                  : shift ? { transform: `translateY(${shift}px)`, transition: "transform 150ms" } : undefined}
                className={cn("min-w-0 bg-card", isDragged && "ring-2 ring-primary rounded-[10px]")}>
                {k.startsWith("probe:")
                  ? (() => {
                    const p = probes.find(x => probeKey(x) === k);
                    if (!p) return null;
                    return isRawProbe(p) ? <RawJsonCard p={p} /> : <ProbeCard p={p} />;
                  })()
                  : hosts[k] ? <ResCard k={k} src={hosts[k]} /> : null}
              </div>
            );
          })}
        </div>
      )}

      {/* 配置对话框 */}
      {cfgOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onMouseDown={e => { if (e.target === e.currentTarget) setCfgOpen(false); }}>
          <div className="max-h-[85vh] w-[30rem] overflow-y-auto rounded-lg border border-border bg-card p-4 shadow-xl">
            <div className="mb-3 text-sm font-medium">监控配置</div>
            <datalist id="mon-targets">{targetNames.map(n => <option key={n} value={n} />)}</datalist>
            <div className="grid gap-2.5 text-[13px]">
              <div>
                <div className="mb-1 text-[12px] font-medium text-muted-foreground">{t("主机(采集 CPU/内存/存储/GPU)")}</div>
                {cfg.hosts.map((h, i) => (
                  <div key={i} className="mb-1 flex items-center gap-1.5">
                    <input value={h} list="mon-targets" onChange={e => setCfg(c => ({ ...c, hosts: c.hosts.map((x, j) => j === i ? e.target.value : x) }))}
                      placeholder={t("目标名(ssh config / 已登记)")}
                      className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1.5 outline-none focus:ring-1 focus:ring-ring" />
                    <button title="移除" onClick={() => setCfg(c => ({ ...c, hosts: c.hosts.filter((_, j) => j !== i) }))}
                      className="rounded p-1 text-muted-foreground/60 hover:text-red-500">✕</button>
                  </div>
                ))}
                <button onClick={() => setCfg(c => ({ ...c, hosts: [...c.hosts, ""] }))}
                  className="rounded px-1.5 py-1 text-[12px] text-primary hover:bg-accent">{t("+ 添加主机")}</button>
              </div>
              <div>
                <div className="mb-1 text-[12px] font-medium text-muted-foreground">URL 探针(返回 JSON;{"{rows,bar,value}"} 协议或任意 JSON)</div>
                {cfg.probes.map((p, i) => (
                  <div key={i} className="mb-1 flex items-center gap-1.5">
                    <input value={p.name} onChange={e => setCfg(c => ({ ...c, probes: c.probes.map((x, j) => j === i ? { ...x, name: e.target.value } : x) }))}
                      placeholder={t("名称")} className="w-28 shrink-0 rounded border border-input bg-background px-2 py-1.5 outline-none focus:ring-1 focus:ring-ring" />
                    <input value={p.url} onChange={e => setCfg(c => ({ ...c, probes: c.probes.map((x, j) => j === i ? { ...x, url: e.target.value } : x) }))}
                      placeholder="https://…/monitor"
                      className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1.5 outline-none focus:ring-1 focus:ring-ring" />
                    <button title="移除" onClick={() => setCfg(c => ({ ...c, probes: c.probes.filter((_, j) => j !== i) }))}
                      className="rounded p-1 text-muted-foreground/60 hover:text-red-500">✕</button>
                  </div>
                ))}
                <button onClick={() => setCfg(c => ({ ...c, probes: [...c.probes, { name: "", url: "" }] }))}
                  className="rounded px-1.5 py-1 text-[12px] text-primary hover:bg-accent">{t("+ 添加探针")}</button>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2 text-[13px]">
              <button onClick={() => setCfgOpen(false)} className="rounded px-3 py-1.5 text-muted-foreground hover:bg-accent">{t("取消")}</button>
              <button onClick={saveCfg} className="rounded bg-primary px-3 py-1.5 text-primary-foreground hover:opacity-90">{t("保存")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
