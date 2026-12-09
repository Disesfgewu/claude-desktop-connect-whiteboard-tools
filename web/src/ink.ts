// Excalidraw 元素 → 判讀用的 InkElement；以及送出時的截圖
import { exportToCanvas, getCommonBounds } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeletedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { Annotation, InkElement, InkType, Rect } from "../../shared/types";

const INK_TYPES = new Set<InkType>(["freedraw", "line", "arrow", "rectangle", "ellipse", "diamond", "text"]);

export function toInk(els: readonly ExcalidrawElement[]): InkElement[] {
  const out: InkElement[] = [];
  for (const e of els) {
    if (e.isDeleted || !INK_TYPES.has(e.type as InkType)) continue;
    // 容器內的文字併到容器判讀
    if (e.type === "text" && e.containerId) continue;
    const ink: InkElement = {
      id: e.id,
      type: e.type as InkType,
      x: e.x,
      y: e.y,
      width: e.width,
      height: e.height,
      angle: e.angle,
      version: e.version,
      strokeColor: e.strokeColor,
    };
    if ("points" in e && e.points) ink.points = e.points.map(([x, y]) => ({ x, y }));
    if (e.type === "text") ink.text = e.text;
    if (e.boundElements?.some((b) => b.type === "text")) {
      const t = els.find((x) => x.type === "text" && x.containerId === e.id && !x.isDeleted);
      if (t && t.type === "text") ink.text = t.text;
    }
    out.push(ink);
  }
  return out;
}

export function versionsOf(els: readonly ExcalidrawElement[]): Record<string, number> {
  const v: Record<string, number> = {};
  for (const e of els) if (!e.isDeleted) v[e.id] = e.version;
  return v;
}

const PAD = 16;
const MAX_PIXELS = 12_000_000; // iPad Safari 的 canvas 面積上限約 16.7M

export interface Snapshot {
  fullPng: string;
  crops: { annotationId: string; png: string }[];
}

/** 一次輸出高解析整張圖，再從同一張 canvas 裁出各標註的局部圖 */
export async function snapshot(
  elements: readonly NonDeletedExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
  annotations: Annotation[],
): Promise<Snapshot> {
  if (!elements.length) return { fullPng: "", crops: [] };
  const [minX, minY, maxX, maxY] = getCommonBounds(elements);
  const w = maxX - minX + PAD * 2;
  const h = maxY - minY + PAD * 2;
  const scale = Math.min(2, Math.sqrt(MAX_PIXELS / (w * h)));
  const canvas = await exportToCanvas({
    elements,
    appState: { ...appState, exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: false },
    files,
    exportPadding: PAD,
    getDimensions: (cw: number, ch: number) => ({ width: cw * scale, height: ch * scale, scale }),
  });

  const fullPng = downscale(canvas, 1800);
  const crops: Snapshot["crops"] = [];
  for (const a of annotations) {
    if (!a.needsCrop && a.kind !== "circle") continue;
    const r = expand(a.bbox, 48);
    const sx = (r.x - minX + PAD) * scale;
    const sy = (r.y - minY + PAD) * scale;
    const sw = r.w * scale;
    const sh = r.h * scale;
    const k = Math.min(1, 1400 / Math.max(sw, sh));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(sw * k));
    c.height = Math.max(1, Math.round(sh * k));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
    crops.push({ annotationId: a.id, png: c.toDataURL("image/png") });
  }
  return { fullPng, crops };
}

function expand(r: Rect, p: number): Rect {
  return { x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 };
}

function downscale(src: HTMLCanvasElement, maxSide: number): string {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  if (k === 1) return src.toDataURL("image/png");
  const c = document.createElement("canvas");
  c.width = Math.round(src.width * k);
  c.height = Math.round(src.height * k);
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL("image/png");
}
