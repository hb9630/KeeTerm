/* 自包含基础件:cn / api / mini toast(自 ieoss @shared 剥离,零外部依赖) */
import { useEffect, useState } from "react";

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

/* 文件预览/编辑字号(编辑器 CodeArea + 文本/md 预览共用):模块级单值 store,
   localStorage 持久,分屏多面板间实时同步(useSyncExternalStore 消费) */
let ffVal = (() => { const n = parseInt(localStorage.getItem("keeterm_file_fs") || "", 10); return n >= 10 && n <= 28 ? n : 13; })();
const ffSubs = new Set<() => void>();
export const fileFs = {
  get: () => ffVal,
  set: (v: number) => {
    ffVal = Math.min(28, Math.max(10, v));
    localStorage.setItem("keeterm_file_fs", String(ffVal));
    ffSubs.forEach(f => f());
  },
  sub: (f: () => void) => { ffSubs.add(f); return () => { ffSubs.delete(f); }; },
};

/* 编辑/预览并排开关(编辑态下左编辑器右渲染):全局一份,localStorage 持久 */
let pvSplitVal = localStorage.getItem("keeterm_pv_split") === "1";
const psSubs = new Set<() => void>();
export const pvSplit = {
  get: () => pvSplitVal,
  set: (v: boolean) => { pvSplitVal = v; localStorage.setItem("keeterm_pv_split", v ? "1" : "0"); psSubs.forEach(f => f()); },
  sub: (f: () => void) => { psSubs.add(f); return () => { psSubs.delete(f); }; },
};

export async function api<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  // 相对当前页面目录:平台以 /w/{cid}/term/ 子路径反代,根绝对 "/api/..." 会丢前缀打到门户
  const rel = url.startsWith("/") ? url.slice(1) : url;
  const r = await fetch(rel, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  if (r.status === 401) {
    location.href = "./login?next=" + encodeURIComponent(location.pathname + location.search);
    throw new Error("未登录");
  }
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { try { msg = (await r.text()) || msg; } catch { /* */ } }
    throw new Error(msg);
  }
  return r.json();
}

/* mini toast:右下角浮条,3s 自消 */
let push: ((msg: string, err?: boolean) => void) | null = null;
export function toast(msg: string, err = false) {
  push?.(msg, err) ?? console.warn(err ? "ERR:" : "", msg);
}

export function Toaster() {
  const [items, setItems] = useState<{ id: number; msg: string; err?: boolean }[]>([]);
  useEffect(() => {
    push = (msg, err) => {
      const id = Date.now() + Math.random();
      setItems(v => [...v, { id, msg, err }]);
      setTimeout(() => setItems(v => v.filter(i => i.id !== id)), 3000);
    };
    return () => { push = null; };
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col gap-2">
      {items.map(i => (
        <div key={i.id} className={`rounded-md border px-3 py-2 text-[13px] shadow-lg ${i.err ? "border-red-300 bg-red-50 text-red-600" : "border-border bg-card text-foreground"}`}>
          {i.msg}
        </div>
      ))}
    </div>
  );
}
