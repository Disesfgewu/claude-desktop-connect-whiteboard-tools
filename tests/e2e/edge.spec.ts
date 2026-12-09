import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { DEMO_FIXTURE, startMcp, tempHome, urlsFrom, type McpHandle } from "../helpers/mcp";
import {
  archElements,
  clickScene,
  collectErrors,
  drawCircle,
  drawPath,
  drawScribble,
  nodeRect,
  setTool,
  labelSelectedShape,
  typeText,
  userElements,
  waitBoard,
  zoom,
} from "./util";

const DEMO_JSON = fs.readFileSync(path.join(DEMO_FIXTURE, "docs/architecture/nodes.json"), "utf8");
let port = 20790 + Math.floor(Math.random() * 300);

let mcp: McpHandle | undefined;
test.afterEach(async () => {
  await mcp?.close().catch(() => {});
  mcp = undefined;
});

async function openDemo(opts: { json?: string; mermaid?: string; board?: string; home?: string } = {}) {
  const home = opts.home ?? tempHome();
  const p = ++port;
  mcp = await startMcp({ home, port: p });
  const board = opts.board ?? "demo";
  if (opts.mermaid) await mcp.call("board_import", { board, mermaid: opts.mermaid });
  else if (opts.json !== "") await mcp.call("board_import", { board, json: opts.json ?? DEMO_JSON });
  const r = await mcp.call("board_open", { board });
  expect(r.isError, r.text).toBe(false);
  return { ...urlsFrom(r.text), home, port: p, board };
}

const chromiumOnly = (name: string) => test.skip(name !== "chromium", "chromium only");

test.describe("entry gates", () => {
  test("missing or wrong token shows the expired page", async ({ page }) => {
    const { local, port: p } = await openDemo();
    await page.goto(`http://localhost:${p}/`);
    await expect(page.getByTestId("gate-expired")).toBeVisible();
    await page.goto(local.replace(/t=[^&]+/, "t=wrong"));
    await expect(page.getByTestId("gate-expired")).toBeVisible();
    await expect(page.getByText("請掃描 Claude Desktop 給的新 QR code")).toBeVisible();
  });

  test("an empty board (no architecture) can be drawn on and submitted", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo({ json: "", board: "blank" });
    await page.goto(local);
    await waitBoard(page);
    expect(await archElements(page)).toEqual([]);
    await drawPath(page, [[100, 100], [300, 100], [300, 250], [100, 250], [100, 105]]);
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1：1 項標註");
    expect((await mcp!.call("board_get_feedback", { board: "blank" })).text).toContain("提議新節點");
  });
});

test.describe("submit", () => {
  test("submitting with no ink creates an empty round", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1：0 項標註");
    expect((await mcp!.call("board_get_feedback")).text).toContain("標註 0 項");
  });

  test("double-clicking submit creates only one round", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await drawCircle(page, await nodeRect(page, "A1"));
    await page.getByTestId("btn-submit").dblclick();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1");
    await page.waitForTimeout(800);
    expect((await mcp!.call("board_versions")).text.trim().split("\n")).toHaveLength(1);
  });

  test("second round marks unchanged annotations as old and new ones as new", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await drawCircle(page, await nodeRect(page, "A1"));
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("R1");
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").filter({ hasText: "R2" })).toContainText("（新 0）");
    await drawCircle(page, await nodeRect(page, "C1"));
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").filter({ hasText: "R3" })).toContainText("2 項標註（新 1）");
    const fb = await mcp!.call("board_get_feedback", { onlyNew: true });
    expect(fb.text).toContain("C1「權限與權杖」");
    expect(fb.text).not.toMatch(/\d\. .*A1「感測資料」/);
    // 重新載入後仍知道上一輪的版本
    await page.reload();
    await waitBoard(page);
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").filter({ hasText: "R4" })).toContainText("（新 0）");
  });

  test("arrow, straight strike, new box, CJK text and erasing are interpreted end to end", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const errors = collectErrors(page);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const a1 = await nodeRect(page, "A1");
    const c2 = await nodeRect(page, "C2");
    const b1 = await nodeRect(page, "B1");
    // 箭頭工具：A1 → C2
    await setTool(page, "arrow");
    await drawPath(page, [[a1.x + a1.w / 2, a1.y + a1.h / 2], [c2.x + c2.w / 2, c2.y + c2.h / 2]]);
    // 筆：橫線劃過 B1
    await setTool(page, "freedraw");
    await drawPath(page, [[b1.x - 30, b1.y + b1.h / 2], [b1.x + b1.w / 2, b1.y + b1.h / 2 + 3], [b1.x + b1.w + 30, b1.y + b1.h / 2]]);
    // 矩形工具：B 帶右側沒有節點的空白處 → 新節點
    //（不要從畫面左側開始：選了矩形工具後，Excalidraw 的屬性面板會蓋住左側）
    const b2 = await nodeRect(page, "B2");
    await setTool(page, "rectangle");
    await drawPath(page, [[b2.x + b2.w + 70, b2.y], [b2.x + b2.w + 260, b2.y + 80]]);
    await labelSelectedShape(page, "去重關卡");
    // 文字工具：CJK，寫在 C2 右下方
    await typeText(page, c2.x + c2.w + 20, c2.y + c2.h + 10, "合併？需要再討論");
    await page.waitForTimeout(200);
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1：4 項標註");
    const fb = (await mcp!.call("board_get_feedback")).text;
    expect(fb).toContain("提議連線｜A1「感測資料」 → C2「執行指令」");
    expect(fb).toContain("劃掉｜B1「檢索案例」");
    expect(fb).toMatch(/提議新節點｜文字：「去重關卡」/);
    expect(fb).toContain("文字：「合併？需要再討論」");
    expect(errors).toEqual([]);
  });

  test("submit while the server is down keeps the ink and tells the user", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const a1 = await nodeRect(page, "A1");
    await drawScribble(page, a1.x + 10, a1.y + a1.h + 10);
    expect(await userElements(page)).toHaveLength(1);
    await mcp!.call("board_close");
    await expect(page.getByTestId("banner-offline")).toBeVisible();
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("離線中");
    expect(await userElements(page)).toHaveLength(1);
  });
});

