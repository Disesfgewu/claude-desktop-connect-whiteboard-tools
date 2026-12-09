// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { computeLayout } from "../../shared/layout";
import { interpret } from "../../shared/interpret";

vi.mock("@excalidraw/excalidraw", async () => {
  const { TextEncoder, TextDecoder } = await import("node:util");
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("TextEncoder", TextEncoder);
  vi.stubGlobal("TextDecoder", TextDecoder);
  const { build } = await import("esbuild");
  const result = await build({ stdin: { contents: 'export { convertToExcalidrawElements, exportToCanvas, getCommonBounds } from "@excalidraw/excalidraw";', resolveDir: process.cwd(), sourcefile: "excalidraw-test-entry.ts" }, bundle: true, platform: "browser", format: "esm", write: false, minify: true, loader: { ".css": "empty", ".woff2": "dataurl", ".svg": "dataurl" } });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
});

vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("FontFace", class { load() { return Promise.resolve(this); } });
HTMLCanvasElement.prototype.getContext = (() => ({ filter: "none", measureText: (s: string) => ({ width: s.length * 8 }), canvas: { width: 1, height: 1 } })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

const { toInk, versionsOf } = await import("../../web/src/ink");
const { buildArch } = await import("../../web/src/arch");
const el = (id: string, type: string, extra: Record<string, unknown> = {}) => ({
  id, type, x: 10, y: 20, width: 80, height: 50, angle: 0.25,
  version: 3, strokeColor: "#123456", isDeleted: false, ...extra,
}) as unknown as ExcalidrawElement;

describe("toInk", () => {
  it.each(["image", "frame", "embeddable", "selection", "magicframe", "iframe"])("skips unsupported %s", type => {
    expect(toInk([el("x", type)])).toEqual([]);
  });
  it("skips deleted elements", () => expect(toInk([el("x", "rectangle", { isDeleted: true })])).toEqual([]));

  it.each(["rectangle", "ellipse", "diamond"])("keeps %s geometry and metadata", type => {
    expect(toInk([el("shape", type)])).toEqual([{
      id: "shape", type, x: 10, y: 20, width: 80, height: 50,
      angle: 0.25, version: 3, strokeColor: "#123456",
    }]);
  });

  it.each(["freedraw", "line", "arrow"])("converts %s point tuples", type => {
    const ink = toInk([el("p", type, { points: [[0, 0], [9, -2], [20, 5]] })])[0];
    expect(ink.points).toEqual([{ x: 0, y: 0 }, { x: 9, y: -2 }, { x: 20, y: 5 }]);
  });

  it("keeps standalone text", () => {
    expect(toInk([el("txt", "text", { text: "hello" })])[0].text).toBe("hello");
  });

  it("absorbs bound text into the container", () => {
    const box = el("box", "rectangle", { boundElements: [{ id: "label", type: "text" }] });
    const text = el("label", "text", { containerId: "box", text: "inside" });
    expect(toInk([box, text])).toEqual([{ id: "box", type: "rectangle", x: 10, y: 20, width: 80, height: 50, angle: 0.25, version: 3, strokeColor: "#123456", text: "inside" }]);
  });

  it("ignores deleted bound text", () => {
    const box = el("box", "rectangle", { boundElements: [{ id: "label", type: "text" }] });
    const text = el("label", "text", { containerId: "box", text: "old", isDeleted: true });
    expect(toInk([box, text])[0].text).toBeUndefined();
  });

  it("finds live text when an old bound text precedes it", () => {
    const box = el("box", "rectangle", { boundElements: [{ id: "old", type: "text" }, { id: "new", type: "text" }] });
    const old = el("old", "text", { containerId: "box", text: "old", isDeleted: true });
    const fresh = el("new", "text", { containerId: "box", text: "new" });
    expect(toInk([box, old, fresh])[0].text).toBe("new");
  });

  it("converts generated arch elements too; callers filter those", () => {
    const elements = buildArch({ bands: [], nodes: [{ id: "a", title: "A" }], edges: [] }).elements;
    const ink = toInk(elements);
    expect(ink.some(e => e.id === "arch:node:a")).toBe(true);
  });

  it("recognizes a freedraw ring around a laid-out node", () => {
    const layout = computeLayout({ bands: [], nodes: [{ id: "a", title: "A" }], edges: [] });
    const r = layout.nodes[0].rect;
    const x = r.x - 20, y = r.y - 20, w = r.w + 40, h = r.h + 40;
    const ring = el("ring", "freedraw", { x, y, width: w, height: h,
      points: [[0, 0], [w / 2, 0], [w, 0], [w, h / 2], [w, h], [w / 2, h], [0, h], [0, h / 2], [0, 0]],
    });
    const annotations = interpret(toInk([ring]), layout);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toMatchObject({ kind: "circle", nodes: ["a"], elementIds: ["ring"] });
  });
});

describe("versionsOf", () => {
  it("excludes deleted elements", () => expect(versionsOf([el("gone", "text", { isDeleted: true })])).toEqual({}));
  it("includes unsupported types", () => expect(versionsOf([el("image", "image", { version: 7 })])).toEqual({ image: 7 }));
  it("includes text bound to a container", () => expect(versionsOf([el("label", "text", { containerId: "box", version: 8 })])).toEqual({ label: 8 }));
  it("records the version for every live element", () => expect(versionsOf([el("a", "line"), el("b", "rectangle", { version: 9 })])).toEqual({ a: 3, b: 9 }));
});
