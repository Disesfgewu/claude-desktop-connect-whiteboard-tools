import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertBoardName, sketchpadHome, Store } from "../../mcp/src/store";
import type { Annotation, SubmitPayload } from "../../shared/types";
import { PNG_1x1, tmpDir } from "../helpers/app";

const ann = (id: string, isNew = true): Annotation => ({
  id,
  kind: "note",
  elementIds: [id.slice(2)],
  bbox: { x: 0, y: 0, w: 10, h: 10 },
  nodes: [],
  edges: [],
  isNew,
  needsCrop: true,
  confidence: 0.5,
});

const payload = (over: Partial<SubmitPayload> = {}): SubmitPayload => ({
  canvas: "main",
  elements: [{ id: "x", version: 1 }],
  annotations: [ann("a-x")],
  crops: [],
  versions: { x: 1 },
  ...over,
});

function fresh() {
  const s = new Store(tmpDir());
  s.putBoard("b", { bands: [], nodes: [{ id: "A", title: "a" }], edges: [] });
  return s;
}

describe("board names", () => {
  it.each(["arch", "proj-arch_2", "架構討論", "A".repeat(64), "x"])("accepts %s", (n) => {
    expect(assertBoardName(n)).toBe(n);
  });
  it.each(["", ".", "..", "../x", "a/b", "a\\b", "a b", "a.b", "A".repeat(65), "a\0b", "~", "%2e%2e", "a\nb"])(
    "rejects %j",
    (n) => {
      expect(() => assertBoardName(n)).toThrow();
    },
  );
});

describe("Store paths", () => {
  it("defaults to ~/.sketchpad and honours SKETCHPAD_HOME", () => {
    const old = process.env.SKETCHPAD_HOME;
    delete process.env.SKETCHPAD_HOME;
    expect(sketchpadHome()).toBe(path.join(os.homedir(), ".sketchpad"));
    process.env.SKETCHPAD_HOME = "/tmp/sp-x";
    expect(sketchpadHome()).toBe("/tmp/sp-x");
    if (old === undefined) delete process.env.SKETCHPAD_HOME;
    else process.env.SKETCHPAD_HOME = old;
  });

  it("guards writes and deletes against prefix tricks", () => {
    const home = tmpDir();
    const s = new Store(home);
    expect(() => s.writeFile(home + "-evil/x", "x")).toThrow("拒絕寫入");
    expect(() => s.writeFile(path.join(home, "../x"), "x")).toThrow("拒絕寫入");
    expect(() => s.remove(path.dirname(home))).toThrow("拒絕寫入");
    s.writeFile(path.join(home, "a/b/c.txt"), "ok");
    expect(fs.readFileSync(path.join(home, "a/b/c.txt"), "utf8")).toBe("ok");
  });

  it("writes atomically (no leftover temp files) and applies file mode", () => {
    const home = tmpDir();
    const s = new Store(home);
    for (let i = 0; i < 20; i++) s.writeJson(path.join(home, "f.json"), { i });
    expect(fs.readdirSync(home)).toEqual(["f.json"]);
    s.writeJson(path.join(home, "secret.json"), { t: 1 }, 0o600);
    expect(fs.statSync(path.join(home, "secret.json")).mode & 0o777).toBe(0o600);
  });

  it("rejects canvas names that could escape the board directory", () => {
    const s = fresh();
    for (const c of ["../x", "a/b", "", "a\\b", "x".repeat(65)]) {
      expect(() => s.saveDraft("b", { canvas: c, elements: [], savedAt: "" })).toThrow();
      expect(() => s.getDraft("b", c)).toThrow();
    }
    expect(s.saveDraft("b", { canvas: "E1", elements: [], savedAt: "" }).canvas).toBe("E1");
  });
});

describe("boards", () => {
  it("handles an empty or missing home", () => {
    const s = new Store(path.join(tmpDir(), "does-not-exist"));
    expect(s.listBoards()).toEqual([]);
    expect(s.getLastBoard()).toBeUndefined();
    expect(s.hasBoard("x")).toBe(false);
    expect(() => s.getMeta("x")).toThrow("找不到白板");
    expect(() => s.getModel("x")).toThrow();
  });

  it("skips corrupted board.json in listings", () => {
    const s = fresh();
    s.putBoard("ok2", { bands: [], nodes: [], edges: [] });
    fs.writeFileSync(path.join(s.boardDir("b"), "board.json"), "{not json");
    expect(s.listBoards().map((b) => b.name)).toEqual(["ok2"]);
  });

  it("sorts boards by last update and remembers the last board", async () => {
    const s = new Store(tmpDir());
    s.putBoard("one", { bands: [], nodes: [], edges: [] });
    await new Promise((r) => setTimeout(r, 5));
    s.putBoard("two", { bands: [], nodes: [], edges: [] });
    expect(s.listBoards().map((b) => b.name)).toEqual(["two", "one"]);
    expect(s.getLastBoard()).toBe("two");
    await new Promise((r) => setTimeout(r, 5));
    s.touch("one");
    expect(s.getLastBoard()).toBe("one");
    expect(s.listBoards()[0].name).toBe("one");
  });

  it("falls back to the newest board when state.json points to a deleted board", () => {
    const s = new Store(tmpDir());
    s.putBoard("keep", { bands: [], nodes: [], edges: [] });
    s.putBoard("gone", { bands: [], nodes: [], edges: [] });
    s.remove(s.boardDir("gone"));
    expect(s.getLastBoard()).toBe("keep");
  });

  it("re-importing replaces the model but keeps rounds, drafts, createdAt and source", () => {
    const s = fresh();
    s.putBoard("b", { bands: [], nodes: [{ id: "A", title: "a" }], edges: [] }, { kind: "nodes-json", repo: "/r", ref: "main" }, "T");
    s.addRound("b", payload());
    const created = s.getMeta("b").createdAt;
    const m = s.putBoard("b", { bands: [], nodes: [{ id: "B", title: "b" }], edges: [] });
    expect(m.rounds).toBe(1);
    expect(m.createdAt).toBe(created);
    expect(m.source?.repo).toBe("/r");
    expect(m.title).toBe("T");
    expect(s.getModel("b").nodes[0].id).toBe("B");
    expect(s.getDraft("b", "main")).toBeTruthy();
  });
});

