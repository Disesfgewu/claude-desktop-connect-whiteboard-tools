// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import type { ArchModel } from "../../shared/types";
import { computeLayout } from "../../shared/layout";

vi.mock("@excalidraw/excalidraw", async () => {
  const { TextEncoder, TextDecoder } = await import("node:util");
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("TextEncoder", TextEncoder);
  vi.stubGlobal("TextDecoder", TextDecoder);
  const { build } = await import("esbuild");
  const result = await build({ stdin: { contents: 'export { convertToExcalidrawElements } from "@excalidraw/excalidraw";', resolveDir: process.cwd(), sourcefile: "excalidraw-test-entry.ts" }, bundle: true, platform: "browser", format: "esm", write: false, minify: true, loader: { ".css": "empty", ".woff2": "dataurl", ".svg": "dataurl" } });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
});

vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("FontFace", class { load() { return Promise.resolve(this); } });
HTMLCanvasElement.prototype.getContext = (() => ({ filter: "none", measureText: (s: string) => ({ width: s.length * 8 }), canvas: { width: 1, height: 1 } })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

const { buildArch, isArch, wrap } = await import("../../web/src/arch");
const model: ArchModel = {
  bands: [{ id: "B1", name: "Planning" }, { id: "B2", name: "B2" }],
  nodes: [
    { id: "a", title: "Start", band: "B1", kind: "process", owner: "Alice" },
    { id: "b", title: "Choose", band: "B1", kind: "decision" },
    { id: "c", title: "End", band: "B2", kind: "terminal" },
    { id: "d", title: "Other", band: "B2", kind: "unknown" },
  ],
  edges: [
    { from: "a", to: "b", type: "main", label: "next" },
    { from: "b", to: "c", type: "pf", label: "prefetch" },
    { from: "a", to: "c", type: "hit" },
    { from: "c", to: "d", type: "fb" },
    { from: "d", to: "a", type: "dashed" },
    { from: "a", to: "b", type: "custom" },
  ],
};

describe("buildArch", () => {
  it("makes every element locked and tagged, including bound labels", () => {
    const { elements } = buildArch(model);
    expect(elements.length).toBeGreaterThan(model.nodes.length + model.edges.length + model.bands.length);
    for (const e of elements) {
      expect(e.locked).toBe(true);
      expect(e.customData?.layer).toBe("arch");
      expect(isArch(e)).toBe(true);
    }
    expect(elements.filter(e => e.type === "text" && e.containerId).length).toBeGreaterThan(0);
  });

  it.each(["B1", "B2"])("uses the band id and metadata for %s", id => {
    const e = buildArch(model).elements.find(e => e.id === `arch:band:${id}`)!;
    expect(e.type).toBe("rectangle");
    expect(e.customData).toMatchObject({ layer: "arch", role: "band", bandId: id });
  });

  it.each(["a", "b", "c", "d"])("uses the layout geometry and node metadata for %s", id => {
    const { elements } = buildArch(model);
    const e = elements.find(e => e.id === `arch:node:${id}`)!;
    const n = computeLayout(model).nodes.find(n => n.id === id)!;
    expect([e.x, e.y, e.width, e.height]).toEqual([n.rect.x, n.rect.y, n.rect.w, n.rect.h]);
    expect(e.type).toBe(n.shape);
    expect(e.customData).toMatchObject({ layer: "arch", role: "node", nodeId: id });
  });

  it.each([["a", "rectangle"], ["b", "diamond"], ["c", "ellipse"], ["d", "rectangle"]])("maps %s to %s", (id, shape) => {
    expect(buildArch(model).elements.find(e => e.id === `arch:node:${id}`)?.type).toBe(shape);
  });

  it.each(["main", "pf", "hit", "fb", "dashed", "custom"])("preserves edge geometry and styling for %s", type => {
    const index = model.edges.findIndex(e => e.type === type);
    const edge = computeLayout(model).edges[index];
    const e = buildArch(model).elements.find(e => e.id === `arch:edge:${edge.key}`)!;
    expect(e.type).toBe("arrow");
    if (e.type !== "arrow") return;
    expect(e.customData).toMatchObject({ layer: "arch", role: "edge", edgeKey: edge.key, from: edge.from, to: edge.to });
    expect(e.endArrowhead).toBe("arrow");
    const actual = e.points.map(([x, y]) => ({ x: e.x + x, y: e.y + y }));
    expect(actual).toHaveLength(edge.points.length);
    actual.forEach((point, i) => {
      expect(Math.abs(point.x - edge.points[i].x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(point.y - edge.points[i].y)).toBeLessThanOrEqual(0.5);
    });
    expect(e.strokeStyle).toBe(({ pf: "dashed", hit: "dashed", fb: "dotted", dashed: "dashed" } as Record<string, string>)[type] ?? "solid");
  });

  it.each(["next", "prefetch"])("adds bound text for edge label %s", label => {
    const edge = computeLayout(model).edges.find(e => e.label === label)!;
    const elements = buildArch(model).elements;
    const arrow = elements.find(e => e.id === `arch:edge:${edge.key}`)!;
    const text = elements.find(e => e.type === "text" && e.containerId === arrow.id);
    expect(text?.type).toBe("text");
    if (text?.type === "text") expect(text.text).toBe(label);
  });

  it("returns no elements for an empty model", () => {
    expect(buildArch({ bands: [], nodes: [], edges: [] }).elements).toEqual([]);
  });

  it("creates a band for nodes without declared bands", () => {
    const r = buildArch({ bands: [], nodes: [{ id: "solo", title: "Solo" }], edges: [] });
    expect(r.layout.bands).toHaveLength(1);
    expect(r.elements.some(e => e.id === "arch:node:solo")).toBe(true);
  });

  it("shows both band id and name when they differ", () => {
    const text = buildArch(model).elements.find(e => e.id === "arch:bandlabel:B1");
    expect(text?.type).toBe("text");
    if (text?.type === "text") expect(text.text.replaceAll("\n", "")).toContain("B1  Planning");
  });

  it("does not repeat band id when id equals name", () => {
    const text = buildArch(model).elements.find(e => e.id === "arch:bandlabel:B2");
    expect(text?.type).toBe("text");
    if (text?.type === "text") expect(text.text).toBe("B2");
  });

  it("passes HTML looking titles through as literal text", () => {
    const title = "<img src=x onerror=alert(1)>";
    const m: ArchModel = { bands: [], nodes: [{ id: "html", title }], edges: [] };
    const labels = buildArch(m).elements.filter(e => e.type === "text" && e.containerId === "arch:node:html");
    expect(labels).toHaveLength(1);
    expect(labels[0].type === "text" && labels[0].text.replaceAll("\n", "")).toContain(title);
  });

  it("is deterministic apart from Excalidraw random fields", () => {
    const pick = () => buildArch(model).elements.map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, width: e.width, height: e.height, customData: e.customData, points: "points" in e ? e.points : undefined }));
    expect(pick()).toEqual(pick());
  });

  it("builds a 56-node, 60-edge model within one second", () => {
    const bands = Array.from({ length: 8 }, (_, i) => ({ id: `band${i}`, name: `Band ${i}` }));
    const nodes = Array.from({ length: 56 }, (_, i) => ({ id: `n${i}`, title: `Node ${i}`, band: `band${Math.floor(i / 7)}` }));
    const edges = Array.from({ length: 60 }, (_, i) => ({ from: `n${i % 56}`, to: `n${(i + 1) % 56}` }));
    const start = performance.now();
    const r = buildArch({ bands, nodes, edges });
    expect(r.layout.nodes).toHaveLength(56);
    expect(r.layout.edges).toHaveLength(60);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("isArch", () => {
  it("recognizes prefix", () => expect(isArch({ id: "arch:whatever" })).toBe(true));
  it("recognizes metadata", () => expect(isArch({ id: "user", customData: { layer: "arch" } })).toBe(true));
  it("rejects user element", () => expect(isArch({ id: "user", customData: { layer: "ink" } })).toBe(false));
  it("rejects a similar prefix", () => expect(isArch({ id: "architecture:1" })).toBe(false));
});

describe("wrap", () => {
  it.each([
    ["", 4, ""], ["中文", 2, "中文"], ["中文", 1, "中\n文"],
    ["abcd", 2, "abcd"], ["abcde", 2, "abcd\ne"],
    ["中ab", 2, "中ab"], ["中abc", 2, "中ab\nc"],
    ["longword", 1, "lo\nng\nwo\nrd"],
    ["😀😀", 1, "😀\n😀"], ["😀a", 0.5, "😀\na"],
  ])("wraps %j at %d cells", (input, cells, expected) => {
    expect(wrap(input, cells)).toBe(expected);
  });
});
