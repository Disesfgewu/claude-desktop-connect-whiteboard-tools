import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fromMermaid, fromNodesJson } from "../../mcp/src/importers";
import { BoardServer } from "../../mcp/src/server";
import { git, idPattern, nodeContext, readSourceFile, titleCore } from "../../mcp/src/source";
import { Store } from "../../mcp/src/store";
import { makeDemoRepo } from "../helpers/mcp";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sketchpad-unit-"));

describe("importers", () => {
  it("parses nodes.json and keeps extra top-level fields", () => {
    const m = fromNodesJson({
      version: "1",
      assumption: "x",
      bands: [{ id: "A", name: "甲" }],
      nodes: [{ id: "A1", title: "一", band: "A", pos: [0, 0] }, { id: "A2", label: "二" }],
      edges: [{ from: "A1", to: "A2", type: "main" }],
    });
    expect(m.nodes.map((n) => n.title)).toEqual(["一", "二"]);
    expect(m.extra).toEqual({ assumption: "x" });
  });

  it("rejects duplicate ids and dangling edges", () => {
    expect(() => fromNodesJson({ nodes: [{ id: "a" }, { id: "a" }] })).toThrow("重複");
    expect(() => fromNodesJson({ nodes: [{ id: "a" }], edges: [{ from: "a", to: "b" }] })).toThrow("不存在");
  });

  it("parses Mermaid flowcharts with shapes, labels, chains, & and subgraphs", () => {
    const m = fromMermaid(`flowchart LR
      %% 註解
      subgraph E [驗證]
        E1["⑥ 規則與來源驗證"] --> E2{通過？}
        E2 -->|是| E3([模擬推演])
        E2 -- 否 --> E5((維持現狀))
      end
      E3 & E5 -.-> F1[工程師檢視]
      classDef x fill:#fff
      class E1 x`);
    expect(m.bands).toEqual([{ id: "E", name: "驗證" }]);
    const byId = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
    expect(byId.E1.title).toBe("⑥ 規則與來源驗證");
    expect(byId.E2.kind).toBe("decision");
    expect(byId.E3.kind).toBe("terminal");
    expect(byId.E1.band).toBe("E");
    expect(byId.F1.band).toBeUndefined();
    expect(m.edges).toContainEqual({ from: "E2", to: "E3", type: "main", label: "是" });
    expect(m.edges).toContainEqual({ from: "E2", to: "E5", type: "main", label: "否" });
    expect(m.edges.filter((e) => e.to === "F1").map((e) => e.type)).toEqual(["dashed", "dashed"]);
    // LR：同一層的節點欄位相同
    expect(byId.E1.pos![1]).toBeLessThan(byId.E2.pos![1]);
  });
});

describe("source (read-only)", () => {
  it("refuses git subcommands and options that could write", () => {
    expect(() => git("/tmp", ["commit", "-m", "x"])).toThrow("唯讀");
    expect(() => git("/tmp", ["checkout", "main"])).toThrow("唯讀");
    expect(() => git("/tmp", ["fetch"])).toThrow("唯讀");
    expect(() => git("/tmp", ["grep", "-O", "x"])).toThrow("唯讀");
  });

  it("refuses paths outside the repository", async () => {
    const repo = makeDemoRepo();
    await expect(readSourceFile(repo, "../etc/passwd")).rejects.toThrow("相對路徑");
    await expect(readSourceFile(repo, "/etc/passwd")).rejects.toThrow("相對路徑");
  });

  it("node id pattern does not match longer ids", () => {
    const re = new RegExp(idPattern("E1"));
    expect(re.test("E1 規則")).toBe(true);
    expect(re.test("見 E1、F7")).toBe(true);
    expect(re.test("E10")).toBe(false);
    expect(re.test("XE1")).toBe(false);
    expect(titleCore("⑥ 規則與來源驗證")).toBe("規則與來源驗證");
    expect(titleCore("a1 數位孿生")).toBe("數位孿生");
    expect(titleCore("觸發？")).toBeUndefined();
  });

  it("node_context finds report sections by id at a git ref without touching the worktree", async () => {
    const repo = makeDemoRepo();
    // 工作目錄的修改不應該影響讀取 ref
    fs.writeFileSync(path.join(repo, "docs/decisions.md"), "# 已改\n");
    const model = fromNodesJson(JSON.parse(fs.readFileSync(path.join(repo, "docs/architecture/nodes.json"), "utf8")));
    const r = (await nodeContext(model, { kind: "nodes-json", repo, ref: "feat/survey", path: "docs/architecture/nodes.json" }, "B2")) as {
      references: { file: string; heading: string }[];
      incoming: { from: string }[];
    };
    expect(r.incoming.map((e) => e.from)).toEqual(["B1"]);
    expect(r.references.some((x) => x.file === "docs/decisions.md" && x.heading.includes("D-001"))).toBe(true);
    expect(r.references.every((x) => x.file !== "docs/architecture/nodes.json")).toBe(true);
  });
});

describe("store", () => {
  it("never writes outside SKETCHPAD_HOME", () => {
    const s = new Store(tmp());
    expect(() => s.writeFile(path.join(os.tmpdir(), "outside.txt"), "x")).toThrow("拒絕寫入");
    expect(() => s.boardDir("../evil")).toThrow("白板名稱");
  });

  it("records rounds, versions and read state", () => {
    const s = new Store(tmp());
    s.putBoard("b", { bands: [], nodes: [{ id: "A", title: "a" }], edges: [] });
    const r = s.addRound("b", {
      canvas: "main",
      elements: [{ id: "x", version: 3 }],
      annotations: [{ id: "a-x", kind: "note", elementIds: ["x"], bbox: { x: 0, y: 0, w: 1, h: 1 }, nodes: [], edges: [], isNew: true, needsCrop: false, confidence: 0.5 }],
      crops: [],
      versions: { x: 3 },
    });
    expect(r.round).toBe(1);
    expect(s.lastVersions("b", "main")).toEqual({ x: 3 });
    expect(s.getDraft("b", "main")?.elements).toHaveLength(1);
    s.markRead("b", 1);
    expect(s.listRounds("b")[0].readByClaude).toBe(true);
  });
});

describe("BoardServer", () => {
  let server: BoardServer | undefined;
  afterEach(async () => server?.stop());

  it("requires the token and closes itself after the idle timeout", async () => {
    const s = new Store(tmp());
    s.putBoard("b", { bands: [], nodes: [], edges: [] });
    const web = tmp();
    fs.writeFileSync(path.join(web, "index.html"), "<html></html>");
    let reason = "";
    server = new BoardServer(s, "b", { port: 0, host: "127.0.0.1", idleMinutes: 0.01, webDir: web, onStopped: (r) => (reason = r) });
    await server.start();
    const base = `http://127.0.0.1:${server.port}`;
    expect((await fetch(`${base}/api/session`)).status).toBe(401);
    expect((await fetch(`${base}/api/session?t=wrong`)).status).toBe(401);
    expect((await fetch(`${base}/api/session`, { headers: { "x-sketchpad-token": server.token } })).status).toBe(200);
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect((await fetch(`${base}/../package.json`)).status).toBe(404); // 不會讀到網頁目錄外
    await new Promise((r) => setTimeout(r, 900));
    expect(reason).toBe("idle");
    await expect(fetch(`${base}/api/health`)).rejects.toThrow();
  });
});
