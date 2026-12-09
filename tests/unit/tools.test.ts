import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeAnnotation } from "../../mcp/src/tools";
import type { Annotation, ArchModel } from "../../shared/types";
import { PNG_1x1, testApp, tmpDir } from "../helpers/app";
import { DEMO_FIXTURE, makeDemoRepo } from "../helpers/mcp";

type App = Awaited<ReturnType<typeof testApp>>;
const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
});
async function app(opts: Parameters<typeof testApp>[0] = {}) {
  const a = await testApp(opts);
  apps.push(a);
  return a;
}

const DEMO_JSON = fs.readFileSync(path.join(DEMO_FIXTURE, "docs/architecture/nodes.json"), "utf8");
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const gitIn = (repo: string, ...a: string[]) => execFileSync("git", ["-C", repo, ...a], { env: ENV, encoding: "utf8" });

const ann = (o: Partial<Annotation> & { id: string }): Annotation => ({
  kind: "circle",
  elementIds: [o.id.slice(2)],
  bbox: { x: 0, y: 0, w: 10, h: 10 },
  nodes: [],
  edges: [],
  isNew: true,
  needsCrop: false,
  confidence: 0.9,
  ...o,
});

function submit(a: App, board: string, annotations: Annotation[], extra: { fullPng?: string; crops?: { annotationId: string; png: string }[]; canvas?: string } = {}) {
  return a.store.addRound(board, {
    canvas: extra.canvas ?? "main",
    elements: annotations.flatMap((x) => x.elementIds.map((id) => ({ id, version: 1 }))),
    annotations,
    fullPng: extra.fullPng,
    crops: extra.crops ?? [],
    versions: Object.fromEntries(annotations.flatMap((x) => x.elementIds.map((id) => [id, 1]))),
  });
}

describe("tool list", () => {
  it("exposes the P0 tools with descriptions and input schemas", async () => {
    const a = await app();
    const { tools } = await a.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["board_close", "board_get_feedback", "board_import", "board_list", "board_open", "board_resume", "board_source_read", "board_versions", "node_context"].sort(),
    );
    for (const t of tools) {
      expect(t.description?.length, t.name).toBeGreaterThan(10);
      expect(t.inputSchema.type).toBe("object");
    }
  });

  it("rejects wrong argument types at the schema level", async () => {
    const a = await app();
    const r = await a.client.callTool({ name: "board_get_feedback", arguments: { round: "one" } }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }));
    expect(r.isError).toBe(true);
    const r2 = await a.client.callTool({ name: "board_get_feedback", arguments: { round: 0 } }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }));
    expect(r2.isError).toBe(true);
  });
});

describe("board_open / board_close / board_list", () => {
  it("errors clearly when there is no board and no name", async () => {
    const a = await app();
    const r = await a.call("board_open");
    expect(r.isError).toBe(true);
    expect(r.text).toContain("還沒有任何白板");
    expect(a.session.server).toBeUndefined();
  });

  it.each(["../evil", "a b", "", "x".repeat(65)])("rejects invalid board name %j", async (name) => {
    const a = await app();
    const r = await a.call("board_open", { board: name });
    expect(r.isError).toBe(true);
    expect(a.session.server).toBeUndefined();
  });

  it("creates an empty board for a new name (start from sketching)", async () => {
    const a = await app();
    const r = await a.call("board_open", { board: "草稿" });
    expect(r.isError, r.text).toBe(false);
    expect(a.store.getModel("草稿")).toEqual({ bands: [], nodes: [], edges: [] });
    expect(r.images).toHaveLength(1);
    expect(Buffer.from(r.images[0], "base64").readUInt32BE(0)).toBe(0x89504e47);
    expect(r.text).toMatch(/平板網址[^：]*：http:\/\/\S+\/\?t=\S+/);
    expect(r.text).toMatch(/Mac 本機[^：]*：http:\/\/localhost:\d+\/\?t=/);
    expect(r.text).toContain("```");
    expect(r.text).toContain("30 分鐘");
  });

  it("reports the configured idle minutes", async () => {
    const a = await app({ idleMinutes: 7 });
    expect((await a.call("board_open", { board: "x" })).text).toContain("7 分鐘");
  });

  it("opens the most recently used board when no name is given and keeps existing models", async () => {
    const a = await app();
    await a.call("board_import", { board: "one", json: DEMO_JSON });
    await new Promise((r) => setTimeout(r, 5));
    await a.call("board_import", { board: "two", json: DEMO_JSON });
    const r = await a.call("board_open");
    expect(r.text).toContain("「two」");
    expect(a.store.getModel("two").nodes).toHaveLength(7);
  });

  it("switching boards while open keeps the same URL", async () => {
    const a = await app();
    const u1 = /Mac 本機[^：]*：(\S+)/.exec((await a.call("board_open", { board: "x" })).text)![1];
    const u2 = /Mac 本機[^：]*：(\S+)/.exec((await a.call("board_open", { board: "y" })).text)![1];
    expect(u2).toBe(u1);
    expect(a.session.server!.board).toBe("y");
  });

  it("close is safe to call repeatedly", async () => {
    const a = await app();
    expect((await a.call("board_close")).text).toContain("沒有開啟");
    await a.call("board_open", { board: "x" });
    expect((await a.call("board_close")).text).toContain("已關閉");
    expect((await a.call("board_close")).text).toContain("沒有開啟");
  });

  it("board_list shows boards and server state", async () => {
    const a = await app();
    expect((await a.call("board_list")).text).toContain("還沒有白板");
    await a.call("board_import", { board: "demo", json: DEMO_JSON, title: "示範" });
    let t = (await a.call("board_list")).text;
    expect(t).toContain("伺服器未開啟");
    expect(t).toContain("- demo（示範）：7 節點、0 輪");
    await a.call("board_open", { board: "demo" });
    t = (await a.call("board_list")).text;
    expect(t).toContain("伺服器開啟中：白板 demo，0 台裝置");
  });
});

