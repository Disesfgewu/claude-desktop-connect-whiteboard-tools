import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_FIXTURE, makeDemoRepo, startMcp, tempHome, urlsFrom, type McpHandle } from "../helpers/mcp";

const DEMO_JSON = fs.readFileSync(path.join(DEMO_FIXTURE, "docs/architecture/nodes.json"), "utf8");

type Rect = { x: number; y: number; w: number; h: number };

let port = 18790;
const nextPort = () => ++port;

async function waitBoard(page: Page) {
  await page.waitForFunction(() => {
    const sp = (window as unknown as { __sketchpad?: { api?: unknown } }).__sketchpad;
    return !!sp?.api;
  });
  // 等初始化（選筆、縮放）完成
  await page.waitForTimeout(400);
}

async function nodeRect(page: Page, id: string): Promise<Rect> {
  return page.evaluate((nid) => {
    const sp = (window as unknown as { __sketchpad: { layout: { nodes: { id: string; rect: Rect }[] } } }).__sketchpad;
    return sp.layout.nodes.find((n) => n.id === nid)!.rect;
  }, id);
}

/** 場景座標 → 螢幕座標 */
async function toScreen(page: Page, x: number, y: number) {
  return page.evaluate(
    ([sx, sy]) => {
      const api = (window as unknown as { __sketchpad: { api: { getAppState: () => { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number } } } }).__sketchpad.api;
      const s = api.getAppState();
      return { x: (sx + s.scrollX) * s.zoom.value + s.offsetLeft, y: (sy + s.scrollY) * s.zoom.value + s.offsetTop };
    },
    [x, y],
  );
}

/** 用真實的指標事件畫一圈（圍住某個場景矩形） */
async function drawCircle(page: Page, r: Rect, pad = 30) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = r.w / 2 + pad;
  const ry = r.h / 2 + pad;
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * Math.PI * 2 * 0.97;
    pts.push(await toScreen(page, cx + rx * Math.cos(t), cy + ry * Math.sin(t)));
  }
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.mouse.up();
}

async function drawScribble(page: Page, x: number, y: number) {
  const pts = [
    [0, 0], [14, 22], [26, 2], [40, 24], [52, 4], [64, 26],
  ];
  const first = await toScreen(page, x, y);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [dx, dy] of pts.slice(1)) {
    const p = await toScreen(page, x + dx, y + dy);
    await page.mouse.move(p.x, p.y, { steps: 3 });
  }
  await page.mouse.up();
}

function gitState(repo: string) {
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  return { head: g("rev-parse", "HEAD"), branch: g("branch", "--show-current"), status: g("status", "--porcelain") };
}

