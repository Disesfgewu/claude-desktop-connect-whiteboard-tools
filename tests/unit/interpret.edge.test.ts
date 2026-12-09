import { describe, it, expect } from "vitest";
import type { InkElement, Layout, Point, Rect } from "../../shared/types";
import { ATTACH_GAP, CLUSTER_GAP, interpret, NEW_NODE_MIN, SNAP } from "../../shared/interpret";

const p = (x: number, y: number): Point => ({ x, y });
const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const empty: Layout = { nodes: [], edges: [], bands: [], bounds: r(0, 0, 1000, 1000) };
const layout: Layout = {
  ...empty,
  nodes: [
    { id: "A", rect: r(0, 0, 200, 80), shape: "rectangle" },
    { id: "B", rect: r(300, 0, 200, 80), shape: "rectangle" },
    { id: "C", rect: r(0, 200, 200, 80), shape: "rectangle" },
    { id: "D", rect: r(300, 200, 200, 80), shape: "rectangle" },
  ],
  edges: [
    { key: "A->B", from: "A", to: "B", points: [p(200, 40), p(300, 40)] },
    { key: "A->C", from: "A", to: "C", points: [p(100, 80), p(100, 200)] },
  ],
};
const shape = (id: string, type: "rectangle" | "ellipse" | "diamond", box: Rect, version = 1): InkElement =>
  ({ id, type, x: box.x, y: box.y, width: box.w, height: box.h, version });
const stroke = (id: string, type: "freedraw" | "line" | "arrow", points: Point[], version = 1): InkElement =>
  ({ id, type, x: 0, y: 0, width: 1, height: 1, points, version });
const label = (id: string, x: number, y: number, value: string, width = 60, height = 20): InkElement =>
  ({ id, type: "text", x, y, width, height, text: value, version: 1 });
function ring(id: string, box: Rect, count = 48, clockwise = true, extraTurn = 0): InkElement {
  const direction = clockwise ? 1 : -1;
  const points = Array.from({ length: count + 1 }, (_, i) => {
    const angle = direction * (2 * Math.PI + extraTurn) * i / count;
    return p(box.x + box.w / 2 + box.w / 2 * Math.cos(angle), box.y + box.h / 2 + box.h / 2 * Math.sin(angle));
  });
  return stroke(id, "freedraw", points);
}
const mark = (id: string, x: number, y: number): InkElement =>
  stroke(id, "freedraw", [p(x, y), p(x + 14, y + 12), p(x + 2, y + 24), p(x + 17, y + 34)]);
function grid(rows: number, cols: number): Layout {
  return {
    ...empty,
    nodes: Array.from({ length: rows * cols }, (_, i) => ({
      id: `N${i}`, rect: r((i % cols) * 290, Math.floor(i / cols) * 150, 230, 88), shape: "rectangle" as const,
    })),
    bounds: r(0, 0, cols * 290, rows * 150),
  };
}

