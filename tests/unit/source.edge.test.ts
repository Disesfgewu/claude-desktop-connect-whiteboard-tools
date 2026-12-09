import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  expandHome,
  git,
  grepSource,
  idPattern,
  nodeContext,
  readLines,
  readSourceFile,
  resolveCommit,
  resolveRepo,
  titleCore,
} from "../../mcp/src/source";
import type { ArchModel, BoardSource } from "../../shared/types";
import { tmpDir } from "../helpers/app";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function repoWith(files: Record<string, string>, opts: { git?: boolean } = {}): string {
  const dir = tmpDir("sketchpad-src-");
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  if (opts.git !== false) {
    const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { env: ENV, stdio: "pipe" });
    g("init", "-q", "-b", "main");
    g("add", "-A");
    g("commit", "-q", "-m", "init", "--allow-empty");
  }
  return dir;
}

function snapshotGit(dir: string) {
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  const files = fs.readdirSync(path.join(dir, ".git")).sort();
  return { head: g("rev-parse", "HEAD"), status: g("status", "--porcelain"), refs: g("for-each-ref"), files };
}

const model = (nodes: { id: string; title: string; owner?: string }[], edges: { from: string; to: string; label?: string }[] = []): ArchModel => ({
  bands: [],
  nodes,
  edges,
});

describe("git allowlist", () => {
  it.each([
    ["commit"], ["checkout"], ["fetch"], ["pull"], ["push"], ["reset"], ["clean"], ["config"], ["gc"],
    ["update-ref"], ["branch"], ["tag"], ["stash"], ["worktree"], ["remote"], ["-c"], ["--git-dir=/x"],
  ])("refuses git %s", (sub) => {
    expect(() => git("/tmp", [sub])).toThrow("唯讀");
  });

  it.each(["-O", "-Ovim", "--open-files-in-pager", "--output=/tmp/x", "--exec=x", "--ext-diff", "-c", "--config=x"])(
    "refuses dangerous option %s",
    (opt) => {
      expect(() => git("/tmp", ["show", opt])).toThrow("唯讀");
    },
  );

  it("allows arguments after -- even if they look like options", async () => {
    const repo = repoWith({ "-O.md": "x" });
    await expect(git(repo, ["ls-files", "--", "-O.md"])).resolves.toContain("-O.md");
  });

  it.each(["--output=/tmp/sketchpad-pwn", "-p", "--format=%H", "-", "--", "a b", "x\ny", ""])(
    "rejects unsafe ref %j when reading",
    async (ref) => {
      const repo = repoWith({ "a.md": "hi" });
      await expect(readSourceFile(repo, "a.md", ref || "-")).rejects.toThrow();
    },
  );

  it("an --output ref cannot write a file", async () => {
    const repo = repoWith({ "a.md": "hi" });
    const target = path.join(os.tmpdir(), `sketchpad-pwn-${Date.now()}`);
    await expect(readSourceFile(repo, "a.md", `--output=${target}`)).rejects.toThrow();
    await expect(resolveCommit(repo, `--output=${target}`)).rejects.toThrow();
    expect(fs.existsSync(target)).toBe(false);
  });

  it("grep with a fixed pattern that looks like an option still works", async () => {
    const repo = repoWith({ "a.md": "使用 -O3 最佳化\n--output 參數\n" });
    expect((await grepSource(repo, "-O3 最佳化", { fixed: true })).map((h) => h.line)).toEqual([1]);
    expect((await grepSource(repo, "--output", { fixed: true })).map((h) => h.line)).toEqual([2]);
  });
});

