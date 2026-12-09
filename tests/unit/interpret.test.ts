import { describe, it, expect } from "vitest";
import type { InkElement, Layout, Point, Rect } from "../../shared/types";
import { distPointToSegment, inkAbsolutePoints, inkBBox, pointInPolygon, rectGap, rectUnion, segmentIntersectsRect, segmentsIntersect } from "../../shared/geometry";
import { interpret } from "../../shared/interpret";

const layout: Layout = {
  nodes: [
    { id: "A", rect: { x: 0, y: 0, w: 200, h: 80 }, shape: "rectangle" },
    { id: "B", rect: { x: 300, y: 0, w: 200, h: 80 }, shape: "rectangle" },
    { id: "C", rect: { x: 0, y: 200, w: 200, h: 80 }, shape: "rectangle" },
    { id: "D", rect: { x: 300, y: 200, w: 200, h: 80 }, shape: "rectangle" },
  ],
  edges: [
    { key: "A->B", from: "A", to: "B", points: [{ x: 200, y: 40 }, { x: 300, y: 40 }] },
    { key: "A->C", from: "A", to: "C", points: [{ x: 100, y: 80 }, { x: 100, y: 200 }] },
    { key: "B->D", from: "B", to: "D", points: [{ x: 400, y: 80 }, { x: 400, y: 200 }] },
  ],
  bands: [{ id: "band", name: "lane", rect: { x: -50, y: -50, w: 600, h: 380 } }],
  bounds: { x: -50, y: -50, w: 600, h: 380 },
};

function circle(id: string, box: Rect): InkElement {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const points = Array.from({ length: 24 }, (_, i) => {
    const theta = 2 * Math.PI * i / 24;
    return { x: cx + box.w / 2 * Math.cos(theta) - box.x, y: cy + box.h / 2 * Math.sin(theta) - box.y };
  });
  return { id, type: "freedraw", x: box.x, y: box.y, width: box.w, height: box.h, points };
}

function stroke(id: string, type: "freedraw" | "line" | "arrow", points: Point[], version = 1): InkElement {
  return { id, type, x: 0, y: 0, width: 1, height: 1, points, version };
}

function scribble(id: string, x: number, y: number): InkElement {
  return stroke(id, "freedraw", [
    { x, y }, { x: x + 18, y: y + 10 }, { x: x + 3, y: y + 20 },
    { x: x + 22, y: y + 29 }, { x: x + 5, y: y + 39 },
  ]);
}

function text(id: string, x: number, y: number, value: string): InkElement {
  return { id, type: "text", x, y, width: 60, height: 20, text: value, version: 1 };
}

describe("geometry", () => {
  it("unions rectangles and measures the Euclidean gap", () => {
    expect(rectUnion({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 5, h: 5 })).toEqual({ x: 0, y: 0, w: 25, h: 25 });
    expect(rectGap({ x: 0, y: 0, w: 10, h: 10 }, { x: 13, y: 14, w: 5, h: 5 })).toBe(5);
  });

  it("includes polygon boundaries and detects segment contact", () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon({ x: 0, y: 5 }, square)).toBe(true);
    expect(pointInPolygon({ x: 11, y: 5 }, square)).toBe(false);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
    expect(segmentIntersectsRect({ x: -1, y: 5 }, { x: 11, y: 5 }, { x: 0, y: 0, w: 10, h: 10 })).toBe(true);
    expect(distPointToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
  });

  it("converts relative ink coordinates and samples an ellipse", () => {
    expect(inkAbsolutePoints({ id: "p", type: "line", x: 10, y: 20, width: 5, height: 5, points: [{ x: 1, y: 2 }] })).toEqual([{ x: 11, y: 22 }]);
    const ellipse: InkElement = { id: "e", type: "ellipse", x: 10, y: 20, width: 40, height: 20 };
    expect(inkAbsolutePoints(ellipse)).toHaveLength(24);
    expect(inkBBox(ellipse)).toEqual({ x: 10, y: 20, w: 40, h: 20 });
  });
});