async function portOpen(p: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

test.describe("P0", () => {
  let mcp: McpHandle | undefined;
  let mcp2: McpHandle | undefined;
  test.afterEach(async () => {
    await mcp2?.close().catch(() => {});
    await mcp?.close().catch(() => {});
    mcp = mcp2 = undefined;
  });

  test("圈選節點並送出，Claude 讀到錨定的節點與局部圖；專案保持唯讀", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "滑鼠繪圖流程只在 chromium 跑");
    const repo = makeDemoRepo();
    const before = gitState(repo);
    const p = nextPort();
    mcp = await startMcp({ port: p });

    const imp = await mcp.call("board_import", {
      board: "demo",
      repo,
      path: "docs/architecture/nodes.json",
      ref: "feat/survey",
    });
    expect(imp.isError, imp.text).toBe(false);
    expect(imp.text).toContain("7 節點");

    const open = await mcp.call("board_open", { board: "demo" });
    expect(open.images).toHaveLength(1); // QR code
    const { local, lan } = urlsFrom(open.text);
    expect(lan).toContain(`:${p}/?t=`);

    await page.goto(local);
    await waitBoard(page);
    await drawCircle(page, await nodeRect(page, "B2"));
    const b2 = await nodeRect(page, "B2");
    await drawScribble(page, b2.x + b2.w + 40, b2.y - 10);
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1");

    const fb = await mcp.call("board_get_feedback", {});
    expect(fb.isError, fb.text).toBe(false);
    expect(fb.text).toContain("R1");
    expect(fb.text).toMatch(/圈選｜B2「規則驗證」/);
    expect(fb.text).toContain("含手寫");
    expect(fb.images.length).toBeGreaterThanOrEqual(2); // 整張圖 + 局部圖

    const ctx = await mcp.call("node_context", { node: "B2" });
    const refs = JSON.parse(ctx.text).references as { file: string; heading: string; lines: string }[];
    expect(refs[0].file).toBe("docs/reports/SP-02-decision/REPORT.md");
    expect(refs.some((r) => r.heading.includes("3.1"))).toBe(true);
    expect(refs.some((r) => r.file === "docs/decisions.md" && r.heading.includes("D-001"))).toBe(true);

    const read = await mcp.call("board_source_read", { path: refs[0].file, start: 7, end: 14 });
    expect(read.text).toContain("白名單");

    const resume = await mcp.call("board_resume", {});
    expect(resume.text).toContain("已送出 1 輪");
    expect(resume.text).toContain("已讀");

    expect(gitState(repo)).toEqual(before);
  });

  test("草稿自動存檔；對話結束後新對話接續，畫面與接續摘要正確", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium");
    const home = tempHome();
    const p = nextPort();
    mcp = await startMcp({ home, port: p });
    await mcp.call("board_import", { board: "demo", json: DEMO_JSON });
    const { local } = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    await page.goto(local);
    await waitBoard(page);
    const a1 = await nodeRect(page, "A1");
    await drawScribble(page, a1.x + 20, a1.y + a1.h + 20);
    await expect
      .poll(() => {
        const f = path.join(home, "boards/demo/drafts/main.json");
        return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")).elements as unknown[]).length : 0;
      }, { timeout: 8000 })
      .toBe(1);

    // 對話關閉：MCP 程序結束，伺服器跟著關、連接埠釋放
    await mcp.close();
    mcp = undefined;
    await expect.poll(() => portOpen(p), { timeout: 5000 }).toBe(false);
    await expect(page.getByTestId("banner-offline")).toBeVisible();

    // 新對話
    mcp = await startMcp({ home, port: p });
    const resume = await mcp.call("board_resume", {});
    expect(resume.text).toContain("草稿 1 個筆跡元素，其中 1 個尚未送出");
    expect(resume.text).toContain("伺服器未開啟");
    const open2 = urlsFrom((await mcp.call("board_open", {})).text);
    // 對話意外結束後重開沿用 token，平板原本的網址仍然有效
    expect(open2.local).toBe(local);
    await page.reload();
    await waitBoard(page);
    const userCount = await page.evaluate(() => {
      const api = (window as unknown as { __sketchpad: { api: { getSceneElements: () => { customData?: { layer?: string } }[] } } }).__sketchpad.api;
      return api.getSceneElements().filter((e) => e.customData?.layer !== "arch").length;
    });
    expect(userCount).toBe(1);
  });

  test("關閉白板會釋放連接埠；多個對話共用同一個伺服器；舊網址失效", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium");
    const home = tempHome();
    const p = nextPort();
    mcp = await startMcp({ home, port: p });
    expect(await portOpen(p)).toBe(false); // 沒開白板時不監聽
    await mcp.call("board_import", { board: "demo", json: DEMO_JSON });
    const first = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    expect(await portOpen(p)).toBe(true);

    mcp2 = await startMcp({ home, port: p });
    const shared = await mcp2.call("board_open", { board: "demo" });
    expect(shared.text).toContain("沿用另一個對話的伺服器");
    expect(urlsFrom(shared.text).local).toBe(first.local);

    await page.goto(first.local);
    await waitBoard(page);

    const closed = await mcp2.call("board_close", {});
    expect(closed.text).toContain("已關閉");
    await expect.poll(() => portOpen(p), { timeout: 5000 }).toBe(false);
    await expect(page.getByTestId("banner-offline")).toBeVisible();

    // 使用者主動關閉後重開：換新 token，開著的舊頁面自動提示網址失效
    const second = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    expect(second.local).not.toBe(first.local);
    await expect(page.getByTestId("gate-expired")).toBeVisible({ timeout: 10_000 });
    await page.goto(second.local);
    await waitBoard(page);
  });

  test("離線時畫的筆跡留在裝置上，用新網址開啟後自動補傳", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium");
    const home = tempHome();
    const p = nextPort();
    mcp = await startMcp({ home, port: p });
    await mcp.call("board_import", { board: "demo", json: DEMO_JSON });
    const first = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    await page.goto(first.local);
    await waitBoard(page);
    await mcp.call("board_close", {});
    await expect(page.getByTestId("banner-offline")).toBeVisible();

    const c1 = await nodeRect(page, "C1");
    await drawScribble(page, c1.x, c1.y + c1.h + 30);
    await page.waitForTimeout(2200);
    const draftFile = path.join(home, "boards/demo/drafts/main.json");
    expect(fs.existsSync(draftFile)).toBe(false);

    const second = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    await page.goto(second.local);
    await waitBoard(page);
    await expect
      .poll(() => (fs.existsSync(draftFile) ? (JSON.parse(fs.readFileSync(draftFile, "utf8")).elements as unknown[]).length : 0), { timeout: 8000 })
      .toBe(1);
  });

  test("iPad（WebKit、觸控）能載入白板並送出", async ({ page }, info) => {
    test.skip(info.project.name !== "webkit-ipad");
    const p = nextPort();
    mcp = await startMcp({ port: p });
    await mcp.call("board_import", { board: "demo", json: DEMO_JSON });
    const { local } = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    await page.goto(local);
    await waitBoard(page);
    // 以 API 加入一圈筆跡（WebKit 模擬器的觸控繪圖不穩定），測試判讀與送出流程
    await page.evaluate(() => {
      const sp = (window as unknown as { __sketchpad: { api: { getSceneElements: () => unknown[]; updateScene: (s: unknown) => void }; layout: { nodes: { id: string; rect: Rect }[] } } }).__sketchpad;
      const r = sp.layout.nodes.find((n) => n.id === "C1")!.rect;
      const pts: [number, number][] = [];
      for (let i = 0; i <= 30; i++) {
        const t = (i / 30) * Math.PI * 2 * 0.97;
        pts.push([r.w / 2 + 30 + (r.w / 2 + 30) * Math.cos(t), r.h / 2 + 30 + (r.h / 2 + 30) * Math.sin(t)]);
      }
      const el = {
        id: "ipad-ring", type: "freedraw", x: r.x - 30, y: r.y - 30, width: r.w + 60, height: r.h + 60, angle: 0,
        strokeColor: "#e03131", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid",
        roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1,
        isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false, index: "b00",
        points: pts, pressures: [], simulatePressure: true, lastCommittedPoint: null,
      };
      sp.api.updateScene({ elements: [...sp.api.getSceneElements(), el] });
    });
    await page.getByTestId("btn-submit").tap();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1");
    const fb = await mcp.call("board_get_feedback", {});
    expect(fb.text).toMatch(/圈選｜C1「權限與權杖」/);
  });
});