describe("board_import", () => {
  it.each([
    [{ board: "x" }, "請提供"],
    [{ board: "x", repo: "/definitely/not/here", path: "a.json" }, "找不到專案"],
    [{ board: "x", json: "{bad" }, ""],
    [{ board: "x", json: '{"nodes":"x"}' }, "nodes"],
    [{ board: "x", mermaid: "" }, "請提供"],
    [{ board: "x", mermaid: "%% only comment" }, "空"],
    [{ board: "../x", json: DEMO_JSON }, "白板名稱"],
  ])("rejects %j", async (args, msg) => {
    const a = await app();
    const r = await a.call("board_import", args);
    expect(r.isError).toBe(true);
    if (msg) expect(r.text).toContain(msg);
    expect(a.store.listBoards()).toEqual([]);
  });

  it("imports nodes.json from a git ref without touching the worktree, and records the commit", async () => {
    const a = await app();
    const repo = makeDemoRepo();
    const before = gitIn(repo, "status", "--porcelain") + gitIn(repo, "rev-parse", "HEAD") + gitIn(repo, "branch", "--show-current");
    const r = await a.call("board_import", { board: "demo", repo, path: "docs/architecture/nodes.json", ref: "feat/survey" });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("7 節點、7 連線、3 帶狀區");
    const meta = a.store.getMeta("demo");
    expect(meta.source).toMatchObject({ kind: "nodes-json", ref: "feat/survey", path: "docs/architecture/nodes.json" });
    expect(meta.source!.commit).toBe(gitIn(repo, "rev-parse", "feat/survey").trim());
    expect(gitIn(repo, "status", "--porcelain") + gitIn(repo, "rev-parse", "HEAD") + gitIn(repo, "branch", "--show-current")).toBe(before);
  });

  it("explains that it will not fetch when the ref is missing", async () => {
    const a = await app();
    const r = await a.call("board_import", { board: "demo", repo: makeDemoRepo(), path: "docs/architecture/nodes.json", ref: "origin/nope" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("不會自動 fetch");
  });

  it("rejects option-like refs", async () => {
    const a = await app();
    const r = await a.call("board_import", { board: "demo", repo: makeDemoRepo(), path: "docs/architecture/nodes.json", ref: "--output=/tmp/x" });
    expect(r.isError).toBe(true);
  });

  it("imports the nth mermaid block of a markdown file and reports out-of-range blocks", async () => {
    const repo = makeDemoRepo();
    fs.writeFileSync(
      path.join(repo, "docs/report.md"),
      "# 圖\n```mermaid\nflowchart LR\nA-->B\n```\n文字\n```mermaid\nflowchart TD\nX[甲]-->Y{乙}\nY-->Z\n```\n",
    );
    const a = await app();
    let r = await a.call("board_import", { board: "m", repo, path: "docs/report.md", block: 2 });
    expect(r.isError, r.text).toBe(false);
    expect(a.store.getModel("m").nodes.map((n) => n.id)).toEqual(["X", "Y", "Z"]);
    expect(a.store.getMeta("m").source).toMatchObject({ kind: "mermaid", path: "docs/report.md" });
    r = await a.call("board_import", { board: "m", repo, path: "docs/report.md" });
    expect(a.store.getModel("m").nodes.map((n) => n.id)).toEqual(["A", "B"]);
    r = await a.call("board_import", { board: "m", repo, path: "docs/report.md", block: 3 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("共 2 個");
  });

  it("imports a .mmd file and inline mermaid", async () => {
    const repo = makeDemoRepo();
    fs.writeFileSync(path.join(repo, "a.mmd"), "graph TD\nP-->Q");
    const a = await app();
    expect((await a.call("board_import", { board: "f", repo, path: "a.mmd" })).isError).toBe(false);
    expect(a.store.getModel("f").edges).toEqual([{ from: "P", to: "Q", type: "main" }]);
    expect((await a.call("board_import", { board: "i", mermaid: "flowchart LR\nM-->N" })).isError).toBe(false);
    expect(a.store.getMeta("i").source).toMatchObject({ kind: "inline" });
  });

  it("re-import keeps rounds and drafts", async () => {
    const a = await app();
    await a.call("board_import", { board: "demo", json: DEMO_JSON });
    submit(a, "demo", [ann({ id: "a-1", nodes: ["A1"] })]);
    await a.call("board_import", { board: "demo", mermaid: "flowchart LR\nA1-->Z9" });
    expect(a.store.getMeta("demo").rounds).toBe(1);
    expect(a.store.getModel("demo").nodes.map((n) => n.id)).toEqual(["A1", "Z9"]);
  });
});

describe("board_get_feedback / board_versions", () => {
  async function demo() {
    const a = await app();
    await a.call("board_import", { board: "demo", json: DEMO_JSON });
    return a;
  }

  it("says nothing was submitted yet", async () => {
    const a = await demo();
    const r = await a.call("board_get_feedback");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("還沒有送出過");
    expect((await a.call("board_versions")).text).toContain("還沒有送出過");
  });

  it("errors for a missing round or board", async () => {
    const a = await demo();
    submit(a, "demo", []);
    expect((await a.call("board_get_feedback", { round: 5 })).isError).toBe(true);
    expect((await a.call("board_get_feedback", { board: "nope" })).isError).toBe(true);
  });

  it("handles a round with zero annotations", async () => {
    const a = await demo();
    submit(a, "demo", []);
    const r = await a.call("board_get_feedback");
    expect(r.text).toContain("標註 0 項");
    expect(r.images).toEqual([]);
  });

  it("describes every annotation kind with node titles and returns valid JSON", async () => {
    const a = await demo();
    const anns = [
      ann({ id: "a-1", kind: "circle", nodes: ["B2", "C1"], edges: ["B2->C1"] }),
      ann({ id: "a-2", kind: "strike", nodes: ["A3"] }),
      ann({ id: "a-3", kind: "connect", nodes: ["A1", "C2"], from: "C2", to: "A1", text: "回饋\n第二行" }),
      ann({ id: "a-4", kind: "new-node", needsCrop: true, confidence: 0.8 }),
      ann({ id: "a-5", kind: "mark", nodes: ["ZZ"], needsCrop: true, isNew: false }),
      ann({ id: "a-6", kind: "note", text: "整體備註" }),
    ];
    submit(a, "demo", anns);
    const r = await a.call("board_get_feedback");
    expect(r.text).toContain("圈選｜B2「規則驗證」、C1「權限與權杖」｜連線 B2->C1");
    expect(r.text).toContain("劃掉｜A3「持續監看」");
    expect(r.text).toContain("提議連線｜C2「執行指令」 → A1「感測資料」｜文字：「回饋 / 第二行」");
    expect(r.text).toContain("提議新節點｜含手寫（局部圖 a-4）");
    expect(r.text).toContain("［舊］標記｜ZZ｜"); // 不存在的節點只顯示 id
    expect(r.text).toContain("註解｜文字：「整體備註」");
    const json = JSON.parse(r.text.split("結構化資料（JSON）：\n")[1].split("\n")[0]);
    expect(json).toHaveLength(6);
    expect(json[2]).toMatchObject({ kind: "connect", from: "C2", to: "A1" });
  });

  it("onlyNew filters, includeFullImage=false and maxCrops limit images", async () => {
    const a = await demo();
    const anns = Array.from({ length: 12 }, (_, i) => ann({ id: `a-${i}`, kind: "mark", nodes: ["A1"], needsCrop: true, isNew: i % 2 === 0 }));
    submit(a, "demo", anns, { fullPng: PNG_1x1, crops: anns.map((x) => ({ annotationId: x.id, png: PNG_1x1 })) });
    let r = await a.call("board_get_feedback");
    expect(r.images).toHaveLength(1 + 8);
    r = await a.call("board_get_feedback", { onlyNew: true, includeFullImage: false, maxCrops: 20 });
    expect(r.images).toHaveLength(6);
    expect(r.text).toContain("以下只列新的");
    r = await a.call("board_get_feedback", { maxCrops: 0, includeFullImage: false });
    expect(r.images).toHaveLength(0);
  });

  it("marks rounds as read, and says so when re-read", async () => {
    const a = await demo();
    submit(a, "demo", [ann({ id: "a-1" })]);
    submit(a, "demo", [ann({ id: "a-2" })]);
    expect((await a.call("board_versions")).text).toMatch(/R1.*未讀[\s\S]*R2.*未讀/);
    await a.call("board_get_feedback");
    expect((await a.call("board_versions")).text).toMatch(/R1.*未讀[\s\S]*R2.*已讀/);
    expect((await a.call("board_get_feedback")).text).toContain("之前已讀過");
    await a.call("board_get_feedback", { round: 1 });
    expect((await a.call("board_versions")).text).not.toContain("未讀");
  });

  it("names the sub-flow canvas", async () => {
    const a = await demo();
    submit(a, "demo", [ann({ id: "a-1" })], { canvas: "E1" });
    expect((await a.call("board_get_feedback")).text).toContain("畫布 節點 E1 子流程");
  });
});

describe("board_resume", () => {
  it("summarises drafts, unsent strokes, last round and unread hint", async () => {
    const a = await app();
    await a.call("board_import", { board: "demo", json: DEMO_JSON, title: "示範" });
    submit(a, "demo", [ann({ id: "a-s1", nodes: ["B2"] })]);
    a.store.saveDraft("demo", {
      canvas: "main",
      elements: [{ id: "s1", version: 1 }, { id: "s2", version: 3 }, { id: "s3", version: 1, isDeleted: true }],
      savedAt: new Date().toISOString(),
    });
    const t = (await a.call("board_resume")).text;
    expect(t).toContain("白板 demo（示範）");
    expect(t).toContain("7 節點、7 連線、3 帶狀區");
    expect(t).toContain("草稿 2 個筆跡元素，其中 1 個尚未送出");
    expect(t).toContain("最後一輪 R1");
    expect(t).toContain("Claude 尚未讀取");
    expect(t).toContain("board_get_feedback");
    expect(t).toContain("伺服器未開啟");
  });

  it("truncates long annotation lists", async () => {
    const a = await app();
    await a.call("board_import", { board: "demo", json: DEMO_JSON });
    submit(a, "demo", Array.from({ length: 11 }, (_, i) => ann({ id: `a-${i}` })));
    expect((await a.call("board_resume")).text).toContain("另外 3 項");
  });

  it("warns when the source ref moved since import, and stays quiet otherwise", async () => {
    const a = await app();
    const repo = makeDemoRepo();
    await a.call("board_import", { board: "demo", repo, path: "docs/architecture/nodes.json", ref: "feat/survey" });
    expect((await a.call("board_resume")).text).not.toContain("已更新");
    gitIn(repo, "checkout", "-q", "feat/survey");
    fs.appendFileSync(path.join(repo, "docs/decisions.md"), "\n## D-003\n");
    gitIn(repo, "commit", "-qam", "d3");
    const t = (await a.call("board_resume")).text;
    expect(t).toContain("feat/survey 已更新為");
  });

  it("warns when the ref no longer exists", async () => {
    const a = await app();
    const repo = makeDemoRepo();
    await a.call("board_import", { board: "demo", repo, path: "docs/architecture/nodes.json", ref: "feat/survey" });
    gitIn(repo, "branch", "-q", "-D", "feat/survey");
    expect((await a.call("board_resume")).text).toContain("無法解析");
  });

  it("errors when there are no boards", async () => {
    const a = await app();
    const r = await a.call("board_resume");
    expect(r.isError).toBe(true);
    expect(r.text).toContain("還沒有任何白板");
  });
});

describe("node_context / board_source_read", () => {
  async function withRepo() {
    const a = await app();
    const repo = makeDemoRepo();
    await a.call("board_import", { board: "demo", repo, path: "docs/architecture/nodes.json", ref: "feat/survey" });
    return { a, repo };
  }

  it("finds references for a node and reads them", async () => {
    const { a } = await withRepo();
    const r = await a.call("node_context", { node: "C1" });
    const j = JSON.parse(r.text);
    expect(j.node.title).toBe("權限與權杖");
    expect(j.incoming.map((e: { from: string }) => e.from)).toEqual(["B2"]);
    expect(j.references.some((x: { heading: string }) => x.heading.includes("D-002"))).toBe(true);
    const ref = j.references.find((x: { file: string }) => x.file === "docs/decisions.md");
    const [s, e] = ref.lines.split("-").map(Number);
    const read = await a.call("board_source_read", { path: ref.file, start: s, end: e });
    expect(read.text).toContain("Ed25519");
    expect(read.text).toContain("（feat/survey）");
  });

  it("errors for unknown nodes and boards without a project", async () => {
    const { a } = await withRepo();
    expect((await a.call("node_context", { node: "ZZ9" })).isError).toBe(true);
    await a.call("board_import", { board: "loose", json: DEMO_JSON });
    const r = await a.call("node_context", { node: "A1", board: "loose" });
    expect(JSON.parse(r.text).note).toContain("沒有關聯專案");
    expect((await a.call("board_source_read", { path: "README.md", board: "loose" })).text).toContain("沒有關聯專案");
  });

  it("source_read: ref override, worktree with empty ref, traversal and missing files", async () => {
    const { a, repo } = await withRepo();
    fs.writeFileSync(path.join(repo, "docs/decisions.md"), "# 工作目錄版本\n");
    expect((await a.call("board_source_read", { path: "docs/decisions.md" })).text).toContain("D-001");
    expect((await a.call("board_source_read", { path: "docs/decisions.md", ref: "" })).text).toContain("工作目錄版本");
    expect((await a.call("board_source_read", { path: "docs/decisions.md", ref: "main" })).text).toContain("D-001");
    for (const p of ["../x", "/etc/passwd", "docs/nope.md"]) {
      expect((await a.call("board_source_read", { path: p })).isError, p).toBe(true);
    }
    expect((await a.call("board_source_read", { path: "docs/decisions.md", ref: "-x" })).isError).toBe(true);
  });

  it("node_context with a ref override and maxSections", async () => {
    const { a } = await withRepo();
    const r = JSON.parse((await a.call("node_context", { node: "B2", ref: "main", maxSections: 1 })).text);
    expect(r.references).toHaveLength(1);
    expect(r.source.ref).toBe("main");
    expect(r.truncated).toBeGreaterThan(0);
  });
});

describe("describeAnnotation", () => {
  const model: ArchModel = { bands: [], nodes: [{ id: "A", title: "甲" }], edges: [] };
  it("formats confidence with two decimals and marks old annotations", () => {
    expect(describeAnnotation(ann({ id: "a-1", nodes: ["A"], isNew: false, confidence: 0.666 }), model)).toBe("［舊］圈選｜A「甲」｜信心 0.67");
  });
  it("connect without from/to falls back to nodes", () => {
    expect(describeAnnotation(ann({ id: "a-1", kind: "connect", nodes: ["A"] }), model)).toContain("A「甲」");
  });
});

describe("isolation", () => {
  it("never writes outside SKETCHPAD_HOME", async () => {
    const outside = tmpDir();
    const a = await app();
    const repo = makeDemoRepo();
    const repoBefore = fs.readdirSync(repo).sort();
    await a.call("board_import", { board: "demo", repo, path: "docs/architecture/nodes.json", ref: "feat/survey" });
    await a.call("board_open", { board: "demo" });
    await a.call("node_context", { node: "B2" });
    await a.call("board_close");
    expect(fs.readdirSync(repo).sort()).toEqual(repoBefore);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(a.home, "boards/demo/model.json"))).toBe(true);
  });
});