describe("paths", () => {
  it("expandHome", () => {
    expect(expandHome("~")).toBe(os.homedir());
    expect(expandHome("~/x")).toBe(path.join(os.homedir(), "x"));
    expect(expandHome("/a/~/b")).toBe("/a/~/b");
    expect(expandHome("~user/x")).toBe("~user/x");
  });

  it("resolveRepo rejects missing paths and files", () => {
    expect(() => resolveRepo("/definitely/not/here")).toThrow("找不到專案");
    const f = path.join(tmpDir(), "file.txt");
    fs.writeFileSync(f, "x");
    expect(() => resolveRepo(f)).toThrow("找不到專案");
  });

  it.each(["../x", "/etc/passwd", "a/../../x", "a\0b", "..", "./../x"])("rejects %j", async (p) => {
    const repo = repoWith({ "a.md": "x" });
    await expect(readSourceFile(repo, p)).rejects.toThrow();
    await expect(readSourceFile(repo, p, "HEAD")).rejects.toThrow();
  });

  it("normalises harmless relative paths", async () => {
    const repo = repoWith({ "docs/a.md": "內容" });
    expect(await readSourceFile(repo, "./docs/../docs/a.md")).toBe("內容");
    expect(await readSourceFile(repo, "docs\\a.md")).toBe("內容");
    expect(await readSourceFile(repo, "docs/a.md", "HEAD")).toBe("內容");
  });

  it("does not follow symlinks that point outside the project (worktree mode)", async () => {
    const outside = tmpDir();
    fs.writeFileSync(path.join(outside, "secret.txt"), "SECRET");
    const repo = repoWith({ "a.md": "x" }, { git: false });
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(repo, "link.txt"));
    fs.symlinkSync(outside, path.join(repo, "linkdir"));
    await expect(readSourceFile(repo, "link.txt")).rejects.toThrow();
    await expect(readSourceFile(repo, "linkdir/secret.txt")).rejects.toThrow();
    const hits = await grepSource(repo, "SECRET", { fixed: true });
    expect(hits).toEqual([]);
  });

  it("grep in a non-git folder survives symlink loops", async () => {
    const repo = repoWith({ "docs/a.md": "E1 在這裡" }, { git: false });
    fs.symlinkSync(repo, path.join(repo, "docs/loop"));
    const hits = await grepSource(repo, idPattern("E1"));
    expect(hits.map((h) => h.file)).toEqual(["docs/a.md"]);
  });

  it("grep in a non-git folder skips binaries, node_modules and huge files", async () => {
    const repo = repoWith(
      {
        "a.md": "E1",
        "node_modules/x/b.md": "E1",
        "bin.dat": "E1\0\0\0",
      },
      { git: false },
    );
    fs.writeFileSync(path.join(repo, "big.md"), "E1\n" + "x".repeat(5 * 1024 * 1024));
    const hits = await grepSource(repo, idPattern("E1"));
    expect(hits.map((h) => h.file)).toEqual(["a.md"]);
  });
});

describe("grep", () => {
  it("returns [] when nothing matches (git grep exit code 1)", async () => {
    const repo = repoWith({ "a.md": "hello" });
    await expect(grepSource(repo, "zzz", { fixed: true })).resolves.toEqual([]);
    await expect(grepSource(repo, "zzz", { fixed: true, ref: "HEAD" })).resolves.toEqual([]);
  });

  it("throws for a ref that does not exist", async () => {
    const repo = repoWith({ "a.md": "hello" });
    await expect(grepSource(repo, "hello", { fixed: true, ref: "nope/branch" })).rejects.toThrow();
  });

  it("reads the ref version, not uncommitted worktree changes", async () => {
    const repo = repoWith({ "a.md": "E1 舊\n" });
    fs.writeFileSync(path.join(repo, "a.md"), "E1 新\n");
    expect((await grepSource(repo, idPattern("E1"), { ref: "HEAD" }))[0].text).toBe("E1 舊");
    expect((await grepSource(repo, idPattern("E1")))[0].text).toBe("E1 新");
  });

  it("parses file names containing colons and line numbers correctly", async () => {
    const repo = repoWith({ "docs/a:b.md": "x\nE1: 12:34\n" });
    const hits = await grepSource(repo, idPattern("E1"), { ref: "HEAD" });
    expect(hits).toEqual([{ file: "docs/a:b.md", line: 2, text: "E1: 12:34" }]);
  });

  it("limits the search to searchPaths", async () => {
    const repo = repoWith({ "docs/a.md": "E1", "src/b.md": "E1" });
    expect((await grepSource(repo, idPattern("E1"), { paths: ["docs"] })).map((h) => h.file)).toEqual(["docs/a.md"]);
    await expect(grepSource(repo, idPattern("E1"), { paths: ["../x"] })).rejects.toThrow();
  });

  it.each([
    ["F19-V2", "使用 F19-V2 格式", "F19-V20 不是"],
    ["a.b", "節點 a.b 在此", "axb 不是"],
    ["C(1)", "看 C(1)", "C11 不是"],
    ["E1", "見 E1、F7", "E10 不是"],
    ["SP-07", "SP-07 報告", "SP-070 不是"],
  ])("id %s matches exactly", async (id, yes, no) => {
    const repo = repoWith({ "a.md": `${yes}\n${no}\n` });
    const hits = await grepSource(repo, idPattern(id), { ref: "HEAD" });
    expect(hits.map((h) => h.line)).toEqual([1]);
  });

  it("titleCore", () => {
    expect(titleCore("⑪ 權限與權杖")).toBe("權限與權杖");
    expect(titleCore("M 冷啟動案例庫")).toBe("冷啟動案例庫");
    expect(titleCore("⑨ 效果達標？")).toBe("效果達標");
    expect(titleCore("預測到？")).toBe("預測到");
    expect(titleCore("是")).toBeUndefined();
    expect(titleCore("")).toBeUndefined();
    expect(titleCore("Kafka 原始攝取")).toBe("Kafka 原始攝取");
  });
});

