import type { Page } from "@playwright/test";

export type Rect = { x: number; y: number; w: number; h: number };
type SP = {
  api: {
    getAppState: () => { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number; activeTool: { type: string } };
    getSceneElements: () => { id: string; type: string; x: number; y: number; isDeleted?: boolean; customData?: { layer?: string } }[];
    updateScene: (s: unknown) => void;
    setActiveTool: (t: { type: string }) => void;
  };
  layout: { nodes: { id: string; rect: Rect }[] };
  model: { nodes: { id: string; title: string }[] };
};

export async function waitBoard(page: Page) {
  await page.waitForFunction(() => !!(window as unknown as { __sketchpad?: { api?: unknown } }).__sketchpad?.api);
  await page.waitForTimeout(400);
}

export async function nodeRect(page: Page, id: string): Promise<Rect> {
  return page.evaluate((nid) => (window as unknown as { __sketchpad: SP }).__sketchpad.layout.nodes.find((n) => n.id === nid)!.rect, id);
}

export async function toScreen(page: Page, x: number, y: number) {
  return page.evaluate(
    ([sx, sy]) => {
      const s = (window as unknown as { __sketchpad: SP }).__sketchpad.api.getAppState();
      return { x: (sx + s.scrollX) * s.zoom.value + s.offsetLeft, y: (sy + s.scrollY) * s.zoom.value + s.offsetTop };
    },
    [x, y],
  );
}

export async function setTool(page: Page, type: string) {
  await page.evaluate((t) => (window as unknown as { __sketchpad: SP }).__sketchpad.api.setActiveTool({ type: t }), type);
}

/** 依場景座標畫一條路徑（使用目前的工具） */
export async function drawPath(page: Page, pts: [number, number][]) {
  const s = [];
  for (const [x, y] of pts) s.push(await toScreen(page, x, y));
  await page.mouse.move(s[0].x, s[0].y);
  await page.mouse.down();
  for (const p of s.slice(1)) await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.mouse.up();
}

export async function drawCircle(page: Page, r: Rect, pad = 30) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const pts: [number, number][] = [];
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * Math.PI * 2 * 0.97;
    pts.push([cx + (r.w / 2 + pad) * Math.cos(t), cy + (r.h / 2 + pad) * Math.sin(t)]);
  }
  await drawPath(page, pts);
}

export async function drawScribble(page: Page, x: number, y: number) {
  await drawPath(page, [[x, y], [x + 14, y + 22], [x + 26, y + 2], [x + 40, y + 24], [x + 52, y + 4], [x + 64, y + 26]]);
}

export async function clickScene(page: Page, x: number, y: number) {
  const p = await toScreen(page, x, y);
  await page.mouse.click(p.x, p.y);
}

export async function userElements(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { __sketchpad: SP }).__sketchpad.api
      .getSceneElements()
      .filter((e) => e.customData?.layer !== "arch" && !e.isDeleted)
      .map((e) => ({ id: e.id, type: e.type })),
  );
}

export async function archElements(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { __sketchpad: SP }).__sketchpad.api
      .getSceneElements()
      .filter((e) => e.customData?.layer === "arch")
      .map((e) => ({ id: e.id, x: e.x, y: e.y })),
  );
}

export async function zoom(page: Page) {
  return page.evaluate(() => (window as unknown as { __sketchpad: SP }).__sketchpad.api.getAppState().zoom.value);
}

/** 收集頁面錯誤（未捕捉例外與 console.error），排除已知無害的訊息 */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  const benign = [/Permissions policy violation: unload/, /favicon/, /ERR_CONNECTION_REFUSED/, /WebSocket connection to/, /Failed to load resource/];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !benign.some((re) => re.test(m.text()))) errors.push(`console: ${m.text()}`);
  });
  return errors;
}

/** 用文字工具在場景座標輸入文字（先取消選取，等編輯框出現再輸入） */
export async function typeText(page: Page, x: number, y: number, text: string) {
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as unknown as { __sketchpad: { api: { updateScene: (s: unknown) => void } } }).__sketchpad.api.updateScene({ appState: { selectedElementIds: {} } }));
  await page.waitForTimeout(150);
  await setTool(page, "text");
  await page.waitForFunction(() => (window as unknown as { __sketchpad: SP }).__sketchpad.api.getAppState().activeTool.type === "text");
  const p = await toScreen(page, x, y);
  await page.mouse.click(p.x, p.y);
  await page.locator("textarea.excalidraw-wysiwyg").waitFor({ state: "attached" });
  await page.keyboard.insertText(text);
  await page.keyboard.press("Escape");
  await page.locator("textarea.excalidraw-wysiwyg").waitFor({ state: "detached" });
}

/** 剛畫好的框仍是選取狀態時按 Enter：Excalidraw 直接在框內輸入名稱 */
export async function labelSelectedShape(page: Page, text: string) {
  await page.keyboard.press("Enter");
  await page.locator("textarea.excalidraw-wysiwyg").waitFor({ state: "attached" });
  await page.keyboard.insertText(text);
  await page.keyboard.press("Escape");
  await page.locator("textarea.excalidraw-wysiwyg").waitFor({ state: "detached" });
}