describe("interpret", () => {
  it("circles one node and circles two nodes with their edge", () => {
    const one = interpret([circle("one", { x: -25, y: -25, w: 250, h: 130 })], layout);
    expect(one[0]).toMatchObject({ kind: "circle", nodes: ["A"], confidence: 0.9 });
    const two = interpret([circle("two", { x: -30, y: -30, w: 560, h: 140 })], layout);
    expect(two[0]).toMatchObject({ kind: "circle", nodes: ["A", "B"], edges: ["A->B"] });
  });

  it("connects directed arrows and freehand lines", () => {
    const arrow = stroke("arrow", "arrow", [{ x: 100, y: 240 }, { x: 400, y: 40 }]);
    const line = stroke("line", "freedraw", [{ x: 400, y: 240 }, { x: 100, y: 40 }]);
    const result = interpret([line, arrow], layout);
    expect(result.find(a => a.id === "a-arrow")).toMatchObject({ kind: "connect", from: "C", to: "B", nodes: ["B", "C"], confidence: 0.9 });
    expect(result.find(a => a.id === "a-line")).toMatchObject({ kind: "connect", from: "D", to: "A", nodes: ["A", "D"], confidence: 0.7 });
  });

  it("strikes through a node", () => {
    const result = interpret([stroke("strike", "line", [{ x: 270, y: 40 }, { x: 530, y: 50 }])], layout);
    expect(result[0]).toMatchObject({ kind: "strike", nodes: ["B"], confidence: 0.75 });
  });

  it("creates a new node in empty space and absorbs text inside", () => {
    const box: InkElement = { id: "box", type: "rectangle", x: 700, y: 0, width: 180, height: 100 };
    const result = interpret([text("label", 730, 30, "proposal"), box], layout);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "new-node", elementIds: ["box", "label"], text: "proposal", needsCrop: true });
  });

  it("merges nearby handwriting into a circle and anchors other scribbles", () => {
    const result = interpret([
      circle("ring", { x: -25, y: -25, w: 250, h: 130 }),
      scribble("adjacent", 235, 10), scribble("near", 520, 220), scribble("far", 850, 500),
    ], layout);
    expect(result.find(a => a.id === "a-adjacent")).toMatchObject({ kind: "circle", elementIds: ["adjacent", "ring"], needsCrop: true });
    expect(result.find(a => a.id === "a-near")).toMatchObject({ kind: "mark", nodes: ["D"], needsCrop: true });
    expect(result.find(a => a.id === "a-far")).toMatchObject({ kind: "note", nodes: [], needsCrop: true });
  });

  it("anchors standalone text to a nearby node without a crop", () => {
    expect(interpret([text("t", 215, 90, "hello")], layout)[0]).toMatchObject({ kind: "note", nodes: ["A"], text: "hello", confidence: 0.9, needsCrop: false });
  });

  it("tracks versions, ignores deleted and tiny elements, and sorts by position", () => {
    const top = text("top", 800, -100, "top");
    const bottom = text("bottom", 800, 500, "bottom");
    const deleted = { ...scribble("deleted", 10, 10), isDeleted: true };
    const tiny: InkElement = { id: "tiny", type: "rectangle", x: 900, y: 0, width: 2, height: 2 };
    const result = interpret([bottom, tiny, deleted, top], layout, { previousVersions: { top: 1, bottom: 1 } });
    expect(result.map(a => a.id)).toEqual(["a-top", "a-bottom"]);
    expect(result.map(a => a.isNew)).toEqual([false, false]);
    expect(interpret([top], layout, { previousVersions: { top: 2 } })[0].isNew).toBe(true);
    expect(interpret([top], layout)[0].isNew).toBe(true);
  });

  it("recognizes ellipse enclosures and partial closed overlaps", () => {
    const ellipse: InkElement = { id: "ellipse", type: "ellipse", x: -25, y: -25, width: 250, height: 130 };
    expect(interpret([ellipse], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A"] });
    const partial: InkElement = { id: "partial", type: "rectangle", x: 185, y: 20, width: 35, height: 40 };
    expect(interpret([partial], layout)[0]).toMatchObject({ kind: "mark", nodes: ["A"], needsCrop: true });
  });

  it("treats small closed handwriting strokes (e.g. 口) as handwriting, not new nodes", () => {
    const kou = circle("kou", { x: 820, y: 400, w: 40, h: 40 });
    const result = interpret([kou, scribble("kou2", 870, 400)], layout);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "note", needsCrop: true, elementIds: ["kou", "kou2"] });
  });

  it("does not turn handwriting in the gap between adjacent nodes into a connect", () => {
    // 實際版面相鄰節點間距約 60px
    const tight: Layout = {
      ...layout,
      nodes: [
        { id: "L", rect: { x: 0, y: 0, w: 230, h: 88 }, shape: "rectangle" },
        { id: "R", rect: { x: 290, y: 0, w: 230, h: 88 }, shape: "rectangle" },
      ],
      edges: [],
    };
    const tick = stroke("tick", "freedraw", [{ x: 245, y: 30 }, { x: 255, y: 45 }, { x: 270, y: 40 }, { x: 278, y: 35 }]);
    const result = interpret([tick], tight);
    expect(result[0].kind).not.toBe("connect");
    const arrow = stroke("arrow", "arrow", [{ x: 220, y: 40 }, { x: 300, y: 40 }]);
    expect(interpret([arrow], tight)[0]).toMatchObject({ kind: "connect", from: "L", to: "R" });
  });

  it("merges hand-drawn arrowheads and labels into the nearby connect stroke", () => {
    const line = stroke("line", "freedraw", [{ x: 100, y: 285 }, { x: 250, y: 330 }, { x: 400, y: 285 }]);
    const head = stroke("head", "freedraw", [{ x: 380, y: 300 }, { x: 395, y: 290 }, { x: 385, y: 310 }]);
    const label = text("lbl", 230, 340, "F19");
    const result = interpret([line, head, label], layout);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "connect", from: "C", to: "D", text: "F19", needsCrop: true });
    expect(result[0].elementIds).toEqual(["head", "lbl", "line"]);
  });

  it("keeps the label typed inside a shape or on an arrow (Excalidraw bound text)", () => {
    const box: InkElement = { id: "box", type: "rectangle", x: 700, y: 400, width: 160, height: 80, text: "去重關卡" };
    const note = text("n", 880, 410, "補充");
    const r = interpret([box, note], layout);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "new-node", text: "去重關卡\n補充" });
    const arrow: InkElement = { ...stroke("arr", "arrow", [{ x: 100, y: 240 }, { x: 400, y: 240 }]), text: "F19" };
    expect(interpret([arrow], layout)[0]).toMatchObject({ kind: "connect", from: "C", to: "D", text: "F19" });
    const ring: InkElement = { ...circle("ring", { x: -25, y: -25, w: 250, h: 130 }), type: "ellipse", text: "合併？" };
    expect(interpret([ring], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A"], text: "合併？" });
  });
});