describe("readLines", () => {
  const body = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join("\n");
  it.each([
    [{}, 1, 400, true],
    [{ start: 990 }, 990, 1000, false],
    [{ start: 10, end: 12 }, 10, 12, true],
    [{ start: 10, end: 5 }, 10, 5, true],
    [{ start: 5000 }, 5000, 1000, false],
    [{ start: 0 }, 1, 400, true],
    [{ start: 1, end: 2000 }, 1, 400, true],
    [{ start: 1, maxLines: 3 }, 1, 3, true],
  ])("%j", async (opts, start, end, more) => {
    const repo = repoWith({ "a.md": body });
    const r = await readLines(repo, "a.md", { ref: "HEAD", ...opts });
    expect([r.start, r.end, r.more]).toEqual([start, end, more]);
    expect(r.totalLines).toBe(1000);
    const n = Math.max(0, end - start + 1);
    expect(r.body ? r.body.split("\n").length : 0).toBe(n);
    if (n) expect(r.body.split("\n")[0]).toMatch(new RegExp(`^\\s*${start}  line ${start}$`));
  });

  it("handles empty files", async () => {
    const repo = repoWith({ "e.md": "" });
    const r = await readLines(repo, "e.md", { ref: "HEAD" });
    expect(r.totalLines).toBe(1);
    expect(r.more).toBe(false);
  });

  it("reports missing files", async () => {
    const repo = repoWith({ "a.md": "x" });
    await expect(readLines(repo, "nope.md", { ref: "HEAD" })).rejects.toThrow();
    await expect(readLines(repo, "nope.md")).rejects.toThrow();
  });
});