test.describe("node panel and modal", () => {
  test("selection click opens the node panel, links jump, close and empty click hide it", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await setTool(page, "selection");
    const b2 = await nodeRect(page, "B2");
    await clickScene(page, b2.x + b2.w / 2, b2.y + b2.h / 2);
    const panel = page.getByTestId("node-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("規則驗證");
    await expect(panel).toContainText("SP-02");
    await expect(panel).toContainText("← B1 檢索案例");
    await expect(panel).toContainText("→ C1 權限與權杖");
    await panel.getByRole("button", { name: /→ C1/ }).click();
    await expect(panel).toContainText("權限與權杖");
    await expect(panel).toContainText("安全");
    await panel.getByRole("button", { name: "關閉" }).click();
    await expect(panel).toBeHidden();
    await clickScene(page, b2.x + b2.w / 2, b2.y + b2.h / 2);
    await expect(panel).toBeVisible();
    await clickScene(page, 20, b2.y + b2.h / 2); // 帶狀區標題欄（沒有節點）
    await expect(panel).toBeHidden();
  });

  test("drawing with the pen over a node does not open the panel", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const b2 = await nodeRect(page, "B2");
    await clickScene(page, b2.x + b2.w / 2, b2.y + b2.h / 2); // 用筆點一下
    await drawCircle(page, b2);
    await expect(page.getByTestId("node-panel")).toBeHidden();
  });

  test("connect modal shows a QR code and the tablet URL", async ({ page }) => {
    const { local, lan } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await page.getByTestId("btn-connect").click();
    const img = page.getByAltText("QR code");
    await expect(img).toBeVisible();
    expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
    await expect(page.locator(".sp-url")).toHaveText(lan);
    await page.locator(".sp-modal-body").getByRole("button", { name: "關閉" }).click();
    await expect(img).toBeHidden();
  });

  for (const [w, h] of [[768, 1024], [820, 1180], [1024, 768], [1366, 1024], [390, 844], [900, 450]]) {
    test(`toolbar buttons are on screen, unwrapped and not covered by Excalidraw at ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      const { local } = await openDemo();
      await page.goto(local);
      await waitBoard(page);
      const tb = await page.locator(".App-toolbar").first().boundingBox().catch(() => null);
      for (const id of ["btn-submit", "btn-connect"]) {
        const b = await page.getByTestId(id).boundingBox();
        expect(b, id).toBeTruthy();
        expect(b!.x, id).toBeGreaterThanOrEqual(0);
        expect(b!.x + b!.width, id).toBeLessThanOrEqual(w);
        expect(b!.y + b!.height, id).toBeLessThanOrEqual(h);
        expect(b!.height, id).toBeLessThan(50); // 沒有斷成兩行
        if (tb) {
          const overlap = b!.x < tb.x + tb.width && tb.x < b!.x + b!.width && b!.y < tb.y + tb.height && tb.y < b!.y + b!.height;
          expect(overlap, `${id} 與 Excalidraw 工具列重疊`).toBe(false);
        }
        // 實際點得到（沒有被其他元素蓋住）
        const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-testid]")?.getAttribute("data-testid"), [b!.x + b!.width / 2, b!.y + b!.height / 2]);
        expect(hit, id).toBe(id);
      }
    });
  }
});

test.describe("architecture layer", () => {
  test("is locked: select-all + delete, dragging and erasing leave it intact", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const before = await archElements(page);
    const a1 = await nodeRect(page, "A1");
    await drawScribble(page, a1.x + 10, a1.y + a1.h + 10);
    expect(await userElements(page)).toHaveLength(1);
    await setTool(page, "selection");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    const b2 = await nodeRect(page, "B2");
    await drawPath(page, [[b2.x + 20, b2.y + 20], [b2.x + 400, b2.y + 300]]);
    await setTool(page, "eraser");
    await drawPath(page, [[b2.x - 20, b2.y + b2.h / 2], [b2.x + b2.w + 20, b2.y + b2.h / 2]]);
    expect(await archElements(page)).toEqual(before);
    expect(await userElements(page)).toEqual([]); // 使用者筆跡被刪掉，架構層不受影響
  });

  test("model updates from Claude refresh the layer and keep the user's ink", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const a1 = await nodeRect(page, "A1");
    await drawScribble(page, a1.x + 10, a1.y + a1.h + 10);
    expect(await userElements(page)).toHaveLength(1);
    await mcp!.call("board_import", { board: "demo", mermaid: "flowchart LR\nA1[感測資料]-->N9[新節點]" });
    await expect(page.getByTestId("toast").filter({ hasText: "架構已更新" })).toBeVisible();
    await expect.poll(async () => (await archElements(page)).some((e) => e.id === "arch:node:N9")).toBe(true);
    expect((await archElements(page)).some((e) => e.id === "arch:node:C2")).toBe(false);
    expect(await userElements(page)).toHaveLength(1);
  });

  test("switching boards from Claude reloads the page onto the new board", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local } = await openDemo();
    await mcp!.call("board_import", { board: "other", mermaid: "flowchart LR\nX1[另一張]-->X2" });
    await page.goto(local);
    await waitBoard(page);
    await mcp!.call("board_open", { board: "other" });
    await expect(page.locator(".sp-board")).toHaveText(/other/);
    await waitBoard(page);
    expect((await archElements(page)).some((e) => e.id === "arch:node:X1")).toBe(true);
  });

  test("HTML in titles is shown as text, never executed", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const evil = '<img src=x onerror="window.__xss=1">';
    const json = JSON.stringify({
      bands: [{ id: "A", name: evil }],
      nodes: [{ id: "A1", band: "A", title: evil, owner: evil, in: evil }],
      edges: [],
    });
    const home = tempHome();
    const p = ++port;
    mcp = await startMcp({ home, port: p });
    await mcp.call("board_import", { board: "xss", json, title: evil });
    const { local } = urlsFrom((await mcp.call("board_open", { board: "xss" })).text);
    await page.goto(local);
    await waitBoard(page);
    await setTool(page, "selection");
    const r = await nodeRect(page, "A1");
    await clickScene(page, r.x + r.w / 2, r.y + r.h / 2);
    await expect(page.getByTestId("node-panel")).toContainText("<img");
    await expect(page.locator(".sp-board")).toContainText("<img");
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(await page.locator("img[src=x]").count()).toBe(0);
  });

  test("a 150-node architecture loads, fits to screen and submits quickly", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const nodes = Array.from({ length: 150 }, (_, i) => ({ id: `N${i}`, band: `B${Math.floor(i / 18)}`, pos: [Math.floor((i % 18) / 6), i % 6], title: `節點 ${i}`, kind: i % 5 === 0 ? "decision" : "process" }));
    const edges = Array.from({ length: 220 }, (_, i) => ({ from: `N${i % 150}`, to: `N${(i * 7 + 3) % 150}` })).filter((e) => e.from !== e.to);
    const bands = Array.from({ length: 9 }, (_, i) => ({ id: `B${i}`, name: `帶 ${i}` }));
    const { local } = await openDemo({ json: JSON.stringify({ bands, nodes, edges }) });
    const t0 = Date.now();
    await page.goto(local);
    await waitBoard(page);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(await zoom(page)).toBeLessThan(0.5); // 縮放到整張圖
    await drawCircle(page, await nodeRect(page, "N75"));
    const t1 = Date.now();
    await page.getByTestId("btn-submit").click();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1");
    expect(Date.now() - t1).toBeLessThan(8_000);
    expect((await mcp!.call("board_get_feedback")).text).toContain("N75「節點 75」");
  });
});

test.describe("drafts and resume", () => {
  test("zoom and scroll are restored after reload", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const { local, home } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await page.evaluate(() => {
      const api = (window as unknown as { __sketchpad: { api: { updateScene: (s: unknown) => void } } }).__sketchpad.api;
      api.updateScene({ appState: { zoom: { value: 1.7 }, scrollX: -321, scrollY: -123 } });
    });
    await drawScribble(page, 200, 200);
    const draft = path.join(home, "boards/demo/drafts/main.json");
    await expect.poll(() => (fs.existsSync(draft) ? JSON.parse(fs.readFileSync(draft, "utf8")).view?.zoom : 0), { timeout: 8000 }).toBe(1.7);
    await page.reload();
    await waitBoard(page);
    expect(await zoom(page)).toBeCloseTo(1.7, 2);
  });

  test("a newer unsynced local draft wins over the server draft after reload", async ({ page }, info) => {
    chromiumOnly(info.project.name);
    const home = tempHome();
    const p = ++port;
    mcp = await startMcp({ home, port: p });
    await mcp.call("board_import", { board: "demo", json: DEMO_JSON });
    const { local } = urlsFrom((await mcp.call("board_open", { board: "demo" })).text);
    await page.goto(local);
    await waitBoard(page);
    // 對話結束（token 會沿用），平板離線時畫了兩筆
    await mcp.close();
    mcp = undefined;
    await expect(page.getByTestId("banner-offline")).toBeVisible();
    const a1 = await nodeRect(page, "A1");
    await drawScribble(page, a1.x + 10, a1.y + a1.h + 10);
    await drawScribble(page, a1.x + 120, a1.y + a1.h + 10);
    expect(await userElements(page)).toHaveLength(2);
    await page.waitForTimeout(2000);
    // 新對話重開，頁面自動重連並補傳
    mcp = await startMcp({ home, port: p });
    await mcp.call("board_open", {});
    await expect(page.getByTestId("banner-offline")).toBeHidden({ timeout: 10_000 });
    const draft = path.join(home, "boards/demo/drafts/main.json");
    await expect.poll(() => (fs.existsSync(draft) ? JSON.parse(fs.readFileSync(draft, "utf8")).elements.length : 0), { timeout: 10_000 }).toBe(2);
    await page.reload();
    await waitBoard(page);
    expect(await userElements(page)).toHaveLength(2);
  });

  test("two devices on the same board: the later draft is kept, both can submit", async ({ browser }, info) => {
    chromiumOnly(info.project.name);
    const { local, home } = await openDemo();
    const a = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    const b = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    await a.goto(local);
    await b.goto(local);
    await waitBoard(a);
    await waitBoard(b);
    expect((await mcp!.call("board_list")).text).toContain("2 台裝置");
    await drawCircle(a, await nodeRect(a, "A1"));
    await a.getByTestId("btn-submit").click();
    await expect(a.getByTestId("toast").first()).toContainText("R1");
    await drawCircle(b, await nodeRect(b, "C1"));
    await b.getByTestId("btn-submit").click();
    await expect(b.getByTestId("toast").first()).toContainText("R2");
    const draft = JSON.parse(fs.readFileSync(path.join(home, "boards/demo/drafts/main.json"), "utf8"));
    expect(draft.elements).toHaveLength(1);
    await a.context().close();
    await b.context().close();
  });
});

test.describe("iPad (WebKit, touch)", () => {
  test("tapping a node with a finger opens the panel; offline banner shows on close", async ({ page }, info) => {
    test.skip(info.project.name !== "webkit-ipad");
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    const r = await nodeRect(page, "B2");
    const p = await page.evaluate(
      ([x, y]) => {
        const s = (window as unknown as { __sketchpad: { api: { getAppState: () => { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number } } } }).__sketchpad.api.getAppState();
        return { x: (x + s.scrollX) * s.zoom.value + s.offsetLeft, y: (y + s.scrollY) * s.zoom.value + s.offsetTop };
      },
      [r.x + r.w / 2, r.y + r.h / 2],
    );
    await page.touchscreen.tap(p.x, p.y);
    await expect(page.getByTestId("node-panel")).toContainText("規則驗證");
    await page.getByTestId("btn-connect").tap();
    await expect(page.getByAltText("QR code")).toBeVisible();
    await page.locator(".sp-modal-body").getByRole("button", { name: "關閉" }).tap();
    await mcp!.call("board_close");
    await expect(page.getByTestId("banner-offline")).toBeVisible();
  });

  test("no page errors while loading and submitting", async ({ page }, info) => {
    test.skip(info.project.name !== "webkit-ipad");
    const errors = collectErrors(page);
    const { local } = await openDemo();
    await page.goto(local);
    await waitBoard(page);
    await page.getByTestId("btn-submit").tap();
    await expect(page.getByTestId("toast").first()).toContainText("已送出 R1");
    expect(errors).toEqual([]);
  });
});
