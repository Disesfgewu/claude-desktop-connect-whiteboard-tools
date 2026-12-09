import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeLayout } from "../../shared/layout";
import { segmentIntersectsRect } from "../../shared/geometry";
import type { ArchModel, Layout } from "../../shared/types";
import { fromNodesJson } from "../../mcp/src/importers";

const demo = fromNodesJson(
  JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/demo-repo/docs/architecture/nodes.json"), "utf8")),
);

/** 每條連線的每一段都不能穿過起訖點以外的節點（節點內縮 2px，容許貼邊） */
function crossings(layout: Layout): string[] {
  const bad: string[] = [];
  for (const e of layout.edges) {
    for (let i = 1; i < e.points.length; i++) {
      for (const n of layout.nodes) {
        if (n.id === e.from || n.id === e.to) continue;
        const r = { x: n.rect.x + 2, y: n.rect.y + 2, w: n.rect.w - 4, h: n.rect.h - 4 };
        if (segmentIntersectsRect(e.points[i - 1], e.points[i], r)) bad.push(`${e.key} 穿過 ${n.id}`);
      }
    }
  }
  return bad;
}

function orthogonal(layout: Layout): boolean {
  return layout.edges.every((e) =>
    e.points.slice(1).every((p, i) => Math.abs(p.x - e.points[i].x) < 0.5 || Math.abs(p.y - e.points[i].y) < 0.5),
  );
}

describe("computeLayout", () => {
  it("places bands top to bottom and nodes in their grid cells", () => {
    const l = computeLayout(demo);
    expect(l.bands.map((b) => b.id)).toEqual(["A", "B", "C"]);
    for (let i = 1; i < l.bands.length; i++) expect(l.bands[i].rect.y).toBeGreaterThan(l.bands[i - 1].rect.y + l.bands[i - 1].rect.h);
    const a1 = l.nodes.find((n) => n.id === "A1")!;
    const a2 = l.nodes.find((n) => n.id === "A2")!;
    expect(a2.shape).toBe("diamond");
    expect(a2.rect.x).toBeGreaterThan(a1.rect.x);
    for (const n of l.nodes) {
      const band = l.bands.find((b) => b.rect.y <= n.rect.y && n.rect.y + n.rect.h <= b.rect.y + b.rect.h);
      expect(band, n.id).toBeTruthy();
    }
  });

  it("routes edges orthogonally without crossing other nodes", () => {
    const l = computeLayout(demo);
    expect(l.edges).toHaveLength(demo.edges.length);
    expect(crossings(l)).toEqual([]);
    expect(orthogonal(l)).toBe(true);
  });

  it("routes long same-row edges around the nodes in between", () => {
    const m: ArchModel = {
      bands: [{ id: "X", name: "x" }],
      nodes: [0, 1, 2, 3].map((c) => ({ id: `N${c}`, title: `n${c}`, band: "X", pos: [0, c] as [number, number] })),
      edges: [{ from: "N0", to: "N3" }, { from: "N3", to: "N0" }, { from: "N0", to: "N1" }, { from: "N0", to: "N1" }],
    };
    const l = computeLayout(m);
    expect(crossings(l)).toEqual([]);
    expect(l.edges.map((e) => e.key)).toEqual(["N0->N3", "N3->N0", "N0->N1", "N0->N1#2"]);
  });

  it("auto-positions nodes without pos and creates missing bands", () => {
    const m: ArchModel = {
      bands: [],
      nodes: [{ id: "a", title: "a" }, { id: "b", title: "b", band: "Z" }, { id: "c", title: "c" }],
      edges: [{ from: "a", to: "c" }],
    };
    const l = computeLayout(m);
    expect(l.bands.map((b) => b.id)).toEqual(["", "Z"]);
    expect(l.nodes).toHaveLength(3);
  });

  // 選用：用本機真實專案的架構檔檢查繞線（唯讀 git show）
  // SKETCHPAD_TEST_REPO=<專案路徑> SKETCHPAD_TEST_NODES=<ref>:<nodes.json 路徑>
  const repo = process.env.SKETCHPAD_TEST_REPO;
  const spec = process.env.SKETCHPAD_TEST_NODES ?? "HEAD:docs/architecture/nodes.json";
  it.skipIf(!repo)("routes a real project architecture without crossings", () => {
    const raw = execFileSync("git", ["-C", repo!, "show", spec], { encoding: "utf8" });
    const l = computeLayout(fromNodesJson(JSON.parse(raw)));
    expect(l.nodes.length).toBeGreaterThan(0);
    expect(crossings(l)).toEqual([]);
    expect(orthogonal(l)).toBe(true);
  });
});