describe("nodeContext", () => {
  const src = (repo: string, extra: Partial<BoardSource> = {}): BoardSource => ({ kind: "nodes-json", repo, ref: "HEAD", ...extra });

  it("throws for an unknown node and explains when there is no project", async () => {
    const m = model([{ id: "A", title: "甲" }]);
    await expect(nodeContext(m, undefined, "Z")).rejects.toThrow("Z");
    const r = (await nodeContext(m, undefined, "A")) as { references: unknown[]; note: string };
    expect(r.references).toEqual([]);
    expect(r.note).toContain("沒有關聯專案");
  });

  it("returns incoming/outgoing edges with titles and labels", async () => {
    const m = model(
      [{ id: "A", title: "甲" }, { id: "B", title: "乙" }, { id: "C", title: "丙" }],
      [{ from: "A", to: "B", label: "F01" }, { from: "B", to: "C" }, { from: "B", to: "B" }],
    );
    const r = (await nodeContext(m, undefined, "B")) as { incoming: { from: string; fromTitle: string; label?: string }[]; outgoing: { to: string }[] };
    expect(r.incoming.map((e) => [e.from, e.fromTitle, e.label])).toEqual([["A", "甲", "F01"], ["B", "乙", undefined]]);
    expect(r.outgoing.map((e) => e.to)).toEqual(["C", "B"]);
  });

  it("assigns hits to the deepest heading and ignores headings inside code fences", async () => {
    const repo = repoWith({
      "r.md": [
        "intro E1",
        "# 一",
        "## 1.1",
        "E1 在 1.1",
        "```",
        "# 不是標題",
        "E1 在程式碼",
        "```",
        "~~~",
        "## 也不是",
        "~~~",
        "## 1.2",
        "E1 在 1.2",
        "# 二",
        "沒有",
      ].join("\n"),
    });
    const r = (await nodeContext(model([{ id: "E1", title: "某某某" }]), src(repo), "E1")) as {
      references: { heading: string; lines: string; idHitLines: number[] }[];
    };
    const byHeading = Object.fromEntries(r.references.map((x) => [x.heading, x]));
    expect(Object.keys(byHeading).sort()).toEqual(["(檔案開頭)", "1.1", "1.2"]);
    expect(byHeading["1.1"].idHitLines).toEqual([4, 7]);
    expect(byHeading["1.1"].lines).toBe("3-11");
    expect(byHeading["1.2"].lines).toBe("12-13");
    expect(byHeading["(檔案開頭)"].lines).toBe("1-1");
  });

  it("recognises headings in CRLF files", async () => {
    const repo = repoWith({ "r.md": "# 標題一\r\nE1 here\r\n# 標題二\r\n" });
    const r = (await nodeContext(model([{ id: "E1", title: "某某某" }]), src(repo), "E1")) as {
      references: { heading: string; lines: string }[];
    };
    expect(r.references.map((x) => x.heading)).toEqual(["標題一"]);
    expect(r.references[0].lines).toBe("1-2");
  });

  it("ranks the owner's report first and excludes the architecture file, evidence, csv and html", async () => {
    const repo = repoWith({
      "docs/arch/nodes.json": '{"id":"E1"}',
      "docs/SP-07/REPORT.md": "# 方法\nE1 用白名單\n",
      "docs/SP-02/REPORT.md": "# 其他\nE1 提到一次\nE1 提到兩次\nE1 三次\n",
      "docs/SP-07/evidence/run.md": "E1",
      "docs/data.csv": "E1,1",
      "docs/flow.html": "<p>E1</p>",
      "docs/decisions.md": "## D-001\nE1 決定\n",
    });
    const r = (await nodeContext(
      model([{ id: "E1", title: "規則與來源驗證", owner: "SP-07" }]),
      src(repo, { path: "docs/arch/nodes.json" }),
      "E1",
    )) as { references: { file: string }[] };
    const files = r.references.map((x) => x.file);
    expect(files[0]).toBe("docs/SP-07/REPORT.md");
    expect(files).toContain("docs/decisions.md");
    for (const bad of ["docs/arch/nodes.json", "docs/SP-07/evidence/run.md", "docs/data.csv", "docs/flow.html"]) {
      expect(files).not.toContain(bad);
    }
  });

  it("also finds sections that mention only the title", async () => {
    const repo = repoWith({ "r.md": "# 第三章\n規則與來源驗證採白名單\n" });
    const r = (await nodeContext(model([{ id: "E1", title: "⑥ 規則與來源驗證" }]), src(repo), "E1")) as {
      references: { heading: string; titleHitLines: number[] }[];
    };
    expect(r.references[0]).toMatchObject({ heading: "第三章", titleHitLines: [2] });
  });

  it("truncates to maxSections and reports how many were cut", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`r${i}.md`] = `# s${i}\nE1\n`;
    const repo = repoWith(files);
    const r = (await nodeContext(model([{ id: "E1", title: "某某某" }]), src(repo), "E1", { maxSections: 5 })) as {
      references: unknown[];
      truncated: number;
      totals: { sections: number };
    };
    expect(r.references).toHaveLength(5);
    expect(r.truncated).toBe(25);
    expect(r.totals.sections).toBe(30);
  });

  it("works on a project that is not a git repository (worktree mode)", async () => {
    const repo = repoWith({ "r.md": "# 章\nE1\n" }, { git: false });
    const r = (await nodeContext(model([{ id: "E1", title: "某某某" }]), { kind: "inline", repo }, "E1")) as {
      references: { file: string }[];
    };
    expect(r.references.map((x) => x.file)).toEqual(["r.md"]);
  });

  it("never modifies the repository", async () => {
    const repo = repoWith({ "r.md": "# 章\nE1\n", "s.md": "規則驗證\n" });
    const before = snapshotGit(repo);
    const m = model([{ id: "E1", title: "規則驗證" }]);
    await nodeContext(m, src(repo), "E1");
    await nodeContext(m, src(repo, { ref: undefined }), "E1");
    await readLines(repo, "r.md", { ref: "HEAD" });
    await resolveCommit(repo, "HEAD");
    expect(snapshotGit(repo)).toEqual(before);
  });
});