describe("empty inputs and safe ink filtering", () => {
  it("returns no annotations for empty ink", () => expect(interpret([], layout)).toEqual([]));
  it("returns no annotations for empty ink and empty layout", () => expect(interpret([], empty)).toEqual([]));
  it.each(["freedraw", "line", "arrow"] as const)("handles %s against an empty layout", type => {
    const result = interpret([stroke(type, type, [p(500, 500), p(550, 520)])], empty);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "note", nodes: [], edges: [] });
  });
  it.each(["rectangle", "ellipse", "diamond"] as const)("makes an empty-space %s a new node", type => {
    expect(interpret([shape(type, type, r(500, 500, 120, 100))], empty)[0]).toMatchObject({ kind: "new-node", nodes: [] });
  });
  it("keeps standalone text as an unanchored note", () => {
    expect(interpret([label("t", 500, 500, "hello")], empty)[0]).toMatchObject({ kind: "note", text: "hello", needsCrop: false });
  });
  it("ignores a one-point freehand stroke", () => expect(interpret([stroke("dot", "freedraw", [p(5, 5)])], empty)).toEqual([]));
  it("ignores a 2 by 2 dot", () => expect(interpret([shape("dot", "ellipse", r(500, 500, 2, 2))], empty)).toEqual([]));
  it("ignores a zero-size rectangle", () => expect(interpret([shape("zero", "rectangle", r(500, 500, 0, 0))], empty)).toEqual([]));
  it("keeps a long perfectly horizontal arrow", () => {
    expect(interpret([stroke("flat", "arrow", [p(500, 500), p(650, 500)])], empty)).toHaveLength(1);
  });
  it("ignores deleted elements even when they touch a live cluster", () => {
    const deleted = { ...mark("deleted", 515, 500), isDeleted: true };
    expect(interpret([mark("live", 500, 500), deleted], empty)[0].elementIds).toEqual(["live"]);
  });
  it("does not throw for NaN coordinates", () => expect(() => interpret([stroke("nan", "freedraw", [p(0, 0), p(NaN, 4)])], layout)).not.toThrow());
  it("does not throw for infinite coordinates", () => expect(() => interpret([stroke("inf", "arrow", [p(0, 0), p(Infinity, 4)])], layout)).not.toThrow());
});

describe("deterministic annotation identity and versions", () => {
  it("returns the same annotations for seeded input permutations", () => {
    const mixed = [
      ring("ringA", r(-25, -25, 250, 130)), ring("ringB", r(275, -25, 250, 130)),
      stroke("arrow1", "arrow", [p(100, 240), p(400, 240)]),
      stroke("arrow2", "arrow", [p(400, 40), p(100, 240)]),
      mark("m1", 850, 400), mark("m2", 865, 410),
      label("t1", 920, 10, "one"), label("t2", 920, 50, "two"),
      shape("box1", "rectangle", r(900, 0, 120, 100)),
      shape("box2", "diamond", r(900, 200, 120, 100)),
    ];
    const expected = interpret(mixed, layout);
    let seed = 123456789;
    const rand = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32);
    for (let attempt = 0; attempt < 8; attempt++) {
      const shuffled = [...mixed];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      expect(interpret(shuffled, layout)).toEqual(expected);
    }
  });
  it("uses the smallest merged element ID for the annotation ID", () => {
    const result = interpret([ring("z-ring", r(-25, -25, 250, 130)), mark("a-ink", 230, 110)], layout);
    expect(result[0]).toMatchObject({ id: "a-a-ink", elementIds: ["a-ink", "z-ring"] });
  });
  it("sorts and deduplicates node and edge IDs", () => {
    const repeated: Layout = {
      ...layout,
      nodes: [layout.nodes[1], layout.nodes[0], layout.nodes[0]],
      edges: [layout.edges[0], layout.edges[0]],
    };
    const result = interpret([shape("wide", "rectangle", r(-20, -20, 540, 120))], repeated);
    expect(result[0]).toMatchObject({ nodes: ["A", "B"], edges: ["A->B"] });
  });
  it("marks a merged annotation new when only one constituent changed", () => {
    const result = interpret([ring("old", r(-25, -25, 250, 130)), mark("new", 230, 110)], layout,
      { previousVersions: { old: 1 } });
    expect(result[0]).toMatchObject({ elementIds: ["new", "old"], isNew: true });
  });
  it("treats every element as new with an empty previousVersions object", () => {
    expect(interpret([label("t", 800, 500, "x")], layout, { previousVersions: {} })[0].isNew).toBe(true);
  });
  it("marks a fully unchanged merged annotation old", () => {
    const result = interpret([ring("old", r(-25, -25, 250, 130)), mark("ink", 230, 110)], layout,
      { previousVersions: { old: 1, ink: 1 } });
    expect(result[0].isNew).toBe(false);
  });
});