describe("rounds", () => {
  it("numbers rounds sequentially across canvases and tracks lastVersions per canvas", () => {
    const s = fresh();
    s.addRound("b", payload({ versions: { x: 1 } }));
    s.addRound("b", payload({ canvas: "E1", versions: { y: 9 } }));
    s.addRound("b", payload({ versions: { x: 2 } }));
    expect(s.listRounds("b").map((r) => [r.round, r.canvas])).toEqual([
      [1, "main"],
      [2, "E1"],
      [3, "main"],
    ]);
    expect(s.lastVersions("b", "main")).toEqual({ x: 2 });
    expect(s.lastVersions("b", "E1")).toEqual({ y: 9 });
    expect(s.lastVersions("b", "F7")).toBeUndefined();
    expect(s.getMeta("b").lastCanvas).toBe("main");
  });

  it("keeps round order beyond 9999 rounds lexically sortable up to R9999 and still lists R10000", () => {
    const s = fresh();
    // 直接把計數器調到 9998
    const meta = s.getMeta("b");
    s.writeJson(path.join(s.boardDir("b"), "board.json"), { ...meta, rounds: 9998 });
    s.addRound("b", payload());
    s.addRound("b", payload());
    s.addRound("b", payload());
    expect(s.listRounds("b").map((r) => r.round)).toEqual([9999, 10000, 10001]);
  });

  it("counts new annotations and stores the full image and crops", () => {
    const s = fresh();
    const r = s.addRound(
      "b",
      payload({
        annotations: [ann("a-x"), ann("a-y", false)],
        fullPng: PNG_1x1,
        crops: [{ annotationId: "a-x", png: PNG_1x1 }],
      }),
    );
    expect(r.annotationCount).toBe(2);
    expect(r.newAnnotationCount).toBe(1);
    const got = s.getRound("b", 1);
    expect(got.fullPng && fs.existsSync(got.fullPng)).toBeTruthy();
    expect(Object.keys(got.crops)).toEqual(["a-x"]);
  });

  it("ignores crops for unknown or unsafe annotation ids", () => {
    const s = fresh();
    s.addRound(
      "b",
      payload({
        annotations: [ann("a-x"), { ...ann("a-x"), id: "../../evil" }],
        crops: [
          { annotationId: "a-nope", png: PNG_1x1 },
          { annotationId: "../../evil", png: PNG_1x1 },
        ],
      }),
    );
    const dir = s.roundDir("b", 1);
    expect(fs.existsSync(path.join(dir, "crops"))).toBe(false);
    expect(fs.existsSync(path.join(s.boardDir("b"), "evil.png"))).toBe(false);
  });

  it.each([
    ["not a data url", "hello"],
    ["jpeg data url", "data:image/jpeg;base64,/9j/4AAQ"],
    ["png header missing", "data:image/png;base64," + Buffer.from("not a png at all").toString("base64")],
    ["empty png", "data:image/png;base64,"],
  ])("rejects an invalid full image (%s) without leaving a partial round", (_n, bad) => {
    const s = fresh();
    expect(() => s.addRound("b", payload({ fullPng: bad }))).toThrow();
    expect(s.listRounds("b")).toEqual([]);
    expect(s.getMeta("b").rounds).toBe(0);
    expect(fs.existsSync(s.roundDir("b", 1))).toBe(false);
    // 下一輪仍然是 R1
    expect(s.addRound("b", payload()).round).toBe(1);
  });

  it("rejects an invalid crop without leaving a partial round", () => {
    const s = fresh();
    expect(() => s.addRound("b", payload({ crops: [{ annotationId: "a-x", png: "data:image/png;base64,AAAA" }] }))).toThrow();
    expect(fs.existsSync(s.roundDir("b", 1))).toBe(false);
  });

  it("markRead is idempotent and keeps the first readAt", async () => {
    const s = fresh();
    s.addRound("b", payload());
    s.markRead("b", 1);
    const first = s.listRounds("b")[0].readAt;
    await new Promise((r) => setTimeout(r, 5));
    s.markRead("b", 1);
    expect(s.listRounds("b")[0].readAt).toBe(first);
    expect(() => s.markRead("b", 99)).not.toThrow();
  });

  it("getRound reports a missing round clearly", () => {
    const s = fresh();
    expect(() => s.getRound("b", 1)).toThrow("第 1 輪");
  });

  it("submitting also saves the draft as the submitted scene", () => {
    const s = fresh();
    s.addRound("b", payload({ elements: [{ id: "q", version: 4 }], view: { scrollX: 1, scrollY: 2, zoom: 0.5 } }));
    const d = s.getDraft("b", "main")!;
    expect(d.elements).toEqual([{ id: "q", version: 4 }]);
    expect(d.view).toEqual({ scrollX: 1, scrollY: 2, zoom: 0.5 });
  });
});
