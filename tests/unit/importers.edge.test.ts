import { describe, expect, it } from "vitest";
import { fromMermaid, fromNodesJson } from "../../mcp/src/importers";

describe("fromNodesJson edge cases", () => {
  it.each([null, [], "x", 4])("rejects non-object input: %j", (value) => {
    expect(() => fromNodesJson(value)).toThrow(/物件/);
  });
  it("requires nodes array", () => expect(() => fromNodesJson({})).toThrow(/nodes/));
  it.each([null, {}, "x"]) ("rejects a non-array nodes field: %j", (nodes) => {
    expect(() => fromNodesJson({ nodes })).toThrow(/nodes/);
  });
  it("accepts an empty nodes array", () => expect(fromNodesJson({ nodes: [] })).toMatchObject({ nodes: [], bands: [], edges: [] }));
  it("converts numeric ids and trims whitespace", () => {
    expect(fromNodesJson({ nodes: [{ id: 1 }, { id: "  F19-V2  " }] }).nodes.map((n) => n.id)).toEqual(["1", "F19-V2"]);
  });
  it("rejects empty ids", () => expect(() => fromNodesJson({ nodes: [{ id: "  " }] })).toThrow(/id/));
  it("rejects duplicates after trimming", () => expect(() => fromNodesJson({ nodes: [{ id: " A" }, { id: "A " }] })).toThrow(/重複/));
  it.each([
    [{ id: "n", title: "T", label: "L", name: "N" }, "T"],
    [{ id: "n", label: "L", name: "N" }, "L"],
    [{ id: "n", name: "N" }, "N"],
    [{ id: "n" }, "n"],
  ])("uses the title fallback chain %#", (node, title) => expect(fromNodesJson({ nodes: [node] }).nodes[0].title).toBe(title));
  it("accepts source/target edge aliases", () => expect(fromNodesJson({ nodes: [{ id: "a" }, { id: "b" }], edges: [{ source: "a", target: "b" }] }).edges).toEqual([{ from: "a", to: "b" }]));
  it("defaults absent edges to empty", () => expect(fromNodesJson({ nodes: [{ id: "a" }] }).edges).toEqual([]));
  it("omits empty edge labels and preserves custom edge types", () => expect(fromNodesJson({ nodes: [{ id: "a" }, { id: "b" }], edges: [{ from: "a", to: "b", label: "", type: "custom-flow" }] }).edges).toEqual([{ from: "a", to: "b", type: "custom-flow" }]));
  it("allows a self-loop in the model", () => expect(fromNodesJson({ nodes: [{ id: "a" }], edges: [{ from: "a", to: "a" }] }).edges).toEqual([{ from: "a", to: "a" }]));
  it("allows omitted bands and undeclared node bands", () => expect(fromNodesJson({ nodes: [{ id: "a", band: "missing" }] }).nodes[0].band).toBe("missing"));
  it("preserves additional top-level fields and omits empty extra", () => {
    expect(fromNodesJson({ nodes: [], assumptions: ["甲"], marker: { x: 1 } }).extra).toEqual({ assumptions: ["甲"], marker: { x: 1 } });
    expect(fromNodesJson({ nodes: [], title: "x", version: "1", bands: [], edges: [] }).extra).toBeUndefined();
  });
  it("imports CJK ids and dotted ids", () => expect(fromNodesJson({ nodes: [{ id: "節點1", title: "① 驗證" }, { id: "a.b" }] }).nodes.map((n) => n.id)).toEqual(["節點1", "a.b"]));
  it("imports 1000 nodes and 2000 edges", () => {
    const nodes = Array.from({ length: 1000 }, (_, i) => ({ id: `N${i}` }));
    const edges = Array.from({ length: 2000 }, (_, i) => ({ from: `N${i % 1000}`, to: `N${(i + 1) % 1000}` }));
    const start = performance.now(); const model = fromNodesJson({ nodes, edges });
    expect(model.nodes).toHaveLength(1000); expect(model.edges).toHaveLength(2000); expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("fromMermaid edge cases", () => {
  it.each(["", "   \n \t", "%% comment\n%% another"]) ("rejects empty/comment input %#", (s) => expect(() => fromMermaid(s)).toThrow());
  it.each(["graph TD", "graph LR", "flowchart BT", "flowchart RL", "flowchart td"]) ("accepts header %s", (h) => expect(fromMermaid(`${h}\nA-->B`).nodes).toHaveLength(2));
  it("parses without a header", () => expect(fromMermaid("A[alpha] --> B[beta]").nodes.map((n) => n.title)).toEqual(["alpha", "beta"]));
  it.each([
    ["A[x]", "process"], ["A(x)", "process"], ["A([x])", "terminal"], ["A((x))", "terminal"], ["A[(x)]", "process"],
    ["A[[x]]", "process"], ["A{x}", "decision"], ["A{{x}}", "decision"], ["A[/x/]", "process"], ["A[\\x\\]", "process"], ["A>x]", "process"],
  ])("parses node shape %s", (src, kind) => expect(fromMermaid(src).nodes[0].kind).toBe(kind));
  it("keeps quoted bracket, pipe and arrow characters in a label", () => expect(fromMermaid('A["a [b] | c --> d"]').nodes[0].title).toBe("a [b] | c --> d"));
  it.each(["<br>", "<br/>", "<BR />"]) ("converts %s labels to spaces", (tag) => expect(fromMermaid(`A[a${tag}b]`).nodes[0].title).toBe("a b"));
  it.each(["-->", "---", "-.->", "-.-", "==>", "===", "--o", "--x", "<-->", "-->|label|", "-- label -->", "== label ==>", "-. label .->", "---->"]) ("parses edge operator %s", (op) => {
    const m = fromMermaid(`A ${op} B`); expect(m.nodes.map((n) => n.id)).toEqual(["A", "B"]); expect(m.edges).toHaveLength(1);
  });
  it("parses chains and grouped endpoints", () => {
    expect(fromMermaid("A --> B --> C").edges).toHaveLength(2);
    expect(fromMermaid("A & B --> C & D").edges).toHaveLength(4);
  });
  it("parses mixed chained labels", () => expect(fromMermaid("A -->|yes| B -- no --> C").edges.map((e) => e.label)).toEqual(["yes", "no"]));
  it("parses semicolon-separated statements", () => expect(fromMermaid("A-->B; C-->D").edges).toHaveLength(2));
  it("updates forward references and takes the last node title", () => {
    const m = fromMermaid("A --> B\nB[Later]\nA[Last]"); expect(m.nodes.find((n) => n.id === "B")?.title).toBe("Later"); expect(m.nodes.find((n) => n.id === "A")?.title).toBe("Last");
  });
  it("supports subgraph labels and quoted names", () => {
    expect(fromMermaid("subgraph X [標題]\nA-->B\nend").bands[0]).toEqual({ id: "X", name: "標題" });
    expect(fromMermaid('subgraph "有 空白 的 標題"\nA\nend').nodes[0].band).toBe("有 空白 的 標題");
  });
  it("assigns nested nodes to the innermost band", () => expect(fromMermaid("subgraph Outer\nsubgraph Inner\nA\nend\nB\nend").nodes.map((n) => n.band)).toEqual(["Inner", "Outer"]));
  it("ignores excess end statements", () => expect(() => fromMermaid("end\nA")).not.toThrow());
  it.each(["classDef x fill:red", "class A x", "style A fill:red", "linkStyle 0 stroke:red", "click A href", "direction LR"]) ("ignores directive %s", (s) => expect(fromMermaid(`A-->B\n${s}`).nodes).toHaveLength(2));
  it("strips class suffixes", () => expect(fromMermaid("A[Title]:::hot --> B:::cold").nodes.map((n) => n.id)).toEqual(["A", "B"]));
  it("terminates on cycles and keeps finite positions", () => {
    const m = fromMermaid("A-->B-->C-->A"); expect(m.nodes.every((n) => n.pos?.every(Number.isFinite))).toBe(true);
  });
  it("imports self loops", () => expect(fromMermaid("A-->A").edges).toEqual([{ from: "A", to: "A", type: "main" }]));
  it("orients ranks into columns for LR and rows for TD", () => {
    const lr = fromMermaid("graph LR\nA-->B"), td = fromMermaid("graph TD\nA-->B");
    expect(lr.nodes[1].pos![1]).toBeGreaterThan(lr.nodes[0].pos![1]); expect(td.nodes[1].pos![0]).toBeGreaterThan(td.nodes[0].pos![0]);
  });
  it("parses CJK ids and dash ids", () => expect(fromMermaid("節點1[標題]-->F19-V2[版本]").nodes.map((n) => n.id)).toEqual(["節點1", "F19-V2"]));
  it("skips garbage lines", () => expect(() => fromMermaid("???\nA-->B\n%%% garbage")).not.toThrow());
  it("always emits unique nodes and edges with valid endpoints", () => {
    const m = fromMermaid("A-->B-->C\nsubgraph SP-07\nD-->A\nend"); const ids = new Set(m.nodes.map((n) => n.id));
    expect(ids.size).toBe(m.nodes.length); expect(m.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true);
  });
});