describe("circles around real architecture shapes", () => {
  it("recognizes an overshooting closed circle", () => {
    expect(interpret([ring("over", r(-25, -25, 250, 130), 90, true, 0.5)], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A"] });
  });
  it("recognizes a counter-clockwise circle", () => {
    expect(interpret([ring("ccw", r(-25, -25, 250, 130), 48, false)], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A"] });
  });
  it("recognizes a 500-point noisy-tablet scale circle", () => {
    expect(interpret([ring("dense", r(-25, -25, 250, 130), 500)], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A"] });
  });
  it("circles a diamond layout node", () => {
    const diamonds: Layout = { ...empty, nodes: [{ id: "decision", shape: "diamond", rect: r(0, 0, 230, 116) }] };
    expect(interpret([ring("diamond", r(-30, -30, 290, 176))], diamonds)[0]).toMatchObject({ kind: "circle", nodes: ["decision"] });
  });
  it("circles three nodes in one row", () => {
    const row = grid(1, 3);
    expect(interpret([shape("wide", "rectangle", r(-20, -20, 830, 128))], row)[0]).toMatchObject({ kind: "circle", nodes: ["N0", "N1", "N2"] });
  });
  it("circles all nodes with a huge enclosure", () => {
    expect(interpret([shape("all", "rectangle", r(-40, -40, 600, 380))], layout)[0]).toMatchObject({ kind: "circle", nodes: ["A", "B", "C", "D"] });
  });
  it("circles only an edge midpoint in the gap", () => {
    const result = interpret([shape("edge", "ellipse", r(230, 15, 40, 50))], layout);
    expect(result[0]).toMatchObject({ kind: "circle", nodes: [], edges: ["A->B"] });
  });
  it("does not call a visibly open circle closed", () => {
    const box = r(700, 400, 100, 100);
    const points = Array.from({ length: 129 }, (_, i) => {
      const angle = (2 * Math.PI - 0.74) * i / 128;
      return p(box.x + 50 + 50 * Math.cos(angle), box.y + 50 + 50 * Math.sin(angle));
    });
    expect(interpret([stroke("open", "freedraw", points)], empty)[0].kind).not.toBe("new-node");
  });
});

describe("connecting and striking nodes", () => {
  it("does not connect a node to itself", () => {
    expect(interpret([stroke("loop", "arrow", [p(30, 30), p(180, 50)])], layout)[0].kind).not.toBe("connect");
  });
  it("does not connect two empty-space endpoints", () => {
    expect(interpret([stroke("empty", "arrow", [p(700, 500), p(850, 550)])], layout)[0].kind).not.toBe("connect");
  });
  it("does not snap a start just beyond SNAP", () => {
    const result = interpret([stroke("outside", "arrow", [p(200 + SNAP + 0.1, 40), p(400, 40)])], layout);
    expect(result[0].kind).not.toBe("connect");
  });
  it("chooses the nearer center where enlarged node boxes overlap", () => {
    const overlap: Layout = { ...empty, nodes: [
      { id: "A", rect: r(0, 0, 200, 80), shape: "rectangle" },
      { id: "B", rect: r(230, 0, 200, 80), shape: "rectangle" },
      { id: "C", rect: r(500, 0, 200, 80), shape: "rectangle" },
    ] };
    expect(interpret([stroke("nearB", "arrow", [p(219, 40), p(600, 40)])], overlap)[0]).toMatchObject({ kind: "connect", from: "B", to: "C" });
  });
  it("connects a wobbly freehand line", () => {
    expect(interpret([stroke("wobble", "freedraw", [p(100, 40), p(170, 48), p(240, 30), p(330, 45), p(400, 40)])], layout)[0])
      .toMatchObject({ kind: "connect", from: "A", to: "B" });
  });
  it("reverses from and to with pen direction", () => {
    expect(interpret([stroke("reverse", "arrow", [p(400, 40), p(100, 40)])], layout)[0]).toMatchObject({ from: "B", to: "A" });
  });
  it("connects diagonal nodes", () => {
    expect(interpret([stroke("diagonal", "arrow", [p(100, 40), p(400, 240)])], layout)[0]).toMatchObject({ kind: "connect", from: "A", to: "D" });
  });
  it("strikes horizontally through one node", () => {
    expect(interpret([stroke("strike", "line", [p(270, 40), p(530, 40)])], layout)[0]).toMatchObject({ kind: "strike", nodes: ["B"] });
  });
  it("strikes through two nodes", () => {
    expect(interpret([stroke("both", "line", [p(-30, 40), p(530, 40)])], layout)[0]).toMatchObject({ kind: "strike", nodes: ["A", "B"] });
  });
  it("treats a zig-zag scribble across a node as a mark", () => {
    const result = interpret([stroke("zigzag", "freedraw", [p(-20, 20), p(220, 65), p(-20, 65), p(220, 20)])], layout);
    expect(result[0]).toMatchObject({ kind: "mark", nodes: ["A"] });
  });
  it("strikes only an edge in open space", () => {
    const result = interpret([stroke("edgeStrike", "line", [p(250, 0), p(250, 80)])], layout);
    expect(result[0]).toMatchObject({ kind: "strike", nodes: [], edges: ["A->B"] });
  });
});

describe("new nodes, handwriting, and text", () => {
  it("recognizes a hand-drawn box at NEW_NODE_MIN", () => {
    const x = 700, y = 500, s = NEW_NODE_MIN;
    const result = interpret([stroke("freebox", "freedraw", [p(x, y), p(x + s, y), p(x + s, y + s), p(x, y + s), p(x, y)])], empty);
    expect(result[0].kind).toBe("new-node");
  });
  it("treats a smaller closed hand-drawn box as handwriting", () => {
    const s = NEW_NODE_MIN - 1;
    expect(interpret([stroke("small", "freedraw", [p(700, 500), p(700 + s, 500), p(700 + s, 500 + s), p(700, 500 + s), p(700, 500)])], empty)[0].kind).toBe("note");
  });
  it("absorbs multiple text labels inside a new node", () => {
    const result = interpret([shape("box", "rectangle", r(700, 400, 200, 150)), label("a", 730, 420, "First"), label("b", 730, 470, "Second")], empty);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "new-node", elementIds: ["a", "b", "box"], text: "First\nSecond" });
  });
  // 設計決定：在新框旁邊（ATTACH_GAP 內）寫的名稱屬於這個新節點；遠處的文字才是獨立註解
  it("attaches a label written right beside the new-node box", () => {
    const result = interpret([shape("box", "rectangle", r(700, 400, 120, 100)), label("beside", 850, 420, "Beside")], empty);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "new-node", elementIds: ["beside", "box"], text: "Beside" });
  });
  it("does not absorb text far outside the new-node box", () => {
    const result = interpret([shape("box", "rectangle", r(700, 400, 120, 100)), label("outside", 1000, 420, "Outside")], empty);
    expect(result.find(a => a.id === "a-box")?.elementIds).toEqual(["box"]);
    expect(result.find(a => a.id === "a-outside")?.text).toBe("Outside");
  });
  it("clusters a transitive chain of handwriting strokes", () => {
    const result = interpret([stroke("a", "line", [p(0, 500), p(10, 500)]), stroke("b", "line", [p(10 + CLUSTER_GAP, 500), p(20 + CLUSTER_GAP, 500)]), stroke("c", "line", [p(20 + 2 * CLUSTER_GAP, 500), p(30 + 2 * CLUSTER_GAP, 500)])], empty);
    expect(result).toHaveLength(1);
    expect(result[0].elementIds).toEqual(["a", "b", "c"]);
  });
  it("keeps two distant handwriting clusters separate", () => {
    const result = interpret([mark("a", 500, 500), mark("b", 520, 500), mark("c", 800, 500), mark("d", 820, 500)], empty);
    expect(result.map(a => a.elementIds)).toEqual([["a", "b"], ["c", "d"]]);
  });
  it("includes a cluster gap exactly at the boundary", () => {
    const result = interpret([stroke("a", "line", [p(0, 500), p(10, 500)]), stroke("b", "line", [p(10 + CLUSTER_GAP, 500), p(20 + CLUSTER_GAP, 500)])], empty);
    expect(result).toHaveLength(1);
  });
  it("attaches handwriting to the nearer of two circles", () => {
    const two: Layout = { ...empty, nodes: [
      { id: "L", rect: r(30, 30, 40, 40), shape: "rectangle" },
      { id: "R", rect: r(250, 30, 40, 40), shape: "rectangle" },
    ] };
    const result = interpret([shape("left", "ellipse", r(0, 0, 100, 100)), shape("right", "ellipse", r(220, 0, 100, 100)), mark("ink", 150, 40)], two);
    expect(result.find(a => a.elementIds.includes("ink"))).toMatchObject({ kind: "circle", nodes: ["L"], elementIds: ["ink", "left"] });
  });
  it("attaches handwriting exactly ATTACH_GAP from a circle", () => {
    const one: Layout = { ...empty, nodes: [{ id: "A", rect: r(30, 30, 40, 40), shape: "rectangle" }] };
    const result = interpret([shape("ring", "ellipse", r(0, 0, 100, 100)), mark("ink", 100 + ATTACH_GAP, 40)], one);
    expect(result).toHaveLength(1);
    expect(result[0].elementIds).toEqual(["ink", "ring"]);
  });
  it("keeps empty text as a note with an empty text value", () => {
    expect(interpret([label("emptyText", 700, 400, "")], empty)[0]).toMatchObject({ kind: "note", text: "", needsCrop: false });
  });
  it("preserves multiline text", () => {
    expect(interpret([label("multi", 700, 400, "first\nsecond")], empty)[0].text).toBe("first\nsecond");
  });
  it("preserves CJK text", () => {
    expect(interpret([label("cjk", 700, 400, "新增節點：資料庫")], empty)[0].text).toBe("新增節點：資料庫");
  });
  it("appends text to a circle", () => {
    const result = interpret([ring("ring", r(-25, -25, 250, 130)), label("text", 225, 100, "review")], layout);
    expect(result.find(a => a.elementIds.includes("ring"))).toMatchObject({ kind: "circle", text: "review", elementIds: ["ring", "text"] });
  });
  it("appends text to a connection", () => {
    const result = interpret([stroke("arrow", "arrow", [p(100, 40), p(400, 40)]), label("text", 230, 60, "new path")], layout);
    expect(result[0]).toMatchObject({ kind: "connect", text: "new path", elementIds: ["arrow", "text"] });
  });
});

describe("real tablet grid and workload", () => {
  const dense = grid(4, 4);
  it("circles one 230 by 88 node without selecting its neighbors", () => {
    expect(interpret([ring("single", r(270, -20, 270, 128))], dense)[0]).toMatchObject({ kind: "circle", nodes: ["N1"] });
  });
  it("connects adjacent nodes across the 60 pixel gap", () => {
    expect(interpret([stroke("short", "arrow", [p(220, 44), p(300, 44)])], dense)[0]).toMatchObject({ kind: "connect", from: "N0", to: "N1" });
  });
  it("does not interpret handwriting in the 60 pixel gap as a connection", () => {
    const result = interpret([stroke("writing", "freedraw", [p(245, 20), p(255, 35), p(268, 30), p(278, 25)])], dense);
    expect(result[0].kind).not.toBe("connect");
  });
  it("processes 300 fifty-point pen strokes against 52 nodes in under one second", () => {
    const big = grid(4, 13);
    const strokes = Array.from({ length: 300 }, (_, i) => stroke(`s${i}`, "freedraw",
      Array.from({ length: 50 }, (_, j) => p(5000 + i * 100 + j, 5000 + (j % 3)))));
    const start = performance.now();
    const result = interpret(strokes, big);
    const elapsed = performance.now() - start;
    expect(result).toHaveLength(300);
    expect(elapsed).toBeLessThan(1000);
  });
});
