// 架構模型 → Excalidraw 架構層元素（鎖定、帶 customData）
import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { computeLayout } from "../../shared/layout";
import type { ArchModel, Layout } from "../../shared/types";

type Skeleton = Parameters<typeof convertToExcalidrawElements>[0] extends (infer T)[] | null ? T : never;

export const ARCH_PREFIX = "arch:";
export const HELVETICA = 2;

const KIND_STYLE: Record<string, { bg: string; stroke: string; width?: number; dash?: "dashed" | "dotted" }> = {
  process: { bg: "#ffffff", stroke: "#343a40" },
  decision: { bg: "#fff9db", stroke: "#e67700" },
  terminal: { bg: "#f1f3f5", stroke: "#495057" },
  prefetch: { bg: "#e7f5ff", stroke: "#1971c2", dash: "dashed" },
  secure: { bg: "#fff0f6", stroke: "#c2255c", width: 2.5 },
};

const EDGE_STYLE: Record<string, { stroke: string; dash?: "dashed" | "dotted" }> = {
  main: { stroke: "#495057" },
  pf: { stroke: "#1971c2", dash: "dashed" },
  hit: { stroke: "#2f9e44", dash: "dashed" },
  fb: { stroke: "#e8590c", dash: "dotted" },
  dashed: { stroke: "#495057", dash: "dashed" },
};

const BAND_BG = ["#f8f9fa", "#f3f0ff", "#ebfbee", "#fff4e6", "#e7f5ff", "#fff5f5", "#f8f0fc", "#f4fce3"];

export function isArch(el: { id: string; customData?: Record<string, unknown> }): boolean {
  return el.id.startsWith(ARCH_PREFIX) || el.customData?.layer === "arch";
}

export function buildArch(model: ArchModel): { layout: Layout; elements: ExcalidrawElement[] } {
  const layout = computeLayout(model);
  const sk: Skeleton[] = [];
  const nodeById = new Map(model.nodes.map((n) => [n.id, n]));

  layout.bands.forEach((b, i) => {
    sk.push({
      type: "rectangle",
      id: `${ARCH_PREFIX}band:${b.id}`,
      x: b.rect.x,
      y: b.rect.y,
      width: b.rect.w,
      height: b.rect.h,
      backgroundColor: BAND_BG[i % BAND_BG.length],
      strokeColor: "#dee2e6",
      fillStyle: "solid",
      roughness: 0,
      strokeWidth: 1,
      roundness: { type: 3 },
      customData: { layer: "arch", role: "band", bandId: b.id },
    } as Skeleton);
    if (b.id || b.name) {
      sk.push({
        type: "text",
        id: `${ARCH_PREFIX}bandlabel:${b.id}`,
        x: b.rect.x + 16,
        y: b.rect.y + 14,
        text: wrap(b.id && b.name !== b.id ? `${b.id}  ${b.name}` : b.name, 9),
        fontSize: 18,
        fontFamily: HELVETICA,
        strokeColor: "#868e96",
        customData: { layer: "arch", role: "band-label", bandId: b.id },
      } as Skeleton);
    }
  });

  for (const n of layout.nodes) {
    const node = nodeById.get(n.id)!;
    const st = KIND_STYLE[node.kind ?? "process"] ?? KIND_STYLE.process;
    const meta = [n.id, node.owner].filter(Boolean).join(" · ");
    sk.push({
      type: n.shape,
      id: `${ARCH_PREFIX}node:${n.id}`,
      x: n.rect.x,
      y: n.rect.y,
      width: n.rect.w,
      height: n.rect.h,
      backgroundColor: st.bg,
      strokeColor: st.stroke,
      strokeWidth: st.width ?? 1.5,
      strokeStyle: st.dash ?? "solid",
      fillStyle: "solid",
      roughness: 0,
      roundness: n.shape === "rectangle" ? { type: 3 } : null,
      customData: { layer: "arch", role: "node", nodeId: n.id },
      label: {
        text: `${wrap(node.title, n.shape === "diamond" ? 8 : 12)}\n${meta}`,
        fontSize: 15,
        fontFamily: HELVETICA,
        strokeColor: "#212529",
      },
    } as Skeleton);
  }

  for (const e of layout.edges) {
    const st = EDGE_STYLE[e.type ?? "main"] ?? EDGE_STYLE.main;
    const [p0] = e.points;
    sk.push({
      type: "arrow",
      id: `${ARCH_PREFIX}edge:${e.key}`,
      x: p0.x,
      y: p0.y,
      points: e.points.map((p) => [p.x - p0.x, p.y - p0.y]),
      strokeColor: st.stroke,
      strokeStyle: st.dash ?? "solid",
      strokeWidth: 1.5,
      roughness: 0,
      endArrowhead: "arrow",
      customData: { layer: "arch", role: "edge", edgeKey: e.key, from: e.from, to: e.to },
      ...(e.label
        ? { label: { text: wrap(e.label, 10), fontSize: 12, fontFamily: HELVETICA, strokeColor: st.stroke } }
        : {}),
    } as Skeleton);
  }

  const els = convertToExcalidrawElements(sk, { regenerateIds: false });
  // 容器內的文字標籤：改成由父元素推得的固定 id（每次產生都相同），並鎖定、帶同一個 customData
  const byId = new Map(els.map((e) => [e.id, e]));
  const rename = new Map<string, string>();
  for (const e of els) {
    if (e.type === "text" && e.containerId) rename.set(e.id, `${e.containerId}:label`);
  }
  const out = els.map((e) => {
    const parent = "containerId" in e && e.containerId ? byId.get(e.containerId) : undefined;
    const customData = { ...(parent?.customData ?? {}), ...(e.customData ?? {}), layer: "arch" };
    const boundElements = e.boundElements?.map((b) => ({ ...b, id: rename.get(b.id) ?? b.id })) ?? e.boundElements;
    return { ...e, id: rename.get(e.id) ?? e.id, boundElements, locked: true, customData } as ExcalidrawElement;
  });
  return { layout, elements: out };
}

/** 依字數斷行（中文一字算一格，英數算半格） */
export function wrap(s: string, maxCells: number): string {
  const out: string[] = [];
  let line = "";
  let cells = 0;
  for (const ch of s) {
    const w = /[\u0000-\u00ff]/.test(ch) ? 0.5 : 1;
    if (cells + w > maxCells && line) {
      out.push(line);
      line = "";
      cells = 0;
    }
    line += ch;
    cells += w;
  }
  if (line) out.push(line);
  return out.join("\n");
}
